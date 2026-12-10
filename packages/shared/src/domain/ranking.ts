// =============================================================================
// 랭크(RP) · 시즌 [초안]
//   - 매치 결과 RP: 1위 +48 ~ 8위 -40 (Firestore 규칙의 상 · 하한과 같아야 한다)
//   - 신규 보호: 1000 RP 미만이면 잃는 RP 절반
//   - 시즌: 8주, 끝나면 1000 쪽으로 절반 압축 (소프트 리셋) + 최고 티어 보상
//   - 봇 난이도: 레이팅 구간으로 결정 (처음 하는 사람은 쉬운 봇부터)
// =============================================================================

import type { BotDifficulty } from '../simulation/botController';

export const RATING_RULES = {
  START: 1000,
  FLOOR: 100,
  /** 이 값 미만이면 잃는 RP 절반 (신규 · 저티어 보호) */
  PROTECT_BELOW: 1000,
  /** 1~8위 기본 변화량 */
  DELTA_BY_RANK: [48, 36, 24, 12, -10, -20, -30, -40] as readonly number[],
  /** 마스터 구간은 얻는 RP 75% (인플레이션 억제) */
  MASTER_GAIN_MULT: 0.75,
  SEASON_LENGTH_DAYS: 56,
  /** 시즌 1 시작 (UTC). 이 전은 시즌 0 = 프리시즌 */
  SEASON_EPOCH_MS: Date.UTC(2027, 0, 4),
  /** 소프트 리셋: 1000과의 차이를 이 비율만 남긴다 */
  SOFT_RESET_KEEP: 0.5,
} as const;

export type RankTierId = 'APPRENTICE' | 'BRONZE' | 'SILVER' | 'GOLD' | 'PLATINUM' | 'DIAMOND' | 'MASTER';

export interface RankTierDef {
  id: RankTierId;
  name: string;
  /** 이 티어가 시작되는 RP */
  minRating: number;
  /** 세부 단계 수 (III → I). 1이면 단계 없음 */
  divisions: number;
  /** 시즌 종료 시 이 티어가 최고 기록이면 받는 영혼석 */
  seasonRewardSoulStones: number;
  /** 시즌 종료 보상 외형 (한 번 받으면 다음 시즌엔 영혼석만) */
  seasonRewardCosmeticId?: string;
}

/** 낮은 티어부터 */
export const RANK_TIERS: readonly RankTierDef[] = [
  { id: 'APPRENTICE', name: '견습',     minRating: 0,    divisions: 1, seasonRewardSoulStones: 0 },
  { id: 'BRONZE',     name: '브론즈',   minRating: 900,  divisions: 3, seasonRewardSoulStones: 100 },
  { id: 'SILVER',     name: '실버',     minRating: 1100, divisions: 3, seasonRewardSoulStones: 200 },
  { id: 'GOLD',       name: '골드',     minRating: 1300, divisions: 3, seasonRewardSoulStones: 300, seasonRewardCosmeticId: 'title_season_gold' },
  { id: 'PLATINUM',   name: '플래티넘', minRating: 1500, divisions: 3, seasonRewardSoulStones: 400, seasonRewardCosmeticId: 'title_season_platinum' },
  { id: 'DIAMOND',    name: '다이아',   minRating: 1700, divisions: 3, seasonRewardSoulStones: 500, seasonRewardCosmeticId: 'title_season_diamond' },
  { id: 'MASTER',     name: '마스터',   minRating: 1900, divisions: 1, seasonRewardSoulStones: 600, seasonRewardCosmeticId: 'title_season_master' },
];

export interface RankInfo {
  tier: RankTierDef;
  /** 3 → 1 (높을수록 낮은 단계), 단계 없는 티어는 null */
  division: number | null;
  /** 표시용 이름: "골드 II" */
  label: string;
  /** 다음 단계까지 진행률 0~1 (마스터는 1) */
  progress: number;
}

export function rankTierFor(rating: number): RankTierDef {
  let found = RANK_TIERS[0]!;
  for (const t of RANK_TIERS) if (rating >= t.minRating) found = t;
  return found;
}

