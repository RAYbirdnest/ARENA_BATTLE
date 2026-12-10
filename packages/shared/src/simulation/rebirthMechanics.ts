import { SIM } from '../data/constants';
import { ENGRAVINGS } from '../data/engravings';
import { getJobSkills, REBIRTH_PASSIVES, SkillDef } from '../data/skills';
import { applyStatus } from '../domain/statusEffects';
import { addEntity, CurseZoneEntity, entitiesOf, MinionEntity, pruneEntities, ShadowCloneEntity } from '../domain/ringEntities';
import { RingProjectile, RingTimer, RingUnitState } from '../domain/ringState';
import { addShield, dealDamage, damageMinionsInRadius, hitWithSkill, rawDamage, rollCrit } from './damage';
import { angleDiff, angleTo, circleInLine, clampInsideCircle, dist, normalize } from './geometry';
import { HookListener, nowSec, opponentOf, SimContext } from './simContext';
import { circleHit, pushTimer, spawnSkillProjectile } from './skillPrimitives';

// =============================================================================
// 환생 3직업 전용 기믹 (가이드 3장 ③)
//   광전사: 피의 광기 · 야만의 도끼(낙하 → 줍기) · 광란의 도약 · 불사의 격노
//   강령술사: 영혼 수확 · 해골 소환(최대치 재사용 시 자폭 돌진) · 망자의 손아귀 · 사신 기사 강림
//   그림자 암살자: 배후 습격 · 표창 2연타(분신 복제) · 살아있는 그림자(위치 교체) · 사신의 낙인
// =============================================================================

const UNIT_R = SIM.UNIT_RADIUS_PX;
const KAMIKAZE_SPEED_MULT = 1.6;

export interface RebirthCastResult {
  /** true면 기본 전달 방식 처리를 건너뜀 */
  handled: boolean;
  /** 쿨타임을 따로 정할 때 */
  cooldownSec?: number;
}

const ticks = (sec: number) => Math.round(sec * SIM.TICK_RATE);

function maxSkeletons(unit: RingUnitState, base: number): number {
  if (!unit.loadout.engravings.includes('eng_m09')) return base;
  return Number(ENGRAVINGS.eng_m09?.params.maxSkeletons ?? base);
}

function spawnSkeleton(ctx: SimContext, unit: RingUnitState, x: number, y: number): void {
  const q = getJobSkills('necromancer').Q;
  const m = q.mechanic;
  if (m?.kind !== 'SKELETON_SUMMON') return;
  const hasM09 = unit.loadout.engravings.includes('eng_m09');
  const p = ENGRAVINGS.eng_m09?.params ?? {};
  const hp = m.hpBase + m.hpApRatio * unit.stats.ap;
  const c = clampInsideCircle(x, y, UNIT_R, ctx.arena.radiusPx);
  addEntity(ctx.state.entities, {
    type: 'SKELETON', ownerSlot: unit.slotId, x: c.x, y: c.y, remainingSec: m.lifetimeSec,
    hp, maxHp: hp, damage: m.damageBase + m.damageApRatio * unit.stats.ap, atkSpd: m.atkSpd, moveSpd: m.moveSpd,
    attackRangePx: 30, attackCdSec: 0.5, facingRad: unit.facingRad, kamikaze: false,
    kamikazeDamage: m.kamikazeDamageBase + m.kamikazeApRatio * unit.stats.ap, kamikazeRadiusPx: m.kamikazeRadiusPx,
    deathBlastDamage: hasM09 ? Number(p.deathBlastBase ?? 0) + Number(p.deathBlastAp ?? 0) * unit.stats.ap : 0,
  });
}

/** 살아있는 그림자: 분신이 있고 교체 가능 시간 안이면 재시전 허용 */
export function canRecastShadow(ctx: SimContext, unit: RingUnitState, skill: SkillDef): boolean {
  if (skill.mechanic?.kind !== 'LIVING_SHADOW') return false;
  return entitiesOf(ctx.state.entities, 'SHADOW_CLONE', unit.slotId).some((c) => c.swapWindowSec > 0);
}

