import { BaseJobId, JobId, RebirthJobId } from './constants';
import { DamageType, SkillTag } from './jobs';
import { StatusApplySpec } from '../domain/statusEffects';

// =============================================================================
// 6직업 Q / E / R 스킬과 환생 직업 패시브
//
// 규칙: 직업 스킬은 100% 수동 논타겟 (유도 없음). 모바일 짧은 탭은 발사 각도만 적 방향으로 보정.
// 환생 3직업 기믹은 가이드 3장 ③을 따르고, 기본 3직업 스킬과 모든 수치는 [초안]이다.
//
// 각 스킬의 효과 수치는 타입으로 고정해 두어서, 시뮬레이션이 없는 이름을 읽으면 컴파일 에러가 난다.
// =============================================================================

export type SkillSlot = 'Q' | 'E' | 'R';
export const SKILL_SLOTS: readonly SkillSlot[] = ['Q', 'E', 'R'];

/** 조준 방식: 방향(직선) · 지점(땅 찍기) · 자신 */
export type AimMode = 'DIRECTION' | 'POINT' | 'SELF';

export interface DamageSpec {
  type: DamageType;
  base: number;
  adRatio: number;
  apRatio: number;
}

/** 소환 · 설치 엔티티 (CompactRingSnapshot.z 코드와 연결: ringEntities.ts) */
export type SummonEntity = 'SKELETON' | 'DEATH_KNIGHT' | 'SHADOW_CLONE';

/** 지속 장판이 끝날 때 터지는 효과 */
export interface ZoneEndBurst {
  damage?: DamageSpec;
  applies: readonly StatusApplySpec[];
}

/** 스킬이 적에게 닿는 방식 */
export type SkillDelivery =
  | { kind: 'PROJECTILE'; speedPx: number; radiusPx: number; pierce: boolean; shots: number; shotIntervalSec: number }
  | { kind: 'LINE'; lengthPx: number; widthPx: number }
  | { kind: 'CIRCLE'; radiusPx: number; delaySec: number }
  | { kind: 'ZONE'; radiusPx: number; durationSec: number; tickSec: number; endBurst?: ZoneEndBurst }
  | { kind: 'DASH'; distancePx: number; speedPx: number; widthPx: number }
  | { kind: 'LEAP'; distancePx: number; airTimeSec: number; landRadiusPx: number }
  | { kind: 'TRAP'; radiusPx: number; armSec: number; lifetimeSec: number; maxActive: number }
  | { kind: 'SUMMON'; entity: SummonEntity; count: number }
  | { kind: 'SELF' };

/** 환생 직업 전용 기믹 (rebirthMechanics.ts가 처리) */
export type RebirthSkillMechanic =
  | {
      kind: 'AXE_THROW';
      /** 사거리 끝 또는 적중 지점에 도끼가 떨어지고, 주우면 쿨 환급 + 이속 */
      axeLifetimeSec: number;
      pickupRadiusPx: number;
      cdRefundPct: number;
      pickupHastePct: number;
      pickupHasteSec: number;
    }
  | {
      kind: 'FRENZY_LEAP';
      hpCostPct: number;
      /** 적중 시 소모한 HP의 몇 배를 보호막으로 */
      shieldRatioOfCost: number;
      shieldSec: number;
      adBonusPct: number;
      buffSec: number;
    }
  | {
      kind: 'UNDYING_RAGE';
      durationSec: number;
      /** 지속 중 받은 피해의 일부를 끝날 때 주변에 폭발 */
      storedDamageBlastPct: number;
      blastRadiusPx: number;
    }
  | {
      kind: 'SKELETON_SUMMON';
      maxSkeletons: number;
      lifetimeSec: number;
      hpBase: number;
      hpApRatio: number;
      damageBase: number;
      damageApRatio: number;
      atkSpd: number;
      moveSpd: number;
      /** 최대치에서 다시 쓰면 해골 전원이 자폭 돌진 */
      kamikazeDamageBase: number;
      kamikazeApRatio: number;
      kamikazeRadiusPx: number;
    }
  | {
      kind: 'GRASP_ZONE';
      /** 장판 안에 연속으로 머문 시간이 이만큼이면 공포 */
      fearAfterStaySec: number;
      fearSec: number;
    }
  | {
      kind: 'DEATH_KNIGHT';
      lifetimeSec: number;
      hpBase: number;
      hpApRatio: number;
      damageBase: number;
      damageApRatio: number;
      atkSpd: number;
      moveSpd: number;
      shockwaveRadiusPx: number;
      /** 지속 중 모든 소환수 공속 증가 */
      summonAtkSpdBonus: number;
    }
  | {
      kind: 'TWIN_SHURIKEN';
      /** 분신이 있으면 같은 표창을 이 비율 피해로 복제 발사 */
      cloneCopyRatio: number;
    }
  | {
      kind: 'LIVING_SHADOW';
      cloneLifetimeSec: number;
      /** 이 시간 안에 다시 쓰면 분신과 위치 교체 + 은신 */
      swapWindowSec: number;
      stealthSec: number;
    }
  | {
      kind: 'REAPER_MARK';
      invulnSec: number;
      /** 대상 등 뒤 이 거리로 순간이동 */
      blinkBehindPx: number;
      markSec: number;
      /** 낙인 동안 대상이 받은 피해의 일부를 끝날 때 추가로 터뜨림 */
      storedDamagePct: number;
    };

