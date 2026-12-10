// =============================================================================
// 업적 [초안]
//   - 조건은 모두 프로필에 이미 있는 값(전적 · 환생 · 숙련 · 해금 수)으로 판정한다
//     → 새 저장 필드 없이 계산 가능, Firestore 규칙도 같은 값으로 검증할 수 있다
//   - 보상 받은 업적은 progression.achievements[id] = 받은 시각(ms)
//   - 규칙(firebase/firestore.rules)의 업적 목록 · 보상과 같아야 한다
// =============================================================================

import { JobId } from '../data/constants';
import { JOB_IDS } from '../data/jobs';
import { DEFAULT_ART_IDS } from '../data/arcaneArts';

export type AchievementMetric =
  | 'MATCHES_PLAYED'
  | 'WINS'
  | 'TOP3'
  | 'RATING'
  | 'REBIRTHS'
  | 'JOBS_MASTERY_5' // 숙련 Lv.5 이상인 직업 수
  | 'BEST_MASTERY' // 가장 높은 직업 숙련 레벨
  | 'ENGRAVINGS_UNLOCKED'
  | 'ARTS_UNLOCKED';

export type AchievementCategory = 'PLAY' | 'VICTORY' | 'GROWTH' | 'COLLECTION';

export interface AchievementDef {
  id: string;
  category: AchievementCategory;
  name: string;
  desc: string;
  metric: AchievementMetric;
  target: number;
  rewardSoulStones: number;
  rewardCosmeticId?: string;
}

export const MAX_ACHIEVEMENT_STONES = 300;

export const ACHIEVEMENTS: readonly AchievementDef[] = [
  // 플레이
  { id: 'ach_play_1',    category: 'PLAY',    name: '첫 결계',         desc: '매치 1판 플레이',      metric: 'MATCHES_PLAYED', target: 1,   rewardSoulStones: 50 },
  { id: 'ach_play_10',   category: 'PLAY',    name: '결계 단골',       desc: '매치 10판 플레이',     metric: 'MATCHES_PLAYED', target: 10,  rewardSoulStones: 100 },
  { id: 'ach_play_50',   category: 'PLAY',    name: '결계의 주민',     desc: '매치 50판 플레이',     metric: 'MATCHES_PLAYED', target: 50,  rewardSoulStones: 200 },
  { id: 'ach_play_200',  category: 'PLAY',    name: '백전노장',        desc: '매치 200판 플레이',    metric: 'MATCHES_PLAYED', target: 200, rewardSoulStones: 300, rewardCosmeticId: 'title_ach_veteran' },
  // 승리
  { id: 'ach_top3_1',    category: 'VICTORY', name: '시상대',          desc: '3위 이내 1회',         metric: 'TOP3',           target: 1,   rewardSoulStones: 50 },
  { id: 'ach_top3_20',   category: 'VICTORY', name: '단골 입상자',     desc: '3위 이내 20회',        metric: 'TOP3',           target: 20,  rewardSoulStones: 200 },
  { id: 'ach_win_1',     category: 'VICTORY', name: '최후의 1인',      desc: '1위 1회',              metric: 'WINS',           target: 1,   rewardSoulStones: 100 },
  { id: 'ach_win_10',    category: 'VICTORY', name: '결계 정복자',     desc: '1위 10회',             metric: 'WINS',           target: 10,  rewardSoulStones: 250 },
  { id: 'ach_win_50',    category: 'VICTORY', name: '무패의 전설',     desc: '1위 50회',             metric: 'WINS',           target: 50,  rewardSoulStones: 300, rewardCosmeticId: 'title_ach_champion' },
  { id: 'ach_rating_1300', category: 'VICTORY', name: '골드 도달',     desc: 'RP 1300 달성',         metric: 'RATING',         target: 1300, rewardSoulStones: 150 },
  { id: 'ach_rating_1700', category: 'VICTORY', name: '다이아 도달',   desc: 'RP 1700 달성',         metric: 'RATING',         target: 1700, rewardSoulStones: 300 },
  // 성장
  { id: 'ach_rebirth_1', category: 'GROWTH',  name: '두 번째 생',      desc: '영혼 환생 1회',        metric: 'REBIRTHS',       target: 1,   rewardSoulStones: 100 },
  { id: 'ach_rebirth_5', category: 'GROWTH',  name: '윤회의 끝',       desc: '영혼 환생 5회',        metric: 'REBIRTHS',       target: 5,   rewardSoulStones: 300, rewardCosmeticId: 'title_ach_reborn' },
  { id: 'ach_mastery_5', category: 'GROWTH',  name: '한 우물',         desc: '한 직업 숙련 Lv.5',    metric: 'BEST_MASTERY',   target: 5,   rewardSoulStones: 100 },
  { id: 'ach_mastery_10', category: 'GROWTH', name: '달인',            desc: '한 직업 숙련 Lv.10',   metric: 'BEST_MASTERY',   target: 10,  rewardSoulStones: 250 },
  { id: 'ach_jobs_3',    category: 'GROWTH',  name: '다재다능',        desc: '직업 3개 숙련 Lv.5',   metric: 'JOBS_MASTERY_5', target: 3,   rewardSoulStones: 200 },
  { id: 'ach_jobs_6',    category: 'GROWTH',  name: '만능 투사',       desc: '6직업 모두 숙련 Lv.5', metric: 'JOBS_MASTERY_5', target: 6,   rewardSoulStones: 300, rewardCosmeticId: 'title_ach_allrounder' },
  // 수집
  { id: 'ach_eng_5',     category: 'COLLECTION', name: '각인 수집가',  desc: '각인 5개 해금',        metric: 'ENGRAVINGS_UNLOCKED', target: 5,  rewardSoulStones: 100 },
  { id: 'ach_eng_15',    category: 'COLLECTION', name: '각인 학자',    desc: '각인 15개 해금',       metric: 'ENGRAVINGS_UNLOCKED', target: 15, rewardSoulStones: 250 },
  { id: 'ach_arts_3',    category: 'COLLECTION', name: '비술 입문',    desc: '고유 비술 3개 해금',   metric: 'ARTS_UNLOCKED',  target: 3,   rewardSoulStones: 150 },
];

