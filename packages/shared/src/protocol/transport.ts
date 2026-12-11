import { ArcaneArtId } from '../data/arcaneArts';
import { CosmeticLook } from '../data/cosmetics';
import { CompactRingSnapshot, RingEvent, RingInput } from '../domain/ringState';
import { MatchPhase, MatchPublicState } from '../simulation/matchDirector';

// =============================================================================
// 클라이언트 ↔ 매치 서버 공용 계약 (가이드 5장 규칙 2)
//
// 클라이언트 UI와 Phaser 씬은 이 인터페이스로만 매치와 통신한다.
// 구현체: LocalBotTransport(로컬 봇전) · OnlineMatchTransport(Firebase 1단계, 방장 브라우저가 MatchHost 실행) · ColyseusMatchTransport(2단계, 서버가 MatchHost 실행)
// 구현체를 바꿔도 이 파일과 UI 코드는 그대로다.
// =============================================================================

/** 정비 단계 명령 */
export type ClientCommand =
  | { type: 'PICK_DRAFT'; optionIndex: number }
  | { type: 'REROLL_DRAFT' }
  | { type: 'BUY_SCROLL' }
  | { type: 'BUY_ARMORY'; relicId: string }
  | { type: 'SELECT_ART'; artId: ArcaneArtId }
  | { type: 'SET_READY'; ready: boolean };

export type ClientCommandType = ClientCommand['type'];

/** 네트워크로 보낼 때 명령 봉투 (중복 처리 방지용 순번) */
export interface CommandEnvelope {
  slotId: number;
  seq: number;
  cmd: ClientCommand;
  sentAt: number;
}

export type ConnectionState = 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'DISCONNECTED';

/** 내가 들어간 링 정보 (전투 페이즈 시작 시) */
export interface RingAssignment {
  ringId: string;
  round: number;
  arenaId: string;
  slots: readonly [number, number];
  /** 상대가 영혼 잔상 · 봇이면 true (로컬에서 시뮬레이션) */
  vsAi: boolean;
  /** 화면에 띄울 이름 (슬롯 → 닉네임 · 잔상 이름) */
  names?: Readonly<Record<number, string>>;
  /** 전투 시작까지 남은 시간(ms) — 이 동안 3-2-1 카운트다운 (없으면 바로 시작) */
  countdownMs?: number;
  /** 슬롯 → 외형 (없으면 기본 모습) */
  looks?: Readonly<Record<number, CosmeticLook>>;
}

/** 관전할 수 있는 링 (내 링 제외) */
export interface SpectateRingInfo {
  ringId: string;
  slots: readonly [number, number];
  names: Readonly<Record<number, string>>;
  /** 끝났으면 승자 슬롯, 진행 중이면 -1 */
  winnerSlot: number;
}

/** 오디오 · 연출용 이벤트 */
export type MatchEvent =
  /** spectate: 관전 중인 다른 링의 이벤트 (내 효과음 · 승패 연출 대상이 아님) */
  | { type: 'RING'; event: RingEvent; spectate?: boolean }
  | { type: 'RING_START'; ring: RingAssignment }
  /** 관전 대상이 바뀜 (ring이 null이면 내 링으로 돌아옴). 이후 onRingSnapshot은 이 링의 스냅샷 */
  | { type: 'SPECTATE'; ring: RingAssignment | null }
  | { type: 'PHASE'; phase: MatchPhase; round: number }
  | { type: 'ELIMINATED'; slotId: number; placement: number }
  /** 빠른 채팅 · 이모트 (data/quickChat.ts 번호). 매치 전체에 보임 */
  | { type: 'CHAT'; slotId: number; chatId: number }
  /** canSpectate: 대회가 아직 진행 중이라 탈락 후에도 관전할 수 있음 */
  | { type: 'MATCH_END'; placement: number; roundWins: number; canSpectate?: boolean };

export type Unsubscribe = () => void;

export interface IMatchTransport {
  /** 이 클라이언트의 슬롯 (입장 전에는 -1) */
  readonly mySlotId: number;

  /** 매치 입장 (매칭 완료 후 호출) */
  joinArena(): Promise<void>;
  /** 매치에서 나가기 (구독 해제 · 연결 종료) */
  leave(): void;

  /** 정비 단계 명령 */
  sendCommand(cmd: ClientCommand): void;
  /** 전투 입력 (이동 · 조준 · 스킬 · 대쉬) */
  sendInput(input: RingInput): void;

  onMatchState(cb: (state: MatchPublicState) => void): Unsubscribe;
  onRingSnapshot(cb: (snap: CompactRingSnapshot) => void): Unsubscribe;
  onEvent(cb: (event: MatchEvent) => void): Unsubscribe;
  onConnectionState(cb: (state: ConnectionState) => void): Unsubscribe;

  /** 빠른 채팅 · 이모트 보내기 (정해진 번호만, 너무 빠르면 무시) */
  sendChat?(chatId: number): void;

  /** 관전: 이번 라운드에 진행 중이거나 끝난 다른 링 (관전을 지원하지 않으면 없음) */
  spectateRings?(): SpectateRingInfo[];
  /** 관전 대상 바꾸기 (null이면 내 링). 내 링이 진행 중일 때는 무시 */
  spectate?(ringId: string | null): void;
  /** 지금 관전 중인 링 (내 링을 보고 있으면 null) */
  readonly spectatingRingId?: string | null;

  /** 내 입력이 화면에 돌아오기까지 오래 걸려서(온라인 참가자) 내 캐릭터 이동을 화면에서 먼저 그려야 하는가 */
  readonly predictLocal?: boolean;
  /** 내 입력이 스냅샷에 반영돼 돌아오기까지 걸리는 시간 추정(ms) */
  readonly inputLagMs?: number;
}

/** 구현체에서 콜백 목록을 관리할 때 쓰는 작은 도우미 */
export class Emitter<T> {
  private listeners = new Set<(value: T) => void>();

  on(cb: (value: T) => void): Unsubscribe {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  emit(value: T): void {
    for (const cb of [...this.listeners]) cb(value);
  }

  clear(): void {
    this.listeners.clear();
  }

  get size(): number {
    return this.listeners.size;
  }
}
