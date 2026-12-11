// =============================================================================
// 인게임 빠른 채팅 · 이모트 (정해진 문구만 — 욕설 걱정 없이, 모바일에서도 한 번 눌러 보냄)
// 네트워크로는 번호만 보낸다. 번호는 바꾸지 말고 새 문구는 뒤에 추가한다.
// =============================================================================

export interface QuickChatDef {
  id: number;
  text: string;
  /** 이모트(말풍선에 크게) */
  emote?: boolean;
}

export const QUICK_CHAT: readonly QuickChatDef[] = [
  { id: 1, text: '안녕하세요!' },
  { id: 2, text: '좋은 게임이었어요!' },
  { id: 3, text: '잘하시네요!' },
  { id: 4, text: '아깝다!' },
  { id: 5, text: '고마워요' },
  { id: 6, text: '미안해요' },
  { id: 7, text: '덤벼라!' },
  { id: 8, text: 'ㅋㅋㅋ' },
];

export const EMOTES: readonly QuickChatDef[] = [
  { id: 101, text: '👍', emote: true },
  { id: 102, text: '😂', emote: true },
  { id: 103, text: '😮', emote: true },
  { id: 104, text: '😡', emote: true },
  { id: 105, text: '😭', emote: true },
  { id: 106, text: '🔥', emote: true },
];

export const QUICK_CHAT_BY_ID: Readonly<Record<number, QuickChatDef>> = Object.fromEntries(
  [...QUICK_CHAT, ...EMOTES].map((q) => [q.id, q]),
);

export const QUICK_CHAT_RULES = {
  /** 한 사람이 이 간격보다 빨리 보내면 무시 */
  MIN_INTERVAL_MS: 1200,
  /** 말풍선 표시 시간 */
  BUBBLE_MS: 2800,
} as const;

/** 봇이 받은 말에 답하는 후보 (번호) */
export const BOT_REPLIES: Readonly<Record<number, readonly number[]>> = {
  1: [1, 101],
  2: [2, 101],
  3: [5, 103],
  4: [8, 102],
  5: [101],
  6: [101, 5],
  7: [104, 106, 7],
  8: [102, 8],
  101: [101],
  102: [102, 8],
  103: [103],
  104: [104, 7],
  105: [105, 4],
  106: [106],
};
