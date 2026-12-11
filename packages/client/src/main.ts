import './styles/base.css';
import './styles/hud.css';
import './styles/system.css';
import { ARCANE_ARTS } from '@augmentia/shared/data/arcaneArts';
import { COMBAT_RULES, JobId, MATCH_RULES, SIM } from '@augmentia/shared/data/constants';
import { getJobSkills } from '@augmentia/shared/data/skills';
import { CompactRingSnapshot, readCompactUnit, ReadStats } from '@augmentia/shared/domain/ringState';
import { computeUnitStats } from '@augmentia/shared/domain/statCalculator';
import { IMatchTransport, MatchEvent, RingAssignment } from '@augmentia/shared/protocol/transport';
import { MatchPublicState, TournamentPlayer } from '@augmentia/shared/simulation/matchDirector';
import { collectAugments } from '@augmentia/shared/simulation/augmentEngine';
import { JOBS } from '@augmentia/shared/data/jobs';
import { LobbyAppController, MatchMountOptions } from './app/LobbyAppController';
import type { ArenaScene } from './engine/ArenaScene';
import type { Engine } from './engine/gameEngine';
import { InputController } from './input/InputController';
import { PrepOverlayView } from './ui/PrepOverlayView';
import { StandingsView } from './ui/StandingsView';
import { audioManager } from './audio/AudioManager';
import { bindAudioToTransport } from './audio/AudioEventBridge';
import { getServerNowMs } from './net/firebaseClient';
import { setTip, tooltips } from './ui/Tooltip';
import { artTip, dashTip, flareTip, skillTip } from './ui/skillTips';
import { settings } from './settings';
import { SettingsPanel } from './ui/SettingsPanel';
import { StatsData, StatsPanel } from './ui/StatsPanel';
import { BuildCard } from './ui/BuildCard';
import { SpectateBar } from './ui/SpectateBar';
import { QuickChatUI } from './ui/QuickChatUI';
import { bootScreen } from './ui/BootScreen';
import { guide } from './ui/GuideView';
import { controlLayout } from './ui/ControlLayout';
import { screenMode } from './ui/ScreenMode';

const uiMount = document.body;

// ---------------------------------------------------------------- 전투 엔진 (나눠 받기)
// Phaser는 크기가 커서 로비를 먼저 띄우고 뒤에서 받는다. 경기를 시작할 때 아직이면 기다린다.
let engine: Engine | null = null;
let enginePromise: Promise<Engine> | null = null;
/** 엔진을 받기 전에는 경기가 없으므로 이 함수들은 경기 중에만 불린다 */
const scene = (): ArenaScene => {
  if (!engine) throw new Error('ENGINE_NOT_LOADED');
  return engine.scene;
};
const isSpectatingNow = (): boolean => engine?.scene.isSpectating ?? false;
function loadEngine(): Promise<Engine> {
  enginePromise ??= import('./engine/gameEngine').then(({ createEngine }) => {
    engine = createEngine('game-root');
    return engine;
  });
  return enginePromise;
}

// 터치 기기면 처음부터 모바일 조작을 보여 준다
if (window.matchMedia('(pointer: coarse)').matches) {
  document.body.classList.add('input-touch');
  document.body.classList.remove('input-pc');
}

let activeTransport: IMatchTransport | null = null;
let activeInput: InputController | null = null;
let unbindAudio: (() => void) | null = null;
let lastState: MatchPublicState | null = null;
let currentJob: JobId = 'vanguard';
let matchMode: 'TOURNAMENT' | 'PRACTICE' = 'TOURNAMENT';
/** 이번 라운드 내 링과 그 판이 끝났는지 (관전 막대 표시용) */
let myRing: RingAssignment | null = null;
let myRingEnded = false;

const setTxt = (id: string, text: string) => {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
};

