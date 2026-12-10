import { SIM } from '../data/constants';
import { ARCANE_ARTS } from '../data/arcaneArts';
import { JOBS } from '../data/jobs';
import { getJobSkills, SKILL_SLOTS } from '../data/skills';
import { canCast, isStealthed } from '../domain/statusEffects';
import { RingAction, RingInput, RingState, RingUnitState } from '../domain/ringState';
import { chance, createRng, nextFloat, RngState } from '../domain/rng';
import { dist, normalize } from './geometry';
import { ARENAS } from '../data/arenas';
import { unitCanSee } from './vision';

// =============================================================================
// AI 봇 · 영혼 잔상 전투 브레인
//   근접: 다가가며 돌파 스텝으로 거리 좁히기
//   원거리: 사거리 80% 거리를 유지하며 좌우로 움직이고, 가까이 오면 회피 스텝
//   공통: 사거리 안이면 스킬 사용, HP가 낮으면 비술, 줄어드는 결계 안쪽 유지, 가까운 마나의 샘 공략
//   난이도는 판단 주기 · 조준 오차 · 스킬 사용 확률로 조절한다.
// 같은 시드면 같은 입력을 만들어서 시뮬레이션 결정론이 유지된다.
// =============================================================================

export type BotDifficulty = 'EASY' | 'NORMAL' | 'HARD';

const PROFILE: Record<BotDifficulty, { thinkEveryTicks: number; aimErrorPx: number; skillChance: number; dashChance: number }> = {
  EASY: { thinkEveryTicks: 8, aimErrorPx: 70, skillChance: 0.35, dashChance: 0.2 },
  NORMAL: { thinkEveryTicks: 5, aimErrorPx: 35, skillChance: 0.6, dashChance: 0.45 },
  HARD: { thinkEveryTicks: 3, aimErrorPx: 12, skillChance: 0.85, dashChance: 0.7 },
};

const LOW_HP_ART = 0.4;
/** 시야에서 놓친 상대의 마지막 위치를 기억하는 시간 */
const MEMORY_SEC = 4;

export class BotBrain {
  private seq = 0;
  private rng: RngState;
  private strafeSign = 1;
  private last: RingInput;
  private lastSeen: { x: number; y: number; tick: number } | null = null;

  constructor(readonly slotId: number, seed: number, readonly difficulty: BotDifficulty = 'NORMAL') {
    this.rng = createRng(seed ^ (slotId * 0x9e3779b1));
    this.last = { seq: 0, moveX: 0, moveY: 0, aimX: 0, aimY: 0, actions: [] };
  }

  /** 이번 틱 입력. 판단 주기가 아니면 이동만 유지하고 행동은 비운다 */
  next(state: RingState): RingInput {
    const me = state.units[this.slotId];
    const [a, b] = state.slots;
    const opp = state.units[this.slotId === a ? b : a];
    const p = PROFILE[this.difficulty];
    if (!me?.alive || !opp) return this.emit(0, 0, 0, 0, []);
    if (state.tick % p.thinkEveryTicks !== this.slotId % p.thinkEveryTicks) {
      return this.emit(this.last.moveX, this.last.moveY, this.last.aimX, this.last.aimY, []);
    }
    return this.think(state, me, opp);
  }

  private emit(moveX: number, moveY: number, aimX: number, aimY: number, actions: RingAction[]): RingInput {
    this.last = { seq: ++this.seq, moveX, moveY, aimX, aimY, actions };
    return this.last;
  }

