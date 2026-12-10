import { SIM } from '../data/constants';
import { ENGRAVINGS } from '../data/engravings';
import { JOBS } from '../data/jobs';
import { RELICS } from '../data/relics';
import { SCROLLS } from '../data/scrolls';
import { combineModifiers, createEmptyModifiers, StatModifiers } from '../domain/statCalculator';
import { applyStatus } from '../domain/statusEffects';
import { RingProjectile, RingTimer, RingUnitState } from '../domain/ringState';
import { adaptiveValue, addShield, applySpecs, damageMinionsInRadius, dealDamage, healUnit, hitWithSkill, rawDamage } from './damage';
import { dist } from './geometry';
import { HookListener, nextId, nowSec, opponentOf, SimContext } from './simContext';
import { circleHit, pushTimer, spawnSkillProjectile } from './skillPrimitives';

// =============================================================================
// 증강(각인 · 무구 · 신화 성물 · 스크롤) 합산과 훅 디스패처
//
// 1) 스탯 합산: 'passive' 각인의 params 중 StatModifiers 이름과 같은 값, 성물 · 스크롤의 stats를 더한다.
//    StatModifiers가 아닌 수치(대쉬 쿨감 · 비술 쿨감 · 평타 배율 등)는 AugmentTotals에 따로 모은다.
// 2) 전투 훅: 각인 · 성물별 발동 효과는 HookListener로 연결한다(5단계 다음 묶음에서 추가).
// =============================================================================

export interface AugmentLoadout {
  engravings: readonly string[];
  armory: readonly string[];
  mythicRelic: string | null;
  scrolls: readonly string[];
}

export interface AugmentTotals {
  mods: StatModifiers;
  /** 대쉬 쿨타임 감소 비율 */
  dashCdrPct: number;
  /** 고유 비술 쿨타임 감소 비율 */
  artCdrPct: number;
  /** 평타 피해 배율 (광속 연격 0.72) */
  autoDmgMult: number;
  /** 가하는 모든 피해 증가 (유리 대포 +42%) */
  allDmgOutPct: number;
  /** 조화의 힘 % 증가 (거인화 +20%) */
  pctAdaptive: number;
  /** 크기 증가 (거인화 +30%, 연출용) */
  scalePct: number;
  /** 추가 대쉬 충전 (별빛 날개) */
  extraDashCharges: number;
}

const STAT_KEYS = new Set<string>(Object.keys(createEmptyModifiers()));

function pickStats(params: Record<string, unknown>): Partial<StatModifiers> {
  const out: Partial<StatModifiers> = {};
  for (const [k, v] of Object.entries(params)) {
    if (STAT_KEYS.has(k) && typeof v === 'number') out[k as keyof StatModifiers] = v;
  }
  return out;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);

export function collectAugments(loadout: AugmentLoadout): AugmentTotals {
  const parts: Partial<StatModifiers>[] = [];
  const totals: Omit<AugmentTotals, 'mods'> = {
    dashCdrPct: 0, artCdrPct: 0, autoDmgMult: 1, allDmgOutPct: 0, pctAdaptive: 0, scalePct: 0, extraDashCharges: 0,
  };

  for (const id of loadout.engravings) {
    const e = ENGRAVINGS[id];
    if (!e || !e.hooks.includes('passive')) continue;
    parts.push(pickStats(e.params));
    totals.dashCdrPct += num(e.params.dashCdrPct);
    totals.artCdrPct += num(e.params.artCdrPct);
    if (typeof e.params.autoDmgMult === 'number') totals.autoDmgMult *= e.params.autoDmgMult;
    totals.allDmgOutPct += num(e.params.allDmgOutPct);
    totals.pctAdaptive += num(e.params.pctAdaptive);
    totals.scalePct += num(e.params.scalePct);
  }

  const relicIds = [...loadout.armory, ...(loadout.mythicRelic ? [loadout.mythicRelic] : [])];
  for (const id of relicIds) {
    const r = RELICS[id];
    if (!r) continue;
    parts.push(r.stats);
    if (r.hooks.includes('passive')) {
      totals.dashCdrPct += num(r.params.dashCdrPct);
      totals.artCdrPct += num(r.params.artCdrPct);
      totals.extraDashCharges += Math.max(0, num(r.params.dashCharges) - 1);
    }
  }

  for (const id of loadout.scrolls) {
    const s = SCROLLS[id];
    if (s) parts.push(s.stats);
  }

  const mods = combineModifiers(...parts);
  // 거인화: 조화의 힘(적응형 보너스) % 증가
  if (totals.pctAdaptive !== 0) {
    mods.adaptiveAd *= 1 + totals.pctAdaptive;
    mods.adaptiveAp *= 1 + totals.pctAdaptive;
  }
  return { mods, ...totals };
}

