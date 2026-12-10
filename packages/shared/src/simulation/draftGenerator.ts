import { JobId, MATCH_RULES } from '../data/constants';
import { EngravingDef, EngravingTier, ENGRAVINGS } from '../data/engravings';
import { JOBS, SKILL_TAG_LABELS } from '../data/jobs';
import { getRelicsByKind, RelicKind } from '../data/relics';
import { getScrollsByTier, rollScrollTier, SCROLL_TIER_LABELS, ScrollTier } from '../data/scrolls';
import { chance, nextFloat, RngState, shuffled } from '../domain/rng';
import type { DraftKind, DraftOffer, DraftOption } from './matchDirector';

// =============================================================================
// 드래프트(3지선다) 생성 (가이드 3장 A)
//   라운드 일정: R1 · R3 · R6 · R7+ 각인 / R2 · R4 무구 상자 / R5 신화 성물함 / 정비 중 언제든 스크롤
//   (신화 성물은 가이드의 R6에서 R5로 당김 — R6까지 남는 인원이 적어 콘텐츠를 못 보는 사람이 많았음)
//   각인: 방 전체 같은 등급, 10% 확률로 신화 각인 공명(전원 신화)
//         태그 매칭: 3장 중 2장 이상은 직업 태그와 맞는 각인(COMMON 포함)
//   스크롤: 등급 뽑기(성광 5회 천장 · 서기관 보정) 후 그 등급 3장
// =============================================================================

export const DRAFT_OPTION_COUNT = 3;

/** 라운드에 받는 드래프트 종류 (없으면 null) */
export function draftKindForRound(round: number): Exclude<DraftKind, 'SCROLL'> | null {
  if (round === 2 || round === 4) return 'ARMORY';
  if (round === 5) return 'MYTHIC_RELIC';
  if (round === 1 || round === 3 || round >= 6) return 'ENGRAVING';
  return null;
}

/** 라운드 기본 각인 등급 [초안]: R1 희귀 · R3 영웅 · R6 신화 · R7+ 가중 랜덤 */
export function rollEngravingTier(rng: RngState, round: number): { tier: EngravingTier; resonance: boolean } {
  if (chance(rng, MATCH_RULES.MYTHIC_RESONANCE_CHANCE)) return { tier: 'MYTHIC', resonance: true };
  if (round <= 1) return { tier: 'RARE', resonance: false };
  if (round <= 3) return { tier: 'EPIC', resonance: false };
  if (round <= 6) return { tier: 'MYTHIC', resonance: false };
  const r = nextFloat(rng);
  return { tier: r < 0.3 ? 'RARE' : r < 0.75 ? 'EPIC' : 'MYTHIC', resonance: false };
}

export interface EngravingDraftInput {
  jobId: JobId;
  tier: EngravingTier;
  /** 성소 · 숙련도로 해금한 각인 */
  unlockedEngravings: readonly string[];
  /** 이미 가진 각인 (중복 제외) */
  owned: readonly string[];
  /** 리롤이면 방금 보여준 카드는 되도록 제외 */
  exclude?: readonly string[];
}

function engravingAvailable(e: EngravingDef, input: EngravingDraftInput): boolean {
  if (input.owned.includes(e.id)) return false;
  if (e.requiredJob && e.requiredJob !== input.jobId) return false;
  return e.unlockedByDefault || input.unlockedEngravings.includes(e.id);
}

function matchesJob(e: EngravingDef, jobId: JobId): boolean {
  const tags = JOBS[jobId].tags;
  return e.tags.some((t) => t === 'COMMON' || tags.includes(t));
}

function engravingOption(e: EngravingDef, jobId: JobId): DraftOption {
  const jobTag = e.tags.find((t) => t !== 'COMMON' && JOBS[jobId].tags.includes(t));
  return {
    id: e.id, name: e.name, desc: e.desc, tier: e.tier,
    ...(jobTag ? { tagLabel: SKILL_TAG_LABELS[jobTag] } : e.tags.includes('COMMON') ? { tagLabel: SKILL_TAG_LABELS.COMMON } : {}),
  };
}

/** 각인 3지선다: 직업 태그 일치 2장 이상 보장 */
export function generateEngravingDraft(rng: RngState, input: EngravingDraftInput): DraftOffer {
  const pool = Object.values(ENGRAVINGS).filter((e) => e.tier === input.tier && engravingAvailable(e, input));
  const fresh = pool.filter((e) => !(input.exclude ?? []).includes(e.id));
  const source = fresh.length >= DRAFT_OPTION_COUNT ? fresh : pool;

  const matching = shuffled(rng, source.filter((e) => matchesJob(e, input.jobId)));
  const others = shuffled(rng, source.filter((e) => !matchesJob(e, input.jobId)));

  const picked: EngravingDef[] = matching.slice(0, 2);
  const rest = shuffled(rng, [...matching.slice(2), ...others]);
  for (const e of rest) {
    if (picked.length >= DRAFT_OPTION_COUNT) break;
    picked.push(e);
  }
  return { kind: 'ENGRAVING', options: shuffled(rng, picked).map((e) => engravingOption(e, input.jobId)), rerolls: 0 };
}

const RELIC_TIER_LABEL: Record<RelicKind, { tier: string; tag: string }> = {
  ARMORY: { tier: 'GOLD', tag: '무구' },
  MYTHIC_RELIC: { tier: 'PRISMATIC', tag: '신화 성물' },
};

/** 무구 상자 · 신화 성물함 3지선다 */
export function generateRelicDraft(rng: RngState, kind: RelicKind, owned: readonly string[], exclude: readonly string[] = []): DraftOffer {
  const pool = getRelicsByKind(kind).filter((r) => !owned.includes(r.id));
  const fresh = pool.filter((r) => !exclude.includes(r.id));
  const source = fresh.length >= DRAFT_OPTION_COUNT ? fresh : pool;
  const label = RELIC_TIER_LABEL[kind];
  return {
    kind: kind === 'ARMORY' ? 'ARMORY' : 'MYTHIC_RELIC',
    options: shuffled(rng, source).slice(0, DRAFT_OPTION_COUNT).map((r) => ({ id: r.id, name: r.name, desc: r.desc, tier: label.tier, tagLabel: label.tag })),
    rerolls: 0,
  };
}

/** 스크롤 3지선다 (등급 뽑기 포함). 성광이 나오면 천장 카운트 초기화 */
export function generateScrollDraft(
  rng: RngState, pityCount: number, luckBonus: number, forcedTier?: ScrollTier
): { offer: DraftOffer; tier: ScrollTier; nextPity: number } {
  const tier = forcedTier ?? rollScrollTier(nextFloat(rng), pityCount, luckBonus);
  const options = shuffled(rng, getScrollsByTier(tier)).slice(0, DRAFT_OPTION_COUNT)
    .map((s) => ({ id: s.id, name: s.name, desc: s.desc, tier, tagLabel: SCROLL_TIER_LABELS[tier] }));
  return { offer: { kind: 'SCROLL', options, rerolls: 0 }, tier, nextPity: tier === 'PRISMATIC' ? 0 : pityCount + 1 };
}
