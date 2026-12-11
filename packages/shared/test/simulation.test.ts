import { describe, expect, it } from 'vitest';
import { COMBAT_RULES, JobId, SIM } from '../src/data/constants';
import { JOBS } from '../src/data/jobs';
import { ARENAS } from '../src/data/arenas';
import { RingInput } from '../src/domain/ringState';
import { hasStatus } from '../src/domain/statusEffects';
import { RingParticipant, RingSimulator } from '../src/simulation/ringSimulator';
import { applyDisplacement } from '../src/simulation/movementSystem';
import { collectAugments } from '../src/simulation/augmentEngine';

const p = (slotId: number, jobId: JobId, extra: Partial<RingParticipant> = {}): RingParticipant => ({
  slotId, jobId, artId: 'blink', isBot: true, engravings: [], armory: [], mythicRelic: null, scrolls: [], ...extra,
});

let seq = 0;
const move = (mx: number, my: number, actions: RingInput['actions'] = []): RingInput => ({
  seq: ++seq, moveX: mx, moveY: my, aimX: 0, aimY: 0, actions,
});

/** 평타를 누른 채 (tx, ty) 쪽으로 조준 (평타는 직접 조준) */
function attackAt(sim: RingSimulator, slot: number, tx: number, ty: number): void {
  const u = sim.state.units[slot]!;
  const len = Math.hypot(tx - u.x, ty - u.y) || 1;
  sim.setInput(slot, { seq: ++seq, moveX: 0, moveY: 0, aimX: tx, aimY: ty, actions: [], attack: true, attackDirX: (tx - u.x) / len, attackDirY: (ty - u.y) / len });
}

/** 서로를 향해 걷는 간단한 입력 */
function chase(sim: RingSimulator) {
  const [a, b] = sim.state.slots;
  const ua = sim.state.units[a]!;
  const ub = sim.state.units[b]!;
  sim.setInput(a, move(ub.x - ua.x, ub.y - ua.y));
  sim.setInput(b, move(ua.x - ub.x, ua.y - ub.y));
}

const seconds = (sim: RingSimulator, sec: number, each?: (s: RingSimulator) => void) => {
  for (let i = 0; i < sec * SIM.TICK_RATE && !sim.ended; i++) {
    each?.(sim);
    sim.step();
  }
};

describe('링 한 판', () => {
  it('전사 vs 궁수: 서로 다가가 싸우면 45초 안에 승자가 난다', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 42, participants: [p(0, 'vanguard'), p(1, 'ranger')] });
    sim.runToEnd(chase);
    expect(sim.ended).toBe(true);
    expect([0, 1]).toContain(sim.state.winnerSlot);
    expect(sim.state.tick).toBeLessThanOrEqual(COMBAT_RULES.ROUND_TIMEOUT_SEC * SIM.TICK_RATE);
    expect(sim.snapshot().r).toBe(sim.state.winnerSlot);
  });

  it('같은 시드 · 같은 입력이면 결과가 똑같다 (결정론)', () => {
    const run = () => {
      seq = 0;
      const sim = new RingSimulator({ ringId: 't', round: 3, seed: 7, participants: [p(2, 'berserker'), p(5, 'arcanist')] });
      sim.runToEnd(chase);
      return JSON.stringify(sim.snapshot());
    };
    expect(run()).toBe(run());
  });

  it('가만히 있으면 붕괴하는 결계 · 타임아웃으로 반드시 끝난다', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 1, participants: [p(0, 'arcanist'), p(1, 'arcanist')] });
    sim.runToEnd();
    expect(sim.ended).toBe(true);
    expect(sim.state.tick).toBeLessThanOrEqual(COMBAT_RULES.ROUND_TIMEOUT_SEC * SIM.TICK_RATE);
  });
});

