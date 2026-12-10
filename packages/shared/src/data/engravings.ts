import { SkillTag } from './jobs';
import { JobId } from './constants';

export type EngravingTier = 'RARE' | 'EPIC' | 'MYTHIC';

/** 성소에서 영혼석으로 각인을 해금하는 가격 (Firestore 규칙도 같은 값을 쓴다) */
export const ENGRAVING_UNLOCK_COST: Record<EngravingTier, number> = {
  RARE: 350,
  EPIC: 500,
  MYTHIC: 700,
};

export type AugmentHookName =
  | 'passive'
  | 'onRoundStart'
  | 'onTick'
  | 'onAutoHit'
  | 'onSkillCast'
  | 'onSkillHit'
  | 'onCrit'
  | 'onDash'
  | 'onArtCast'
  | 'onTakeDamage'
  | 'onFatalDamage'
  | 'onKillOrCrystal';

export interface EngravingDef {
  id: string;
  tier: EngravingTier;
  name: string;
  desc: string;
  tags: readonly SkillTag[];
  hooks: readonly AugmentHookName[];
  unlockedByDefault: boolean;
  /** 직업 전용 신화 각인: 그 직업 숙련 Lv.5 보상으로만 해금 (성소 구매 불가) */
  requiredJob?: JobId;
  params: Record<string, number | string | boolean>;
}

