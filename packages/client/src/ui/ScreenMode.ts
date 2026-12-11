// =============================================================================
// 모바일 화면: 전체 화면 · 화면 방향 고정 · 홈 화면에 추가 안내
//
// - 전체 화면: ⛶ 버튼(경기 상단 · 로비) 또는 경기 시작 때 자동(모바일, 옵션)
// - 화면 방향: 옵션의 자동 · 가로 · 세로. 브라우저 규칙상 전체 화면이나 홈 화면 앱에서만 고정된다
// - 홈 화면에 추가: 안드로이드 크롬은 설치 버튼, 아이폰은 '공유 → 홈 화면에 추가' 안내 (닫으면 다시 안 띄움)
// =============================================================================

import { settings } from '../settings';

const INSTALL_DISMISS_KEY = 'augmentia.installDismissed';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallOffer = { kind: 'prompt'; run: () => Promise<void> } | { kind: 'ios' } | null;

const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

/** 홈 화면 앱으로 실행 중인가 (주소창 없음) */
export function isStandalone(): boolean {
  return (
    window.matchMedia('(display-mode: fullscreen)').matches ||
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function canFullscreen(): boolean {
  return typeof document.documentElement.requestFullscreen === 'function' && document.fullscreenEnabled !== false;
}

export function isFullscreen(): boolean {
  return !!document.fullscreenElement;
}

/** 옵션의 화면 방향을 적용 (전체 화면 · 홈 화면 앱이 아니면 브라우저가 거절 → 무시) */
export async function applyOrientation(): Promise<void> {
  const o = (screen as Screen & { orientation?: ScreenOrientation & { lock?: (o: string) => Promise<void>; unlock?: () => void } }).orientation;
  if (!o) return;
  const want = settings.get().orientation;
  try {
    if (want === 'auto') o.unlock?.();
    else if (isFullscreen() || isStandalone()) await o.lock?.(want);
  } catch {
    /* 지원하지 않는 기기 */
  }
}

export async function enterFullscreen(): Promise<void> {
  if (isFullscreen() || !canFullscreen()) return;
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
  } catch {
    return;
  }
  await applyOrientation();
}

export async function toggleFullscreen(): Promise<void> {
  if (isFullscreen()) {
    try {
      await document.exitFullscreen();
    } catch {
      /* 무시 */
    }
    return;
  }
  await enterFullscreen();
}

/** 경기를 시작할 때 (버튼을 누른 직후라 브라우저가 전체 화면을 허락한다) */
export function onMatchStartGesture(): void {
  if (isTouch() && !isStandalone() && settings.get().autoFullscreen) void enterFullscreen();
}

class ScreenMode {
  private deferred: InstallPromptEvent | null = null;
  private listener: ((o: InstallOffer) => void) | null = null;

  install(): void {
    document.body.classList.toggle('can-fullscreen', canFullscreen() && !isStandalone());
    document.addEventListener('fullscreenchange', () => {
      document.body.classList.toggle('is-fullscreen', isFullscreen());
      void applyOrientation();
    });
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      this.deferred = e as InstallPromptEvent;
      this.emit();
    });
    window.addEventListener('appinstalled', () => {
      this.deferred = null;
      this.emit();
    });
    document.addEventListener('click', (e) => {
      if (e.target instanceof Element && e.target.closest('[data-fullscreen]')) void toggleFullscreen();
    });
    settings.subscribe(() => void applyOrientation());
    if (isStandalone()) void applyOrientation();
  }

  /** 로비 위쪽 '홈 화면에 추가' 줄 (StatusUI가 그림) */
  onOffer(cb: (o: InstallOffer) => void): void {
    this.listener = cb;
    this.emit();
  }

  dismissOffer(): void {
    try {
      localStorage.setItem(INSTALL_DISMISS_KEY, '1');
    } catch {
      /* 무시 */
    }
    this.emit();
  }

  private emit(): void {
    this.listener?.(this.offer());
  }

  private offer(): InstallOffer {
    if (!isTouch() || isStandalone()) return null;
    try {
      if (localStorage.getItem(INSTALL_DISMISS_KEY) === '1') return null;
    } catch {
      /* 무시 */
    }
    if (this.deferred) {
      const ev = this.deferred;
      return {
        kind: 'prompt',
        run: async () => {
          await ev.prompt();
          await ev.userChoice.catch(() => undefined);
          this.deferred = null;
          this.emit();
        },
      };
    }
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    return ios ? { kind: 'ios' } : null;
  }
}

export const screenMode = new ScreenMode();