export function rebirthOnCast(ctx: SimContext, unit: RingUnitState, skill: SkillDef, aimX: number, aimY: number, dir: number): RebirthCastResult {
  const m = skill.mechanic;
  if (!m) return { handled: false };
  const now = nowSec(ctx);
  const opp = opponentOf(ctx, unit.slotId);

  switch (m.kind) {
    case 'AXE_THROW':
      return { handled: false }; // 투사체로 던지고, 끝나면 onRebirthProjectileEnd에서 도끼 낙하

    case 'FRENZY_LEAP': {
      const cost = unit.hp * m.hpCostPct;
      unit.hp = Math.max(1, unit.hp - cost);
      unit.counters.frenzyCost = cost;
      return { handled: false }; // 도약 이동은 기본 처리, 착지는 onLeapLand
    }

    case 'UNDYING_RAGE':
      unit.counters.rageUntil = now + m.durationSec;
      unit.counters.rageStored = 0;
      pushTimer(ctx, { kind: 'RAGE_BLAST', atTick: ctx.state.tick + ticks(m.durationSec), ownerSlot: unit.slotId, targetSlot: -1, x: 0, y: 0, value: m.storedDamageBlastPct, sourceId: skill.id });
      return { handled: true };

    case 'SKELETON_SUMMON': {
      const mine = entitiesOf(ctx.state.entities, 'SKELETON', unit.slotId).filter((s) => s.hp > 0 && !s.kamikaze);
      if (mine.length >= maxSkeletons(unit, m.maxSkeletons)) {
        for (const s of mine) s.kamikaze = true;
      } else {
        spawnSkeleton(ctx, unit, aimX, aimY);
      }
      return { handled: true };
    }

    case 'GRASP_ZONE': {
      const d = skill.delivery;
      if (d.kind !== 'ZONE') return { handled: false };
      addEntity(ctx.state.entities, {
        type: 'CURSE_ZONE', ownerSlot: unit.slotId, x: aimX, y: aimY, remainingSec: d.durationSec,
        radiusPx: d.radiusPx, stayTimers: {}, tickTimerSec: 0, fearAfterStaySec: m.fearAfterStaySec, fearSec: m.fearSec,
        tickDamage: skill.damage ? rawDamage(unit, skill.damage) : 0, tickSec: d.tickSec,
      });
      return { handled: true };
    }

    case 'DEATH_KNIGHT': {
      const hp = m.hpBase + m.hpApRatio * unit.stats.ap;
      addEntity(ctx.state.entities, {
        type: 'DEATH_KNIGHT', ownerSlot: unit.slotId, x: unit.x + Math.cos(dir) * 30, y: unit.y + Math.sin(dir) * 30,
        remainingSec: m.lifetimeSec, hp, maxHp: hp, damage: m.damageBase + m.damageApRatio * unit.stats.ap,
        atkSpd: m.atkSpd, moveSpd: m.moveSpd, attackRangePx: 40, attackCdSec: 0.3, facingRad: dir,
        kamikaze: false, kamikazeDamage: 0, kamikazeRadiusPx: 0, deathBlastDamage: 0,
      });
      unit.counters.dkUntil = now + m.lifetimeSec;
      circleHit(ctx, unit, skill.id, unit.x, unit.y, m.shockwaveRadiusPx, skill.damage ? rawDamage(unit, skill.damage) : 0, 'MAGIC', skill.applies);
      return { handled: true };
    }

    case 'TWIN_SHURIKEN': {
      const d = skill.delivery;
      if (d.kind !== 'PROJECTILE') return { handled: false };
      for (const clone of entitiesOf(ctx.state.entities, 'SHADOW_CLONE', unit.slotId)) {
        const cdir = angleTo(clone.x, clone.y, aimX, aimY);
        const dmg = (skill.damage ? rawDamage(unit, skill.damage) : 0) * m.cloneCopyRatio;
        for (let i = 0; i < d.shots; i++) {
          spawnSkillProjectile(ctx, unit, skill.id, clone.x, clone.y, cdir, d.speedPx, d.radiusPx, skill.rangePx, dmg, 'PHYSICAL', false, [], i * d.shotIntervalSec);
        }
      }
      return { handled: false };
    }

    case 'LIVING_SHADOW': {
      const clones = entitiesOf(ctx.state.entities, 'SHADOW_CLONE', unit.slotId);
      const ready = clones.find((c) => c.swapWindowSec > 0);
      if (ready) {
        // 위치 교체 + 은신
        const ux = unit.x;
        const uy = unit.y;
        unit.x = ready.x;
        unit.y = ready.y;
        ready.x = ux;
        ready.y = uy;
        ready.swapWindowSec = 0;
        applyStatus(unit.status, { kind: 'STEALTH', durationSec: m.stealthSec }, { nowSec: now, tenacity: 0, sourceSlot: unit.slotId });
        unit.counters.shadowPending = 0;
        return { handled: true, cooldownSec: skill.cooldownSec };
      }
      for (const c of clones) c.remainingSec = 0; // 분신은 하나만
      addEntity<Omit<ShadowCloneEntity, 'id'>>(ctx.state.entities, {
        type: 'SHADOW_CLONE', ownerSlot: unit.slotId, x: aimX, y: aimY, remainingSec: m.cloneLifetimeSec,
        facingRad: unit.facingRad, swapWindowSec: m.swapWindowSec,
      });
      unit.counters.shadowPending = 1;
      // 교체 대기 동안은 짧은 쿨, 교체하거나 시간이 지나면 전체 쿨
      return { handled: true, cooldownSec: 0.3 };
    }

    case 'REAPER_MARK': {
      const d = skill.delivery;
      if (d.kind !== 'LINE' || !opp?.alive || !circleInLine(opp.x, opp.y, UNIT_R, unit.x, unit.y, dir, d.lengthPx, d.widthPx)) {
        return { handled: true }; // 빗나감 (무적 · 은신은 이미 적용)
      }
      pushTimer(ctx, { kind: 'REAPER_STRIKE', atTick: ctx.state.tick + ticks(m.invulnSec), ownerSlot: unit.slotId, targetSlot: opp.slotId, x: 0, y: 0, value: 0, sourceId: skill.id });
      return { handled: true };
    }
  }
}

