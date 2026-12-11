import { JobId } from './constants';

export type CosmeticSlot = 'body' | 'weapon' | 'cloak' | 'aura' | 'title' | 'emblem';

export interface CosmeticItemDef {
  id: string;
  slot: CosmeticSlot;
  name: string;
  jobId?: JobId; // 특정 직업 전용이면 지정
  sourceLabel: string;
}

/** 전투 화면에 보이는 외형 (무기 스킨 · 망토 · 환생 오라 · 칭호 · 문장). 전투력과 무관 */
export interface CosmeticLook {
  weapon?: string;
  cloak?: string | null;
  aura?: 'none' | 'silver' | 'gold' | 'prismatic';
  title?: string | null;
  emblem?: string | null;
}

export interface MasteryMilestoneDef {
  level: 2 | 3 | 4 | 5 | 7 | 10;
  label: string;
  soulStones?: number;
  cosmeticId?: string;
  unlockMythicEngravingId?: string; // 환생 직업 Lv.5 전용
  unlocksPromotionEligibility?: boolean; // 기본 직업 Lv.5 전용
}

export const COSMETICS: Record<string, CosmeticItemDef> = {
  // 숙련 Lv.3 무기 스킨 (6직업)
  wpn_vanguard_runic:    { id: 'wpn_vanguard_runic',    slot: 'weapon', jobId: 'vanguard',    name: '룬강철 대검',     sourceLabel: '전사 숙련 Lv.3' },
  wpn_arcanist_astral:   { id: 'wpn_arcanist_astral',   slot: 'weapon', jobId: 'arcanist',    name: '성운 마력봉',     sourceLabel: '마법사 숙련 Lv.3' },
  wpn_ranger_gale:       { id: 'wpn_ranger_gale',       slot: 'weapon', jobId: 'ranger',      name: '질풍 합성궁',     sourceLabel: '궁수 숙련 Lv.3' },
  wpn_berserker_crimson: { id: 'wpn_berserker_crimson', slot: 'weapon', jobId: 'berserker',   name: '혈월 쌍도끼',     sourceLabel: '광전사 숙련 Lv.3' },
  wpn_necro_soulreaper:  { id: 'wpn_necro_soulreaper',  slot: 'weapon', jobId: 'necromancer', name: '영혼 수확 낫',    sourceLabel: '강령술사 숙련 Lv.3' },
  wpn_shadow_eclipse:    { id: 'wpn_shadow_eclipse',    slot: 'weapon', jobId: 'shadowblade', name: '월식 단검',       sourceLabel: '그림자 암살자 숙련 Lv.3' },

  // 숙련 Lv.7 망토 스킨 (6직업)
  cloak_vanguard_iron:   { id: 'cloak_vanguard_iron',   slot: 'cloak',  jobId: 'vanguard',    name: '선봉대 망토',     sourceLabel: '전사 숙련 Lv.7' },
  cloak_arcanist_star:   { id: 'cloak_arcanist_star',   slot: 'cloak',  jobId: 'arcanist',    name: '별빛 로브 망토',  sourceLabel: '마법사 숙련 Lv.7' },
  cloak_ranger_leaf:     { id: 'cloak_ranger_leaf',     slot: 'cloak',  jobId: 'ranger',      name: '숲바람 망토',     sourceLabel: '궁수 숙련 Lv.7' },
  cloak_fur:             { id: 'cloak_fur',             slot: 'cloak',  jobId: 'berserker',   name: '야수의 모피 망토', sourceLabel: '광전사 숙련 Lv.7' },
  cloak_shade:           { id: 'cloak_shade',           slot: 'cloak',  jobId: 'necromancer', name: '망령 장막 망토',  sourceLabel: '강령술사 숙련 Lv.7' },
  cloak_night:           { id: 'cloak_night',           slot: 'cloak',  jobId: 'shadowblade', name: '칠흑 그림자 망토', sourceLabel: '그림자 암살자 숙련 Lv.7' },

  // 숙련 Lv.4 직업 칭호 (닉네임 옆 표시)
  title_vanguard:        { id: 'title_vanguard',        slot: 'title',  jobId: 'vanguard',    name: '불굴의 선봉',     sourceLabel: '전사 숙련 Lv.4' },
  title_arcanist:        { id: 'title_arcanist',        slot: 'title',  jobId: 'arcanist',    name: '비전의 탐구자',   sourceLabel: '마법사 숙련 Lv.4' },
  title_ranger:          { id: 'title_ranger',          slot: 'title',  jobId: 'ranger',      name: '바람의 사수',     sourceLabel: '궁수 숙련 Lv.4' },
  title_berserker:       { id: 'title_berserker',       slot: 'title',  jobId: 'berserker',   name: '피에 굶주린 자',  sourceLabel: '광전사 숙련 Lv.4' },
  title_necromancer:     { id: 'title_necromancer',     slot: 'title',  jobId: 'necromancer', name: '망자의 군주',     sourceLabel: '강령술사 숙련 Lv.4' },
  title_shadowblade:     { id: 'title_shadowblade',     slot: 'title',  jobId: 'shadowblade', name: '그림자 속 칼날',  sourceLabel: '그림자 암살자 숙련 Lv.4' },

  // 숙련 Lv.10 직업 문장 (프로필 · 결과 화면 표시)
  emblem_vanguard:       { id: 'emblem_vanguard',       slot: 'emblem', jobId: 'vanguard',    name: '황금 방패 문장',  sourceLabel: '전사 숙련 Lv.10' },
  emblem_arcanist:       { id: 'emblem_arcanist',       slot: 'emblem', jobId: 'arcanist',    name: '황금 마도서 문장', sourceLabel: '마법사 숙련 Lv.10' },
  emblem_ranger:         { id: 'emblem_ranger',         slot: 'emblem', jobId: 'ranger',      name: '황금 화살 문장',  sourceLabel: '궁수 숙련 Lv.10' },
  emblem_berserker:      { id: 'emblem_berserker',      slot: 'emblem', jobId: 'berserker',   name: '성광 도끼 문장',  sourceLabel: '광전사 숙련 Lv.10' },
  emblem_necromancer:    { id: 'emblem_necromancer',    slot: 'emblem', jobId: 'necromancer', name: '성광 해골 문장',  sourceLabel: '강령술사 숙련 Lv.10' },
  emblem_shadowblade:    { id: 'emblem_shadowblade',    slot: 'emblem', jobId: 'shadowblade', name: '성광 단검 문장',  sourceLabel: '그림자 암살자 숙련 Lv.10' },

  // 시즌 보상 칭호 (최고 티어 기준, ranking.ts)
  title_season_gold:     { id: 'title_season_gold',     slot: 'title',  name: '황금 결계사',     sourceLabel: '시즌 골드 달성' },
  title_season_platinum: { id: 'title_season_platinum', slot: 'title',  name: '백금 결계사',     sourceLabel: '시즌 플래티넘 달성' },
  title_season_diamond:  { id: 'title_season_diamond',  slot: 'title',  name: '금강 결계사',     sourceLabel: '시즌 다이아 달성' },
  title_season_master:   { id: 'title_season_master',   slot: 'title',  name: '결계의 지배자',   sourceLabel: '시즌 마스터 달성' },

  // 업적 보상 칭호 (achievements.ts)
  title_ach_veteran:     { id: 'title_ach_veteran',     slot: 'title',  name: '백전노장',        sourceLabel: '업적: 매치 200판' },
  title_ach_champion:    { id: 'title_ach_champion',    slot: 'title',  name: '무패의 전설',     sourceLabel: '업적: 1위 50회' },
  title_ach_reborn:      { id: 'title_ach_reborn',      slot: 'title',  name: '윤회를 끊은 자',  sourceLabel: '업적: 영혼 환생 5회' },
  title_ach_allrounder:  { id: 'title_ach_allrounder',  slot: 'title',  name: '만능 투사',       sourceLabel: '업적: 6직업 숙련 Lv.5' },

  // 상점 (영혼석 구매, shop.ts) — ID 접두사가 가격 등급: shop_c_ 300 · shop_r_ 600 · shop_e_ 1200
  shop_c_cloak_ash:      { id: 'shop_c_cloak_ash',      slot: 'cloak',  name: '잿빛 여행자 망토', sourceLabel: '상점' },
  shop_c_cloak_moss:     { id: 'shop_c_cloak_moss',     slot: 'cloak',  name: '이끼 수풀 망토',   sourceLabel: '상점' },
  shop_c_title_rookie:   { id: 'shop_c_title_rookie',   slot: 'title',  name: '겁 없는 신참',     sourceLabel: '상점' },
  shop_c_title_lucky:    { id: 'shop_c_title_lucky',    slot: 'title',  name: '운명석의 총아',    sourceLabel: '상점' },
  shop_r_cloak_ember:    { id: 'shop_r_cloak_ember',    slot: 'cloak',  name: '잔불 망토',        sourceLabel: '상점' },
  shop_r_cloak_tide:     { id: 'shop_r_cloak_tide',     slot: 'cloak',  name: '밀물 망토',        sourceLabel: '상점' },
  shop_r_title_duelist:  { id: 'shop_r_title_duelist',  slot: 'title',  name: '결투의 미학',      sourceLabel: '상점' },
  shop_r_emblem_rune:    { id: 'shop_r_emblem_rune',    slot: 'emblem', name: '고대 룬 문장',     sourceLabel: '상점' },
  shop_e_cloak_aurora:   { id: 'shop_e_cloak_aurora',   slot: 'cloak',  name: '오로라 망토',      sourceLabel: '상점' },
  shop_e_cloak_void:     { id: 'shop_e_cloak_void',     slot: 'cloak',  name: '공허의 장막',      sourceLabel: '상점' },
  shop_e_emblem_phoenix: { id: 'shop_e_emblem_phoenix', slot: 'emblem', name: '불사조 문장',      sourceLabel: '상점' },
  shop_e_title_starlit:  { id: 'shop_e_title_starlit',  slot: 'title',  name: '별을 걷는 자',     sourceLabel: '상점' },

  // 환생 오라 (영혼 환생 차수 해금)
  aura_silver:           { id: 'aura_silver',           slot: 'aura',   name: '은빛 환생 오라', sourceLabel: '1차 환생 달성' },
  aura_gold:             { id: 'aura_gold',             slot: 'aura',   name: '황금 환생 오라', sourceLabel: '3차 환생 달성' },
  aura_prismatic:        { id: 'aura_prismatic',        slot: 'aura',   name: '성광 초월 오라', sourceLabel: '5차 환생 달성' },
};

