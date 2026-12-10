// 시뮬레이션용 2D 기하 도우미 (순수 함수)

export function dist(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

/** 길이가 0이면 (0, 0) */
export function normalize(x: number, y: number): { x: number; y: number; len: number } {
  const len = Math.hypot(x, y);
  if (len < 1e-9) return { x: 0, y: 0, len: 0 };
  return { x: x / len, y: y / len, len };
}

/** (-π, π] */
export function wrapAngle(a: number): number {
  let r = a % (Math.PI * 2);
  if (r <= -Math.PI) r += Math.PI * 2;
  if (r > Math.PI) r -= Math.PI * 2;
  return r;
}

/** from에서 to로 가는 가장 짧은 회전량 */
export function angleDiff(from: number, to: number): number {
  return wrapAngle(to - from);
}

export function angleTo(ax: number, ay: number, bx: number, by: number): number {
  return Math.atan2(by - ay, bx - ax);
}

/** 점에서 선분까지 거리 */
export function pointSegmentDistance(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return dist(px, py, x1, y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return dist(px, py, x1 + t * dx, y1 + t * dy);
}

/** 원점(ox, oy)에서 dir 방향으로 길이 length · 폭 width인 직사각형 안에 점(반지름 r 포함)이 있는가 */
export function circleInLine(
  px: number, py: number, r: number,
  ox: number, oy: number, dirRad: number, length: number, width: number
): boolean {
  const cx = Math.cos(dirRad);
  const cy = Math.sin(dirRad);
  const rx = px - ox;
  const ry = py - oy;
  const along = rx * cx + ry * cy;
  const across = Math.abs(-rx * cy + ry * cx);
  return along >= -r && along <= length + r && across <= width / 2 + r;
}

/** 원 밖으로 밀어내기. 겹쳤으면 hit = true */
export function pushOutOfCircle(
  px: number, py: number, r: number,
  cx: number, cy: number, cr: number
): { x: number; y: number; hit: boolean } {
  const d = dist(px, py, cx, cy);
  const minD = r + cr;
  if (d >= minD) return { x: px, y: py, hit: false };
  const n = d < 1e-6 ? { x: 1, y: 0 } : { x: (px - cx) / d, y: (py - cy) / d };
  return { x: cx + n.x * minD, y: cy + n.y * minD, hit: true };
}

/** 원형 결계 안으로 가두기. 벽에 닿았으면 hit = true */
export function clampInsideCircle(px: number, py: number, r: number, arenaR: number): { x: number; y: number; hit: boolean } {
  const d = Math.hypot(px, py);
  const maxD = arenaR - r;
  if (d <= maxD) return { x: px, y: py, hit: false };
  return { x: (px / d) * maxD, y: (py / d) * maxD, hit: true };
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