export const ENGRAVINGS: Record<string, EngravingDef> = {
  // ── 희귀 각인 (RARE — 10종) ─────────────────────────────────
  eng_r01: {
    id: 'eng_r01', tier: 'RARE', name: '신속의 발걸음',
    desc: '이동속도 +14%, 대쉬 쿨타임 -18%',
    tags: ['COMMON', 'MOVE'], hooks: ['passive'], unlockedByDefault: true,
    params: { pctMoveSpd: 0.14, dashCdrPct: 0.18 },
  },
  eng_r02: {
    id: 'eng_r02', tier: 'RARE', name: '날카로운 연마',
    desc: '조화의 힘(공격력 +18 / 마력 +30), 공격속도 +12%',
    tags: ['COMMON', 'MULTIHIT'], hooks: ['passive'], unlockedByDefault: true,
    params: { adaptiveAd: 18, adaptiveAp: 30, pctAtkSpd: 0.12 },
  },
  eng_r03: {
    id: 'eng_r03', tier: 'RARE', name: '수호자의 심장',
    desc: '최대 HP +180, 라운드 시작 시 보호막 90(5초)',
    tags: ['COMMON', 'DEFENSE'], hooks: ['passive', 'onRoundStart'], unlockedByDefault: true,
    params: { flatHp: 180, startShield: 90, shieldSec: 5 },
  },
  eng_r04: {
    id: 'eng_r04', tier: 'RARE', name: '마력 순환',
    desc: '시전 가속 +26',
    tags: ['COMMON', 'ZONE'], hooks: ['passive'], unlockedByDefault: true,
    params: { haste: 26 },
  },
  eng_r05: {
    id: 'eng_r05', tier: 'RARE', name: '선제 일격',
    desc: '전투 첫 타격 무조건 치명타 + 고정피해(45 + 라운드×10)',
    tags: ['MELEE', 'EXECUTE'], hooks: ['onAutoHit', 'onSkillHit'], unlockedByDefault: true,
    params: { baseTrueDmg: 45, perRoundTrueDmg: 10 },
  },
  eng_r06: {
    id: 'eng_r06', tier: 'RARE', name: '흡혈의 문장',
    desc: '생명력 흡수 +12% (광역 50% 효율)',
    tags: ['MELEE', 'VAMP'], hooks: ['passive'], unlockedByDefault: true,
    params: { omnivamp: 0.12 },
  },
  eng_r07: {
    id: 'eng_r07', tier: 'RARE', name: '비술 과부하',
    desc: '고유 비술(F) 쿨타임 -40%',
    tags: ['COMMON'], hooks: ['passive'], unlockedByDefault: true,
    params: { artCdrPct: 0.40 },
  },
  eng_r08: {
    id: 'eng_r08', tier: 'RARE', name: '발화 걸음',
    desc: '대쉬 경로에 2.5초 불장판(초당 35 + 0.35 조화, 쿨 3초)',
    tags: ['MOVE', 'ZONE'], hooks: ['onDash'], unlockedByDefault: false,
    params: { dpsBase: 35, dpsAdaptiveRatio: 0.35, durationSec: 2.5, icdSec: 3.0 },
  },
  eng_r09: {
    id: 'eng_r09', tier: 'RARE', name: '마력 수확자',
    desc: '마나의 샘/소환수 파괴 시 +150G + HP 12% 회복 + 이속 +20%(3초)',
    tags: ['COMMON'], hooks: ['onKillOrCrystal'], unlockedByDefault: false,
    params: { gold: 150, healPct: 0.12, hastePct: 0.20, hasteSec: 3.0 },
  },
  eng_r10: {
    id: 'eng_r10', tier: 'RARE', name: '강철 가시',
    desc: '물리 방어 +20, 근접 피격 시 (15 + 0.20 방어) 마법 반사(쿨 0.5초)',
    tags: ['MELEE', 'DEFENSE'], hooks: ['passive', 'onTakeDamage'], unlockedByDefault: false,
    params: { flatArmor: 20, reflectBase: 15, reflectArmorRatio: 0.20, icdSec: 0.5 },
  },

  // ── 영웅 각인 (EPIC — 10종) ─────────────────────────────────
  eng_e01: {
    id: 'eng_e01', tier: 'EPIC', name: '연쇄 번개',
    desc: '치명타 적중 시 마법 번개(45 + 0.45 조화) 방출(쿨 1.2초)',
    tags: ['MULTIHIT', 'PROJECTILE'], hooks: ['onCrit'], unlockedByDefault: true,
    params: { baseDmg: 45, adaptiveRatio: 0.45, icdSec: 1.2 },
  },
  eng_e02: {
    id: 'eng_e02', tier: 'EPIC', name: '맹독 송곳니',
    desc: '평타 적중 시 맹독 중첩, 5중첩 시 폭발(고정피해 75 + 대상 최대HP 5%)',
    tags: ['MULTIHIT', 'MELEE'], hooks: ['onAutoHit'], unlockedByDefault: true,
    params: { stacksToPop: 5, popBaseTrue: 75, popMaxHpPct: 0.05 },
  },
  eng_e03: {
    id: 'eng_e03', tier: 'EPIC', name: '마검 연계',
    desc: '스킬 시전 후 다음 평타 2연타(2타 75% 피해, 쿨 2.5초)',
    tags: ['MELEE', 'RANGED'], hooks: ['onSkillCast', 'onAutoHit'], unlockedByDefault: true,
    params: { secondHitMult: 0.75, icdSec: 2.5 },
  },
  eng_e04: {
    id: 'eng_e04', tier: 'EPIC', name: '서리 낙인',
    desc: '스킬 적중 시 둔화 30%(1.5초), 3회 적중 시 속박 0.9초 + 55 마법피해',
    tags: ['ZONE', 'CONTROL'], hooks: ['onSkillHit'], unlockedByDefault: true,
    params: { slowPct: 0.30, slowSec: 1.5, hitsToRoot: 3, rootSec: 0.9, popDmg: 55, icdSec: 6.0 },
  },
  eng_e05: {
    id: 'eng_e05', tier: 'EPIC', name: '거인 사냥꾼',
    desc: '자신보다 최대 HP가 높은 적에게 체력차 100당 피해 +5% (최대 +30%)',
    tags: ['RANGED', 'EXECUTE'], hooks: ['onAutoHit', 'onSkillHit'], unlockedByDefault: true,
    params: { pctPer100Hp: 0.05, maxBonusPct: 0.30 },
  },
  eng_e06: {
    id: 'eng_e06', tier: 'EPIC', name: '서기관의 축복',
    desc: '스크롤 가격 500G → 350G 할인 + 황금/성광 등장 확률 +10%',
    tags: ['COMMON'], hooks: ['passive'], unlockedByDefault: true,
    params: { scrollDiscount: 150, tierLuckBonus: 0.10 },
  },
  eng_e07: {
    id: 'eng_e07', tier: 'EPIC', name: '차원 폭발',
    desc: '고유 비술(F) 사용 시 출/도착지 마법 폭발(70 + 0.65 조화) + 둔화 35%',
    tags: ['MOVE', 'ZONE'], hooks: ['onArtCast'], unlockedByDefault: false,
    params: { baseDmg: 70, adaptiveRatio: 0.65, radiusPx: 90, slowPct: 0.35, slowSec: 1.2 },
  },
  eng_e08: {
    id: 'eng_e08', tier: 'EPIC', name: '그림자 잔상',
    desc: '대쉬 출발지에 잔상 생성 → 0.8초 뒤 폭발(65 + 0.70 공격력)',
    tags: ['MOVE', 'STEALTH'], hooks: ['onDash'], unlockedByDefault: false,
    params: { delaySec: 0.8, baseDmg: 65, adRatio: 0.70, radiusPx: 85 },
  },
  eng_e09: {
    id: 'eng_e09', tier: 'EPIC', name: '부메랑 궤적',
    desc: '투사체 스킬이 끝까지 날아가거나 무언가에 맞으면 시전자에게 되돌아오며 경로의 적에게 75% 피해(1회)',
    tags: ['PROJECTILE', 'RANGED'], hooks: ['onSkillCast'], unlockedByDefault: false,
    params: { returnDmgMult: 0.75 },
  },
  eng_e10: {
    id: 'eng_e10', tier: 'EPIC', name: '피의 서약',
    desc: '스킬 시전 시 현재 HP 5% 소모, 스킬 피해량 +32%',
    tags: ['VAMP', 'ZONE'], hooks: ['onSkillCast'], unlockedByDefault: false,
    params: { selfHpCostPct: 0.05, skillDmgBonusPct: 0.32 },
  },

  // ── 신화 각인 (MYTHIC — 10종) ───────────────────────────────
  eng_m01: {
    id: 'eng_m01', tier: 'MYTHIC', name: '광속 연격',
    desc: '총 공속 ×1.75 (상한 3.5/s), 평타 피해량 72%로 조정',
    tags: ['MULTIHIT', 'RANGED'], hooks: ['passive'], unlockedByDefault: true,
    params: { atkSpdMult: 1.75, maxAtkSpdCap: 3.5, autoDmgMult: 0.72 },
  },
  eng_m02: {
    id: 'eng_m02', tier: 'MYTHIC', name: '대마법사의 축복',
    desc: 'Q/E 사용 시 다른 일반 스킬 쿨타임 1.5초 즉시 감소(쿨 0.6초)',
    tags: ['ZONE', 'CONTROL'], hooks: ['onSkillCast'], unlockedByDefault: true,
    params: { flatCdRefundSec: 1.5, icdSec: 0.6 },
  },
  eng_m03: {
    id: 'eng_m03', tier: 'MYTHIC', name: '유리 대포',
    desc: '최대 HP -28%, 가하는 모든 피해 +42%',
    tags: ['RANGED', 'EXECUTE'], hooks: ['passive'], unlockedByDefault: true,
    params: { pctHp: -0.28, allDmgOutPct: 0.42 },
  },
  eng_m04: {
    id: 'eng_m04', tier: 'MYTHIC', name: '거인화',
    desc: '크기 +30%, 최대 HP +22%, 조화의 힘 +8%, 강인함 +25%, 이속 -10%',
    tags: ['MELEE', 'DEFENSE'], hooks: ['passive'], unlockedByDefault: true,
    params: { pctHp: 0.22, pctAdaptive: 0.08, tenacity: 0.25, pctMoveSpd: -0.10, scalePct: 0.30 },
  },
  eng_m05: {
    id: 'eng_m05', tier: 'MYTHIC', name: '공간 도약광',
    desc: '고유 비술이 공간 도약으로 고정되며 최대 3회 충전(연속 쿨 1.5초)',
    tags: ['COMMON', 'MOVE'], hooks: ['passive', 'onArtCast'], unlockedByDefault: true,
    params: { maxCharges: 3, internalCdSec: 1.5, rechargeSec: 16.0 },
  },
  eng_m06: {
    id: 'eng_m06', tier: 'MYTHIC', name: '궤도 성광구',
    desc: '주위 회전 구체 3개 생성(접촉 22 + 0.20 조화 + 적 투사체 1발 상쇄, 재생성 5초)',
    tags: ['COMMON', 'MELEE'], hooks: ['onTick'], unlockedByDefault: false,
    params: { orbCount: 3, orbitRadiusPx: 62, baseDmg: 22, adaptiveRatio: 0.20, respawnSec: 5.0 },
  },
  eng_m07: {
    id: 'eng_m07', tier: 'MYTHIC', name: '마력 방패 전환',
    desc: '최대 HP 1 고정, 기존 최대 HP 125% 영구 보호막(비피격 4초 후 초당 12% 재생)',
    tags: ['DEFENSE', 'RANGED'], hooks: ['passive', 'onTick'], unlockedByDefault: false,
    params: { shieldRatioOfBaseHp: 1.25, regenDelaySec: 4.0, regenPctPerSec: 0.12 },
  },
  eng_m08: {
    id: 'eng_m08', tier: 'MYTHIC', name: '광란의 피바람',
    desc: '[광전사] 잃은 HP 10%당 피해 +3%/받피감 2.5%, 치명타 시 출혈 파동(0.40 AD)',
    tags: ['MELEE', 'VAMP'], hooks: ['onCrit', 'onTakeDamage'], unlockedByDefault: false,
    requiredJob: 'berserker',
    params: { dmgPer10Missing: 0.03, drPer10Missing: 0.025, bleedAdRatio: 0.40, icdSec: 1.0 },
  },
  eng_m09: {
    id: 'eng_m09', tier: 'MYTHIC', name: '망령 군단장',
    desc: '[강령술사] 해골 상한 5기, 소환수 치명/흡혈 100% 계승 + 사망 시 폭발(40 + 0.45 AP)',
    tags: ['SUMMON', 'ZONE'], hooks: ['passive'], unlockedByDefault: false,
    requiredJob: 'necromancer',
    params: { maxSkeletons: 5, inheritCritVamp: true, deathBlastBase: 40, deathBlastAp: 0.45 },
  },
  eng_m10: {
    id: 'eng_m10', tier: 'MYTHIC', name: '유령 보행',
    desc: '[암살자] 대쉬 시 1.2초 완전 은신 + 벽 통과, 첫 타격 침묵 1.0초 + (60 + 0.6 AD)',
    tags: ['MOVE', 'STEALTH'], hooks: ['onDash', 'onAutoHit'], unlockedByDefault: false,
    requiredJob: 'shadowblade',
    params: { stealthSec: 1.2, passesWalls: true, silenceSec: 1.0, bonusBase: 60, bonusAd: 0.60 },
  },

  // ── 기본 직업 전용 신화 각인 (숙련 Lv.5 보상, 환생 직업 전용 각인과 짝) ──
  eng_m11: {
    id: 'eng_m11', tier: 'MYTHIC', name: '철벽 돌진',
    desc: '[전사] 방패 돌격 적중 시 2초간 받는 피해 25% 감소',
    tags: ['MELEE', 'DEFENSE'], hooks: ['onSkillHit'], unlockedByDefault: false,
    requiredJob: 'vanguard',
    params: { durationSec: 2, damageReductionPct: 0.25 },
  },
  eng_m12: {
    id: 'eng_m12', tier: 'MYTHIC', name: '원소 공명',
    desc: '[마법사] 스킬을 3번 맞힐 때마다 Q · E 중 쿨타임이 더 긴 스킬을 즉시 초기화(쿨 8초)',
    tags: ['ZONE', 'CONTROL'], hooks: ['onSkillHit'], unlockedByDefault: false,
    requiredJob: 'arcanist',
    params: { hitsToReset: 3, icdSec: 8 },
  },
  eng_m13: {
    id: 'eng_m13', tier: 'MYTHIC', name: '매의 눈',
    desc: '[궁수] 집중 사격 최대 중첩일 때 평타 피해 +25%',
    tags: ['RANGED', 'MULTIHIT'], hooks: ['passive'], unlockedByDefault: false,
    requiredJob: 'ranger',
    params: { fullStackAutoDmgPct: 0.25 },
  },
};