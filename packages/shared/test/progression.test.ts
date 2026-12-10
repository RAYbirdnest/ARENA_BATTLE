import { describe, expect, it } from 'vitest';
import { JobId, PROGRESSION_RULES } from '../src/data/constants';
import {
  calculateMatchExp,
  calculateMatchSoulStones,
  calculateRebirthSoulStones,
  executeRebirth,
  getEligiblePromotionJobs,
  getRequiredMasteryExp,
  getRequiredSoulExp,
  JobMasteryState,
  SoulProgressionState,
} from '../src/domain/progression';

const mastery = (level = 1): JobMasteryState => ({ level, exp: 0, totalExp: 0, matches: 0, wins: 0, claimedMilestones: [] });

function state(over: Partial<SoulProgressionState> = {}, masteryLv: Partial<Record<JobId, number>> = {}): SoulProgressionState {
  const jobs: JobId[] = ['vanguard', 'arcanist', 'ranger', 'berserker', 'necromancer', 'shadowblade'];
  return {
    rebirthCount: 0,
    soulLevel: 1,
    soulExp: 0,
    overflowExp: 0,
    unlockedJobs: ['vanguard', 'arcanist', 'ranger'],
    jobMastery: Object.fromEntries(jobs.map((j) => [j, mastery(masteryLv[j] ?? 1)])) as Record<JobId, JobMasteryState>,
    ...over,
  };
}

describe('영혼 레벨 EXP', () => {
  it('Lv.1 → 2는 40, 레벨당 +15', () => {
    expect(getRequiredSoulExp(1, 0)).toBe(40);
    expect(getRequiredSoulExp(2, 0)).toBe(55);
    expect(getRequiredSoulExp(9, 0)).toBe(160);
  });

  it('환생할수록 25%씩 늘고 5차에서 멈춘다', () => {
    expect(getRequiredSoulExp(1, 1)).toBe(50);
    expect(getRequiredSoulExp(1, 5)).toBe(90);
    expect(getRequiredSoulExp(1, 9)).toBe(90);
  });

  it('만렙에서는 0', () => {
    expect(getRequiredSoulExp(PROGRESSION_RULES.MAX_SOUL_LEVEL, 0)).toBe(0);
  });
});

describe('숙련도 EXP', () => {
  it('구간표를 따르고 Lv.10은 0', () => {
    expect(getRequiredMasteryExp(1)).toBe(80);
    expect(getRequiredMasteryExp(9)).toBe(1300);
    expect(getRequiredMasteryExp(10)).toBe(0);
  });
});

describe('매치 EXP 정산', () => {
  it('1위 140 + 라운드 승리당 10', () => {
    expect(calculateMatchExp({ rank: 1, roundWins: 3, isDailyBonus: false, isAdDoubled: false })).toBe(170);
  });

  it('라운드 승리 보너스는 6승까지만', () => {
    expect(calculateMatchExp({ rank: 1, roundWins: 9, isDailyBonus: false, isAdDoubled: false })).toBe(200);
  });

  it('최댓값은 600 (1위 · 6승 · 일일 보너스 · 광고 2배) — Firestore 규칙 MAX_MATCH_EXP와 같아야 함', () => {
    expect(calculateMatchExp({ rank: 1, roundWins: 99, isDailyBonus: true, isAdDoubled: true })).toBe(600);
  });

  it('순위가 범위를 벗어나도 안전하게 처리', () => {
    expect(calculateMatchExp({ rank: 0, roundWins: 0, isDailyBonus: false, isAdDoubled: false })).toBe(140);
    expect(calculateMatchExp({ rank: 20, roundWins: 0, isDailyBonus: false, isAdDoubled: false })).toBe(45);
  });
});

describe('매치 · 환생 영혼석', () => {
  it('1위 200, 순위당 -20, 최소 40, 라운드 승리당 +15 (6승까지)', () => {
    expect(calculateMatchSoulStones({ rank: 1, roundWins: 0, isAdDoubled: false })).toBe(200);
    expect(calculateMatchSoulStones({ rank: 8, roundWins: 0, isAdDoubled: false })).toBe(60);
    expect(calculateMatchSoulStones({ rank: 3, roundWins: 2, isAdDoubled: false })).toBe(190);
    expect(calculateMatchSoulStones({ rank: 1, roundWins: 10, isAdDoubled: false })).toBe(290);
  });

  it('최댓값 580 (1위 · 6승 · 광고 2배) — Firestore 규칙 MAX_MATCH_STONES와 같아야 함', () => {
    expect(calculateMatchSoulStones({ rank: 1, roundWins: 99, isAdDoubled: true })).toBe(580);
  });

  it('최솟값 60은 Firestore 규칙 하한 40 이상', () => {
    expect(calculateMatchSoulStones({ rank: 8, roundWins: 0, isAdDoubled: false })).toBeGreaterThanOrEqual(40);
  });

  it('환생 보상 400 / 500 / 600 / 700 / 800 이후 800 고정', () => {
    expect([1, 2, 3, 4, 5, 6, 9].map(calculateRebirthSoulStones)).toEqual([400, 500, 600, 700, 800, 800, 800]);
  });
});

describe('환생 · 전직', () => {
  it('기본 직업 숙련 Lv.5부터 대응 환생 직업 전직 가능', () => {
    expect(getEligiblePromotionJobs(state({}, { vanguard: 4 }))).toEqual([]);
    expect(getEligiblePromotionJobs(state({}, { vanguard: 5, ranger: 7 }))).toEqual(['berserker', 'shadowblade']);
  });

  it('영혼 Lv.10 전에는 환생 불가', () => {
    const res = executeRebirth(state({ soulLevel: 9 }));
    expect(res.ok).toBe(false);
  });

  it('조건 미달 직업은 전직 거부', () => {
    const res = executeRebirth(state({ soulLevel: 10 }), 'berserker');
    expect(res).toEqual({ ok: false, reason: 'PROMOTION_REQUIREMENT_NOT_MET' });
  });

  it('환생하면 Lv.1부터 다시, 이월 EXP는 새 곡선으로 반영', () => {
    const res = executeRebirth(state({ soulLevel: 10, overflowExp: 120 }, { vanguard: 5 }), 'berserker');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // 1차 환생 곡선: Lv1→2 50, Lv2→3 69 → 120 중 119 사용, 1 남음
    expect(res.nextState.rebirthCount).toBe(1);
    expect(res.nextState.soulLevel).toBe(3);
    expect(res.nextState.soulExp).toBe(1);
    expect(res.nextState.overflowExp).toBe(0);
    expect(res.nextState.unlockedJobs).toContain('berserker');
    expect(res.unlockedJob).toBe('berserker');
  });

  it('이월 EXP 최대 300이면 1차 환생 직후 Lv.4 · 남은 EXP 93 (Firestore 규칙의 환생 직후 레벨 상한 4와 같아야 함)', () => {
    const res = executeRebirth(state({ soulLevel: 10, overflowExp: 300 }));
    expect(res.ok && res.nextState.soulLevel).toBe(4);
    expect(res.ok && res.nextState.soulExp).toBe(93);
  });

  it('숙련도는 환생해도 보존', () => {
    const before = state({ soulLevel: 10 }, { arcanist: 8 });
    const res = executeRebirth(before);
    expect(res.ok && res.nextState.jobMastery.arcanist.level).toBe(8);
  });
});
