// 저장소 · 규칙 오류 코드를 사용자에게 보여 줄 문장으로
const MESSAGES: Record<string, string> = {
  USER_NOT_FOUND: '프로필을 찾지 못했어요. 새로고침해 주세요.',
  JOB_LOCKED: '아직 해금하지 않은 직업이에요.',
  ART_LOCKED: '아직 해금하지 않은 비술이에요.',
  INSUFFICIENT_SOUL_STONES: '영혼석이 부족해요.',
  NOT_ENOUGH_STONES: '영혼석이 부족해요.',
  INVALID_UNLOCK: '해금할 수 없는 항목이에요.',
  ALREADY_UNLOCKED: '이미 해금했어요.',
  ALREADY_CLAIMED: '이미 받은 보상이에요.',
  ALREADY_OWNED: '이미 가지고 있어요.',
  MASTERY_LEVEL_TOO_LOW: '숙련 레벨이 부족해요.',
  NOT_COMPLETE: '아직 조건을 채우지 못했어요.',
  FATE_STONES_FULL: '운명석이 이미 가득 찼어요 (최대 3개).',
  FATE_DAILY_LIMIT: '오늘 충전 횟수를 다 썼어요 (하루 3회).',
  FATE_COOLDOWN: '다음 충전까지 조금 기다려 주세요 (30분 간격).',
  'permission-denied': '서버 규칙에 막혔어요. 잠시 뒤 다시 시도해 주세요.',
};

export function describeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: string } | null)?.code ?? '';
  for (const key of [raw, code, code.replace(/^firestore\//, '')]) {
    const m = MESSAGES[key];
    if (m) return m;
  }
  for (const [key, msg] of Object.entries(MESSAGES)) if (raw.includes(key)) return msg;
  if (/^(REBIRTH|NOT_MAX|NO_)/.test(raw)) return `진행할 수 없어요 (${raw})`;
  return `오류가 났어요: ${raw}`;
}
