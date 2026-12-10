import { describe, expect, it } from 'vitest';
import { COMBAT_RULES } from '../src/data/constants';
import { JOBS } from '../src/data/jobs';
import {
  calcCcDuration,
  calcMitigationMultiplier,
  calcReducedCooldown,
  combineModifiers,
  computeUnitStats,
  createEmptyModifiers,
} from '../src/domain/statCalculator';

const NO_MODS = createEmptyModifiers();

describe('computeUnitStats', () => {
  it('1라운드 · 보정 없음이면 기본 스탯 그대로', () => {
    const s = computeUnitStats(JOBS.vanguard.baseStats, 1, NO_MODS);
    expect(s.maxHp).toBe(JOBS.vanguard.baseStats.maxHp);
    expect(s.ad).toBe(JOBS.vanguard.baseStats.ad);
    expect(s.moveSpd).toBe(166);
    expect(s.critMultiplier).toBe(COMBAT_RULES.BASE_CRIT_MULTIPLIER);
  });

  it('라운드마다 HP +100, AD +5, 방어 · 마방 +3', () => {
    const s = computeUnitStats(JOBS.vanguard.baseStats, 4, NO_MODS);
    expect(s.maxHp).toBe(JOBS.vanguard.baseStats.maxHp + 300);
    expect(s.ad).toBe(JOBS.vanguard.baseStats.ad + 15);
    expect(s.armor).toBe(JOBS.vanguard.baseStats.armor + 9);
  });

  it('공속은 상한을 넘지 않는다', () => {
    const s = computeUnitStats(JOBS.ranger.baseStats, 1, { ...NO_MODS, pctAtkSpd: 5 });
    expect(s.atkSpd).toBe(COMBAT_RULES.MAX_ATK_SPD);
  });

  it('치명타 확률 100% 초과분은 치명타 배율로 전환', () => {
    const s = computeUnitStats(JOBS.ranger.baseStats, 1, { ...NO_MODS, critChance: 1.3 });
    expect(s.critChance).toBe(1);
    expect(s.critMultiplier).toBeCloseTo(COMBAT_RULES.BASE_CRIT_MULTIPLIER + 0.3);
  });

  it('이동속도는 최소치 아래로 내려가지 않는다', () => {
    const s = computeUnitStats(JOBS.necromancer.baseStats, 1, { ...NO_MODS, pctMoveSpd: -0.9 });
    expect(s.moveSpd).toBe(COMBAT_RULES.MIN_MOVE_SPD_PX);
  });

  it('최대 HP는 1 미만이 되지 않는다 (마력 방패 전환 각인)', () => {
    const s = computeUnitStats(JOBS.arcanist.baseStats, 1, { ...NO_MODS, pctHp: -1 });
    expect(s.maxHp).toBe(1);
  });

  it('마력(AP)도 라운드마다 +8 성장한다', () => {
    const r1 = computeUnitStats(JOBS.arcanist.baseStats, 1, NO_MODS);
    const r7 = computeUnitStats(JOBS.arcanist.baseStats, 7, NO_MODS);
    expect(r7.ap - r1.ap).toBe(6 * COMBAT_RULES.ROUND_SCALING_AP);
  });

  it('조화의 힘: AD 주력 궁수가 AD +20 · AP +25를 얻으면 적응형 보너스는 AD로 간다', () => {
    const s = computeUnitStats(JOBS.ranger.baseStats, 1, { ...NO_MODS, flatAd: 20, flatAp: 25, adaptiveAd: 18, adaptiveAp: 30 });
    expect(s.ad).toBe(JOBS.ranger.baseStats.ad + 20 + 18);
    expect(s.ap).toBe(25);
  });

  it('조화의 힘: 추가 스탯이 없으면 직업 주스탯을 따른다', () => {
    const mage = computeUnitStats(JOBS.arcanist.baseStats, 1, { ...NO_MODS, adaptiveAd: 18, adaptiveAp: 30 });
    expect(mage.ap).toBe(JOBS.arcanist.baseStats.ap + 30);
    expect(mage.ad).toBe(JOBS.arcanist.baseStats.ad);
  });

  it('빈 보정값은 공속 배율 1 · 상한 3.0, 실수로 0이 들어와도 공속이 0이 되지 않는다', () => {
    expect(createEmptyModifiers().atkSpdMult).toBe(1);
    expect(createEmptyModifiers().maxAtkSpdCap).toBe(COMBAT_RULES.MAX_ATK_SPD);
    const s = computeUnitStats(JOBS.ranger.baseStats, 1, { ...NO_MODS, maxAtkSpdCap: 0, atkSpdMult: 0 });
    expect(s.atkSpd).toBe(JOBS.ranger.baseStats.atkSpd);
  });

  it('보정값 합치기: 더하기 · 공속 배율 곱하기 · 상한은 큰 값', () => {
    const m = combineModifiers({ flatHp: 100, atkSpdMult: 1.75, maxAtkSpdCap: 3.5 }, { flatHp: 50, atkSpdMult: 1.2 });
    expect(m.flatHp).toBe(150);
    expect(m.atkSpdMult).toBeCloseTo(2.1);
    expect(m.maxAtkSpdCap).toBe(3.5);
  });
});

describe('피해 경감 · 쿨감', () => {
  it('방어 100이면 피해 절반', () => {
    expect(calcMitigationMultiplier(100, 0)).toBeCloseTo(0.5);
  });

  it('관통은 최대 65%까지만', () => {
    expect(calcMitigationMultiplier(100, 1)).toBeCloseTo(calcMitigationMultiplier(100, 0.65));
  });

  it('시전 가속 100이면 쿨타임 절반', () => {
    expect(calcReducedCooldown(10, 100)).toBe(5);
  });
});

describe('CC 지속시간', () => {
  it('6초 내 하드 CC 점감 100% → 50% → 25%', () => {
    const base = { baseDurationSec: 2, tenacity: 0, ignoresTenacity: false };
    expect(calcCcDuration({ ...base, recentHardCcCount: 0 })).toBe(2);
    expect(calcCcDuration({ ...base, recentHardCcCount: 1 })).toBe(1);
    expect(calcCcDuration({ ...base, recentHardCcCount: 2 })).toBe(0.5);
  });

  it('강인함은 최대 60%까지, 에어본류(강인함 무시)는 적용 안 됨', () => {
    expect(calcCcDuration({ baseDurationSec: 1, recentHardCcCount: 0, tenacity: 0.9, ignoresTenacity: false })).toBe(0.4);
    expect(calcCcDuration({ baseDurationSec: 1, recentHardCcCount: 0, tenacity: 0.9, ignoresTenacity: true })).toBe(1);
  });

  it('점감돼도 최소 0.2초', () => {
    expect(calcCcDuration({ baseDurationSec: 0.5, recentHardCcCount: 2, tenacity: 0, ignoresTenacity: false })).toBe(0.2);
  });

  it('원래 0.2초보다 짧은 CC는 늘어나지 않는다', () => {
    expect(calcCcDuration({ baseDurationSec: 0.15, recentHardCcCount: 0, tenacity: 0, ignoresTenacity: false })).toBe(0.15);
  });
});