/** 라운드 시작 시 유닛 카운터에 합산 수치를 기록 (각 시스템이 읽음) */
export function writeTotalsToCounters(unit: RingUnitState, totals: AugmentTotals): void {
  unit.counters.dashCdrPct = totals.dashCdrPct;
  unit.counters.artCdrPct = totals.artCdrPct;
  unit.counters.autoDmgMult = totals.autoDmgMult;
  unit.counters.allDmgOutPct = totals.allDmgOutPct;
  unit.counters.scalePct = totals.scalePct;
}

/** 합산 수치에서 나오는 기본 훅 (가하는 피해 증가) */
export function createBaseAugmentListener(): HookListener {
  return {
    outgoingDamageMult(_ctx, source) {
      return 1 + (source.counters.allDmgOutPct ?? 0);
    },
  };
}

// =============================================================================
// 각인 · 성물 발동 효과 (훅 디스패처)
// 스탯만 주는 것(passive 수치)은 위 collectAugments가 처리하고, 여기서는 전투 중 발동하는 효과만 다룬다.
// 서기관의 축복(eng_e06)은 스크롤 가격이라 매치 진행(MatchDirector)이 처리한다.
// =============================================================================

const P = (id: string): Record<string, number | string | boolean> => ENGRAVINGS[id]?.params ?? RELICS[id]?.params ?? {};
const n = (id: string, key: string, fallback = 0): number => {
  const v = P(id)[key];
  return typeof v === 'number' ? v : fallback;
};

function hasAug(unit: RingUnitState, id: string): boolean {
  return unit.loadout.engravings.includes(id) || unit.loadout.armory.includes(id) || unit.loadout.mythicRelic === id;
}

/** 내부 쿨타임: 사용 가능하면 true를 돌려주고 쿨을 건다 */
function icdReady(ctx: SimContext, unit: RingUnitState, key: string, icdSec: number): boolean {
  const now = nowSec(ctx);
  if ((unit.counters[`icd_${key}`] ?? -1) > now) return false;
  unit.counters[`icd_${key}`] = now + icdSec;
  return true;
}

const ORB_SPEED_RAD = 3.2;
const ORB_HIT_R = 16;

