import { COMBAT_RULES, SIM } from '../data/constants';
import { applyStatus } from '../domain/statusEffects';
import { RingEndReason, RingUnitState, totalShield } from '../domain/ringState';
import { nextFloat } from '../domain/rng';
import { addShield, dealDamage, healUnit } from './damage';
import { dist, lerp } from './geometry';
import { emitHook, nextId, nowSec, SimContext } from './simContext';

// =============================================================================
// 결계 환경 (가이드 3장 ②)
//   마나의 샘: 10초 · 25초 생성, 평타 3타 파괴 → HP 12% 회복 · 보호막 10% · Q/E/R 쿨 -2초 · +100G
//   붕괴하는 결계: 15초 → 40초 동안 반지름이 0까지 줄어듦,
//                  밖에 있으면 최대 HP 6% → 12%/초 고정 피해 + 치유 저주 60%
//   용암 웅덩이: 안에 있으면 최대 HP 비례 고정 피해
//   45초 타임아웃: HP 비율 → 가한 피해 총량 → (완전 동률) 시드 난수 순으로 승자
// =============================================================================

export const CRYSTAL_HITS = 3;
export const CRYSTAL_REWARD = {
  healPct: 0.12,
  shieldPct: 0.1,
  shieldSec: 5,
  cdReduceSec: 2,
  gold: 100,
} as const;

/** 마력 방패 전환(eng_m07)처럼 최대 HP를 보호막으로 옮긴 경우까지 포함한 실질 최대 HP */
export function effectiveMaxHp(u: RingUnitState): number {
  return u.stats.maxHp + (u.counters.m07Max ?? 0);
}

function effectiveHpRatio(u: RingUnitState): number {
  const hp = u.hp + ((u.counters.m07Max ?? 0) > 0 ? totalShield(u) : 0);
  return hp / Math.max(1, effectiveMaxHp(u));
}

const BARRIER_DPS_START = 0.06;
const BARRIER_DPS_END = 0.12;

export function barrierRadiusAt(ctx: SimContext, tSec: number): number {
  const start = COMBAT_RULES.BARRIER_SHRINK_START_SEC;
  const end = COMBAT_RULES.BARRIER_SHRINK_END_SEC;
  if (tSec <= start) return ctx.arena.radiusPx;
  if (tSec >= end) return 0;
  return lerp(ctx.arena.radiusPx, 0, (tSec - start) / (end - start));
}

export function updateHazards(ctx: SimContext): void {
  const t = nowSec(ctx);
  const h = ctx.state.hazard;

  // 마나의 샘 생성
  const spawnTimes = COMBAT_RULES.MANA_CRYSTAL_SPAWN_SEC;
  while (h.crystalSpawnIndex < spawnTimes.length && t >= (spawnTimes[h.crystalSpawnIndex] ?? Infinity)) {
    const spot = ctx.arena.crystalSpawns[h.crystalSpawnIndex % Math.max(1, ctx.arena.crystalSpawns.length)];
    if (spot) {
      const id = nextId(ctx);
      h.crystals.push({ id, x: spot.x, y: spot.y, hitsLeft: CRYSTAL_HITS });
      ctx.state.events.push({ type: 'CRYSTAL_SPAWN', crystalId: id });
    }
    h.crystalSpawnIndex++;
  }

  // 붕괴하는 결계
  h.barrierRadiusPx = barrierRadiusAt(ctx, t);
  const shrinking = t > COMBAT_RULES.BARRIER_SHRINK_START_SEC;
  const progress = Math.min(1, Math.max(0, (t - COMBAT_RULES.BARRIER_SHRINK_START_SEC) /
    (COMBAT_RULES.BARRIER_SHRINK_END_SEC - COMBAT_RULES.BARRIER_SHRINK_START_SEC)));

  for (const slot of ctx.state.slots) {
    const u = ctx.state.units[slot];
    if (!u?.alive) continue;

    if (shrinking && Math.hypot(u.x, u.y) > h.barrierRadiusPx) {
      const pct = lerp(BARRIER_DPS_START, BARRIER_DPS_END, progress);
      applyStatus(u.status, { kind: 'GRIEVOUS', durationSec: 0.3, magnitude: COMBAT_RULES.BARRIER_HEAL_REDUCTION }, { nowSec: t, tenacity: 0, sourceSlot: -1 });
      dealDamage(ctx, -1, slot, effectiveMaxHp(u) * pct * ctx.dt, { kind: 'HAZARD', sourceId: 'barrier', damageType: 'TRUE', isCrit: false, isAoe: false });
    }

    for (const lava of ctx.arena.lavaPools) {
      if (dist(u.x, u.y, lava.x, lava.y) <= lava.radiusPx + SIM.UNIT_RADIUS_PX * 0.5) {
        dealDamage(ctx, -1, slot, effectiveMaxHp(u) * lava.dpsMaxHpPct * ctx.dt, { kind: 'HAZARD', sourceId: 'lava', damageType: 'TRUE', isCrit: false, isAoe: false });
      }
    }
  }
}

