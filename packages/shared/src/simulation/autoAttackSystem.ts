import { COMBAT_RULES, SIM } from '../data/constants';
import { JOBS } from '../data/jobs';
import { canAttack, canMove, isStealthed } from '../domain/statusEffects';
import { effectiveMoveSpeed } from './movementSystem';
import { canSeePoint, canSeeUnit } from './vision';
import { ACTION_CODE, RingProjectile, RingUnitState } from '../domain/ringState';
import { MinionEntity } from '../domain/ringEntities';
import { breakStealth, dealDamage, hurtMinion, rawDamage, rollCrit } from './damage';
import { angleDiff, angleTo, dist, pushOutOfCircle } from './geometry';
import { DamageInfo, emitHook, nextId, opponentOf, SimContext, sumHook } from './simContext';
import { hitCrystal } from './ringHazardSystem';

// =============================================================================
// 하이브리드 자동 평타 (가이드 3장 ①)
//   근접: 선딜 0.15초 부채꼴 스윙 — 선딜 동안 범위 밖으로 나가면 회피
//   원거리: 약한 유도 투사체 — 75px 이내 · 비행 0.14초 · 누적 22° 중 하나면 유도 해제(직선)
//   평타 직후 0.2초 이속 감소: 근접 15% / 원거리 42%
//   근접 돌파 스텝 무적 중 적 평타 투사체에 닿으면 베어내기(투사체 소멸 + 대쉬 쿨 0.8초 1회 환급)
// =============================================================================

const UNIT_R = SIM.UNIT_RADIUS_PX;

/** 공속 (환생 패시브 · 각인 보너스 포함, 상한 적용) */
export function effectiveAtkSpd(ctx: SimContext, unit: RingUnitState): number {
  const bonus = sumHook(ctx, (l) => l.bonusAtkSpdPct?.(ctx, unit));
  const cap = Math.max(COMBAT_RULES.MAX_ATK_SPD, unit.mods.maxAtkSpdCap);
  return Math.min(cap, unit.stats.atkSpd * (1 + bonus));
}

type AutoTarget =
  | { kind: 'UNIT'; id: number; x: number; y: number }
  | { kind: 'ENTITY'; id: number; x: number; y: number }
  | { kind: 'CRYSTAL'; id: number; x: number; y: number };

/** 사거리 안의 평타 대상: 적 > 적 소환수 > 마나의 샘 */
export function findAutoTarget(ctx: SimContext, unit: RingUnitState): AutoTarget | null {
  const reach = unit.stats.attackRange + UNIT_R * 2;
  const opp = opponentOf(ctx, unit.slotId);
  // 보이는 적만 자동으로 노린다 (석주 뒤 · 시야 밖 · 수풀 · 은신)
  const viewer = { x: unit.x, y: unit.y, lookRad: unit.lookRad ?? unit.facingRad };
  if (opp?.alive && dist(unit.x, unit.y, opp.x, opp.y) <= reach
      && canSeeUnit(ctx.arena, viewer, opp.x, opp.y, isStealthed(opp.status), UNIT_R)) {
    return { kind: 'UNIT', id: opp.slotId, x: opp.x, y: opp.y };
  }
  for (const e of ctx.state.entities.list) {
    if ((e.type === 'SKELETON' || e.type === 'DEATH_KNIGHT') && e.ownerSlot !== unit.slotId && e.hp > 0) {
      if (dist(unit.x, unit.y, e.x, e.y) <= reach && canSeePoint(ctx.arena, viewer.x, viewer.y, viewer.lookRad, e.x, e.y, UNIT_R)) {
        return { kind: 'ENTITY', id: e.id, x: e.x, y: e.y };
      }
    }
  }
  for (const c of ctx.state.hazard.crystals) {
    if (dist(unit.x, unit.y, c.x, c.y) <= reach) return { kind: 'CRYSTAL', id: c.id, x: c.x, y: c.y };
  }
  return null;
}

