import { JobId, SIM } from '../data/constants';
import { ArcaneArtId } from '../data/arcaneArts';
import { ArenaId } from '../data/arenas';
import { DamageType } from '../data/jobs';
import { SkillSlot } from '../data/skills';
import { ComputedUnitStats, StatModifiers } from './statCalculator';
import { encodeStatusFlags, StatusApplySpec, UnitStatusState } from './statusEffects';
import { encodeEntities, RingEntityStore } from './ringEntities';
import { RngState } from './rng';

// =============================================================================
// 링(1:1 결투 한 판) 상태 모델과 경량 압축 스냅샷
//
// RingState는 시뮬레이션이 20Hz로 직접 다루는 전체 상태(순수 데이터)이고,
// CompactRingSnapshot은 네트워크(Firebase RTDB 12Hz / Colyseus)로 보내는 정수 위주 압축본이다.
// =============================================================================

export const JOB_CODE: Record<JobId, number> = {
  vanguard: 1,
  arcanist: 2,
  ranger: 3,
  berserker: 4,
  necromancer: 5,
  shadowblade: 6,
};

export type CooldownKey = SkillSlot | 'DASH' | 'ART' | 'FLARE';
export const COOLDOWN_KEYS: readonly CooldownKey[] = ['Q', 'E', 'R', 'DASH', 'ART'];

// ---------------------------------------------------------------- 입력

/** 한 번 누르는 행동 (12Hz 동기화에서도 빠지지 않게 seq로 중복 제거) */
export type RingAction =
  | { kind: 'CAST'; slot: SkillSlot | 'ART'; aimX: number; aimY: number }
  | { kind: 'DASH'; dirX: number; dirY: number }
  /** 공용 스킬 조명탄: 조준 지점(사거리 안으로 당김)을 잠시 밝힌다 */
  | { kind: 'FLARE'; aimX: number; aimY: number };

export interface RingInput {
  /** 플레이어가 보낸 입력 순번 (같은 seq는 한 번만 처리) */
  seq: number;
  /** 이동 방향 (-1 ~ 1, 정규화 전) */
  moveX: number;
  moveY: number;
  /** 조준 지점 (월드 좌표) — 바라보는 방향(시야) */
  aimX: number;
  aimY: number;
  actions: readonly RingAction[];
  /** 평타를 누르고 있음 (직접 조준 · 누르는 동안 공속대로 계속) */
  attack?: boolean;
  /** 평타 방향 (단위 벡터). 없으면 조준 지점 쪽 */
  attackDirX?: number;
  attackDirY?: number;
}

export function createIdleInput(seq = 0): RingInput {
  return { seq, moveX: 0, moveY: 0, aimX: 0, aimY: 0, actions: [] };
}

// ---------------------------------------------------------------- 유닛

export interface ShieldInstance {
  amount: number;
  remainingSec: number;
  sourceId: string;
}

export interface ActiveDashState {
  type: 'MELEE' | 'RANGED';
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  elapsedSec: number;
  durationSec: number;
  invulnRemainingSec: number;
  /** 적 방향 돌파(추격 보너스 적용) */
  chase: boolean;
  /** 투사체 베어내기 쿨 환급을 이번 대쉬에서 이미 받았는가 */
  cleaveRefunded: boolean;
  /** 'DASH' = Space 대쉬, 'SKILL' = 돌진 · 도약 스킬의 이동 */
  source: 'DASH' | 'SKILL';
  /** 스킬 이동이면 스킬 ID (경로 · 착지 판정용) */
  skillId: string | null;
  /** 돌진 스킬이 이미 적을 맞혔는가 */
  skillHitDone: boolean;
}

/** 평타 선딜 · 스킬 시전 중 */
export interface WindupState {
  kind: 'AUTO' | 'CAST';
  remainingSec: number;
  slot: SkillSlot | 'ART' | null;
  aimX: number;
  aimY: number;
  /** 평타 대상: 유닛(슬롯) · 소환수(엔티티 ID) · 마나의 샘(ID) */
  targetKind: 'UNIT' | 'ENTITY' | 'CRYSTAL' | null;
  targetId: number;
  /** 근접 평타 선딜 시작 때 바라본 각도 (부채꼴 판정 기준) */
  facingAtStartRad: number;
}

/** 넉백 · 끌어당김 · 바람길 등 강제 이동 */
export interface DisplacementState {
  vx: number;
  vy: number;
  remainingSec: number;
  sourceSlot: number;
  /** 벽 · 석주에 부딪히면 걸 기절 시간 (0이면 없음) */
  wallSlamStunSec: number;
}

