// =============================================================================
// 상태이상 종류와 5단계 CC 우선순위 표 (가이드 3장 ②)
//
//   Tier 0  무적 · 저지불가                    → Tier 1~4를 전부 막는다
//   Tier 1  에어본 · 넉백 · 끌어당김           → 나중에 걸린 것이 덮어씀, 강인함 무시, 6초 점감 대상
//   Tier 2  기절 · 공포                         → 정화(purify)로 해제 가능
//   Tier 3  속박 · 침묵                         → 정화로 해제 가능
//   Tier 4  둔화 · 약화 · 치유 저주            → 가장 강한 것 하나만 적용(Max-Only), 정화로 해제 가능
//
// =============================================================================

import { COMBAT_RULES } from '../data/constants';
import { calcCcDuration } from './statCalculator';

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

// =============================================================================
// 유닛 상태이상 상태와 적용 · 경과 · 해제 로직 (순수 함수, 상태 객체를 직접 수정)
// =============================================================================

export interface StatusInstance {
  kind: StatusKind;
  remainingSec: number;
  /** 둔화 · 약화 · 치유 저주 · 이속 증가 비율, 넉백 · 끌어당김 거리 등 */
  magnitude: number;
  /** 건 유닛의 슬롯 (공포 · 끌어당김 방향 계산용, 지형은 -1) */
  sourceSlot: number;
}

export interface UnitStatusState {
  list: StatusInstance[];
  /** 최근 하드 CC가 걸린 시각(초) — 6초 점감 계산용 */
  hardCcTimes: number[];
  /** 정화 직후 CC 면역 남은 시간 */
  ccImmuneSec: number;
}

export function createStatusState(): UnitStatusState {
  return { list: [], hardCcTimes: [], ccImmuneSec: 0 };
}

export type ApplyStatusResult =
  | { applied: true; durationSec: number }
  | { applied: false; reason: 'BLOCKED' | 'IMMUNE' | 'ZERO_DURATION' };

export interface ApplyStatusContext {
  /** 링 시작 후 경과 시간(초) */
  nowSec: number;
  /** 대상의 강인함 (0 ~ 0.6) */
  tenacity: number;
  sourceSlot: number;
}

/** 무적 · 저지불가 상태인가 (Tier 0) */
export function hasTier0(state: UnitStatusState): boolean {
  return state.list.some((s) => s.kind === 'INVULNERABLE' || s.kind === 'UNSTOPPABLE');
}

/**
 * 상태이상 적용.
 * - Tier 0(무적 · 저지불가) 또는 정화 면역 중이면 해로운 CC는 막힌다.
 * - 하드 CC(Tier 1~3)는 6초 안에 걸린 횟수만큼 점감(100% → 50% → 25%), Tier 2~3은 강인함 적용.
 * - Tier 1(에어본 · 넉백 · 끌어당김)은 나중에 걸린 것이 기존 Tier 1을 덮어쓴다.
 * - 같은 종류가 이미 있으면 남은 시간 · 수치 중 큰 쪽을 남긴다(Tier 4는 결과적으로 최대치만 적용).
 */
export function applyStatus(state: UnitStatusState, spec: StatusApplySpec, ctx: ApplyStatusContext): ApplyStatusResult {
  if (spec.durationSec <= 0) return { applied: false, reason: 'ZERO_DURATION' };

  let duration = spec.durationSec;
  const magnitude = spec.magnitude ?? spec.distancePx ?? 0;

  if (isCcKind(spec.kind) && CC_TIER[spec.kind] >= 1) {
    if (hasTier0(state)) return { applied: false, reason: 'BLOCKED' };
    if (state.ccImmuneSec > 0) return { applied: false, reason: 'IMMUNE' };

    if (isHardCc(spec.kind)) {
      const windowStart = ctx.nowSec - COMBAT_RULES.CC_DR_WINDOW_SEC;
      const recent = state.hardCcTimes.filter((t) => t > windowStart).length;
      duration = calcCcDuration({
        baseDurationSec: spec.durationSec,
        recentHardCcCount: recent,
        tenacity: ctx.tenacity,
        ignoresTenacity: ignoresTenacity(spec.kind),
      });
      state.hardCcTimes.push(ctx.nowSec);
    }

    if (CC_TIER[spec.kind] === 1) {
      state.list = state.list.filter((s) => !(isCcKind(s.kind) && CC_TIER[s.kind] === 1));
    }
  }

  const existing = findRefreshTarget(state, spec.kind, magnitude);
  if (existing) {
    existing.remainingSec = Math.max(existing.remainingSec, duration);
    existing.magnitude = Math.max(existing.magnitude, magnitude);
    existing.sourceSlot = ctx.sourceSlot;
  } else {
    state.list.push({ kind: spec.kind, remainingSec: duration, magnitude, sourceSlot: ctx.sourceSlot });
  }
  return { applied: true, durationSec: duration };
}

/** 세기가 의미 있는 상태: 세기가 다르면 따로 공존하고, 조회할 때 가장 강한 것만 쓴다(Max-Only) */
const MAGNITUDE_KINDS: readonly StatusKind[] = ['SLOW', 'WEAKEN', 'GRIEVOUS', 'HASTE'];

/**
 * 같은 종류를 다시 걸 때 갱신할 기존 상태.
 * - 둔화 · 약화 · 치유 저주 · 이속 증가: 세기가 같은 것만 갱신 (강한 짧은 둔화와 약한 긴 둔화가 공존)
 * - 보호막: 항상 새로 쌓음
 * - 나머지: 하나만 두고 남은 시간을 연장
 */
