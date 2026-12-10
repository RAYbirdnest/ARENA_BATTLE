import { SIM } from '../data/constants';
import { canSeeUnit } from './vision';
import { ARCANE_ARTS } from '../data/arcaneArts';
import { ENGRAVINGS } from '../data/engravings';
import { getJobSkills, SkillDef, SkillSlot } from '../data/skills';
import { calcReducedCooldown } from '../domain/statCalculator';
import { applyStatus, canCast, cleanseStatuses, isStealthed } from '../domain/statusEffects';
import { ACTION_CODE, ActiveDashState, RingAction, RingArea, RingProjectile, RingTimer, RingUnitState } from '../domain/ringState';
import {
  addShield, adaptiveValue, applySpecs, breakStealth, damageMinionsInRadius, dealDamage, healUnit, hitWithSkill, rawDamage,
} from './damage';
export { circleHit, pushTimer, spawnSkillProjectile };
import { circleInLine, dist, normalize } from './geometry';
import { circleHit, pushTimer, spawnSkillProjectile } from './skillPrimitives';
import { resolveTerrain, startSkillMove } from './movementSystem';
import { emitHook, HookListener, nextId, nowSec, opponentOf, SimContext } from './simContext';
import { canRecastShadow, onLeapLand, rebirthOnCast } from './rebirthMechanics';

// =============================================================================
// 스킬(Q/E/R) · 고유 비술(F) 시전
//   시전 → (시전 시간) → 발동 → 전달 방식별 판정
//   전달: 투사체 · 직선 · 원형(지연 가능) · 지속 장판 · 돌진 · 도약 · 덫 · 소환(환생 기믹) · 자신
//   모바일 짧은 탭: 발사 순간에만 적 현재 위치로 조준 보정 (비행 중 추격 없음)
// =============================================================================

const UNIT_R = SIM.UNIT_RADIUS_PX;
const TRAIL_EVERY_TICKS = 5;
const TRAIL_MAX = 16;

type CastAction = Extract<RingAction, { kind: 'CAST' }>;

function aimPoint(unit: RingUnitState, aimX: number, aimY: number, maxRange: number): { x: number; y: number; dir: number } {
  const n = normalize(aimX - unit.x, aimY - unit.y);
  const dir = n.len > 0 ? Math.atan2(n.y, n.x) : unit.facingRad;
  const len = Math.min(n.len, maxRange);
  return { x: unit.x + Math.cos(dir) * len, y: unit.y + Math.sin(dir) * len, dir };
}

export function skillCooldown(unit: RingUnitState, skill: SkillDef): number {
  return calcReducedCooldown(skill.cooldownSec, unit.stats.haste);
}

/** 입력 행동 처리 (RingSimulator.setCastHandler로 연결) */
export function handleCast(ctx: SimContext, unit: RingUnitState, action: CastAction): void {
  if (!unit.alive || unit.dash || unit.displacement || unit.windup?.kind === 'CAST') return;
  if (!canCast(unit.status)) return;

  let { aimX, aimY } = action;
  const opp = opponentOf(ctx, unit.slotId);
  // 모바일 자동 조준: 보이는 적에게만 (안개 속 적을 자동으로 맞히지 않게)
  if (action.quickTap && opp?.alive
      && canSeeUnit(ctx.arena, { x: unit.x, y: unit.y, lookRad: unit.lookRad ?? unit.facingRad }, opp.x, opp.y, isStealthed(opp.status), SIM.UNIT_RADIUS_PX)) {
    aimX = opp.x;
    aimY = opp.y;
  }

  if (action.slot === 'ART') {
    castArt(ctx, unit, aimX, aimY);
    return;
  }

  const key: SkillSlot = action.slot;
  const skill = getJobSkills(unit.jobId)[key];
  const recast = canRecastShadow(ctx, unit, skill);
  if (unit.cooldowns[key] > 0 && !recast) return;

  if (unit.windup?.kind === 'AUTO') unit.windup = null;
  const aim = aimPoint(unit, aimX, aimY, skill.rangePx || 1);
  unit.facingRad = aim.dir;

  if (!recast) unit.cooldowns[key] = skillCooldown(unit, skill);
  unit.actionCode = key === 'Q' ? ACTION_CODE.CAST_Q : key === 'E' ? ACTION_CODE.CAST_E : ACTION_CODE.CAST_R;
  unit.actionSeq++;
  ctx.state.events.push({ type: 'CAST', slot: unit.slotId, key });
  emitHook(ctx, (l) => l.onSkillCast?.(ctx, unit, key));

  if (skill.castTimeSec > 0 && !recast) {
    unit.windup = {
      kind: 'CAST', remainingSec: skill.castTimeSec, slot: key, aimX, aimY,
      targetKind: null, targetId: -1, facingAtStartRad: aim.dir, quickTap: action.quickTap,
    };
    return;
  }
  executeSkill(ctx, unit, skill, aimX, aimY);
}