  private think(state: RingState, me: RingUnitState, opp: RingUnitState): RingInput {
    const p = PROFILE[this.difficulty];
    const job = JOBS[me.jobId];
    const melee = job.dash.type === 'MELEE';
    // 시야: 보이는 상대만 노리고, 놓치면 마지막으로 본 곳으로 가서 그쪽을 바라본다 (사람과 같은 안개 규칙)
    const look = me.lookRad ?? me.facingRad;
    const arena = ARENAS[state.arenaId] ?? ARENAS.sanctuary_courtyard;
    const visible = opp.alive && unitCanSee(arena, state, me, opp);
    if (visible) this.lastSeen = { x: opp.x, y: opp.y, tick: state.tick };
    else if (this.lastSeen && dist(me.x, me.y, this.lastSeen.x, this.lastSeen.y) < 40) this.lastSeen = null; // 가 봤는데 없음
    const memory = this.lastSeen && state.tick - this.lastSeen.tick < SIM.TICK_RATE * MEMORY_SEC ? this.lastSeen : null;
    const known = visible ? { x: opp.x, y: opp.y } : memory;
    const d = known ? dist(me.x, me.y, known.x, known.y) : Infinity;
    let aimX: number;
    let aimY: number;
    if (known) {
      aimX = known.x + (nextFloat(this.rng) - 0.5) * 2 * p.aimErrorPx;
      aimY = known.y + (nextFloat(this.rng) - 0.5) * 2 * p.aimErrorPx;
    } else {
      // 둘러보기: 바라보는 방향을 조금씩 돌린다
      aimX = me.x + Math.cos(look + 0.5) * 200;
      aimY = me.y + Math.sin(look + 0.5) * 200;
    }
    const actions: RingAction[] = [];

    // 이동 목표: 보이거나 기억하는 상대, 없으면 결계 중앙
    let tx = known ? known.x : 0;
    let ty = known ? known.y : 0;
    const crystal = state.hazard.crystals.reduce<{ x: number; y: number; d: number } | null>((best, c) => {
      const cd = dist(me.x, me.y, c.x, c.y);
      return !best || cd < best.d ? { x: c.x, y: c.y, d: cd } : best;
    }, null);
    if (crystal && crystal.d < d * 0.7) {
      tx = crystal.x;
      ty = crystal.y;
    }

    let mv = normalize(tx - me.x, ty - me.y);
    const oppMelee = JOBS[opp.jobId].dash.type === 'MELEE';
    // 근접 상대가 닿을 수 있는 위험 거리 (사거리 + 돌파 스텝 일부)
    const threat = oppMelee ? opp.stats.attackRange + 26 + 90 : 0;
    if (!melee && visible && !(crystal && crystal.d < d * 0.7 && crystal.d < threat)) {
      // 원거리: 사거리 80% 유지 + 좌우 이동, 근접 상대가 위험 거리 안이면 물러남
      const want = me.stats.attackRange * 0.8;
      const toward = d < threat ? -1.2 : d > want ? 1 : d < want * 0.7 ? -1 : 0;
      if (chance(this.rng, 0.08)) this.strafeSign *= -1;
      const n = normalize(opp.x - me.x, opp.y - me.y);
      const strafe = d < threat ? 0.5 : 0.8;
      mv = normalize(n.x * toward - n.y * this.strafeSign * strafe, n.y * toward + n.x * this.strafeSign * strafe);
      // 벽에 몰리지 않게 중앙 쪽으로 조금 당김
      if (Math.hypot(me.x, me.y) > state.hazard.barrierRadiusPx * 0.7) {
        const inward = normalize(-me.x, -me.y);
        mv = normalize(mv.x + inward.x * 0.6, mv.y + inward.y * 0.6);
      }
    }

    // 줄어드는 결계 안쪽 유지
    const fromCenter = Math.hypot(me.x, me.y);
    if (fromCenter > state.hazard.barrierRadiusPx * 0.85 && state.hazard.barrierRadiusPx < SIM.ARENA_RADIUS_PX) {
      const inward = normalize(-me.x, -me.y);
      mv = normalize(mv.x * 0.3 + inward.x, mv.y * 0.3 + inward.y);
    }

    // 스킬
    if (visible && canCast(me.status) && !me.windup) {
      for (const slot of SKILL_SLOTS) {
        const s = getJobSkills(me.jobId)[slot];
        if (me.cooldowns[slot] > 0) continue;
        const range = s.aim === 'SELF' ? (s.delivery.kind === 'CIRCLE' ? s.delivery.radiusPx : 160) : s.rangePx;
        if (d <= range + 20 && chance(this.rng, p.skillChance)) {
          actions.push({ kind: 'CAST', slot, aimX, aimY });
          break;
        }
      }
    }

    // 비술: HP가 낮을 때
    if (me.cooldowns.ART <= 0 && me.hp < me.stats.maxHp * LOW_HP_ART && actions.length === 0) {
      const art = ARCANE_ARTS[me.artId];
      const from = known ?? { x: me.x + Math.cos(look) * 100, y: me.y + Math.sin(look) * 100 };
      const away = normalize(me.x - from.x, me.y - from.y);
      const point = art.effect.kind === 'TELEPORT' || art.effect.kind === 'REWIND'
        ? { x: me.x + away.x * 200, y: me.y + away.y * 200 }
        : { x: aimX, y: aimY };
      actions.push({ kind: 'CAST', slot: 'ART', aimX: point.x, aimY: point.y });
    }

    // 조명탄: 상대를 놓쳤으면 마지막으로 본 곳을 밝힌다
    if (!visible && memory && (me.cooldowns.FLARE ?? 0) <= 0 && actions.length === 0 && chance(this.rng, 0.5)) {
      actions.push({ kind: 'FLARE', aimX: memory.x, aimY: memory.y });
    }

    // 대쉬
    if (me.dashCharges > 0 && actions.length === 0 && visible && chance(this.rng, p.dashChance)) {
      if (melee && d > 90 && d < 220) {
        actions.push({ kind: 'DASH', dirX: opp.x - me.x, dirY: opp.y - me.y });
      } else if (!melee && d < (oppMelee ? opp.stats.attackRange + 70 : 100)) {
        actions.push({ kind: 'DASH', dirX: me.x - opp.x - (me.y - opp.y) * 0.5, dirY: me.y - opp.y + (me.x - opp.x) * 0.5 });
      }
    }

    return this.emit(mv.x, mv.y, aimX, aimY, actions);
  }
}
