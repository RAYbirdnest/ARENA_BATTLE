// =============================================================================
// LocalBotTransport — 네트워크 없이 브라우저 안에서 매치를 돌리는 IMatchTransport
//
// 1) 8인 토너먼트: 나(슬롯 0) + 봇 7명. MatchDirector가 정비 · 전투 · 탈락을 진행하고,
//    모든 링(내 링 + 봇끼리 링)을 실시간 20Hz로 함께 돌린다 — 내 판이 끝나거나 탈락하면 다른 판을 관전.
// 2) 1v1 연습전: 링 하나만, 끝나면 3초 뒤 새 상대로 다시 시작 (보상 없음).
//
// Firebase · Colyseus 통신이 붙어도 UI와 Phaser 씬은 IMatchTransport만 보므로 그대로 쓴다.
// =============================================================================

import { JobId, MATCH_RULES, SIM } from '@augmentia/shared/data/constants';
import { ArcaneArtId, DEFAULT_ART_IDS } from '@augmentia/shared/data/arcaneArts';
import { ArenaId } from '@augmentia/shared/data/arenas';
import { JOB_IDS } from '@augmentia/shared/data/jobs';
import { createIdleInput, RingInput } from '@augmentia/shared/domain/ringState';
import { createRng, nextInt, pickOne, shuffled } from '@augmentia/shared/domain/rng';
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
import { MatchDirector, MatchPublicState, Pairing } from '@augmentia/shared/simulation/matchDirector';
import { RingSimulator } from '@augmentia/shared/simulation/ringSimulator';
import type { CompactRingSnapshot } from '@augmentia/shared/domain/ringState';
import type { CosmeticLook } from '@augmentia/shared/data/cosmetics';
import { randomBotLook } from '../engine/rendering/cosmeticLooks';
import { BOT_REPLIES, QUICK_CHAT_BY_ID, QUICK_CHAT_RULES } from '@augmentia/shared/data/quickChat';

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

const BOT_NAMES = [
  '잿빛기사', '달그림자', '룬술사', '바람궁수', '서리마녀', '붉은도끼', '망령지기', '칠흑단검',
  '은빛방패', '별똥별', '폭풍전야', '이끼정령', '황혼사냥꾼', '불씨', '고요한칼', '푸른불꽃',
];

const TICK_MS = 1000 / SIM.TICK_RATE;
/** 정비 · 결과 단계에서 매치 상태를 보내는 간격 (타이머 표시용) */
const STATE_EMIT_MS = 250;

interface LiveRing {
  sim: RingSimulator;
  pairing: Pairing | null;
  mySlot: number;
  oppSlot: number;
  bot: BotBrain;
  reported: boolean;
}

/** 내가 없는 링 (봇끼리 · 관전용) */
interface WatchRing {
  sim: RingSimulator;
  pairing: Pairing;
  bots: BotBrain[];
  names: Record<number, string>;
  reported: boolean;
}

/** 내 판이 끝나고 다른 판 관전으로 넘어가기까지 (승패 연출을 볼 시간) */
const AUTO_SPECTATE_AFTER_MY_RING_MS = 3000;
/** 관전하던 판이 끝나고 다음 판으로 넘어가기까지 */
const AUTO_SPECTATE_NEXT_MS = 2500;
/** 전투 시작 전 3-2-1 카운트다운 (이 동안 링을 진행하지 않음) */
const COUNTDOWN_MS = 3000;

export class LocalBotTransport implements IMatchTransport {
  mySlotId = -1;

  private readonly stateEm = new Emitter<MatchPublicState>();
  private readonly snapEm = new Emitter<CompactRingSnapshot>();
  private readonly eventEm = new Emitter<MatchEvent>();
  private readonly connEm = new Emitter<ConnectionState>();