/** 시전 시간이 끝난 스킬 발동 (CC에 걸리면 취소) */
export function updateCasting(ctx: SimContext, unit: RingUnitState): void {
  const w = unit.windup;
  if (!w || w.kind !== 'CAST' || !unit.alive) return;
  if (!canCast(unit.status)) {
    unit.windup = null;
    return;
  }
  w.remainingSec -= ctx.dt;
  if (w.remainingSec > 0) return;
  unit.windup = null;
  if (w.slot && w.slot !== 'ART') executeSkill(ctx, unit, getJobSkills(unit.jobId)[w.slot], w.aimX, w.aimY);
}

export function skillDamageOf(unit: RingUnitState, skill: SkillDef): number {
  return skill.damage ? rawDamage(unit, skill.damage) : 0;
}

function executeSkill(ctx: SimContext, unit: RingUnitState, skill: SkillDef, aimX: number, aimY: number): void {
  breakStealth(unit);
  const aim = aimPoint(unit, aimX, aimY, skill.rangePx || 1);
  const dir = aim.dir;

  for (const spec of skill.selfApplies ?? []) {
    if (spec.kind === 'SHIELD') addShield(unit, unit.stats.maxHp * (spec.magnitude ?? 0), spec.durationSec, skill.id);
    else applyStatus(unit.status, spec, { nowSec: nowSec(ctx), tenacity: 0, sourceSlot: unit.slotId });
  }

  const res = rebirthOnCast(ctx, unit, skill, aim.x, aim.y, dir);
  if (res.cooldownSec !== undefined) unit.cooldowns[skill.slot] = res.cooldownSec;
  if (res.handled) return;

  const dmg = skillDamageOf(unit, skill);
  const dmgType = skill.damage?.type ?? 'MAGIC';
  const d = skill.delivery;
  const opp = opponentOf(ctx, unit.slotId);

  switch (d.kind) {
    case 'PROJECTILE': {
      for (let i = 0; i < d.shots; i++) {
        spawnSkillProjectile(ctx, unit, skill.id, unit.x, unit.y, dir, d.speedPx, d.radiusPx, skill.rangePx, dmg, dmgType, d.pierce, skill.applies, i * d.shotIntervalSec);
      }
      break;
    }
    case 'LINE': {
      if (opp?.alive && circleInLine(opp.x, opp.y, UNIT_R, unit.x, unit.y, dir, d.lengthPx, d.widthPx)) {
        hitWithSkill(ctx, unit, opp, {
          kind: 'SKILL', sourceId: skill.id, damage: dmg, damageType: dmgType, applies: skill.applies, isAoe: false,
          fromX: unit.x, fromY: unit.y, wallSlamStunSec: skill.wallSlamStunSec,
        });
      }
      for (const e of ctx.state.entities.list) {
        if ((e.type === 'SKELETON' || e.type === 'DEATH_KNIGHT') && e.ownerSlot !== unit.slotId &&
            circleInLine(e.x, e.y, UNIT_R, unit.x, unit.y, dir, d.lengthPx, d.widthPx)) {
          damageMinionsInRadius(ctx, unit.slotId, e.x, e.y, 0, dmg);
        }
      }
      break;
    }
    case 'CIRCLE': {
      const cx = skill.aim === 'SELF' ? unit.x : aim.x;
      const cy = skill.aim === 'SELF' ? unit.y : aim.y;
      if (d.delaySec <= 0) circleHit(ctx, unit, skill.id, cx, cy, d.radiusPx, dmg, dmgType, skill.applies, skill.wallSlamStunSec);
      else pushArea(ctx, unit, skill.id, cx, cy, d.radiusPx, d.delaySec, 0.05, 0, false, dmg, dmgType, skill.applies, [], 0);
      break;
    }
    case 'ZONE': {
      pushArea(ctx, unit, skill.id, aim.x, aim.y, d.radiusPx, 0, d.durationSec, d.tickSec, false, dmg, dmgType, skill.applies,
        d.endBurst?.applies ?? [], d.endBurst?.damage ? rawDamage(unit, d.endBurst.damage) : 0);
      break;
    }
    case 'DASH': {
      startSkillMove(unit, unit.x + Math.cos(dir) * d.distancePx, unit.y + Math.sin(dir) * d.distancePx, d.distancePx / d.speedPx, skill.id);
      break;
    }
    case 'LEAP': {
      startSkillMove(unit, aim.x, aim.y, d.airTimeSec, skill.id);
      break;
    }
    case 'TRAP': {
      const mine = ctx.state.areas.filter((a) => a.ownerSlot === unit.slotId && a.sourceId === skill.id);
      if (mine.length >= d.maxActive) {
        const oldest = mine[0];
        if (oldest) ctx.state.areas = ctx.state.areas.filter((a) => a.id !== oldest.id);
      }
      pushArea(ctx, unit, skill.id, aim.x, aim.y, d.radiusPx, d.armSec, d.lifetimeSec, 0, true, dmg, dmgType, skill.applies, [], 0);
      break;
    }
    case 'SUMMON':
    case 'SELF':
      break;
  }
}

