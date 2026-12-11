import { JobId, SIM } from '../data/constants';
import { ArcaneArtId } from '../data/arcaneArts';
import { ARENAS, ArenaId, getArenaForRound } from '../data/arenas';
import { JOBS } from '../data/jobs';
import { computeUnitStats } from '../domain/statCalculator';
import { canCast, createStatusState, tickStatuses } from '../domain/statusEffects';
import { flareSpecFor } from '../data/flare';
import { VISION_RULES } from './vision';
import { createEntityStore } from '../domain/ringEntities';
import { createRng } from '../domain/rng';
import {
  CompactRingSnapshot,
  createIdleInput,
  encodeCompactSnapshot,
  encodeUnitStats,
  RingAction,
  RingEvent,
  RingInput,
  RingState,
  RingUnitState,
} from '../domain/ringState';
import {
  collectAugments, createAugmentListener, createBaseAugmentListener, handleAugmentTimer, onAugmentProjectileEnd, writeTotalsToCounters,
} from './augmentEngine';
import { effectiveAtkSpd, updateAutoAttack, updateProjectiles } from './autoAttackSystem';
import { tickTimers } from './damage';
import { buffedMoveSpeed, startDash, tickDashCharges, updateMovement } from './movementSystem';
import { checkRingEnd, effectiveMaxHp, forfeitRing, updateHazards } from './ringHazardSystem';
import { emitHook, HookListener, nextId, SimContext, sumHook } from './simContext';
import { createArtListener, handleCast, handleSkillTimer, onSkillProjectileHit, takeDueTimers, updateAreas, updateCasting, updateSkillMove } from './skillSystem';
import { createRebirthListener, handleRebirthTimer, onRebirthProjectileEnd, updateRebirthEntities } from './rebirthMechanics';
import { createBasePassiveListener } from './jobPassives';

// =============================================================================
// 20Hz 링 전투 오케스트레이터
//
// 한 틱 순서:
//   1) 입력 행동(대쉬 · 스킬 · 비술)   2) 상태이상 · 쿨타임 · 보호막 경과
//   3) 이동 + 돌진 스킬 적중 · 도약 착지 4) 스킬 시전 시간 → 발동
//   5) 자동 평타                         6) 투사체
//   7) 장판 · 덫 · 환생 엔티티(소환수 AI) 8) 지연 실행(끌어당김 · 낙인 폭발 등)
//   9) 각인 · 성물 · 비술 onTick 훅      10) 결계 환경(마나의 샘 · 붕괴 결계 · 용암)
//   11) 틱 증가 후 종료 판정(KO · 45초 타임아웃)
//
// 각인 · 성물 발동 효과는 listeners(HookListener)와 timerHandlers로 끼어든다.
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
export type TimerHandler = (ctx: SimContext, timer: RingState['timers'][number]) => boolean;

/** 공용 스킬 조명탄: 사거리 · 결계 안으로 당긴 지점을 잠시 밝힌다 (직업 계열별 사거리 · 반경 · 쿨타임) */
function throwFlare(ctx: SimContext, unit: RingUnitState, aimX: number, aimY: number): void {
  if ((unit.cooldowns.FLARE ?? 0) > 0 || !canCast(unit.status)) return;
  const spec = flareSpecFor(unit.jobId);
  let dx = aimX - unit.x;
  let dy = aimY - unit.y;
  const d = Math.hypot(dx, dy);
  if (d > spec.rangePx) {
    dx *= spec.rangePx / d;
    dy *= spec.rangePx / d;
  }
  let x = unit.x + dx;
  let y = unit.y + dy;
  const r = Math.hypot(x, y);
  if (r > ctx.arena.radiusPx) {
    x *= ctx.arena.radiusPx / r;
    y *= ctx.arena.radiusPx / r;
  }
  (ctx.state.flares ??= []).push({ id: nextId(ctx), ownerSlot: unit.slotId, x, y, radiusPx: spec.radiusPx, remainingSec: spec.durationSec });
  unit.cooldowns.FLARE = spec.cooldownSec;
  ctx.state.events.push({ type: 'FLARE', slot: unit.slotId, x: Math.round(x), y: Math.round(y) });
}