/** 숙련 Lv.5에 여는 직업 전용 신화 각인 */
const JOB_MYTHIC_ENGRAVING: Record<JobId, string> = {
  vanguard: 'eng_m11',
  arcanist: 'eng_m12',
  ranger: 'eng_m13',
  berserker: 'eng_m08',
  necromancer: 'eng_m09',
  shadowblade: 'eng_m10',
};

const JOB_LV3_WEAPON: Record<JobId, string> = {
  vanguard: 'wpn_vanguard_runic',
  arcanist: 'wpn_arcanist_astral',
  ranger: 'wpn_ranger_gale',
  berserker: 'wpn_berserker_crimson',
  necromancer: 'wpn_necro_soulreaper',
  shadowblade: 'wpn_shadow_eclipse',
};

const JOB_LV7_CLOAK: Record<JobId, string> = {
  vanguard: 'cloak_vanguard_iron',
  arcanist: 'cloak_arcanist_star',
  ranger: 'cloak_ranger_leaf',
  berserker: 'cloak_fur',
  necromancer: 'cloak_shade',
  shadowblade: 'cloak_night',
};

/** 직업별 숙련도 마일스톤 트랙 반환 */
export function getJobMasteryMilestones(jobId: JobId): MasteryMilestoneDef[] {
  const isRebirth = jobId === 'berserker' || jobId === 'necromancer' || jobId === 'shadowblade';
  return [
    { level: 2, label: `영혼석 +${isRebirth ? 120 : 100}`, soulStones: isRebirth ? 120 : 100 },
    { level: 3, label: `무기 스킨: ${COSMETICS[JOB_LV3_WEAPON[jobId]]?.name ?? ''}`, cosmeticId: JOB_LV3_WEAPON[jobId] },
    { level: 4, label: `영혼석 +${isRebirth ? 200 : 150} · 칭호: ${COSMETICS[`title_${jobId}`]?.name ?? ''}`, soulStones: isRebirth ? 200 : 150, cosmeticId: `title_${jobId}` },
    isRebirth
      ? { level: 5, label: '전용 신화 각인 개방', unlockMythicEngravingId: JOB_MYTHIC_ENGRAVING[jobId] }
      : { level: 5, label: '상위 환생 직업 전직 자격 · 전용 신화 각인 개방', unlocksPromotionEligibility: true, unlockMythicEngravingId: JOB_MYTHIC_ENGRAVING[jobId] },
    { level: 7, label: `망토 스킨: ${COSMETICS[JOB_LV7_CLOAK[jobId]]?.name ?? ''}`, cosmeticId: JOB_LV7_CLOAK[jobId] },
    { level: 10, label: `영혼석 +300 · ${COSMETICS[`emblem_${jobId}`]?.name ?? ''}`, soulStones: 300, cosmeticId: `emblem_${jobId}` },
  ];
}