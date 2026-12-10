// =============================================================================
// 드래프트 추천 [초안]
//   - 카드마다 점수를 매겨 가장 높은 1장에 recommended 표시 + 짧은 이유
//   - 점수: 직업 전용 > 직업 태그 일치 > 지금 빌드와 태그 시너지 > 등급, 스탯은 직업 성향 가중치
//   - 봇도 같은 함수로 고른다 (사람에게 보이는 추천 = 봇의 선택 기준)
// =============================================================================

import { ENGRAVINGS } from '../data/engravings';
import { RELICS } from '../data/relics';
import { SCROLLS } from '../data/scrolls';
import { JOBS, SkillTag } from '../data/jobs';
import { JobId } from '../data/constants';
import type { StatModifiers } from '../domain/statCalculator';
import type { DraftKind, DraftOffer, DraftOption } from './matchDirector';

export interface DraftBuildContext {
  jobId: JobId;
  engravings: readonly string[];
  armory: readonly string[];
  mythicRelic: string | null;
}

type StatKey = keyof StatModifiers;
type Role = 'MELEE' | 'RANGED_AD' | 'AP';

/** 직업 성향별 스탯 가중치 (없는 키는 1) */
const STAT_PREF: Record<Role, Partial<Record<StatKey, number>>> = {
  MELEE:     { flatHp: 1.6, pctHp: 1.6, flatArmor: 1.4, flatMr: 1.4, omnivamp: 1.5, tenacity: 1.3, adaptiveAd: 1.2, flatAd: 1.2, flatAp: 0.2, pctAp: 0.2, critChance: 0.9 },
  RANGED_AD: { pctAtkSpd: 1.7, critChance: 1.5, bonusCritMult: 1.4, penPct: 1.3, adaptiveAd: 1.2, flatAd: 1.3, pctMoveSpd: 1.2, flatAp: 0.2, pctAp: 0.2, tenacity: 0.8 },
  AP:        { haste: 1.7, adaptiveAp: 1.3, flatAp: 1.5, pctAp: 1.5, penPct: 1.3, pctMoveSpd: 1.1, flatAd: 0.2, pctAtkSpd: 0.5, critChance: 0.4, bonusCritMult: 0.4 },
};

function roleOf(jobId: JobId): Role {
  const job = JOBS[jobId];
  if (job.baseStats.ap > job.baseStats.ad) return 'AP';
  return job.autoAttack.kind === 'MELEE_ARC' ? 'MELEE' : 'RANGED_AD';
}

function buildTags(ctx: DraftBuildContext): SkillTag[] {
  const out: SkillTag[] = [];
  for (const id of ctx.engravings) out.push(...(ENGRAVINGS[id]?.tags ?? []));
  for (const id of [...ctx.armory, ...(ctx.mythicRelic ? [ctx.mythicRelic] : [])]) out.push(...(RELICS[id]?.tags ?? []));
  return out.filter((t) => t !== 'COMMON');
}

function statScore(stats: Partial<StatModifiers>, role: Role): number {
  let s = 0;
  for (const [k, v] of Object.entries(stats)) {
    if (typeof v !== 'number' || v === 0 || k === 'atkSpdMult' || k === 'maxAtkSpdCap') continue;
    s += STAT_PREF[role][k as StatKey] ?? 1;
  }
  return s;
}

export interface DraftScore {
  score: number;
  /** 추천 이유 (UI 표시) */
  reason: string;
}

export function scoreDraftOption(kind: DraftKind, id: string, ctx: DraftBuildContext): DraftScore {
  const jobTags = JOBS[ctx.jobId].tags;
  const owned = buildTags(ctx);
  const role = roleOf(ctx.jobId);

  const tagParts = (tags: readonly SkillTag[]) => {
    const specific = tags.filter((t) => t !== 'COMMON');
    const jobHits = specific.filter((t) => jobTags.includes(t)).length;
    const synergy = specific.filter((t) => owned.includes(t)).length;
    return { jobHits, synergy, common: tags.includes('COMMON') };
  };

  if (kind === 'ENGRAVING') {
    const e = ENGRAVINGS[id];
    if (!e) return { score: -1, reason: '' };
    if (e.requiredJob === ctx.jobId) return { score: 100, reason: '직업 전용 각인' };
    const t = tagParts(e.tags);
    const tierBonus = e.tier === 'MYTHIC' ? 6 : e.tier === 'EPIC' ? 3 : 0;
    const score = t.jobHits * 10 + t.synergy * 4 + (t.common ? 5 : 0) + tierBonus;
    const reason = t.synergy >= 2 ? '지금 빌드와 시너지' : t.jobHits > 0 ? '직업과 잘 맞음' : t.common ? '어느 직업이나 무난' : '';
    return { score, reason };
  }

  if (kind === 'ARMORY' || kind === 'MYTHIC_RELIC') {
    const r = RELICS[id];
    if (!r) return { score: -1, reason: '' };
    const t = tagParts(r.tags);
    const stat = statScore(r.stats, role);
    const score = t.jobHits * 8 + t.synergy * 4 + stat * 3 + (r.hooks.length > 0 ? 2 : 0);
    const reason = t.synergy >= 2 ? '지금 빌드와 시너지' : t.jobHits > 0 ? '직업과 잘 맞음' : stat >= 3 ? '직업에 맞는 스탯' : '';
    return { score, reason };
  }

  // SCROLL: 스탯만 있음
  const s = SCROLLS[id];
  if (!s) return { score: -1, reason: '' };
  const stat = statScore(s.stats, role);
  return { score: stat, reason: stat >= 1.3 ? '직업에 맞는 스탯' : '' };
}

/** 가장 점수가 높은 카드 번호 (동점이면 앞 카드) */
export function recommendDraftIndex(offer: Pick<DraftOffer, 'kind' | 'options'>, ctx: DraftBuildContext): number {
  let best = 0;
  let bestScore = -Infinity;
  offer.options.forEach((o, i) => {
    const { score } = scoreDraftOption(offer.kind, o.id, ctx);
    if (score > bestScore) { best = i; bestScore = score; }
  });
  return best;
}

/** 추천 카드 1장에 recommended · recommendReason을 붙인 새 드래프트 */
export function withRecommendation<T extends Pick<DraftOffer, 'kind' | 'options'>>(offer: T, ctx: DraftBuildContext): T {
  const idx = recommendDraftIndex(offer, ctx);
  const options: DraftOption[] = offer.options.map((o, i) => {
    const { recommended: _r, recommendReason: _rr, ...rest } = o;
    if (i !== idx) return rest;
    const { reason } = scoreDraftOption(offer.kind, o.id, ctx);
    return { ...rest, recommended: true, ...(reason ? { recommendReason: reason } : {}) };
  });
  return { ...offer, options };
}