export interface RingUnitState {
  slotId: number;
  jobId: JobId;
  artId: ArcaneArtId;
  isBot: boolean;
  alive: boolean;
  x: number;
  y: number;
  facingRad: number;
  /** 바라보는(조준) 방향 — 시야 부채꼴의 중심. 입력의 조준 지점으로 매 틱 갱신 (없으면 facingRad) */
  lookRad?: number;
  /** 이 시각(초)까지 상대에게 드러남 — 평타 · 스킬을 쓰면 잠깐 */
  revealUntilSec?: number;
  hp: number;
  /** 각인 · 무구 · 스크롤 합산 보정 (라운드 시작 시 고정) */
  mods: StatModifiers;
  /** mods + 라운드 성장 반영 최종 스탯 (버프로 바뀌면 다시 계산) */
  stats: ComputedUnitStats;
  shields: ShieldInstance[];
  status: UnitStatusState;
  cooldowns: Record<CooldownKey, number>;
  dashCharges: number;
  maxDashCharges: number;
  autoAttackCdSec: number;
  postAttackSlowSec: number;
  postAttackSlowPct: number;
  windup: WindupState | null;
  dash: ActiveDashState | null;
  displacement: DisplacementState | null;
  /** 차원문 재사용 대기 */
  portalCdSec: number;
  /** 애니메이션용 마지막 행동 코드와 순번 (순번이 바뀌면 클라이언트가 재생) */
  actionCode: number;
  actionSeq: number;
  lastInputSeq: number;
  input: RingInput;
  damageDealt: number;
  damageTaken: number;
  /** 각인 · 성물 · 환생 기믹이 쓰는 타이머 · 중첩 (키는 각 시스템이 정함) */
  counters: Record<string, number>;
  /** 이번 라운드 장착 증강 (발동 효과 판정용) */
  loadout: UnitLoadout;
  /** 최근 위치 · HP 기록 (0.25초마다, 시간 역행 비술용) */
  trail: TrailPoint[];
}

export interface UnitLoadout {
  engravings: readonly string[];
  armory: readonly string[];
  mythicRelic: string | null;
}

export interface TrailPoint {
  tick: number;
  x: number;
  y: number;
  hp: number;
}

/** 지연 실행 (끌어당김 · 낙인 폭발 · 잔상 폭발 등) */
export interface RingTimer {
  atTick: number;
  kind: 'PULL' | 'REAPER_STRIKE' | 'MARK_BLAST' | 'RAGE_BLAST' | 'AFTERIMAGE_BLAST';
  ownerSlot: number;
  targetSlot: number;
  x: number;
  y: number;
  value: number;
  sourceId: string;
}

/** 스냅샷 애니메이션 코드 */
export const ACTION_CODE = {
  IDLE: 0,
  AUTO: 1,
  CAST_Q: 2,
  CAST_E: 3,
  CAST_R: 4,
  CAST_ART: 5,
  DASH: 6,
  HIT: 7,
  DEATH: 8,
} as const;

// ---------------------------------------------------------------- 투사체 · 범위 효과

export interface RingProjectile {
  id: number;
  ownerSlot: number;
  kind: 'AUTO' | 'SKILL' | 'ART';
  /** 'auto' 또는 스킬 · 비술 ID */
  sourceId: string;
  x: number;
  y: number;
  dirRad: number;
  speedPx: number;
  radiusPx: number;
  remainingRangePx: number;
  damage: number;
  damageType: DamageType;
  isCrit: boolean;
  pierce: boolean;
  hitSlots: number[];
  applies: readonly StatusApplySpec[];
  /** 약한 유도 (평타만). null이면 직선 */
  homingTargetSlot: number | null;
  homingTurnRadPerSec: number;
  homingElapsedSec: number;
  homingTurnedRad: number;
  homingActive: boolean;
  /** 근접 돌파 스텝 무적 중 베어낼 수 있는가 (자동 평타 투사체만) */
  cleavable: boolean;
}

/** 스킬 장판 · 덫 · 지연 폭발 (환생 직업 엔티티는 ringEntities) */
export interface RingArea {
  id: number;
  ownerSlot: number;
  sourceId: string;
  x: number;
  y: number;
  radiusPx: number;
  /** 0보다 크면 아직 발동 전 (지연 폭발 · 덫 준비) */
  delaySec: number;
  remainingSec: number;
  tickSec: number;
  tickTimerSec: number;
  /** 덫: 밟으면 발동 후 사라짐 */
  isTrap: boolean;
  damage: number;
  damageType: DamageType;
  applies: readonly StatusApplySpec[];
  /** 지속 장판이 끝날 때 안에 있는 적에게 거는 효과 */
  endApplies: readonly StatusApplySpec[];
  endDamage: number;
}

