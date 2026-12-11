import './styles/base.css';
import './styles/hud.css';
import Phaser from 'phaser';
import { ARCANE_ARTS } from '@augmentia/shared/data/arcaneArts';
import { COMBAT_RULES, JobId, SIM } from '@augmentia/shared/data/constants';
import { getJobSkills } from '@augmentia/shared/data/skills';
import { CompactRingSnapshot, readCompactUnit } from '@augmentia/shared/domain/ringState';
import { IMatchTransport, MatchEvent } from '@augmentia/shared/protocol/transport';
import { MatchPublicState } from '@augmentia/shared/simulation/matchDirector';
import { JOBS } from '@augmentia/shared/data/jobs';
import { LobbyAppController, MatchMountOptions } from './app/LobbyAppController';
import { ArenaScene } from './engine/ArenaScene';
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

const uiMount = document.body;
const arenaScene = new ArenaScene();

const game = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game-root',
  backgroundColor: '#0b0c12',
  antialias: true,
  scale: {
    mode: Phaser.Scale.RESIZE,
    width: window.innerWidth,
    height: window.innerHeight,
  },
  scene: [arenaScene],
});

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

function updateCombatHud(snap: CompactRingSnapshot, mySlotId: number): void {
  const me = snap.u[mySlotId];
  if (!me) return;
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
  if (state.phase === 'PREP') setTxt('txt-status', `R${state.round} 정비`);
  else if (state.phase === 'ROUND_RESULT') setTxt('txt-status', `R${state.round} 결과`);
}

function onMatchEvent(e: MatchEvent): void {
  if (e.type === 'MATCH_END') setTxt('txt-status', e.placement === 1 ? '👑 우승!' : `최종 ${e.placement}위`);
}

function mountMatch(transport: IMatchTransport, opts: MatchMountOptions): void {
  unmountMatch();
  activeTransport = transport;
  activeInput = new InputController(transport);
  unbindAudio = bindAudioToTransport(transport, (slot) => {
    const job = opts.jobOf(slot);
    return job ? JOBS[job].autoAttack.kind === 'MELEE_ARC' : false;
  });
  const myJob = opts.jobOf(transport.mySlotId) ?? 'vanguard';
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
  arenaScene.attachTransport({
    transport,
    inputCtrl: activeInput,
    hooks: {
      onHudUpdate: updateCombatHud,
      onMatchStateUpdate: onMatchState,
      onEvent: onMatchEvent,
    },
  });
}

function unmountMatch(): void {
  arenaScene.detachTransport();
  activeInput?.destroy();
  activeInput = null;
  unbindAudio?.();
  unbindAudio = null;
  activeTransport = null;
  lastState = null;
  prepView.hide();
  tooltips.setCombatActive(false);
  standings.hide();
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
  if (e.target instanceof Element && e.target.closest('[data-open-settings]')) settingsPanel.open();
});
document.getElementById('btn-leave')?.addEventListener('click', () => {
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
const app = new LobbyAppController();
void audioManager.preloadConfiguredAssets();
app.boot(firebaseConfig, uiMount, { mountMatch, unmountMatch }).catch((err: unknown) => {
  console.error(err);
  const box = document.createElement('div');
  box.className = 'boot-error';
  box.textContent = `시작하지 못했어요: ${err instanceof Error ? err.message : String(err)}`;
  document.body.appendChild(box);
});

// 개발 중 확인용
(window as unknown as { __augmentia?: unknown }).__augmentia = { game, app, arenaScene };