/** 마나의 샘 타격 (평타). 부서지면 보상 */
export function hitCrystal(ctx: SimContext, crystalId: number, bySlot: number): void {
  const h = ctx.state.hazard;
  const c = h.crystals.find((x) => x.id === crystalId);
  if (!c) return;
  c.hitsLeft--;
  if (c.hitsLeft > 0) return;

  h.crystals = h.crystals.filter((x) => x.id !== crystalId);
  ctx.state.events.push({ type: 'CRYSTAL_BREAK', crystalId, bySlot });
  const u = ctx.state.units[bySlot];
  if (!u?.alive) return;
  healUnit(ctx, u, u.stats.maxHp * CRYSTAL_REWARD.healPct);
  addShield(u, u.stats.maxHp * CRYSTAL_REWARD.shieldPct, CRYSTAL_REWARD.shieldSec, 'crystal');
  for (const k of ['Q', 'E', 'R'] as const) u.cooldowns[k] = Math.max(0, u.cooldowns[k] - CRYSTAL_REWARD.cdReduceSec);
  u.counters.goldEarned = (u.counters.goldEarned ?? 0) + CRYSTAL_REWARD.gold;
  emitHook(ctx, (l) => l.onKillOrCrystal?.(ctx, u));
}

/** 링 종료 판정. 끝났으면 winnerSlot · endReason을 채우고 true */
export function checkRingEnd(ctx: SimContext): boolean {
  const s = ctx.state;
  if (s.winnerSlot >= 0) return true;
  const [a, b] = s.slots;
  const ua = s.units[a];
  const ub = s.units[b];
  if (!ua || !ub) return false;

  let winner = -1;
  let reason: RingEndReason | null = null;

  if (!ua.alive || !ub.alive) {
    if (ua.alive) winner = a;
    else if (ub.alive) winner = b;
    else winner = pickByTiebreak(ctx, ua, ub); // 동시 사망
    reason = 'KO';
  } else if (nowSec(ctx) >= COMBAT_RULES.ROUND_TIMEOUT_SEC) {
    const ra = effectiveHpRatio(ua);
    const rb = effectiveHpRatio(ub);
    if (Math.abs(ra - rb) > 1e-6) {
      winner = ra > rb ? a : b;
      reason = 'TIMEOUT_HP';
    } else if (Math.abs(ua.damageDealt - ub.damageDealt) > 1e-6) {
      winner = ua.damageDealt > ub.damageDealt ? a : b;
      reason = 'TIMEOUT_DAMAGE';
    } else {
      winner = nextFloat(s.rng) < 0.5 ? a : b;
      reason = 'TIMEOUT_DRAW';
    }
  }

  if (winner < 0 || !reason) return false;
  s.winnerSlot = winner;
  s.endReason = reason;
  s.events.push({ type: 'ROUND_END', winnerSlot: winner, reason });
  return true;
}

function pickByTiebreak(ctx: SimContext, a: RingUnitState, b: RingUnitState): number {
  if (Math.abs(a.damageDealt - b.damageDealt) > 1e-6) return a.damageDealt > b.damageDealt ? a.slotId : b.slotId;
  return nextFloat(ctx.state.rng) < 0.5 ? a.slotId : b.slotId;
}

/** 기권 (연결 끊김 등) */
export function forfeitRing(ctx: SimContext, loserSlot: number): void {
  const s = ctx.state;
  if (s.winnerSlot >= 0) return;
  const [a, b] = s.slots;
  s.winnerSlot = loserSlot === a ? b : a;
  s.endReason = 'FORFEIT';
  s.events.push({ type: 'ROUND_END', winnerSlot: s.winnerSlot, reason: 'FORFEIT' });
}