export function updateAutoAttack(ctx: SimContext, unit: RingUnitState): void {
  if (!unit.alive) return;
  const w = unit.windup;
  if (w?.kind === 'AUTO') {
    w.remainingSec -= ctx.dt;
    if (w.remainingSec <= 0) {
      unit.windup = null;
      releaseAuto(ctx, unit, w.targetKind, w.targetId, w.facingAtStartRad);
    }
    return;
  }
  if (w || unit.dash || unit.displacement || !canAttack(unit.status)) return;
  if (unit.autoAttackCdSec > 0) return;

  const target = findAutoTarget(ctx, unit);
  if (!target) return;

  const aa = JOBS[unit.jobId].autoAttack;
  const facing = angleTo(unit.x, unit.y, target.x, target.y);
  unit.facingRad = facing;
  unit.windup = {
    kind: 'AUTO', remainingSec: aa.windupSec, slot: null, aimX: target.x, aimY: target.y,
    targetKind: target.kind, targetId: target.id, facingAtStartRad: facing, quickTap: false,
  };
  unit.autoAttackCdSec = 1 / Math.max(0.1, effectiveAtkSpd(ctx, unit));
  unit.actionCode = ACTION_CODE.AUTO;
  unit.actionSeq++;
  ctx.state.events.push({ type: 'AUTO_FIRE', slot: unit.slotId });
}

function autoDamage(unit: RingUnitState): number {
  const aa = JOBS[unit.jobId].autoAttack;
  return rawDamage(unit, { base: aa.baseDamage, adRatio: aa.adRatio, apRatio: aa.apRatio }) * (unit.counters.autoDmgMult ?? 1);
}

function releaseAuto(ctx: SimContext, unit: RingUnitState, kind: AutoTarget['kind'] | null, id: number, facingAtStart: number): void {
  const aa = JOBS[unit.jobId].autoAttack;
  breakStealth(unit);
  unit.postAttackSlowSec = COMBAT_RULES.AUTO_ATTACK_SLOW_SEC;
  unit.postAttackSlowPct = aa.kind === 'MELEE_ARC' ? COMBAT_RULES.AUTO_ATTACK_SLOW_MELEE_PCT : COMBAT_RULES.AUTO_ATTACK_SLOW_RANGED_PCT;

  const reach = unit.stats.attackRange + UNIT_R * 2;

  if (aa.kind === 'MELEE_ARC') {
    // 부채꼴: 선딜 시작 때 바라본 방향 기준, 지금 위치가 사거리 · 각도 안이어야 맞는다
    const inArc = (x: number, y: number) =>
      dist(unit.x, unit.y, x, y) <= reach &&
      Math.abs(angleDiff(facingAtStart, angleTo(unit.x, unit.y, x, y))) <= ((aa.arcDeg / 2) * Math.PI) / 180;

    const opp = opponentOf(ctx, unit.slotId);
    if (kind === 'UNIT' && opp?.alive && inArc(opp.x, opp.y)) {
      applyAutoHit(ctx, unit, opp);
    } else if (kind === 'ENTITY') {
      const e = ctx.state.entities.list.find((x) => x.id === id);
      if (e && (e.type === 'SKELETON' || e.type === 'DEATH_KNIGHT') && inArc(e.x, e.y)) damageMinion(ctx, unit.slotId, e, autoDamage(unit));
    } else if (kind === 'CRYSTAL') {
      const c = ctx.state.hazard.crystals.find((x) => x.id === id);
      if (c && inArc(c.x, c.y)) hitCrystal(ctx, c.id, unit.slotId);
    }
    return;
  }

  // 원거리: 유닛이면 지금 움직임을 이어 간다고 보고 만나는 지점을 노림(좌우 무빙 대응) + 약한 유도
  let tx = unit.x + Math.cos(facingAtStart) * 100;
  let ty = unit.y + Math.sin(facingAtStart) * 100;
  let homingTarget: number | null = null;
  if (kind === 'UNIT') {
    const t = ctx.state.units[id];
    if (t) {
      const lead = leadPoint(ctx, unit, t, aa.projectileSpeedPx);
      tx = lead.x;
      ty = lead.y;
      // 앞을 내다보고 쐈으면 유도하지 않는다 (유도가 지금 위치로 꺾어 예측을 망치므로). 서 있는 대상만 약한 유도
      homingTarget = lead.x === t.x && lead.y === t.y ? t.slotId : null;
    }
  } else if (kind === 'ENTITY') {
    const e = ctx.state.entities.list.find((x) => x.id === id);
    if (e) { tx = e.x; ty = e.y; }
  } else if (kind === 'CRYSTAL') {
    const c = ctx.state.hazard.crystals.find((x) => x.id === id);
    if (c) { tx = c.x; ty = c.y; }
  }
  const dir = angleTo(unit.x, unit.y, tx, ty);
  unit.facingRad = dir;
  const p: RingProjectile = {
    id: nextId(ctx), ownerSlot: unit.slotId, kind: 'AUTO', sourceId: 'auto',
    x: unit.x + Math.cos(dir) * UNIT_R, y: unit.y + Math.sin(dir) * UNIT_R, dirRad: dir,
    speedPx: aa.projectileSpeedPx, radiusPx: aa.projectileRadiusPx, remainingRangePx: reach + 60,
    damage: autoDamage(unit), damageType: aa.damageType, isCrit: false, pierce: false, hitSlots: [], applies: [],
    homingTargetSlot: homingTarget, homingTurnRadPerSec: aa.homingTurnRadPerSec,
    homingElapsedSec: 0, homingTurnedRad: 0, homingActive: homingTarget !== null, cleavable: true,
  };
  ctx.state.projectiles.push(p);
}

