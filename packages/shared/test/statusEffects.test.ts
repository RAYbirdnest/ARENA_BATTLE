import { describe, expect, it } from 'vitest';
import {
  applyStatus,
  canAttack,
  canCast,
  canDash,
  canMove,
  cleanseStatuses,
  createStatusState,
  encodeStatusFlags,
  getMoveSpeedMultiplier,
  hasStatus,
  isHardCc,
  STATUS_FLAG,
  tickStatuses,
  UnitStatusState,
} from '../src/domain/statusEffects';

const ctx = (nowSec = 0, tenacity = 0) => ({ nowSec, tenacity, sourceSlot: 1 });
const remaining = (s: UnitStatusState, kind: string) => s.list.find((x) => x.kind === kind)?.remainingSec;

describe('CC 우선순위', () => {
  it('무적(Tier 0) 중에는 모든 CC가 막힌다', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'INVULNERABLE', durationSec: 1 }, ctx());
    expect(applyStatus(s, { kind: 'STUN', durationSec: 1 }, ctx())).toEqual({ applied: false, reason: 'BLOCKED' });
    expect(applyStatus(s, { kind: 'SLOW', durationSec: 1, magnitude: 0.3 }, ctx()).applied).toBe(false);
  });

  it('저지불가도 CC를 막지만 버프는 받는다', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'UNSTOPPABLE', durationSec: 1 }, ctx());
    expect(applyStatus(s, { kind: 'KNOCKBACK', durationSec: 0.3, distancePx: 100 }, ctx()).applied).toBe(false);
    expect(applyStatus(s, { kind: 'HASTE', durationSec: 1, magnitude: 0.2 }, ctx()).applied).toBe(true);
  });

  it('Tier 1은 나중에 걸린 것이 기존 Tier 1을 덮어쓴다', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'KNOCKBACK', durationSec: 0.3, distancePx: 100 }, ctx(0));
    applyStatus(s, { kind: 'PULL', durationSec: 0.3, distancePx: 80 }, ctx(0.1));
    expect(hasStatus(s, 'KNOCKBACK')).toBe(false);
    expect(hasStatus(s, 'PULL')).toBe(true);
  });

  it('Tier 1은 강인함을 무시하고, Tier 2는 강인함이 줄인다', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'AIRBORNE', durationSec: 1 }, ctx(0, 0.5));
    expect(remaining(s, 'AIRBORNE')).toBe(1);
    const t = createStatusState();
    applyStatus(t, { kind: 'STUN', durationSec: 1 }, ctx(0, 0.5));
    expect(remaining(t, 'STUN')).toBe(0.5);
  });

  it('하드 CC 판정: Tier 1~3만', () => {
    expect(isHardCc('AIRBORNE')).toBe(true);
    expect(isHardCc('ROOT')).toBe(true);
    expect(isHardCc('SLOW')).toBe(false);
    expect(isHardCc('INVULNERABLE')).toBe(false);
  });
});

describe('6초 점감', () => {
  it('6초 안의 하드 CC는 100% → 50% → 25%', () => {
    const s = createStatusState();
    expect(applyStatus(s, { kind: 'STUN', durationSec: 2 }, ctx(0))).toEqual({ applied: true, durationSec: 2 });
    expect(applyStatus(s, { kind: 'ROOT', durationSec: 2 }, ctx(1))).toEqual({ applied: true, durationSec: 1 });
    expect(applyStatus(s, { kind: 'FEAR', durationSec: 2 }, ctx(2))).toEqual({ applied: true, durationSec: 0.5 });
  });

  it('6초가 지나면 점감이 풀린다', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'STUN', durationSec: 1 }, ctx(0));
    tickStatuses(s, 6.5, 6.5);
    expect(applyStatus(s, { kind: 'STUN', durationSec: 1 }, ctx(6.5))).toEqual({ applied: true, durationSec: 1 });
  });

  it('둔화는 점감되지 않는다', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'STUN', durationSec: 1 }, ctx(0));
    expect(applyStatus(s, { kind: 'SLOW', durationSec: 2, magnitude: 0.3 }, ctx(0.5))).toEqual({ applied: true, durationSec: 2 });
  });
});

describe('Tier 4 최대치만 적용', () => {
  it('둔화가 여러 개면 가장 강한 것만 적용', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'SLOW', durationSec: 3, magnitude: 0.2 }, ctx());
    applyStatus(s, { kind: 'SLOW', durationSec: 1, magnitude: 0.5 }, ctx());
    expect(getMoveSpeedMultiplier(s)).toBeCloseTo(0.5);
    tickStatuses(s, 1.1, 1.1);
    expect(getMoveSpeedMultiplier(s)).toBeCloseTo(0.8);
  });
});

describe('정화 · 시간 경과', () => {
  it('정화는 Tier 2~4를 지우고 잠시 CC 면역, Tier 1은 남긴다', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'AIRBORNE', durationSec: 0.5 }, ctx(0));
    applyStatus(s, { kind: 'SILENCE', durationSec: 2 }, ctx(0));
    applyStatus(s, { kind: 'SLOW', durationSec: 2, magnitude: 0.3 }, ctx(0));
    expect(cleanseStatuses(s, 0.5)).toBe(2);
    expect(hasStatus(s, 'AIRBORNE')).toBe(true);
    expect(applyStatus(s, { kind: 'STUN', durationSec: 1 }, ctx(0.1))).toEqual({ applied: false, reason: 'IMMUNE' });
  });

  it('시간이 다 되면 사라지고, 끝난 목록을 돌려준다', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'ROOT', durationSec: 0.5 }, ctx());
    expect(tickStatuses(s, 0.25, 0.25)).toHaveLength(0);
    expect(tickStatuses(s, 0.25, 0.5).map((x) => x.kind)).toEqual(['ROOT']);
    expect(s.list).toHaveLength(0);
  });
});

describe('행동 가능 여부', () => {
  it('속박: 이동 · 대쉬 불가, 평타 · 스킬 가능', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'ROOT', durationSec: 1 }, ctx());
    expect([canMove(s), canDash(s), canAttack(s), canCast(s)]).toEqual([false, false, true, true]);
  });

  it('침묵: 스킬만 불가 (대쉬는 가능)', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'SILENCE', durationSec: 1 }, ctx());
    expect([canMove(s), canDash(s), canAttack(s), canCast(s)]).toEqual([true, true, true, false]);
  });

  it('기절: 모두 불가', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'STUN', durationSec: 1 }, ctx());
    expect([canMove(s), canDash(s), canAttack(s), canCast(s)]).toEqual([false, false, false, false]);
  });

  it('스냅샷 비트 플래그', () => {
    const s = createStatusState();
    applyStatus(s, { kind: 'STEALTH', durationSec: 1 }, ctx());
    applyStatus(s, { kind: 'SLOW', durationSec: 1, magnitude: 0.2 }, ctx());
    expect(encodeStatusFlags(s)).toBe(STATUS_FLAG.STEALTH | STATUS_FLAG.SLOW);
  });
});
