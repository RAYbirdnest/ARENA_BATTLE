import { SkillTag } from './jobs';
import { StatusApplySpec } from '../domain/statusEffects';

// =============================================================================
// 고유 비술 (F) 7종 — 기본 4종 + 성소 해금 3종(영혼석 450)
// 매 정비 단계마다 교체 가능 (공간 도약광 각인 eng_m05가 있으면 공간 도약으로 고정)
// 이름 · 기본 4종 ID · 해금 가격은 가이드 기준, 효과와 수치는 [초안]이다.
// =============================================================================

export type ArcaneArtId =
  | 'blink'
  | 'aegis_ward'
  | 'flame_brand'
  | 'purify'
  | 'frost_nova'
  | 'time_rewind'
  | 'soul_chain';

export const ART_UNLOCK_COST = 450;

/** 비술 효과 (augmentEngine / ringSimulator가 처리) */
export type ArcaneArtEffect =
  | { kind: 'TELEPORT'; distancePx: number }
  | { kind: 'SHIELD'; maxHpRatio: number; durationSec: number }
  | {
      kind: 'BRAND';
      /** 이 시간 동안 다음 적중이 낙인을 새김 */
      windowSec: number;
      burnSec: number;
      burnDpsBase: number;
      burnDpsMaxHpPct: number;
      applies: readonly StatusApplySpec[];
    }
  | { kind: 'CLEANSE'; immuneSec: number }
  | {
      kind: 'NOVA';
      radiusPx: number;
      baseDamage: number;
      adaptiveRatio: number;
      applies: readonly StatusApplySpec[];
    }
  | {
      kind: 'REWIND';
      /** 이 시간 전 위치로 돌아가며, 그동안 잃은 HP의 일부 회복 */
      rewindSec: number;
      hpRestoreRatio: number;
    }
  | {
      kind: 'CHAIN_PULL';
      rangePx: number;
      speedPx: number;
      radiusPx: number;
      baseDamage: number;
      adaptiveRatio: number;
      /** 적중 후 이 시간 뒤 시전자 쪽으로 끌어당김 */
      pullDelaySec: number;
      pullDistancePx: number;
    };

export interface ArcaneArtDef {
  id: ArcaneArtId;
  name: string;
  desc: string;
  cooldownSec: number;
  unlockedByDefault: boolean;
  /** 성소 해금 가격 (기본 비술은 0) */
  soulStoneCost: number;
  tags: readonly SkillTag[];
  aim: 'DIRECTION' | 'POINT' | 'SELF';
  effect: ArcaneArtEffect;
}

export const ARCANE_ARTS: Record<ArcaneArtId, ArcaneArtDef> = {
  blink: {
    id: 'blink', name: '공간 도약', cooldownSec: 22, unlockedByDefault: true, soulStoneCost: 0,
    desc: '조준한 방향으로 220px 순간이동한다.',
    tags: ['MOVE'], aim: 'DIRECTION',
    effect: { kind: 'TELEPORT', distancePx: 220 },
  },
  aegis_ward: {
    id: 'aegis_ward', name: '수호 결계', cooldownSec: 24, unlockedByDefault: true, soulStoneCost: 0,
    desc: '3초간 최대 HP 20% 보호막을 두른다.',
    tags: ['DEFENSE'], aim: 'SELF',
    effect: { kind: 'SHIELD', maxHpRatio: 0.2, durationSec: 3 },
  },
  flame_brand: {
    id: 'flame_brand', name: '화염 낙인', cooldownSec: 20, unlockedByDefault: true, soulStoneCost: 0,
    desc: '3초 안에 다음으로 맞힌 적을 3초간 불태우고(초당 12 + 최대 HP 1.2%) 치유를 40% 줄인다.',
    tags: ['EXECUTE'], aim: 'SELF',
    effect: {
      kind: 'BRAND', windowSec: 3, burnSec: 3, burnDpsBase: 12, burnDpsMaxHpPct: 0.012,
      applies: [{ kind: 'GRIEVOUS', durationSec: 3, magnitude: 0.4 }],
    },
  },
  purify: {
    id: 'purify', name: '정화', cooldownSec: 26, unlockedByDefault: true, soulStoneCost: 0,
    desc: '기절 · 공포 · 속박 · 침묵 · 둔화 · 약화 · 치유 저주를 풀고 0.5초간 CC 면역.',
    tags: ['DEFENSE'], aim: 'SELF',
    effect: { kind: 'CLEANSE', immuneSec: 0.5 },
  },
  frost_nova: {
    id: 'frost_nova', name: '서리 파동', cooldownSec: 20, unlockedByDefault: false, soulStoneCost: 450,
    desc: '주변에 냉기를 터뜨려 피해(50 + 조화 0.4)를 주고 1.5초간 40% 둔화.',
    tags: ['ZONE', 'CONTROL'], aim: 'SELF',
    effect: {
      kind: 'NOVA', radiusPx: 110, baseDamage: 50, adaptiveRatio: 0.4,
      applies: [{ kind: 'SLOW', durationSec: 1.5, magnitude: 0.4 }],
    },
  },
  time_rewind: {
    id: 'time_rewind', name: '시간 역행', cooldownSec: 28, unlockedByDefault: false, soulStoneCost: 450,
    desc: '2.5초 전 위치로 돌아가고, 그동안 잃은 HP의 40%를 되찾는다.',
    tags: ['MOVE', 'DEFENSE'], aim: 'SELF',
    effect: { kind: 'REWIND', rewindSec: 2.5, hpRestoreRatio: 0.4 },
  },
  soul_chain: {
    id: 'soul_chain', name: '영혼 사슬', cooldownSec: 24, unlockedByDefault: false, soulStoneCost: 450,
    desc: '사슬을 던져 처음 맞힌 적에게 피해(40 + 조화 0.3)를 주고, 0.6초 뒤 120px 끌어당긴다.',
    tags: ['CONTROL', 'PROJECTILE'], aim: 'DIRECTION',
    effect: {
      kind: 'CHAIN_PULL', rangePx: 420, speedPx: 800, radiusPx: 12,
      baseDamage: 40, adaptiveRatio: 0.3, pullDelaySec: 0.6, pullDistancePx: 120,
    },
  },
};

export const DEFAULT_ART_IDS: readonly ArcaneArtId[] = (Object.keys(ARCANE_ARTS) as ArcaneArtId[]).filter(
  (id) => ARCANE_ARTS[id].unlockedByDefault
);
