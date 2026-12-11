export const SIM = {
  TICK_RATE: 20,
  FIXED_DT: 1 / 20,          // 0.05s
  RTDB_SEND_HZ: 12,          // Phase 1 Firebase 경량 전송 주기
  ARENA_RADIUS_PX: 580,      // 360 → 470 → 580: 숨고 돌아 들어갈 공간을 넓힘 (지형 배치는 arenas.ts가 비례 확대, 시야 거리는 그대로)
  UNIT_RADIUS_PX: 13,
  SPAWN_OFFSET_X: 350,
} as const;

export const MATCH_RULES = {
  MAX_PLAYERS: 8,
  MATCHMAKING_TIMEOUT_MS: 3500,
  INITIAL_LIFE_FLAME: 50,
  FAST_FORWARD_MS: 2000,
  MYTHIC_RESONANCE_CHANCE: 0.10,
  MAX_FATE_STONES: 3,
  /** 운명석 충전(광고 보상) 간격 30분 · 하루 최대 3회 (한국 시간 자정 기준, Firestore 규칙과 같아야 한다) */
  FATE_CHARGE_COOLDOWN_MS: 1_800_000,
  MAX_FATE_CHARGES_PER_DAY: 3,
  BASE_FATE_DICE: 2,
  LOSE_STREAK_BONUS_GOLD: 250,
  SCROLL_COST_GOLD: 500,
  SCROLL_DISCOUNT_GOLD: 350, // 서기관의 축복(eng_e06)
  SCROLL_PITY_THRESHOLD: 5,
  MAX_ARMORY_SLOTS: 2,
  /** 정비 상점 무구 진열대 [초안]: 라운드마다 바뀌는 무구 3개를 골드로 바로 구매 */
  ARMORY_SHOP_COST_GOLD: 800,
  ARMORY_SHOP_SIZE: 3,
  MAX_MYTHIC_RELIC_SLOTS: 1,
  // 라운드 패배 시 생명의 불꽃 감소 (R1~2 / R3~4 / R5~6 / R7+)
  LIFE_LOSS_BY_ROUND: [15, 15, 20, 20, 25, 25, 30] as const,
  LOSE_STREAK_BONUS_FROM: 2,
  // [초안] 골드 · 페이즈 시간
  ROUND_INCOME_GOLD: 300,
  ROUND_WIN_GOLD: 100,
  PREP_MS_FIRST: 25000,
  PREP_MS: 16000,              // 한 판 5~7분 목표에 맞춰 단축 (분석: 25초면 최대 약 10분)
  COMBAT_MAX_MS: 60000,
  RESULT_MS: 3000,
  /** 사람이 모두 탈락하고 봇만 남았을 때(관전) 정비 시간 */
  SPECTATOR_PREP_MS: 4000,
  /** 영혼 잔상이 링 시뮬레이션에서 쓰는 슬롯 번호 */
  ECHO_SLOT: 99,
} as const;

export const COMBAT_RULES = {
  BASE_CRIT_MULTIPLIER: 1.65,
  MAX_ATK_SPD: 3.0,
  MAX_ATK_SPD_MYTHIC: 3.5,   // 광속 연격(eng_m01)
  MIN_MOVE_SPD_PX: 70,
  MAX_TENACITY: 0.60,
  AUTO_ATTACK_SLOW_PCT: 0.30,        // 하위 호환용 기본 감속치
  AUTO_ATTACK_SLOW_MELEE_PCT: 0.15,  // 근접 평타 후 감속
  AUTO_ATTACK_SLOW_RANGED_PCT: 0.28, // 원거리 평타 후 감속 (가이드 42% → 밸런스 분석 후 28%)
  AUTO_ATTACK_SLOW_SEC: 0.20,
  HOMING_LOCKOFF_DIST_PX: 75,        // 근접 유도 해제 거리
  HOMING_MAX_DURATION_SEC: 0.14,     // 유도 최대 유지 시간
  HOMING_MAX_TOTAL_TURN_RAD: 0.38,   // 누적 최대 회전각 (약 22°)
  CC_DR_WINDOW_SEC: 6.0,
  CC_DR_MIN_DURATION_SEC: 0.20,
  MANA_CRYSTAL_SPAWN_SEC: [10, 25] as const,
  // 자기장(결계 축소): 15→40초 · 반지름 470이면 초당 약 19px로 빨라서 18→50초로 늦춤 (초당 약 15px)
  BARRIER_SHRINK_START_SEC: 18,
  BARRIER_SHRINK_END_SEC: 50,
  ROUND_TIMEOUT_SEC: 54,
  BARRIER_HEAL_REDUCTION: 0.60,
  // 라운드 성장 (2라운드부터 라운드마다 누적)
  ROUND_SCALING_HP: 100,
  ROUND_SCALING_AD: 5,
  ROUND_SCALING_AP: 8,         // AP 수치가 AD보다 약 1.67배 크므로 AD 5에 맞춘 값
  ROUND_SCALING_DEF: 3,
  /** 조화의 힘 환산비: 공격력 1 = 마력 약 1.67 (각인 · 스크롤 18:30 비율) */
  ADAPTIVE_AP_PER_AD: 30 / 18,
} as const;

export const PROGRESSION_RULES = {
  MAX_SOUL_LEVEL: 10,
  MAX_MASTERY_LEVEL: 10,
  MAX_OVERFLOW_EXP: 300,
  REBIRTH_CURVE_CAP: 5,
  PROMOTION_MASTERY_LEVEL: 5,
  // 순위별 기본 EXP (1위 ~ 8위)
  RANK_BASE_EXP: [140, 120, 105, 90, 75, 65, 55, 45] as const,
  ROUND_WIN_BONUS_EXP: 10,
  /** EXP · 영혼석 라운드 승리 보너스를 세는 최대 승수 */
  MAX_BONUS_ROUND_WINS: 6,
  // 매치 정산 영혼석: max(최소, 1위 기본 - (순위-1) × 감소) + 라운드 승리 × 보너스
  MATCH_STONES_FIRST: 200,
  MATCH_STONES_PER_RANK: 20,
  MATCH_STONES_MIN: 40,
  ROUND_WIN_BONUS_STONES: 15,
  // 환생 보상 영혼석: 기본 + min(차수-1, 상한) × 증가
  REBIRTH_STONES_BASE: 400,
  REBIRTH_STONES_STEP: 100,
  REBIRTH_STONES_STEP_CAP: 4,
  // 직업 숙련도 레벨업 구간 EXP (Lv.1->2 ... Lv.9->10, 누적 4400)
  MASTERY_LEVEL_EXP: [80, 120, 160, 240, 350, 500, 700, 950, 1300] as const,
} as const;

export type BaseJobId = 'vanguard' | 'arcanist' | 'ranger';
export type RebirthJobId = 'berserker' | 'necromancer' | 'shadowblade';
export type JobId = BaseJobId | RebirthJobId;

export const JOB_PROMOTION_MAP: Record<BaseJobId, RebirthJobId> = {
  vanguard: 'berserker',
  arcanist: 'necromancer',
  ranger: 'shadowblade',
};