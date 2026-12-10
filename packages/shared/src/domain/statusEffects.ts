// =============================================================================
// 상태이상 종류와 5단계 CC 우선순위 표 (가이드 3장 ②)
//
//   Tier 0  무적 · 저지불가                    → Tier 1~4를 전부 막는다
//   Tier 1  에어본 · 넉백 · 끌어당김           → 나중에 걸린 것이 덮어씀, 강인함 무시, 6초 점감 대상
//   Tier 2  기절 · 공포                         → 정화(purify)로 해제 가능
//   Tier 3  속박 · 침묵                         → 정화로 해제 가능
//   Tier 4  둔화 · 약화 · 치유 저주            → 가장 강한 것 하나만 적용(Max-Only), 정화로 해제 가능
//
// 이 파일은 종류 · 등급 정의만 둔다. 실제 적용 · 해제 · 점감 로직은 3단계에서 같은 파일에 추가한다.
// =============================================================================

export type CcTier = 0 | 1 | 2 | 3 | 4;

/** 해로운 상태이상과 보호 상태 */
export type CcKind =
  | 'INVULNERABLE'
  | 'UNSTOPPABLE'
  | 'AIRBORNE'
  | 'KNOCKBACK'
  | 'PULL'
  | 'STUN'
  | 'FEAR'
  | 'ROOT'
  | 'SILENCE'
  | 'SLOW'
  | 'WEAKEN'
  | 'GRIEVOUS';

/** 이로운 상태 (CC 등급 없음) */
export type BuffKind =
  | 'STEALTH'
  | 'HASTE'
  | 'SHIELD'
  | 'UNDYING';

export type StatusKind = CcKind | BuffKind;

export const CC_TIER: Record<CcKind, CcTier> = {
  INVULNERABLE: 0,
  UNSTOPPABLE: 0,
  AIRBORNE: 1,
  KNOCKBACK: 1,
  PULL: 1,
  STUN: 2,
  FEAR: 2,
  ROOT: 3,
  SILENCE: 3,
  SLOW: 4,
  WEAKEN: 4,
  GRIEVOUS: 4,
};

export function isCcKind(kind: StatusKind): kind is CcKind {
  return kind in CC_TIER;
}

/** 6초 점감(100% → 50% → 25%)이 적용되는 하드 CC: Tier 1~3 */
export function isHardCc(kind: StatusKind): boolean {
  if (!isCcKind(kind)) return false;
  const tier = CC_TIER[kind];
  return tier >= 1 && tier <= 3;
}

/** 강인함을 무시하는 CC: Tier 1 (에어본 · 넉백 · 끌어당김) */
export function ignoresTenacity(kind: StatusKind): boolean {
  return isCcKind(kind) && CC_TIER[kind] === 1;
}

/** 정화(purify)로 해제되는 CC: Tier 2~4 */
export function isCleansable(kind: StatusKind): boolean {
  return isCcKind(kind) && CC_TIER[kind] >= 2;
}

/**
 * 스킬 · 비술 · 각인 데이터가 상태이상을 거는 방법.
 * - magnitude: 둔화 · 약화 · 치유 저주는 비율(0.3 = 30%), 이속 증가(HASTE)도 비율
 * - distancePx: 넉백 · 끌어당김 이동 거리
 */
export interface StatusApplySpec {
  kind: StatusKind;
  durationSec: number;
  magnitude?: number;
  distancePx?: number;
}
