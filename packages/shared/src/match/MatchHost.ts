// =============================================================================
// MatchHost — 8인 토너먼트를 실제로 돌리는 쪽 (통신과 무관, DOM 없음)
//
// MatchDirector(정비 · 대진 · 탈락)와 모든 링(RingSimulator, 20Hz)을 함께 돌린다.
// 봇 · 영혼 잔상 · 접속이 끊긴 사람은 BotBrain이 대신 조종한다.
//
// 쓰는 곳:
//   - LocalBotTransport    : 브라우저 안에서 혼자 (나 + 봇 7명)
//   - OnlineMatchTransport : Firebase 1단계 — 방장 브라우저가 이걸 돌리고 결과를 RTDB로 보낸다
//   - (2단계) Colyseus 방  : 서버가 이걸 그대로 돌린다 — 방장 개념이 사라질 뿐 이 파일은 그대로
//
// 방장 이어받기: checkpoint()(매치 상태 + 전투 명단 + 링별 남은 체력)를 받아 resume()으로 이어서 돌린다.
// 전투 중에 이어받으면 진행 중이던 판은 남은 체력 비율로 승패를 정하고 다음 라운드로 넘어간다.
// 시간은 모두 now()(서버 기준 ms)로 잰다.
// =============================================================================

import { MATCH_RULES, SIM } from '../data/constants';
import type { CosmeticLook } from '../data/cosmetics';
import { createIdleInput, CompactRingSnapshot, RingEvent, RingInput } from '../domain/ringState';
import { createRng, nextInt, RngState } from '../domain/rng';
import type { ClientCommand } from '../protocol/transport';
import { BotBrain, BotDifficulty } from '../simulation/botController';
import { MatchDirector, MatchDirectorOptions, MatchPhase, MatchPublicState, Pairing } from '../simulation/matchDirector';
import { RingSimulator } from '../simulation/ringSimulator';

const TICK_MS = 1000 / SIM.TICK_RATE;
/** 전투 시작 전 3-2-1 카운트다운 (이 동안 링을 진행하지 않음) */
export const COMBAT_COUNTDOWN_MS = 3000;

/** 이번 라운드 한 판의 정보 (화면에 띄울 이름 · 외형) */
export interface RingInfo {
  ringId: string;
  round: number;
  arenaId: string;
  slots: [number, number];
  names: Record<number, string>;
  looks: Record<number, CosmeticLook>;
}

/** 전투 시작 때 정해지는 이번 라운드 판 목록 */
export interface CombatRoster {
  round: number;
  /** 카운트다운이 끝나고 링이 움직이기 시작하는 시각 */
  startAt: number;
  rings: RingInfo[];
}

/** 방장이 바뀔 때 넘겨주는 상태 */
export interface MatchCheckpoint {
  state: MatchPublicState;
  roster: CombatRoster | null;
  /** 링 → 슬롯 → 남은 체력 비율 (0~1) */
  ringHp: Record<string, Record<number, number>>;
}

export interface MatchHostListener {
  /** 매치 상태가 바뀜 (정비 명령 · 페이즈 · 판 결과) */
  onStateChanged?(): void;
  onPhase?(phase: MatchPhase, round: number): void;
  onEliminated?(slotId: number, placement: number): void;
  onCombatStart?(roster: CombatRoster): void;
  /** 매 틱, 그 판에서 일어난 일 (효과음 · 피해 숫자) */
  onRingEvents?(ringId: string, events: RingEvent[]): void;
  onRingEnded?(ringId: string, winnerSlot: number): void;
  onEnded?(): void;
}

export interface MatchHostOptions {
  now: () => number;
  botDifficulty: BotDifficulty;
  countdownMs?: number;
}

interface HostRing {
  info: RingInfo;
  sim: RingSimulator;
  pairing: Pairing;
  bots: Map<number, BotBrain>;
  reported: boolean;
  snap: { tick: number; snap: CompactRingSnapshot } | null;
  /** 가장 최근 스탯 묶음과 그 틱 (스냅샷을 드문드문 보내는 쪽이 놓치지 않게) */
  stats: CompactRingSnapshot['s'];
  statsTick: number;
}

