import { BaseJobId, JobId } from './constants';
import { BaseUnitStats } from '../domain/statCalculator';

// =============================================================================
// 직업 6종 마스터 데이터
//
// 가이드 확정 수치: 이동속도, 근접 평타 사거리(56/60/54), 원거리 투사체 속도(370/440),
//                  약한 유도 선회(1.3~1.4 rad/s), 2타입 대쉬 수치, 근접 평타 선딜 0.15초
// [초안] 표시: 체력 · 공격력 · 방어 · 공속 · 원거리 사거리 등 가이드에 없는 값 (밸런스 테스트 후 조정)
//
// 수평 확장 원칙: 환생 직업은 원래 직업보다 "강한" 직업이 아니라 "다르게 노는" 직업이다.
//   - 모든 직업이 패시브를 하나씩 가진다 (skills.ts JOB_PASSIVES)
//   - 원래 직업: 스탯이 탄탄하고 기믹이 단순한 안정형
//   - 환생 직업: 기믹이 강한 대신 기본 스탯을 내준 고위험 · 고보상형
//   - 기본 스탯 예산(jobStatBudget)은 환생 직업이 원래 직업을 넘지 않는다 (data.test.ts가 검사)
// =============================================================================

/** 각인 태그 매칭 · 직업 성향 분류에 쓰는 태그 */
export type SkillTag =
  | 'COMMON'
  | 'MELEE'
  | 'RANGED'
  | 'MOVE'
  | 'MULTIHIT'
  | 'DEFENSE'
  | 'ZONE'
  | 'EXECUTE'
  | 'VAMP'
  | 'PROJECTILE'
  | 'CONTROL'
  | 'STEALTH'
  | 'SUMMON';

export const SKILL_TAGS: readonly SkillTag[] = [
  'COMMON', 'MELEE', 'RANGED', 'MOVE', 'MULTIHIT', 'DEFENSE', 'ZONE',
  'EXECUTE', 'VAMP', 'PROJECTILE', 'CONTROL', 'STEALTH', 'SUMMON',
];

/** UI 표시용 한글 라벨 */
export const SKILL_TAG_LABELS: Record<SkillTag, string> = {
  COMMON: '공용',
  MELEE: '근접',
  RANGED: '원거리',
  MOVE: '기동',
  MULTIHIT: '연타',
  DEFENSE: '방어',
  ZONE: '장판',
  EXECUTE: '마무리',
  VAMP: '흡혈',
  PROJECTILE: '투사체',
  CONTROL: '제어',
  STEALTH: '은신',
  SUMMON: '소환',
};

export type JobTier = 'BASE' | 'REBIRTH';
export type DamageType = 'PHYSICAL' | 'MAGIC' | 'TRUE';

// ---------------------------------------------------------------- 대쉬 (Space)

/** 근접 — 돌파 스텝 */
export interface MeleeDashDef {
  type: 'MELEE';
  distancePx: number;
  invulnSec: number;
  cooldownSec: number;
  /** 적 방향으로 대쉬하면 거리 추가 */
  chaseBonusPx: number;
  /** 적 방향 대쉬 후 이속 증가 */
  chaseHastePct: number;
  chaseHasteSec: number;
  /** 무적 중 적 자동 평타 투사체 접촉 시 베어내기 → 대쉬 쿨 환급(1회) */
  cleaveCdRefundSec: number;
}

/** 원거리 — 회피 스텝 */
export interface RangedDashDef {
  type: 'RANGED';
  distancePx: number;
  invulnSec: number;
  cooldownSec: number;
  /** 대쉬 종료 시 평타 쿨타임 초기화 */
  resetsAutoAttack: true;
}

export type DashDef = MeleeDashDef | RangedDashDef;
export type DashType = DashDef['type'];

export const MELEE_DASH: MeleeDashDef = {
  type: 'MELEE',
  distancePx: 120,
  invulnSec: 0.18,
  cooldownSec: 4.5,
  chaseBonusPx: 15,
  chaseHastePct: 0.15,
  chaseHasteSec: 0.8,
  cleaveCdRefundSec: 0.8,
};

export const RANGED_DASH: RangedDashDef = {
  type: 'RANGED',
  distancePx: 90,
  invulnSec: 0.24,
  cooldownSec: 5.0, // 가이드 6초 → 원거리 기동 보완으로 5초
  resetsAutoAttack: true,
};

