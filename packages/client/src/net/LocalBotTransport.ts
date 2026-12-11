// =============================================================================
// LocalBotTransport — 네트워크 없이 브라우저 안에서 매치를 돌리는 IMatchTransport
//
// 1) 8인 토너먼트: 나(슬롯 0) + 봇 7명. MatchHost(shared)가 정비 · 전투 · 탈락과 모든 링을 20Hz로 돌리고,
//    TournamentView가 화면용 이벤트(내 판 시작 · 관전 · 순위)로 바꾼다. 온라인 방장도 같은 두 부품을 쓴다.
// 2) 1v1 연습전: 링 하나만, 끝나면 3초 뒤 새 상대로 다시 시작 (보상 없음).
// =============================================================================

import { JobId, MATCH_RULES, SIM } from '@augmentia/shared/data/constants';
import { ArcaneArtId, DEFAULT_ART_IDS } from '@augmentia/shared/data/arcaneArts';
import { ArenaId } from '@augmentia/shared/data/arenas';
import { JOB_IDS } from '@augmentia/shared/data/jobs';
import { createIdleInput, RingInput } from '@augmentia/shared/domain/ringState';
import { createRng, nextInt, pickOne, RngState, shuffled } from '@augmentia/shared/domain/rng';
import {
  ClientCommand,
  ConnectionState,
  Emitter,
  IMatchTransport,
  MatchEvent,
  RingAssignment,
  SpectateRingInfo,
  Unsubscribe,
} from '@augmentia/shared/protocol/transport';
import { BotBrain, BotDifficulty } from '@augmentia/shared/simulation/botController';
import { MatchPublicState, PlayerSeed } from '@augmentia/shared/simulation/matchDirector';
import { RingSimulator } from '@augmentia/shared/simulation/ringSimulator';
import { COMBAT_COUNTDOWN_MS, MatchHost } from '@augmentia/shared/match/MatchHost';
import type { CompactRingSnapshot } from '@augmentia/shared/domain/ringState';
import type { CosmeticLook } from '@augmentia/shared/data/cosmetics';
import { randomBotLook } from '../engine/rendering/cosmeticLooks';
import { BOT_REPLIES, QUICK_CHAT_BY_ID, QUICK_CHAT_RULES } from '@augmentia/shared/data/quickChat';
import { TournamentView } from './TournamentView';

export interface LocalTournamentOptions {
  myName: string;
  myJob: JobId;
  myArt: ArcaneArtId;
  unlockedArts: ArcaneArtId[];
  unlockedEngravings: string[];
  /** 로비에서 투입한 운명석 (리롤 주사위 +) */
  fateStones: number;
  botDifficulty: BotDifficulty;
  seed?: number;
  /** 내 외형 (전투 화면 표시) */
  myLook?: CosmeticLook;
}

export interface LocalDuelOptions {
  playerJob: JobId;
  playerArt: ArcaneArtId;
  /** 비우면 매번 무작위 */
  botJob?: JobId;
  arenaId?: ArenaId;
  round?: number;
  botDifficulty?: BotDifficulty;
  myName?: string;
  myLook?: CosmeticLook;
}


export const BOT_NAMES = [
  '잿빛기사', '달그림자', '룬술사', '바람궁수', '서리마녀', '붉은도끼', '망령지기', '칠흑단검',
  '은빛방패', '별똥별', '폭풍전야', '이끼정령', '황혼사냥꾼', '불씨', '고요한칼', '푸른불꽃',
];

/** 빈자리를 채울 봇 (온라인 매칭도 같이 씀) */
export function botSeeds(rng: RngState, fromSlot: number, count: number, takenNames: readonly string[] = []): PlayerSeed[] {
  const names = shuffled(rng, BOT_NAMES.filter((n) => !takenNames.includes(n)));
  return Array.from({ length: count }, (_, i) => {
    const jobId = pickOne(rng, JOB_IDS) ?? 'vanguard';
    return {
      slotId: fromSlot + i,
      uid: null,
      name: names[i] ?? `봇${fromSlot + i}`,
      isBot: true,
      jobId,
      artId: pickOne(rng, DEFAULT_ART_IDS) ?? 'blink',
      unlockedArts: [...DEFAULT_ART_IDS],
      unlockedEngravings: [],
      fateStones: 0,
      look: randomBotLook(rng, jobId),
    };
  });
}

const TICK_MS = 1000 / SIM.TICK_RATE;

interface DuelRing {
  sim: RingSimulator;
  bot: BotBrain;
  reported: boolean;
}

export class LocalBotTransport implements IMatchTransport {
  mySlotId = -1;

