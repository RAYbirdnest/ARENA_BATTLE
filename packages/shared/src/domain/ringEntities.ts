// =============================================================================
// 환생 3직업 전용 엔티티와 CompactRingSnapshot.z 인코딩 (가이드 3장 ③)
//
// z 배열 한 줄: [typeCode, id, ownerSlot, x, y, radiusOrHp, extra]
//   1 = 도끼 픽업      radiusOrHp: 줍는 반경   extra: 남은 시간 ×10
//   2 = 해골 병사      radiusOrHp: HP           extra: 자폭 돌진 중이면 1
//   3 = 사신 기사      radiusOrHp: HP           extra: 최대 HP
//   4 = 그림자 분신    radiusOrHp: 0            extra: 바라보는 각도(도)
//   5 = 저주 장판      radiusOrHp: 반경         extra: 남은 시간 ×10
//
// 저장소는 순수 데이터(객체 + 배열)라서 그대로 복사 · 직렬화할 수 있다.
// =============================================================================

export const ENTITY_TYPE_CODE = {
  AXE_PICKUP: 1,
  SKELETON: 2,
  DEATH_KNIGHT: 3,
  SHADOW_CLONE: 4,
  CURSE_ZONE: 5,
} as const;

export type RingEntityType = keyof typeof ENTITY_TYPE_CODE;

interface EntityBase {
  id: number;
  ownerSlot: number;
  x: number;
  y: number;
  remainingSec: number;
}

export interface AxePickupEntity extends EntityBase {
  type: 'AXE_PICKUP';
  pickupRadiusPx: number;
}

/** 해골 병사 · 사신 기사 공통 (소환수) */
export interface MinionEntity extends EntityBase {
  type: 'SKELETON' | 'DEATH_KNIGHT';
  hp: number;
  maxHp: number;
  damage: number;
  atkSpd: number;
  moveSpd: number;
  attackRangePx: number;
  attackCdSec: number;
  facingRad: number;
  /** 해골 자폭 돌진 */
  kamikaze: boolean;
  kamikazeDamage: number;
  kamikazeRadiusPx: number;
  /** 소환수 수확자(eng_m09) 사망 폭발 */
  deathBlastDamage: number;
}

export interface ShadowCloneEntity extends EntityBase {
  type: 'SHADOW_CLONE';
  facingRad: number;
  /** 위치 교체 가능 남은 시간 */
  swapWindowSec: number;
}

export interface CurseZoneEntity extends EntityBase {
  type: 'CURSE_ZONE';
  radiusPx: number;
  /** 대상 슬롯별 연속 체류 시간 */
  stayTimers: Record<number, number>;
  tickTimerSec: number;
  fearAfterStaySec: number;
  fearSec: number;
  tickDamage: number;
  tickSec: number;
}

export type RingEntity = AxePickupEntity | MinionEntity | ShadowCloneEntity | CurseZoneEntity;

/** 엔티티 생성 입력 (id는 저장소가 붙인다) */
export type NewRingEntity =
  | Omit<AxePickupEntity, 'id'>
  | Omit<MinionEntity, 'id'>
  | Omit<ShadowCloneEntity, 'id'>
  | Omit<CurseZoneEntity, 'id'>;

export interface RingEntityStore {
  nextId: number;
  list: RingEntity[];
}

export function createEntityStore(): RingEntityStore {
  return { nextId: 1, list: [] };
}

export function addEntity<E extends NewRingEntity>(store: RingEntityStore, entity: E): E & { id: number } {
  const created = { ...entity, id: store.nextId++ } as E & { id: number };
  store.list.push(created as RingEntity);
  return created;
}

export function removeEntity(store: RingEntityStore, id: number): void {
  store.list = store.list.filter((e) => e.id !== id);
}

export function getEntity(store: RingEntityStore, id: number): RingEntity | undefined {
  return store.list.find((e) => e.id === id);
}

/** 종류 이름 → 엔티티 타입 (해골 · 사신 기사는 같은 MinionEntity) */
export type EntityOfType<T extends RingEntityType> = T extends 'SKELETON' | 'DEATH_KNIGHT'
  ? MinionEntity
  : Extract<RingEntity, { type: T }>;

export function entitiesOf<T extends RingEntityType>(
  store: RingEntityStore,
  type: T,
  ownerSlot?: number
): EntityOfType<T>[] {
  return store.list.filter(
    (e) => e.type === type && (ownerSlot === undefined || e.ownerSlot === ownerSlot)
  ) as EntityOfType<T>[];
}

/** 시간이 다 됐거나 HP가 0인 엔티티를 지우고, 지운 것을 돌려준다 */
export function pruneEntities(store: RingEntityStore): RingEntity[] {
  const removed: RingEntity[] = [];
  store.list = store.list.filter((e) => {
    const dead = e.remainingSec <= 0 || ((e.type === 'SKELETON' || e.type === 'DEATH_KNIGHT') && e.hp <= 0);
    if (dead) removed.push(e);
    return !dead;
  });
  return removed;
}

const r1 = (v: number) => Math.round(v * 10);
const deg = (rad: number) => Math.round((rad * 180) / Math.PI);

/** z 배열 인코딩 (정수만) */
export function encodeEntities(store: RingEntityStore): number[][] {
  return store.list.map((e) => {
    const head = [ENTITY_TYPE_CODE[e.type], e.id, e.ownerSlot, Math.round(e.x), Math.round(e.y)];
    switch (e.type) {
      case 'AXE_PICKUP':
        return [...head, Math.round(e.pickupRadiusPx), r1(e.remainingSec)];
      case 'SKELETON':
        // 8번째 칸: 최대 HP (체력바용)
        return [...head, Math.max(0, Math.round(e.hp)), e.kamikaze ? 1 : 0, Math.round(e.maxHp)];
      case 'DEATH_KNIGHT':
        return [...head, Math.max(0, Math.round(e.hp)), Math.round(e.maxHp)];
      case 'SHADOW_CLONE':
        return [...head, 0, deg(e.facingRad)];
      case 'CURSE_ZONE':
        return [...head, Math.round(e.radiusPx), r1(e.remainingSec)];
    }
  });
}

export interface DecodedEntity {
  type: RingEntityType;
  id: number;
  ownerSlot: number;
  x: number;
  y: number;
  radiusOrHp: number;
  extra: number;
  /** 해골 병사: 최대 HP (그 밖에는 0) */
  extra2: number;
}

const CODE_TO_TYPE: Record<number, RingEntityType> = Object.fromEntries(
  Object.entries(ENTITY_TYPE_CODE).map(([k, v]) => [v, k as RingEntityType])
);

/** 클라이언트 렌더러용 디코딩 (모르는 코드는 건너뜀) */
export function decodeEntities(z: readonly (readonly number[])[] | undefined): DecodedEntity[] {
  const out: DecodedEntity[] = [];
  for (const row of z ?? []) {
    const type = CODE_TO_TYPE[row[0] ?? -1];
    if (!type) continue;
    out.push({
      type,
      id: row[1] ?? 0,
      ownerSlot: row[2] ?? -1,
      x: row[3] ?? 0,
      y: row[4] ?? 0,
      radiusOrHp: row[5] ?? 0,
      extra: row[6] ?? 0,
      extra2: row[7] ?? 0,
    });
  }
  return out;
}
