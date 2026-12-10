import { JobId, SIM } from '../data/constants';
import { ArcaneArtId } from '../data/arcaneArts';
import { ARENAS, ArenaId, getArenaForRound } from '../data/arenas';
import { JOBS } from '../data/jobs';
import { computeUnitStats } from '../domain/statCalculator';
import { createStatusState, tickStatuses } from '../domain/statusEffects';
import { createEntityStore } from '../domain/ringEntities';
import { createRng } from '../domain/rng';
import {
  CompactRingSnapshot,
  createIdleInput,
  encodeCompactSnapshot,
  RingAction,
  RingEvent,
  RingInput,
  RingState,
  RingUnitState,
} from '../domain/ringState';
import { collectAugments, createBaseAugmentListener, writeTotalsToCounters } from './augmentEngine';
import { updateAutoAttack, updateProjectiles } from './autoAttackSystem';
import { tickTimers } from './damage';
import { startDash, tickDashCharges, updateMovement } from './movementSystem';
import { checkRingEnd, forfeitRing, updateHazards } from './ringHazardSystem';
import { emitHook, HookListener, SimContext } from './simContext';

// =============================================================================
// 20Hz 링 전투 오케스트레이터
//
// 한 틱 순서:
//   1) 입력 행동(대쉬 · 스킬) 처리   2) 상태이상 · 쿨타임 · 보호막 경과
//   3) 이동                          4) 자동 평타
//   5) 투사체                        6) 각인 · 성물 onTick 훅
//   7) 결계 환경(마나의 샘 · 붕괴 결계 · 용암)
//   8) 틱 증가 후 종료 판정(KO · 45초 타임아웃)
//
// 스킬 시전 · 환생 기믹 · 각인 발동 훅은 castHandler / listeners로 연결한다.
// =============================================================================

export interface RingParticipant {
  slotId: number;
  jobId: JobId;
  artId: ArcaneArtId;
  isBot: boolean;
  engravings: readonly string[];
  armory: readonly string[];
  mythicRelic: string | null;
  scrolls: readonly string[];
}

export interface CreateRingOptions {
  ringId: string;
  round: number;
  seed: number;
  /** 지정하지 않으면 라운드 순환 규칙 */
  arenaId?: ArenaId;
  participants: readonly [RingParticipant, RingParticipant];
}

export type CastHandler = (ctx: SimContext, unit: RingUnitState, action: Extract<RingAction, { kind: 'CAST' }>) => void;

function createUnit(p: RingParticipant, round: number, spawn: { x: number; y: number }): RingUnitState {
  const totals = collectAugments(p);
  const stats = computeUnitStats(JOBS[p.jobId].baseStats, round, totals.mods);
  const unit: RingUnitState = {
    slotId: p.slotId, jobId: p.jobId, artId: p.artId, isBot: p.isBot, alive: true,
    x: spawn.x, y: spawn.y, facingRad: Math.atan2(-spawn.y, -spawn.x),
    hp: stats.maxHp, mods: totals.mods, stats,
    shields: [], status: createStatusState(),
    cooldowns: { Q: 0, E: 0, R: 0, DASH: 0, ART: 0 },
    dashCharges: 1 + totals.extraDashCharges, maxDashCharges: 1 + totals.extraDashCharges,
    autoAttackCdSec: 0, postAttackSlowSec: 0, postAttackSlowPct: 0,
    windup: null, dash: null, displacement: null, portalCdSec: 0,
    actionCode: 0, actionSeq: 0, lastInputSeq: 0, input: createIdleInput(),
    damageDealt: 0, damageTaken: 0, counters: {},
  };
  writeTotalsToCounters(unit, totals);
  return unit;
}

export function createRingState(opts: CreateRingOptions): RingState {
  const arena = opts.arenaId ? ARENAS[opts.arenaId] : getArenaForRound(opts.round);
  const [p1, p2] = opts.participants;
  return {
    ringId: opts.ringId,
    round: opts.round,
    arenaId: arena.id,
    tick: 0,
    slots: [p1.slotId, p2.slotId],
    units: {
      [p1.slotId]: createUnit(p1, opts.round, arena.spawns[0]),
      [p2.slotId]: createUnit(p2, opts.round, arena.spawns[1]),
    },
    projectiles: [],
    areas: [],
    entities: createEntityStore(),
    hazard: { barrierRadiusPx: arena.radiusPx, crystals: [], crystalSpawnIndex: 0 },
    rng: createRng(opts.seed),
    nextId: 1,
    winnerSlot: -1,
    endReason: null,
    events: [],
  };
}