// ---------------------------------------------------------------- 결계 환경

export interface ManaCrystal {
  id: number;
  x: number;
  y: number;
  /** 남은 타격 수 (3타 파괴) */
  hitsLeft: number;
}

export interface HazardState {
  barrierRadiusPx: number;
  crystals: ManaCrystal[];
  crystalSpawnIndex: number;
}

// ---------------------------------------------------------------- 이벤트 (오디오 · 연출용, 매 틱 비움)

export type RingEvent =
  | { type: 'AUTO_FIRE'; slot: number }
  | { type: 'CAST'; slot: number; key: SkillSlot | 'ART' }
  | { type: 'FLARE'; slot: number; x: number; y: number }
  | { type: 'DASH'; slot: number }
  | { type: 'HIT'; sourceSlot: number; targetSlot: number; amount: number; isCrit: boolean; damageType: DamageType }
  | { type: 'HEAL'; slot: number; amount: number }
  | { type: 'STATUS'; slot: number; kind: StatusApplySpec['kind'] }
  | { type: 'CLEAVE'; slot: number }
  | { type: 'CRYSTAL_SPAWN'; crystalId: number }
  | { type: 'CRYSTAL_BREAK'; crystalId: number; bySlot: number }
  | { type: 'DEATH'; slot: number }
  | { type: 'ROUND_END'; winnerSlot: number; reason: RingEndReason };

export type RingEndReason = 'KO' | 'TIMEOUT_HP' | 'TIMEOUT_DAMAGE' | 'TIMEOUT_DRAW' | 'FORFEIT';

// ---------------------------------------------------------------- 링 전체

export interface RingFlare {
  id: number;
  ownerSlot: number;
  x: number;
  y: number;
  radiusPx: number;
  remainingSec: number;
}

export interface RingState {
  ringId: string;
  round: number;
  arenaId: ArenaId;
  tick: number;
  /** 두 참가자 슬롯 */
  slots: readonly [number, number];
  units: Record<number, RingUnitState>;
  projectiles: RingProjectile[];
  areas: RingArea[];
  /** 조명탄 (밝힌 구역) */
  flares?: RingFlare[];
  entities: RingEntityStore;
  hazard: HazardState;
  timers: RingTimer[];
  rng: RngState;
  nextId: number;
  /** 승자 슬롯, 아직 없으면 -1 */
  winnerSlot: number;
  endReason: RingEndReason | null;
  events: RingEvent[];
}

export function ringElapsedSec(state: Pick<RingState, 'tick'>): number {
  return state.tick / SIM.TICK_RATE;
}

export function totalShield(unit: Pick<RingUnitState, 'shields'>): number {
  let s = 0;
  for (const sh of unit.shields) s += sh.amount;
  return s;
}

// ---------------------------------------------------------------- 압축 스냅샷

/**
 * 유닛 한 명 압축 배열 인덱스.
 * 클라이언트 main.ts가 10~14번(쿨타임 ×10)을 직접 읽으므로 순서를 바꾸면 안 된다.
 */
export const CU = {
  JOB: 0,
  X: 1,
  Y: 2,
  HP: 3,
  MAX_HP: 4,
  SHIELD: 5,
  FACING_DEG: 6,
  FLAGS: 7,
  ACTION: 8,
  ACTION_SEQ: 9,
  CD_Q: 10,
  CD_E: 11,
  CD_R: 12,
  CD_DASH: 13,
  CD_ART: 14,
  DASH_CHARGES: 15,
  /** 조명탄 쿨타임 ×10 */
  CD_FLARE: 16,
  /** 1이면 평타 · 스킬을 써서 상대에게 드러난 상태 */
  REVEALED: 17,
} as const;

export type CompactUnit = number[];

export const PROJECTILE_KIND_CODE = { AUTO: 1, SKILL: 2, ART: 3 } as const;

export interface CompactRingSnapshot {
  /** 틱 (초 = t / 20) */
  t: number;
  /** 승자 슬롯, 진행 중이면 -1 (RTDB는 null을 저장하지 않으므로 숫자로 둔다) */
  r: number;
  /** 붕괴하는 결계 반지름 */
  b: number;
  /** 슬롯 번호 → 유닛 압축 배열 */
  u: Record<number, CompactUnit>;
  /** 투사체 [id, ownerSlot, kindCode, x, y, angleDeg, visualCode] */
  p: number[][];
  /** 스킬 범위 효과 [id, ownerSlot, visualCode, x, y, radius, delay×10, remaining×10] */
  a: number[][];
  /** 환생 엔티티 [typeCode, id, ownerSlot, x, y, radiusOrHp, extra] */
  z: number[][];
  /** 마나의 샘 [id, x, y, hitsLeft] */
  c: number[][];
  /** 조명탄 [id, ownerSlot, x, y, radius, remaining×10] (없으면 생략) */
  f?: number[][];
}

