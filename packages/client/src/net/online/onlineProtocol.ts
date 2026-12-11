// =============================================================================
// 온라인 매치 메시지 모양 (Firebase 1단계)
//
// RTDB는 빈 배열 · null을 지우고 배열을 객체로 바꾸기도 해서, 큰 값은 모두 JSON 문자열로 주고받는다.
// Colyseus(2단계)로 가면 같은 내용을 웹소켓 메시지로 보내면 된다 — 모양은 그대로 둔다.
// =============================================================================

import type { ArcaneArtId } from '@augmentia/shared/data/arcaneArts';
import type { JobId } from '@augmentia/shared/data/constants';
import type { CosmeticLook } from '@augmentia/shared/data/cosmetics';
import type { CompactRingSnapshot, RingAction, RingEvent, RingInput } from '@augmentia/shared/domain/ringState';

/** 매칭 대기열에 들어갈 때 내 선수 정보 (matches/{mid}/lobby/{uid}.seed) */
export interface LobbySeed {
  name: string;
  jobId: JobId;
  artId: ArcaneArtId;
  unlockedArts: ArcaneArtId[];
  unlockedEngravings: string[];
  fateStones: number;
  look?: CosmeticLook;
  rating: number;
  /** 같이 들어온 파티 (같은 파티끼리는 1라운드에 붙지 않게 쓸 수 있음) */
  party?: string;
}

/** 참가자 → 방장: 최신 이동 · 조준 + 아직 처리 확인을 못 받은 행동들 (matches/{mid}/in/{uid}) */
export interface InputMsg {
  /** 이동 · 조준 */
  mx: number;
  my: number;
  ax: number;
  ay: number;
  /** 평타를 누르고 있음 + 방향 */
  at?: 1;
  dx?: number;
  dy?: number;
  /** [행동 번호, 행동] — 방장이 번호로 중복을 거른다 */
  acts: [number, RingAction][];
}

/** 방장 → 보는 사람: 한 판의 최신 모습 (matches/{mid}/rings/{ringId}) */
export interface RingFrameMsg {
  s: CompactRingSnapshot;
  /** 지난 프레임 이후 일어난 일 */
  e: RingEvent[];
  /** 슬롯 → 마지막으로 처리한 행동 번호 (참가자가 다시 보내지 않게) */
  a: Record<number, number>;
}

/** 정비 명령 봉투 (matches/{mid}/cmd/{uid}/{id}) */
export interface CmdMsg {
  q: number;
  c: import('@augmentia/shared/protocol/transport').ClientCommand;
}

export function inputToMsg(input: RingInput, acts: [number, RingAction][]): InputMsg {
  const m: InputMsg = {
    mx: Math.round(input.moveX * 100) / 100,
    my: Math.round(input.moveY * 100) / 100,
    ax: Math.round(input.aimX),
    ay: Math.round(input.aimY),
    acts,
  };
  if (input.attack) {
    m.at = 1;
    if (input.attackDirX !== undefined) m.dx = input.attackDirX;
    if (input.attackDirY !== undefined) m.dy = input.attackDirY;
  }
  return m;
}

/** 방장 쪽: 메시지 → 링 입력 (lastAct 이후 행동만) */
export function msgToInput(m: InputMsg, lastAct: number): { input: RingInput; lastAct: number } {
  const fresh = (m.acts ?? []).filter(([n]) => n > lastAct);
  const input: RingInput = {
    seq: 0,
    moveX: Number(m.mx) || 0,
    moveY: Number(m.my) || 0,
    aimX: Number(m.ax) || 0,
    aimY: Number(m.ay) || 0,
    actions: fresh.map(([, a]) => a),
    ...(m.at ? { attack: true, ...(m.dx !== undefined ? { attackDirX: m.dx } : {}), ...(m.dy !== undefined ? { attackDirY: m.dy } : {}) } : {}),
  };
  const top = fresh.reduce((mx, [n]) => Math.max(mx, n), lastAct);
  return { input, lastAct: top };
}

export function parseJson<T>(v: unknown): T | null {
  if (typeof v !== 'string') return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
}
