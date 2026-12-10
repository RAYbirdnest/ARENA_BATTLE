// =============================================================================
// 재현 가능한 난수 (mulberry32)
//
// 시뮬레이션 · 드래프트 · 봇은 Math.random() 대신 이 난수를 쓴다.
// 같은 시드면 클라이언트 · 서버(Colyseus) 어디서 돌려도 같은 결과가 나와서,
// 링 마스터 승계 · 리플레이 · 테스트에서 결과를 그대로 재현할 수 있다.
// 상태는 숫자 하나라서 스냅샷에 그대로 저장할 수 있다.
// =============================================================================

export interface RngState {
  seed: number;
}

export function createRng(seed: number): RngState {
  return { seed: seed >>> 0 };
}

/** 0 이상 1 미만 */
export function nextFloat(rng: RngState): number {
  rng.seed = (rng.seed + 0x6d2b79f5) >>> 0;
  let t = rng.seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** 0 이상 n 미만 정수 */
export function nextInt(rng: RngState, n: number): number {
  return Math.floor(nextFloat(rng) * n);
}

export function chance(rng: RngState, probability: number): boolean {
  return nextFloat(rng) < probability;
}

export function pickOne<T>(rng: RngState, items: readonly T[]): T | undefined {
  if (items.length === 0) return undefined;
  return items[nextInt(rng, items.length)];
}

/** 원본을 바꾸지 않고 섞은 새 배열 (Fisher–Yates) */
export function shuffled<T>(rng: RngState, items: readonly T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = nextInt(rng, i + 1);
    const tmp = out[i] as T;
    out[i] = out[j] as T;
    out[j] = tmp;
  }
  return out;
}

/** 문자열 → 32비트 시드 (matchId 등으로 시드 만들기) */
export function hashSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