const prepView = new PrepOverlayView(uiMount, {
  onPickDraft: (optionIndex) => {
    audioManager.playSfx('draft_pick');
    activeTransport?.sendCommand({ type: 'PICK_DRAFT', optionIndex });
  },
  onReroll: () => {
    audioManager.playSfx('ui_click');
    activeTransport?.sendCommand({ type: 'REROLL_DRAFT' });
  },
  onBuyScroll: () => {
    audioManager.playSfx('ui_click');
    activeTransport?.sendCommand({ type: 'BUY_SCROLL' });
  },
  onBuyArmory: (relicId) => {
    audioManager.playSfx('draft_pick');
    activeTransport?.sendCommand({ type: 'BUY_ARMORY', relicId });
  },
  onSelectArt: (artId) => {
    audioManager.playSfx('ui_click');
    activeTransport?.sendCommand({ type: 'SELECT_ART', artId });
  },
  onToggleReady: (ready) => {
    audioManager.playSfx('ui_click');
    activeTransport?.sendCommand({ type: 'SET_READY', ready });
  },
});
const standings = new StandingsView(uiMount);

const fmtCd = (cd10: number) => (cd10 <= 0 ? 'READY' : `${(cd10 / 10).toFixed(1)}s`);

/** 스킬 칸(PC)과 모바일 버튼에 같은 툴팁을 단다. 모바일 버튼은 전투 중엔 누르면 시전이라 툴팁을 끈다 */
function setSlotTip(key: 'q' | 'e' | 'r' | 'dash' | 'art' | 'flare', mobileSlot: string, tip: Parameters<typeof setTip>[1]): void {
  setTip(document.getElementById(`sk-${key}`), tip);
  const m = document.querySelector(`[data-skill-slot="${mobileSlot}"]`);
  setTip(m, tip);
  m?.setAttribute('data-tip-combat-off', '');
}

function setArtName(artId: keyof typeof ARCANE_ARTS): void {
  setTxt('nm-art', ARCANE_ARTS[artId]?.name ?? '비술');
  activeInput?.setLoadout(currentJob, artId);
  setSlotTip('art', 'ART', artTip(artId));
}

function setSkillNames(jobId: JobId, artId: keyof typeof ARCANE_ARTS): void {
  currentJob = jobId;
  const skills = getJobSkills(jobId);
  setTxt('nm-q', skills.Q.name);
  setTxt('nm-e', skills.E.name);
  setTxt('nm-r', skills.R.name);
  setSlotTip('q', 'Q', skillTip(jobId, 'Q'));
  setSlotTip('e', 'E', skillTip(jobId, 'E'));
  setSlotTip('r', 'R', skillTip(jobId, 'R'));
  setSlotTip('dash', 'DASH', dashTip(jobId));
  setSlotTip('flare', 'FLARE', flareTip(jobId));
  setArtName(artId);
}

/** 자기장까지 남은 시간 (줄어들기 시작하면 안개가 걷힘) */
function updateBarrierText(snap: CompactRingSnapshot | null): void {
  const el = document.getElementById('txt-barrier');
  if (!el) return;
  if (!snap || snap.r >= 0) {
    el.textContent = '';
    el.className = '';
    return;
  }
  const left = COMBAT_RULES.BARRIER_SHRINK_START_SEC - snap.t / SIM.TICK_RATE;
  el.textContent = left > 0 ? `🔥 자기장 ${Math.ceil(left)}초` : '🔥 자기장 축소 중';
  el.className = left > 0 ? (left <= 5 ? 'warn' : '') : 'on';
}

/** 내 체력 · 보호막 (스킬 바 위) */
function updateMyHp(u: ReturnType<typeof readCompactUnit> | null): void {
  const box = document.getElementById('my-hp');
  if (!box) return;
  if (!u || u.maxHp <= 0) {
    box.classList.remove('show');
    return;
  }
  box.classList.add('show');
  const total = Math.max(u.maxHp, u.hp + u.shield);
  const hpPct = (Math.max(0, u.hp) / total) * 100;
  const fill = box.querySelector<HTMLElement>('.mh-fill');
  const sh = box.querySelector<HTMLElement>('.mh-shield');
  const ratio = u.hp / u.maxHp;
  if (fill) {
    fill.style.width = `${hpPct}%`;
    fill.className = `mh-fill ${ratio <= 0.25 ? 'low' : ratio <= 0.5 ? 'mid' : ''}`;
  }
  if (sh) {
    sh.style.left = `${hpPct}%`;
    sh.style.width = `${(Math.max(0, u.shield) / total) * 100}%`;
  }
  const fmt = (n: number) => Math.max(0, Math.round(n)).toLocaleString('ko-KR');
  const text = `${fmt(u.hp)} / ${fmt(u.maxHp)}${u.shield >= 1 ? ` (+${fmt(u.shield)})` : ''}`;
  const t = box.querySelector('.mh-text');
  if (t && t.textContent !== text) t.textContent = text;
}