/** 광란의 도약 착지 */
export function onLeapLand(ctx: SimContext, unit: RingUnitState, skill: SkillDef, hit: boolean): void {
  const m = skill.mechanic;
  if (m?.kind !== 'FRENZY_LEAP' || !hit) return;
  addShield(unit, (unit.counters.frenzyCost ?? 0) * m.shieldRatioOfCost, m.shieldSec, skill.id);
  unit.counters.frenzyAdUntil = nowSec(ctx) + m.buffSec;
  unit.counters.frenzyAdPct = m.adBonusPct;
}

/** 야만의 도끼: 투사체가 끝난 자리에 도끼 낙하 */
export function onRebirthProjectileEnd(ctx: SimContext, p: RingProjectile): void {
  if (p.sourceId !== 'berserker_q') return;
  const owner = ctx.state.units[p.ownerSlot];
  const m = getJobSkills('berserker').Q.mechanic;
  if (!owner || m?.kind !== 'AXE_THROW') return;
  const c = clampInsideCircle(p.x, p.y, UNIT_R, ctx.arena.radiusPx);
  addEntity(ctx.state.entities, { type: 'AXE_PICKUP', ownerSlot: owner.slotId, x: c.x, y: c.y, remainingSec: m.axeLifetimeSec, pickupRadiusPx: m.pickupRadiusPx });
}

