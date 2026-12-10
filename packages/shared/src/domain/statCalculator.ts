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

/** 아무 보정도 없는 기본값 (공속 배율 1, 공속 상한 3.0) */
export function createEmptyModifiers(): StatModifiers {
  return {
    flatHp: 0, pctHp: 0, flatAd: 0, flatAp: 0, pctAp: 0, adaptiveAd: 0, adaptiveAp: 0,
    flatArmor: 0, flatMr: 0, pctAtkSpd: 0, atkSpdMult: 1, maxAtkSpdCap: COMBAT_RULES.MAX_ATK_SPD,
    haste: 0, critChance: 0, bonusCritMult: 0, penPct: 0, omnivamp: 0, pctMoveSpd: 0, tenacity: 0,
  };
}

/**
 * 여러 보정값을 하나로 합친다 (각인 · 무구 · 스크롤 · 버프).
 * 대부분은 더하고, atkSpdMult는 곱하고, maxAtkSpdCap은 가장 큰 값을 쓴다.
 */
export function combineModifiers(...parts: readonly Partial<StatModifiers>[]): StatModifiers {
  const out = createEmptyModifiers();
  for (const part of parts) {
    for (const key of Object.keys(part) as (keyof StatModifiers)[]) {
      const v = part[key];
      if (v === undefined) continue;
      if (key === 'atkSpdMult') out.atkSpdMult *= v;
      else if (key === 'maxAtkSpdCap') out.maxAtkSpdCap = Math.max(out.maxAtkSpdCap, v);
      else out[key] += v;
    }
  }
  return out;
}

export function computeUnitStats(
  base: BaseUnitStats,
  round: number,
  mod: StatModifiers
): ComputedUnitStats {
  const rScale = Math.max(0, round - 1);
  const roundHp = rScale * COMBAT_RULES.ROUND_SCALING_HP;
  const roundAd = rScale * COMBAT_RULES.ROUND_SCALING_AD;
  const roundAp = rScale * COMBAT_RULES.ROUND_SCALING_AP;
  const roundDef = rScale * COMBAT_RULES.ROUND_SCALING_DEF;

  // 조화의 힘(적응형): 추가 마력과 추가 공격력을 같은 가치로 환산해 큰 쪽을 따른다.
  // 같으면(둘 다 0 포함) 직업 주스탯을 따른다.
  const apScore = mod.flatAp;
  const adScore = mod.flatAd * COMBAT_RULES.ADAPTIVE_AP_PER_AD;
  const useAp = apScore > adScore || (apScore === adScore && base.primaryAdaptive === 'AP');

  const rawAd = base.ad + roundAd + mod.flatAd + (useAp ? 0 : mod.adaptiveAd);
  const rawAp = (base.ap + roundAp + mod.flatAp + (useAp ? mod.adaptiveAp : 0)) * (1 + mod.pctAp);

  const maxHp = Math.max(1, Math.round((base.maxHp + roundHp + mod.flatHp) * (1 + mod.pctHp)));
  // 0 이하 값이 들어오면(보정값을 빠뜨린 경우) 기본값으로 계산해 공속이 0이 되지 않게 한다
  const atkSpdCap = mod.maxAtkSpdCap > 0 ? mod.maxAtkSpdCap : COMBAT_RULES.MAX_ATK_SPD;
  const atkSpdMult = mod.atkSpdMult > 0 ? mod.atkSpdMult : 1;
  const atkSpd = Math.min(
    atkSpdCap,
    Number((base.atkSpd * (1 + mod.pctAtkSpd) * atkSpdMult).toFixed(3))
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
  // 최소 0.2초는 점감 · 강인함으로 줄어든 경우의 하한일 뿐, 원래 더 짧은 CC를 늘리지 않는다
  const floor = Math.min(params.baseDurationSec, COMBAT_RULES.CC_DR_MIN_DURATION_SEC);
  return Math.max(floor, Number((params.baseDurationSec * drMult * tenacityMult).toFixed(2)));
}