function createUnit(p: RingParticipant, round: number, spawn: { x: number; y: number }): RingUnitState {
  const totals = collectAugments(p);
  const stats = computeUnitStats(JOBS[p.jobId].baseStats, round, totals.mods);
  const unit: RingUnitState = {
    slotId: p.slotId, jobId: p.jobId, artId: p.artId, isBot: p.isBot, alive: true,
    x: spawn.x, y: spawn.y, facingRad: Math.atan2(-spawn.y, -spawn.x), lookRad: Math.atan2(-spawn.y, -spawn.x),
    hp: stats.maxHp, mods: totals.mods, stats,
    shields: [], status: createStatusState(),
    cooldowns: { Q: 0, E: 0, R: 0, DASH: 0, ART: 0, FLARE: 0 },
    dashCharges: 1 + totals.extraDashCharges, maxDashCharges: 1 + totals.extraDashCharges,
    autoAttackCdSec: 0, postAttackSlowSec: 0, postAttackSlowPct: 0,
    windup: null, dash: null, displacement: null, portalCdSec: 0,
    actionCode: 0, actionSeq: 0, lastInputSeq: 0, input: createIdleInput(),
    damageDealt: 0, damageTaken: 0, counters: {},
    loadout: { engravings: [...p.engravings], armory: [...p.armory], mythicRelic: p.mythicRelic },
    trail: [],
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
    flares: [],
    entities: createEntityStore(),
    hazard: { barrierRadiusPx: arena.radiusPx, crystals: [], crystalSpawnIndex: 0 },
    timers: [],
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
  /** 다음에 스냅샷에 스탯을 실을 틱 (1초마다) */
  private nextStatsTick = 0;
  /** 끝난 뒤 최종 스탯(준 · 받은 피해)을 한 번 실었나 */
  private endStatsSent = false;
  private castHandler: CastHandler | null = handleCast;
  private timerHandlers: TimerHandler[] = [handleSkillTimer, handleRebirthTimer, handleAugmentTimer];

  constructor(stateOrOptions: RingState | CreateRingOptions, listeners: HookListener[] = []) {
    this.state = 'units' in stateOrOptions ? stateOrOptions : createRingState(stateOrOptions);
    this.ctx = {
      state: this.state,
      arena: ARENAS[this.state.arenaId],
      listeners: [createBaseAugmentListener(), createAugmentListener(), createArtListener(), createBasePassiveListener(), createRebirthListener(), ...listeners],
      dt: 1 / SIM.TICK_RATE,
      onSkillProjectileHit,
      onProjectileEnd: (ctx, p) => {
        onRebirthProjectileEnd(ctx, p);
        onAugmentProjectileEnd(ctx, p);
        for (const fn of this.projectileEndHandlers) fn(ctx, p);
      },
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

  addTimerHandler(fn: TimerHandler): void {
    this.timerHandlers.push(fn);
  }

  private projectileEndHandlers: ((ctx: SimContext, p: RingState['projectiles'][number]) => void)[] = [];

  addProjectileEndHandler(fn: (ctx: SimContext, p: RingState['projectiles'][number]) => void): void {
    this.projectileEndHandlers.push(fn);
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

    // 0) 바라보는 방향 (시야): 조준 지점이 몸에서 조금이라도 떨어져 있으면 그쪽
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (!unit?.alive) continue;
      const ax = unit.input.aimX - unit.x;
      const ay = unit.input.aimY - unit.y;
      if (ax * ax + ay * ay > 64) unit.lookRad = Math.atan2(ay, ax);
    }

    // 1) 행동
    for (const slot of s.slots) {
      const unit = s.units[slot];
      const actions = this.pending.get(slot);
      this.pending.delete(slot);
      if (!unit?.alive || !actions) continue;
      for (const a of actions) {
        if (a.kind === 'DASH') startDash(ctx, unit, a.dirX, a.dirY);
        else if (a.kind === 'FLARE') throwFlare(ctx, unit, a.aimX, a.aimY);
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

    // 3~6) 이동 · 시전 · 평타 · 투사체
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (!unit) continue;
      const ended = updateMovement(ctx, unit);
      updateSkillMove(ctx, unit, ended);
    }
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (unit) updateCasting(ctx, unit);
    }
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (unit) updateAutoAttack(ctx, unit);
    }
    updateProjectiles(ctx);

    // 7~8) 장판 · 엔티티 · 지연 실행
    updateAreas(ctx);
    updateRebirthEntities(ctx);
    for (const t of takeDueTimers(ctx)) {
      for (const handle of this.timerHandlers) if (handle(ctx, t)) break;
    }

    // 6) 훅
    for (const slot of s.slots) {
      const unit = s.units[slot];
      if (unit?.alive) emitHook(ctx, (l) => l.onTick?.(ctx, unit, ctx.dt));
    }

    // 7) 환경 · 조명탄
    updateHazards(ctx);
    if (s.flares && s.flares.length > 0) {
      for (const f of s.flares) f.remainingSec -= ctx.dt;
      s.flares = s.flares.filter((f) => f.remainingSec > 0);
    }

    // 평타 · 스킬을 쓴 유닛은 잠깐 상대에게 드러난다 (안개 속에서 쏘고 숨을 수 없게)
    for (const e of s.events) {
      if (e.type !== 'AUTO_FIRE' && e.type !== 'CAST') continue;
      const u = s.units[e.slot];
      if (u) u.revealUntilSec = now + VISION_RULES.ATTACK_REVEAL_SEC;
    }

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

  /**
   * 네트워크용 압축 스냅샷. 스탯(s)은 1초에 한 번 · 끝났을 때 한 번 · withStats일 때만 싣는다
   * (관전 대상을 바꿨을 때처럼 바로 스탯이 필요하면 withStats)
   */
  snapshot(withStats = false): CompactRingSnapshot {
    const snap = encodeCompactSnapshot(this.state);
    const endOnce = this.ended && !this.endStatsSent;
    if (withStats || endOnce || (!this.ended && this.state.tick >= this.nextStatsTick)) {
      if (this.ended) this.endStatsSent = true;
      this.nextStatsTick = this.state.tick + SIM.TICK_RATE;
      snap.s = this.statsSnapshot();
    }
    return snap;
  }

  /** 슬롯별 스탯 (공속 · 흡혈 · 이속은 지금 걸린 버프 · 디버프 반영) */
  statsSnapshot(): Record<number, number[]> {
    const ctx = this.ctx;
    const out: Record<number, number[]> = {};
    for (const slot of this.state.slots) {
      const u = this.state.units[slot];
      if (!u) continue;
      out[slot] = encodeUnitStats(u, {
        maxHp: effectiveMaxHp(u),
        atkSpd: effectiveAtkSpd(ctx, u),
        omnivamp: Math.min(0.6, u.stats.omnivamp + sumHook(ctx, (l) => l.bonusOmnivamp?.(ctx, u))),
        moveSpd: buffedMoveSpeed(ctx, u),
      });
    }
    return out;
  }
}
