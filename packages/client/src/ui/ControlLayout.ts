// =============================================================================
// 모바일 조작 버튼 배치 (옵션 → 조작 → 버튼 배치 편집)
//
// 이동 조이스틱 · 공격 스틱 · 자동 사격 · 스킬 6개를 끌어서 옮기고, 크기 · 투명도 · 따라오는 조이스틱을 고른다.
// 이 기기(localStorage)에 저장하고, 위치는 세로 · 가로 화면을 따로 기억한다.
// 위치는 가까운 모서리에서 버튼 중심까지의 거리로 저장해서 화면 크기가 조금 달라도 같은 자리에 온다.
// =============================================================================

type CtrlId = 'joy' | 'attack' | 'autofire' | 'Q' | 'E' | 'R' | 'ART' | 'FLARE' | 'DASH';
type Orient = 'portrait' | 'landscape';

interface Anchor {
  ax: 'l' | 'r';
  x: number;
  ay: 't' | 'b';
  y: number;
}

interface Saved {
  joySize: number | null;
  attackSize: number | null;
  btnSize: number | null;
  /** 0.3 ~ 1 */
  opacity: number;
  floating: boolean;
  pos: Partial<Record<Orient, Partial<Record<CtrlId, Anchor>>>>;
}

const KEY = 'augmentia.controls.v1';
const DEFAULTS: Saved = { joySize: null, attackSize: null, btnSize: null, opacity: 1, floating: false, pos: {} };

const CONTROLS: { id: CtrlId; sel: string; label: string; size: 'joy' | 'attack' | 'btn' | 'auto' }[] = [
  { id: 'joy', sel: '#mobile-joy-zone', label: '이동', size: 'joy' },
  { id: 'attack', sel: '#mobile-attack', label: '공격', size: 'attack' },
  { id: 'autofire', sel: '.m-autofire', label: '자동 사격', size: 'auto' },
  { id: 'Q', sel: '[data-skill-slot="Q"]', label: 'Q', size: 'btn' },
  { id: 'E', sel: '[data-skill-slot="E"]', label: 'E', size: 'btn' },
  { id: 'R', sel: '[data-skill-slot="R"]', label: 'R', size: 'btn' },
  { id: 'ART', sel: '[data-skill-slot="ART"]', label: '비술', size: 'btn' },
  { id: 'FLARE', sel: '[data-skill-slot="FLARE"]', label: '조명', size: 'btn' },
  { id: 'DASH', sel: '[data-skill-slot="DASH"]', label: '대쉬', size: 'btn' },
];

/** 인라인으로 바꾸는 스타일 (원래대로 돌릴 때 지움) */
const TOUCHED = ['position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'margin'] as const;

const SLIDERS: { key: 'joySize' | 'attackSize' | 'btnSize'; label: string; min: number; max: number; sel: string }[] = [
  { key: 'joySize', label: '이동 조이스틱', min: 90, max: 190, sel: '#mobile-joy-zone' },
  { key: 'attackSize', label: '공격 스틱', min: 60, max: 130, sel: '#mobile-attack' },
  { key: 'btnSize', label: '스킬 버튼', min: 40, max: 76, sel: '[data-skill-slot="Q"]' },
];

function load(): Saved {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Saved>) };
  } catch {
    /* 무시 */
  }
  return structuredClone(DEFAULTS);
}

const orient = (): Orient => (window.innerWidth >= window.innerHeight ? 'landscape' : 'portrait');
const el = (sel: string) => document.querySelector<HTMLElement>(sel);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function toAnchor(cx: number, cy: number): Anchor {
  const w = window.innerWidth;
  const h = window.innerHeight;
  return {
    ax: cx < w / 2 ? 'l' : 'r',
    x: Math.round(cx < w / 2 ? cx : w - cx),
    ay: cy < h / 2 ? 't' : 'b',
    y: Math.round(cy < h / 2 ? cy : h - cy),
  };
}

function centerOf(a: Anchor): { x: number; y: number } {
  return { x: a.ax === 'l' ? a.x : window.innerWidth - a.x, y: a.ay === 't' ? a.y : window.innerHeight - a.y };
}

class ControlLayout {
  private saved: Saved = load();
  /** 편집 중인 값 (저장 전) */
  private work: Saved | null = null;
  private editor: HTMLDivElement | null = null;
  private drag: { id: CtrlId; pointerId: number; offX: number; offY: number } | null = null;

  constructor() {
    window.addEventListener('resize', () => {
      this.apply();
      if (this.work) this.placeHandles();
    });
  }

  get floating(): boolean {
    return (this.work ?? this.saved).floating;
  }