export function createAugmentListener(): HookListener {
  const afterHit = (ctx: SimContext, s: RingUnitState, t: RingUnitState, kind: 'AUTO' | 'SKILL') => {
    const now = nowSec(ctx);
    // 선제 일격: 전투 첫 타격 고정 피해
    if (hasAug(s, 'eng_r05') && (s.counters.r05Pending ?? 0) > 0) {
      s.counters.r05Pending = 0;
      s.counters.r05Used = 1;
      dealDamage(ctx, s.slotId, t.slotId, n('eng_r05', 'baseTrueDmg') + n('eng_r05', 'perRoundTrueDmg') * ctx.state.round,
        { kind: 'AUGMENT', sourceId: 'eng_r05', damageType: 'TRUE', isCrit: false, isAoe: false });
    }
    // 유령 보행: 은신 후 첫 타격 침묵 + 추가 피해
    if (hasAug(s, 'eng_m10') && (s.counters.m10Ready ?? 0) > now) {
      s.counters.m10Ready = 0;
      applySpecs(ctx, s.slotId, t, [{ kind: 'SILENCE', durationSec: n('eng_m10', 'silenceSec', 1) }], s.x, s.y);
      dealDamage(ctx, s.slotId, t.slotId, n('eng_m10', 'bonusBase') + n('eng_m10', 'bonusAd') * s.stats.ad,
        { kind: 'AUGMENT', sourceId: 'eng_m10', damageType: 'PHYSICAL', isCrit: false, isAoe: false });
    }
    if (kind === 'SKILL') {
      // 서리 낙인: 둔화, 3회 적중 시 속박 + 마법 피해
      if (hasAug(s, 'eng_e04')) {
        applySpecs(ctx, s.slotId, t, [{ kind: 'SLOW', durationSec: n('eng_e04', 'slowSec'), magnitude: n('eng_e04', 'slowPct') }], s.x, s.y);
        const hits = (s.counters.e04Hits ?? 0) + 1;
        s.counters.e04Hits = hits;
        if (hits >= n('eng_e04', 'hitsToRoot', 3) && icdReady(ctx, s, 'e04', n('eng_e04', 'icdSec', 6))) {
          s.counters.e04Hits = 0;
          hitWithSkill(ctx, s, t, { kind: 'AUGMENT', sourceId: 'eng_e04', damage: n('eng_e04', 'popDmg'), damageType: 'MAGIC',
            applies: [{ kind: 'ROOT', durationSec: n('eng_e04', 'rootSec') }], isAoe: false, fromX: s.x, fromY: s.y });
        }
      }
      // 원소 공명(마법사 전용): 스킬 3회 적중마다 쿨이 더 긴 Q/E 초기화
      if (hasAug(s, 'eng_m12')) {
        const hits = (s.counters.m12Hits ?? 0) + 1;
        s.counters.m12Hits = hits;
        if (hits >= n('eng_m12', 'hitsToReset', 3) && icdReady(ctx, s, 'm12', n('eng_m12', 'icdSec', 8))) {
          s.counters.m12Hits = 0;
          const key = s.cooldowns.Q >= s.cooldowns.E ? 'Q' : 'E';
          s.cooldowns[key] = 0;
        }
      }
      // 서리 결정 반지
      if (hasAug(s, 'arm_07') && icdReady(ctx, s, 'arm07', n('arm_07', 'icdSec', 2))) {
        applySpecs(ctx, s.slotId, t, [{ kind: 'SLOW', durationSec: n('arm_07', 'slowSec'), magnitude: n('arm_07', 'slowPct') }], s.x, s.y);
      }
    }
  };

  return {
    onRoundStart(ctx, u) {
      if (hasAug(u, 'eng_r03')) addShield(u, n('eng_r03', 'startShield'), n('eng_r03', 'shieldSec'), 'eng_r03');
      if (hasAug(u, 'arm_01')) addShield(u, n('arm_01', 'startShield'), n('arm_01', 'shieldSec'), 'arm_01');
      if (hasAug(u, 'eng_m07')) {
        // 마력 방패 전환: 최대 HP 1, 기존 최대 HP 145% 영구 보호막
        const max = u.stats.maxHp * n('eng_m07', 'shieldRatioOfBaseHp', 1.45);
        u.counters.m07Max = max;
        u.stats = { ...u.stats, maxHp: 1 };
        u.hp = 1;
        addShield(u, max, 1e9, 'eng_m07');
      }
      if (hasAug(u, 'eng_r05')) u.counters.r05Used = 0;
      if (hasAug(u, 'myth_02')) u.counters.myth02Left = n('myth_02', 'perRound', 1);
      void ctx;
    },

    onTick(ctx, u, dt) {
      const now = nowSec(ctx);
      const opp = opponentOf(ctx, u.slotId);
      // 마력 방패 전환: 4초간 안 맞으면 초당 18% 재생
      if (hasAug(u, 'eng_m07')) {
        const sh = u.shields.find((x) => x.sourceId === 'eng_m07');
        const max = u.counters.m07Max ?? 0;
        if (now - (u.counters.lastHitAt ?? -99) >= n('eng_m07', 'regenDelaySec', 4)) {
          if (sh) sh.amount = Math.min(max, sh.amount + max * n('eng_m07', 'regenPctPerSec') * dt);
          else addShield(u, max * n('eng_m07', 'regenPctPerSec') * dt, 1e9, 'eng_m07');
        }
      }
      // 궤도 성광구: 회전 구체 접촉 피해 + 적 투사체 상쇄
      if (hasAug(u, 'eng_m06')) {
        const count = n('eng_m06', 'orbCount', 3);
        const r = n('eng_m06', 'orbitRadiusPx', 62);
        for (let i = 0; i < count; i++) {
          if ((u.counters[`orb${i}`] ?? 0) > now) continue;
          const a = now * ORB_SPEED_RAD + (i * Math.PI * 2) / count;
          const ox = u.x + Math.cos(a) * r;
          const oy = u.y + Math.sin(a) * r;
          let used = false;
          if (opp?.alive && dist(ox, oy, opp.x, opp.y) <= ORB_HIT_R + 13) {
            dealDamage(ctx, u.slotId, opp.slotId, n('eng_m06', 'baseDmg') + adaptiveValue(u, n('eng_m06', 'adaptiveRatio')),
              { kind: 'AUGMENT', sourceId: 'eng_m06', damageType: 'MAGIC', isCrit: false, isAoe: false });
            used = true;
          } else {
            const p = ctx.state.projectiles.find((x) => x.ownerSlot !== u.slotId && dist(ox, oy, x.x, x.y) <= ORB_HIT_R + x.radiusPx);
            if (p) {
              ctx.state.projectiles = ctx.state.projectiles.filter((x) => x !== p);
              used = true;
            }
          }
          if (used) u.counters[`orb${i}`] = now + n('eng_m06', 'respawnSec', 4);
        }
      }
      // 태양의 왕관: 주기적 화염 파동
      if (hasAug(u, 'myth_01') && icdReady(ctx, u, 'myth01', n('myth_01', 'intervalSec', 3))) {
        circleHit(ctx, u, 'myth_01', u.x, u.y, n('myth_01', 'radiusPx', 110),
          n('myth_01', 'baseDmg') + adaptiveValue(u, n('myth_01', 'adaptiveRatio')) + u.stats.maxHp * n('myth_01', 'maxHpRatio'),
          'MAGIC', [], 0, 'AUGMENT');
      }
      // 심연의 심장: 미뤄 둔 피해를 3초에 걸쳐 받음
      const pool = u.counters.deferPool ?? 0;
      if (pool > 0) {
        const take = Math.min(pool, (u.counters.deferRate ?? 0) * dt);
        u.counters.deferPool = pool - take;
        dealDamage(ctx, -1, u.slotId, take, { kind: 'AUGMENT', sourceId: 'myth_04_defer', damageType: 'TRUE', isCrit: false, isAoe: false });
      }
    },

    outgoingDamageMult(ctx, s, t, info) {
      if (!t || (info.kind !== 'AUTO' && info.kind !== 'SKILL')) return 1;
      let m = 1;
      // 거인 사냥꾼
      if (hasAug(s, 'eng_e05') && t.stats.maxHp > s.stats.maxHp) {
        m *= 1 + Math.min(n('eng_e05', 'maxBonusPct'), ((t.stats.maxHp - s.stats.maxHp) / 100) * n('eng_e05', 'pctPer100Hp'));
      }
      // 피의 서약
      if (info.kind === 'SKILL' && hasAug(s, 'eng_e10')) m *= 1 + n('eng_e10', 'skillDmgBonusPct');
      // 처형자의 도끼
      if (hasAug(s, 'arm_05') && t.hp <= t.stats.maxHp * n('arm_05', 'executeHpPct')) m *= 1 + n('arm_05', 'bonusDmgPct');
      // 광란의 피바람: 잃은 HP 10%당 피해 증가
      if (hasAug(s, 'eng_m08')) m *= 1 + Math.floor((1 - s.hp / s.stats.maxHp) * 10) * n('eng_m08', 'dmgPer10Missing');
      // 매의 눈(궁수 전용): 집중 사격 최대 중첩일 때 평타 강화
      if (info.kind === 'AUTO' && hasAug(s, 'eng_m13') && (s.counters.focusStacks ?? 0) >= 5 && (s.counters.focusUntil ?? 0) > nowSec(ctx)) {
        m *= 1 + n('eng_m13', 'fullStackAutoDmgPct');
      }
      void ctx;
      return m;
    },

    incomingDamageMult(ctx, t, info) {
      let m = 1;
      if (hasAug(t, 'eng_m08')) m *= 1 - Math.floor((1 - t.hp / t.stats.maxHp) * 10) * n('eng_m08', 'drPer10Missing');
      if (hasAug(t, 'myth_04') && info.sourceId !== 'myth_04_defer') m *= 1 - n('myth_04', 'deferPct');
      if (hasAug(t, 'eng_m11') && (t.counters.m11Until ?? 0) > nowSec(ctx)) m *= 1 - n('eng_m11', 'damageReductionPct');
      return Math.max(0.1, m);
    },

    forceCrit(_ctx, s, _t, info) {
      if (info.kind !== 'AUTO' && info.kind !== 'SKILL') return false;
      if (hasAug(s, 'eng_r05') && !(s.counters.r05Used ?? 0)) {
        s.counters.r05Pending = 1;
        return true;
      }
      return false;
    },

    bonusAtkSpdPct(ctx, u) {
      return hasAug(u, 'myth_05') && (u.counters.myth05Until ?? 0) > nowSec(ctx) ? n('myth_05', 'atkSpdPct') : 0;
    },

    bonusMoveSpdPct(ctx, u) {
      return (u.counters.r09HasteUntil ?? 0) > nowSec(ctx) ? n('eng_r09', 'hastePct') : 0;
    },

    onAutoHit(ctx, s, t) {
      // 맹독 송곳니: 5중첩 폭발
      if (hasAug(s, 'eng_e02')) {
        const stacks = (t.counters[`poison${s.slotId}`] ?? 0) + 1;
        if (stacks >= n('eng_e02', 'stacksToPop', 5)) {
          t.counters[`poison${s.slotId}`] = 0;
          dealDamage(ctx, s.slotId, t.slotId, n('eng_e02', 'popBaseTrue') + t.stats.maxHp * n('eng_e02', 'popMaxHpPct'),
            { kind: 'AUGMENT', sourceId: 'eng_e02', damageType: 'TRUE', isCrit: false, isAoe: false });
        } else {
          t.counters[`poison${s.slotId}`] = stacks;
        }
      }
      // 마검 연계: 스킬 후 다음 평타 2연타
      if (hasAug(s, 'eng_e03') && (s.counters.e03Ready ?? 0) > 0) {
        s.counters.e03Ready = 0;
        const aa = JOBS[s.jobId].autoAttack;
        dealDamage(ctx, s.slotId, t.slotId, rawDamage(s, { base: aa.baseDamage, adRatio: aa.adRatio, apRatio: aa.apRatio }) * n('eng_e03', 'secondHitMult'),
          { kind: 'AUGMENT', sourceId: 'eng_e03', damageType: aa.damageType, isCrit: false, isAoe: false });
      }
      // 폭풍 군주의 창: 평타 3번마다 번개
      if (hasAug(s, 'myth_03')) {
        const c = (s.counters.myth03Count ?? 0) + 1;
        s.counters.myth03Count = c % n('myth_03', 'everyNthHit', 3);
        if (c >= n('myth_03', 'everyNthHit', 3)) {
          const dmg = n('myth_03', 'baseDmg') + adaptiveValue(s, n('myth_03', 'adaptiveRatio'));
          dealDamage(ctx, s.slotId, t.slotId, dmg, { kind: 'AUGMENT', sourceId: 'myth_03', damageType: 'MAGIC', isCrit: false, isAoe: false });
          damageMinionsInRadius(ctx, s.slotId, t.x, t.y, n('myth_03', 'chainRangePx', 140), dmg);
        }
      }
      afterHit(ctx, s, t, 'AUTO');
    },

    onSkillHit(ctx, s, t, _dealt, skillId) {
      // 철벽 돌진(전사 전용): 방패 돌격 적중 후 받는 피해 감소
      if (skillId === 'vanguard_q' && hasAug(s, 'eng_m11')) s.counters.m11Until = nowSec(ctx) + n('eng_m11', 'durationSec', 2);
      afterHit(ctx, s, t, 'SKILL');
    },

    onSkillCast(ctx, u, key) {
      // 마검 연계 준비
      if (hasAug(u, 'eng_e03') && icdReady(ctx, u, 'e03', n('eng_e03', 'icdSec', 2.5))) u.counters.e03Ready = 1;
      // 피의 서약: 현재 HP 5% 소모
      if (hasAug(u, 'eng_e10')) u.hp = Math.max(1, u.hp * (1 - n('eng_e10', 'selfHpCostPct')));
      // 대마법사의 축복: Q/E 사용 시 다른 일반 스킬 쿨 감소
      if (hasAug(u, 'eng_m02') && (key === 'Q' || key === 'E') && icdReady(ctx, u, 'm02', n('eng_m02', 'icdSec', 0.6))) {
        const other = key === 'Q' ? 'E' : 'Q';
        u.cooldowns[other] = Math.max(0, u.cooldowns[other] - n('eng_m02', 'flatCdRefundSec'));
      }
    },

    onCrit(ctx, s, t) {
      // 연쇄 번개
      if (hasAug(s, 'eng_e01') && icdReady(ctx, s, 'e01', n('eng_e01', 'icdSec', 1.2))) {
        dealDamage(ctx, s.slotId, t.slotId, n('eng_e01', 'baseDmg') + adaptiveValue(s, n('eng_e01', 'adaptiveRatio')),
          { kind: 'AUGMENT', sourceId: 'eng_e01', damageType: 'MAGIC', isCrit: false, isAoe: false });
      }
      // 광란의 피바람: 치명타 시 출혈 파동
      if (hasAug(s, 'eng_m08') && icdReady(ctx, s, 'm08', n('eng_m08', 'icdSec', 1))) {
        circleHit(ctx, s, 'eng_m08', s.x, s.y, 120, n('eng_m08', 'bleedAdRatio') * s.stats.ad, 'PHYSICAL', [], 0, 'AUGMENT');
      }
    },

    onDash(ctx, u, fromX, fromY) {
      const now = nowSec(ctx);
      const toX = u.dash?.toX ?? u.x;
      const toY = u.dash?.toY ?? u.y;
      // 발화 걸음: 대쉬 경로에 불장판
      if (hasAug(u, 'eng_r08') && icdReady(ctx, u, 'r08', n('eng_r08', 'icdSec', 3))) {
        const tick = 0.5;
        ctx.state.areas.push({
          id: nextId(ctx), ownerSlot: u.slotId, sourceId: 'eng_r08', x: (fromX + toX) / 2, y: (fromY + toY) / 2,
          radiusPx: Math.max(40, dist(fromX, fromY, toX, toY) / 2), delaySec: 0, remainingSec: n('eng_r08', 'durationSec', 2.5),
          tickSec: tick, tickTimerSec: 0, isTrap: false,
          damage: (n('eng_r08', 'dpsBase') + adaptiveValue(u, n('eng_r08', 'dpsAdaptiveRatio'))) * tick, damageType: 'MAGIC',
          applies: [], endApplies: [], endDamage: 0,
        });
      }
      // 그림자 잔상: 출발지 잔상이 0.8초 뒤 폭발
      if (hasAug(u, 'eng_e08')) {
        pushTimer(ctx, { kind: 'AFTERIMAGE_BLAST', atTick: ctx.state.tick + Math.round(n('eng_e08', 'delaySec', 0.8) * SIM.TICK_RATE),
          ownerSlot: u.slotId, targetSlot: -1, x: fromX, y: fromY, value: n('eng_e08', 'baseDmg') + n('eng_e08', 'adRatio') * u.stats.ad, sourceId: 'eng_e08' });
      }
      // 유령 보행: 대쉬 시 은신, 다음 타격 강화
      if (hasAug(u, 'eng_m10')) {
        const sec = n('eng_m10', 'stealthSec', 1.2);
        applyStatus(u.status, { kind: 'STEALTH', durationSec: sec }, { nowSec: now, tenacity: 0, sourceSlot: u.slotId });
        u.counters.m10Ready = now + sec + 1.5;
      }
      // 별빛 날개: 대쉬 후 공속
      if (hasAug(u, 'myth_05')) u.counters.myth05Until = now + n('myth_05', 'buffSec', 1.5);
    },

    onArtCast(ctx, u, fromX, fromY) {
      // 차원 폭발: 출발지 · 도착지 폭발 + 둔화
      if (hasAug(u, 'eng_e07')) {
        const dmg = n('eng_e07', 'baseDmg') + adaptiveValue(u, n('eng_e07', 'adaptiveRatio'));
        const slow = [{ kind: 'SLOW' as const, durationSec: n('eng_e07', 'slowSec'), magnitude: n('eng_e07', 'slowPct') }];
        circleHit(ctx, u, 'eng_e07', fromX, fromY, n('eng_e07', 'radiusPx', 90), dmg, 'MAGIC', slow, 0, 'AUGMENT');
        if (dist(fromX, fromY, u.x, u.y) > 20) circleHit(ctx, u, 'eng_e07', u.x, u.y, n('eng_e07', 'radiusPx', 90), dmg, 'MAGIC', slow, 0, 'AUGMENT');
      }
      // 비술사의 부적: 비술 후 이속
      if (hasAug(u, 'arm_10')) {
        applyStatus(u.status, { kind: 'HASTE', durationSec: n('arm_10', 'hasteSec', 2), magnitude: n('arm_10', 'hastePct') }, { nowSec: nowSec(ctx), tenacity: 0, sourceSlot: u.slotId });
      }
    },

    onTakeDamage(ctx, t, sourceSlot, dealt, info) {
      t.counters.lastHitAt = nowSec(ctx);
      // 심연의 심장: 받은 피해 일부를 3초에 걸쳐 나눠 받음
      if (hasAug(t, 'myth_04') && info.sourceId !== 'myth_04_defer' && info.kind !== 'HAZARD') {
        const deferPct = n('myth_04', 'deferPct');
        const deferred = (dealt / Math.max(0.01, 1 - deferPct)) * deferPct;
        t.counters.deferPool = (t.counters.deferPool ?? 0) + deferred;
        t.counters.deferRate = (t.counters.deferPool ?? 0) / n('myth_04', 'deferSec', 3);
      }
      // 강철 가시: 근접 평타에 반사
      const src = ctx.state.units[sourceSlot];
      if (hasAug(t, 'eng_r10') && src && info.kind === 'AUTO' && JOBS[src.jobId].autoAttack.kind === 'MELEE_ARC' &&
          icdReady(ctx, t, 'r10', n('eng_r10', 'icdSec', 0.5))) {
        dealDamage(ctx, t.slotId, src.slotId, n('eng_r10', 'reflectBase') + n('eng_r10', 'reflectArmorRatio') * t.stats.armor,
          { kind: 'REFLECT', sourceId: 'eng_r10', damageType: 'MAGIC', isCrit: false, isAoe: false });
      }
    },

    onFatalDamage(ctx, u) {
      // 시간의 모래시계: 라운드당 1번 정지 후 HP 30%로 깨어남
      if (hasAug(u, 'myth_02') && (u.counters.myth02Left ?? 0) > 0) {
        u.counters.myth02Left = (u.counters.myth02Left ?? 1) - 1;
        u.hp = u.stats.maxHp * n('myth_02', 'reviveHpPct', 0.3);
        const sec = n('myth_02', 'stasisSec', 1.5);
        const now = nowSec(ctx);
        u.status.list = u.status.list.filter((s) => s.kind === 'SHIELD');
        u.status.list.push({ kind: 'STUN', remainingSec: sec, magnitude: 0, sourceSlot: u.slotId });
        applyStatus(u.status, { kind: 'INVULNERABLE', durationSec: sec }, { nowSec: now, tenacity: 0, sourceSlot: u.slotId });
        return true;
      }
      return false;
    },

    onKillOrCrystal(ctx, u) {
      // 마력 수확자
      if (hasAug(u, 'eng_r09')) {
        u.counters.goldEarned = (u.counters.goldEarned ?? 0) + n('eng_r09', 'gold');
        healUnit(ctx, u, u.stats.maxHp * n('eng_r09', 'healPct'));
        u.counters.r09HasteUntil = nowSec(ctx) + n('eng_r09', 'hasteSec', 3);
      }
    },
  };
}

