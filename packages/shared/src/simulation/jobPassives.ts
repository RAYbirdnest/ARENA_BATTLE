import { BASE_PASSIVES } from '../data/skills';
import { RingUnitState } from '../domain/ringState';
import { addShield, dealDamage, rawDamage } from './damage';
import { HookListener, nowSec } from './simContext';

// =============================================================================
// 원래 직업(전사 · 마법사 · 궁수) 패시브
//   환생 직업 패시브는 rebirthMechanics.ts에 있다.
// =============================================================================

export function createBasePassiveListener(): HookListener {
  const guard = BASE_PASSIVES.vanguard.mechanic;
  const overload = BASE_PASSIVES.arcanist.mechanic;
  const focus = BASE_PASSIVES.ranger.mechanic;

  return {
    // 전사 불굴: HP가 절반 아래로 처음 떨어지면 보호막 (라운드당 1회)
    onTakeDamage(_ctx, target) {
      if (target.jobId !== 'vanguard' || guard.kind !== 'UNYIELDING' || !target.alive) return;
      if ((target.counters.unyieldingUsed ?? 0) > 0) return;
      if (target.hp < target.stats.maxHp * guard.hpThresholdPct) {
        target.counters.unyieldingUsed = 1;
        addShield(target, target.stats.maxHp * guard.shieldPct, guard.shieldSec, 'vanguard_p');
      }
    },

    // 마법사 마력 과부하: 스킬 적중 → 다음 평타 추가 피해
    onSkillHit(ctx, source) {
      if (source.jobId === 'arcanist' && overload.kind === 'ARCANE_OVERLOAD') {
        source.counters.overloadUntil = nowSec(ctx) + overload.windowSec;
      }
    },

    onAutoHit(ctx, source, target) {
      const now = nowSec(ctx);
      if (source.jobId === 'arcanist' && overload.kind === 'ARCANE_OVERLOAD' && (source.counters.overloadUntil ?? 0) > now) {
        source.counters.overloadUntil = 0;
        dealDamage(ctx, source.slotId, target.slotId, rawDamage(source, overload.bonusDamage),
          { kind: 'AUGMENT', sourceId: 'arcanist_p', damageType: 'MAGIC', isCrit: false, isAoe: false });
      }
      // 궁수 집중 사격: 같은 대상 연속 적중 시 공속 중첩
      if (source.jobId === 'ranger' && focus.kind === 'FOCUS_FIRE') {
        const same = source.counters.focusTarget === target.slotId && (source.counters.focusUntil ?? 0) > now;
        source.counters.focusStacks = same ? Math.min(focus.maxStacks, (source.counters.focusStacks ?? 0) + 1) : 1;
        source.counters.focusTarget = target.slotId;
        source.counters.focusUntil = now + focus.stackDurationSec;
      }
    },

    bonusAtkSpdPct(ctx, unit: RingUnitState) {
      if (unit.jobId !== 'ranger' || focus.kind !== 'FOCUS_FIRE') return 0;
      if ((unit.counters.focusUntil ?? 0) <= nowSec(ctx)) return 0;
      return (unit.counters.focusStacks ?? 0) * focus.atkSpdPerStack;
    },
  };
}