function updateCombatHud(snap: CompactRingSnapshot, mySlotId: number): void {
  updateBarrierText(snap);
  const me = snap.u[mySlotId];
  updateMyHp(me ? readCompactUnit(me) : null);
  if (!me) {
    // 관전 중: 다른 판의 경과 시간
    if (isSpectatingNow()) {
      const round = lastState ? `R${lastState.round} · ` : '';
      setTxt('txt-status', snap.r >= 0 ? `👀 ${round}판 끝` : `👀 관전 · ${round}${(snap.t / SIM.TICK_RATE).toFixed(1)}s`);
    }
    return;
  }
  if (snap.r >= 0 && !myRingEnded) {
    myRingEnded = true;
    refreshSpectateBar();
  }
  const u = readCompactUnit(me);
  const cds: [string, number][] = [
    ['q', u.cooldownSec.Q], ['e', u.cooldownSec.E], ['r', u.cooldownSec.R], ['dash', u.dashCharges > 0 ? 0 : u.cooldownSec.DASH], ['art', u.cooldownSec.ART], ['flare', u.cooldownSec.FLARE],
  ];
  for (const [key, sec] of cds) {
    setTxt(`cd-${key}`, fmtCd(sec * 10));
    setTxt(`mcd-${key}`, sec > 0 ? sec.toFixed(1) : '');
    document.getElementById(`sk-${key}`)?.classList.toggle('on-cd', sec > 0);
  }
  if (snap.r >= 0) {
    setTxt('txt-status', snap.r === mySlotId ? '🏆 라운드 승리!' : '💀 라운드 패배');
  } else {
    const sec = snap.t / SIM.TICK_RATE;
    const round = lastState ? `R${lastState.round} · ` : '';
    setTxt('txt-status', `${round}⚔️ ${sec.toFixed(1)}s / ${COMBAT_RULES.ROUND_TIMEOUT_SEC}s`);
  }
}

function onMatchState(state: MatchPublicState, mySlotId: number): void {
  lastState = state;
  const me = state.players.find((p) => p.slotId === mySlotId);
  if (me) setArtName(me.artId);
  tooltips.setCombatActive(state.phase === 'COMBAT');
  prepView.render(state, mySlotId, getServerNowMs());
  standings.render(state, mySlotId);
  const out = me?.eliminated === true;
  if (state.phase === 'PREP') setTxt('txt-status', out ? `👀 R${state.round} 정비 중 · 다음 전투를 기다려요` : `R${state.round} 정비`);
  else if (state.phase === 'ROUND_RESULT') setTxt('txt-status', `R${state.round} 결과`);
  else if (state.phase === 'ENDED' && out) setTxt('txt-status', `👑 ${winnerName(state)} 우승 · 대회 종료`);
  document.body.classList.toggle('spectating', out || isSpectatingNow());
  refreshSpectateBar();
}

function winnerName(state: MatchPublicState): string {
  return state.players.find((p) => p.placement === 1)?.name ?? '?';
}

/** 채팅 기록에 쓸 선수 이름 */
function playerName(slot: number): string {
  if (slot === MATCH_RULES.ECHO_SLOT) return '영혼 잔상';
  return lastState?.players.find((p) => p.slotId === slot)?.name ?? engine?.scene.nameOf(slot) ?? `플레이어 ${slot}`;
}

const quickChat = new QuickChatUI((chatId) => activeTransport?.sendChat?.(chatId));

