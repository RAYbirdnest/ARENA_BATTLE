// =============================================================================
// 서버 상태 화면: 점검 화면 · 로비 공지 · 새 버전 안내 · 연결 끊김 표시
//
// 점검: 로비에 있으면 바로 점검 화면, 경기 중이면 위쪽 안내만 띄우고 경기가 끝나 로비로 돌아올 때 점검 화면.
// 점검이 꺼지면 새로 배포된 게임을 받도록 페이지를 새로고침한다.
// =============================================================================

import { getServerNowMs } from '../net/firebaseClient';
import { NO_STATUS, ServerStatus } from '../net/serverStatus';
import { InstallOffer, screenMode } from './ScreenMode';

const NOTICE_SEEN_KEY = 'augmentia.noticeSeen';
const DEFAULT_MAINT_MSG = '더 나은 게임을 위해 서버를 점검하고 있어요. 잠시 뒤에 다시 와 주세요.';

/** 공지 문구마다 다른 짧은 값 (닫은 공지를 기억하는 데만 씀) */
function hashText(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return String(h >>> 0);
}

function fmtKst(ms: number): string {
  return new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(ms);
}

function fmtLeft(ms: number): string {
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `약 ${min}분 남음`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `약 ${h}시간${m > 0 ? ` ${m}분` : ''} 남음`;
}

export class StatusUI {
  private status: ServerStatus = NO_STATUS;
  private inMatch = false;
  private maintShown = false;
  private newVersion = false;
  private install: InstallOffer = null;
  private tick = 0;

  private readonly maint: HTMLDivElement;
  private readonly bars: HTMLDivElement;
  private readonly matchBanner: HTMLDivElement;
  private readonly conn: HTMLDivElement;

  private everConnected = false;
  private connTimer = 0;
  private connLost = false;