export interface SkillDef {
  id: string;
  jobId: JobId;
  slot: SkillSlot;
  name: string;
  desc: string;
  cooldownSec: number;
  castTimeSec: number;
  aim: AimMode;
  rangePx: number;
  tags: readonly SkillTag[];
  delivery: SkillDelivery;
  damage?: DamageSpec;
  /** 맞은 적에게 거는 상태이상 */
  applies: readonly StatusApplySpec[];
  /** 시전자 자신에게 거는 상태 */
  selfApplies?: readonly StatusApplySpec[];
  /** 넉백으로 벽 · 석주에 부딪히면 추가 기절 */
  wallSlamStunSec?: number;
  mechanic?: RebirthSkillMechanic;
}

// ---------------------------------------------------------------- 스킬 목록

const SKILL_LIST: readonly SkillDef[] = [
  // ── 전사 ─────────────────────────────────────────────────────
  {
    id: 'vanguard_q', jobId: 'vanguard', slot: 'Q', name: '방패 돌격',
    desc: '방패를 앞세워 돌진해 처음 부딪힌 적에게 피해를 주고 0.35초 기절시킨다.',
    cooldownSec: 8, castTimeSec: 0, aim: 'DIRECTION', rangePx: 140, tags: ['MELEE', 'MOVE', 'CONTROL'],
    delivery: { kind: 'DASH', distancePx: 140, speedPx: 700, widthPx: 50 },
    damage: { type: 'PHYSICAL', base: 50, adRatio: 0.8, apRatio: 0 },
    applies: [{ kind: 'STUN', durationSec: 0.35 }],
  },
  {
    id: 'vanguard_e', jobId: 'vanguard', slot: 'E', name: '강철 회전',
    desc: '무기를 휘둘러 주변 적에게 피해와 둔화를 주고, 최대 HP 7% 보호막을 3초간 얻는다.',
    cooldownSec: 10, castTimeSec: 0, aim: 'SELF', rangePx: 0, tags: ['MELEE', 'DEFENSE'],
    delivery: { kind: 'CIRCLE', radiusPx: 95, delaySec: 0 },
    damage: { type: 'PHYSICAL', base: 40, adRatio: 0.6, apRatio: 0 },
    applies: [{ kind: 'SLOW', durationSec: 1.0, magnitude: 0.25 }],
    selfApplies: [{ kind: 'SHIELD', durationSec: 3, magnitude: 0.07 }],
  },
  {
    id: 'vanguard_r', jobId: 'vanguard', slot: 'R', name: '대지 분쇄',
    desc: '전방으로 충격파를 보내 적을 밀어낸다. 벽이나 석주에 부딪히면 0.7초 기절.',
    cooldownSec: 35, castTimeSec: 0.35, aim: 'DIRECTION', rangePx: 260, tags: ['MELEE', 'CONTROL'],
    delivery: { kind: 'LINE', lengthPx: 260, widthPx: 80 },
    damage: { type: 'PHYSICAL', base: 120, adRatio: 1.2, apRatio: 0 },
    applies: [{ kind: 'KNOCKBACK', durationSec: 0.3, distancePx: 140 }],
    wallSlamStunSec: 0.7,
  },

  // ── 마법사 ───────────────────────────────────────────────────
  {
    id: 'arcanist_q', jobId: 'arcanist', slot: 'Q', name: '비전 화살',
    desc: '직선으로 마력 화살을 쏜다.',
    cooldownSec: 5, castTimeSec: 0.15, aim: 'DIRECTION', rangePx: 520, tags: ['RANGED', 'PROJECTILE'],
    delivery: { kind: 'PROJECTILE', speedPx: 620, radiusPx: 10, pierce: false, shots: 1, shotIntervalSec: 0 },
    damage: { type: 'MAGIC', base: 70, adRatio: 0, apRatio: 0.75 },
    applies: [],
  },
  {
    id: 'arcanist_e', jobId: 'arcanist', slot: 'E', name: '중력장',
    desc: '지점에 2초간 중력장을 펼쳐 지속 피해와 둔화를 주고, 끝날 때 안에 있는 적을 0.8초 속박한다.',
    cooldownSec: 11, castTimeSec: 0.2, aim: 'POINT', rangePx: 420, tags: ['ZONE', 'CONTROL'],
    delivery: {
      kind: 'ZONE', radiusPx: 100, durationSec: 2.0, tickSec: 0.5,
      endBurst: { applies: [{ kind: 'ROOT', durationSec: 0.8 }] },
    },
    damage: { type: 'MAGIC', base: 15, adRatio: 0, apRatio: 0.15 },
    applies: [{ kind: 'SLOW', durationSec: 0.6, magnitude: 0.35 }],
  },
  {
    id: 'arcanist_r', jobId: 'arcanist', slot: 'R', name: '유성 낙하',
    desc: '1초 뒤 지점에 유성이 떨어져 큰 피해를 주고 0.75초 띄운다.',
    cooldownSec: 38, castTimeSec: 0.3, aim: 'POINT', rangePx: 480, tags: ['ZONE', 'CONTROL'],
    delivery: { kind: 'CIRCLE', radiusPx: 130, delaySec: 1.0 },
    damage: { type: 'MAGIC', base: 160, adRatio: 0, apRatio: 1.0 },
    applies: [{ kind: 'AIRBORNE', durationSec: 0.75 }],
  },

  // ── 궁수 ─────────────────────────────────────────────────────
  {
    id: 'ranger_q', jobId: 'ranger', slot: 'Q', name: '관통 사격',
    desc: '시위를 당겨 적을 꿰뚫는 화살을 멀리 쏜다.',
    cooldownSec: 6, castTimeSec: 0.25, aim: 'DIRECTION', rangePx: 620, tags: ['RANGED', 'PROJECTILE', 'EXECUTE'],
    delivery: { kind: 'PROJECTILE', speedPx: 900, radiusPx: 8, pierce: true, shots: 1, shotIntervalSec: 0 },
    damage: { type: 'PHYSICAL', base: 70, adRatio: 1.1, apRatio: 0 },
    applies: [],
  },
  {
    id: 'ranger_e', jobId: 'ranger', slot: 'E', name: '올가미 덫',
    desc: '0.5초 뒤 작동하는 덫을 설치한다. 밟은 적은 피해를 입고 1초 속박. 최대 2개.',
    cooldownSec: 10, castTimeSec: 0.1, aim: 'POINT', rangePx: 300, tags: ['RANGED', 'CONTROL'],
    delivery: { kind: 'TRAP', radiusPx: 40, armSec: 0.5, lifetimeSec: 12, maxActive: 2 },
    damage: { type: 'PHYSICAL', base: 30, adRatio: 0.4, apRatio: 0 },
    applies: [{ kind: 'ROOT', durationSec: 1.0 }],
  },
  {
    id: 'ranger_r', jobId: 'ranger', slot: 'R', name: '화살비',
    desc: '지점에 2.5초간 화살을 퍼부어 지속 피해와 둔화를 준다.',
    cooldownSec: 36, castTimeSec: 0.3, aim: 'POINT', rangePx: 520, tags: ['RANGED', 'ZONE', 'MULTIHIT'],
    delivery: { kind: 'ZONE', radiusPx: 120, durationSec: 2.5, tickSec: 0.25 },
    damage: { type: 'PHYSICAL', base: 14, adRatio: 0.22, apRatio: 0 },
    applies: [{ kind: 'SLOW', durationSec: 0.5, magnitude: 0.3 }],
  },

  // ── 광전사 ───────────────────────────────────────────────────
  {
    id: 'berserker_q', jobId: 'berserker', slot: 'Q', name: '야만의 도끼',
    desc: '도끼를 던진다. 도끼는 땅에 떨어지고, 주우면 쿨타임 55% 반환 + 2초간 이속 20%.',
    cooldownSec: 8, castTimeSec: 0.1, aim: 'DIRECTION', rangePx: 480, tags: ['MELEE', 'PROJECTILE'],
    delivery: { kind: 'PROJECTILE', speedPx: 650, radiusPx: 14, pierce: false, shots: 1, shotIntervalSec: 0 },
    damage: { type: 'PHYSICAL', base: 70, adRatio: 1.0, apRatio: 0 },
    applies: [],
    mechanic: { kind: 'AXE_THROW', axeLifetimeSec: 5, pickupRadiusPx: 34, cdRefundPct: 0.55, pickupHastePct: 0.2, pickupHasteSec: 2 },
  },
  {
    id: 'berserker_e', jobId: 'berserker', slot: 'E', name: '광란의 도약',
    desc: '현재 HP 8%를 소모해 도약한다. 착지해 적을 맞히면 소모한 HP의 150% 보호막과 AD +15%(4초).',
    cooldownSec: 11, castTimeSec: 0, aim: 'POINT', rangePx: 260, tags: ['MELEE', 'MOVE', 'VAMP'],
    delivery: { kind: 'LEAP', distancePx: 260, airTimeSec: 0.35, landRadiusPx: 90 },
    damage: { type: 'PHYSICAL', base: 60, adRatio: 0.7, apRatio: 0 },
    applies: [],
    mechanic: { kind: 'FRENZY_LEAP', hpCostPct: 0.08, shieldRatioOfCost: 1.5, shieldSec: 3, adBonusPct: 0.15, buffSec: 4 },
  },
  {
    id: 'berserker_r', jobId: 'berserker', slot: 'R', name: '불사의 격노',
    desc: '3.5초간 HP가 1 아래로 내려가지 않는다. 끝날 때 그동안 받은 피해의 25%를 주변에 폭발시킨다.',
    cooldownSec: 40, castTimeSec: 0, aim: 'SELF', rangePx: 0, tags: ['MELEE', 'DEFENSE', 'EXECUTE'],
    delivery: { kind: 'SELF' },
    applies: [],
    selfApplies: [{ kind: 'UNDYING', durationSec: 3.5 }],
    mechanic: { kind: 'UNDYING_RAGE', durationSec: 3.5, storedDamageBlastPct: 0.25, blastRadiusPx: 150 },
  },

  // ── 강령술사 ─────────────────────────────────────────────────
  {
    id: 'necromancer_q', jobId: 'necromancer', slot: 'Q', name: '해골 소환',
    desc: '해골 병사를 1기 소환한다(최대 3기). 최대치에서 다시 쓰면 해골 전원이 자폭 돌진한다.',
    cooldownSec: 6, castTimeSec: 0.2, aim: 'POINT', rangePx: 200, tags: ['SUMMON'],
    delivery: { kind: 'SUMMON', entity: 'SKELETON', count: 1 },
    applies: [],
    mechanic: {
      kind: 'SKELETON_SUMMON', maxSkeletons: 3, lifetimeSec: 12,
      hpBase: 130, hpApRatio: 0.6, damageBase: 12, damageApRatio: 0.2, atkSpd: 1.0, moveSpd: 160,
      kamikazeDamageBase: 60, kamikazeApRatio: 0.45, kamikazeRadiusPx: 70,
    },
  },
  {
    id: 'necromancer_e', jobId: 'necromancer', slot: 'E', name: '망자의 손아귀',
    desc: '3초간 저주 장판을 깐다. 안에 1.2초 연속으로 머문 적은 0.9초 공포에 빠진다.',
    cooldownSec: 12, castTimeSec: 0.2, aim: 'POINT', rangePx: 400, tags: ['ZONE', 'CONTROL'],
    delivery: { kind: 'ZONE', radiusPx: 105, durationSec: 3.0, tickSec: 0.5 },
    damage: { type: 'MAGIC', base: 12, adRatio: 0, apRatio: 0.12 },
    applies: [],
    mechanic: { kind: 'GRASP_ZONE', fearAfterStaySec: 1.2, fearSec: 0.9 },
  },
  {
    id: 'necromancer_r', jobId: 'necromancer', slot: 'R', name: '사신 기사 강림',
    desc: '사신 기사를 불러내며 주변에 충격파를 일으킨다. 지속 중 모든 소환수 공속 +40%.',
    cooldownSec: 40, castTimeSec: 0.4, aim: 'SELF', rangePx: 0, tags: ['SUMMON', 'ZONE'],
    delivery: { kind: 'SUMMON', entity: 'DEATH_KNIGHT', count: 1 },
    damage: { type: 'MAGIC', base: 100, adRatio: 0, apRatio: 0.8 },
    applies: [{ kind: 'KNOCKBACK', durationSec: 0.25, distancePx: 80 }],
    mechanic: {
      kind: 'DEATH_KNIGHT', lifetimeSec: 10, hpBase: 600, hpApRatio: 2.0,
      damageBase: 40, damageApRatio: 0.4, atkSpd: 0.9, moveSpd: 165,
      shockwaveRadiusPx: 150, summonAtkSpdBonus: 0.4,
    },
  },

  // ── 그림자 암살자 ────────────────────────────────────────────
  {
    id: 'shadowblade_q', jobId: 'shadowblade', slot: 'Q', name: '표창 2연타',
    desc: '표창을 연달아 2발 던진다. 분신이 있으면 분신도 65% 피해로 같이 던진다.',
    cooldownSec: 6, castTimeSec: 0, aim: 'DIRECTION', rangePx: 480, tags: ['PROJECTILE', 'MULTIHIT'],
    delivery: { kind: 'PROJECTILE', speedPx: 760, radiusPx: 9, pierce: false, shots: 2, shotIntervalSec: 0.12 },
    damage: { type: 'PHYSICAL', base: 40, adRatio: 0.6, apRatio: 0 },
    applies: [],
    mechanic: { kind: 'TWIN_SHURIKEN', cloneCopyRatio: 0.65 },
  },
  {
    id: 'shadowblade_e', jobId: 'shadowblade', slot: 'E', name: '살아있는 그림자',
    desc: '지점에 분신을 놓는다. 3초 안에 다시 쓰면 분신과 위치를 바꾸고 0.6초 은신한다.',
    cooldownSec: 12, castTimeSec: 0, aim: 'POINT', rangePx: 320, tags: ['MOVE', 'STEALTH'],
    delivery: { kind: 'SUMMON', entity: 'SHADOW_CLONE', count: 1 },
    applies: [],
    mechanic: { kind: 'LIVING_SHADOW', cloneLifetimeSec: 4, swapWindowSec: 3, stealthSec: 0.6 },
  },
  {
    id: 'shadowblade_r', jobId: 'shadowblade', slot: 'R', name: '사신의 낙인',
    desc: '0.4초 무적 · 은신 후 방향의 첫 적 등 뒤로 순간이동해 베고 2.5초 낙인. 낙인 동안 받은 피해의 35%가 추가로 터진다.',
    cooldownSec: 36, castTimeSec: 0, aim: 'DIRECTION', rangePx: 380, tags: ['STEALTH', 'EXECUTE', 'MOVE'],
    delivery: { kind: 'LINE', lengthPx: 380, widthPx: 60 },
    damage: { type: 'PHYSICAL', base: 90, adRatio: 1.0, apRatio: 0 },
    applies: [],
    selfApplies: [{ kind: 'INVULNERABLE', durationSec: 0.4 }, { kind: 'STEALTH', durationSec: 0.4 }],
    mechanic: { kind: 'REAPER_MARK', invulnSec: 0.4, blinkBehindPx: 40, markSec: 2.5, storedDamagePct: 0.35 },
  },
];

