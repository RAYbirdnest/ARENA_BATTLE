import { COMBAT_RULES } from '../data/constants';

export interface BaseUnitStats {
  maxHp: number;
  ad: number;
  ap: number;
  armor: number;
  mr: number;
  atkSpd: number;
  moveSpd: number;
  attackRange: number;
  primaryAdaptive: 'AD' | 'AP';
}

export interface StatModifiers {
  flatHp: number;
  pctHp: number;
  flatAd: number;
  flatAp: number;
  pctAp: number;
  adaptiveAd: number;
  adaptiveAp: number;
  flatArmor: number;
  flatMr: number;
  pctAtkSpd: number;
  atkSpdMult: number;
  maxAtkSpdCap: number;
  haste: number;
  critChance: number;
  bonusCritMult: number;
  penPct: number;
  omnivamp: number;
  pctMoveSpd: number;
  tenacity: number;
}

export interface ComputedUnitStats {
  maxHp: number;
  ad: number;
  ap: number;
  armor: number;
  mr: number;
  atkSpd: number;
  haste: number;
  critChance: number;
  critMultiplier: number;
  penPct: number;
  omnivamp: number;
  moveSpd: number;
  tenacity: number;
  attackRange: number;
}

export function computeUnitStats(
  base: BaseUnitStats,
  round: number,
  mod: StatModifiers
): ComputedUnitStats {
  const rScale = Math.max(0, round - 1);
  const roundHp = rScale * 100;
  const roundAd = rScale * 5;
  const roundDef = rScale * 3;

  // 조화의 힘(적응형): 추가 마력이 더 높거나 동률일 때 기본 주스탯이 AP면 AP 적용
  const useAp =
    mod.flatAp > mod.flatAd ||
    (mod.flatAp === mod.flatAd && base.primaryAdaptive === 'AP');

  const rawAd = base.ad + roundAd + mod.flatAd + (useAp ? 0 : mod.adaptiveAd);
  const rawAp = (base.ap + mod.flatAp + (useAp ? mod.adaptiveAp : 0)) * (1 + mod.pctAp);

  const maxHp = Math.max(1, Math.round((base.maxHp + roundHp + mod.flatHp) * (1 + mod.pctHp)));
  const atkSpd = Math.min(
    mod.maxAtkSpdCap,
    Number((base.atkSpd * (1 + mod.pctAtkSpd) * mod.atkSpdMult).toFixed(3))
  );

  // 치명타 100% 초과분은 치명타 피해 배율로 1:1 전환
  const overflowCrit = Math.max(0, mod.critChance - 1.0);
  const critChance = Math.min(1.0, Math.max(0, mod.critChance));
  const critMultiplier = COMBAT_RULES.BASE_CRIT_MULTIPLIER + mod.bonusCritMult + overflowCrit;

  const moveSpd = Math.max(
    COMBAT_RULES.MIN_MOVE_SPD_PX,
    Math.round(base.moveSpd * (1 + mod.pctMoveSpd))
  );

  return {
    maxHp,
    ad: Math.round(rawAd),
    ap: Math.round(rawAp),
    armor: Math.max(0, Math.round(base.armor + roundDef + mod.flatArmor)),
    mr: Math.max(0, Math.round(base.mr + roundDef + mod.flatMr)),
    atkSpd,
    haste: Math.max(0, Math.round(mod.haste)),
    critChance,
    critMultiplier,
    penPct: Math.min(0.65, Math.max(0, mod.penPct)),
    omnivamp: Math.min(0.60, Math.max(0, mod.omnivamp)),
    moveSpd,
    tenacity: Math.min(COMBAT_RULES.MAX_TENACITY, Math.max(0, mod.tenacity)),
    attackRange: base.attackRange,
  };
}

/** 방어/마방 경감 배율 (관통 최대 65% 적용) */
export function calcMitigationMultiplier(defense: number, penPct: number): number {
  const effectiveDef = Math.max(0, defense * (1 - Math.min(0.65, Math.max(0, penPct))));
  return 100 / (100 + effectiveDef);
}

/** 시전 가속(Haste) 기반 스킬 쿨타임 감소 */
export function calcReducedCooldown(baseCooldownSec: number, haste: number): number {
  return Number((baseCooldownSec * (100 / (100 + Math.max(0, haste)))).toFixed(2));
}

/** 6초 내 하드 CC 점감(100% -> 50% -> 25%) + 강인함 적용 */
export function calcCcDuration(params: {
  baseDurationSec: number;
  recentHardCcCount: number;
  tenacity: number;
  ignoresTenacity: boolean;
}): number {
  const drMult =
    params.recentHardCcCount === 0 ? 1.0 : params.recentHardCcCount === 1 ? 0.5 : 0.25;
  const tenacityMult = params.ignoresTenacity
    ? 1.0
    : 1 - Math.min(COMBAT_RULES.MAX_TENACITY, params.tenacity);
  return Math.max(
    COMBAT_RULES.CC_DR_MIN_DURATION_SEC,
    Number((params.baseDurationSec * drMult * tenacityMult).toFixed(2))
  );
}