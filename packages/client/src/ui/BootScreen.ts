// =============================================================================
// 처음 불러오는 화면 (index.html의 #boot-screen)
// 단계(서버 상태 → 로그인 → 프로필)를 보여 주고, 실패하면 어느 단계에서 왜 막혔는지와 [다시 시도]를 띄운다.
// =============================================================================

import { clockSkewMs } from '../net/firebaseClient';

export type BootStep = 'status' | 'auth' | 'profile' | 'lobby';

const STEP_TEXT: Record<BootStep, string> = {
  status: '서버 상태 확인 중…',
  auth: '로그인 중…',
  profile: '프로필 불러오는 중…',
  lobby: '로비 준비 중…',
};

const STEP_FAIL: Record<BootStep, string> = {
  status: '서버 상태를 확인하지 못했어요',
  auth: '로그인하지 못했어요',
  profile: '프로필을 불러오지 못했어요',
  lobby: '로비를 열지 못했어요',
};

/** 단계와 원래 오류를 함께 들고 가는 오류 */
export class BootError extends Error {
  constructor(
    readonly step: BootStep,
    readonly origin: unknown,
  ) {
    super(origin instanceof Error ? origin.message : String(origin));
  }
}

function errCode(err: unknown): string {
  const c = (err as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
}

/** 실패 원인별 안내 (사용자가 할 수 있는 것 위주) */
function hintFor(step: BootStep, err: unknown): string {
  const code = errCode(err);
  const msg = err instanceof Error ? err.message : String(err);
  if (navigator.onLine === false || /network|unavailable|offline|failed to fetch/i.test(`${code} ${msg}`)) {
    return '인터넷 연결을 확인한 뒤 다시 시도해 주세요.';
  }
  if (code === 'auth/operation-not-allowed' || code === 'auth/admin-restricted-operation') {
    return '서버에서 익명 로그인이 꺼져 있어요. (운영자: Firebase 콘솔 → Authentication → 로그인 방법 → 익명 사용 설정)';
  }
  if (code.startsWith('auth/api-key') || code === 'auth/invalid-api-key') {
    return '게임의 서버 설정 값이 잘못됐어요. (운영자: GitHub 변수 VITE_FIREBASE_* 확인)';
  }
  if (code === 'permission-denied' || /insufficient permissions/i.test(msg)) {
    const skew = clockSkewMs();
    if (skew !== null && Math.abs(skew) > 60_000) {
      const min = Math.round(Math.abs(skew) / 60_000);
      return `이 기기의 시계가 서버보다 약 ${min}분 ${skew > 0 ? '느려요' : '빨라요'}. 시계를 맞춘 뒤 다시 시도해 주세요.`;
    }
    return step === 'profile'
      ? '서버 규칙에 막혔어요. 잠시 뒤 다시 시도해 주세요. (운영자: Firestore 규칙이 배포됐는지 확인)'
      : '서버 규칙에 막혔어요. 잠시 뒤 다시 시도해 주세요.';
  }
  return '잠시 뒤 다시 시도해 주세요.';
}

class BootScreen {
  private get el(): HTMLElement | null {
    return document.getElementById('boot-screen');
  }

  step(s: BootStep): void {
    const t = this.el?.querySelector('.boot-text');
    if (t) t.textContent = STEP_TEXT[s];
  }

  done(): void {
    const el = this.el;
    if (!el) return;
    el.classList.add('hide');
    window.setTimeout(() => el.remove(), 400);
  }

  fail(err: unknown): void {
    const el = this.el;
    if (!el) return;
    const step: BootStep = err instanceof BootError ? err.step : 'lobby';
    const cause = err instanceof BootError ? err.origin : err;
    const code = errCode(cause);
    const raw = cause instanceof Error ? cause.message : String(cause);
    el.classList.add('failed');
    const card = el.querySelector('.boot-card');
    if (!card) return;
    card.innerHTML = `
      <div class="boot-logo">Augmentia<span>.io</span></div>
      <div class="boot-fail-icon">⚠️</div>
      <h2 class="boot-fail-title"></h2>
      <p class="boot-fail-hint"></p>
      <p class="boot-fail-detail"></p>
      <button class="boot-retry" type="button">다시 시도</button>`;
    const set = (sel: string, text: string) => {
      const n = card.querySelector(sel);
      if (n) n.textContent = text;
    };
    set('.boot-fail-title', STEP_FAIL[step]);
    set('.boot-fail-hint', hintFor(step, cause));
    set('.boot-fail-detail', `${step}${code ? ` · ${code}` : ''} · ${raw}`.slice(0, 240));
    card.querySelector('.boot-retry')?.addEventListener('click', () => location.reload());
  }
}

export const bootScreen = new BootScreen();