export const SKILLS: Record<string, SkillDef> = Object.fromEntries(SKILL_LIST.map((s) => [s.id, s]));

/** 직업의 Q · E · R 스킬 */
export function getJobSkills(jobId: JobId): Record<SkillSlot, SkillDef> {
  const pick = (slot: SkillSlot): SkillDef => {
    const s = SKILL_LIST.find((x) => x.jobId === jobId && x.slot === slot);
    if (!s) throw new Error(`SKILL_NOT_FOUND:${jobId}:${slot}`);
    return s;
  };
  return { Q: pick('Q'), E: pick('E'), R: pick('R') };
}

// ---------------------------------------------------------------- 직업 패시브 (6직업 모두)
//
// 원래 직업 패시브는 단순하고 꾸준한 효과, 환생 직업 패시브는 조건부로 크게 터지는 효과로 대비시킨다.
//   전사 불굴(위기 때 보호막 1회)      ↔ 광전사 피의 광기(잃은 체력만큼 공속 · 흡혈)
//   마법사 마력 과부하(스킬→평타 연계) ↔ 강령술사 영혼 수확(저주 중첩 → 해골 소환)
//   궁수 집중 사격(연속 평타 공속 중첩) ↔ 그림자 암살자 배후 습격(등 뒤 · 은신 확정 치명)

