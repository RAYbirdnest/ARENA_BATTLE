import { describe, expect, it } from 'vitest';
import { MATCH_RULES, SIM } from '../src/data/constants';
import { JOB_IDS, SKILL_TAGS } from '../src/data/jobs';
import { getJobSkills, REBIRTH_PASSIVES, SKILLS, SKILL_SLOTS } from '../src/data/skills';
import { ARCANE_ARTS, ArcaneArtId, ART_UNLOCK_COST, DEFAULT_ART_IDS } from '../src/data/arcaneArts';
import { ARENAS, ARENA_IDS, getArenaForRound, Point } from '../src/data/arenas';
import { getScrollsByTier, rollScrollTier, SCROLL_TIER_WEIGHTS } from '../src/data/scrolls';
import { getRelicsByKind, RELICS } from '../src/data/relics';
import { ENGRAVINGS } from '../src/data/engravings';
import { isRebirthJob } from '../src/data/jobs';

const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

describe('스킬', () => {
  it('모든 직업이 Q · E · R을 하나씩 가지고, ID는 직업_슬롯 규칙', () => {
    for (const job of JOB_IDS) {
      const set = getJobSkills(job);
      for (const slot of SKILL_SLOTS) {
        expect(set[slot].jobId).toBe(job);
        expect(set[slot].id).toBe(`${job}_${slot.toLowerCase()}`);
      }
    }
    expect(Object.keys(SKILLS)).toHaveLength(JOB_IDS.length * 3);
  });

  it('궁극기(R) 쿨타임이 Q · E보다 길다', () => {
    for (const job of JOB_IDS) {
      const s = getJobSkills(job);
      expect(s.R.cooldownSec).toBeGreaterThan(s.E.cooldownSec);
      expect(s.E.cooldownSec).toBeGreaterThanOrEqual(s.Q.cooldownSec);
    }
  });

  it('조준형 스킬은 사거리가 있고, 상태이상 지속시간은 양수', () => {
    for (const s of Object.values(SKILLS)) {
      if (s.aim !== 'SELF') expect(s.rangePx, s.id).toBeGreaterThan(0);
      for (const a of [...s.applies, ...(s.selfApplies ?? [])]) expect(a.durationSec, s.id).toBeGreaterThan(0);
      for (const t of s.tags) expect(SKILL_TAGS).toContain(t);
    }
  });

  it('환생 직업 스킬만 전용 기믹(mechanic)을 가지고, 환생 직업마다 패시브가 있다', () => {
    for (const s of Object.values(SKILLS)) {
      expect(Boolean(s.mechanic), s.id).toBe(isRebirthJob(s.jobId));
    }
    for (const job of JOB_IDS.filter(isRebirthJob)) {
      expect(REBIRTH_PASSIVES[job as keyof typeof REBIRTH_PASSIVES].jobId).toBe(job);
    }
  });

  it('망령 군단장(eng_m09) 해골 상한이 기본 해골 상한보다 크다', () => {
    const q = getJobSkills('necromancer').Q;
    const base = q.mechanic?.kind === 'SKELETON_SUMMON' ? q.mechanic.maxSkeletons : 0;
    expect(Number(ENGRAVINGS.eng_m09?.params.maxSkeletons)).toBeGreaterThan(base);
  });
});

describe('고유 비술', () => {
  const all = Object.values(ARCANE_ARTS);

  it('7종: 기본 4종(무료) + 해금 3종(450)', () => {
    expect(all).toHaveLength(7);
    expect([...DEFAULT_ART_IDS].sort()).toEqual(['aegis_ward', 'blink', 'flame_brand', 'purify']);
    for (const a of all) expect(a.soulStoneCost).toBe(a.unlockedByDefault ? 0 : ART_UNLOCK_COST);
    expect(ART_UNLOCK_COST).toBe(450); // Firestore 규칙 ART_COST와 같아야 함
  });

  it('키 = id', () => {
    for (const [k, a] of Object.entries(ARCANE_ARTS)) expect(a.id).toBe(k as ArcaneArtId);
  });
});

