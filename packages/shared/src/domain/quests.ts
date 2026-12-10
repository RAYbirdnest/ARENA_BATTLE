// =============================================================================
// 일일 · 주간 과제 [초안]
//   - 일일: 풀에서 3개 (uid + 날짜로 정해지는 시드 → 같은 날 같은 사람은 항상 같은 과제)
//   - 주간: 고정 3개
//   - 날짜는 한국 시간(UTC+9) 자정, 주는 월요일 시작
//   - 진행도는 매치 정산 때 applyMatchToQuests로 올린다 (매치 결과만 보고 계산)
// =============================================================================

import { JobId } from '../data/constants';
import { JOBS, isRebirthJob } from '../data/jobs';
import { createRng, hashSeed, shuffled } from './rng';

export type QuestMetric =
  | 'PLAY' // 판 수
  | 'TOP4' // 4위 이내 횟수
  | 'TOP3'
  | 'WIN' // 1위 횟수
  | 'ROUND_WINS' // 라운드 승리 합계
  | 'PLAY_MELEE' // 근접 직업으로 판 수
  | 'PLAY_RANGED' // 원거리 직업으로 판 수
  | 'PLAY_REBIRTH'; // 환생 직업으로 판 수

export type QuestPeriod = 'DAILY' | 'WEEKLY';

export interface QuestDef {
  id: string;
  period: QuestPeriod;
  name: string;
  metric: QuestMetric;
  target: number;
  rewardSoulStones: number;
  /** 환생 직업이 없으면 뽑지 않음 */
  requiresRebirthJob?: boolean;
}

export const QUEST_RULES = {
  DAILY_COUNT: 3,
  /** 한국 시간 기준 날짜 경계 */
  DAY_OFFSET_MS: 9 * 3_600_000,
  /** 과제 1개 보상 상한 (Firestore 규칙과 같아야 한다) */
  MAX_QUEST_STONES: 250,
  /** 한 판에 한 과제가 오를 수 있는 최대치 (규칙: +10 이하) */
  MAX_STEP_PER_MATCH: 10,
} as const;

export const QUESTS: readonly QuestDef[] = [
  // 일일 풀
  { id: 'qd_play_3',      period: 'DAILY',  name: '매치 3판 플레이',          metric: 'PLAY',         target: 3,  rewardSoulStones: 60 },
  { id: 'qd_top4_2',      period: 'DAILY',  name: '4위 이내 2회',             metric: 'TOP4',         target: 2,  rewardSoulStones: 70 },
  { id: 'qd_top3_1',      period: 'DAILY',  name: '3위 이내 1회',             metric: 'TOP3',         target: 1,  rewardSoulStones: 70 },
  { id: 'qd_rounds_8',    period: 'DAILY',  name: '라운드 승리 8회',          metric: 'ROUND_WINS',   target: 8,  rewardSoulStones: 70 },
  { id: 'qd_melee_2',     period: 'DAILY',  name: '근접 직업으로 2판',        metric: 'PLAY_MELEE',   target: 2,  rewardSoulStones: 60 },
  { id: 'qd_ranged_2',    period: 'DAILY',  name: '원거리 직업으로 2판',      metric: 'PLAY_RANGED',  target: 2,  rewardSoulStones: 60 },
  { id: 'qd_rebirth_2',   period: 'DAILY',  name: '환생 직업으로 2판',        metric: 'PLAY_REBIRTH', target: 2,  rewardSoulStones: 70, requiresRebirthJob: true },
  // 주간 (고정)
  { id: 'qw_play_15',     period: 'WEEKLY', name: '이번 주 매치 15판',        metric: 'PLAY',         target: 15, rewardSoulStones: 200 },
  { id: 'qw_rounds_40',   period: 'WEEKLY', name: '이번 주 라운드 승리 40회', metric: 'ROUND_WINS',   target: 40, rewardSoulStones: 200 },
  { id: 'qw_win_2',       period: 'WEEKLY', name: '이번 주 1위 2회',          metric: 'WIN',          target: 2,  rewardSoulStones: 250 },
];

export const QUESTS_BY_ID: Readonly<Record<string, QuestDef>> = Object.fromEntries(QUESTS.map((q) => [q.id, q]));

export interface QuestEntry {
  id: string;
  progress: number;
  claimed: boolean;
}

/** 프로필에 저장하는 과제 상태 */
export interface QuestState {
  /** 한국 시간 기준 날짜 번호 (1970-01-01 = 0) */
  day: number;
  daily: QuestEntry[];
  /** 월요일 시작 주 번호 */
  week: number;
  weekly: QuestEntry[];
}

const DAY_MS = 86_400_000;

export function questDayIndex(nowMs: number): number {
  return Math.floor((nowMs + QUEST_RULES.DAY_OFFSET_MS) / DAY_MS);
}