export type JobPassiveMechanic =
  | {
      kind: 'UNYIELDING';
      /** HP가 이 비율 아래로 처음 떨어지면 (라운드당 1회) */
      hpThresholdPct: number;
      /** 최대 HP 비례 보호막 */
      shieldPct: number;
      shieldSec: number;
    }
  | {
      kind: 'ARCANE_OVERLOAD';
      /** 스킬 적중 후 이 시간 안의 다음 평타에 추가 마법 피해 */
      windowSec: number;
      bonusDamage: DamageSpec;
    }
  | {
      kind: 'FOCUS_FIRE';
      /** 같은 대상을 연속으로 맞히면 공속 중첩 */
      atkSpdPerStack: number;
      maxStacks: number;
      stackDurationSec: number;
    }
  | RebirthPassiveMechanic;

export type RebirthPassiveMechanic =
  | {
      kind: 'BLOOD_FRENZY';
      /** 잃은 HP 10%당 */
      atkSpdPer10Missing: number;
      omnivampPer10Missing: number;
    }
  | {
      kind: 'SOUL_HARVEST';
      /** 평타 · 스킬 적중마다 저주 1중첩, 최대치에서 해골 자동 소환 */
      stacksToSummon: number;
      stackDurationSec: number;
      summonIcdSec: number;
    }
  | {
      kind: 'BACKSTAB';
      /** 대상 등 뒤 이 각도 안이거나 은신 해제 첫 타격이면 확정 치명 + 추가 피해 */
      backArcDeg: number;
      bonusDamage: DamageSpec;
    };