  private readonly stateEm = new Emitter<MatchPublicState>();
  private readonly snapEm = new Emitter<CompactRingSnapshot>();
  private readonly eventEm = new Emitter<MatchEvent>();
  private readonly connEm = new Emitter<ConnectionState>();

  private mode: 'IDLE' | 'TOURNAMENT' | 'DUEL' = 'IDLE';
  private host: MatchHost | null = null;
  private view: TournamentView | null = null;
  /** 판별 마지막으로 화면에 보낸 틱 (같은 스냅샷을 두 번 보내지 않게) */
  private sentTick = new Map<string, number>();
  private duel: DuelRing | null = null;
  private latestInput: RingInput = createIdleInput();
  private loopId: number | null = null;
  private lastLoopAt = 0;
  private tickDebtMs = 0;
  private duelOpts: LocalDuelOptions | null = null;
  private duelRestartAt = 0;
  /** 빠른 채팅: 슬롯별 마지막 시각 · 봇이 보낼 답 (루프에서 시간이 되면 보냄 — 일시정지 중엔 멈춤) */
  private chatAt = new Map<number, number>();
  private botChats: { at: number; slot: number; chatId: number }[] = [];
  /** 연습전 외형 */
  private duelLooks: Record<number, CosmeticLook> = {};
  /** 이 시각 전에는 연습전 링을 진행하지 않는다 (카운트다운) */
  private combatStartAt = 0;
  /** 탭이 숨겨진 시각 (0이면 진행 중). 로컬 게임은 탭을 내리면 멈춘다 */
  private pausedAt = 0;
  private duelCount = 0;
  private seedRng = createRng(Date.now() & 0x7fffffff);

  // ---------------------------------------------------------------- 시작

  /** 8인 토너먼트 (나 + 봇 7명) */
  startTournament(opts: LocalTournamentOptions): void {
    this.stop();
    const seed = opts.seed ?? nextInt(this.seedRng, 0x7fffffff);
    const rng = createRng(seed);
    this.mySlotId = 0;
    this.mode = 'TOURNAMENT';
    const view = new TournamentView(0, {
      state: (s) => this.stateEm.emit(s),
      event: (e) => this.eventEm.emit(e),
      snap: (s) => this.snapEm.emit(s),
    }, {
      snapshot: (ringId, withStats) => this.host?.snapshot(ringId, withStats) ?? null,
      now: () => Date.now(),
    });
    this.view = view;
    this.host = MatchHost.create({
      matchId: `local-${seed}`,
      seed,
      players: [
        {
          slotId: 0, uid: null, name: opts.myName, isBot: false, jobId: opts.myJob, artId: opts.myArt,
          unlockedArts: opts.unlockedArts, unlockedEngravings: opts.unlockedEngravings, fateStones: opts.fateStones,
          ...(opts.myLook ? { look: opts.myLook } : {}),
        },
        ...botSeeds(rng, 1, MATCH_RULES.MAX_PLAYERS - 1, [opts.myName]),
      ],
    }, { now: () => Date.now(), botDifficulty: opts.botDifficulty }, {
      onStateChanged: () => this.host && view.setState(this.host.state),
      onCombatStart: (roster) => view.setRoster(roster),
      onRingEvents: (ringId, events) => view.ringEvents(ringId, events),
      onRingEnded: (ringId, winner) => this.onRingEnded(ringId, winner),
    });
    this.connEm.emit('CONNECTED');
    view.setState(this.host.state);
    this.startLoop();
  }

  /** 1v1 연습전 (끝나면 3초 뒤 새 상대) */
  startLocalDuel(opts: LocalDuelOptions): void {
    this.stop();
    this.mode = 'DUEL';
    this.duelOpts = opts;
    this.mySlotId = 0;
    this.connEm.emit('CONNECTED');
    this.beginDuelRing();
    this.startLoop();
  }