const ten = (v: number) => Math.max(0, Math.round(v * 10));
const degOf = (rad: number) => Math.round((rad * 180) / Math.PI);

/** 투사체 · 범위 효과 그림을 고르는 코드: 평타는 직업 코드, 스킬 · 비술은 sourceId 해시 */
export function visualCodeOf(sourceId: string, ownerJob: JobId): number {
  if (sourceId === 'auto') return JOB_CODE[ownerJob];
  let h = 0;
  for (let i = 0; i < sourceId.length; i++) h = (h * 31 + sourceId.charCodeAt(i)) % 9973;
  return 100 + h;
}

export function encodeUnit(u: RingUnitState, nowSec = 0): CompactUnit {
  return [
    JOB_CODE[u.jobId],
    Math.round(u.x),
    Math.round(u.y),
    Math.max(0, Math.round(u.hp)),
    Math.round(u.stats.maxHp),
    Math.round(totalShield(u)),
    degOf(u.facingRad),
    encodeStatusFlags(u.status),
    u.actionCode,
    u.actionSeq,
    ten(u.cooldowns.Q),
    ten(u.cooldowns.E),
    ten(u.cooldowns.R),
    ten(u.cooldowns.DASH),
    ten(u.cooldowns.ART),
    u.dashCharges,
    ten(u.cooldowns.FLARE ?? 0),
    (u.revealUntilSec ?? 0) > nowSec ? 1 : 0,
  ];
}

/** RingState → 네트워크 전송용 압축 스냅샷 (정수 · 1자리 소수 ×10) */
export function encodeCompactSnapshot(state: RingState, entities: RingEntityStore = state.entities): CompactRingSnapshot {
  const u: Record<number, CompactUnit> = {};
  for (const slot of state.slots) {
    const unit = state.units[slot];
    if (unit) u[slot] = encodeUnit(unit, state.tick / SIM.TICK_RATE);
  }
  const jobOf = (slot: number): JobId => state.units[slot]?.jobId ?? 'vanguard';
  return {
    t: state.tick,
    r: state.winnerSlot,
    b: Math.round(state.hazard.barrierRadiusPx),
    u,
    p: state.projectiles.map((p) => [
      p.id, p.ownerSlot, PROJECTILE_KIND_CODE[p.kind], Math.round(p.x), Math.round(p.y), degOf(p.dirRad),
      visualCodeOf(p.sourceId, jobOf(p.ownerSlot)),
    ]),
    a: state.areas.map((a) => [
      a.id, a.ownerSlot, visualCodeOf(a.sourceId, jobOf(a.ownerSlot)), Math.round(a.x), Math.round(a.y),
      Math.round(a.radiusPx), ten(a.delaySec), ten(a.remainingSec),
    ]),
    z: encodeEntities(entities),
    c: state.hazard.crystals.map((c) => [c.id, Math.round(c.x), Math.round(c.y), c.hitsLeft]),
    ...(state.flares && state.flares.length > 0
      ? { f: state.flares.map((f) => [f.id, f.ownerSlot, Math.round(f.x), Math.round(f.y), Math.round(f.radiusPx), ten(f.remainingSec)]) }
      : {}),
  };
}

/** 클라이언트용: 압축 유닛 배열 읽기 (없는 칸은 0) */
export function readCompactUnit(cu: readonly number[] | undefined) {
  const at = (i: number) => cu?.[i] ?? 0;
  return {
    jobCode: at(CU.JOB),
    x: at(CU.X),
    y: at(CU.Y),
    hp: at(CU.HP),
    maxHp: at(CU.MAX_HP),
    shield: at(CU.SHIELD),
    facingRad: (at(CU.FACING_DEG) * Math.PI) / 180,
    flags: at(CU.FLAGS),
    actionCode: at(CU.ACTION),
    actionSeq: at(CU.ACTION_SEQ),
    cooldownSec: {
      Q: at(CU.CD_Q) / 10,
      E: at(CU.CD_E) / 10,
      R: at(CU.CD_R) / 10,
      DASH: at(CU.CD_DASH) / 10,
      ART: at(CU.CD_ART) / 10,
      FLARE: at(CU.CD_FLARE) / 10,
    },
    dashCharges: at(CU.DASH_CHARGES),
    revealed: at(CU.REVEALED) === 1,
  };
}