/** 예측 조준이 내다보는 최대 시간 (너무 먼 곳을 노리지 않게) */
const LEAD_MAX_SEC = 1.0;

/**
 * 원거리 평타 예측 조준: 대상이 지금 이동 입력대로 계속 움직인다고 보고 투사체와 만나는 지점.
 * 한 방향으로 계속 움직이면 맞고(측정: 한 방향 무빙 적중 약 80%), 날아오는 동안 방향을 바꾸거나 대쉬하면 피할 수 있다.
 * (최근 평균 속도로 예측하는 방식도 시험했지만 방향을 바꾼 직후에 늦게 따라가 적중률이 더 낮았다)
 */
function leadPoint(ctx: SimContext, shooter: RingUnitState, t: RingUnitState, speed: number): { x: number; y: number } {
  let vx = 0;
  let vy = 0;
  if (canMove(t.status) && !t.dash && !t.displacement && t.windup?.kind !== 'CAST') {
    const len = Math.hypot(t.input.moveX, t.input.moveY);
    if (len > 0.01) {
      const v = (effectiveMoveSpeed(ctx, t) * Math.min(1, len)) / len;
      vx = t.input.moveX * v;
      vy = t.input.moveY * v;
    }
  }
  if (vx === 0 && vy === 0) return { x: t.x, y: t.y };
  // |대상 + 속도·τ − 쏘는 사람| = 투사체 속도·τ 인 τ (투사체가 더 빠르므로 양수 해가 하나)
  const dx = t.x - shooter.x;
  const dy = t.y - shooter.y;
  const a = vx * vx + vy * vy - speed * speed;
  const b = 2 * (dx * vx + dy * vy);
  const c = dx * dx + dy * dy;
  const disc = b * b - 4 * a * c;
  if (a >= 0 || disc < 0) return { x: t.x, y: t.y };
  const tau = Math.min(LEAD_MAX_SEC, Math.max(0, (-b - Math.sqrt(disc)) / (2 * a)));
  return { x: t.x + vx * tau, y: t.y + vy * tau };
}

/** 평타 적중: 치명 판정 → 피해 → 적중 훅 */
export function applyAutoHit(ctx: SimContext, source: RingUnitState, target: RingUnitState, baseOverride?: number): number {
  const info: DamageInfo = { kind: 'AUTO', sourceId: 'auto', damageType: JOBS[source.jobId].autoAttack.damageType, isCrit: false, isAoe: false };
  const forced = ctx.listeners.some((l) => l.forceCrit?.(ctx, source, target, info));
  info.isCrit = forced || rollCrit(ctx, source);
  let amount = baseOverride ?? autoDamage(source);
  if (info.isCrit) amount *= source.stats.critMultiplier;
  const dealt = dealDamage(ctx, source.slotId, target.slotId, amount, info);
  if (dealt > 0) {
    emitHook(ctx, (l) => l.onAutoHit?.(ctx, source, target, dealt));
    if (info.isCrit) emitHook(ctx, (l) => l.onCrit?.(ctx, source, target));
  }
  delete source.counters.justUnstealthed;
  return dealt;
}

/** 소환수 피해 (방어 없음). 0이 되면 파괴 훅 */
export function damageMinion(ctx: SimContext, sourceSlot: number, e: MinionEntity, amount: number): void {
  hurtMinion(ctx, sourceSlot, e, amount);
}

// ---------------------------------------------------------------- 투사체