  constructor() {
    this.maint = document.createElement('div');
    this.maint.id = 'maint-screen';
    this.maint.className = 'sys-screen';
    this.bars = document.createElement('div');
    this.bars.id = 'sys-bars';
    this.matchBanner = document.createElement('div');
    this.matchBanner.id = 'maint-match-banner';
    this.conn = document.createElement('div');
    this.conn.id = 'conn-pill';
    document.body.append(this.maint, this.bars, this.matchBanner, this.conn);

    this.bars.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('[data-notice-close]')) {
        try {
          localStorage.setItem(NOTICE_SEEN_KEY, hashText(this.status.notice));
        } catch {
          /* 기억 못 해도 이번 접속 동안은 닫힘 */
        }
        this.renderBars();
      } else if (t.closest('[data-reload]')) {
        location.reload();
      } else if (t.closest('[data-install]') && this.install?.kind === 'prompt') {
        void this.install.run();
      } else if (t.closest('[data-install-close]')) {
        screenMode.dismissOffer();
      }
    });
    window.addEventListener('resize', () => this.syncBarHeight());
    window.addEventListener('offline', () => this.setConnected(false, true));
    screenMode.onOffer((o) => {
      this.install = o;
      this.renderBars();
    });
  }

  get isMaintenance(): boolean {
    return this.status.maintenance;
  }

  setStatus(next: ServerStatus): void {
    const wasOn = this.status.maintenance;
    this.status = next;
    // 점검 화면을 보고 있다가 점검이 끝나면 새 게임을 받도록 새로고침
    if (wasOn && !next.maintenance && this.maintShown) {
      this.maint.innerHTML = `<div class="sys-card"><div class="sys-icon">✅</div><h2>점검이 끝났어요</h2><p class="sys-msg">게임을 다시 불러올게요…</p></div>`;
      window.setTimeout(() => location.reload(), 1200);
      return;
    }
    this.render();
  }

  setInMatch(on: boolean): void {
    this.inMatch = on;
    this.render();
  }

  showNewVersion(): void {
    this.newVersion = true;
    this.renderBars();
  }

  /** RTDB 연결 표시. 잠깐 끊기는 건 무시하고 3초 넘게 끊기면 띄운다 */
  setConnected(connected: boolean, immediate = false): void {
    window.clearTimeout(this.connTimer);
    if (connected) {
      this.everConnected = true;
      if (this.connLost) {
        this.connLost = false;
        this.conn.className = 'show ok';
        this.conn.textContent = '📡 다시 연결됐어요';
        this.connTimer = window.setTimeout(() => {
          this.conn.className = '';
        }, 2000);
      } else {
        this.conn.className = '';
      }
      return;
    }
    this.connTimer = window.setTimeout(
      () => {
        this.connLost = true;
        this.conn.className = 'show';
        this.conn.textContent = navigator.onLine === false ? '📡 인터넷 연결이 끊겼어요 · 다시 연결하는 중…' : '📡 서버 연결이 끊겼어요 · 다시 연결하는 중…';
      },
      immediate ? 0 : this.everConnected ? 3000 : 10_000,
    );
  }

  // ---------------------------------------------------------------- 그리기

  private render(): void {
    const s = this.status;
    const showScreen = s.maintenance && !this.inMatch;
    this.maintShown = showScreen;
    this.maint.classList.toggle('open', showScreen);
    window.clearInterval(this.tick);
    if (showScreen) {
      this.renderMaint();
      if (s.endsAt) this.tick = window.setInterval(() => this.renderMaint(), 15_000);
    }
    // 경기 중 점검 예고
    this.matchBanner.classList.toggle('show', s.maintenance && this.inMatch);
    this.matchBanner.textContent = '🛠️ 곧 서버 점검이 시작돼요 · 이 경기가 끝나면 로비가 닫혀요';
    this.renderBars();
  }

  private renderMaint(): void {
    const s = this.status;
    let eta = '';
    if (s.endsAt) {
      const left = s.endsAt - getServerNowMs();
      eta = left > 0 ? `예상 종료 · ${fmtKst(s.endsAt)} (${fmtLeft(left)})` : '곧 끝나요. 조금만 기다려 주세요.';
    }
    this.maint.innerHTML = `
      <div class="sys-card" role="alertdialog" aria-label="서버 점검">
        <div class="sys-icon">🛠️</div>
        <h2>서버 점검 중</h2>
        <p class="sys-msg"></p>
        ${eta ? `<p class="sys-eta">${eta}</p>` : ''}
        <p class="sys-foot">점검이 끝나면 이 화면이 저절로 새로고침돼요.</p>
      </div>`;
    const msg = this.maint.querySelector('.sys-msg');
    if (msg) msg.textContent = s.message || DEFAULT_MAINT_MSG; // 콘솔 입력 문구는 글자로만
  }

  private renderBars(): void {
    const s = this.status;
    let seen = '';
    try {
      seen = localStorage.getItem(NOTICE_SEEN_KEY) ?? '';
    } catch {
      /* 무시 */
    }
    const notice = s.notice && !s.maintenance && seen !== hashText(s.notice);
    this.bars.innerHTML = `
      ${notice ? `<div class="sys-bar ${s.noticeLevel === 'warn' ? 'warn' : ''}"><span class="sys-bar-icon">📢</span><span class="sys-bar-text"></span><button class="sys-bar-btn" data-notice-close aria-label="공지 닫기">✕</button></div>` : ''}
      ${this.newVersion ? `<div class="sys-bar new"><span class="sys-bar-icon">✨</span><span>새 버전이 나왔어요</span><button class="sys-bar-btn strong" data-reload>새로고침</button></div>` : ''}
      ${this.install && !s.maintenance ? `<div class="sys-bar install"><span class="sys-bar-icon">📲</span><span class="sys-bar-text">${
        this.install.kind === 'prompt' ? '홈 화면에 추가하면 주소창 없이 전체 화면으로 할 수 있어요' : '공유 버튼 → <b>홈 화면에 추가</b>하면 전체 화면으로 할 수 있어요'
      }</span>${this.install.kind === 'prompt' ? '<button class="sys-bar-btn strong" data-install>추가</button>' : ''}<button class="sys-bar-btn" data-install-close aria-label="닫기">✕</button></div>` : ''}`;
    const t = this.bars.querySelector('.sys-bar-text');
    if (t) t.textContent = s.notice;
    this.syncBarHeight();
  }

  /** 로비가 공지 줄만큼 아래로 내려가도록 높이를 CSS 변수로 */
  private syncBarHeight(): void {
    const h = this.bars.childElementCount > 0 ? this.bars.offsetHeight : 0;
    document.body.style.setProperty('--sysbar-h', `${h}px`);
  }
}
