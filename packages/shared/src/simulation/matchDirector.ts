import { JobId } from '../data/constants';
import { ArcaneArtId } from '../data/arcaneArts';

// =============================================================================
// 8인 토너먼트 매치 진행 (가이드 3장 A)
//
// 이 파일 앞부분은 클라이언트 UI(PrepOverlayView)와 통신 규격이 함께 쓰는 공개 상태 타입이다.
// 페이즈 진행 · 대진 · 생명의 불꽃 · 드래프트 처리 로직(MatchDirector)은 5단계 후반에 이 파일에 추가한다.
// =============================================================================

export type MatchPhase = 'LOBBY' | 'PREP' | 'COMBAT' | 'ROUND_RESULT' | 'ENDED';

export type DraftKind = 'ENGRAVING' | 'ARMORY' | 'MYTHIC_RELIC' | 'SCROLL';

/** 드래프트 카드 한 장 (UI는 tier를 소문자로 CSS 클래스에 씀: tier-rare · tier-gold 등) */
export interface DraftOption {
  /** 각인 · 무구 · 성물 · 스크롤 ID */
  id: string;
  name: string;
  desc: string;
  tier: string;
  /** 태그 매칭으로 나온 카드면 직업 태그 라벨 */
  tagLabel?: string;
}

export interface DraftOffer {
  kind: DraftKind;
  options: DraftOption[];
  /** 이 드래프트에서 이미 리롤한 횟수 */
  rerolls: number;
}

export interface TournamentPlayer {
  slotId: number;
  uid: string | null;
  name: string;
  isBot: boolean;
  jobId: JobId;
  artId: ArcaneArtId;
  /** 로비에서 해금해 온 비술 (정비 단계에서 교체 가능) */
  unlockedArts: ArcaneArtId[];
  /** 성소에서 해금한 각인 (드래프트 풀에 추가) */
  unlockedEngravings: string[];
  lifeFlame: number;
  gold: number;
  /** 리롤 주사위 (기본 2 + 로비에서 투입한 운명석) */
  fateDice: number;
  eliminated: boolean;
  /** 탈락 순위 (탈락하거나 우승하면 확정, 아니면 0) */
  placement: number;
  ready: boolean;
  engravings: string[];
  armory: string[];
  mythicRelic: string | null;
  scrolls: string[];
  /** 성광 없이 스크롤을 산 횟수 */
  scrollPity: number;
  activeDraft: DraftOffer | null;
  roundWins: number;
  loseStreak: number;
  /** 접속 중인가 (봇은 항상 true) */
  connected: boolean;
}

export interface Pairing {
  ringId: string;
  p1Slot: number;
  /** 영혼 잔상 상대면 -1 */
  p2Slot: number;
  isSpiritEcho: boolean;
  echoName?: string;
  echoJobId?: JobId;
  /** 라운드가 끝나면 승자 슬롯 (영혼 잔상이 이기면 -1) */
  winnerSlot?: number;
}

export interface MatchPublicState {
  matchId: string;
  phase: MatchPhase;
  round: number;
  /** 현재 페이즈가 끝나는 서버 시각(ms) */
  phaseEndsAt: number;
  /** 이번 각인 드래프트가 신화 각인 공명(전원 신화)인가 */
  isMythicResonance: boolean;
  players: TournamentPlayer[];
  pairings: Pairing[];
  /** 매치 시드 (모든 난수의 출발점) */
  seed: number;
}