export interface PassiveDef {
  id: string;
  jobId: JobId;
  name: string;
  desc: string;
  mechanic: JobPassiveMechanic;
}

export const BASE_PASSIVES: Record<BaseJobId, PassiveDef> = {
  vanguard: {
    id: 'vanguard_p', jobId: 'vanguard', name: '불굴',
    desc: 'HP가 40% 아래로 처음 떨어지면 3초간 최대 HP 10% 보호막 (라운드당 1회).',
    mechanic: { kind: 'UNYIELDING', hpThresholdPct: 0.4, shieldPct: 0.1, shieldSec: 3 },
  },
  arcanist: {
    id: 'arcanist_p', jobId: 'arcanist', name: '마력 과부하',
    desc: '스킬을 맞히면 3초 안의 다음 평타가 추가 마법 피해(20 + 마력 30%)를 준다.',
    mechanic: { kind: 'ARCANE_OVERLOAD', windowSec: 3, bonusDamage: { type: 'MAGIC', base: 20, adRatio: 0, apRatio: 0.3 } },
  },
  ranger: {
    id: 'ranger_p', jobId: 'ranger', name: '집중 사격',
    desc: '같은 대상을 연속으로 맞힐 때마다 공격속도 +6% (최대 5중첩, 2.5초 유지).',
    mechanic: { kind: 'FOCUS_FIRE', atkSpdPerStack: 0.06, maxStacks: 5, stackDurationSec: 2.5 },
  },
};