export function updateProjectiles(ctx: SimContext): void {
  const dt = ctx.dt;
  const survivors: RingProjectile[] = [];

  for (const p of ctx.state.projectiles) {
    // 약한 유도와 해제 조건
    if (p.homingActive && p.homingTargetSlot !== null) {
      const t = ctx.state.units[p.homingTargetSlot];
      if (!t?.alive) {
        p.homingActive = false;
      } else {
        const d = dist(p.x, p.y, t.x, t.y);
        if (
          d <= COMBAT_RULES.HOMING_LOCKOFF_DIST_PX ||
          p.homingElapsedSec >= COMBAT_RULES.HOMING_MAX_DURATION_SEC ||
          p.homingTurnedRad >= COMBAT_RULES.HOMING_MAX_TOTAL_TURN_RAD
        ) {
          p.homingActive = false;
        } else {
          const want = angleDiff(p.dirRad, angleTo(p.x, p.y, t.x, t.y));
          const maxTurn = Math.min(p.homingTurnRadPerSec * dt, COMBAT_RULES.HOMING_MAX_TOTAL_TURN_RAD - p.homingTurnedRad);
          const turn = Math.max(-maxTurn, Math.min(maxTurn, want));
          p.dirRad += turn;
          p.homingTurnedRad += Math.abs(turn);
        }
      }
      p.homingElapsedSec += dt;
    }

    const step = p.speedPx * dt;
    p.x += Math.cos(p.dirRad) * step;
    p.y += Math.sin(p.dirRad) * step;
    p.remainingRangePx -= step;

    if (projectileStep(ctx, p) && p.remainingRangePx > 0) survivors.push(p);
    else ctx.onProjectileEnd?.(ctx, p);
  }
  ctx.state.projectiles = survivors;
}

/** 충돌 처리. 계속 날아가면 true */
function projectileStep(ctx: SimContext, p: RingProjectile): boolean {
  // 석주 · 결계 벽
  for (const pl of ctx.arena.pillars) {
    if (pushOutOfCircle(p.x, p.y, p.radiusPx, pl.x, pl.y, pl.radiusPx).hit) return false;
  }
  if (Math.hypot(p.x, p.y) > ctx.arena.radiusPx) return false;

  // 적 유닛
  const target = opponentOf(ctx, p.ownerSlot);
  if (target?.alive && !p.hitSlots.includes(target.slotId) && dist(p.x, p.y, target.x, target.y) <= p.radiusPx + UNIT_R) {
    // 근접 돌파 스텝 무적 중 → 평타 투사체 베어내기
    if (p.cleavable && target.dash?.source === 'DASH' && target.dash.type === 'MELEE' && target.dash.invulnRemainingSec > 0) {
      if (!target.dash.cleaveRefunded) {
        target.dash.cleaveRefunded = true;
        target.cooldowns.DASH = Math.max(0, target.cooldowns.DASH - meleeCleaveRefund(target));
      }
      ctx.state.events.push({ type: 'CLEAVE', slot: target.slotId });
      return false;
    }
    const source = ctx.state.units[p.ownerSlot];
    if (source) {
      if (p.kind === 'AUTO') applyAutoHit(ctx, source, target, p.damage);
      else onSkillProjectileHit(ctx, source, target, p);
    }
    p.hitSlots.push(target.slotId);
    if (!p.pierce) return false;
  }

  // 적 소환수: 상대 유닛을 노리고 쏜 평타는 소환수에 막히지 않는다 (몸으로 막기 과다 방지)
  const aimedAtUnit = p.kind === 'AUTO' && p.homingTargetSlot !== null;
  for (const e of aimedAtUnit ? [] : ctx.state.entities.list) {
    if ((e.type === 'SKELETON' || e.type === 'DEATH_KNIGHT') && e.ownerSlot !== p.ownerSlot && e.hp > 0) {
      if (dist(p.x, p.y, e.x, e.y) <= p.radiusPx + UNIT_R) {
        damageMinion(ctx, p.ownerSlot, e, p.damage);
        if (!p.pierce) return false;
      }
    }
  }

  // 마나의 샘 (평타만)
  if (p.kind === 'AUTO') {
    for (const c of ctx.state.hazard.crystals) {
      if (dist(p.x, p.y, c.x, c.y) <= p.radiusPx + UNIT_R) {
        hitCrystal(ctx, c.id, p.ownerSlot);
        return false;
      }
    }
  }
  return true;
}

function meleeCleaveRefund(unit: RingUnitState): number {
  const def = JOBS[unit.jobId].dash;
  return def.type === 'MELEE' ? def.cleaveCdRefundSec : 0;
}

/** 스킬 · 비술 투사체 적중: 스킬 시스템이 SimContext에 처리기를 넣어 두면 그쪽으로 넘긴다 */
function onSkillProjectileHit(ctx: SimContext, source: RingUnitState, target: RingUnitState, p: RingProjectile): void {
  if (ctx.onSkillProjectileHit) ctx.onSkillProjectileHit(ctx, source, target, p);
  else dealDamage(ctx, source.slotId, target.slotId, p.damage, { kind: p.kind === 'ART' ? 'ART' : 'SKILL', sourceId: p.sourceId, damageType: p.damageType, isCrit: false, isAoe: false });
}