  /** 저장된(편집 중이면 편집 중인) 배치를 화면 버튼에 입힌다 */
  apply(): void {
    const s = this.work ?? this.saved;
    const body = document.body;
    body.style.setProperty('--ctrl-alpha', String(s.opacity));
    body.classList.toggle('joy-floating', s.floating);
    const pos = s.pos[orient()];
    for (const c of CONTROLS) {
      const node = el(c.sel);
      if (!node) continue;
      for (const k of TOUCHED) node.style.removeProperty(k);
      const size = c.size === 'joy' ? s.joySize : c.size === 'attack' ? s.attackSize : c.size === 'btn' ? s.btnSize : s.btnSize ? Math.round(s.btnSize * 0.88) : null;
      if (size) {
        node.style.width = `${size}px`;
        node.style.height = `${size}px`;
      }
      const a = pos?.[c.id];
      if (!a) continue;
      // 경기 밖에서는 버튼이 숨겨져 있어 offsetWidth가 0이다 → 스타일에 적힌 크기를 쓴다
      const cs = getComputedStyle(node);
      const w = size ?? (node.offsetWidth || parseFloat(cs.width) || 0);
      const h = size ?? (node.offsetHeight || parseFloat(cs.height) || 0);
      const ctr = centerOf(a);
      const x = clamp(ctr.x, w / 2 + 2, window.innerWidth - w / 2 - 2);
      const y = clamp(ctr.y, h / 2 + 2, window.innerHeight - h / 2 - 2);
      node.style.position = 'fixed';
      node.style.margin = '0';
      node.style.left = `${x - w / 2}px`;
      node.style.top = `${y - h / 2}px`;
      node.style.right = 'auto';
      node.style.bottom = 'auto';
    }
    // 위치를 안 옮긴 화면 방향에서도 커진 버튼이 겹치지 않게 칸 너비를 맞춘다
    const grid = el('#mobile-buttons');
    if (grid) grid.style.gridTemplateColumns = s.btnSize ? `repeat(3, ${s.btnSize}px)` : '';
    // 손잡이 크기도 비례
    const joy = el('#mobile-joy-zone');
    const jk = el('#mobile-joy-knob');
    if (joy && jk) jk.style.width = jk.style.height = s.joySize ? `${Math.round(s.joySize * 0.36)}px` : '';
    const atk = el('#mobile-attack');
    const ak = el('#mobile-attack-knob');
    if (atk && ak) ak.style.width = ak.style.height = s.attackSize ? `${Math.round(s.attackSize * 0.62)}px` : '';
  }

  // ---------------------------------------------------------------- 편집 화면

  openEditor(): void {
    this.work = structuredClone(this.saved);
    document.body.classList.add('ctrl-edit');
    if (!this.editor) {
      this.editor = document.createElement('div');
      this.editor.id = 'ctrl-editor';
      this.editor.addEventListener('pointerdown', (e) => this.onDown(e));
      this.editor.addEventListener('pointermove', (e) => this.onMove(e));
      this.editor.addEventListener('pointerup', (e) => this.onUp(e));
      this.editor.addEventListener('pointercancel', (e) => this.onUp(e));
      this.editor.addEventListener('input', (e) => this.onInput(e));
      this.editor.addEventListener('click', (e) => this.onClick(e));
      document.body.appendChild(this.editor);
    }
    this.apply();
    this.render();
  }

  private close(): void {
    this.work = null;
    this.drag = null;
    document.body.classList.remove('ctrl-edit');
    if (this.editor) this.editor.innerHTML = '';
    this.apply();
  }

  private render(): void {
    const w = this.work;
    if (!this.editor || !w) return;
    const cur = (key: (typeof SLIDERS)[number]['key'], sel: string) => w[key] ?? (el(sel)?.offsetWidth || 56);
    this.editor.innerHTML = `
      <div class="ce-panel">
        <div class="ce-title">📱 버튼 배치 편집 <small>${orient() === 'portrait' ? '세로 화면' : '가로 화면'}</small></div>
        <p class="ce-hint">버튼을 끌어서 옮겨요. 세로 · 가로 화면은 따로 저장돼요.</p>
        <div class="ce-grid">
          ${SLIDERS.map((sl) => `
            <label class="ce-row"><span>${sl.label} <em data-ce-val="${sl.key}">${cur(sl.key, sl.sel)}</em></span>
              <input type="range" min="${sl.min}" max="${sl.max}" step="2" value="${cur(sl.key, sl.sel)}" data-ce-size="${sl.key}" /></label>`).join('')}
          <label class="ce-row"><span>투명도 <em data-ce-val="opacity">${Math.round(w.opacity * 100)}%</em></span>
            <input type="range" min="30" max="100" step="5" value="${Math.round(w.opacity * 100)}" data-ce-opacity /></label>
        </div>
        <label class="ce-row ce-toggle"><span>따라오는 조이스틱<small>화면 왼쪽 아무 데나 누르면 그 자리에 조이스틱</small></span>
          <input type="checkbox" data-ce-floating ${w.floating ? 'checked' : ''} /></label>
        <div class="ce-actions">
          <button data-ce-reset>기본값</button>
          <button data-ce-cancel>취소</button>
          <button class="primary" data-ce-save>저장</button>
        </div>
      </div>
      ${CONTROLS.map((c) => `<div class="ce-handle" data-ce-id="${c.id}"><span>${c.label}</span></div>`).join('')}`;
    this.placeHandles();
  }