export class MatchHost {
  readonly director: MatchDirector;
  roster: CombatRoster | null = null;
  private rings: HostRing[] = [];
  private readonly inputs = new Map<number, RingInput>();
  /** 링에 넣는 입력 순번 (사람 · 봇이 바뀌어도 늘 증가) */
  private readonly feedSeq = new Map<number, number>();
  private readonly rng: RngState;
  private lastAt: number;
  private debt = 0;
  private finished = false;

  private constructor(
    director: MatchDirector,
    private readonly opts: MatchHostOptions,
    private readonly listener: MatchHostListener,
  ) {
    this.director = director;
    this.rng = createRng((director.state.rngState ^ 0x5bd1e995) >>> 0);
    this.lastAt = opts.now();
  }

  static create(dir: Omit<MatchDirectorOptions, 'nowMs'>, opts: MatchHostOptions, listener: MatchHostListener = {}): MatchHost {
    return new MatchHost(MatchDirector.create({ ...dir, nowMs: opts.now() }), opts, listener);
  }

  /** 다른 방장이 돌리던 매치를 이어서 (전투 중이었다면 남은 판은 체력 비율로 정리) */
  static resume(cp: MatchCheckpoint, opts: MatchHostOptions, listener: MatchHostListener = {}): MatchHost {
    const h = new MatchHost(MatchDirector.resume(cp.state), opts, listener);
    const s = h.director.state;
    if (s.phase === 'COMBAT') {
      for (const pr of s.pairings) {
        if (pr.winnerSlot !== undefined) continue;
        const hp = cp.ringHp[pr.ringId] ?? {};
        const a = pr.p1Slot;
        const b = pr.isSpiritEcho ? MATCH_RULES.ECHO_SLOT : pr.p2Slot;
        const ha = hp[a] ?? 0.5;
        const hb = hp[b] ?? 0.5;
        const winner = ha === hb ? (nextInt(h.rng, 2) === 0 ? a : b) : ha > hb ? a : b;
        h.director.reportRingResult(pr.ringId, winner);
      }
    }
    h.roster = s.phase === 'COMBAT' ? cp.roster : null;
    return h;
  }

  get state(): MatchPublicState {
    return this.director.state;
  }

  get isEnded(): boolean {
    return this.finished;
  }

  // ---------------------------------------------------------------- 입력

  /** 사람의 최신 전투 입력 (행동은 다음 틱에 한 번만 쓰인다) */
  setInput(slot: number, input: RingInput): void {
    const prev = this.inputs.get(slot);
    // 아직 안 쓴 행동이 남아 있으면 이어 붙인다 (틱보다 입력이 자주 올 때)
    const carry = prev && prev.actions.length > 0 ? prev.actions : [];
    this.inputs.set(slot, carry.length > 0 ? { ...input, actions: [...carry, ...input.actions] } : input);
  }

  applyCommand(slot: number, cmd: ClientCommand): boolean {
    const res = this.director.applyCommand(slot, cmd, this.opts.now());
    if (res.ok) this.listener.onStateChanged?.();
    return res.ok;
  }

  /** 접속 끊김 · 복귀 (끊긴 사람은 봇이 조종, 정비는 시간이 되면 자동 선택) */
  setConnected(slot: number, connected: boolean): void {
    const p = this.director.player(slot);
    if (!p || p.connected === connected) return;
    this.director.setConnected(slot, connected);
    // 돌아온 사람은 멈춘 상태에서 시작 (끊기기 전 마지막 이동 입력으로 달려가지 않게)
    if (connected) this.inputs.set(slot, createIdleInput());
    this.listener.onStateChanged?.();
  }