describe('결투 결계', () => {
  it('R1은 성소 안뜰, 이후 4종 순환', () => {
    expect(getArenaForRound(1).id).toBe('sanctuary_courtyard');
    const seen = new Set([2, 3, 4, 5].map((r) => getArenaForRound(r).id));
    expect(seen.size).toBe(4);
  });

  it('모든 지형이 결계 안에 있고, 시작 위치 · 마나의 샘 위치가 석주 · 용암과 겹치지 않는다', () => {
    for (const id of ARENA_IDS) {
      const a = ARENAS[id];
      const solids = [...a.pillars, ...a.lavaPools];
      for (const o of [...a.pillars, ...a.bushes, ...a.lavaPools]) {
        expect(Math.hypot(o.x, o.y) + o.radiusPx, id).toBeLessThanOrEqual(a.radiusPx);
      }
      for (const p of a.portals) {
        expect(Math.hypot(p.a.x, p.a.y) + p.radiusPx).toBeLessThanOrEqual(a.radiusPx);
        expect(Math.hypot(p.b.x, p.b.y) + p.radiusPx).toBeLessThanOrEqual(a.radiusPx);
      }
      for (const spot of [...a.spawns, ...a.crystalSpawns]) {
        for (const o of solids) expect(dist(spot, o), id).toBeGreaterThan(o.radiusPx + SIM.UNIT_RADIUS_PX);
      }
    }
  });

  it('지형 5종이 모두 어딘가에 쓰인다', () => {
    const all = ARENA_IDS.map((id) => ARENAS[id]);
    expect(all.some((a) => a.pillars.length > 0)).toBe(true);
    expect(all.some((a) => a.bushes.length > 0)).toBe(true);
    expect(all.some((a) => a.portals.length > 0)).toBe(true);
    expect(all.some((a) => a.windLanes.length > 0)).toBe(true);
    expect(all.some((a) => a.lavaPools.length > 0)).toBe(true);
  });
});

describe('스크롤', () => {
  it('등급 확률 합은 1, 등급마다 고를 스크롤이 3장 이상', () => {
    const sum = Object.values(SCROLL_TIER_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1);
    for (const t of ['SILVER', 'GOLD', 'PRISMATIC'] as const) expect(getScrollsByTier(t).length).toBeGreaterThanOrEqual(3);
  });

  it('성광 없이 4번 샀으면 5번째는 성광 확정', () => {
    expect(rollScrollTier(0.99, 3)).toBe('SILVER');
    expect(rollScrollTier(0.99, MATCH_RULES.SCROLL_PITY_THRESHOLD - 1)).toBe('PRISMATIC');
  });

  it('서기관의 축복(+10%)이면 황금 · 성광이 더 잘 나온다', () => {
    expect(rollScrollTier(0.4, 0)).toBe('SILVER');
    expect(rollScrollTier(0.4, 0, 0.1)).toBe('GOLD');
    expect(rollScrollTier(0.085, 0)).toBe('GOLD');
    expect(rollScrollTier(0.085, 0, 0.1)).toBe('PRISMATIC');
  });
});

describe('무구 · 신화 성물', () => {
  it('무구 10종 · 신화 성물 5종, ID 접두사 규칙', () => {
    expect(getRelicsByKind('ARMORY')).toHaveLength(10);
    expect(getRelicsByKind('MYTHIC_RELIC')).toHaveLength(5);
    for (const [k, r] of Object.entries(RELICS)) {
      expect(r.id).toBe(k);
      expect(r.id).toMatch(r.kind === 'ARMORY' ? /^arm_[0-9]+$/ : /^myth_[0-9]+$/);
    }
  });

  it('슬롯 규칙 (무구 2칸 · 신화 성물 1칸)', () => {
    expect(MATCH_RULES.MAX_ARMORY_SLOTS).toBe(2);
    expect(MATCH_RULES.MAX_MYTHIC_RELIC_SLOTS).toBe(1);
  });

  it('발동 효과가 있는 성물은 훅이 있다', () => {
    for (const r of Object.values(RELICS)) {
      if (Object.keys(r.params).length > 0) expect(r.hooks.length, r.id).toBeGreaterThan(0);
    }
  });
});