  private beginDuelRing(): void {
    const o = this.duelOpts;
    if (!o) return;
    this.duelCount++;
    const botJob = o.botJob ?? pickOne(this.seedRng, JOB_IDS.filter((j) => j !== o.playerJob)) ?? 'vanguard';
    const botArt = pickOne(this.seedRng, DEFAULT_ART_IDS) ?? 'blink';
    const seed = nextInt(this.seedRng, 0x7fffffff);
    const sim = new RingSimulator({
      ringId: `duel-${this.duelCount}`,
      round: o.round ?? 1,
      seed,
      ...(o.arenaId ? { arenaId: o.arenaId } : {}),
      participants: [
        { slotId: 0, jobId: o.playerJob, artId: o.playerArt, isBot: false, engravings: [], armory: [], mythicRelic: null, scrolls: [] },
        { slotId: 1, jobId: botJob, artId: botArt, isBot: true, engravings: [], armory: [], mythicRelic: null, scrolls: [] },
      ],
    });
    this.duel = { sim, bot: new BotBrain(1, seed, o.botDifficulty ?? 'NORMAL'), reported: false };
    this.duelLooks = { 0: o.myLook ?? {}, 1: randomBotLook(this.seedRng, botJob) };
    this.latestInput = createIdleInput(this.latestInput.seq);
    this.combatStartAt = Date.now() + COMBAT_COUNTDOWN_MS;
    const st = sim.state;
    const ring: RingAssignment = {
      ringId: st.ringId, round: st.round, arenaId: st.arenaId, slots: st.slots, vsAi: true,
      names: { 0: o.myName ?? '나', 1: `연습 상대 (${this.duelCount}전)` },
      countdownMs: COMBAT_COUNTDOWN_MS, looks: this.duelLooks,
    };
    this.eventEm.emit({ type: 'RING_START', ring });
    this.snapEm.emit(sim.snapshot(true));
  }

  // ---------------------------------------------------------------- IMatchTransport

  async joinArena(): Promise<void> {
    /* 로컬은 즉시 입장 */
  }

  leave(): void {
    this.stop();
    this.mode = 'IDLE';
    this.connEm.emit('DISCONNECTED');
  }

  sendCommand(cmd: ClientCommand): void {
    if (this.mode !== 'TOURNAMENT') return;
    this.host?.applyCommand(this.mySlotId, cmd);
  }

  sendInput(input: RingInput): void {
    if (this.mode === 'TOURNAMENT') this.host?.setInput(this.mySlotId, input);
    else this.latestInput = input;
  }

  onMatchState(cb: (state: MatchPublicState) => void): Unsubscribe {
    return this.stateEm.on(cb);
  }
  onRingSnapshot(cb: (snap: CompactRingSnapshot) => void): Unsubscribe {
    return this.snapEm.on(cb);
  }
  onEvent(cb: (event: MatchEvent) => void): Unsubscribe {
    return this.eventEm.on(cb);
  }
  onConnectionState(cb: (state: ConnectionState) => void): Unsubscribe {
    return this.connEm.on(cb);
  }

  sendChat(chatId: number): void {
    if (this.mode === 'IDLE' || !QUICK_CHAT_BY_ID[chatId]) return;
    if (!this.emitChat(this.mySlotId, chatId)) return;
    // 봇 반응: 지금 내 상대(영혼 잔상 제외), 없으면 아무 봇이 가끔
    const replier = this.mode === 'DUEL' ? 1 : this.botReplier();
    const options = BOT_REPLIES[chatId];
    if (replier === null || !options || Math.random() > 0.45) return;
    const reply = options[Math.floor(Math.random() * options.length)];
    if (reply !== undefined) this.botChats.push({ at: Date.now() + 700 + Math.random() * 900, slot: replier, chatId: reply });
  }

  private botReplier(): number | null {
    const h = this.host;
    if (!h) return null;
    const ringId = h.ringIdOf(this.mySlotId);
    const ring = ringId && !h.ringEnded(ringId) ? h.ringInfos().find((r) => r.ringId === ringId) : undefined;
    const opp = ring?.slots.find((s) => s !== this.mySlotId);
    if (opp !== undefined && opp !== MATCH_RULES.ECHO_SLOT) return opp;
    const alive = h.state.players.filter((p) => p.isBot && !p.eliminated).map((p) => p.slotId);
    return pickOne(this.seedRng, alive) ?? null;
  }

  /** 도배 제한을 지키면 CHAT 이벤트를 보내고 true */
  private emitChat(slot: number, chatId: number): boolean {
    const now = Date.now();
    if (now - (this.chatAt.get(slot) ?? 0) < QUICK_CHAT_RULES.MIN_INTERVAL_MS) return false;
    this.chatAt.set(slot, now);
    this.eventEm.emit({ type: 'CHAT', slotId: slot, chatId });
    return true;
  }

  private flushBotChats(): void {
    if (this.botChats.length === 0) return;
    const now = Date.now();
    const due = this.botChats.filter((c) => c.at <= now);
    this.botChats = this.botChats.filter((c) => c.at > now);
    for (const c of due) this.emitChat(c.slot, c.chatId);
  }

  get spectatingRingId(): string | null {
    return this.view?.spectatingRingId ?? null;
  }

  spectateRings(): SpectateRingInfo[] {
    return this.view?.spectateRings() ?? [];
  }

  spectate(ringId: string | null): void {
    if (this.mode === 'TOURNAMENT') this.view?.spectate(ringId);
  }