  /** 탭을 내렸다 돌아왔을 때 (로컬 전용): 멈춘 시간만큼 모든 마감을 미룬다 */
  shiftTime(dtMs: number): void {
    const s = this.director.state;
    if (s.phase !== 'ENDED') s.phaseEndsAt += dtMs;
    if (this.roster) this.roster.startAt += dtMs;
    this.lastAt = this.opts.now();
    this.debt = 0;
    this.listener.onStateChanged?.();
  }

  // ---------------------------------------------------------------- 진행

  /** 자주 부른다 (20Hz 이상). 페이즈를 넘기고 밀린 틱만큼 링을 돌린다 */
  update(): void {
    if (this.finished) return;
    const now = this.opts.now();
    this.debt += Math.max(0, Math.min(500, now - this.lastAt));
    this.lastAt = now;
    this.updateDirector(now);
    if (this.finished) return;

    let steps = 0;
    while (this.debt >= TICK_MS && steps < 5) {
      this.debt -= TICK_MS;
      steps++;
      if (this.roster && now < this.roster.startAt) continue; // 카운트다운
      for (const r of this.rings) this.stepRing(r);
    }
    if (steps >= 5) this.debt = 0;
  }

  private updateDirector(now: number): void {
    const d = this.director;
    const upd = d.update(now);
    if (upd.startedRings.length > 0) this.startRings(upd.startedRings, now);
    if (upd.phaseChanged) {
      if (d.state.phase === 'PREP') {
        this.rings = [];
        this.roster = null;
      }
      this.listener.onPhase?.(d.state.phase, d.state.round);
    }
    for (const slot of upd.eliminated) this.listener.onEliminated?.(slot, d.player(slot)?.placement ?? 0);
    if (upd.phaseChanged || upd.eliminated.length > 0) this.listener.onStateChanged?.();
    if (d.state.phase === 'ENDED') {
      this.finished = true;
      this.listener.onEnded?.();
    }
  }

  private startRings(pairings: Pairing[], now: number): void {
    const d = this.director;
    const countdown = this.opts.countdownMs ?? COMBAT_COUNTDOWN_MS;
    // 3-2-1: 모든 링이 같이 시작하고, 전투 마감도 그만큼 미룬다
    d.state.phaseEndsAt += countdown;
    this.rings = [];
    for (const pr of pairings) {
      const parts = d.buildRingParticipants(pr);
      const seed = nextInt(this.rng, 0x7fffffff);
      const sim = new RingSimulator({ ringId: pr.ringId, round: d.state.round, seed, participants: parts });
      const names: Record<number, string> = {};
      const looks: Record<number, CosmeticLook> = {};
      const bots = new Map<number, BotBrain>();
      for (const p of parts) {
        names[p.slotId] = p.slotId === MATCH_RULES.ECHO_SLOT ? pr.echoName ?? '영혼 잔상' : d.player(p.slotId)?.name ?? `슬롯${p.slotId}`;
        const look = d.player(p.slotId)?.look;
        if (look) looks[p.slotId] = look;
        // 사람이 끊기면 바로 대신할 수 있게 모든 자리에 봇을 둔다
        bots.set(p.slotId, new BotBrain(p.slotId, seed + p.slotId, this.opts.botDifficulty));
        if (this.isHuman(p.slotId)) this.inputs.set(p.slotId, createIdleInput());
      }
      const st = sim.state;
      const info: RingInfo = { ringId: pr.ringId, round: st.round, arenaId: st.arenaId, slots: [st.slots[0], st.slots[1]], names, looks };
      this.rings.push({ info, sim, pairing: pr, bots, reported: false, snap: null, stats: undefined, statsTick: -1 });
    }
    this.roster = { round: d.state.round, startAt: now + countdown, rings: this.rings.map((r) => r.info) };
    this.listener.onCombatStart?.(this.roster);
  }

  /** 사람이 직접 조종하는 자리인가 (봇 · 잔상 · 끊긴 사람이면 false) */
  isHuman(slot: number): boolean {
    const p = this.director.player(slot);
    return !!p && !p.isBot && p.connected;
  }

