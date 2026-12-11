import { COMBAT_RULES, SIM } from '../data/constants';
import { JOBS } from '../data/jobs';
import { canAttack } from '../domain/statusEffects';
import { ACTION_CODE, RingProjectile, RingUnitState } from '../domain/ringState';
import { MinionEntity } from '../domain/ringEntities';
import { breakStealth, dealDamage, hurtMinion, rawDamage, rollCrit } from './damage';
import { angleDiff, angleTo, dist, pushOutOfCircle } from './geometry';
import { DamageInfo, emitHook, nextId, opponentOf, SimContext, sumHook } from './simContext';
import { hitCrystal } from './ringHazardSystem';

// =============================================================================
// 평타 — 직접 조준 (스킬처럼)
//   입력의 attack(누르고 있음) + attackDir(방향)으로 공속마다 나간다. 캐릭터를 자동으로 노리거나 따라가지 않는다.
//   근접: 선딜 0.15초 부채꼴 스윙 — 선딜 시작 때 방향 기준, 그 안에 있으면 맞는다(적 · 소환수 · 마나의 샘)
//   원거리: 직선 투사체 (유도 · 예측 없음). 석주 · 소환수 · 마나의 샘에 막힌다
//   평타 직후 0.2초 이속 감소: 근접 15% / 원거리 28%
//   근접 돌파 스텝 무적 중 적 평타 투사체에 닿으면 베어내기(투사체 소멸 + 대쉬 쿨 0.8초 1회 환급)
// =============================================================================

const UNIT_R = SIM.UNIT_RADIUS_PX;

/** 공속 (환생 패시브 · 각인 보너스 포함, 상한 적용) */
export function effectiveAtkSpd(ctx: SimContext, unit: RingUnitState): number {
  const bonus = sumHook(ctx, (l) => l.bonusAtkSpdPct?.(ctx, unit));
  const cap = Math.max(COMBAT_RULES.MAX_ATK_SPD, unit.mods.maxAtkSpdCap);
  return Math.min(cap, unit.stats.atkSpd * (1 + bonus));
}

/** 평타 사거리 (몸 크기 포함) */
export function autoReach(unit: RingUnitState): number {
  return unit.stats.attackRange + UNIT_R * 2;
}

/** 지금 평타를 누르고 있으면 그 방향(라디안), 아니면 null */
function heldAttackDir(unit: RingUnitState): number | null {
  const inp = unit.input;
  if (!inp.attack) return null;
  const dx = inp.attackDirX ?? inp.aimX - unit.x;
  const dy = inp.attackDirY ?? inp.aimY - unit.y;
  return dx * dx + dy * dy < 1e-6 ? unit.facingRad : Math.atan2(dy, dx);
}

export function updateAutoAttack(ctx: SimContext, unit: RingUnitState): void {
  if (!unit.alive) return;
  const w = unit.windup;
  if (w?.kind === 'AUTO') {
    w.remainingSec -= ctx.dt;
    if (w.remainingSec <= 0) {
      unit.windup = null;
      releaseAuto(ctx, unit, w.facingAtStartRad);
    }
    return;
  }
  if (w || unit.dash || unit.displacement || !canAttack(unit.status)) return;
  if (unit.autoAttackCdSec > 0) return;

  const dir = heldAttackDir(unit);
  if (dir === null) return;

  const aa = JOBS[unit.jobId].autoAttack;
  unit.facingRad = dir;
  unit.windup = {
    kind: 'AUTO', remainingSec: aa.windupSec, slot: null,
    aimX: unit.x + Math.cos(dir) * 100, aimY: unit.y + Math.sin(dir) * 100,
    targetKind: null, targetId: -1, facingAtStartRad: dir,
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

function releaseAuto(ctx: SimContext, unit: RingUnitState, dir: number): void {
  const aa = JOBS[unit.jobId].autoAttack;
  breakStealth(unit);
  unit.postAttackSlowSec = COMBAT_RULES.AUTO_ATTACK_SLOW_SEC;
  unit.postAttackSlowPct = aa.kind === 'MELEE_ARC' ? COMBAT_RULES.AUTO_ATTACK_SLOW_MELEE_PCT : COMBAT_RULES.AUTO_ATTACK_SLOW_RANGED_PCT;

  const reach = autoReach(unit);

  if (aa.kind === 'MELEE_ARC') {
    // 부채꼴: 선딜 시작 때 방향 기준, 지금 위치가 사거리 · 각도 안이면 맞는다
    const inArc = (x: number, y: number) =>
      dist(unit.x, unit.y, x, y) <= reach &&
      Math.abs(angleDiff(dir, angleTo(unit.x, unit.y, x, y))) <= ((aa.arcDeg / 2) * Math.PI) / 180;
    const opp = opponentOf(ctx, unit.slotId);
    if (opp?.alive && inArc(opp.x, opp.y)) applyAutoHit(ctx, unit, opp);
    for (const e of ctx.state.entities.list) {
      if ((e.type === 'SKELETON' || e.type === 'DEATH_KNIGHT') && e.ownerSlot !== unit.slotId && e.hp > 0 && inArc(e.x, e.y)) {
        damageMinion(ctx, unit.slotId, e, autoDamage(unit));
      }
    }
    const crystal = ctx.state.hazard.crystals.find((c) => inArc(c.x, c.y));
    if (crystal) hitCrystal(ctx, crystal.id, unit.slotId);
    return;
  }

  // 원거리: 조준한 방향으로 곧게
  unit.facingRad = dir;
  const p: RingProjectile = {
    id: nextId(ctx), ownerSlot: unit.slotId, kind: 'AUTO', sourceId: 'auto',
    x: unit.x + Math.cos(dir) * UNIT_R, y: unit.y + Math.sin(dir) * UNIT_R, dirRad: dir,
    speedPx: aa.projectileSpeedPx, radiusPx: aa.projectileRadiusPx, remainingRangePx: reach + 60,
    damage: autoDamage(unit), damageType: aa.damageType, isCrit: false, pierce: false, hitSlots: [], applies: [],
    homingTargetSlot: null, homingTurnRadPerSec: 0,
    homingElapsedSec: 0, homingTurnedRad: 0, homingActive: false, cleavable: true,
  };
  ctx.state.projectiles.push(p);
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

  // 적 소환수에 막힌다
  for (const e of ctx.state.entities.list) {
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