  private mode: 'IDLE' | 'TOURNAMENT' | 'DUEL' = 'IDLE';
  private director: MatchDirector | null = null;
  private ring: LiveRing | null = null;
  private others: WatchRing[] = [];
  private spectateId: string | null = null;
  /** 이 시각이 되면 (보고 있는 판이 끝났을 때) 진행 중인 다른 판으로 관전을 옮긴다 */
  private autoSpectateAt = 0;
  /** 내 순위(MATCH_END)를 보냈나 — 탈락 뒤에도 대회가 끝날 때까지 루프는 돈다 */
  private myResultSent = false;
  private latestInput: RingInput = createIdleInput();
  private loopId: number | null = null;
  private lastLoopAt = 0;
  private tickDebtMs = 0;
  private lastStateEmitAt = 0;
  private matchEnded = false;
  private duelOpts: LocalDuelOptions | null = null;
  private duelRestartAt = 0;
  /** 빠른 채팅: 슬롯별 마지막 시각 · 봇이 보낼 답 (루프에서 시간이 되면 보냄 — 일시정지 중엔 멈춤) */
  private chatAt = new Map<number, number>();
  private botChats: { at: number; slot: number; chatId: number }[] = [];
  /** 연습전 외형 (토너먼트는 매치 상태의 선수 외형) */
  private duelLooks: Record<number, CosmeticLook> = {};
  /** 이 시각 전에는 링을 진행하지 않는다 (카운트다운) */
  private combatStartAt = 0;
  /** 탭이 숨겨진 시각 (0이면 진행 중). 로컬 게임은 탭을 내리면 멈춘다 */
  private pausedAt = 0;
  private duelCount = 0;
  private botDifficulty: BotDifficulty = 'NORMAL';
  private seedRng = createRng(Date.now() & 0x7fffffff);

  // ---------------------------------------------------------------- 시작

  /** 8인 토너먼트 (나 + 봇 7명) */
  startTournament(opts: LocalTournamentOptions): void {
    this.stop();
    const seed = opts.seed ?? nextInt(this.seedRng, 0x7fffffff);
    const rng = createRng(seed);
    const names = shuffled(rng, BOT_NAMES);
    this.botDifficulty = opts.botDifficulty;
    this.mySlotId = 0;
    this.mode = 'TOURNAMENT';
    this.matchEnded = false;
    this.myResultSent = false;
    this.director = MatchDirector.create({
      matchId: `local-${seed}`,
      seed,
      nowMs: Date.now(),
      players: [
        {
          slotId: 0, uid: null, name: opts.myName, isBot: false, jobId: opts.myJob, artId: opts.myArt,
          unlockedArts: opts.unlockedArts, unlockedEngravings: opts.unlockedEngravings, fateStones: opts.fateStones,
          ...(opts.myLook ? { look: opts.myLook } : {}),
        },
        ...Array.from({ length: MATCH_RULES.MAX_PLAYERS - 1 }, (_, i) => {
          const jobId = pickOne(rng, JOB_IDS) ?? 'vanguard';
          return {
            slotId: i + 1,
            uid: null,
            name: names[i] ?? `봇${i + 1}`,
            isBot: true,
            jobId,
            artId: pickOne(rng, DEFAULT_ART_IDS) ?? 'blink',
            unlockedArts: [...DEFAULT_ART_IDS],
            unlockedEngravings: [],
            fateStones: 0,
            look: randomBotLook(rng, jobId),
          };
        }),
      ],
    });
    this.connEm.emit('CONNECTED');
    this.emitState(true);
    this.eventEm.emit({ type: 'PHASE', phase: this.director.state.phase, round: this.director.state.round });
    this.startLoop();
  }

  /** 1v1 연습전 (끝나면 3초 뒤 새 상대) */
  startLocalDuel(opts: LocalDuelOptions): void {
    this.stop();
    this.mode = 'DUEL';
    this.duelOpts = opts;
    this.mySlotId = 0;
    this.matchEnded = false;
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
    this.ring = { sim, pairing: null, mySlot: 0, oppSlot: 1, bot: new BotBrain(1, seed, o.botDifficulty ?? 'NORMAL'), reported: false };
    this.duelLooks = { 0: o.myLook ?? {}, 1: randomBotLook(this.seedRng, botJob) };
    this.latestInput = createIdleInput(this.latestInput.seq);
    this.combatStartAt = Date.now() + COUNTDOWN_MS;
    this.emitRingStart({ 0: o.myName ?? '나', 1: `연습 상대 (${this.duelCount}전)` });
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
    if (!this.director || this.mode !== 'TOURNAMENT') return;
    this.director.applyCommand(this.mySlotId, cmd, Date.now());
    this.emitState(true);
  }