/** 스킬 · 비술 투사체 적중 (ctx.onSkillProjectileHit) */
export function onSkillProjectileHit(ctx: SimContext, source: RingUnitState, target: RingUnitState, p: RingProjectile): void {
  hitWithSkill(ctx, source, target, {
    kind: p.kind === 'ART' ? 'ART' : 'SKILL', sourceId: p.sourceId, damage: p.damage, damageType: p.damageType,
    applies: p.applies, isAoe: false, fromX: p.x - Math.cos(p.dirRad) * 10, fromY: p.y - Math.sin(p.dirRad) * 10,
  });
  if (p.sourceId === 'soul_chain') {
    const eff = ARCANE_ARTS.soul_chain.effect;
    if (eff.kind === 'CHAIN_PULL') {
      pushTimer(ctx, { kind: 'PULL', atTick: ctx.state.tick + Math.round(eff.pullDelaySec * SIM.TICK_RATE), ownerSlot: source.slotId, targetSlot: target.slotId, x: 0, y: 0, value: eff.pullDistancePx, sourceId: 'soul_chain' });
    }
  }
}

function pushArea(
  ctx: SimContext, unit: RingUnitState, sourceId: string, x: number, y: number, r: number,
  delaySec: number, remainingSec: number, tickSec: number, isTrap: boolean,
  damage: number, damageType: RingArea['damageType'], applies: RingArea['applies'], endApplies: RingArea['endApplies'], endDamage: number
): void {
  ctx.state.areas.push({
    id: nextId(ctx), ownerSlot: unit.slotId, sourceId, x, y, radiusPx: r, delaySec, remainingSec,
    tickSec, tickTimerSec: 0, isTrap, damage, damageType, applies, endApplies, endDamage,
  });
}