export function handleRebirthTimer(ctx: SimContext, t: RingTimer): boolean {
  const owner = ctx.state.units[t.ownerSlot];
  switch (t.kind) {
    case 'RAGE_BLAST': {
      if (!owner?.alive) return true;
      const blast = (owner.counters.rageStored ?? 0) * t.value;
      const m = getJobSkills('berserker').R.mechanic;
      const r = m?.kind === 'UNDYING_RAGE' ? m.blastRadiusPx : 150;
      if (blast > 0) circleHit(ctx, owner, 'berserker_r_blast', owner.x, owner.y, r, blast, 'TRUE', []);
      owner.counters.rageStored = 0;
      return true;
    }
    case 'REAPER_STRIKE': {
      const target = ctx.state.units[t.targetSlot];
      const skill = getJobSkills('shadowblade').R;
      const m = skill.mechanic;
      if (!owner?.alive || !target?.alive || m?.kind !== 'REAPER_MARK') return true;
      // 대상 등 뒤로 순간이동
      owner.x = target.x - Math.cos(target.facingRad) * (m.blinkBehindPx + UNIT_R);
      owner.y = target.y - Math.sin(target.facingRad) * (m.blinkBehindPx + UNIT_R);
      const c = clampInsideCircle(owner.x, owner.y, UNIT_R, ctx.arena.radiusPx);
      owner.x = c.x;
      owner.y = c.y;
      owner.facingRad = angleTo(owner.x, owner.y, target.x, target.y);
      hitWithSkill(ctx, owner, target, {
        kind: 'SKILL', sourceId: skill.id, damage: skill.damage ? rawDamage(owner, skill.damage) : 0,
        damageType: 'PHYSICAL', applies: [], isAoe: false, fromX: owner.x, fromY: owner.y,
      });
      target.counters.markUntil = nowSec(ctx) + m.markSec;
      target.counters.markStored = 0;
      target.counters.markSource = owner.slotId;
      pushTimer(ctx, { kind: 'MARK_BLAST', atTick: ctx.state.tick + ticks(m.markSec), ownerSlot: owner.slotId, targetSlot: target.slotId, x: 0, y: 0, value: m.storedDamagePct, sourceId: 'reaper_mark_blast' });
      return true;
    }
    case 'MARK_BLAST': {
      const target = ctx.state.units[t.targetSlot];
      if (!target?.alive) return true;
      const amount = (target.counters.markStored ?? 0) * t.value;
      target.counters.markUntil = 0;
      if (amount > 0) dealDamage(ctx, t.ownerSlot, target.slotId, amount, { kind: 'SKILL', sourceId: 'reaper_mark_blast', damageType: 'TRUE', isCrit: false, isAoe: false });
      return true;
    }
    default:
      return false;
  }
}

// ---------------------------------------------------------------- 엔티티 (소환수 AI · 도끼 · 분신 · 저주 장판)

export function updateRebirthEntities(ctx: SimContext): void {
  const dt = ctx.dt;
  const now = nowSec(ctx);
  for (const e of ctx.state.entities.list) {
    e.remainingSec -= dt;
    const owner = ctx.state.units[e.ownerSlot];
    const opp = opponentOf(ctx, e.ownerSlot);

    switch (e.type) {
      case 'SKELETON':
      case 'DEATH_KNIGHT':
        if (owner && opp) updateMinion(ctx, e, owner, opp, now);
        break;

      case 'AXE_PICKUP':
        if (owner?.alive && dist(owner.x, owner.y, e.x, e.y) <= e.pickupRadiusPx + UNIT_R) {
          const q = getJobSkills('berserker').Q;
          const m = q.mechanic;
          if (m?.kind === 'AXE_THROW') {
            owner.cooldowns.Q = Math.max(0, owner.cooldowns.Q - q.cooldownSec * m.cdRefundPct);
            applyStatus(owner.status, { kind: 'HASTE', durationSec: m.pickupHasteSec, magnitude: m.pickupHastePct }, { nowSec: now, tenacity: 0, sourceSlot: owner.slotId });
          }
          e.remainingSec = 0;
        }
        break;

      case 'SHADOW_CLONE':
        e.swapWindowSec -= dt;
        if (owner && (owner.counters.shadowPending ?? 0) > 0 && (e.swapWindowSec <= 0 || e.remainingSec <= 0)) {
          owner.counters.shadowPending = 0;
          owner.cooldowns.E = getJobSkills('shadowblade').E.cooldownSec;
        }
        break;

      case 'CURSE_ZONE':
        updateCurseZone(ctx, e, owner, opp, now);
        break;
    }
  }

  for (const dead of pruneEntities(ctx.state.entities)) {
    if ((dead.type === 'SKELETON') && dead.deathBlastDamage > 0) {
      const owner = ctx.state.units[dead.ownerSlot];
      if (owner) circleHit(ctx, owner, 'eng_m09_blast', dead.x, dead.y, 60, dead.deathBlastDamage, 'MAGIC', [], 0, 'AUGMENT');
    }
  }
}

