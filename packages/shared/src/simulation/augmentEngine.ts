import { ENGRAVINGS } from '../data/engravings';
import { RELICS } from '../data/relics';
import { SCROLLS } from '../data/scrolls';
import { combineModifiers, createEmptyModifiers, StatModifiers } from '../domain/statCalculator';
import { RingUnitState } from '../domain/ringState';
import { HookListener } from './simContext';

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