export function rankInfo(rating: number): RankInfo {
  const idx = RANK_TIERS.indexOf(rankTierFor(rating));
  const tier = RANK_TIERS[idx]!;
  const next = RANK_TIERS[idx + 1];
  if (!next) return { tier, division: null, label: tier.name, progress: 1 };
  const span = next.minRating - tier.minRating;
  const into = Math.max(0, rating - tier.minRating);
  if (tier.divisions <= 1) return { tier, division: null, label: tier.name, progress: Math.min(1, into / span) };
  const step = span / tier.divisions;
  const stepIndex = Math.min(tier.divisions - 1, Math.floor(into / step));
  const division = tier.divisions - stepIndex;
  const roman = ['', 'I', 'II', 'III', 'IV'][division] ?? String(division);
  return { tier, division, label: `${tier.name} ${roman}`, progress: Math.min(1, (into - stepIndex * step) / step) };
}

/** 매치 순위 → RP 변화량 (Firestore 규칙: +48 이하, -40 이상) */
export function calculateRatingDelta(rank: number, rating: number): number {
  const base = RATING_RULES.DELTA_BY_RANK[Math.min(8, Math.max(1, rank)) - 1] ?? 0;
  if (base < 0 && rating < RATING_RULES.PROTECT_BELOW) return Math.ceil(base / 2);
  if (base > 0 && rankTierFor(rating).id === 'MASTER') return Math.round(base * RATING_RULES.MASTER_GAIN_MULT);
  return base;
}

export function applyMatchRating(rating: number, rank: number): number {
  return Math.max(RATING_RULES.FLOOR, rating + calculateRatingDelta(rank, rating));
}

// ── 시즌 ──────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;

/** 시각 → 시즌 번호 (시즌 1부터, 시작 전은 0) */
export function seasonIdAt(nowMs: number): number {
  if (nowMs < RATING_RULES.SEASON_EPOCH_MS) return 0;
  return Math.floor((nowMs - RATING_RULES.SEASON_EPOCH_MS) / (RATING_RULES.SEASON_LENGTH_DAYS * DAY_MS)) + 1;
}

/** 시즌이 끝나는 시각 (시즌 0은 시즌 1 시작 시각) */
export function seasonEndsAt(seasonId: number): number {
  return RATING_RULES.SEASON_EPOCH_MS + Math.max(0, seasonId) * RATING_RULES.SEASON_LENGTH_DAYS * DAY_MS;
}

/** 소프트 리셋: 1000과의 차이를 절반만 남김 (0 쪽으로 버림 — 규칙의 int()와 같은 방식) */
export function softResetRating(rating: number): number {
  return RATING_RULES.START + Math.trunc((rating - RATING_RULES.START) * RATING_RULES.SOFT_RESET_KEEP);
}

export interface SeasonReward {
  tier: RankTierDef;
  soulStones: number;
  /** 아직 없는 외형일 때만 */
  cosmeticId: string | null;
}

/** 지난 시즌 최고 RP → 보상 */
export function seasonRewardFor(peakRating: number, ownedCosmetics: readonly string[] = []): SeasonReward {
  const tier = rankTierFor(peakRating);
  const c = tier.seasonRewardCosmeticId;
  return { tier, soulStones: tier.seasonRewardSoulStones, cosmeticId: c && !ownedCosmetics.includes(c) ? c : null };
}

// ── 봇 난이도 ────────────────────────────────────────────────────────────

/** 빈자리를 채우는 봇의 난이도: 처음엔 쉬운 봇, 골드 이상은 어려운 봇 */
export function botDifficultyForRating(rating: number): BotDifficulty {
  if (rating < 1100) return 'EASY';
  if (rating < 1300) return 'NORMAL';
  return 'HARD';
}

/** 방 평균 레이팅으로 봇 난이도 (사람이 여럿일 때) */
export function botDifficultyForLobby(ratings: readonly number[]): BotDifficulty {
  if (ratings.length === 0) return 'NORMAL';
  return botDifficultyForRating(ratings.reduce((a, b) => a + b, 0) / ratings.length);
}
