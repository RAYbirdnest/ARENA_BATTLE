import '../styles/tooltip.css';

// =============================================================================
// 툴팁 — data-tip-title / data-tip-meta / data-tip-body 속성이 있는 요소에 설명을 띄운다.
//   - 마우스: 올리면 표시, 벗어나면 숨김
//   - 터치: 누르면 2.5초 표시 (data-tip-combat-off가 있는 요소는 전투 중엔 표시하지 않음 — 스킬 버튼)
// 요소마다 이벤트를 달지 않고 문서 전체에서 한 번만 받아서, 화면을 다시 그려도 그대로 동작한다.
// =============================================================================

export interface TipContent {
  title: string;
  /** 키 · 쿨타임 같은 짧은 정보 */
  meta?: string;
  body: string;
}

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** HTML 문자열로 버튼을 그릴 때 붙이는 툴팁 속성 */
export function tipAttrs(tip: TipContent | null | undefined): string {
  if (!tip) return '';
  return `data-tip-title="${esc(tip.title)}" data-tip-meta="${esc(tip.meta ?? '')}" data-tip-body="${esc(tip.body)}"`;
}

/** 이미 있는 요소에 툴팁 내용 지정 */
export function setTip(el: Element | null, tip: TipContent | null): void {
  if (!el) return;
  if (!tip) {
    el.removeAttribute('data-tip-title');
    return;
  }
  el.setAttribute('data-tip-title', tip.title);
  el.setAttribute('data-tip-meta', tip.meta ?? '');
  el.setAttribute('data-tip-body', tip.body);
}

class TooltipLayer {
  private box: HTMLDivElement | null = null;
  private current: HTMLElement | null = null;
  private hideTimer = 0;
  private combat = false;
  private enabled = true;

  /** 옵션에서 툴팁을 끄면 띄우지 않는다 */
  setEnabled(on: boolean): void {
    this.enabled = on;
    if (!on) this.hide();
  }

  install(): void {
    if (this.box) return;
    const box = document.createElement('div');
    box.id = 'tip';
    box.setAttribute('role', 'tooltip');
    box.innerHTML = '<strong class="tip-title"></strong><span class="tip-meta"></span><p class="tip-body"></p>';
    document.body.appendChild(box);
    this.box = box;

    const find = (t: EventTarget | null) =>
      t instanceof Element ? (t.closest('[data-tip-title]') as HTMLElement | null) : null;

    document.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse') return;
      const el = find(e.target);
      if (el && el !== this.current) this.show(el, 0);
    });
    document.addEventListener('pointerout', (e) => {
      if (e.pointerType !== 'mouse' || !this.current) return;
      const to = e.relatedTarget;
      if (!(to instanceof Node) || !this.current.contains(to)) this.hide();
    });
    // 캡처 단계: 스킬 버튼이 이벤트 전파를 막아도 먼저 받는다
    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') {
        this.hide();
        return;
      }
      const el = find(e.target);
      if (!el || (this.combat && el.hasAttribute('data-tip-combat-off'))) {
        this.hide();
        return;
      }
      this.show(el, 2500);
    }, true);
    window.addEventListener('resize', () => this.hide());
    window.addEventListener('scroll', () => this.hide(), true);
  }

  /** 전투 중이면 스킬 버튼을 눌러도 툴팁을 띄우지 않는다 */
  setCombatActive(on: boolean): void {
    this.combat = on;
    if (on && this.current?.hasAttribute('data-tip-combat-off')) this.hide();
  }

  private show(el: HTMLElement, autoHideMs: number): void {
    const box = this.box;
    if (!box || !this.enabled) return;
    this.current = el;
    (box.querySelector('.tip-title') as HTMLElement).textContent = el.dataset.tipTitle ?? '';
    const meta = box.querySelector('.tip-meta') as HTMLElement;
    meta.textContent = el.dataset.tipMeta ?? '';
    meta.style.display = meta.textContent ? '' : 'none';
    (box.querySelector('.tip-body') as HTMLElement).textContent = el.dataset.tipBody ?? '';
    box.classList.add('on');

    // 요소 위에 띄우고, 공간이 없으면 아래. 가로는 화면 안으로 맞춘다
    const r = el.getBoundingClientRect();
    const bw = box.offsetWidth;
    const bh = box.offsetHeight;
    const x = Math.min(Math.max(8, r.left + r.width / 2 - bw / 2), window.innerWidth - bw - 8);
    const above = r.top - bh - 8;
    const y = above >= 8 ? above : Math.min(r.bottom + 8, window.innerHeight - bh - 8);
    box.style.left = `${Math.round(x)}px`;
    box.style.top = `${Math.round(y)}px`;

    window.clearTimeout(this.hideTimer);
    if (autoHideMs > 0) this.hideTimer = window.setTimeout(() => this.hide(), autoHideMs);
  }

  hide(): void {
    window.clearTimeout(this.hideTimer);
    this.current = null;
    this.box?.classList.remove('on');
  }
}

export const tooltips = new TooltipLayer();
