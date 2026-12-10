import { describe, expect, it } from 'vitest';
import { JOB_PROMOTION_MAP, MATCH_RULES, COMBAT_RULES } from '../src/data/constants';
import { JOBS, JOB_IDS, SKILL_TAGS, isRebirthJob, jobStatBudget } from '../src/data/jobs';
import { JOB_PASSIVES } from '../src/data/skills';
import { ENGRAVINGS, EngravingTier } from '../src/data/engravings';
import { COSMETICS, getJobMasteryMilestones } from '../src/data/cosmetics';

// 데이터 파일끼리 서로 어긋나지 않는지 확인하는 테스트.
// 값을 바꿨는데 이 테스트가 깨지면, 다른 파일도 같이 고쳐야 한다는 신호다.

const TIER_PREFIX: Record<EngravingTier, string> = { RARE: 'eng_r', EPIC: 'eng_e', MYTHIC: 'eng_m' };

describe('직업 데이터', () => {
  it('6직업이 모두 있고 키와 id가 같다', () => {
    expect(Object.keys(JOBS).sort()).toEqual([...JOB_IDS].sort());
    for (const id of JOB_IDS) expect(JOBS[id].id).toBe(id);
  });

  it('가이드 확정 이동속도 (전사166 / 광전사170 / 암살자176 / 궁수154 / 마법사150 / 강령술사148)', () => {
    expect(JOBS.vanguard.baseStats.moveSpd).toBe(166);
    expect(JOBS.berserker.baseStats.moveSpd).toBe(170);
    expect(JOBS.shadowblade.baseStats.moveSpd).toBe(176);
    expect(JOBS.ranger.baseStats.moveSpd).toBe(154);
    expect(JOBS.arcanist.baseStats.moveSpd).toBe(150);
    expect(JOBS.necromancer.baseStats.moveSpd).toBe(148);
  });

  it('근접 평타 사거리 (전사 56 / 광전사 60 / 암살자 54)', () => {
    expect(JOBS.vanguard.baseStats.attackRange).toBe(56);
    expect(JOBS.berserker.baseStats.attackRange).toBe(60);
    expect(JOBS.shadowblade.baseStats.attackRange).toBe(54);
  });

  it('근접 직업은 돌파 스텝 + 부채꼴 평타, 원거리 직업은 회피 스텝 + 투사체 평타', () => {
    for (const id of JOB_IDS) {
      const job = JOBS[id];
      if (job.dash.type === 'MELEE') expect(job.autoAttack.kind).toBe('MELEE_ARC');
      else expect(job.autoAttack.kind).toBe('PROJECTILE');
    }
  });

  it('원거리 평타 유도 선회는 1.3~1.4 rad/s, 투사체 속도는 370 또는 440', () => {
    for (const id of JOB_IDS) {
      const aa = JOBS[id].autoAttack;
      if (aa.kind !== 'PROJECTILE') continue;
      expect(aa.homingTurnRadPerSec).toBeGreaterThanOrEqual(1.3);
      expect(aa.homingTurnRadPerSec).toBeLessThanOrEqual(1.4);
      expect([370, 440]).toContain(aa.projectileSpeedPx);
    }
  });

  it('환생 직업의 promotesFrom이 JOB_PROMOTION_MAP과 같다', () => {
    for (const [base, rebirth] of Object.entries(JOB_PROMOTION_MAP)) {
      expect(JOBS[rebirth].promotesFrom).toBe(base);
      expect(isRebirthJob(rebirth)).toBe(true);
      expect(isRebirthJob(base as keyof typeof JOB_PROMOTION_MAP)).toBe(false);
    }
  });

  it('수평 확장: 환생 직업의 기본 스탯 예산은 원래 직업을 넘지 않는다', () => {
    for (const [base, rebirth] of Object.entries(JOB_PROMOTION_MAP)) {
      expect(jobStatBudget(rebirth), `${rebirth} ≤ ${base}`).toBeLessThanOrEqual(jobStatBudget(base as keyof typeof JOB_PROMOTION_MAP) * 1.02);
    }
  });

  it('6직업 모두 패시브가 있다', () => {
    for (const id of JOB_IDS) expect(JOB_PASSIVES[id].jobId).toBe(id);
  });

  it('직업 태그는 정의된 SkillTag만 쓰고 COMMON은 쓰지 않는다', () => {
    for (const id of JOB_IDS) {
      for (const tag of JOBS[id].tags) {
        expect(SKILL_TAGS).toContain(tag);
        expect(tag).not.toBe('COMMON');
      }
    }
  });
});

