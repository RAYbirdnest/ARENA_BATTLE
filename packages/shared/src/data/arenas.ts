import { SIM } from './constants';

// =============================================================================
// 결투 결계 4종 — 지형 5종(석주 · 수풀 · 차원문 · 바람길 · 용암)
//
// 좌표계: 원형 결계 중심이 (0, 0), 반지름 SIM.ARENA_RADIUS_PX(360). 오른쪽 +x, 아래쪽 +y.
// 두 플레이어는 (−220, 0)과 (+220, 0)에서 시작한다(SIM.SPAWN_OFFSET_X).
// R1은 성소 안뜰로 고정, 이후 라운드는 순환(ARENA_ROTATION).
// 결계 이름 · 지형 종류는 가이드 기준, 배치 좌표와 수치는 [초안]이다.
// =============================================================================

export type ArenaId = 'sanctuary_courtyard' | 'mistveil_grove' | 'rift_observatory' | 'cinder_gale_pass';

export interface Point {
  x: number;
  y: number;
}

/** 원형 석주: 이동 · 투사체를 막는다. 넉백으로 부딪히면 벽꿍 */
export interface PillarDef extends Point {
  radiusPx: number;
}

/** 수풀: 안에 들어가면 밖에서 보이지 않는다(같은 수풀 안 · 근접 거리 제외) */
export interface BushDef extends Point {
  radiusPx: number;
  /** 이 거리 안이면 수풀 안이어도 보인다 */
  revealRangePx: number;
}

/** 차원문 한 쌍: 한쪽에 들어가면 반대편으로 이동 */
export interface PortalPairDef {
  a: Point;
  b: Point;
  radiusPx: number;
  /** 같은 유닛이 다시 쓰기까지 대기 */
  cooldownSec: number;
}

/** 바람길: 직사각형 구간 안의 유닛을 한 방향으로 민다 */
export interface WindLaneDef {
  from: Point;
  to: Point;
  widthPx: number;
  /** from → to 방향으로 미는 속도 */
  pushPxPerSec: number;
}

/** 용암 웅덩이: 안에 있으면 최대 HP 비례 고정 피해 */
export interface LavaPoolDef extends Point {
  radiusPx: number;
  dpsMaxHpPct: number;
}

export interface ArenaDef {
  id: ArenaId;
  name: string;
  desc: string;
  radiusPx: number;
  spawns: readonly [Point, Point];
  /** 마나의 샘 생성 위치 (10초 · 25초에 하나씩) */
  crystalSpawns: readonly Point[];
  pillars: readonly PillarDef[];
  bushes: readonly BushDef[];
  portals: readonly PortalPairDef[];
  windLanes: readonly WindLaneDef[];
  lavaPools: readonly LavaPoolDef[];
}

const R = SIM.ARENA_RADIUS_PX;
const SPAWNS: readonly [Point, Point] = [{ x: -SIM.SPAWN_OFFSET_X, y: 0 }, { x: SIM.SPAWN_OFFSET_X, y: 0 }];

export const ARENAS: Record<ArenaId, ArenaDef> = {
  sanctuary_courtyard: {
    id: 'sanctuary_courtyard',
    name: '성소 안뜰',
    desc: '석주 네 개가 서 있는 기본 결계. 석주 뒤로 숨어 투사체를 피할 수 있다.',
    radiusPx: R,
    spawns: SPAWNS,
    crystalSpawns: [{ x: 0, y: -170 }, { x: 0, y: 170 }],
    pillars: [
      { x: -95, y: -95, radiusPx: 26 },
      { x: 95, y: -95, radiusPx: 26 },
      { x: -95, y: 95, radiusPx: 26 },
      { x: 95, y: 95, radiusPx: 26 },
    ],
    bushes: [],
    portals: [],
    windLanes: [],
    lavaPools: [],
  },

  mistveil_grove: {
    id: 'mistveil_grove',
    name: '안개 수풀',
    desc: '수풀 네 곳에 숨어 기습할 수 있다. 가운데 석주 두 개.',
    radiusPx: R,
    spawns: SPAWNS,
    crystalSpawns: [{ x: 0, y: -200 }, { x: 0, y: 200 }],
    pillars: [
      { x: 0, y: -70, radiusPx: 24 },
      { x: 0, y: 70, radiusPx: 24 },
    ],
    bushes: [
      { x: -140, y: -170, radiusPx: 55, revealRangePx: 70 },
      { x: 140, y: -170, radiusPx: 55, revealRangePx: 70 },
      { x: -140, y: 170, radiusPx: 55, revealRangePx: 70 },
      { x: 140, y: 170, radiusPx: 55, revealRangePx: 70 },
    ],
    portals: [],
    windLanes: [],
    lavaPools: [],
  },

  rift_observatory: {
    id: 'rift_observatory',
    name: '균열 관측소',
    desc: '위아래 차원문이 서로 이어져 있어 순식간에 반대편으로 넘어갈 수 있다.',
    radiusPx: R,
    spawns: SPAWNS,
    crystalSpawns: [{ x: -120, y: 0 }, { x: 120, y: 0 }],
    pillars: [
      { x: -60, y: 0, radiusPx: 22 },
      { x: 60, y: 0, radiusPx: 22 },
    ],
    bushes: [],
    portals: [
      { a: { x: -160, y: -230 }, b: { x: 160, y: 230 }, radiusPx: 22, cooldownSec: 3 },
      { a: { x: 160, y: -230 }, b: { x: -160, y: 230 }, radiusPx: 22, cooldownSec: 3 },
    ],
    windLanes: [],
    lavaPools: [],
  },

  cinder_gale_pass: {
    id: 'cinder_gale_pass',
    name: '잿바람 협곡',
    desc: '양옆 용암 웅덩이와 위아래로 부는 바람길. 바람을 타면 빨라지고 거스르면 느려진다.',
    radiusPx: R,
    spawns: SPAWNS,
    crystalSpawns: [{ x: 0, y: -220 }, { x: 0, y: 220 }],
    pillars: [{ x: 0, y: 0, radiusPx: 28 }],
    bushes: [],
    portals: [],
    windLanes: [
      { from: { x: -110, y: 280 }, to: { x: -110, y: -280 }, widthPx: 60, pushPxPerSec: 70 },
      { from: { x: 110, y: -280 }, to: { x: 110, y: 280 }, widthPx: 60, pushPxPerSec: 70 },
    ],
    lavaPools: [
      { x: 0, y: -130, radiusPx: 40, dpsMaxHpPct: 0.05 },
      { x: 0, y: 130, radiusPx: 40, dpsMaxHpPct: 0.05 },
    ],
  },
};

export const ARENA_IDS: readonly ArenaId[] = ['sanctuary_courtyard', 'mistveil_grove', 'rift_observatory', 'cinder_gale_pass'];

/** 라운드 번호(1부터)로 결계 선택: R1은 성소 안뜰 고정, 이후 순환 */
export function getArenaForRound(round: number): ArenaDef {
  if (round <= 1) return ARENAS.sanctuary_courtyard;
  const id = ARENA_IDS[(round - 1) % ARENA_IDS.length] ?? 'sanctuary_courtyard';
  return ARENAS[id];
}