/** 장판 · 덫 · 지연 폭발 */
export function updateAreas(ctx: SimContext): void {
  const dt = ctx.dt;
  const keep: RingArea[] = [];
  for (const a of ctx.state.areas) {
    const owner = ctx.state.units[a.ownerSlot];
    if (!owner) continue;
    const opp = opponentOf(ctx, a.ownerSlot);
    const inside = !!opp?.alive && dist(a.x, a.y, opp.x, opp.y) <= a.radiusPx + UNIT_R;

    if (a.delaySec > 0) {
      a.delaySec -= dt;
      if (a.delaySec <= 0 && !a.isTrap && a.tickSec <= 0) {
        // 지연 폭발 (유성 낙하 등)
        circleHit(ctx, owner, a.sourceId, a.x, a.y, a.radiusPx, a.damage, a.damageType, a.applies);
        continue;
      }
      keep.push(a);
      continue;
    }

    if (a.isTrap) {
      a.remainingSec -= dt;
      if (inside && opp) {
        hitWithSkill(ctx, owner, opp, { kind: 'SKILL', sourceId: a.sourceId, damage: a.damage, damageType: a.damageType, applies: a.applies, isAoe: false, fromX: a.x, fromY: a.y });
        continue;
      }
      if (a.remainingSec > 0) keep.push(a);
      continue;
    }

    // 지속 장판
    a.tickTimerSec -= dt;
    if (a.tickTimerSec <= 0) {
      a.tickTimerSec += a.tickSec > 0 ? a.tickSec : 999;
      circleHit(ctx, owner, a.sourceId, a.x, a.y, a.radiusPx, a.damage, a.damageType, a.applies);
    }
    a.remainingSec -= dt;
    if (a.remainingSec <= 0) {
      if ((a.endApplies.length > 0 || a.endDamage > 0) && inside && opp) {
        hitWithSkill(ctx, owner, opp, { kind: 'SKILL', sourceId: a.sourceId, damage: a.endDamage, damageType: a.damageType, applies: a.endApplies, isAoe: true, fromX: a.x, fromY: a.y });
      }
      continue;
    }
    keep.push(a);
  }
  ctx.state.areas = keep;
}

/** 돌진 스킬 경로 적중 · 도약 착지 */
export function updateSkillMove(ctx: SimContext, unit: RingUnitState, ended: ActiveDashState | null): void {
  const d = unit.dash;
  if (d?.source === 'SKILL' && d.skillId && !d.skillHitDone) {
    const skill = findSkill(unit, d.skillId);
    if (skill?.delivery.kind === 'DASH') {
      const opp = opponentOf(ctx, unit.slotId);
      if (opp?.alive && dist(unit.x, unit.y, opp.x, opp.y) <= skill.delivery.widthPx / 2 + UNIT_R * 2) {
        d.skillHitDone = true;
        unit.dash = null;
        hitWithSkill(ctx, unit, opp, {
          kind: 'SKILL', sourceId: skill.id, damage: skillDamageOf(unit, skill), damageType: skill.damage?.type ?? 'PHYSICAL',
          applies: skill.applies, isAoe: false, fromX: unit.x, fromY: unit.y, wallSlamStunSec: skill.wallSlamStunSec,
        });
      }
    }
  }
  if (ended?.skillId) {
    const skill = findSkill(unit, ended.skillId);
    if (skill?.delivery.kind === 'LEAP') {
      const hit = circleHit(ctx, unit, skill.id, unit.x, unit.y, skill.delivery.landRadiusPx, skillDamageOf(unit, skill), skill.damage?.type ?? 'PHYSICAL', skill.applies);
      onLeapLand(ctx, unit, skill, hit);
    }
  }
}

function findSkill(unit: RingUnitState, id: string): SkillDef | undefined {
  const set = getJobSkills(unit.jobId);
  return [set.Q, set.E, set.R].find((s) => s.id === id);
}