// ---------------------------------------------------------------- 자동 평타

interface AutoAttackDamage {
  damageType: DamageType;
  /** 기본 피해 */
  baseDamage: number;
  /** 공격력 계수 */
  adRatio: number;
  /** 마력 계수 */
  apRatio: number;
}

/** 근접 부채꼴 스윙 (선딜 동안 범위 밖으로 피하면 회피 가능) */
export interface MeleeAutoAttackDef extends AutoAttackDamage {
  kind: 'MELEE_ARC';
  arcDeg: number;
  windupSec: number;
}

/** 원거리 약한 유도 투사체 (가까워지거나 오래 날거나 많이 꺾이면 유도 해제) */
export interface ProjectileAutoAttackDef extends AutoAttackDamage {
  kind: 'PROJECTILE';
  windupSec: number;
  projectileSpeedPx: number;
  projectileRadiusPx: number;
  homingTurnRadPerSec: number;
}

export type AutoAttackDef = MeleeAutoAttackDef | ProjectileAutoAttackDef;

// ---------------------------------------------------------------- 직업 정의

export interface JobDef {
  id: JobId;
  name: string;
  tier: JobTier;
  /** 환생 직업만: 전직 원래 직업 */
  promotesFrom?: BaseJobId;
  /** 한 줄 소개 */
  summary: string;
  tags: readonly SkillTag[];
  baseStats: BaseUnitStats;
  dash: DashDef;
  autoAttack: AutoAttackDef;
}