  sendInput(input: RingInput): void {
    this.latestInput = input;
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
    const opp = this.ring && !this.ring.sim.ended ? this.ring.oppSlot : null;
    const alive = this.director?.state.players.filter((p) => p.isBot && !p.eliminated).map((p) => p.slotId) ?? [];
    const replier = opp !== null && opp !== MATCH_RULES.ECHO_SLOT ? opp : this.mode === 'DUEL' ? 1 : pickOne(this.seedRng, alive);
    const options = BOT_REPLIES[chatId];
    if (replier === undefined || replier === null || !options || Math.random() > 0.45) return;
    const reply = options[Math.floor(Math.random() * options.length)];
    if (reply !== undefined) this.botChats.push({ at: Date.now() + 700 + Math.random() * 900, slot: replier, chatId: reply });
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
    return this.spectateId;
  }

  spectateRings(): SpectateRingInfo[] {
    return this.others.map((w) => ({
      ringId: w.sim.state.ringId,
      slots: w.sim.state.slots,
      names: w.names,
      winnerSlot: w.sim.ended ? w.sim.state.winnerSlot : -1,
    }));
  }

  spectate(ringId: string | null): void {
    if (this.mode !== 'TOURNAMENT') return;
    if (this.ring && !this.ring.sim.ended) return; // 내 판이 진행 중이면 관전 불가
    this.autoSpectateAt = 0;
    this.setView(ringId);
  }

  /** 관전 대상 바꾸기: 씬에 알리고 그 링 스냅샷(스탯 포함)을 바로 보낸다 */
  private setView(ringId: string | null): void {
    const w = ringId ? this.others.find((o) => o.sim.state.ringId === ringId) : undefined;
    const next = w ? w.sim.state.ringId : null;
    if (next === this.spectateId) return;
    if (next === null && !this.ring) return; // 돌아갈 내 링이 없음
    this.spectateId = next;
    this.eventEm.emit({ type: 'SPECTATE', ring: w ? this.assignmentOf(w) : null });
    const sim = w?.sim ?? this.ring?.sim;
    if (sim) this.snapEm.emit(sim.snapshot(true));
  }

  private assignmentOf(w: WatchRing): RingAssignment {
    const st = w.sim.state;
    const countdownMs = Math.max(0, this.combatStartAt - Date.now());
    return {
      ringId: st.ringId, round: st.round, arenaId: st.arenaId, slots: st.slots, vsAi: true, names: w.names,
      looks: this.looksOf(st.slots), ...(countdownMs > 0 ? { countdownMs } : {}),
    };
  }

  /** 링 두 선수의 외형 (영혼 잔상은 기본 모습) */
  private looksOf(slots: readonly number[]): Record<number, CosmeticLook> {
    const out: Record<number, CosmeticLook> = {};
    for (const slot of slots) {
      const look = this.director?.player(slot)?.look;
      if (look) out[slot] = look;
    }
    return out;
  }

  /** 보고 있는 판이 끝났으면 진행 중인 다른 판으로 */
  private updateAutoSpectate(): void {
    if (!this.autoSpectateAt || Date.now() < this.autoSpectateAt) return;
    this.autoSpectateAt = 0;
    const phase = this.director?.state.phase;
    if (phase !== 'COMBAT' && phase !== 'ROUND_RESULT') return;
    const viewing = this.spectateId ? this.others.find((o) => o.sim.state.ringId === this.spectateId)?.sim : this.ring?.sim;
    if (viewing && !viewing.ended) return;
    const live = this.others.find((o) => !o.sim.ended && o.sim.state.ringId !== this.spectateId);
    if (live) this.setView(live.sim.state.ringId);
  }

  /** 현재 매치 상태 (UI가 처음 붙을 때) */
  get currentState(): MatchPublicState | null {
    return this.director ? structuredClone(this.director.state) : null;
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
    const d = this.director;
    if (d && d.state.phase !== 'ENDED') d.state.phaseEndsAt += dt;
    if (this.combatStartAt) this.combatStartAt += dt;
    if (this.duelRestartAt) this.duelRestartAt += dt;
    for (const c of this.botChats) c.at += dt;
    if (this.autoSpectateAt) this.autoSpectateAt += dt;
    this.lastLoopAt = performance.now();
    this.tickDebtMs = 0;
    this.emitState(true);
  };

  private stop(): void {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', this.onVisibility);
    this.pausedAt = 0;
    this.combatStartAt = 0;
    if (this.loopId !== null) window.clearInterval(this.loopId);
    this.loopId = null;
    this.ring = null;
    this.others = [];
    this.spectateId = null;
    this.autoSpectateAt = 0;
    this.botChats = [];
    this.chatAt.clear();
    this.director = null;
  }