function updateMinion(ctx: SimContext, e: MinionEntity, owner: RingUnitState, target: RingUnitState, now: number): void {
  if (e.hp <= 0 || !target.alive) return;
  const dt = ctx.dt;
  const d = dist(e.x, e.y, target.x, target.y);
  const n = normalize(target.x - e.x, target.y - e.y);
  e.facingRad = Math.atan2(n.y, n.x);

  if (e.kamikaze) {
    e.x += n.x * e.moveSpd * KAMIKAZE_SPEED_MULT * dt;
    e.y += n.y * e.moveSpd * KAMIKAZE_SPEED_MULT * dt;
    if (d <= UNIT_R * 2 + 6) {
      circleHit(ctx, owner, 'necromancer_q_kamikaze', e.x, e.y, e.kamikazeRadiusPx, e.kamikazeDamage, 'MAGIC', []);
      e.hp = 0;
      e.deathBlastDamage = 0;
    }
    return;
  }

  if (d > e.attackRangePx + UNIT_R * 2) {
    e.x += n.x * e.moveSpd * dt;
    e.y += n.y * e.moveSpd * dt;
    const c = clampInsideCircle(e.x, e.y, UNIT_R, ctx.arena.radiusPx);
    e.x = c.x;
    e.y = c.y;
    return;
  }

  e.attackCdSec -= dt;
  if (e.attackCdSec > 0) return;
  const dkAlive = (owner.counters.dkUntil ?? 0) > now;
  const dkBonus = dkAlive ? dkSummonBonus() : 0;
  e.attackCdSec = 1 / Math.max(0.1, e.atkSpd * (1 + dkBonus));

  // 망령 군단장(eng_m09): 소환수가 치명 · 흡혈 계승
  const inherit = owner.loadout.engravings.includes('eng_m09');
  const isCrit = inherit && rollCrit(ctx, owner);
  const amount = e.damage * (isCrit ? owner.stats.critMultiplier : 1);
  dealDamage(ctx, owner.slotId, target.slotId, amount, { kind: 'MINION', sourceId: e.type, damageType: 'MAGIC', isCrit, isAoe: false });
}

function dkSummonBonus(): number {
  const m = getJobSkills('necromancer').R.mechanic;
  return m?.kind === 'DEATH_KNIGHT' ? m.summonAtkSpdBonus : 0;
}

function updateCurseZone(ctx: SimContext, e: CurseZoneEntity, owner: RingUnitState | undefined, opp: RingUnitState | undefined, now: number): void {
  if (!owner || !opp) return;
  const dt = ctx.dt;
  const inside = opp.alive && dist(e.x, e.y, opp.x, opp.y) <= e.radiusPx + UNIT_R;
  e.tickTimerSec -= dt;
  if (e.tickTimerSec <= 0) {
    e.tickTimerSec += e.tickSec;
    if (inside) hitWithSkill(ctx, owner, opp, { kind: 'SKILL', sourceId: 'necromancer_e', damage: e.tickDamage, damageType: 'MAGIC', applies: [], isAoe: true, fromX: e.x, fromY: e.y });
    damageMinionsInRadius(ctx, owner.slotId, e.x, e.y, e.radiusPx, e.tickDamage);
  }
  const stay = inside ? (e.stayTimers[opp.slotId] ?? 0) + dt : 0;
  e.stayTimers[opp.slotId] = stay;
  if (stay >= e.fearAfterStaySec) {
    applyStatus(opp.status, { kind: 'FEAR', durationSec: e.fearSec }, { nowSec: now, tenacity: opp.stats.tenacity, sourceSlot: owner.slotId });
    ctx.state.events.push({ type: 'STATUS', slot: opp.slotId, kind: 'FEAR' });
    e.stayTimers[opp.slotId] = -1e9; // 장판 하나당 한 번
  }
}

// ---------------------------------------------------------------- 패시브 · 지속 효과 리스너