function onMatchEvent(e: MatchEvent, mySlotId: number): void {
  switch (e.type) {
    case 'CHAT':
      quickChat.add(playerName(e.slotId), e.chatId, e.slotId === mySlotId);
      break;
    case 'MATCH_END':
      setTxt('txt-status', e.placement === 1 ? '👑 우승!' : `최종 ${e.placement}위`);
      break;
    case 'RING_START': {
      myRing = e.ring;
      myRingEnded = false;
      document.body.classList.remove('spectating');
      // 이번 상대 빌드를 잠깐 (연습전은 빌드가 없어서 생략)
      const opp = e.ring.slots[0] === mySlotId ? e.ring.slots[1] : e.ring.slots[0];
      // 전투 시작 직후의 매치 상태(대진 · 마지막 드래프트 반영)가 바로 뒤에 오므로 한 박자 늦게.
      // 카운트다운 동안만 보여 주고 싸움이 시작되면 사라진다
      const showMs = Math.max(2500, (e.ring.countdownMs ?? 0) + 300);
      if (matchMode === 'TOURNAMENT') window.setTimeout(() => buildCard.flash(lastState, opp, showMs), 40);
      refreshSpectateBar();
      break;
    }
    case 'SPECTATE':
      buildCard.hide();
      document.body.classList.toggle('spectating', e.ring !== null || isEliminated());
      refreshSpectateBar();
      break;
    case 'PHASE':
      if (e.phase === 'PREP') {
        myRing = null;
        myRingEnded = false;
        updateBarrierText(null);
        updateMyHp(null);
        document.body.classList.toggle('spectating', isEliminated());
        spectateBar.hide();
      } else if (e.phase === 'ENDED' && isEliminated()) {
        // 매치 상태(우승자)는 이 이벤트 바로 뒤에 온다
        window.setTimeout(() => {
          if (lastState) scene().announce(`👑 ${winnerName(lastState)} 우승!`, '#feca57', '대회가 끝났어요 · 나가기를 누르면 로비로 가요', 5000);
        }, 50);
      }
      break;
    default:
      break;
  }
}

function isEliminated(): boolean {
  const t = activeTransport;
  return !!t && lastState?.players.find((p) => p.slotId === t.mySlotId)?.eliminated === true;
}

// ---------------------------------------------------------------- 관전 막대

const spectateBar = new SpectateBar((ringId) => activeTransport?.spectate?.(ringId));

/** 내 판이 끝났거나 탈락했을 때 (전투 · 결과 단계) 다른 판 목록을 띄운다 */
function refreshSpectateBar(): void {
  const t = activeTransport;
  const phase = lastState?.phase;
  if (!t?.spectateRings || matchMode !== 'TOURNAMENT' || (phase !== 'COMBAT' && phase !== 'ROUND_RESULT')) {
    spectateBar.hide();
    return;
  }
  const myActive = myRing !== null && !myRingEnded;
  if (myActive && !isSpectatingNow()) {
    spectateBar.hide();
    return;
  }
  const mine = myRing ? { ringId: null, slots: myRing.slots, names: myRing.names ?? {}, winnerSlot: -1, ended: myRingEnded } : null;
  if (mine && myRingEnded) {
    const pr = lastState?.pairings.find((p) => p.ringId === myRing?.ringId);
    if (pr?.winnerSlot !== undefined) mine.winnerSlot = pr.winnerSlot;
  }
  spectateBar.render(mine, t.spectateRings(), t.spectatingRingId ?? null);
}

// ---------------------------------------------------------------- 스탯 창 · 빌드 카드

const buildCard = new BuildCard();

/** 정비 때 다음 라운드 예상 스탯 (시뮬레이터가 라운드 시작 때 계산하는 것과 같은 식) */
function buildStats(p: TournamentPlayer, round: number): ReadStats {
  const totals = collectAugments({ engravings: p.engravings, armory: p.armory, mythicRelic: p.mythicRelic, scrolls: p.scrolls });
  const st = computeUnitStats(JOBS[p.jobId].baseStats, round, totals.mods);
  const pct = (v: number) => Math.round(v * 100);
  return {
    maxHp: st.maxHp, ad: st.ad, ap: st.ap, armor: st.armor, mr: st.mr,
    atkSpd: st.atkSpd, haste: st.haste, critPct: pct(st.critChance), critMultPct: pct(st.critMultiplier),
    penPct: pct(st.penPct), vampPct: pct(st.omnivamp), moveSpd: st.moveSpd, tenacityPct: pct(st.tenacity), range: st.attackRange,
    baseAtkSpd: st.atkSpd, baseVampPct: pct(st.omnivamp), baseMoveSpd: st.moveSpd, dealt: 0, taken: 0,
  };
}