  private loop(): void {
    if (this.pausedAt) return;
    const t = performance.now();
    this.tickDebtMs += Math.min(500, t - this.lastLoopAt);
    this.lastLoopAt = t;

    if (this.mode === 'TOURNAMENT') this.updateDirector();

    // 내 링: 밀린 틱만큼 진행 (최대 5틱 — 탭이 오래 멈췄다 돌아와도 한꺼번에 몰아 돌리지 않음)
    let steps = 0;
    while (this.tickDebtMs >= TICK_MS && steps < 5) {
      this.tickDebtMs -= TICK_MS;
      steps++;
      if (Date.now() < this.combatStartAt) continue; // 카운트다운 중
      this.stepRing();
      this.stepOthers();
    }
    if (steps >= 5) this.tickDebtMs = 0;
    if (steps > 0) {
      const w = this.spectateId ? this.others.find((o) => o.sim.state.ringId === this.spectateId) : undefined;
      const sim = w?.sim ?? this.ring?.sim;
      if (sim) this.snapEm.emit(sim.snapshot());
    }
    if (this.mode === 'TOURNAMENT') this.updateAutoSpectate();
    this.flushBotChats();

    if (this.mode === 'DUEL' && this.ring?.sim.ended && this.duelRestartAt > 0 && Date.now() >= this.duelRestartAt) {
      this.duelRestartAt = 0;
      this.beginDuelRing();
    }
  }

  private stepRing(): void {
    const r = this.ring;
    if (!r || r.sim.ended) return;
    r.sim.setInput(r.mySlot, this.latestInput);
    r.sim.setInput(r.oppSlot, r.bot.next(r.sim.state));
    const events = r.sim.step();
    for (const event of events) this.eventEm.emit({ type: 'RING', event });
    if (r.sim.ended) this.onMyRingEnded(r);
  }

  /** 봇끼리 링: 실시간으로 한 틱씩 (관전 중인 판이면 이벤트도 보냄) */
  private stepOthers(): void {
    for (const w of this.others) {
      if (w.sim.ended) continue;
      for (const b of w.bots) w.sim.setInput(b.slotId, b.next(w.sim.state));
      const events = w.sim.step();
      const watched = w.sim.state.ringId === this.spectateId;
      if (watched) for (const event of events) this.eventEm.emit({ type: 'RING', event, spectate: true });
      if (w.sim.ended && !w.reported) {
        w.reported = true;
        const gold: Record<number, number> = {};
        for (const slot of w.sim.state.slots) gold[slot] = w.sim.state.units[slot]?.counters.goldEarned ?? 0;
        this.director?.reportRingResult(w.pairing.ringId, w.sim.state.winnerSlot, gold);
        this.emitState(true);
        if (watched) this.autoSpectateAt = Date.now() + AUTO_SPECTATE_NEXT_MS;
      }
    }
  }

  private onMyRingEnded(r: LiveRing): void {
    if (r.reported) return;
    r.reported = true;
    if (this.mode === 'DUEL') {
      this.duelRestartAt = Date.now() + 3000;
      return;
    }
    this.autoSpectateAt = Date.now() + AUTO_SPECTATE_AFTER_MY_RING_MS;
    // 상대 봇이 가끔 한마디 (이기면 놀리고, 지면 인사)
    if (r.oppSlot !== MATCH_RULES.ECHO_SLOT && Math.random() < 0.35) {
      const won = r.sim.state.winnerSlot === r.oppSlot;
      const pool = won ? [102, 8, 2] : [2, 105, 3];
      this.botChats.push({ at: Date.now() + 900 + Math.random() * 700, slot: r.oppSlot, chatId: pool[Math.floor(Math.random() * pool.length)] ?? 2 });
    }
    if (this.director && r.pairing) {
      const gold: Record<number, number> = {};
      for (const slot of r.sim.state.slots) gold[slot] = r.sim.state.units[slot]?.counters.goldEarned ?? 0;
      this.director.reportRingResult(r.pairing.ringId, r.sim.state.winnerSlot, gold);
      this.emitState(true);
    }
  }

