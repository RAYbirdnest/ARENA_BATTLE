import { SIM } from '../data/constants';
import { JOBS } from '../data/jobs';
import { applyStatus, canDash, canMove, getMoveSpeedMultiplier, hasStatus } from '../domain/statusEffects';
import { ACTION_CODE, ActiveDashState, RingUnitState } from '../domain/ringState';
import { angleTo, circleInLine, clampInsideCircle, dist, lerp, normalize, pushOutOfCircle } from './geometry';
import { emitHook, nowSec, opponentOf, SimContext, sumHook } from './simContext';

// =============================================================================
// 이동 · 2타입 대쉬 · 강제 이동(넉백 · 끌어당김) · 벽꿍 · 지형(석주 · 바람길 · 차원문)
// =============================================================================

const UNIT_R = SIM.UNIT_RADIUS_PX;
const FEAR_SPEED_MULT = 0.7;

/** 둔화 · 가속 · 각인 보너스를 반영한 이속 (평타 뒤 감속은 제외 — 스탯 창 표시용) */
export function buffedMoveSpeed(ctx: SimContext, unit: RingUnitState): number {
  const spd = unit.stats.moveSpd * getMoveSpeedMultiplier(unit.status);
  return Math.max(0, spd * (1 + sumHook(ctx, (l) => l.bonusMoveSpdPct?.(ctx, unit))));
}

export function effectiveMoveSpeed(ctx: SimContext, unit: RingUnitState): number {
  let spd = buffedMoveSpeed(ctx, unit);
  if (unit.postAttackSlowSec > 0) spd *= 1 - unit.postAttackSlowPct;
  return Math.max(0, spd);
}

/** 석주 · 결계 벽 충돌. 부딪혔으면 true */
export function resolveTerrain(ctx: SimContext, unit: RingUnitState): boolean {
  let hit = false;
  for (const p of ctx.arena.pillars) {
    const r = pushOutOfCircle(unit.x, unit.y, UNIT_R, p.x, p.y, p.radiusPx);
    if (r.hit) {
      unit.x = r.x;
      unit.y = r.y;
      hit = true;
    }
  }
  const c = clampInsideCircle(unit.x, unit.y, UNIT_R, ctx.arena.radiusPx);
  if (c.hit) {
    unit.x = c.x;
    unit.y = c.y;
    hit = true;
  }
  return hit;
}

/** 대쉬 쿨타임 (각인 · 성물 감소 반영) */
export function dashCooldownSec(unit: RingUnitState): number {
  return JOBS[unit.jobId].dash.cooldownSec * (1 - Math.min(0.8, unit.counters.dashCdrPct ?? 0));
}

/** 충전 회복: 쿨이 끝나면 1회 충전, 아직 덜 찼으면 다시 쿨 시작 */
export function tickDashCharges(unit: RingUnitState): void {
  if (unit.dashCharges < unit.maxDashCharges && unit.cooldowns.DASH <= 0) {
    unit.dashCharges++;
    if (unit.dashCharges < unit.maxDashCharges) unit.cooldowns.DASH = dashCooldownSec(unit);
  }
}

