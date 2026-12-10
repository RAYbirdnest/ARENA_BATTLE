import { describe, expect, it } from 'vitest';
import { ARENAS } from '../src/data/arenas';
import { canSeePoint, canSeeUnit, VISION_RULES, visionPolygon } from '../src/simulation/vision';

const open = ARENAS.rift_observatory; // 가운데 석주 두 개
const court = ARENAS.sanctuary_courtyard; // 석주 네 개

describe('시야', () => {
  it('바라보는 쪽 부채꼴 안은 멀리까지, 뒤쪽은 가까운 곳만 보인다', () => {
    const far = VISION_RULES.CONE_RANGE_PX - 20;
    expect(canSeePoint(open, 0, -300, 0, far - 1, -300)).toBe(true); // 오른쪽을 보는 중, 오른쪽 멀리
    expect(canSeePoint(open, 0, -300, 0, -far + 1, -300)).toBe(false); // 등 뒤 멀리
    expect(canSeePoint(open, 0, -300, 0, -(VISION_RULES.NEAR_RADIUS_PX - 10), -300)).toBe(true); // 등 뒤 가까이
  });

  it('석주 뒤는 보이지 않는다', () => {
    const p = court.pillars[0]!;
    // 석주 중심을 지나 반대편 점
    const ox = p.x - 80;
    const oy = p.y;
    const look = 0;
    expect(canSeePoint(court, ox, oy, look, p.x + 80, p.y)).toBe(false);
    expect(canSeePoint(court, ox, oy, look, p.x + 80, p.y + p.radiusPx + 40)).toBe(true);
  });

  it('은신 중이면 바로 앞이어도 안 보인다', () => {
    expect(canSeeUnit(open, { x: 0, y: -300, lookRad: 0 }, 60, -300, true, 13)).toBe(false);
    expect(canSeeUnit(open, { x: 0, y: -300, lookRad: 0 }, 60, -300, false, 13)).toBe(true);
  });

  it('시야 다각형은 석주 앞에서 끊긴다', () => {
    const p = court.pillars[0]!;
    const ox = p.x - 80;
    const poly = visionPolygon(court, ox, p.y, 0, 1);
    // 오른쪽(0°)에 가장 가까운 점까지의 거리 ≈ 석주 표면
    let best = Infinity;
    let dAtZero = 0;
    for (let i = 0; i < poly.length; i += 2) {
      const ang = Math.atan2((poly[i + 1] ?? 0) - p.y, (poly[i] ?? 0) - ox);
      if (Math.abs(ang) < best) { best = Math.abs(ang); dAtZero = Math.hypot((poly[i] ?? 0) - ox, (poly[i + 1] ?? 0) - p.y); }
    }
    expect(dAtZero).toBeLessThan(80);
  });
});