// ---------------------------------------------------------------- 고유 비술 (F)

function hasEngraving(unit: RingUnitState, id: string): boolean {
  return unit.loadout.engravings.includes(id);
}

export function castArt(ctx: SimContext, unit: RingUnitState, aimX: number, aimY: number): void {
  const now = nowSec(ctx);
  const fromX = unit.x;
  const fromY = unit.y;

  // 공간 도약광(eng_m05): 비술이 공간 도약으로 고정, 최대 3회 충전
  if (hasEngraving(unit, 'eng_m05')) {
    const p = ENGRAVINGS.eng_m05?.params ?? {};
    const charges = unit.counters.m05Charges ?? Number(p.maxCharges ?? 3);
    if (charges <= 0 || (unit.counters.m05IcdUntil ?? 0) > now) return;
    unit.counters.m05Charges = charges - 1;
    unit.counters.m05IcdUntil = now + Number(p.internalCdSec ?? 1.5);
    if (!(unit.counters.m05RechargeAt ?? 0)) unit.counters.m05RechargeAt = now + Number(p.rechargeSec ?? 16);
    unit.cooldowns.ART = unit.counters.m05Charges > 0 ? Number(p.internalCdSec ?? 1.5) : (unit.counters.m05RechargeAt ?? now) - now;
    teleport(ctx, unit, aimX, aimY, 220);
    finishArt(ctx, unit, fromX, fromY);
    return;
  }

  if (unit.cooldowns.ART > 0) return;
  const art = ARCANE_ARTS[unit.artId];
  const eff = art.effect;
  const aim = aimPoint(unit, aimX, aimY, 9999);

  switch (eff.kind) {
    case 'TELEPORT':
      teleport(ctx, unit, aimX, aimY, eff.distancePx);
      break;
    case 'SHIELD':
      addShield(unit, unit.stats.maxHp * eff.maxHpRatio, eff.durationSec, art.id);
      break;
    case 'BRAND':
      unit.counters.brandUntil = now + eff.windowSec;
      break;
    case 'CLEANSE':
      cleanseStatuses(unit.status, eff.immuneSec);
      break;
    case 'NOVA':
      circleHit(ctx, unit, art.id, unit.x, unit.y, eff.radiusPx, eff.baseDamage + adaptiveValue(unit, eff.adaptiveRatio), 'MAGIC', eff.applies, 0, 'ART');
      break;
    case 'REWIND': {
      const want = ctx.state.tick - Math.round(eff.rewindSec * SIM.TICK_RATE);
      const point = [...unit.trail].reverse().find((t) => t.tick <= want) ?? unit.trail[0];
      if (point) {
        const lost = Math.max(0, point.hp - unit.hp);
        unit.x = point.x;
        unit.y = point.y;
        resolveTerrain(ctx, unit);
        healUnit(ctx, unit, lost * eff.hpRestoreRatio);
      }
      break;
    }
    case 'CHAIN_PULL':
      spawnSkillProjectile(ctx, unit, art.id, unit.x, unit.y, aim.dir, eff.speedPx, eff.radiusPx, eff.rangePx,
        eff.baseDamage + adaptiveValue(unit, eff.adaptiveRatio), 'MAGIC', false, [], 0, 'ART');
      break;
  }
  unit.cooldowns.ART = art.cooldownSec * (1 - Math.min(0.8, unit.counters.artCdrPct ?? 0));
  finishArt(ctx, unit, fromX, fromY);
}

function teleport(ctx: SimContext, unit: RingUnitState, aimX: number, aimY: number, distance: number): void {
  const n = normalize(aimX - unit.x, aimY - unit.y);
  const dir = n.len > 0 ? Math.atan2(n.y, n.x) : unit.facingRad;
  unit.x += Math.cos(dir) * distance;
  unit.y += Math.sin(dir) * distance;
  resolveTerrain(ctx, unit);
  unit.dash = null;
  if (unit.windup?.kind === 'AUTO') unit.windup = null;
}

