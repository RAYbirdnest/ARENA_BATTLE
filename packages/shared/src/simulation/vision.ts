import type { ArenaDef } from '../data/arenas';
import type { JobId } from '../data/constants';
import { COMBAT_RULES, SIM } from '../data/constants';
import { isMeleeJob } from '../data/flare';
import type { RingState, RingUnitState } from '../domain/ringState';
import { isStealthed } from '../domain/statusEffects';

// =============================================================================
// 시야 (전장의 안개)
//
// 보이는 곳 = 내 주변 원(NEAR) + 바라보는 방향(마우스 · 조준)의 부채꼴(CONE) − 석주에 가려진 곳
//   근접 직업: 주변 원이 넓다 (가까이 붙은 적을 잘 안다)
//   원거리   : 부채꼴이 조금 더 멀리 간다 (멀리 있는 적을 먼저 본다)
// 그 밖에:
//   - 은신 중이면 안 보이고, 수풀 안의 적은 같은 수풀에 있거나 가까워야 보인다
//   - 평타 · 스킬을 쓰면 잠깐(ATTACK_REVEAL_SEC) 상대에게 드러난다 — 안개 속에서 쏘고 숨을 수 없게
//   - 내 조명탄 범위 안은 안개 · 석주 · 수풀 · 은신과 상관없이 보인다
//   - 자기장(결계)이 줄어들기 시작하면 안개가 걷혀 은신이 아닌 상대는 모두 보인다
//
// 화면(안개 그리기 · 적 숨기기)과 시뮬레이션(봇 판단 · 자동 평타)이 같은 함수를 쓴다.
// [TODO] 온라인 대전에서는 방장이 상대에게 보내는 스냅샷도 이 규칙으로 걸러야 위치 엿보기를 막을 수 있다.
// =============================================================================

export const VISION_RULES = {
  CONE_HALF_ANGLE_RAD: (45 * Math.PI) / 180,
  /** 석주 가장자리 너머가 살짝 보이도록 석주 반지름을 줄여서 판정 */
  PILLAR_SHRINK_PX: 3,
  /** 평타 · 스킬을 쓰면 상대에게 드러나는 시간 (1.2 → 0.6: 쏘고 나서 금방 다시 숨는다) */
  ATTACK_REVEAL_SEC: 0.6,
  /**
   * 유닛이 보이려면 몸 중심이 시야 경계에서 이만큼 안까지 들어와야 한다.
   * 예전에는 몸 가장자리(반지름 13)만 닿아도 보여서 안개 속 상대가 먼저 드러났다 → 거의 중심 기준으로 좁힘
   */
  UNIT_PAD_PX: 4,
} as const;

export interface VisionProfile {
  /** 몸 주변은 어느 방향이든 보이는 거리 */
  nearPx: number;
  /** 바라보는 방향 부채꼴 거리 */
  coneRangePx: number;
}

export const VISION_PROFILES: Record<'MELEE' | 'RANGED', VisionProfile> = {
  // 결계 반지름 470 때 정한 값을 580에서도 그대로 써서 상대적으로 더 좁다 (근접은 주변, 원거리는 멀리)
  MELEE: { nearPx: 140, coneRangePx: 360 },
  RANGED: { nearPx: 100, coneRangePx: 430 },
};

export function visionProfileFor(jobId: JobId): VisionProfile {
  return isMeleeJob(jobId) ? VISION_PROFILES.MELEE : VISION_PROFILES.RANGED;
}

export interface Viewer {
  x: number;
  y: number;
  lookRad: number;
  profile: VisionProfile;
}

/** 조명탄 같은 밝힌 구역 */
export interface RevealZone {
  x: number;
  y: number;
  radiusPx: number;
}

const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/** 이 방향으로 볼 수 있는 최대 거리 (석주 · 결계 벽 고려 전) */
export function visionRangeAt(v: Viewer, angle: number): number {
  return Math.abs(angDiff(angle, v.lookRad)) <= VISION_RULES.CONE_HALF_ANGLE_RAD ? v.profile.coneRangePx : v.profile.nearPx;
}

/** (ox, oy)에서 단위 방향 (dx, dy)로 쏜 시선이 처음 석주에 닿는 거리 (없으면 Infinity) */
export function rayToPillar(arena: ArenaDef, ox: number, oy: number, dx: number, dy: number): number {
  let best = Infinity;
  for (const p of arena.pillars) {
    const r = Math.max(1, p.radiusPx - VISION_RULES.PILLAR_SHRINK_PX);
    const fx = ox - p.x;
    const fy = oy - p.y;
    const b = fx * dx + fy * dy;
    const c = fx * fx + fy * fy - r * r;
    if (c <= 0) return 0; // 석주 안 (밀려나기 전 한 틱)
    const disc = b * b - c;
    if (disc < 0) continue;
    const t = -b - Math.sqrt(disc);
    if (t >= 0 && t < best) best = t;
  }
  return best;
}

/** 두 점 사이 시선이 석주에 막히는가 */
export function losBlocked(arena: ArenaDef, ax: number, ay: number, bx: number, by: number): boolean {
  const len = Math.hypot(bx - ax, by - ay);
  if (len < 1) return false;
  return rayToPillar(arena, ax, ay, (bx - ax) / len, (by - ay) / len) < len;
}