export function createRebirthListener(): HookListener {
  const frenzy = REBIRTH_PASSIVES.berserker.mechanic;
  const harvest = REBIRTH_PASSIVES.necromancer.mechanic;
  const backstab = REBIRTH_PASSIVES.shadowblade.mechanic;

  const missingTenths = (u: RingUnitState) => Math.floor(Math.max(0, 1 - u.hp / Math.max(1, u.stats.maxHp)) * 10);

  const onHit = (ctx: SimContext, source: RingUnitState, target: RingUnitState) => {
    const now = nowSec(ctx);
    // 배후 습격 추가 피해
    if (source.jobId === 'shadowblade' && (source.counters.backstabPending ?? 0) > 0 && backstab.kind === 'BACKSTAB') {
      source.counters.backstabPending = 0;
      dealDamage(ctx, source.slotId, target.slotId, rawDamage(source, backstab.bonusDamage),
        { kind: 'AUGMENT', sourceId: 'shadowblade_p', damageType: backstab.bonusDamage.type, isCrit: false, isAoe: false });
    }
    // 영혼 수확: 저주 중첩 → 해골 자동 소환
    if (source.jobId === 'necromancer' && harvest.kind === 'SOUL_HARVEST') {
      const stacks = (source.counters.soulStackUntil ?? 0) > now ? (source.counters.soulStacks ?? 0) + 1 : 1;
      source.counters.soulStacks = stacks;
      source.counters.soulStackUntil = now + harvest.stackDurationSec;
      const q = getJobSkills('necromancer').Q.mechanic;
      const max = q?.kind === 'SKELETON_SUMMON' ? maxSkeletons(source, q.maxSkeletons) : 3;
      const alive = entitiesOf(ctx.state.entities, 'SKELETON', source.slotId).filter((s) => s.hp > 0 && !s.kamikaze).length;
      if (stacks >= harvest.stacksToSummon && (source.counters.soulIcdUntil ?? 0) <= now && alive < max) {
        source.counters.soulStacks = 0;
        source.counters.soulIcdUntil = now + harvest.summonIcdSec;
        spawnSkeleton(ctx, source, target.x + 30, target.y);
      }
    }
  };

  return {
    bonusAtkSpdPct(_ctx, u) {
      return u.jobId === 'berserker' && frenzy.kind === 'BLOOD_FRENZY' ? missingTenths(u) * frenzy.atkSpdPer10Missing : 0;
    },
    bonusOmnivamp(_ctx, u) {
      return u.jobId === 'berserker' && frenzy.kind === 'BLOOD_FRENZY' ? missingTenths(u) * frenzy.omnivampPer10Missing : 0;
    },
    outgoingDamageMult(ctx, source, _target, info) {
      // 광란의 도약: AD +15% → 물리 피해 +15%로 근사
      if ((source.counters.frenzyAdUntil ?? 0) > nowSec(ctx) && info.damageType === 'PHYSICAL') return 1 + (source.counters.frenzyAdPct ?? 0);
      return 1;
    },
    forceCrit(_ctx, source, target, info) {
      if (source.jobId !== 'shadowblade' || backstab.kind !== 'BACKSTAB') return false;
      if (info.kind !== 'AUTO' && info.kind !== 'SKILL') return false;
      const fromTarget = angleTo(target.x, target.y, source.x, source.y);
      const behind = Math.abs(angleDiff(target.facingRad, fromTarget)) >= Math.PI - ((backstab.backArcDeg / 2) * Math.PI) / 180;
      const fromStealth = (source.counters.justUnstealthed ?? 0) > 0;
      if (behind || fromStealth) source.counters.backstabPending = 1;
      return behind || fromStealth;
    },
    onAutoHit: (ctx, s, t) => onHit(ctx, s, t),
    onSkillHit: (ctx, s, t) => onHit(ctx, s, t),
    onTakeDamage(ctx, target, _src, dealt, info) {
      const now = nowSec(ctx);
      if ((target.counters.rageUntil ?? 0) > now) target.counters.rageStored = (target.counters.rageStored ?? 0) + dealt;
      if ((target.counters.markUntil ?? 0) > now && info.sourceId !== 'reaper_mark_blast') {
        target.counters.markStored = (target.counters.markStored ?? 0) + dealt;
      }
    },
  };
}