function statsData(): StatsData | null {
  const view = engine?.scene.statsView() ?? null;
  if (view) {
    const spectating = isSpectatingNow();
    return {
      title: spectating ? '👀 관전 스탯' : '📊 전투 스탯',
      showDamage: true,
      columns: view.map((c) => ({
        name: c.name,
        sub: JOBS[c.jobId].name,
        note: !c.stats ? '아직 못 봤어요' : c.live ? '실시간' : `${Math.round(c.ageSec)}초 전 확인`,
        stats: c.stats,
        mine: c.mine,
        stale: !!c.stats && !c.live,
      })),
      footer: spectating ? undefined : '상대는 보일 때만 갱신',
    };
  }
  const t = activeTransport;
  const me = t && lastState?.players.find((p) => p.slotId === t.mySlotId);
  if (!me || me.eliminated || !lastState || matchMode !== 'TOURNAMENT') return null;
  return {
    title: `📊 R${lastState.round} 예상 스탯`,
    showDamage: false,
    columns: [{ name: me.name, sub: JOBS[me.jobId].name, note: '각인 · 무구 반영', stats: buildStats(me, lastState.round), mine: true, stale: false }],
  };
}

const statsPanel = new StatsPanel(statsData);
document.getElementById('btn-stats')?.addEventListener('click', () => statsPanel.toggle());
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Tab' || !document.body.classList.contains('in-match')) return;
  e.preventDefault();
  if (!e.repeat) statsPanel.toggle();
});
// 순위판 · 관전 막대의 이름 → 빌드 카드
document.addEventListener('click', (e) => {
  const el = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-build-slot]') : null;
  if (!el || !document.body.classList.contains('in-match')) return;
  buildCard.popup(lastState, Number(el.dataset.buildSlot));
});

function mountMatch(transport: IMatchTransport, opts: MatchMountOptions): void {
  unmountMatch();
  activeTransport = transport;
  activeInput = new InputController(transport);
  unbindAudio = bindAudioToTransport(transport, (slot) => {
    const job = opts.jobOf(slot);
    return job ? JOBS[job].autoAttack.kind === 'MELEE_ARC' : false;
  });
  const myJob = opts.jobOf(transport.mySlotId) ?? 'vanguard';
  matchMode = opts.mode;
  myRing = null;
  myRingEnded = false;
  setSkillNames(myJob, app.currentArt());
  // 자동 사격 버튼은 원거리 직업만
  document.body.classList.toggle('job-melee', JOBS[myJob].autoAttack.kind === 'MELEE_ARC');
  activeInput.onAutoFireChange = (on) => {
    document.querySelectorAll('[data-autofire]').forEach((el) => el.classList.toggle('on', on));
    document.querySelectorAll('.txt-autofire').forEach((el) => { el.textContent = on ? 'ON' : 'OFF'; });
  };
  activeInput.onAutoFireChange(activeInput.autoFireOn);
  // 연습전은 상태(정비 · 전투) 알림 없이 바로 전투라 전투 중으로 시작한다
  tooltips.setCombatActive(true);
  setTxt('txt-status', opts.mode === 'PRACTICE' ? '🤖 1v1 연습전' : '⚔️ 8인 아레나');
  scene().attachTransport({
    transport,
    inputCtrl: activeInput,
    hooks: {
      onHudUpdate: updateCombatHud,
      onMatchStateUpdate: onMatchState,
      onEvent: onMatchEvent,
      onUnitTap: () => {
        if (!statsPanel.isOpen) statsPanel.open();
      },
    },
  });
}