  private updateDirector(): void {
    const d = this.director;
    if (!d || this.matchEnded) return;
    const now = Date.now();
    const upd = d.update(now);

    if (upd.startedRings.length > 0) this.startRings(upd.startedRings);
    if (upd.phaseChanged) {
      if (d.state.phase === 'PREP') {
        this.ring = null;
        this.others = [];
        this.autoSpectateAt = 0;
        if (this.spectateId !== null) {
          this.spectateId = null;
          this.eventEm.emit({ type: 'SPECTATE', ring: null });
        }
      }
      this.eventEm.emit({ type: 'PHASE', phase: d.state.phase, round: d.state.round });
    }
    for (const slot of upd.eliminated) {
      const p = d.player(slot);
      this.eventEm.emit({ type: 'ELIMINATED', slotId: slot, placement: p?.placement ?? 0 });
    }
    if (upd.phaseChanged || upd.eliminated.length > 0 || now - this.lastStateEmitAt >= STATE_EMIT_MS) {
      this.emitState(upd.phaseChanged);
    }

    // 내가 탈락했거나 매치가 끝나면 내 순위 확정. 탈락이면 대회가 끝날 때까지 계속 돌려 관전할 수 있게 한다
    const me = d.player(this.mySlotId);
    const over = d.state.phase === 'ENDED';
    if (me && !this.myResultSent && (me.eliminated || over)) {
      this.myResultSent = true;
      this.emitState(true);
      this.eventEm.emit({ type: 'MATCH_END', placement: me.placement || 1, roundWins: me.roundWins, canSpectate: !over });
    }
    if (over) {
      this.matchEnded = true;
      this.emitState(true);
      // 링 화면은 결과 창이 뜰 때까지 남겨 둔다
      if (this.loopId !== null) window.clearInterval(this.loopId);
      this.loopId = null;
    }
  }

  private startRings(pairings: Pairing[]): void {
    const d = this.director;
    if (!d) return;
    // 3-2-1 카운트다운: 모든 링이 같이 시작. 전투 마감도 그만큼 미룬다
    this.combatStartAt = Date.now() + COUNTDOWN_MS;
    d.state.phaseEndsAt += COUNTDOWN_MS;
    for (const pr of pairings) {
      const parts = d.buildRingParticipants(pr);
      const seed = nextInt(this.seedRng, 0x7fffffff);
      const sim = new RingSimulator({ ringId: pr.ringId, round: d.state.round, seed, participants: parts });
      const mine = parts.some((p) => p.slotId === this.mySlotId);
      if (mine) {
        const opp = parts.find((p) => p.slotId !== this.mySlotId)!;
        this.ring = { sim, pairing: pr, mySlot: this.mySlotId, oppSlot: opp.slotId, bot: new BotBrain(opp.slotId, seed, this.botDifficulty), reported: false };
        this.latestInput = createIdleInput(this.latestInput.seq);
        const names: Record<number, string> = {};
        for (const p of parts) {
          names[p.slotId] = p.slotId === MATCH_RULES.ECHO_SLOT ? pr.echoName ?? '영혼 잔상' : d.player(p.slotId)?.name ?? `슬롯${p.slotId}`;
        }
        this.emitRingStart(names);
      } else {
        // 봇끼리: 실시간으로 함께 돌린다 (관전용)
        const bots = parts.map((p) => new BotBrain(p.slotId, seed + p.slotId, this.botDifficulty));
        const names: Record<number, string> = {};
        for (const p of parts) {
          names[p.slotId] = p.slotId === MATCH_RULES.ECHO_SLOT ? pr.echoName ?? '영혼 잔상' : d.player(p.slotId)?.name ?? `슬롯${p.slotId}`;
        }
        this.others.push({ sim, pairing: pr, bots, names, reported: false });
      }
    }
    // 이미 탈락해서 내 링이 없으면 바로 관전
    if (!this.ring && this.others.length > 0) this.autoSpectateAt = Date.now() + 300;
  }

  private emitRingStart(names: Record<number, string>): void {
    const r = this.ring;
    if (!r) return;
    const ring: RingAssignment = {
      ringId: r.sim.state.ringId,
      round: r.sim.state.round,
      arenaId: r.sim.state.arenaId,
      slots: r.sim.state.slots,
      vsAi: true,
      names,
      countdownMs: Math.max(0, this.combatStartAt - Date.now()),
      looks: this.mode === 'DUEL' ? this.duelLooks : this.looksOf(r.sim.state.slots),
    };
    this.eventEm.emit({ type: 'RING_START', ring });
    this.snapEm.emit(r.sim.snapshot(true));
  }

  private emitState(force: boolean): void {
    if (!this.director) return;
    const now = Date.now();
    if (!force && now - this.lastStateEmitAt < STATE_EMIT_MS) return;
    this.lastStateEmitAt = now;
    this.stateEm.emit(structuredClone(this.director.state));
  }
}