describe('각인 데이터', () => {
  const all = Object.entries(ENGRAVINGS);

  it('희귀 10 · 영웅 10 · 신화 13 (공용 7 + 직업 전용 6)', () => {
    expect(all.filter(([, e]) => e.tier === 'RARE')).toHaveLength(10);
    expect(all.filter(([, e]) => e.tier === 'EPIC')).toHaveLength(10);
    expect(all.filter(([, e]) => e.tier === 'MYTHIC')).toHaveLength(13);
    expect(all.filter(([, e]) => e.requiredJob)).toHaveLength(6);
  });

  it('키 = id, ID 접두사가 등급과 맞는다 (보안 규칙이 이 규칙으로 해금 가격을 판정함)', () => {
    for (const [key, e] of all) {
      expect(e.id).toBe(key);
      expect(e.id).toMatch(new RegExp(`^${TIER_PREFIX[e.tier]}[0-9]+$`));
    }
  });

  it('태그는 정의된 SkillTag만 쓴다', () => {
    for (const [, e] of all) for (const tag of e.tags) expect(SKILL_TAGS).toContain(tag);
  });

  it('직업 전용 각인은 신화 등급 · 기본 해금 아님, 6직업에 하나씩', () => {
    const jobs = new Set<string>();
    for (const [, e] of all) {
      if (!e.requiredJob) continue;
      expect(e.tier).toBe('MYTHIC');
      expect(e.unlockedByDefault).toBe(false);
      jobs.add(e.requiredJob);
    }
    expect(jobs.size).toBe(JOB_IDS.length);
  });

  it('태그 매칭 가능: 모든 직업이 등급마다 기본 해금 각인 중 태그 일치(또는 COMMON) 2장 이상을 받을 수 있다', () => {
    for (const id of JOB_IDS) {
      const jobTags = new Set<string>(JOBS[id].tags);
      for (const tier of ['RARE', 'EPIC', 'MYTHIC'] as const) {
        const matching = all.filter(
          ([, e]) => e.tier === tier && e.unlockedByDefault && e.tags.some((t) => t === 'COMMON' || jobTags.has(t))
        );
        expect(matching.length, `${id} / ${tier}`).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('서기관의 축복 할인액이 MATCH_RULES 스크롤 가격과 맞는다', () => {
    const discount = ENGRAVINGS.eng_e06?.params.scrollDiscount;
    expect(MATCH_RULES.SCROLL_COST_GOLD - Number(discount)).toBe(MATCH_RULES.SCROLL_DISCOUNT_GOLD);
  });

  it('광속 연격 공속 상한이 COMBAT_RULES와 맞는다', () => {
    expect(ENGRAVINGS.eng_m01?.params.maxAtkSpdCap).toBe(COMBAT_RULES.MAX_ATK_SPD_MYTHIC);
  });
});

describe('외형 · 숙련도 마일스톤', () => {
  it('마일스톤이 주는 외형은 모두 카탈로그에 있고, 직업 전용 외형은 그 직업 것이다', () => {
    for (const id of JOB_IDS) {
      for (const ms of getJobMasteryMilestones(id)) {
        if (!ms.cosmeticId) continue;
        const item = COSMETICS[ms.cosmeticId];
        expect(item, ms.cosmeticId).toBeDefined();
        if (item?.jobId) expect(item.jobId).toBe(id);
      }
    }
  });

  it('마일스톤이 여는 신화 각인은 그 환생 직업 전용 각인이다', () => {
    for (const id of JOB_IDS) {
      for (const ms of getJobMasteryMilestones(id)) {
        if (!ms.unlockMythicEngravingId) continue;
        expect(ENGRAVINGS[ms.unlockMythicEngravingId]?.requiredJob).toBe(id);
      }
    }
  });

  it('마일스톤 레벨은 2 · 3 · 4 · 5 · 7 · 10이고 영혼석 보상은 최대 300 (보안 규칙 상한과 같음)', () => {
    for (const id of JOB_IDS) {
      const ms = getJobMasteryMilestones(id);
      expect(ms.map((m) => m.level)).toEqual([2, 3, 4, 5, 7, 10]);
      for (const m of ms) expect(m.soulStones ?? 0).toBeLessThanOrEqual(300);
    }
  });
});