function findRefreshTarget(state: UnitStatusState, kind: StatusKind, magnitude: number): StatusInstance | undefined {
  if (kind === 'SHIELD') return undefined;
  if (MAGNITUDE_KINDS.includes(kind)) return state.list.find((s) => s.kind === kind && s.magnitude === magnitude);
  return state.list.find((s) => s.kind === kind);
}

/** 시간 경과: 남은 시간을 줄이고 끝난 상태를 지운다. 끝난 상태 목록을 돌려준다. */
export function tickStatuses(state: UnitStatusState, dtSec: number, nowSec: number): StatusInstance[] {
  const expired: StatusInstance[] = [];
  for (const s of state.list) s.remainingSec -= dtSec;
  state.list = state.list.filter((s) => {
    if (s.remainingSec > 1e-6) return true;
    expired.push(s);
    return false;
  });
  state.ccImmuneSec = Math.max(0, state.ccImmuneSec - dtSec);
  const windowStart = nowSec - COMBAT_RULES.CC_DR_WINDOW_SEC;
  state.hardCcTimes = state.hardCcTimes.filter((t) => t > windowStart);
  return expired;
}

/** 정화: Tier 2~4를 지우고 잠시 CC 면역 */
export function cleanseStatuses(state: UnitStatusState, immuneSec: number): number {
  const before = state.list.length;
  state.list = state.list.filter((s) => !isCleansable(s.kind));
  state.ccImmuneSec = Math.max(state.ccImmuneSec, immuneSec);
  return before - state.list.length;
}

export function removeStatus(state: UnitStatusState, kind: StatusKind): void {
  state.list = state.list.filter((s) => s.kind !== kind);
}

export function hasStatus(state: UnitStatusState, kind: StatusKind): boolean {
  return state.list.some((s) => s.kind === kind);
}

function maxMagnitude(state: UnitStatusState, kind: StatusKind): number {
  let m = 0;
  for (const s of state.list) if (s.kind === kind && s.magnitude > m) m = s.magnitude;
  return m;
}

// ---------------------------------------------------------------- 행동 가능 여부

const DISPLACED: readonly StatusKind[] = ['AIRBORNE', 'KNOCKBACK', 'PULL'];

/** 넉백 · 끌어당김 · 에어본 중인가 (이동은 이동 시스템이 강제로 처리) */
export function isDisplaced(state: UnitStatusState): boolean {
  return state.list.some((s) => DISPLACED.includes(s.kind));
}

/** 직접 이동 입력을 받을 수 있는가 (공포는 강제 도주 이동) */
export function canMove(state: UnitStatusState): boolean {
  return !state.list.some((s) => DISPLACED.includes(s.kind) || s.kind === 'STUN' || s.kind === 'ROOT' || s.kind === 'FEAR');
}

/** 평타를 칠 수 있는가 */
export function canAttack(state: UnitStatusState): boolean {
  return !state.list.some((s) => DISPLACED.includes(s.kind) || s.kind === 'STUN' || s.kind === 'FEAR');
}

/** 스킬 · 비술을 쓸 수 있는가 (침묵 포함) */
export function canCast(state: UnitStatusState): boolean {
  return canAttack(state) && !hasStatus(state, 'SILENCE');
}

/** 대쉬를 쓸 수 있는가 (속박 중에는 불가, 침묵은 대쉬를 막지 않음) */
export function canDash(state: UnitStatusState): boolean {
  return canAttack(state) && !hasStatus(state, 'ROOT');
}

export function isInvulnerable(state: UnitStatusState): boolean {
  return hasStatus(state, 'INVULNERABLE');
}

export function isStealthed(state: UnitStatusState): boolean {
  return hasStatus(state, 'STEALTH');
}

export function isUndying(state: UnitStatusState): boolean {
  return hasStatus(state, 'UNDYING');
}

/** 이동속도 배율: (1 − 가장 강한 둔화) × (1 + 가장 강한 이속 증가) */
export function getMoveSpeedMultiplier(state: UnitStatusState): number {
  return (1 - Math.min(0.9, maxMagnitude(state, 'SLOW'))) * (1 + maxMagnitude(state, 'HASTE'));
}

/** 약화: 가하는 피해 감소 비율 */
export function getWeakenPct(state: UnitStatusState): number {
  return Math.min(0.9, maxMagnitude(state, 'WEAKEN'));
}

/** 치유 저주: 받는 회복 감소 비율 */
export function getGrievousPct(state: UnitStatusState): number {
  return Math.min(1, maxMagnitude(state, 'GRIEVOUS'));
}

// ---------------------------------------------------------------- 스냅샷용 비트 플래그

export const STATUS_FLAG = {
  INVULNERABLE: 1 << 0,
  UNSTOPPABLE: 1 << 1,
  AIRBORNE: 1 << 2,
  KNOCKBACK: 1 << 3,
  PULL: 1 << 4,
  STUN: 1 << 5,
  FEAR: 1 << 6,
  ROOT: 1 << 7,
  SILENCE: 1 << 8,
  SLOW: 1 << 9,
  WEAKEN: 1 << 10,
  GRIEVOUS: 1 << 11,
  STEALTH: 1 << 12,
  HASTE: 1 << 13,
  SHIELD: 1 << 14,
  UNDYING: 1 << 15,
} as const satisfies Record<StatusKind, number>;

export function encodeStatusFlags(state: UnitStatusState): number {
  let flags = 0;
  for (const s of state.list) flags |= STATUS_FLAG[s.kind];
  return flags;
}