export const JOBS: Record<JobId, JobDef> = {
  vanguard: {
    id: 'vanguard',
    name: '전사',
    tier: 'BASE',
    summary: '단단한 체력과 정면 방어로 버티며 거리를 좁히는 근접 탱커 (안정형)',
    tags: ['MELEE', 'DEFENSE', 'CONTROL', 'MOVE'],
    baseStats: {
      maxHp: 880, ad: 55, ap: 0, armor: 24, mr: 24, // 960/58/28 → 880/55/24: 봇 대전 승률 79% → 60% (2026-12 조정)
      atkSpd: 0.95,                                  // [초안]
      moveSpd: 166,
      attackRange: 56,
      primaryAdaptive: 'AD',
    },
    dash: MELEE_DASH,
    autoAttack: { kind: 'MELEE_ARC', arcDeg: 110, windupSec: 0.15, damageType: 'PHYSICAL', baseDamage: 0, adRatio: 1.0, apRatio: 0 },
  },

  arcanist: {
    id: 'arcanist',
    name: '마법사',
    tier: 'BASE',
    summary: '스킬과 평타를 엮어 직접 피해를 넣고 장판으로 공간을 장악하는 마법 딜러 (직접 딜형)',
    tags: ['RANGED', 'ZONE', 'CONTROL', 'PROJECTILE'],
    baseStats: {
      maxHp: 1000, ad: 24, ap: 98, armor: 22, mr: 30, // 930/86 → 1000/98: 원거리 승률 33% → 44% (2026-12 조정)
      atkSpd: 0.85,                                  // [초안]
      moveSpd: 156,
      attackRange: 300,                              // [초안]
      primaryAdaptive: 'AP',
    },
    dash: RANGED_DASH,
    autoAttack: {
      kind: 'PROJECTILE', windupSec: 0.1, projectileSpeedPx: 520, projectileRadiusPx: 8, homingTurnRadPerSec: 1.3,
      damageType: 'MAGIC', baseDamage: 22, adRatio: 0, apRatio: 0.6,
    },
  },

  ranger: {
    id: 'ranger',
    name: '궁수',
    tier: 'BASE',
    summary: '같은 대상을 계속 쏠수록 빨라지는 긴 사거리 지속 딜러 (견제형)',
    tags: ['RANGED', 'PROJECTILE', 'MULTIHIT', 'EXECUTE'],
    baseStats: {
      maxHp: 1000, ad: 90, ap: 0, armor: 24, mr: 22, // 930/78 → 1000/90: 승률 22% → 41% (2026-12 조정)
      atkSpd: 1.1,                                  // 1.0 → 1.1
      moveSpd: 160,
      attackRange: 330,                             // [초안]
      primaryAdaptive: 'AD',
    },
    dash: RANGED_DASH,
    autoAttack: {
      kind: 'PROJECTILE', windupSec: 0.08, projectileSpeedPx: 600, projectileRadiusPx: 7, homingTurnRadPerSec: 1.4,
      damageType: 'PHYSICAL', baseDamage: 0, adRatio: 1.0, apRatio: 0,
    },
  },

  berserker: {
    id: 'berserker',
    name: '광전사',
    tier: 'REBIRTH',
    promotesFrom: 'vanguard',
    summary: '체력을 내주고 화력을 얻는 고위험 근접 딜러 — 맞을수록 빨라지고 흡혈로 버틴다 (도박형)',
    tags: ['MELEE', 'VAMP', 'MULTIHIT', 'EXECUTE'],
    baseStats: {
      maxHp: 940, ad: 58, ap: 0, armor: 24, mr: 22, // [초안] 전사보다 낮은 대신 피의 광기로 보충
      atkSpd: 0.95,                                  // [초안]
      moveSpd: 170,
      attackRange: 60,
      primaryAdaptive: 'AD',
    },
    dash: MELEE_DASH,
    autoAttack: { kind: 'MELEE_ARC', arcDeg: 120, windupSec: 0.15, damageType: 'PHYSICAL', baseDamage: 0, adRatio: 1.0, apRatio: 0 },
  },

  necromancer: {
    id: 'necromancer',
    name: '강령술사',
    tier: 'REBIRTH',
    promotesFrom: 'arcanist',
    summary: '본체는 약하고 해골 · 사신 기사가 대신 싸우는 소환사 (간접 딜형)',
    tags: ['SUMMON', 'ZONE', 'CONTROL', 'RANGED'],
    baseStats: {
      maxHp: 850, ad: 20, ap: 66, armor: 16, mr: 28, // 760/56 → 850/66: 승률 35% → 48% (2026-12 조정)
      atkSpd: 0.75,                                  // [초안]
      moveSpd: 154,
      attackRange: 290,                              // [초안]
      primaryAdaptive: 'AP',
    },
    dash: RANGED_DASH,
    autoAttack: {
      kind: 'PROJECTILE', windupSec: 0.1, projectileSpeedPx: 520, projectileRadiusPx: 8, homingTurnRadPerSec: 1.3,
      damageType: 'MAGIC', baseDamage: 16, adRatio: 0, apRatio: 0.5,
    },
  },

  shadowblade: {
    id: 'shadowblade',
    name: '그림자 암살자',
    tier: 'REBIRTH',
    promotesFrom: 'ranger',
    summary: '분신 · 은신으로 등 뒤를 노려 한 번에 몰아치는 암살자 — 실패하면 버티기 어렵다 (순간 폭발형)',
    tags: ['MELEE', 'STEALTH', 'MOVE', 'EXECUTE'],
    baseStats: {
      maxHp: 800, ad: 56, ap: 0, armor: 22, mr: 22, // [초안] 궁수 이하 예산, 배후 습격으로 폭발력
      atkSpd: 1.0,                                  // [초안]
      moveSpd: 176,
      attackRange: 54,
      primaryAdaptive: 'AD',
    },
    dash: MELEE_DASH,
    autoAttack: { kind: 'MELEE_ARC', arcDeg: 100, windupSec: 0.15, damageType: 'PHYSICAL', baseDamage: 0, adRatio: 1.0, apRatio: 0 },
  },
};

export const JOB_IDS: readonly JobId[] = ['vanguard', 'arcanist', 'ranger', 'berserker', 'necromancer', 'shadowblade'];

export function isRebirthJob(jobId: JobId): boolean {
  return JOBS[jobId].tier === 'REBIRTH';
}

/**
 * 기본 스탯 예산 = 물리 기준 유효 체력 × 평타 초당 피해 (패시브 · 스킬 제외).
 * 환생 직업은 원래 직업 예산을 넘지 않게 맞춘다 (힘 대신 기믹으로 차별화).
 */
export function jobStatBudget(jobId: JobId): number {
  const { baseStats: s, autoAttack: aa } = JOBS[jobId];
  const effectiveHp = s.maxHp * (1 + s.armor / 100);
  const hit = aa.baseDamage + aa.adRatio * s.ad + aa.apRatio * s.ap;
  return effectiveHp * hit * s.atkSpd;
}