export const REBIRTH_PASSIVES: Record<RebirthJobId, PassiveDef> = {
  berserker: {
    id: 'berserker_p', jobId: 'berserker', name: '피의 광기',
    desc: '잃은 HP 10%당 공격속도 +5%, 흡혈 +1.5%.',
    mechanic: { kind: 'BLOOD_FRENZY', atkSpdPer10Missing: 0.05, omnivampPer10Missing: 0.015 },
  },
  necromancer: {
    id: 'necromancer_p', jobId: 'necromancer', name: '영혼 수확',
    desc: '적중마다 저주를 쌓고, 3중첩이 되면 해골 병사를 자동 소환한다(3초에 1번).',
    mechanic: { kind: 'SOUL_HARVEST', stacksToSummon: 3, stackDurationSec: 4, summonIcdSec: 3 },
  },
  shadowblade: {
    id: 'shadowblade_p', jobId: 'shadowblade', name: '배후 습격',
    desc: '등 뒤 120° 안에서 치거나 은신을 풀며 처음 치면 확정 치명타 + 추가 피해(20 + 공격력 20%).',
    mechanic: { kind: 'BACKSTAB', backArcDeg: 120, bonusDamage: { type: 'PHYSICAL', base: 20, adRatio: 0.2, apRatio: 0 } },
  },
};

/** 6직업 패시브 */
export const JOB_PASSIVES: Record<JobId, PassiveDef> = { ...BASE_PASSIVES, ...REBIRTH_PASSIVES };