function finishArt(ctx: SimContext, unit: RingUnitState, fromX: number, fromY: number): void {
  unit.actionCode = ACTION_CODE.CAST_ART;
  unit.actionSeq++;
  ctx.state.events.push({ type: 'CAST', slot: unit.slotId, key: 'ART' });
  emitHook(ctx, (l) => l.onArtCast?.(ctx, unit, fromX, fromY));
}

/** 비술 관련 지속 효과 리스너: 화염 낙인 적중 · 공간 도약광 충전 */
export function createArtListener(): HookListener {
  const brand = (ctx: SimContext, source: RingUnitState, target: RingUnitState) => {
    const now = nowSec(ctx);
    if ((source.counters.brandUntil ?? 0) <= now) return;
    const eff = ARCANE_ARTS.flame_brand.effect;
    if (eff.kind !== 'BRAND') return;
    source.counters.brandUntil = 0;
    target.counters.burnUntil = now + eff.burnSec;
    target.counters.burnDps = eff.burnDpsBase + target.stats.maxHp * eff.burnDpsMaxHpPct;
    target.counters.burnSource = source.slotId;
    applySpecs(ctx, source.slotId, target, eff.applies, source.x, source.y);
  };
  return {
    onAutoHit: (ctx, s, t) => brand(ctx, s, t),
    onSkillHit: (ctx, s, t) => brand(ctx, s, t),
    onTick(ctx, unit, dt) {
      const now = nowSec(ctx);
      // 화상
      if ((unit.counters.burnUntil ?? 0) > now) {
        dealDamage(ctx, unit.counters.burnSource ?? -1, unit.slotId, (unit.counters.burnDps ?? 0) * dt,
          { kind: 'ART', sourceId: 'flame_brand', damageType: 'TRUE', isCrit: false, isAoe: false });
      }
      // 공간 도약광 충전 회복
      const rechargeAt = unit.counters.m05RechargeAt ?? 0;
      if (rechargeAt > 0 && now >= rechargeAt) {
        const p = ENGRAVINGS.eng_m05?.params ?? {};
        const max = Number(p.maxCharges ?? 3);
        unit.counters.m05Charges = Math.min(max, (unit.counters.m05Charges ?? max) + 1);
        unit.counters.m05RechargeAt = unit.counters.m05Charges < max ? now + Number(p.rechargeSec ?? 16) : 0;
      }
      // 시간 역행용 기록
      if (ctx.state.tick % TRAIL_EVERY_TICKS === 0) {
        unit.trail.push({ tick: ctx.state.tick, x: unit.x, y: unit.y, hp: unit.hp });
        if (unit.trail.length > TRAIL_MAX) unit.trail.shift();
      }
    },
  };
}

// ---------------------------------------------------------------- 지연 실행

/** 이번 틱에 실행할 타이머를 꺼낸다 */
export function takeDueTimers(ctx: SimContext): RingTimer[] {
  const due = ctx.state.timers.filter((t) => t.atTick <= ctx.state.tick);
  if (due.length > 0) ctx.state.timers = ctx.state.timers.filter((t) => t.atTick > ctx.state.tick);
  return due;
}

/** 공용 타이머 (끌어당김) */
export function handleSkillTimer(ctx: SimContext, t: RingTimer): boolean {
  if (t.kind !== 'PULL') return false;
  const owner = ctx.state.units[t.ownerSlot];
  const target = ctx.state.units[t.targetSlot];
  if (owner?.alive && target?.alive) {
    applySpecs(ctx, owner.slotId, target, [{ kind: 'PULL', durationSec: 0.25, distancePx: Math.max(0, Math.min(t.value, dist(owner.x, owner.y, target.x, target.y) - UNIT_R * 2)) }], owner.x, owner.y);
  }
  return true;
}

