import { SIM } from '../data/constants';
import { RingProjectile, RingTimer, RingUnitState } from '../domain/ringState';
import { damageMinionsInRadius, hitWithSkill } from './damage';
import { dist } from './geometry';
import { nextId, opponentOf, SimContext } from './simContext';

// 스킬 시스템 · 환생 기믹 · 각인 효과가 함께 쓰는 기본 동작 (투사체 생성 · 원형 판정 · 지연 실행)

const UNIT_R = SIM.UNIT_RADIUS_PX;

export function spawnSkillProjectile(
  ctx: SimContext, unit: RingUnitState, sourceId: string, x: number, y: number, dir: number,
  speed: number, radius: number, range: number, damage: number, damageType: RingProjectile['damageType'],
  pierce: boolean, applies: RingProjectile['applies'], delaySec = 0, kind: RingProjectile['kind'] = 'SKILL'
): RingProjectile {
  // 연사(지연 발사)는 같은 경로 뒤쪽에서 출발시켜 시간차를 만든다
  const back = speed * delaySec;
  const p: RingProjectile = {
    id: nextId(ctx), ownerSlot: unit.slotId, kind, sourceId,
    x: x + Math.cos(dir) * (UNIT_R - back), y: y + Math.sin(dir) * (UNIT_R - back), dirRad: dir,
    speedPx: speed, radiusPx: radius, remainingRangePx: range + back,
    damage, damageType, isCrit: false, pierce, hitSlots: [], applies,
    homingTargetSlot: null, homingTurnRadPerSec: 0, homingElapsedSec: 0, homingTurnedRad: 0, homingActive: false,
    cleavable: false,
  };
  ctx.state.projectiles.push(p);
  return p;
}

export function circleHit(
  ctx: SimContext, unit: RingUnitState, sourceId: string, x: number, y: number, r: number,
  damage: number, damageType: RingProjectile['damageType'], applies: RingProjectile['applies'], wallSlamStunSec = 0,
  kind: 'SKILL' | 'ART' | 'AUGMENT' = 'SKILL'
): boolean {
  const opp = opponentOf(ctx, unit.slotId);
  let hit = false;
  if (opp?.alive && dist(x, y, opp.x, opp.y) <= r + UNIT_R) {
    hitWithSkill(ctx, unit, opp, { kind, sourceId, damage, damageType, applies, isAoe: true, fromX: x, fromY: y, wallSlamStunSec });
    hit = true;
  }
  if (damage > 0) damageMinionsInRadius(ctx, unit.slotId, x, y, r, damage);
  return hit;
}

export function pushTimer(ctx: SimContext, t: RingTimer): void {
  ctx.state.timers.push(t);
}

