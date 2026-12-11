// =============================================================================
// 소셜(로비 채팅 · 친구) 공용 규칙
//   - 값은 firebase/database.rules.json과 같아야 한다 (글자 수 · 도배 간격 · 코드 모양)
//   - 욕설 가림은 화면 표시용 (규칙으로는 막지 않음 → 받는 쪽에서 가린다)
// =============================================================================

export const SOCIAL_RULES = {
  /** 채팅 한 줄 최대 글자 */
  CHAT_MAX_LEN: 120,
  /** 같은 사람이 다음 채팅을 보낼 수 있을 때까지 (규칙과 같음) */
  CHAT_COOLDOWN_MS: 1500,
  /** 전체 채팅에서 불러오는 최근 개수 */
  GLOBAL_HISTORY: 50,
  /** 1:1 대화에서 불러오는 최근 개수 */
  DM_HISTORY: 50,
  /** 이보다 오래된 전체 채팅은 누구나 지울 수 있다 (서버가 없어서 접속한 사람이 조금씩 정리) */
  GLOBAL_TTL_MS: 24 * 3_600_000,
  /** 친구 수 상한 (화면에서만 막음) */
  FRIEND_CAP: 50,
  NAME_MAX_LEN: 24,
  CODE_LEN: 6,
} as const;

/** 친구 코드 글자 (헷갈리는 0 · O · 1 · I 제외) — 규칙의 정규식과 같다 */
export const FRIEND_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const FRIEND_CODE_REGEX = /^[2-9A-HJ-NP-Z]{6}$/;

export function randomFriendCode(rand: () => number = Math.random): string {
  let s = '';
  for (let i = 0; i < SOCIAL_RULES.CODE_LEN; i++) s += FRIEND_CODE_ALPHABET[Math.floor(rand() * FRIEND_CODE_ALPHABET.length)] ?? '2';
  return s;
}

/** 입력한 코드 정리: "#k7p 2qx" → "K7P2QX". 모양이 틀리면 null */
export function normalizeFriendCode(input: string): string | null {
  const s = input.replace(/[#\s-]/g, '').toUpperCase();
  return FRIEND_CODE_REGEX.test(s) ? s : null;
}

/** 1:1 대화 방 키 (두 uid를 정렬해 '_'로 잇는다) */
export function dmPairKey(a: string, b: string): string {
  return a < b ? `${a}_${b}` : `${b}_${a}`;
}

/** 제어 문자 · 보이지 않는 글자 · 줄 구분자 (줄바꿈 꾸미기 · 빈 글 방지) */
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]', 'g');

/** 보낼 글 정리: 제어 문자 제거 · 공백 줄이기 · 길이 자르기 */
export function cleanChatText(text: string): string {
  return text
    .replace(CONTROL_CHARS, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SOCIAL_RULES.CHAT_MAX_LEN);
}

// ---------------------------------------------------------------- 욕설 가림 [초안 목록]
// 글자 사이에 공백 · 기호를 끼워 피하는 경우도 잡는다 (예: "시 발", "씨.발")
const BAD_WORDS = [
  '시발', '씨발', '씨바', '시바', 'ㅅㅂ', 'ㅆㅂ', '병신', 'ㅂㅅ', '븅신', '좆', '존나', 'ㅈㄴ', '지랄', 'ㅈㄹ',
  '개새끼', '개새기', '새끼', '미친놈', '미친년', '닥쳐', '꺼져', '엠창', '느금마', '니애미', '애미', '애비',
  'fuck', 'shit', 'bitch', 'asshole', 'cunt', 'dick', 'bastard', 'retard', 'nigger', 'faggot',
];
const SEP = '[\\s._\\-*~!@#$%^&()0-9]*';
const BAD_RE = new RegExp(
  BAD_WORDS.map((w) => [...w].map((ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(SEP)).join('|'),
  'giu',
);

/** 욕설을 ***로 가린다 */
export function maskProfanity(text: string): string {
  return text.replace(BAD_RE, (m) => '*'.repeat(Math.min(6, [...m].length)));
}

export function hasProfanity(text: string): boolean {
  BAD_RE.lastIndex = 0;
  const hit = BAD_RE.test(text);
  BAD_RE.lastIndex = 0;
  return hit;
}
