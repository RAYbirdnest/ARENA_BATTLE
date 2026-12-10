import type { ArenaDef } from '../data/arenas';

// =============================================================================
// 시야 (전장의 안개)
//
// 보이는 곳 = 내 주변 작은 원(NEAR) + 바라보는 방향(마우스 · 조준)의 부채꼴(CONE)
//            − 석주에 가려진 곳
// 그 밖에 기존 규칙: 은신 중이면 안 보이고, 수풀 안의 적은 같은 수풀에 있거나 가까워야 보인다.
//
// 화면(안개 그리기 · 적 숨기기)과 시뮬레이션(봇 판단 · 자동 평타 · 모바일 자동 조준)이 같은 함수를 쓴다.
// [TODO] 온라인 대전에서는 방장이 상대에게 보내는 스냅샷도 이 규칙으로 걸러야 위치 엿보기를 막을 수 있다.
// =============================================================================

export const VISION_RULES = {
  /** 몸 주변은 어느 방향이든 보인다 */
  NEAR_RADIUS_PX: 160,
  /** 바라보는 방향 부채꼴 */
  CONE_RANGE_PX: 560,
  CONE_HALF_ANGLE_RAD: (55 * Math.PI) / 180,
  /** 석주 가장자리 너머가 살짝 보이도록 석주 반지름을 줄여서 판정 */
  PILLAR_SHRINK_PX: 3,
} as const;

const angDiff = (a: number, b: number) => Math.atan2(Math.sin(a - b), Math.cos(a - b));

/** 이 방향으로 볼 수 있는 최대 거리 (석주 · 결계 벽 고려 전) */
export function visionRangeAt(lookRad: number, angle: number): number {
  return Math.abs(angDiff(angle, lookRad)) <= VISION_RULES.CONE_HALF_ANGLE_RAD ? VISION_RULES.CONE_RANGE_PX : VISION_RULES.NEAR_RADIUS_PX;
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

/** 점이 시야 범위(부채꼴 · 주변 원) 안이고 석주에 가리지 않는가. pad: 대상 크기만큼 여유 */
export function canSeePoint(arena: ArenaDef, ox: number, oy: number, lookRad: number, tx: number, ty: number, pad = 0): boolean {
  const d = Math.hypot(tx - ox, ty - oy);
  if (d <= pad) return true;
  if (d > visionRangeAt(lookRad, Math.atan2(ty - oy, tx - ox)) + pad) return false;
  return !losBlocked(arena, ox, oy, tx, ty);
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

export interface Viewer {
  x: number;
  y: number;
  lookRad: number;
}

/** 유닛이 보이는가: 은신 · 수풀 · 시야 범위 · 석주 */
export function canSeeUnit(arena: ArenaDef, viewer: Viewer, tx: number, ty: number, stealthed: boolean, unitRadius: number): boolean {
  if (stealthed) return false;
  if (hiddenByBush(arena, viewer.x, viewer.y, tx, ty)) return false;
  return canSeePoint(arena, viewer.x, viewer.y, viewer.lookRad, tx, ty, unitRadius);
}

/**
 * 화면에 그릴 시야 다각형 (평탄한 [x0, y0, x1, y1, ...]).
 * 각도마다 시선을 쏴서 석주 · 결계 벽 · 시야 범위 중 가장 가까운 곳까지 잇는다.
 */
export function visionPolygon(arena: ArenaDef, ox: number, oy: number, lookRad: number, stepDeg = 1.5): number[] {
  const angles: number[] = [];
  const step = (stepDeg * Math.PI) / 180;
  for (let a = -Math.PI; a < Math.PI; a += step) angles.push(a);
  // 부채꼴 경계는 정확히 꺾이도록 양옆을 추가
  for (const edge of [lookRad - VISION_RULES.CONE_HALF_ANGLE_RAD, lookRad + VISION_RULES.CONE_HALF_ANGLE_RAD]) {
    const e = Math.atan2(Math.sin(edge), Math.cos(edge));
    angles.push(e - 0.002, e + 0.002);
  }
  angles.sort((a, b) => a - b);

  const wallR = arena.radiusPx + 40;
  const out: number[] = [];
  for (const a of angles) {
    const dx = Math.cos(a);
    const dy = Math.sin(a);
    // 결계 벽까지 거리 (원 안에서 밖으로)
    const b = ox * dx + oy * dy;
    const wall = -b + Math.sqrt(Math.max(0, b * b - (ox * ox + oy * oy - wallR * wallR)));
    const d = Math.min(visionRangeAt(lookRad, a), rayToPillar(arena, ox, oy, dx, dy), wall);
    out.push(ox + dx * d, oy + dy * d);
  }
  return out;
}
