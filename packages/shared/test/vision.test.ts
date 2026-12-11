import { describe, expect, it } from 'vitest';
import { ARENAS } from '../src/data/arenas';
import { FLARE_SPECS } from '../src/data/flare';
import { RingSimulator } from '../src/simulation/ringSimulator';
import { canSeePoint, canSeeUnit, unitCanSee, Viewer, VISION_PROFILES, visionPolygon } from '../src/simulation/vision';
import { COMBAT_RULES, SIM } from '../src/data/constants';

const open = ARENAS.rift_observatory;
const court = ARENAS.sanctuary_courtyard;
const ranged = (x: number, y: number, lookRad: number): Viewer => ({ x, y, lookRad, profile: VISION_PROFILES.RANGED });
const melee = (x: number, y: number, lookRad: number): Viewer => ({ x, y, lookRad, profile: VISION_PROFILES.MELEE });
const unit = (x: number, y: number, extra: Partial<{ stealthed: boolean; revealed: boolean }> = {}) =>
  ({ x, y, stealthed: false, revealed: false, ...extra });

describe('시야', () => {
  it('바라보는 쪽 부채꼴 안은 멀리까지, 뒤쪽은 가까운 곳만 보인다', () => {
    const far = VISION_PROFILES.RANGED.coneRangePx - 20;
    expect(canSeePoint(open, ranged(0, -300, 0), far, -300)).toBe(true);
    expect(canSeePoint(open, ranged(0, -300, 0), -far, -300)).toBe(false);
    expect(canSeePoint(open, ranged(0, -300, 0), -(VISION_PROFILES.RANGED.nearPx - 10), -300)).toBe(true);
  });

  it('근접은 주변을, 원거리는 멀리를 더 잘 본다', () => {
    const near = VISION_PROFILES.MELEE.nearPx - 5; // 근접 주변 원 안, 원거리 주변 원 밖 (등 뒤)
    expect(canSeePoint(open, melee(0, -300, 0), -near, -300)).toBe(true);
    expect(canSeePoint(open, ranged(0, -300, 0), -near, -300)).toBe(false);
    const far = VISION_PROFILES.RANGED.coneRangePx - 5; // 원거리 부채꼴 안, 근접 부채꼴 밖 (정면)
    expect(canSeePoint(open, ranged(-260, -300, 0), -260 + far, -300)).toBe(true);
    expect(canSeePoint(open, melee(-260, -300, 0), -260 + far, -300)).toBe(false);
  });

  it('석주 뒤는 보이지 않는다', () => {
    const p = court.pillars[0]!;
    const v = ranged(p.x - 80, p.y, 0);
    expect(canSeePoint(court, v, p.x + 80, p.y)).toBe(false);
    expect(canSeePoint(court, v, p.x + 80, p.y + p.radiusPx + 40)).toBe(true);
  });

  it('은신은 안 보이지만 조명탄 안이면 보인다 · 공격하면 등 뒤에서도 드러난다', () => {
    const v = ranged(0, -300, 0);
    expect(canSeeUnit(open, v, unit(60, -300, { stealthed: true }))).toBe(false);
    expect(canSeeUnit(open, v, unit(60, -300, { stealthed: true }), 13, [{ x: 60, y: -300, radiusPx: 50 }])).toBe(true);
    expect(canSeeUnit(open, v, unit(-400, -300))).toBe(false);
    expect(canSeeUnit(open, v, unit(-400, -300, { revealed: true }))).toBe(true);
  });

  it('시야 다각형은 석주 앞에서 끊긴다', () => {
    const p = court.pillars[0]!;
    const ox = p.x - 80;
    const poly = visionPolygon(court, ranged(ox, p.y, 0), 1);
    let best = Infinity;
    let dAtZero = 0;
    for (let i = 0; i < poly.length; i += 2) {
      const ang = Math.atan2((poly[i + 1] ?? 0) - p.y, (poly[i] ?? 0) - ox);
      if (Math.abs(ang) < best) { best = Math.abs(ang); dAtZero = Math.hypot((poly[i] ?? 0) - ox, (poly[i + 1] ?? 0) - p.y); }
    }
    expect(dAtZero).toBeLessThan(80);
  });
});

describe('조명탄', () => {
  const part = (slot: number, jobId: 'ranger' | 'vanguard') =>
    ({ slotId: slot, jobId, artId: 'blink', isBot: false, engravings: [], armory: [], mythicRelic: null, scrolls: [] }) as never;

  it('원거리는 멀리 좁게, 근접은 가까이 넓게 · 쿨타임이 돈다', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 1, arenaId: 'rift_observatory', participants: [part(0, 'ranger'), part(1, 'vanguard')] });
    const r = sim.state.units[0]!;
    sim.setInput(0, { seq: 1, moveX: 0, moveY: 0, aimX: r.x + 2000, aimY: r.y, actions: [{ kind: 'FLARE', aimX: r.x + 2000, aimY: r.y }] });
    sim.step();
    const f = sim.state.flares![0]!;
    expect(f.radiusPx).toBe(FLARE_SPECS.RANGED.radiusPx);
    expect(Math.round(Math.hypot(f.x - r.x, f.y - r.y))).toBeLessThanOrEqual(FLARE_SPECS.RANGED.rangePx + 1);
    expect(r.cooldowns.FLARE).toBeGreaterThan(FLARE_SPECS.RANGED.cooldownSec - 0.2);
    expect(FLARE_SPECS.MELEE.radiusPx).toBeGreaterThan(FLARE_SPECS.RANGED.radiusPx);
    expect(FLARE_SPECS.MELEE.rangePx).toBeLessThan(FLARE_SPECS.RANGED.rangePx);
  });

  it('조명탄 안의 적은 등 뒤에 있어도 보인다', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 1, arenaId: 'rift_observatory', participants: [part(0, 'ranger'), part(1, 'vanguard')] });
    const r = sim.state.units[0]!;
    const v = sim.state.units[1]!;
    r.x = 0; r.y = -330; r.lookRad = 0;
    v.x = -350; v.y = -330;
    expect(unitCanSee(open, sim.state, r, v)).toBe(false);
    sim.state.flares = [{ id: 1, ownerSlot: 0, x: -350, y: -330, radiusPx: 100, remainingSec: 3 }];
    expect(unitCanSee(open, sim.state, r, v)).toBe(true);
  });
});

describe('자기장', () => {
  it('결계가 줄어들기 시작하면 시야와 상관없이 보인다', () => {
    const part = (slot: number, jobId: 'ranger' | 'vanguard') =>
      ({ slotId: slot, jobId, artId: 'blink', isBot: false, engravings: [], armory: [], mythicRelic: null, scrolls: [] }) as never;
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 1, arenaId: 'rift_observatory', participants: [part(0, 'ranger'), part(1, 'vanguard')] });
    const r = sim.state.units[0]!;
    const v = sim.state.units[1]!;
    r.x = 0; r.y = -330; r.lookRad = 0;
    v.x = -350; v.y = -330; // 등 뒤 멀리
    expect(unitCanSee(open, sim.state, r, v)).toBe(false);
    sim.state.tick = COMBAT_RULES.BARRIER_SHRINK_START_SEC * SIM.TICK_RATE;
    expect(unitCanSee(open, sim.state, r, v)).toBe(true);
  });
});
