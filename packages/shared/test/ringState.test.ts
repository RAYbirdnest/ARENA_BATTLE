import { describe, expect, it } from 'vitest';
import { JOBS } from '../src/data/jobs';
import { computeUnitStats, createEmptyModifiers } from '../src/domain/statCalculator';
import { createStatusState } from '../src/domain/statusEffects';
import { addEntity, createEntityStore, decodeEntities, encodeEntities, entitiesOf, pruneEntities } from '../src/domain/ringEntities';
import { createRng, hashSeed, nextFloat, shuffled } from '../src/domain/rng';
import {
  createIdleInput,
  CU,
  encodeCompactSnapshot,
  readCompactUnit,
  RingState,
  RingUnitState,
} from '../src/domain/ringState';

function unit(slotId: number, x: number): RingUnitState {
  const job = JOBS.vanguard;
  const mods = createEmptyModifiers();
  const stats = computeUnitStats(job.baseStats, 1, mods);
  return {
    slotId, jobId: 'vanguard', artId: 'blink', isBot: false, alive: true,
    x, y: 0.4, facingRad: Math.PI / 2, hp: 1000.6, mods, stats,
    shields: [{ amount: 50, remainingSec: 2, sourceId: 'test' }], status: createStatusState(),
    cooldowns: { Q: 3.14, E: 0, R: 12.06, DASH: 0.04, ART: 7, FLARE: 0 }, dashCharges: 1, maxDashCharges: 1,
    autoAttackCdSec: 0, postAttackSlowSec: 0, postAttackSlowPct: 0, windup: null, dash: null, displacement: null,
    portalCdSec: 0, actionCode: 2, actionSeq: 5, lastInputSeq: 0, input: createIdleInput(),
    damageDealt: 0, damageTaken: 0, counters: {},
    loadout: { engravings: [], armory: [], mythicRelic: null }, trail: [],
  };
}

function ring(): RingState {
  return {
    ringId: 'r1', round: 1, arenaId: 'sanctuary_courtyard', tick: 90, slots: [2, 5],
    units: { 2: unit(2, -220.4), 5: unit(5, 219.6) },
    projectiles: [], areas: [], entities: createEntityStore(),
    hazard: { barrierRadiusPx: 333.7, crystals: [{ id: 9, x: 0, y: -170, hitsLeft: 2 }], crystalSpawnIndex: 1 }, timers: [],
    rng: createRng(1), nextId: 10, winnerSlot: -1, endReason: null, events: [],
  };
}

describe('압축 스냅샷', () => {
  it('슬롯 번호로 유닛을 찾고, 좌표 · HP는 정수, 쿨타임은 ×10 정수', () => {
    const snap = encodeCompactSnapshot(ring());
    expect(Object.keys(snap.u).sort()).toEqual(['2', '5']);
    const me = snap.u[5]!;
    expect(me[CU.X]).toBe(220);
    expect(me[CU.HP]).toBe(1001);
    expect(me[CU.SHIELD]).toBe(50);
    expect(me[CU.FACING_DEG]).toBe(90);
    for (const v of me) expect(Number.isInteger(v)).toBe(true);
  });

  it('클라이언트 main.ts가 읽는 10~14번이 Q · E · R · 대쉬 · 비술 쿨타임(×10)이다', () => {
    const me = encodeCompactSnapshot(ring()).u[2]!;
    const [, , , , , , , , , , q10, e10, r10, d10, a10] = me;
    expect([q10, e10, r10, d10, a10]).toEqual([31, 0, 121, 0, 70]);
  });

  it('진행 중이면 r = -1, 틱 · 결계 반지름 · 마나의 샘 포함', () => {
    const snap = encodeCompactSnapshot(ring());
    expect(snap.r).toBe(-1);
    expect(snap.t / 20).toBe(4.5);
    expect(snap.b).toBe(334);
    expect(snap.c).toEqual([[9, 0, -170, 2]]);
  });

  it('readCompactUnit으로 다시 읽을 수 있다', () => {
    const read = readCompactUnit(encodeCompactSnapshot(ring()).u[2]);
    expect(read.cooldownSec.R).toBeCloseTo(12.1);
    expect(read.actionSeq).toBe(5);
    expect(readCompactUnit(undefined).hp).toBe(0);
  });
});

describe('환생 엔티티 z 배열', () => {
  it('[typeCode, id, ownerSlot, x, y, radiusOrHp, extra] 규격으로 인코딩 · 디코딩', () => {
    const store = createEntityStore();
    addEntity(store, { type: 'AXE_PICKUP', ownerSlot: 2, x: 10.4, y: -5.6, remainingSec: 4.25, pickupRadiusPx: 34 });
    addEntity(store, { type: 'CURSE_ZONE', ownerSlot: 5, x: 0, y: 0, remainingSec: 2.5, radiusPx: 105, stayTimers: {}, tickTimerSec: 0, fearAfterStaySec: 1.2, fearSec: 0.9, tickDamage: 20, tickSec: 0.5 });
    const z = encodeEntities(store);
    expect(z[0]).toEqual([1, 1, 2, 10, -6, 34, 43]);
    expect(z[1]).toEqual([5, 2, 5, 0, 0, 105, 25]);
    const decoded = decodeEntities(z);
    expect(decoded.map((e) => e.type)).toEqual(['AXE_PICKUP', 'CURSE_ZONE']);
    expect(decodeEntities([[99, 1, 0, 0, 0, 0, 0]])).toEqual([]);
  });

  it('시간이 끝나거나 HP 0인 엔티티 정리, 종류 · 주인별 조회', () => {
    const store = createEntityStore();
    const base = { ownerSlot: 1, x: 0, y: 0, remainingSec: 5, maxHp: 100, damage: 10, atkSpd: 1, moveSpd: 160, attackRangePx: 40, attackCdSec: 0, facingRad: 0, kamikaze: false, kamikazeDamage: 0, kamikazeRadiusPx: 0, deathBlastDamage: 0 };
    addEntity(store, { ...base, type: 'SKELETON', hp: 100 });
    addEntity(store, { ...base, type: 'SKELETON', hp: 0 });
    addEntity(store, { ...base, type: 'SKELETON', hp: 50, ownerSlot: 2 });
    expect(entitiesOf(store, 'SKELETON', 1)).toHaveLength(2);
    expect(pruneEntities(store)).toHaveLength(1);
    expect(entitiesOf(store, 'SKELETON')).toHaveLength(2);
  });
});

describe('재현 가능한 난수', () => {
  it('같은 시드면 같은 수열', () => {
    const a = createRng(hashSeed('match-1'));
    const b = createRng(hashSeed('match-1'));
    const seqA = [nextFloat(a), nextFloat(a), nextFloat(a)];
    expect([nextFloat(b), nextFloat(b), nextFloat(b)]).toEqual(seqA);
    for (const v of seqA) expect(v).toBeGreaterThanOrEqual(0);
  });

  it('섞기는 원본을 바꾸지 않고 모든 원소를 유지', () => {
    const src = [1, 2, 3, 4, 5];
    const out = shuffled(createRng(7), src);
    expect(src).toEqual([1, 2, 3, 4, 5]);
    expect([...out].sort()).toEqual(src);
  });
});
