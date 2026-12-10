import { JobId } from '@augmentia/shared/data/constants';
import { getJobSkills, SkillSlot } from '@augmentia/shared/data/skills';
import { ARCANE_ARTS, ArcaneArtId } from '@augmentia/shared/data/arcaneArts';
import { flareSpecFor } from '@augmentia/shared/data/flare';

// =============================================================================
// 스킬 범위 표시 모양 — shared 스킬 데이터(조준 방식 · 전달 형태 · 사거리)에서 만든다
//   LINE : 내 위치에서 조준 방향으로 뻗는 직사각형 (투사체 · 돌진 · 직선)
//   POINT: 사거리 원 + 조준 지점(사거리 안으로 당김)의 범위 원 (땅 찍기 · 순간이동)
//   SELF : 내 주변 원 (자기 주변 범위 · 자기 강화)
// =============================================================================

export type CastSlot = SkillSlot | 'ART';
/** 조준해서 쓰는 모든 칸 (스킬 · 비술 · 조명탄) */
export type AimSlot = CastSlot | 'FLARE';

export type Indicator =
  | { kind: 'LINE'; length: number; width: number }
  | { kind: 'POINT'; range: number; radius: number }
  | { kind: 'SELF'; radius: number };

export function skillIndicator(jobId: JobId, slot: SkillSlot): Indicator {
  const s = getJobSkills(jobId)[slot];
  const d = s.delivery;
  const areaRadius =
    d.kind === 'CIRCLE' || d.kind === 'ZONE' || d.kind === 'TRAP' ? d.radiusPx
    : d.kind === 'LEAP' ? d.landRadiusPx
    : 0;
  if (s.aim === 'SELF') return { kind: 'SELF', radius: areaRadius || 30 };
  if (s.aim === 'POINT' || d.kind === 'LEAP') {
    return { kind: 'POINT', range: s.rangePx || (d.kind === 'LEAP' ? d.distancePx : 200), radius: areaRadius || 22 };
  }
  switch (d.kind) {
    case 'PROJECTILE': return { kind: 'LINE', length: s.rangePx, width: d.radiusPx * 2 };
    case 'LINE': return { kind: 'LINE', length: d.lengthPx, width: d.widthPx };
    case 'DASH': return { kind: 'LINE', length: d.distancePx, width: d.widthPx };
    default: return { kind: 'LINE', length: s.rangePx || 200, width: 30 };
  }
}

export function artIndicator(artId: ArcaneArtId): Indicator {
  const eff = ARCANE_ARTS[artId]?.effect;
  if (!eff) return { kind: 'SELF', radius: 30 };
  switch (eff.kind) {
    case 'TELEPORT': return { kind: 'POINT', range: eff.distancePx, radius: 16 };
    case 'NOVA': return { kind: 'SELF', radius: eff.radiusPx };
    case 'CHAIN_PULL': return { kind: 'LINE', length: eff.rangePx, width: eff.radiusPx * 2 };
    default: return { kind: 'SELF', radius: 30 };
  }
}

export function indicatorFor(jobId: JobId, artId: ArcaneArtId, slot: AimSlot): Indicator {
  if (slot === 'FLARE') {
    const f = flareSpecFor(jobId);
    return { kind: 'POINT', range: f.rangePx, radius: f.radiusPx };
  }
  return slot === 'ART' ? artIndicator(artId) : skillIndicator(jobId, slot);
}

/** 표시 모양의 최대 사거리 (모바일 드래그 거리 → 월드 거리 환산용) */
export function indicatorReach(ind: Indicator): number {
  return ind.kind === 'LINE' ? ind.length : ind.kind === 'POINT' ? ind.range : 0;
}
