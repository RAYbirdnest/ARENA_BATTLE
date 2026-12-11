// =============================================================================
// 새로고침 · 앱 재시작 뒤 '진행 중인 경기로 돌아가기' 안내
// =============================================================================

export class RejoinPrompt {
  private root: HTMLDivElement;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'rejoin-overlay';
    document.body.appendChild(this.root);
  }

  /** 고른 쪽을 돌려준다: true = 돌아가기, false = 포기 */
  ask(opts: { title: string; detail: string; ended: boolean }): Promise<boolean> {
    return new Promise((resolve) => {
      this.root.innerHTML = `
        <div class="queue-card" role="dialog" aria-label="진행 중인 경기">
          <div class="sys-icon">${opts.ended ? '🏁' : '⚔️'}</div>
          <h3></h3>
          <p class="queue-hint rj-detail"></p>
          <button class="boot-retry" data-rj="yes">${opts.ended ? '결과 받기' : '경기로 돌아가기'}</button>
          ${opts.ended ? '' : '<button class="queue-cancel" data-rj="no">포기하기 (보상 없음)</button>'}
        </div>`;
      const h = this.root.querySelector('h3');
      if (h) h.textContent = opts.title;
      const d = this.root.querySelector('.rj-detail');
      if (d) d.textContent = opts.detail;
      this.root.classList.add('open');
      const onClick = (e: Event) => {
        const b = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-rj]') : null;
        if (!b) return;
        this.root.removeEventListener('click', onClick);
        this.root.classList.remove('open');
        resolve(b.dataset.rj === 'yes');
      };
      this.root.addEventListener('click', onClick);
    });
  }
}
