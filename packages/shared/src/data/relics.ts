import { AugmentHookName } from './engravings';
import { SkillTag } from './jobs';
import { StatModifiers } from '../domain/statCalculator';

// =============================================================================
// 무구 10종 (R2 · R4 무구 상자, 최대 2칸) + 신화 성물 5종 (R6 신화 성물함, 최대 1칸)
// 각인과 같은 훅 이름(AugmentHookName)을 써서 augmentEngine이 한 번에 처리한다.
// 개수 · 슬롯 수는 가이드 기준, 이름 · 효과 · 수치는 [초안]이다.
// =============================================================================

export type RelicKind = 'ARMORY' | 'MYTHIC_RELIC';

export interface RelicDef {
  id: string;
  kind: RelicKind;
  name: string;
  desc: string;
  tags: readonly SkillTag[];
  /** 장착하는 동안 항상 적용되는 스탯 */
  stats: Partial<StatModifiers>;
  /** 전투 중 발동 효과가 쓰는 훅 (없으면 스탯만) */
  hooks: readonly AugmentHookName[];
  params: Record<string, number | boolean>;
}

const RELIC_LIST: readonly RelicDef[] = [
  // ── 무구 (ARMORY) ─────────────────────────────────────────────
  {
    id: 'arm_01', kind: 'ARMORY', name: '수호기사의 방패',
    desc: '방어 +25, 마방 +25. 라운드 시작 시 보호막 120(4초).',
    tags: ['DEFENSE'], stats: { flatArmor: 25, flatMr: 25 },
    hooks: ['onRoundStart'], params: { startShield: 120, shieldSec: 4 },
  },
  {
    id: 'arm_02', kind: 'ARMORY', name: '흡혈귀의 송곳니',
    desc: '공격력 +15, 생명력 흡수 +10%.',
    tags: ['VAMP', 'MELEE'], stats: { flatAd: 15, omnivamp: 0.1 },
    hooks: [], params: {},
  },
  {
    id: 'arm_03', kind: 'ARMORY', name: '현자의 마도서',
    desc: '마력 +45, 시전 가속 +10.',
    tags: ['ZONE', 'CONTROL'], stats: { flatAp: 45, haste: 10 },
    hooks: [], params: {},
  },
  {
    id: 'arm_04', kind: 'ARMORY', name: '질풍의 장화',
    desc: '이동속도 +10%, 대쉬 쿨타임 -15%.',
    tags: ['MOVE'], stats: { pctMoveSpd: 0.1 },
    hooks: ['passive'], params: { dashCdrPct: 0.15 },
  },
  {
    id: 'arm_05', kind: 'ARMORY', name: '처형자의 도끼',
    desc: '공격력 +10. HP 35% 이하인 적에게 피해 +20%.',
    tags: ['EXECUTE'], stats: { flatAd: 10 },
    hooks: ['onAutoHit', 'onSkillHit'], params: { executeHpPct: 0.35, bonusDmgPct: 0.2 },
  },
  {
    id: 'arm_06', kind: 'ARMORY', name: '정밀 조준경',
    desc: '치명타 확률 +20%, 치명타 피해 +15%.',
    tags: ['RANGED', 'MULTIHIT'], stats: { critChance: 0.2, bonusCritMult: 0.15 },
    hooks: [], params: {},
  },
  {
    id: 'arm_07', kind: 'ARMORY', name: '서리 결정 반지',
    desc: '마력 +20, 마방 +15. 스킬 적중 시 1초간 20% 둔화(쿨 2초).',
    tags: ['CONTROL'], stats: { flatAp: 20, flatMr: 15 },
    hooks: ['onSkillHit'], params: { slowPct: 0.2, slowSec: 1, icdSec: 2 },
  },
  {
    id: 'arm_08', kind: 'ARMORY', name: '거인의 허리띠',
    desc: '최대 HP +300, 강인함 +15%.',
    tags: ['DEFENSE'], stats: { flatHp: 300, tenacity: 0.15 },
    hooks: [], params: {},
  },
  {
    id: 'arm_09', kind: 'ARMORY', name: '파쇄의 망치',
    desc: '관통 +18%, 공격속도 +10%.',
    tags: ['MULTIHIT'], stats: { penPct: 0.18, pctAtkSpd: 0.1 },
    hooks: [], params: {},
  },
  {
    id: 'arm_10', kind: 'ARMORY', name: '비술사의 부적',
    desc: '고유 비술(F) 쿨타임 -25%, 비술 사용 후 2초간 이동속도 +25%.',
    tags: ['MOVE'], stats: {},
    hooks: ['passive', 'onArtCast'], params: { artCdrPct: 0.25, hastePct: 0.25, hasteSec: 2 },
  },

  // ── 신화 성물 (MYTHIC_RELIC) ──────────────────────────────────
  {
    id: 'myth_01', kind: 'MYTHIC_RELIC', name: '태양의 왕관',
    desc: '3초마다 주변에 화염 파동(40 + 조화 0.25 + 최대 HP 2%) 마법 피해.',
    tags: ['ZONE', 'DEFENSE'], stats: { flatHp: 150 },
    hooks: ['onTick'], params: { intervalSec: 3, radiusPx: 110, baseDmg: 40, adaptiveRatio: 0.25, maxHpRatio: 0.02 },
  },
  {
    id: 'myth_02', kind: 'MYTHIC_RELIC', name: '시간의 모래시계',
    desc: '치명적인 피해를 받으면 라운드당 1번, 1.5초간 시간이 멈추고(무적 · 행동 불가) HP 30%로 깨어난다.',
    tags: ['DEFENSE'], stats: { flatArmor: 15, flatMr: 15 },
    hooks: ['onFatalDamage'], params: { stasisSec: 1.5, reviveHpPct: 0.3, perRound: 1 },
  },
  {
    id: 'myth_03', kind: 'MYTHIC_RELIC', name: '폭풍 군주의 창',
    desc: '평타 3번마다 번개가 주변 적에게 튄다(80 + 조화 0.5).',
    tags: ['MULTIHIT', 'RANGED'], stats: { pctAtkSpd: 0.15 },
    hooks: ['onAutoHit'], params: { everyNthHit: 3, baseDmg: 80, adaptiveRatio: 0.5, chainRangePx: 140 },
  },
  {
    id: 'myth_04', kind: 'MYTHIC_RELIC', name: '심연의 심장',
    desc: '최대 HP +20%. 받는 피해의 20%를 3초에 걸쳐 나눠 받는다.',
    tags: ['DEFENSE', 'MELEE'], stats: { pctHp: 0.2 },
    hooks: ['onTakeDamage'], params: { deferPct: 0.2, deferSec: 3 },
  },
  {
    id: 'myth_05', kind: 'MYTHIC_RELIC', name: '별빛 날개',
    desc: '대쉬를 2번 충전해 쓸 수 있다. 대쉬 후 1.5초간 공격속도 +35%.',
    tags: ['MOVE'], stats: {},
    hooks: ['passive', 'onDash'], params: { dashCharges: 2, atkSpdPct: 0.35, buffSec: 1.5 },
  },
];

export const RELICS: Record<string, RelicDef> = Object.fromEntries(RELIC_LIST.map((r) => [r.id, r]));

export function getRelicsByKind(kind: RelicKind): RelicDef[] {
  return RELIC_LIST.filter((r) => r.kind === kind);
}