  /** 각 버튼 위에 끌기 손잡이를 겹친다 (실제 버튼은 눌리지 않게) */
  private placeHandles(): void {
    if (!this.editor) return;
    for (const c of CONTROLS) {
      const h = this.editor.querySelector<HTMLElement>(`[data-ce-id="${c.id}"]`);
      const r = el(c.sel)?.getBoundingClientRect();
      if (!h) continue;
      if (!r || r.width === 0) {
        h.style.display = 'none';
        continue;
      }
      h.style.display = '';
      h.style.left = `${r.left}px`;
      h.style.top = `${r.top}px`;
      h.style.width = `${r.width}px`;
      h.style.height = `${r.height}px`;
    }
  }

  /** 처음 바꿀 때 지금 자리를 모두 고정 (하나만 옮겨도 나머지가 밀리지 않게) */
  private freeze(): void {
    const w = this.work;
    if (!w) return;
    const o = orient();
    const pos = { ...(w.pos[o] ?? {}) };
    for (const c of CONTROLS) {
      if (pos[c.id]) continue;
      const r = el(c.sel)?.getBoundingClientRect();
      if (r && r.width > 0) pos[c.id] = toAnchor(r.left + r.width / 2, r.top + r.height / 2);
    }
    w.pos = { ...w.pos, [o]: pos };
  }

  private onDown(e: PointerEvent): void {
    const h = (e.target as HTMLElement).closest<HTMLElement>('[data-ce-id]');
    if (!h || !this.work) return;
    e.preventDefault();
    this.freeze();
    const r = h.getBoundingClientRect();
    this.drag = { id: h.dataset.ceId as CtrlId, pointerId: e.pointerId, offX: e.clientX - (r.left + r.width / 2), offY: e.clientY - (r.top + r.height / 2) };
    h.classList.add('dragging');
    try {
      h.setPointerCapture(e.pointerId);
    } catch {
      /* 무시 */
    }
  }

  private onMove(e: PointerEvent): void {
    const d = this.drag;
    const w = this.work;
    if (!d || !w || e.pointerId !== d.pointerId) return;
    e.preventDefault();
    const o = orient();
    w.pos = { ...w.pos, [o]: { ...(w.pos[o] ?? {}), [d.id]: toAnchor(e.clientX - d.offX, e.clientY - d.offY) } };
    this.apply();
    this.placeHandles();
  }

  private onUp(e: PointerEvent): void {
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    this.editor?.querySelector(`[data-ce-id="${this.drag.id}"]`)?.classList.remove('dragging');
    this.drag = null;
  }

  private onInput(e: Event): void {
    const t = e.target as HTMLInputElement;
    const w = this.work;
    if (!w) return;
    const sizeKey = t.dataset.ceSize as (typeof SLIDERS)[number]['key'] | undefined;
    if (sizeKey) {
      this.freeze();
      w[sizeKey] = Number(t.value);
      this.setVal(sizeKey, t.value);
    } else if (t.hasAttribute('data-ce-opacity')) {
      w.opacity = Number(t.value) / 100;
      this.setVal('opacity', `${t.value}%`);
    } else if (t.hasAttribute('data-ce-floating')) {
      w.floating = t.checked;
    }
    this.apply();
    this.placeHandles();
  }

  private setVal(key: string, v: string): void {
    const n = this.editor?.querySelector(`[data-ce-val="${key}"]`);
    if (n) n.textContent = v;
  }

  private onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    if (t.closest('[data-ce-save]') && this.work) {
      this.saved = this.work;
      try {
        localStorage.setItem(KEY, JSON.stringify(this.saved));
      } catch {
        /* 저장 못 해도 이번 접속 동안은 적용 */
      }
      this.close();
    } else if (t.closest('[data-ce-cancel]')) {
      this.close();
    } else if (t.closest('[data-ce-reset]') && this.work) {
      // 이 화면 방향의 위치 · 크기 · 투명도 · 조이스틱을 기본으로 (다른 방향 위치는 그대로)
      const o = orient();
      const pos = { ...this.work.pos };
      delete pos[o];
      this.work = { ...structuredClone(DEFAULTS), pos };
      this.apply();
      this.render();
    }
  }
}

export const controlLayout = new ControlLayout();
