import { describe, expect, it } from 'vitest';
import { COMBAT_RULES } from '../src/data/constants';
import { JOBS } from '../src/data/jobs';
import {
  calcCcDuration,
  calcMitigationMultiplier,
  calcReducedCooldown,
  computeUnitStats,
  StatModifiers,
} from '../src/domain/statCalculator';

const NO_MODS: StatModifiers = {
  flatHp: 0, pctHp: 0, flatAd: 0, flatAp: 0, pctAp: 0, adaptiveAd: 0, adaptiveAp: 0,
  flatArmor: 0, flatMr: 0, pctAtkSpd: 0, atkSpdMult: 1, maxAtkSpdCap: COMBAT_RULES.MAX_ATK_SPD,
  haste: 0, critChance: 0, bonusCritMult: 0, penPct: 0, omnivamp: 0, pctMoveSpd: 0, tenacity: 0,
};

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

  // 3단계에서 고칠 항목 (지금 코드에서는 실패하므로 todo로 표시)
  it.todo('마력(AP)도 라운드마다 성장한다');
  it.todo('조화의 힘은 AD/AP 수치 차이를 환산해서 비교한다');
  it.todo('빈 보정값 생성 함수가 공속 상한 3.0 · 배율 1을 기본으로 채운다');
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

  it.todo('원래 0.2초보다 짧은 CC는 늘어나지 않는다');
});