/** Space 대쉬 시작. 근접은 적 방향(±45°)이면 추격 보너스 */
export function startDash(ctx: SimContext, unit: RingUnitState, dirX: number, dirY: number): boolean {
  if (!unit.alive || unit.dashCharges <= 0 || unit.dash || unit.displacement) return false;
  if (unit.windup?.kind === 'CAST' || !canDash(unit.status)) return false;

  const def = JOBS[unit.jobId].dash;
  let n = normalize(dirX, dirY);
  if (n.len === 0) n = { x: Math.cos(unit.facingRad), y: Math.sin(unit.facingRad), len: 1 };

  let distance = def.distancePx;
  let chase = false;
  if (def.type === 'MELEE') {
    const opp = opponentOf(ctx, unit.slotId);
    if (opp?.alive) {
      const to = normalize(opp.x - unit.x, opp.y - unit.y);
      if (to.len > 0 && n.x * to.x + n.y * to.y >= Math.cos(Math.PI / 4)) {
        chase = true;
        distance += def.chaseBonusPx;
      }
    }
  }

  const fromX = unit.x;
  const fromY = unit.y;
  unit.dash = {
    type: def.type, fromX, fromY, toX: fromX + n.x * distance, toY: fromY + n.y * distance,
    elapsedSec: 0, durationSec: def.invulnSec, invulnRemainingSec: def.invulnSec,
    chase, cleaveRefunded: false, source: 'DASH', skillId: null, skillHitDone: false,
  };
  applyStatus(unit.status, { kind: 'INVULNERABLE', durationSec: def.invulnSec }, { nowSec: nowSec(ctx), tenacity: 0, sourceSlot: unit.slotId });

  if (unit.dashCharges === unit.maxDashCharges) unit.cooldowns.DASH = dashCooldownSec(unit);
  unit.dashCharges--;
  if (unit.windup?.kind === 'AUTO') unit.windup = null;
  unit.facingRad = Math.atan2(n.y, n.x);
  unit.actionCode = ACTION_CODE.DASH;
  unit.actionSeq++;
  ctx.state.events.push({ type: 'DASH', slot: unit.slotId });
  emitHook(ctx, (l) => l.onDash?.(ctx, unit, fromX, fromY));
  return true;
}

/** 돌진 · 도약 스킬 이동 (무적 없음, 끝나면 스킬 시스템이 착지 처리) */
export function startSkillMove(unit: RingUnitState, toX: number, toY: number, durationSec: number, skillId: string): void {
  unit.dash = {
    type: JOBS[unit.jobId].dash.type, fromX: unit.x, fromY: unit.y, toX, toY,
    elapsedSec: 0, durationSec: Math.max(0.05, durationSec), invulnRemainingSec: 0,
    chase: false, cleaveRefunded: false, source: 'SKILL', skillId, skillHitDone: false,
  };
}

/**
 * 넉백(fromX, fromY에서 멀어짐) · 끌어당김(가까워짐).
 * CC가 막히면 false. 벽꿍 기절 시간이 있으면 벽 · 석주에 부딪힐 때 기절.
 */
export function applyDisplacement(
  ctx: SimContext, target: RingUnitState, kind: 'KNOCKBACK' | 'PULL',
  fromX: number, fromY: number, distancePx: number, durationSec: number, sourceSlot: number, wallSlamStunSec = 0
): boolean {
  const res = applyStatus(target.status, { kind, durationSec, distancePx }, { nowSec: nowSec(ctx), tenacity: target.stats.tenacity, sourceSlot });
  if (!res.applied) return false;
  let n = normalize(target.x - fromX, target.y - fromY);
  if (n.len === 0) n = { x: 1, y: 0, len: 1 };
  const sign = kind === 'KNOCKBACK' ? 1 : -1;
  const dur = Math.max(0.05, res.durationSec);
  target.displacement = {
    vx: (sign * n.x * distancePx) / dur, vy: (sign * n.y * distancePx) / dur,
    remainingSec: dur, sourceSlot, wallSlamStunSec,
  };
  target.dash = null;
  target.windup = null;
  ctx.state.events.push({ type: 'STATUS', slot: target.slotId, kind });
  return true;
}

/**
 * 유닛 1명 이동 처리. 이번 틱에 끝난 스킬 이동이 있으면 돌려준다(착지 판정용).
 */
