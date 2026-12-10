import { ArenaDef } from '../data/arenas';
import { DamageType } from '../data/jobs';
import { SkillSlot } from '../data/skills';
import { SIM } from '../data/constants';
import { RingProjectile, RingState, RingUnitState } from '../domain/ringState';

// =============================================================================
// 시뮬레이션 공용 문맥과 이벤트 훅
//
// 각 시스템(이동 · 평타 · 결계 · 스킬)은 SimContext를 받아 RingState를 직접 수정한다.
// 각인 · 성물(augmentEngine)과 환생 기믹(rebirthMechanics)은 HookListener로 끼어든다.
// 훅 이름은 각인 데이터의 AugmentHookName(12종)과 같은 의미다.
// =============================================================================

export type DamageKind = 'AUTO' | 'SKILL' | 'ART' | 'HAZARD' | 'MINION' | 'AUGMENT' | 'REFLECT';

export interface DamageInfo {
  kind: DamageKind;
  /** 'auto' · 스킬 ID · 비술 ID · 각인 ID 등 */
  sourceId: string;
  damageType: DamageType;
  isCrit: boolean;
  /** 광역 피해 (흡혈 50% 효율) */
  isAoe: boolean;
}

export interface HookListener {
  /** 라운드 시작 1번 */
  onRoundStart?(ctx: SimContext, unit: RingUnitState): void;
  /** 매 틱 */
  onTick?(ctx: SimContext, unit: RingUnitState, dt: number): void;
  /** 가하는 피해 배율 (곱해짐) */
  outgoingDamageMult?(ctx: SimContext, source: RingUnitState, target: RingUnitState | null, info: DamageInfo, amount: number): number;
  /** 받는 피해 배율 (곱해짐). sourceSlot은 환경 피해면 -1 */
  incomingDamageMult?(ctx: SimContext, target: RingUnitState, info: DamageInfo, sourceSlot?: number): number;
  /** 치명타 강제 (true면 치명) */
  forceCrit?(ctx: SimContext, source: RingUnitState, target: RingUnitState, info: DamageInfo): boolean;
  /** 추가 공속 비율 (더해짐) */
  bonusAtkSpdPct?(ctx: SimContext, unit: RingUnitState): number;
  /** 추가 흡혈 (더해짐) */
  bonusOmnivamp?(ctx: SimContext, unit: RingUnitState): number;
  /** 추가 이속 비율 (더해짐) */
  bonusMoveSpdPct?(ctx: SimContext, unit: RingUnitState): number;
  onAutoHit?(ctx: SimContext, source: RingUnitState, target: RingUnitState, dealt: number): void;
  onSkillCast?(ctx: SimContext, unit: RingUnitState, key: SkillSlot): void;
  onSkillHit?(ctx: SimContext, source: RingUnitState, target: RingUnitState, dealt: number, skillId: string): void;
  onCrit?(ctx: SimContext, source: RingUnitState, target: RingUnitState): void;
  onDash?(ctx: SimContext, unit: RingUnitState, fromX: number, fromY: number): void;
  onArtCast?(ctx: SimContext, unit: RingUnitState, fromX: number, fromY: number): void;
  onTakeDamage?(ctx: SimContext, target: RingUnitState, sourceSlot: number, dealt: number, info: DamageInfo): void;
  /** 치명적인 피해: true를 돌려주면 사망을 막는다 (리스너가 HP를 직접 정함) */
  onFatalDamage?(ctx: SimContext, unit: RingUnitState): boolean;
  /** 마나의 샘 · 소환수 파괴 */
  onKillOrCrystal?(ctx: SimContext, unit: RingUnitState): void;
}

export interface SimContext {
  state: RingState;
  arena: ArenaDef;
  listeners: HookListener[];
  dt: number;
  /** 스킬 · 비술 투사체 적중 처리 (스킬 시스템이 채움, 없으면 기본 피해만) */
  onSkillProjectileHit?: (ctx: SimContext, source: RingUnitState, target: RingUnitState, p: RingProjectile) => void;
  /** 투사체가 사라질 때 (광전사 도끼 낙하 등) */
  onProjectileEnd?: (ctx: SimContext, p: RingProjectile) => void;
}

export function nowSec(ctx: SimContext): number {
  return ctx.state.tick / SIM.TICK_RATE;
}

export function opponentOf(ctx: SimContext, slot: number): RingUnitState | undefined {
  const [a, b] = ctx.state.slots;
  return ctx.state.units[slot === a ? b : a];
}

export function sumHook(
  ctx: SimContext,
  pick: (l: HookListener) => number | undefined
): number {
  let total = 0;
  for (const l of ctx.listeners) total += pick(l) ?? 0;
  return total;
}

export function productHook(
  ctx: SimContext,
  pick: (l: HookListener) => number | undefined
): number {
  let total = 1;
  for (const l of ctx.listeners) total *= pick(l) ?? 1;
  return total;
}

export function emitHook(ctx: SimContext, call: (l: HookListener) => void): void {
  for (const l of ctx.listeners) call(l);
}

/** 새 투사체 · 장판 · 수정 ID */
export function nextId(ctx: SimContext): number {
  return ctx.state.nextId++;
}