export const ACHIEVEMENTS_BY_ID: Readonly<Record<string, AchievementDef>> = Object.fromEntries(ACHIEVEMENTS.map((a) => [a.id, a]));

/** 업적 판정에 필요한 값 (UserProfileDoc에서 바로 만든다) */
export interface AchievementSnapshot {
  stats: { matchesPlayed: number; wins: number; top3: number; rating: number };
  progression: {
    rebirthCount: number;
    jobMastery: Partial<Record<JobId, { level: number }>>;
    unlockedEngravings: readonly string[];
    /** 기본 비술 포함 (판정할 때 기본 4종은 뺀다) */
    unlockedArts: readonly string[];
    achievements: Readonly<Record<string, number>>;
  };
}

export function achievementValue(metric: AchievementMetric, s: AchievementSnapshot): number {
  const levels = JOB_IDS.map((j) => s.progression.jobMastery[j]?.level ?? 1);
  switch (metric) {
    case 'MATCHES_PLAYED': return s.stats.matchesPlayed;
    case 'WINS': return s.stats.wins;
    case 'TOP3': return s.stats.top3;
    case 'RATING': return s.stats.rating;
    case 'REBIRTHS': return s.progression.rebirthCount;
    case 'JOBS_MASTERY_5': return levels.filter((l) => l >= 5).length;
    case 'BEST_MASTERY': return Math.max(...levels);
    case 'ENGRAVINGS_UNLOCKED': return s.progression.unlockedEngravings.length;
    case 'ARTS_UNLOCKED': return s.progression.unlockedArts.filter((a) => !(DEFAULT_ART_IDS as readonly string[]).includes(a)).length;
  }
}

export interface AchievementStatus {
  def: AchievementDef;
  current: number;
  /** 0~1 */
  progress: number;
  done: boolean;
  claimed: boolean;
}

export function achievementStatuses(s: AchievementSnapshot): AchievementStatus[] {
  return ACHIEVEMENTS.map((def) => {
    const current = achievementValue(def.metric, s);
    return {
      def, current,
      progress: Math.min(1, current / def.target),
      done: current >= def.target,
      claimed: s.progression.achievements[def.id] !== undefined,
    };
  });
}

/** 지금 보상을 받을 수 있는 업적 */
export function claimableAchievements(s: AchievementSnapshot): AchievementDef[] {
  return achievementStatuses(s).filter((a) => a.done && !a.claimed).map((a) => a.def);
}