  private feed(r: HostRing, slot: number, input: RingInput): void {
    const seq = (this.feedSeq.get(slot) ?? 0) + 1;
    this.feedSeq.set(slot, seq);
    r.sim.setInput(slot, { ...input, seq });
  }

  private stepRing(r: HostRing): void {
    if (r.sim.ended) return;
    for (const slot of r.info.slots) {
      if (this.isHuman(slot)) {
        const inp = this.inputs.get(slot) ?? createIdleInput();
        this.feed(r, slot, inp);
        if (inp.actions.length > 0) this.inputs.set(slot, { ...inp, actions: [] });
      } else {
        const bot = r.bots.get(slot);
        if (bot) this.feed(r, slot, bot.next(r.sim.state));
      }
    }
    const events = r.sim.step();
    if (events.length > 0) this.listener.onRingEvents?.(r.info.ringId, events);
    if (r.sim.ended && !r.reported) {
      r.reported = true;
      const gold: Record<number, number> = {};
      for (const slot of r.sim.state.slots) gold[slot] = r.sim.state.units[slot]?.counters.goldEarned ?? 0;
      this.director.reportRingResult(r.pairing.ringId, r.sim.state.winnerSlot, gold);
      this.listener.onRingEnded?.(r.info.ringId, r.sim.state.winnerSlot);
      this.listener.onStateChanged?.();
    }
  }

  // ---------------------------------------------------------------- 내보내기

  ringInfos(): (RingInfo & { winnerSlot: number })[] {
    return this.rings.map((r) => ({ ...r.info, winnerSlot: r.sim.ended ? r.sim.state.winnerSlot : -1 }));
  }

  /** 이 슬롯이 이번 라운드에 뛰는 판 */
  ringIdOf(slot: number): string | null {
    return this.rings.find((r) => r.info.slots.includes(slot))?.info.ringId ?? null;
  }

  ringEnded(ringId: string): boolean {
    return this.rings.find((r) => r.info.ringId === ringId)?.sim.ended ?? true;
  }

  /** 그 판의 지금 스냅샷 (틱마다 한 번만 만들어 여러 곳이 같이 쓴다). withStats: 스탯을 지금 바로 */
  snapshot(ringId: string, withStats = false): CompactRingSnapshot | null {
    const r = this.rings.find((x) => x.info.ringId === ringId);
    if (!r) return null;
    const tick = r.sim.state.tick;
    if (withStats) {
      const snap = r.sim.snapshot(true);
      r.snap = { tick, snap };
      r.stats = snap.s;
      r.statsTick = tick;
      return snap;
    }
    if (r.snap?.tick !== tick) {
      const snap = r.sim.snapshot();
      r.snap = { tick, snap };
      if (snap.s) {
        r.stats = snap.s;
        r.statsTick = tick;
      }
    }
    return r.snap.snap;
  }

  /** afterTick 이후에 나온 스탯 (드문드문 보내는 쪽이 붙여 보낼 것) */
  statsSince(ringId: string, afterTick: number): { tick: number; stats: NonNullable<CompactRingSnapshot['s']> } | null {
    const r = this.rings.find((x) => x.info.ringId === ringId);
    if (!r || !r.stats || r.statsTick <= afterTick) return null;
    return { tick: r.statsTick, stats: r.stats };
  }

  /** 링별 남은 체력 비율 (방장 이어받기용) */
  ringHp(): Record<string, Record<number, number>> {
    const out: Record<string, Record<number, number>> = {};
    for (const r of this.rings) {
      const hp: Record<number, number> = {};
      for (const slot of r.info.slots) {
        const u = r.sim.state.units[slot];
        if (u) hp[slot] = Math.round((Math.max(0, u.hp) / Math.max(1, u.stats.maxHp)) * 1000) / 1000;
      }
      out[r.info.ringId] = hp;
    }
    return out;
  }

  checkpoint(): MatchCheckpoint {
    return { state: this.director.state, roster: this.roster, ringHp: this.ringHp() };
  }
}
