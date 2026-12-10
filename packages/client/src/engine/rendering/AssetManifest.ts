// =============================================================================
// 직업별 색 · 기본 외형 (도트 이미지가 준비되기 전까지 도형으로 그릴 때 쓰는 색표)
// =============================================================================

import { JobId } from '@augmentia/shared/data/constants';

export interface JobPalette {
  /** 몸통 */
  primary: string;
  /** 망토 · 그림자 */
  secondary: string;
  /** 무기 · 강조 */
  accent: string;
}

export const JOB_PALETTES: Record<JobId, JobPalette> = {
  vanguard:    { primary: '#4b7bec', secondary: '#2d3a66', accent: '#d1d8e0' },
  arcanist:    { primary: '#8854d0', secondary: '#3d2466', accent: '#45aaf2' },
  ranger:      { primary: '#20bf6b', secondary: '#155e3a', accent: '#f7b731' },
  berserker:   { primary: '#eb3b5a', secondary: '#6b1a28', accent: '#fd9644' },
  necromancer: { primary: '#5f6b7a', secondary: '#22272e', accent: '#7bed9f' },
  shadowblade: { primary: '#3c3f58', secondary: '#16172a', accent: '#a55eea' },
};

export interface DefaultLoadout {
  body: string;
  weapon: string;
  cloak: string | null;
  aura: 'none' | 'silver' | 'gold' | 'prismatic';
}

export const DEFAULT_JOB_LOADOUT: Record<JobId, DefaultLoadout> = {
  vanguard:    { body: 'body_vanguard',    weapon: 'wpn_sword',  cloak: null, aura: 'none' },
  arcanist:    { body: 'body_arcanist',    weapon: 'wpn_staff',  cloak: null, aura: 'none' },
  ranger:      { body: 'body_ranger',      weapon: 'wpn_bow',    cloak: null, aura: 'none' },
  berserker:   { body: 'body_berserker',   weapon: 'wpn_axes',   cloak: null, aura: 'none' },
  necromancer: { body: 'body_necromancer', weapon: 'wpn_scythe', cloak: null, aura: 'none' },
  shadowblade: { body: 'body_shadowblade', weapon: 'wpn_dagger', cloak: null, aura: 'none' },
};

/** "#rrggbb" → 0xrrggbb (Phaser 색) */
export function hexToInt(hex: string): number {
  return parseInt(hex.replace('#', ''), 16);
}
