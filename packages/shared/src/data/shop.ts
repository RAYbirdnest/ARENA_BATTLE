// =============================================================================
// 외형 상점 [초안]
//   - 영혼석으로 외형만 판다 (전투력에 영향 없음)
//   - 가격은 ID 접두사로 정한다: shop_c_ 300 · shop_r_ 600 · shop_e_ 1200
//     → Firestore 규칙이 접두사만 보고 가격을 검증할 수 있다 (각인 해금과 같은 방식)
//   - 주간 진열: 전체 상품 중 6개를 주 번호로 고정 선택 (UI 진열용. 규칙은 진열 여부를 검사하지 않음)
// =============================================================================

import { COSMETICS, CosmeticItemDef } from './cosmetics';
import { createRng, shuffled } from '../domain/rng';

export type ShopPriceTier = 'COMMON' | 'RARE' | 'EPIC';

export const SHOP_PRICES: Readonly<Record<ShopPriceTier, number>> = { COMMON: 300, RARE: 600, EPIC: 1200 };

const PREFIX: Readonly<Record<string, ShopPriceTier>> = { shop_c_: 'COMMON', shop_r_: 'RARE', shop_e_: 'EPIC' };

export const SHOP_ROTATION_SIZE = 6;

export function shopPriceTierOf(cosmeticId: string): ShopPriceTier | null {
  for (const [prefix, tier] of Object.entries(PREFIX)) if (cosmeticId.startsWith(prefix)) return tier;
  return null;
}

export function shopPriceOf(cosmeticId: string): number | null {
  const tier = shopPriceTierOf(cosmeticId);
  return tier && COSMETICS[cosmeticId] ? SHOP_PRICES[tier] : null;
}

/** 상점에서 파는 전체 외형 */
export const SHOP_ITEMS: readonly CosmeticItemDef[] = Object.values(COSMETICS).filter((c) => shopPriceTierOf(c.id) !== null);

/** 이번 주 진열 (주 번호는 quests.ts의 questWeekIndex와 같은 기준) — 등급별로 최소 1개씩 */
export function shopRotation(weekIndex: number): CosmeticItemDef[] {
  const rng = createRng(0x5f0c + weekIndex * 7919);
  const pool = shuffled(rng, SHOP_ITEMS);
  const picked: CosmeticItemDef[] = [];
  for (const tier of ['COMMON', 'RARE', 'EPIC'] as const) {
    const first = pool.find((c) => shopPriceTierOf(c.id) === tier && !picked.includes(c));
    if (first) picked.push(first);
  }
  for (const c of pool) if (picked.length < SHOP_ROTATION_SIZE && !picked.includes(c)) picked.push(c);
  return picked.sort((a, b) => (shopPriceOf(a.id) ?? 0) - (shopPriceOf(b.id) ?? 0));
}

export type ShopPurchaseError = 'NOT_FOR_SALE' | 'ALREADY_OWNED' | 'NOT_ENOUGH_STONES';

export function checkShopPurchase(cosmeticId: string, soulStones: number, owned: readonly string[]): ShopPurchaseError | null {
  const price = shopPriceOf(cosmeticId);
  if (price === null) return 'NOT_FOR_SALE';
  if (owned.includes(cosmeticId)) return 'ALREADY_OWNED';
  if (soulStones < price) return 'NOT_ENOUGH_STONES';
  return null;
}
