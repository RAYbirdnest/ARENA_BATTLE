import {
  BaseJobId,
  JOB_PROMOTION_MAP,
  JobId,
  PROGRESSION_RULES,
  RebirthJobId,
} from '../data/constants';

export interface JobMasteryState {
  level: number;
  exp: number;
  totalExp: number;
  matches: number;
  wins: number;
  claimedMilestones: number[];
}

export interface SoulProgressionState {
  rebirthCount: number;
  soulLevel: number;
  soulExp: number;
  overflowExp: number;
  unlockedJobs: JobId[];
  jobMastery: Record<JobId, JobMasteryState>;
}

/** 영혼 레벨업 필요 경험치 (Lv.1~9 → 다음 레벨) */
export function getRequiredSoulExp(level: number, rebirthCount: number): number {
  if (level >= PROGRESSION_RULES.MAX_SOUL_LEVEL) return 0;
  const base = 40 + (level - 1) * 15;
  const rebirthScale = 1 + Math.min(rebirthCount, PROGRESSION_RULES.REBIRTH_CURVE_CAP) * 0.25;
  return Math.round(base * rebirthScale);
}

/** 직업 숙련도 레벨업 필요 경험치 */
export function getRequiredMasteryExp(level: number): number {
  if (level >= PROGRESSION_RULES.MAX_MASTERY_LEVEL) return 0;
  return PROGRESSION_RULES.MASTERY_LEVEL_EXP[level - 1] ?? 0;
}

/** 매치 종료 시 획득 EXP 산출 */
export function calculateMatchExp(params: {
  rank: number;          // 1 ~ 8
  roundWins: number;
  isDailyBonus: boolean; // 일일 첫 3판 +50%
  isAdDoubled: boolean;  // 보상형 광고 2배 정산
}): number {
  const rankIdx = Math.max(0, Math.min(7, params.rank - 1));
  const base = PROGRESSION_RULES.RANK_BASE_EXP[rankIdx] ?? 45;
  const winBonus = Math.min(6, Math.max(0, params.roundWins)) * PROGRESSION_RULES.ROUND_WIN_BONUS_EXP;
  let total = base + winBonus;
  if (params.isDailyBonus) total = Math.round(total * 1.5);
  if (params.isAdDoubled) total *= 2;
  return total;
}

/** 현재 환생 시 전직 해금 가능한 상위 직업 목록 반환 */
export function getEligiblePromotionJobs(state: SoulProgressionState): RebirthJobId[] {
  const result: RebirthJobId[] = [];
  for (const [baseJob, rebirthJob] of Object.entries(JOB_PROMOTION_MAP) as [BaseJobId, RebirthJobId][]) {
    const mastery = state.jobMastery[baseJob];
    const alreadyUnlocked = state.unlockedJobs.includes(rebirthJob);
    if (!alreadyUnlocked && mastery && mastery.level >= PROGRESSION_RULES.PROMOTION_MASTERY_LEVEL) {
      result.push(rebirthJob);
    }
  }
  return result;
}

/** 환생 의식 실행 가능 여부 및 상태 전이 (순수 함수) */
export function executeRebirth(
  state: SoulProgressionState,
  chosenPromotionJob?: RebirthJobId
): { ok: true; nextState: SoulProgressionState; unlockedJob: RebirthJobId | null } | { ok: false; reason: string } {
  if (state.soulLevel < PROGRESSION_RULES.MAX_SOUL_LEVEL) {
    return { ok: false, reason: 'SOUL_LEVEL_NOT_MAX' };
  }

  const eligible = getEligiblePromotionJobs(state);
  let unlockedJob: RebirthJobId | null = null;
  const nextUnlockedJobs = [...state.unlockedJobs];

  if (chosenPromotionJob) {
    if (!eligible.includes(chosenPromotionJob)) {
      return { ok: false, reason: 'PROMOTION_REQUIREMENT_NOT_MET' };
    }
    nextUnlockedJobs.push(chosenPromotionJob);
    unlockedJob = chosenPromotionJob;
  }

  const nextRebirthCount = state.rebirthCount + 1;
  // 이월 경험치 반영
  let nextLevel = 1;
  let remainingExp = Math.min(state.overflowExp, PROGRESSION_RULES.MAX_OVERFLOW_EXP);
  while (nextLevel < PROGRESSION_RULES.MAX_SOUL_LEVEL) {
    const req = getRequiredSoulExp(nextLevel, nextRebirthCount);
    if (remainingExp < req) break;
    remainingExp -= req;
    nextLevel += 1;
  }

  return {
    ok: true,
    unlockedJob,
    nextState: {
      ...state,
      rebirthCount: nextRebirthCount,
      soulLevel: nextLevel,
      soulExp: remainingExp,
      overflowExp: 0,
      unlockedJobs: nextUnlockedJobs,
    },
  };
}