/** 1970-01-01은 목요일 → +3 하면 월요일 시작 주 */
export function questWeekIndex(nowMs: number): number {
  return Math.floor((questDayIndex(nowMs) + 3) / 7);
}

/** 다음 일일 초기화 시각 (UI 남은 시간 표시) */
export function nextDailyResetAt(nowMs: number): number {
  return (questDayIndex(nowMs) + 1) * DAY_MS - QUEST_RULES.DAY_OFFSET_MS;
}

export function nextWeeklyResetAt(nowMs: number): number {
  return ((questWeekIndex(nowMs) + 1) * 7 - 3) * DAY_MS - QUEST_RULES.DAY_OFFSET_MS;
}

/** 그날의 일일 과제 3개 (uid · 날짜로 고정) */
export function rollDailyQuestIds(uid: string, day: number, hasRebirthJob: boolean): string[] {
  const pool = QUESTS.filter((q) => q.period === 'DAILY' && (!q.requiresRebirthJob || hasRebirthJob));
  const rng = createRng(hashSeed(`${uid}:${day}`));
  return shuffled(rng, pool).slice(0, QUEST_RULES.DAILY_COUNT).map((q) => q.id);
}

export function weeklyQuestIds(): string[] {
  return QUESTS.filter((q) => q.period === 'WEEKLY').map((q) => q.id);
}

const fresh = (id: string): QuestEntry => ({ id, progress: 0, claimed: false });

/** 날짜 · 주가 바뀌었으면 새 과제로 교체 (아니면 그대로 반환) */
export function refreshQuests(state: QuestState | null | undefined, uid: string, nowMs: number, hasRebirthJob: boolean): QuestState {
  const day = questDayIndex(nowMs);
  const week = questWeekIndex(nowMs);
  const dailyStale = !state || state.day !== day;
  const weeklyStale = !state || state.week !== week;
  if (!dailyStale && !weeklyStale) return state!;
  return {
    day,
    daily: dailyStale ? rollDailyQuestIds(uid, day, hasRebirthJob).map(fresh) : state!.daily,
    week,
    weekly: weeklyStale ? weeklyQuestIds().map(fresh) : state!.weekly,
  };
}

/** 매치 한 판이 과제 지표를 얼마나 올리는지 */
export interface QuestMatchSummary {
  jobId: JobId;
  rank: number;
  roundWins: number;
}

export function questIncrement(metric: QuestMetric, m: QuestMatchSummary): number {
  const melee = JOBS[m.jobId].autoAttack.kind === 'MELEE_ARC';
  switch (metric) {
    case 'PLAY': return 1;
    case 'TOP4': return m.rank <= 4 ? 1 : 0;
    case 'TOP3': return m.rank <= 3 ? 1 : 0;
    case 'WIN': return m.rank === 1 ? 1 : 0;
    case 'ROUND_WINS': return Math.min(QUEST_RULES.MAX_STEP_PER_MATCH, Math.max(0, m.roundWins));
    case 'PLAY_MELEE': return melee ? 1 : 0;
    case 'PLAY_RANGED': return melee ? 0 : 1;
    case 'PLAY_REBIRTH': return isRebirthJob(m.jobId) ? 1 : 0;
  }
}

/** 매치 결과 반영 (진행도는 목표에서 멈춤) */
export function applyMatchToQuests(state: QuestState, m: QuestMatchSummary): QuestState {
  const bump = (e: QuestEntry): QuestEntry => {
    const def = QUESTS_BY_ID[e.id];
    if (!def || e.claimed) return e;
    return { ...e, progress: Math.min(def.target, e.progress + questIncrement(def.metric, m)) };
  };
  return { ...state, daily: state.daily.map(bump), weekly: state.weekly.map(bump) };
}

export type QuestClaimError = 'NO_SUCH_QUEST' | 'NOT_COMPLETE' | 'ALREADY_CLAIMED';

/** 보상 받기: 새 상태와 받을 영혼석 */
export function claimQuest(state: QuestState, questId: string): { state: QuestState; soulStones: number } | { error: QuestClaimError } {
  const def = QUESTS_BY_ID[questId];
  const list = def?.period === 'WEEKLY' ? state.weekly : state.daily;
  const entry = list.find((e) => e.id === questId);
  if (!def || !entry) return { error: 'NO_SUCH_QUEST' };
  if (entry.claimed) return { error: 'ALREADY_CLAIMED' };
  if (entry.progress < def.target) return { error: 'NOT_COMPLETE' };
  const mark = (e: QuestEntry) => (e.id === questId ? { ...e, claimed: true } : e);
  return {
    state: def.period === 'WEEKLY' ? { ...state, weekly: state.weekly.map(mark) } : { ...state, daily: state.daily.map(mark) },
    soulStones: def.rewardSoulStones,
  };
}