export function updateMovement(ctx: SimContext, unit: RingUnitState): ActiveDashState | null {
  if (!unit.alive) return null;
  const dt = ctx.dt;

  // 1) 대쉬 · 스킬 이동
  const d = unit.dash;
  if (d) {
    d.elapsedSec += dt;
    d.invulnRemainingSec = Math.max(0, d.invulnRemainingSec - dt);
    const t = Math.min(1, d.elapsedSec / d.durationSec);
    unit.x = lerp(d.fromX, d.toX, t);
    unit.y = lerp(d.fromY, d.toY, t);
    resolveTerrain(ctx, unit);
    if (t >= 1) {
      unit.dash = null;
      if (d.source === 'DASH') finishDash(ctx, unit, d);
      return d.source === 'SKILL' ? d : null;
    }
    return null;
  }

  // 2) 강제 이동
  const disp = unit.displacement;
  if (disp) {
    unit.x += disp.vx * dt;
    unit.y += disp.vy * dt;
    disp.remainingSec -= dt;
    const hit = resolveTerrain(ctx, unit);
    if (hit && disp.wallSlamStunSec > 0) {
      applyStatus(unit.status, { kind: 'STUN', durationSec: disp.wallSlamStunSec }, { nowSec: nowSec(ctx), tenacity: unit.stats.tenacity, sourceSlot: disp.sourceSlot });
      ctx.state.events.push({ type: 'STATUS', slot: unit.slotId, kind: 'STUN' });
      unit.displacement = null;
    } else if (disp.remainingSec <= 0) {
      unit.displacement = null;
    }
    return null;
  }

  // 3) 일반 이동 · 공포
  const speed = effectiveMoveSpeed(ctx, unit);
  if (hasStatus(unit.status, 'FEAR')) {
    const fear = unit.status.list.find((s) => s.kind === 'FEAR');
    const src = fear ? ctx.state.units[fear.sourceSlot] : undefined;
    const away = src ? normalize(unit.x - src.x, unit.y - src.y) : { x: 1, y: 0, len: 1 };
    unit.x += away.x * speed * FEAR_SPEED_MULT * dt;
    unit.y += away.y * speed * FEAR_SPEED_MULT * dt;
    unit.facingRad = Math.atan2(away.y, away.x);
  } else if (canMove(unit.status) && unit.windup?.kind !== 'CAST') {
    const n = normalize(unit.input.moveX, unit.input.moveY);
    if (n.len > 0) {
      const mag = Math.min(1, n.len);
      unit.x += n.x * speed * mag * dt;
      unit.y += n.y * speed * mag * dt;
      if (!unit.windup) unit.facingRad = Math.atan2(n.y, n.x);
    }
  }

  // 4) 지형: 바람길 · 차원문
  for (const lane of ctx.arena.windLanes) {
    const dir = angleTo(lane.from.x, lane.from.y, lane.to.x, lane.to.y);
    const len = dist(lane.from.x, lane.from.y, lane.to.x, lane.to.y);
    if (circleInLine(unit.x, unit.y, 0, lane.from.x, lane.from.y, dir, len, lane.widthPx)) {
      unit.x += Math.cos(dir) * lane.pushPxPerSec * dt;
      unit.y += Math.sin(dir) * lane.pushPxPerSec * dt;
    }
  }
  if (unit.portalCdSec <= 0) {
    for (const pair of ctx.arena.portals) {
      const inA = dist(unit.x, unit.y, pair.a.x, pair.a.y) <= pair.radiusPx;
      const inB = !inA && dist(unit.x, unit.y, pair.b.x, pair.b.y) <= pair.radiusPx;
      if (inA || inB) {
        const to = inA ? pair.b : pair.a;
        unit.x = to.x;
        unit.y = to.y;
        unit.portalCdSec = pair.cooldownSec;
        break;
      }
    }
  }

  resolveTerrain(ctx, unit);
  return null;
}

function finishDash(ctx: SimContext, unit: RingUnitState, d: ActiveDashState): void {
  const def = JOBS[unit.jobId].dash;
  if (def.type === 'RANGED') {
    unit.autoAttackCdSec = 0;
  } else if (d.chase) {
    applyStatus(unit.status, { kind: 'HASTE', durationSec: def.chaseHasteSec, magnitude: def.chaseHastePct }, { nowSec: nowSec(ctx), tenacity: 0, sourceSlot: unit.slotId });
  }
}
