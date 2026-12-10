import { MATCH_RULES } from './constants';
import { StatModifiers } from '../domain/statCalculator';

// =============================================================================
// 마법 스크롤 — 정비 단계에서 골드(500G, 서기관의 축복 350G)로 언제든 구매
// 구매하면 등급을 하나 뽑고, 그 등급 스크롤 3장 중 1장을 고른다(드래프트 SCROLL).
// 성광 등급이 5회 연속 안 나오면 5번째는 성광 확정(MATCH_RULES.SCROLL_PITY_THRESHOLD).
// 등급 이름은 가이드 기준, 스크롤 종류 · 수치 · 확률은 [초안]이다.
// =============================================================================

export type ScrollTier = 'SILVER' | 'GOLD' | 'PRISMATIC';

export const SCROLL_TIER_LABELS: Record<ScrollTier, string> = {
  SILVER: '은빛',
  GOLD: '황금',
  PRISMATIC: '성광',
};

/** 기본 등급 확률 (합 1) */
export const SCROLL_TIER_WEIGHTS: Record<ScrollTier, number> = {
  SILVER: 0.62,
  GOLD: 0.3,
  PRISMATIC: 0.08,
};

export interface ScrollDef {
  id: string;
  tier: ScrollTier;
  name: string;
  desc: string;
  /** 영구 스탯 보정 (이번 매치 동안 누적) */
  stats: Partial<StatModifiers>;
}

const SCROLL_LIST: readonly ScrollDef[] = [
  // ── 은빛 ──
  { id: 'scr_s_hp', tier: 'SILVER', name: '체력의 두루마리', desc: '최대 HP +120', stats: { flatHp: 120 } },
  { id: 'scr_s_power', tier: 'SILVER', name: '힘의 두루마리', desc: '조화의 힘 (공격력 +10 / 마력 +16)', stats: { adaptiveAd: 10, adaptiveAp: 16 } },
  { id: 'scr_s_speed', tier: 'SILVER', name: '민첩의 두루마리', desc: '공격속도 +8%', stats: { pctAtkSpd: 0.08 } },
  { id: 'scr_s_guard', tier: 'SILVER', name: '수호의 두루마리', desc: '방어 +12, 마방 +12', stats: { flatArmor: 12, flatMr: 12 } },
  { id: 'scr_s_haste', tier: 'SILVER', name: '집중의 두루마리', desc: '시전 가속 +10', stats: { haste: 10 } },
  { id: 'scr_s_crit', tier: 'SILVER', name: '예리함의 두루마리', desc: '치명타 확률 +8%', stats: { critChance: 0.08 } },

  // ── 황금 ──
  { id: 'scr_g_hp', tier: 'GOLD', name: '황금 체력 두루마리', desc: '최대 HP +240, 강인함 +5%', stats: { flatHp: 240, tenacity: 0.05 } },
  { id: 'scr_g_power', tier: 'GOLD', name: '황금 힘 두루마리', desc: '조화의 힘 (공격력 +20 / 마력 +33)', stats: { adaptiveAd: 20, adaptiveAp: 33 } },
  { id: 'scr_g_speed', tier: 'GOLD', name: '황금 민첩 두루마리', desc: '공격속도 +16%, 이동속도 +3%', stats: { pctAtkSpd: 0.16, pctMoveSpd: 0.03 } },
  { id: 'scr_g_pen', tier: 'GOLD', name: '황금 관통 두루마리', desc: '관통 +12%', stats: { penPct: 0.12 } },
  { id: 'scr_g_vamp', tier: 'GOLD', name: '황금 흡혈 두루마리', desc: '생명력 흡수 +7%', stats: { omnivamp: 0.07 } },
  { id: 'scr_g_haste', tier: 'GOLD', name: '황금 집중 두루마리', desc: '시전 가속 +20', stats: { haste: 20 } },

  // ── 성광 ──
  { id: 'scr_p_titan', tier: 'PRISMATIC', name: '성광 거인 두루마리', desc: '최대 HP +12%, 방어 · 마방 +20', stats: { pctHp: 0.12, flatArmor: 20, flatMr: 20 } },
  { id: 'scr_p_power', tier: 'PRISMATIC', name: '성광 힘 두루마리', desc: '조화의 힘 (공격력 +35 / 마력 +58)', stats: { adaptiveAd: 35, adaptiveAp: 58 } },
  { id: 'scr_p_crit', tier: 'PRISMATIC', name: '성광 일격 두루마리', desc: '치명타 확률 +18%, 치명타 피해 +20%', stats: { critChance: 0.18, bonusCritMult: 0.2 } },
  { id: 'scr_p_tempo', tier: 'PRISMATIC', name: '성광 질주 두루마리', desc: '공격속도 +25%, 시전 가속 +15, 이동속도 +5%', stats: { pctAtkSpd: 0.25, haste: 15, pctMoveSpd: 0.05 } },
];

export const SCROLLS: Record<string, ScrollDef> = Object.fromEntries(SCROLL_LIST.map((s) => [s.id, s]));

export function getScrollsByTier(tier: ScrollTier): ScrollDef[] {
  return SCROLL_LIST.filter((s) => s.tier === tier);
}

/**
 * 스크롤 등급 뽑기.
 * @param roll 0 이상 1 미만 난수 (시뮬레이션의 시드 난수를 넘겨 결과를 재현 가능하게)
 * @param pityCount 성광 없이 지금까지 산 횟수
 * @param luckBonus 서기관의 축복 등으로 황금 · 성광 확률 증가분(예: 0.1)
 */
export function rollScrollTier(roll: number, pityCount: number, luckBonus = 0): ScrollTier {
  if (pityCount + 1 >= MATCH_RULES.SCROLL_PITY_THRESHOLD) return 'PRISMATIC';
  // 증가분은 은빛 확률에서 빼서 황금 · 성광에 원래 비율대로 나눈다
  const upper = SCROLL_TIER_WEIGHTS.GOLD + SCROLL_TIER_WEIGHTS.PRISMATIC;
  const bonus = Math.min(Math.max(0, luckBonus), SCROLL_TIER_WEIGHTS.SILVER);
  const prismatic = SCROLL_TIER_WEIGHTS.PRISMATIC + bonus * (SCROLL_TIER_WEIGHTS.PRISMATIC / upper);
  const gold = SCROLL_TIER_WEIGHTS.GOLD + bonus * (SCROLL_TIER_WEIGHTS.GOLD / upper);
  if (roll < prismatic) return 'PRISMATIC';
  if (roll < prismatic + gold) return 'GOLD';
  return 'SILVER';
}
