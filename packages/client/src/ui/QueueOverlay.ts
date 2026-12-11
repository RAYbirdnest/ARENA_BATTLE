// =============================================================================
// 온라인 매칭 대기 화면: 모인 사람 수 · 시작까지 남은 시간 · 취소
// =============================================================================

import type { QueueStatus } from '../net/online/Matchmaker';
import { getServerNowMs } from '../net/firebaseClient';

export class QueueOverlay {
  private root: HTMLDivElement;
  private timer = 0;
  private status: QueueStatus | null = null;
  private onCancel: (() => void) | null = null;
  private partySize = 1;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'queue-overlay';
    this.root.addEventListener('click', (e) => {
      if (e.target instanceof Element && e.target.closest('[data-queue-cancel]')) {
        this.onCancel?.();
        this.close();
      }
    });
    document.body.appendChild(this.root);
  }

  open(partySize: number, onCancel: () => void): void {
    this.partySize = partySize;
    this.onCancel = onCancel;
    this.status = null;
    this.root.classList.add('open');
    this.render();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.render(), 250);
  }

  update(s: QueueStatus): void {
    this.status = s;
    this.render();
  }

  close(): void {
    window.clearInterval(this.timer);
    this.root.classList.remove('open');
    this.onCancel = null;
  }

  private render(): void {
    const s = this.status;
    const left = s ? Math.max(0, Math.ceil((s.startAt - getServerNowMs()) / 1000)) : null;
    const count = s?.count ?? 0;
    const dots = Array.from({ length: 8 }, (_, i) => `<i class="${i < count ? 'on' : ''}"></i>`).join('');
    this.root.innerHTML = `
      <div class="queue-card" role="dialog" aria-label="매칭 중">
        <div class="queue-spinner"></div>
        <h3>${s ? (left === 0 ? '곧 시작해요…' : '함께할 사람을 모으는 중') : '매치를 찾는 중…'}</h3>
        ${s ? `<div class="queue-dots">${dots}</div>
        <p class="queue-count"><b>${count}</b> / 8명${left !== null && left > 0 ? ` · <b>${left}</b>초 뒤 시작` : ''}</p>` : ''}
        <p class="queue-hint">빈자리는 봇이 채워요${this.partySize > 1 ? ` · 파티 ${this.partySize}명이 같이 들어가요` : ''}</p>
        <button class="queue-cancel" data-queue-cancel>취소</button>
      </div>`;
  }
}
