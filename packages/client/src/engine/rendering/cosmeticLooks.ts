// =============================================================================
// 외형 그림 정보 (도트 이미지가 준비되기 전까지 도형 · 색으로 표현)
//  - 망토: 등 뒤로 펄럭이는 천 (색 · 테두리)
//  - 무기 스킨: 무기 색 · 빛
//  - 환생 오라: 발밑 고리 (성광은 무지개로 돈다)
//  - 칭호 · 문장: 이름 위 글자 · 아이콘
// 로비 미리보기와 전투 화면이 같은 표를 쓴다.
// =============================================================================

import { COSMETICS, CosmeticLook } from '@augmentia/shared/data/cosmetics';
import { JobId } from '@augmentia/shared/data/constants';
import { nextFloat, pickOne, RngState } from '@augmentia/shared/domain/rng';

export interface CloakStyle {
  main: number;
  trim: number;
  /** 색이 천천히 바뀜 (오로라) */
  shimmer?: boolean;
}

export const CLOAK_STYLES: Record<string, CloakStyle> = {
  cloak_vanguard_iron: { main: 0x34495e, trim: 0xd1d8e0 },
  cloak_arcanist_star: { main: 0x1e2a78, trim: 0xa29bfe },
  cloak_ranger_leaf: { main: 0x2d7a3e, trim: 0xbadc58 },
  cloak_fur: { main: 0x8e5a32, trim: 0xf3e2c7 },
  cloak_shade: { main: 0x2c2541, trim: 0x7bed9f },
  cloak_night: { main: 0x0f0f1e, trim: 0xa55eea },
  shop_c_cloak_ash: { main: 0x6d6f78, trim: 0xb2bec3 },
  shop_c_cloak_moss: { main: 0x4b6b3a, trim: 0x9acd68 },
  shop_r_cloak_ember: { main: 0xb33939, trim: 0xffb142 },
  shop_r_cloak_tide: { main: 0x0f6f84, trim: 0x7ed6df },
  shop_e_cloak_aurora: { main: 0x20bf6b, trim: 0xe0c3fc, shimmer: true },
  shop_e_cloak_void: { main: 0x0a0a12, trim: 0x8c7ae6 },
};

export interface WeaponStyle {
  color: number;
  glow: number;
}

export const WEAPON_STYLES: Record<string, WeaponStyle> = {
  wpn_vanguard_runic: { color: 0xc7ecee, glow: 0x48dbfb },
  wpn_arcanist_astral: { color: 0xe0c3fc, glow: 0xa29bfe },
  wpn_ranger_gale: { color: 0xbadc58, glow: 0x7bed9f },
  wpn_berserker_crimson: { color: 0xff6b6b, glow: 0xff3838 },
  wpn_necro_soulreaper: { color: 0x2f3542, glow: 0x7bed9f },
  wpn_shadow_eclipse: { color: 0x1e1e2e, glow: 0xfeca57 },
};

export const AURA_COLORS: Record<'silver' | 'gold' | 'prismatic', number> = {
  silver: 0xdfe6e9,
  gold: 0xfeca57,
  prismatic: 0xa29bfe, // 그릴 때는 무지개로 돈다
};

export const EMBLEM_ICONS: Record<string, string> = {
  emblem_vanguard: '🛡️',
  emblem_arcanist: '📖',
  emblem_ranger: '🏹',
  emblem_berserker: '🪓',
  emblem_necromancer: '💀',
  emblem_shadowblade: '🗡️',
  shop_r_emblem_rune: '🔷',
  shop_e_emblem_phoenix: '🔥',
};

export const toCss = (n: number) => `#${n.toString(16).padStart(6, '0')}`;

export function titleName(look: CosmeticLook | undefined): string | null {
  return look?.title ? COSMETICS[look.title]?.name ?? null : null;
}

export function emblemIcon(look: CosmeticLook | undefined): string {
  return look?.emblem ? EMBLEM_ICONS[look.emblem] ?? '' : '';
}

/** 봇 외형: 사람처럼 보이게 몇몇에게만 (시드로 고정) */
export function randomBotLook(rng: RngState, jobId: JobId): CosmeticLook {
  const of = (slot: string, job?: JobId) => Object.values(COSMETICS)
    .filter((c) => c.slot === slot && (!c.jobId || c.jobId === job)).map((c) => c.id);
  const look: CosmeticLook = {};
  if (nextFloat(rng) < 0.45) look.cloak = pickOne(rng, of('cloak', jobId)) ?? null;
  if (nextFloat(rng) < 0.3) {
    const w = pickOne(rng, of('weapon', jobId));
    if (w) look.weapon = w;
  }
  if (nextFloat(rng) < 0.35) look.title = pickOne(rng, of('title', jobId)) ?? null;
  if (nextFloat(rng) < 0.15) look.emblem = pickOne(rng, of('emblem', jobId)) ?? null;
  const a = nextFloat(rng);
  look.aura = a < 0.03 ? 'prismatic' : a < 0.08 ? 'gold' : a < 0.2 ? 'silver' : 'none';
  return look;
}

