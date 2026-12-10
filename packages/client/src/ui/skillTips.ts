import { JobId } from '@augmentia/shared/data/constants';
import { JOBS } from '@augmentia/shared/data/jobs';
import { getJobSkills, SkillSlot } from '@augmentia/shared/data/skills';
import { ARCANE_ARTS, ArcaneArtId } from '@augmentia/shared/data/arcaneArts';
import { RELICS } from '@augmentia/shared/data/relics';
import type { TipContent } from './Tooltip';

// 스킬 · 비술 · 대쉬 · 무구 툴팁 내용 (shared 데이터에서 바로 만든다)

const sec = (v: number) => `${Number(v.toFixed(2))}초`;

export function skillTip(jobId: JobId, slot: SkillSlot): TipContent {
  const s = getJobSkills(jobId)[slot];
  return { title: s.name, meta: `${slot} · 쿨타임 ${sec(s.cooldownSec)}`, body: s.desc };
}

export function artTip(artId: ArcaneArtId): TipContent | null {
  const a = ARCANE_ARTS[artId];
  if (!a) return null;
  return { title: a.name, meta: `F · 고유 비술 · 쿨타임 ${sec(a.cooldownSec)}`, body: a.desc };
}

export function dashTip(jobId: JobId): TipContent {
  const d = JOBS[jobId].dash;
  if (d.type === 'MELEE') {
    return {
      title: '돌파 스텝',
      meta: `SPACE · 쿨타임 ${sec(d.cooldownSec)}`,
      body: `바라보는 방향으로 ${d.distancePx}px 돌진하고 ${sec(d.invulnSec)} 동안 피해를 받지 않아요. `
        + `적을 향해 쓰면 ${d.chaseBonusPx}px 더 나아가고 ${sec(d.chaseHasteSec)} 동안 이동 속도가 ${Math.round(d.chaseHastePct * 100)}% 빨라져요.`,
    };
  }
  return {
    title: '회피 스텝',
    meta: `SPACE · 쿨타임 ${sec(d.cooldownSec)}`,
    body: `${d.distancePx}px 빠르게 물러나고 ${sec(d.invulnSec)} 동안 피해를 받지 않아요.`
      + (d.resetsAutoAttack ? ' 쓰고 나면 평타가 바로 준비돼요.' : ''),
  };
}

export function relicTip(relicId: string): TipContent | null {
  const r = RELICS[relicId];
  return r ? { title: r.name, meta: r.kind === 'ARMORY' ? '무구' : '신화 성물', body: r.desc } : null;
}