describe('평타', () => {
  it('근접 부채꼴: 선딜 동안 사거리 밖으로 나가면 피한다', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'sanctuary_courtyard', participants: [p(0, 'vanguard'), p(1, 'vanguard')] });
    const a = sim.state.units[0]!;
    const b = sim.state.units[1]!;
    a.x = -20; a.y = -200; b.x = 40; b.y = -200;
    attackAt(sim, 0, b.x, b.y);
    attackAt(sim, 1, a.x, a.y);
    sim.step(); // a, b 서로 선딜 시작
    expect(a.windup?.kind).toBe('AUTO');
    b.x = 160; // 선딜 도중 멀리 이동
    a.x = -20;
    const hpBefore = b.hp;
    seconds(sim, 0.2);
    expect(b.hp).toBe(hpBefore);
  });

  it('평타는 누르고 있을 때만, 조준한 방향으로 곧게 나간다 (대상을 따라가지 않음)', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'sanctuary_courtyard', participants: [p(0, 'ranger'), p(1, 'vanguard')] });
    const shooter = sim.state.units[0]!;
    const target = sim.state.units[1]!;
    shooter.x = -200; shooter.y = 0; target.x = 100; target.y = 0;
    // 누르지 않으면 사거리 안이어도 쏘지 않는다
    seconds(sim, 0.5);
    expect(sim.state.projectiles).toHaveLength(0);
    attackAt(sim, 0, 100, 0);
    for (let i = 0; i < 4 && sim.state.projectiles.length === 0; i++) sim.step();
    const proj = sim.state.projectiles[0]!;
    expect(proj).toBeDefined();
    expect(proj.homingActive).toBe(false);
    // 대상이 옆으로 비켜도 방향은 그대로
    target.y = 200;
    seconds(sim, 0.3);
    expect(Math.abs(proj.dirRad)).toBeLessThan(1e-9);
  });

  it('평타 직후 이속 감소 (원거리)', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'sanctuary_courtyard', participants: [p(0, 'ranger'), p(1, 'vanguard')] });
    const r = sim.state.units[0]!;
    r.x = -150; r.y = 0;
    sim.state.units[1]!.x = 100;
    attackAt(sim, 0, 100, 0);
    for (let i = 0; i < 6 && r.postAttackSlowSec === 0; i++) sim.step();
    expect(r.postAttackSlowPct).toBe(COMBAT_RULES.AUTO_ATTACK_SLOW_RANGED_PCT);
  });
});

describe('대쉬', () => {
  it('근접 돌파 스텝 무적 중 적 평타 투사체를 베어내면 대쉬 쿨 0.8초 환급 (1회)', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'sanctuary_courtyard', participants: [p(0, 'ranger'), p(1, 'vanguard')] });
    const ranger = sim.state.units[0]!;
    const v = sim.state.units[1]!;
    ranger.x = -200; ranger.y = 0; v.x = 110; v.y = 0;
    attackAt(sim, 0, v.x, v.y);
    for (let i = 0; i < 6 && sim.state.projectiles.length === 0; i++) sim.step();
    sim.setInput(0, move(0, 0)); // 한 발만
    const proj = sim.state.projectiles[0]!;
    // 투사체가 거의 도착했을 때(약 2.7틱 전) 적 방향으로 돌파 스텝
    const near = (proj.speedPx / SIM.TICK_RATE) * 2.7;
    while (Math.abs(proj.x - v.x) > near && sim.state.projectiles.length > 0) sim.step();
    sim.setInput(1, move(0, 0, [{ kind: 'DASH', dirX: -1, dirY: 0 }]));
    const events: string[] = [];
    for (let i = 0; i < 4; i++) events.push(...sim.step().map((e) => e.type));
    expect(events).toContain('CLEAVE');
    expect(v.cooldowns.DASH).toBeLessThan(JOBS.vanguard.dash.cooldownSec - 0.8 + 0.01);
  });

  it('원거리 회피 스텝이 끝나면 평타 쿨타임 초기화', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, participants: [p(0, 'ranger'), p(1, 'vanguard')] });
    const r = sim.state.units[0]!;
    r.autoAttackCdSec = 5;
    sim.setInput(0, move(0, 0, [{ kind: 'DASH', dirX: 0, dirY: 1 }]));
    seconds(sim, 0.35);
    expect(r.autoAttackCdSec).toBe(0);
    expect(r.dashCharges).toBe(0);
  });

  it('대쉬 충전: 별빛 날개(myth_05)면 2번 연속 대쉬', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, participants: [p(0, 'ranger', { mythicRelic: 'myth_05' }), p(1, 'vanguard')] });
    const r = sim.state.units[0]!;
    expect(r.maxDashCharges).toBe(2);
    sim.setInput(0, move(0, 0, [{ kind: 'DASH', dirX: 0, dirY: 1 }]));
    seconds(sim, 0.3);
    sim.setInput(0, move(0, 0, [{ kind: 'DASH', dirX: 0, dirY: -1 }]));
    seconds(sim, 0.3);
    expect(r.dashCharges).toBe(0);
  });
});

