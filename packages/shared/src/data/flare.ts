import { JobId } from './constants';
import { JOBS } from './jobs';

// =============================================================================
// 공용 스킬: 조명탄 (G키)
// 던진 곳을 잠시 밝혀서, 그 안의 적은 안개 · 석주 · 수풀 · 은신과 상관없이 보인다.
//   원거리: 멀리 던지지만 좁고, 자주 쓴다
//   근접  : 가까이 떨어지지만 아주 넓고, 가끔 쓴다
// [초안] 수치는 플레이해 보며 조정
// =============================================================================

export interface FlareSpec {
  /** 던질 수 있는 최대 거리 */
  rangePx: number;
  /** 밝히는 반지름 */
  radiusPx: number;
  cooldownSec: number;
  /** 밝히는 시간 */
  durationSec: number;
}

export const FLARE_SPECS: Record<'MELEE' | 'RANGED', FlareSpec> = {
  RANGED: { rangePx: 560, radiusPx: 120, cooldownSec: 9, durationSec: 3.5 },
  MELEE: { rangePx: 240, radiusPx: 270, cooldownSec: 22, durationSec: 4 },
};

/** 근접 직업인가 (평타가 부채꼴 베기) */
export function isMeleeJob(jobId: JobId): boolean {
  return JOBS[jobId].autoAttack.kind === 'MELEE_ARC';
}

export function flareSpecFor(jobId: JobId): FlareSpec {
  return isMeleeJob(jobId) ? FLARE_SPECS.MELEE : FLARE_SPECS.RANGED;
}
