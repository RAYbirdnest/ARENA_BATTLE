// =============================================================================
// LocalBotTransport — 네트워크 없이 브라우저 안에서 매치를 돌리는 IMatchTransport
//
// 1) 8인 토너먼트: 나(슬롯 0) + 봇 7명. MatchDirector가 정비 · 전투 · 탈락을 진행하고,
//    내 링은 RingSimulator를 실시간 20Hz로, 나머지 봇끼리 링은 즉시 끝까지 계산한다.
// 2) 1v1 연습전: 링 하나만, 끝나면 3초 뒤 새 상대로 다시 시작 (보상 없음).
//
// Firebase · Colyseus 통신이 붙어도 UI와 Phaser 씬은 IMatchTransport만 보므로 그대로 쓴다.
// =============================================================================

import { COMBAT_RULES, JobId, MATCH_RULES, SIM } from '@augmentia/shared/data/constants';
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
  Unsubscribe,
} from '@augmentia/shared/protocol/transport';
import { BotBrain, BotDifficulty } from '@augmentia/shared/simulation/botController';
import { MatchDirector, MatchPublicState, Pairing } from '@augmentia/shared/simulation/matchDirector';
import { RingSimulator } from '@augmentia/shared/simulation/ringSimulator';
import type { CompactRingSnapshot } from '@augmentia/shared/domain/ringState';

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

export class LocalBotTransport implements IMatchTransport {
  mySlotId = -1;

  private readonly stateEm = new Emitter<MatchPublicState>();
  private readonly snapEm = new Emitter<CompactRingSnapshot>();
  private readonly eventEm = new Emitter<MatchEvent>();
  private readonly connEm = new Emitter<ConnectionState>();

  private mode: 'IDLE' | 'TOURNAMENT' | 'DUEL' = 'IDLE';
  private director: MatchDirector | null = null;
  private ring: LiveRing | null = null;
  private latestInput: RingInput = createIdleInput();
  private loopId: number | null = null;
  private lastLoopAt = 0;
  private tickDebtMs = 0;
  private lastStateEmitAt = 0;
  private matchEnded = false;
  private duelOpts: LocalDuelOptions | null = null;
  private duelRestartAt = 0;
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
    this.director = MatchDirector.create({
      matchId: `local-${seed}`,
      seed,
      nowMs: Date.now(),
      players: [
        {
          slotId: 0, uid: null, name: opts.myName, isBot: false, jobId: opts.myJob, artId: opts.myArt,
          unlockedArts: opts.unlockedArts, unlockedEngravings: opts.unlockedEngravings, fateStones: opts.fateStones,
        },
        ...Array.from({ length: MATCH_RULES.MAX_PLAYERS - 1 }, (_, i) => ({
          slotId: i + 1,
          uid: null,
          name: names[i] ?? `봇${i + 1}`,
          isBot: true,
          jobId: pickOne(rng, JOB_IDS) ?? 'vanguard',
          artId: pickOne(rng, DEFAULT_ART_IDS) ?? 'blink',
          unlockedArts: [...DEFAULT_ART_IDS],
          unlockedEngravings: [],
          fateStones: 0,
        })),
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
    this.latestInput = createIdleInput(this.latestInput.seq);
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

  /** 현재 매치 상태 (UI가 처음 붙을 때) */
  get currentState(): MatchPublicState | null {
    return this.director ? structuredClone(this.director.state) : null;
  }

  // ---------------------------------------------------------------- 루프

  private startLoop(): void {
    this.lastLoopAt = performance.now();
    this.tickDebtMs = 0;
    // 탭이 백그라운드여도 setInterval은 (느리게나마) 돈다. requestAnimationFrame은 멈추므로 쓰지 않는다.
    this.loopId = window.setInterval(() => this.loop(), TICK_MS / 2);
  }

  private stop(): void {
    if (this.loopId !== null) window.clearInterval(this.loopId);
    this.loopId = null;
    this.ring = null;
    this.director = null;
  }

  private loop(): void {
    const t = performance.now();
    this.tickDebtMs += Math.min(500, t - this.lastLoopAt);
    this.lastLoopAt = t;

    if (this.mode === 'TOURNAMENT') this.updateDirector();

    // 내 링: 밀린 틱만큼 진행 (최대 5틱 — 탭이 오래 멈췄다 돌아와도 한꺼번에 몰아 돌리지 않음)
    let steps = 0;
    while (this.tickDebtMs >= TICK_MS && steps < 5) {
      this.tickDebtMs -= TICK_MS;
      steps++;
      this.stepRing();
    }
    if (steps >= 5) this.tickDebtMs = 0;
    if (steps > 0 && this.ring) this.snapEm.emit(this.ring.sim.snapshot());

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

  private onMyRingEnded(r: LiveRing): void {
    if (r.reported) return;
    r.reported = true;
    if (this.mode === 'DUEL') {
      this.duelRestartAt = Date.now() + 3000;
      return;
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
      if (d.state.phase === 'PREP') this.ring = null;
      this.eventEm.emit({ type: 'PHASE', phase: d.state.phase, round: d.state.round });
    }
    for (const slot of upd.eliminated) {
      const p = d.player(slot);
      this.eventEm.emit({ type: 'ELIMINATED', slotId: slot, placement: p?.placement ?? 0 });
    }
    if (upd.phaseChanged || upd.eliminated.length > 0 || now - this.lastStateEmitAt >= STATE_EMIT_MS) {
      this.emitState(upd.phaseChanged);
    }

    // 내가 탈락했거나 매치가 끝나면 결과 확정 (남은 봇 경기는 볼 필요 없음)
    const me = d.player(this.mySlotId);
    if (me && (me.eliminated || d.state.phase === 'ENDED')) {
      this.matchEnded = true;
      this.emitState(true);
      this.eventEm.emit({ type: 'MATCH_END', placement: me.placement || 1, roundWins: me.roundWins });
      // 링 화면은 결과 창이 뜰 때까지 남겨 둔다
      if (this.loopId !== null) window.clearInterval(this.loopId);
      this.loopId = null;
    }
  }

  private startRings(pairings: Pairing[]): void {
    const d = this.director;
    if (!d) return;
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
        // 봇끼리: 바로 끝까지 계산해서 결과만 보고
        const bots = parts.map((p) => new BotBrain(p.slotId, seed + p.slotId, this.botDifficulty));
        sim.runToEnd((s) => { for (const b of bots) s.setInput(b.slotId, b.next(s.state)); }, SIM.TICK_RATE * (COMBAT_RULES.ROUND_TIMEOUT_SEC + 2));
        const gold: Record<number, number> = {};
        for (const p of parts) gold[p.slotId] = sim.state.units[p.slotId]?.counters.goldEarned ?? 0;
        d.reportRingResult(pr.ringId, sim.state.winnerSlot, gold);
      }
    }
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
    };
    this.eventEm.emit({ type: 'RING_START', ring });
    this.snapEm.emit(r.sim.snapshot());
  }

  private emitState(force: boolean): void {
    if (!this.director) return;
    const now = Date.now();
    if (!force && now - this.lastStateEmitAt < STATE_EMIT_MS) return;
    this.lastStateEmitAt = now;
    this.stateEm.emit(structuredClone(this.director.state));
  }
}