export class RingSimulator {
  readonly state: RingState;
  readonly ctx: SimContext;
  private pending = new Map<number, RingAction[]>();
  private castHandler: CastHandler | null = null;

  constructor(stateOrOptions: RingState | CreateRingOptions, listeners: HookListener[] = []) {
    this.state = 'units' in stateOrOptions ? stateOrOptions : createRingState(stateOrOptions);
    this.ctx = {
      state: this.state,
      arena: ARENAS[this.state.arenaId],
      listeners: [createBaseAugmentListener(), ...listeners],
      dt: 1 / SIM.TICK_RATE,
    };
    if (this.state.tick === 0) {
      for (const slot of this.state.slots) {
        const u = this.state.units[slot];
        if (u) emitHook(this.ctx, (l) => l.onRoundStart?.(this.ctx, u));
      }
    }
  }

  /** 스킬 · 비술 시전 처리기 연결 (스킬 시스템) */
  setCastHandler(fn: CastHandler | null): void {
    this.castHandler = fn;
  }

  addListener(listener: HookListener): void {
    this.ctx.listeners.push(listener);
  }

  get ended(): boolean {
    return this.state.winnerSlot >= 0;
  }

  /** 입력 반영. 같은 seq 이하는 무시해서 중복 전송된 행동을 한 번만 처리 */
  setInput(slot: number, input: RingInput): void {
    const unit = this.state.units[slot];
    if (!unit || input.seq < unit.lastInputSeq) return;
    unit.input = input;
    if (input.seq > unit.lastInputSeq && input.actions.length > 0) {
      const q = this.pending.get(slot) ?? [];
      q.push(...input.actions);
      this.pending.set(slot, q);
    }
    unit.lastInputSeq = input.seq;
  }

  forfeit(slot: number): void {
    forfeitRing(this.ctx, slot);
  }

  /** 한 틱 진행. 이번 틱 이벤트를 돌려준다 */
  step(): RingEvent[] {
    const s = this.state;
    if (s.winnerSlot >= 0) return [];
    s.events = [];
    const ctx = this.ctx;
    const now = s.tick / SIM.TICK_RATE;

    // 1) 행동
    for (const slot of s.slots) {
      const unit = s.units[slot];
      const actions = this.pending.get(slot);
      this.pending.delete(slot);
      if (!unit?.alive || !actions) continue;
      for (const a of actions) {
        if (a.kind === 'DASH') startDash(ctx, unit, a.dirX, a.dirY);
        else this.castHandler?.(ctx, unit, a);
      }
    }

    // 2) 경과
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (!unit) continue;
      tickStatuses(unit.status, ctx.dt, now);
      tickTimers(unit, ctx.dt);
      tickDashCharges(unit);
    }

    // 3~5) 이동 · 평타 · 투사체
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (unit) updateMovement(ctx, unit);
    }
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (unit) updateAutoAttack(ctx, unit);
    }
    updateProjectiles(ctx);

    // 6) 훅
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (unit?.alive) emitHook(ctx, (l) => l.onTick?.(ctx, unit, ctx.dt));
    }

    // 7) 환경
    updateHazards(ctx);

    // 8) 종료
    s.tick++;
    checkRingEnd(ctx);
    return s.events;
  }

  /** 끝날 때까지 돌린다 (봇전 · 테스트용). 안전장치로 최대 틱 제한 */
  runToEnd(inputFor?: (sim: RingSimulator) => void, maxTicks = SIM.TICK_RATE * 60): void {
    for (let i = 0; i < maxTicks && !this.ended; i++) {
      inputFor?.(this);
      this.step();
    }
  }

  snapshot(): CompactRingSnapshot {
    return encodeCompactSnapshot(this.state);
  }
}