  /** 현재 매치 상태 (UI가 처음 붙을 때) */
  get currentState(): MatchPublicState | null {
    return this.host ? structuredClone(this.host.state) : null;
  }

  // ---------------------------------------------------------------- 루프

  private startLoop(): void {
    this.lastLoopAt = performance.now();
    this.tickDebtMs = 0;
    this.pausedAt = 0;
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility);
    // 탭이 백그라운드여도 setInterval은 (느리게나마) 돈다. requestAnimationFrame은 멈추므로 쓰지 않는다.
    this.loopId = window.setInterval(() => this.loop(), TICK_MS / 2);
  }

  /**
   * 탭이 숨겨지면 멈추고, 돌아오면 멈춘 시간만큼 정비 · 전투 마감을 미룬다.
   * (숨긴 탭은 브라우저가 타이머를 느리게 돌려 전투가 시간 제한에 걸려 무작위 승패가 나던 문제)
   * 온라인 대전은 남들이 기다릴 수 없으므로 이렇게 멈추지 않는다.
   */
  private readonly onVisibility = (): void => {
    if (document.hidden) {
      if (!this.pausedAt) this.pausedAt = Date.now();
      return;
    }
    if (!this.pausedAt) return;
    const dt = Date.now() - this.pausedAt;
    this.pausedAt = 0;
    this.host?.shiftTime(dt);
    if (this.combatStartAt) this.combatStartAt += dt;
    if (this.duelRestartAt) this.duelRestartAt += dt;
    for (const c of this.botChats) c.at += dt;
    this.lastLoopAt = performance.now();
    this.tickDebtMs = 0;
  };

  private stop(): void {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
    this.pausedAt = 0;
    this.combatStartAt = 0;
    if (this.loopId !== null) window.clearInterval(this.loopId);
    this.loopId = null;
    this.host = null;
    this.view = null;
    this.duel = null;
    this.sentTick.clear();
    this.botChats = [];
    this.chatAt.clear();
  }

  private loop(): void {
    if (this.pausedAt) return;
    if (this.mode === 'TOURNAMENT') this.loopTournament();
    else if (this.mode === 'DUEL') this.loopDuel();
    this.flushBotChats();
  }

  private loopTournament(): void {
    const h = this.host;
    const v = this.view;
    if (!h || !v) return;
    h.update();
    const id = v.viewRingId;
    if (id) {
      const snap = h.snapshot(id);
      if (snap && this.sentTick.get(id) !== snap.t) {
        this.sentTick.set(id, snap.t);
        v.frame(id, snap);
      }
    }
    v.tick();
    // 대회가 끝나면 루프를 멈춘다 (링 화면은 결과 창이 뜰 때까지 남겨 둔다)
    if (h.isEnded && this.loopId !== null) {
      window.clearInterval(this.loopId);
      this.loopId = null;
    }
  }

  private loopDuel(): void {
    const t = performance.now();
    this.tickDebtMs += Math.min(500, t - this.lastLoopAt);
    this.lastLoopAt = t;
    const r = this.duel;
    let steps = 0;
    while (this.tickDebtMs >= TICK_MS && steps < 5) {
      this.tickDebtMs -= TICK_MS;
      steps++;
      if (!r || r.sim.ended || Date.now() < this.combatStartAt) continue;
      r.sim.setInput(0, this.latestInput);
      r.sim.setInput(1, r.bot.next(r.sim.state));
      for (const event of r.sim.step()) this.eventEm.emit({ type: 'RING', event });
      if (r.sim.ended && !r.reported) {
        r.reported = true;
        this.duelRestartAt = Date.now() + 3000;
      }
    }
    if (steps >= 5) this.tickDebtMs = 0;
    if (steps > 0 && r) this.snapEm.emit(r.sim.snapshot());
    if (r?.sim.ended && this.duelRestartAt > 0 && Date.now() >= this.duelRestartAt) {
      this.duelRestartAt = 0;
      this.beginDuelRing();
    }
  }

  /** 판이 끝남: 내 판이면 상대 봇이 가끔 한마디 */
  private onRingEnded(ringId: string, winnerSlot: number): void {
    const h = this.host;
    if (!h || h.ringIdOf(this.mySlotId) !== ringId) return;
    const opp = h.ringInfos().find((r) => r.ringId === ringId)?.slots.find((s) => s !== this.mySlotId);
    if (opp === undefined || opp === MATCH_RULES.ECHO_SLOT || Math.random() >= 0.35) return;
    const pool = winnerSlot === opp ? [102, 8, 2] : [2, 105, 3];
    this.botChats.push({ at: Date.now() + 900 + Math.random() * 700, slot: opp, chatId: pool[Math.floor(Math.random() * pool.length)] ?? 2 });
  }
}