function unmountMatch(): void {
  engine?.scene.detachTransport();
  activeInput?.destroy();
  activeInput = null;
  unbindAudio?.();
  unbindAudio = null;
  activeTransport = null;
  lastState = null;
  prepView.hide();
  tooltips.setCombatActive(false);
  standings.hide();
  statsPanel.close();
  buildCard.hide();
  spectateBar.hide();
  quickChat.clear();
  updateBarrierText(null);
  updateMyHp(null);
  myRing = null;
  myRingEnded = false;
  document.body.classList.remove('spectating');
}

// 옵션 (소리 · 툴팁은 바뀌는 즉시 반영, 카메라 · 입력은 매 프레임 읽음)
const settingsPanel = new SettingsPanel();
const muteBtn = document.getElementById('btn-mute');
settings.subscribe((s) => {
  audioManager.setMuted(s.muted);
  audioManager.setVolume(s.volume);
  tooltips.setEnabled(s.showTooltips);
  if (muteBtn) muteBtn.textContent = s.muted ? '🔇' : '🔊';
});
muteBtn?.addEventListener('click', () => settings.set({ muted: !settings.get().muted }));
document.getElementById('btn-settings')?.addEventListener('click', () => settingsPanel.toggle());
// 자동 사격 버튼 (원거리 · PC 칸 · 모바일 🎯)
document.querySelectorAll('[data-autofire]').forEach((el) => {
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    activeInput?.toggleAutoFire();
  });
});
setTip(document.getElementById('sk-autofire'), { title: '자동 사격', meta: 'T · 원거리 전용', body: '켜면 평타를 계속 쏴요. PC는 마우스 쪽으로, 모바일은 공격 스틱으로 마지막에 조준한 방향으로 쏴요. 끄면 누르고 있을 때만 쏴요.' });
setTip(document.querySelector('.m-autofire'), { title: '자동 사격', meta: '원거리 전용', body: '켜면 공격 스틱으로 마지막에 조준한 방향으로 평타를 계속 쏴요.' });
setTip(document.getElementById('mobile-attack'), { title: '평타', meta: '누른 채 돌리기', body: '누르고 있는 동안 평타가 나가요. 누른 채 끌어서 방향을 정하고, 끌지 않으면 바라보는 방향으로 나가요.' });
document.getElementById('mobile-attack')?.setAttribute('data-tip-combat-off', '');

// 로비의 ⚙️ 옵션 버튼 (로비 화면은 다시 그려지므로 문서 전체에서 받는다)
document.addEventListener('click', (e) => {
  if (!(e.target instanceof Element)) return;
  if (e.target.closest('[data-open-settings]')) settingsPanel.open();
  else if (e.target.closest('[data-open-guide]')) guide.open();
});
document.getElementById('btn-leave')?.addEventListener('click', () => {
  // 정산을 받고 관전 중(SPECTATOR)이면 확인 없이 나간다
  const tournament = document.body.dataset.matchMode === 'TOURNAMENT';
  if (tournament && !window.confirm('매치를 포기하고 로비로 나갈까요? (보상 없음)')) return;
  app.backToLobby();
});

// Vite 환경변수에서 Firebase 설정 (packages/client/.env.local). 비어 있으면 오프라인 게스트 모드
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL ?? '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID ?? '',
};

tooltips.install();
screenMode.install();
// 저장해 둔 모바일 버튼 배치
controlLayout.apply();
const app = new LobbyAppController();
void audioManager.preloadConfiguredAssets();
app
  .boot(firebaseConfig, uiMount, { mountMatch, unmountMatch, prepareMatch: () => loadEngine().then(() => undefined) })
  .then(() => {
    // 로비가 뜬 뒤 쉬는 틈에 전투 엔진을 미리 받아 둔다
    const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 800));
    idle(() => {
      void loadEngine();
      app.prefetchMatchCode();
    });
  })
  .catch((err: unknown) => {
    console.error(err);
    bootScreen.fail(err);
  });

// 개발 중 확인용
(window as unknown as { __augmentia?: unknown }).__augmentia = {
  app,
  get game() {
    return engine?.game;
  },
  get arenaScene() {
    return engine?.scene;
  },
};