/** 그림자 잔상 폭발 */
export function handleAugmentTimer(ctx: SimContext, t: RingTimer): boolean {
  if (t.kind !== 'AFTERIMAGE_BLAST') return false;
  const owner = ctx.state.units[t.ownerSlot];
  if (owner?.alive) circleHit(ctx, owner, 'eng_e08', t.x, t.y, n('eng_e08', 'radiusPx', 85), t.value, 'PHYSICAL', [], 0, 'AUGMENT');
  return true;
}

/** 부메랑 궤적: 스킬 투사체가 끝나면 시전자에게 되돌아오며 경로의 적에게 다시 피해 (1회) */
export function onAugmentProjectileEnd(ctx: SimContext, p: RingProjectile): void {
  if (p.kind !== 'SKILL' || p.sourceId.endsWith(':return')) return;
  const owner = ctx.state.units[p.ownerSlot];
  if (!owner?.alive || !hasAug(owner, 'eng_e09')) return;
  const back = Math.atan2(owner.y - p.y, owner.x - p.x);
  const range = dist(p.x, p.y, owner.x, owner.y);
  if (range < 40) return;
  // 이미 맞은 적은 되돌아올 때 한 번 더 맞을 수 있게 hitSlots를 비운 새 투사체 (관통)
  spawnSkillProjectile(ctx, owner, `${p.sourceId}:return`, p.x - Math.cos(back) * 13, p.y - Math.sin(back) * 13, back,
    p.speedPx, p.radiusPx, range, p.damage * n('eng_e09', 'returnDmgMult', 0.75), p.damageType, true, []);
}