export function inRevealZone(zones: readonly RevealZone[], x: number, y: number, pad = 0): boolean {
  return zones.some((z) => Math.hypot(x - z.x, y - z.y) <= z.radiusPx + pad);
}

/** 점이 보이는가: 밝힌 구역 안이거나, 시야 범위(부채꼴 · 주변 원) 안이고 석주에 가리지 않음. pad: 대상 크기 */
export function canSeePoint(arena: ArenaDef, v: Viewer, tx: number, ty: number, pad = 0, zones: readonly RevealZone[] = []): boolean {
  if (inRevealZone(zones, tx, ty, pad)) return true;
  const d = Math.hypot(tx - v.x, ty - v.y);
  if (d <= pad) return true;
  if (d > visionRangeAt(v, Math.atan2(ty - v.y, tx - v.x)) + pad) return false;
  return !losBlocked(arena, v.x, v.y, tx, ty);
}

/** 수풀 안의 대상은 같은 수풀에 있거나 드러나는 거리 안이어야 보인다 */
export function hiddenByBush(arena: ArenaDef, ox: number, oy: number, tx: number, ty: number): boolean {
  for (const b of arena.bushes) {
    if (Math.hypot(tx - b.x, ty - b.y) > b.radiusPx) continue;
    const sameBush = Math.hypot(ox - b.x, oy - b.y) <= b.radiusPx;
    const close = Math.hypot(ox - tx, oy - ty) <= b.revealRangePx;
    return !(sameBush || close);
  }
  return false;
}

export interface SeenTarget {
  x: number;
  y: number;
  stealthed: boolean;
  /** 최근에 평타 · 스킬을 써서 드러난 상태 */
  revealed: boolean;
}

/** 유닛이 보이는가: 조명탄 → 은신 → 공격으로 드러남 → 수풀 → 시야 범위 · 석주 */
export function canSeeUnit(arena: ArenaDef, v: Viewer, t: SeenTarget, unitRadius: number = SIM.UNIT_RADIUS_PX, zones: readonly RevealZone[] = []): boolean {
  const pad = Math.min(unitRadius, VISION_RULES.UNIT_PAD_PX);
  if (inRevealZone(zones, t.x, t.y, pad)) return true;
  if (t.stealthed) return false;
  if (t.revealed) return true;
  if (hiddenByBush(arena, v.x, v.y, t.x, t.y)) return false;
  return canSeePoint(arena, v, t.x, t.y, pad);
}

// ---------------------------------------------------------------- 시뮬레이션용

export function viewerOf(u: RingUnitState): Viewer {
  return { x: u.x, y: u.y, lookRad: u.lookRad ?? u.facingRad, profile: visionProfileFor(u.jobId) };
}

/** 이 유닛이 던진 조명탄 구역 */
export function revealZonesOf(state: RingState, slot: number): RevealZone[] {
  return (state.flares ?? []).filter((f) => f.ownerSlot === slot);
}

/** 자기장(결계 축소)이 시작돼 안개가 걷혔는가 */
export function fogLiftedAt(tick: number): boolean {
  return tick / SIM.TICK_RATE >= COMBAT_RULES.BARRIER_SHRINK_START_SEC;
}

/** 시뮬레이션 안에서 viewer가 target을 보는가 (봇) */
export function unitCanSee(arena: ArenaDef, state: RingState, viewer: RingUnitState, target: RingUnitState): boolean {
  const now = state.tick / SIM.TICK_RATE;
  if (fogLiftedAt(state.tick)) {
    return !isStealthed(target.status) || inRevealZone(revealZonesOf(state, viewer.slotId), target.x, target.y, SIM.UNIT_RADIUS_PX);
  }
  return canSeeUnit(arena, viewerOf(viewer), {
    x: target.x, y: target.y,
    stealthed: isStealthed(target.status),
    revealed: (target.revealUntilSec ?? 0) > now,
  }, SIM.UNIT_RADIUS_PX, revealZonesOf(state, viewer.slotId));
}

/**
 * 화면에 그릴 시야 다각형 (평탄한 [x0, y0, x1, y1, ...]).
 * 각도마다 시선을 쏴서 석주 · 결계 벽 · 시야 범위 중 가장 가까운 곳까지 잇는다.
 */
export function visionPolygon(arena: ArenaDef, v: Viewer, stepDeg = 1.5): number[] {
  const { x: ox, y: oy } = v;
  const angles: number[] = [];
  const step = (stepDeg * Math.PI) / 180;
  for (let a = -Math.PI; a < Math.PI; a += step) angles.push(a);
  // 부채꼴 경계는 정확히 꺾이도록 양옆을 추가
  for (const edge of [v.lookRad - VISION_RULES.CONE_HALF_ANGLE_RAD, v.lookRad + VISION_RULES.CONE_HALF_ANGLE_RAD]) {
    const e = Math.atan2(Math.sin(edge), Math.cos(edge));
    angles.push(e - 0.002, e + 0.002);
  }
  angles.sort((a, b) => a - b);

  const wallR = arena.radiusPx + 40;
  const out: number[] = [];
  for (const a of angles) {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    const b = ox * dx + oy * dy;
    const wall = -b + Math.sqrt(Math.max(0, b * b - (ox * ox + oy * oy - wallR * wallR)));
    const d = Math.min(visionRangeAt(v, a), rayToPillar(arena, ox, oy, dx, dy), wall);
    out.push(ox + dx * d, oy + dy * d);
  }
  return out;
}
