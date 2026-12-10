import { COMBAT_RULES } from '../data/constants';
import { calcMitigationMultiplier } from '../domain/statCalculator';
import { getGrievousPct, getWeakenPct, isInvulnerable, isUndying, removeStatus } from '../domain/statusEffects';
import { ACTION_CODE, RingUnitState } from '../domain/ringState';
import { chance } from '../domain/rng';
import { DamageSpec } from '../data/skills';
import { DamageInfo, emitHook, productHook, SimContext, sumHook } from './simContext';

// =============================================================================
// 피해 · 회복 · 보호막 파이프라인
//   원시 피해 → 약화 → 가하는/받는 피해 배율(훅) → 방어 · 마방 경감(관통) → 보호막 → HP
//   → 불사(HP 1 고정) → 흡혈 → 치명적 피해 훅(부활 성물 등) → 사망
// =============================================================================

/** 공격력 · 마력 계수로 원시 피해 계산 */
export function rawDamage(source: RingUnitState, spec: Pick<DamageSpec, 'base' | 'adRatio' | 'apRatio'>): number {
  return spec.base + spec.adRatio * source.stats.ad + spec.apRatio * source.stats.ap;
}

/** 조화 계수(adaptive): 공격력 · 마력 중 환산 가치가 큰 쪽에 계수를 곱한다 */
export function adaptiveValue(source: RingUnitState, ratio: number): number {
  const useAp = source.stats.ap > source.stats.ad * COMBAT_RULES.ADAPTIVE_AP_PER_AD;
  return ratio * (useAp ? source.stats.ap : source.stats.ad);
}

export function rollCrit(ctx: SimContext, source: RingUnitState): boolean {
  return chance(ctx.state.rng, source.stats.critChance);
}

/**
 * 유닛에게 피해를 준다. 실제로 깎인 양(보호막 포함)을 돌려준다.
 * sourceSlot이 -1이면 환경(결계 · 용암) 피해.
 */
export function dealDamage(ctx: SimContext, sourceSlot: number, targetSlot: number, amount: number, info: DamageInfo): number {
  const target = ctx.state.units[targetSlot];
  if (!target || !target.alive || amount <= 0) return 0;
  if (isInvulnerable(target.status)) return 0;

  const source = sourceSlot >= 0 ? ctx.state.units[sourceSlot] : undefined;
  let dmg = amount;

  if (source) {
    dmg *= 1 - getWeakenPct(source.status);
    dmg *= productHook(ctx, (l) => l.outgoingDamageMult?.(ctx, source, target, info, dmg));
  }
  dmg *= productHook(ctx, (l) => l.incomingDamageMult?.(ctx, target, info));

  if (info.damageType === 'PHYSICAL') dmg *= calcMitigationMultiplier(target.stats.armor, source?.stats.penPct ?? 0);
  else if (info.damageType === 'MAGIC') dmg *= calcMitigationMultiplier(target.stats.mr, source?.stats.penPct ?? 0);

  if (dmg <= 0) return 0;
  const dealt = dmg;

  // 보호막 먼저
  for (const sh of target.shields) {
    if (dmg <= 0) break;
    const used = Math.min(sh.amount, dmg);
    sh.amount -= used;
    dmg -= used;
  }
  target.shields = target.shields.filter((s) => s.amount > 0.01);

  target.hp -= dmg;
  if (isUndying(target.status) && target.hp < 1) target.hp = 1;

  target.damageTaken += dealt;
  if (source) {
    source.damageDealt += dealt;
    // 흡혈 (광역은 50% 효율)
    const vamp = source.stats.omnivamp + sumHook(ctx, (l) => l.bonusOmnivamp?.(ctx, source));
    if (vamp > 0 && info.kind !== 'HAZARD') healUnit(ctx, source, dealt * vamp * (info.isAoe ? 0.5 : 1));
  }

  ctx.state.events.push({
    type: 'HIT', sourceSlot, targetSlot, amount: Math.round(dealt), isCrit: info.isCrit, damageType: info.damageType,
  });
  emitHook(ctx, (l) => l.onTakeDamage?.(ctx, target, sourceSlot, dealt, info));

  if (target.hp <= 0) {
    let prevented = false;
    for (const l of ctx.listeners) {
      if (l.onFatalDamage?.(ctx, target)) {
        prevented = true;
        break;
      }
    }
    if (!prevented) {
      target.hp = 0;
      target.alive = false;
      target.actionCode = ACTION_CODE.DEATH;
      target.actionSeq++;
      ctx.state.events.push({ type: 'DEATH', slot: targetSlot });
    }
  }
  return dealt;
}

/** 회복 (치유 저주 적용, 최대 HP까지). 실제 회복량을 돌려준다 */
export function healUnit(ctx: SimContext, unit: RingUnitState, amount: number): number {
  if (!unit.alive || amount <= 0) return 0;
  const healed = Math.min(unit.stats.maxHp - unit.hp, amount * (1 - getGrievousPct(unit.status)));
  if (healed <= 0) return 0;
  unit.hp += healed;
  ctx.state.events.push({ type: 'HEAL', slot: unit.slotId, amount: Math.round(healed) });
  return healed;
}

export function addShield(unit: RingUnitState, amount: number, durationSec: number, sourceId: string): void {
  if (amount <= 0 || durationSec <= 0) return;
  unit.shields.push({ amount, remainingSec: durationSec, sourceId });
}

/** 보호막 · 쿨타임 시간 경과 */
export function tickTimers(unit: RingUnitState, dt: number): void {
  for (const sh of unit.shields) sh.remainingSec -= dt;
  unit.shields = unit.shields.filter((s) => s.remainingSec > 0 && s.amount > 0.01);
  for (const k of ['Q', 'E', 'R', 'DASH', 'ART'] as const) unit.cooldowns[k] = Math.max(0, unit.cooldowns[k] - dt);
  unit.autoAttackCdSec = Math.max(0, unit.autoAttackCdSec - dt);
  unit.postAttackSlowSec = Math.max(0, unit.postAttackSlowSec - dt);
  unit.portalCdSec = Math.max(0, unit.portalCdSec - dt);
}

/** 공격 · 스킬 사용 시 은신 해제 */
export function breakStealth(unit: RingUnitState): boolean {
  const was = unit.status.list.some((s) => s.kind === 'STEALTH');
  if (was) {
    removeStatus(unit.status, 'STEALTH');
    unit.counters.justUnstealthed = 1;
  }
  return was;
}