describe('강제 이동 · 지형', () => {
  it('넉백으로 석주에 부딪히면 벽꿍 기절', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'sanctuary_courtyard', participants: [p(0, 'vanguard'), p(1, 'arcanist')] });
    const t = sim.state.units[1]!;
    t.x = 60; t.y = 60; // (95, 95) 석주 쪽으로 밀기
    applyDisplacement(sim.ctx, t, 'KNOCKBACK', 0, 0, 140, 0.3, 0, 1.0);
    seconds(sim, 0.3);
    expect(hasStatus(t.status, 'STUN')).toBe(true);
  });

  it('차원문에 들어가면 반대편으로 이동', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'rift_observatory', participants: [p(0, 'vanguard'), p(1, 'arcanist')] });
    const u = sim.state.units[0]!;
    // 좌표는 결계 데이터에서 읽는다 (결계 크기를 바꿔도 테스트가 따라간다)
    const portal = ARENAS.rift_observatory.portals[0]!;
    u.x = portal.a.x; u.y = portal.a.y + 5;
    sim.step();
    expect(Math.round(u.x)).toBe(portal.b.x);
    expect(Math.round(u.y)).toBe(portal.b.y);
  });

  it('바람길 안에서는 바람 방향으로 밀린다', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'cinder_gale_pass', participants: [p(0, 'vanguard'), p(1, 'arcanist')] });
    const u = sim.state.units[0]!;
    const lane = ARENAS.cinder_gale_pass.windLanes[0]!; // 왼쪽 바람길: 아래 → 위로 분다
    const startY = Math.round(lane.from.y * 0.7);
    u.x = lane.from.x; u.y = startY;
    seconds(sim, 1);
    expect(u.y).toBeLessThan(startY - 50);
  });
});

describe('결계 환경', () => {
  it('10초에 마나의 샘이 생기고, 3타에 부서지면 쿨 감소 · 골드', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'sanctuary_courtyard', participants: [p(0, 'vanguard'), p(1, 'arcanist')] });
    seconds(sim, 10.05);
    expect(sim.state.hazard.crystals).toHaveLength(1);
    const v = sim.state.units[0]!;
    const c = sim.state.hazard.crystals[0]!;
    v.x = c.x - 40; v.y = c.y;
    v.cooldowns.Q = 5;
    seconds(sim, 4, (s) => { s.state.units[1]!.x = 250; s.state.units[1]!.y = 0; attackAt(s, 0, c.x, c.y); });
    expect(sim.state.hazard.crystals.find((x) => x.id === c.id)).toBeUndefined();
    expect(v.counters.goldEarned).toBe(100);
  });

  it('결계가 줄어들기 시작한 뒤 결계 밖에 있으면 고정 피해 + 치유 저주', () => {
    const sim = new RingSimulator({ ringId: 't', round: 1, seed: 3, arenaId: 'sanctuary_courtyard', participants: [p(0, 'vanguard'), p(1, 'arcanist')] });
    // 축소 구간의 절반쯤: 반지름이 약 절반 → 중심에서 300px는 결계 밖
    const half = (COMBAT_RULES.BARRIER_SHRINK_START_SEC + COMBAT_RULES.BARRIER_SHRINK_END_SEC) / 2;
    seconds(sim, half + 2, (s) => {
      for (const slot of [0, 1]) { const u = s.state.units[slot]!; u.x = slot ? 300 : -300; u.y = 0; }
    });
    const u = sim.state.units[0]!;
    expect(u.hp).toBeLessThan(u.stats.maxHp);
    expect(hasStatus(u.status, 'GRIEVOUS')).toBe(true);
  });
});

describe('증강 스탯 합산', () => {
  it('passive 각인 수치 · 무구 · 스크롤이 스탯에 들어간다', () => {
    const t = collectAugments({ engravings: ['eng_r01', 'eng_r03', 'eng_m01'], armory: ['arm_04'], mythicRelic: null, scrolls: ['scr_s_hp'] });
    expect(t.mods.pctMoveSpd).toBeCloseTo(0.14 + 0.1);
    expect(t.mods.flatHp).toBe(180 + 120);
    expect(t.mods.atkSpdMult).toBeCloseTo(1.75);
    expect(t.mods.maxAtkSpdCap).toBe(3.5);
    expect(t.dashCdrPct).toBeCloseTo(0.18 + 0.15);
    expect(t.autoDmgMult).toBeCloseTo(0.72);
  });
});
