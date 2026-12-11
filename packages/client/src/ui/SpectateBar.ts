// =============================================================================
// 관전 막대: ◀ 이름A vs 이름B ▶ · 내 판
// 내 판이 끝났거나 탈락했을 때 (전투 · 결과 단계) 화면 위쪽에 뜬다.
// 이름을 누르면 그 선수의 빌드 카드 (data-build-slot — main.ts가 처리)
// =============================================================================

import '../styles/matchinfo.css';
import { SpectateRingInfo } from '@augmentia/shared/protocol/transport';
import { escapeHtml } from './html';

export interface SpectateEntry {
  /** null이면 내 링 */
  ringId: string | null;
  slots: readonly [number, number];
  names: Readonly<Record<number, string>>;
  winnerSlot: number;
  /** 끝났나 (영혼 잔상 승리처럼 승자 번호로 알기 어려울 때) */
  ended?: boolean;
}

export class SpectateBar {
  private root: HTMLDivElement;
  private lastHtml = '';
  private entries: SpectateEntry[] = [];
  private current: string | null = null;

  constructor(private readonly onSelect: (ringId: string | null) => void) {
    this.root = document.createElement('div');
    this.root.id = 'spectate-bar';
    this.root.addEventListener('click', (e) => {
      const t = e.target instanceof Element ? e.target : null;
      if (!t) return;
      if (t.closest('[data-spec-prev]')) this.step(-1);
      else if (t.closest('[data-spec-next]')) this.step(1);
      else if (t.closest('[data-spec-mine]')) this.onSelect(null);
    });
    document.body.appendChild(this.root);
  }

  /** entries: 내 링(있으면 맨 앞) + 다른 링들. current: 지금 보는 링 (내 링이면 null) */
  render(myRing: SpectateEntry | null, others: SpectateRingInfo[], current: string | null): void {
    this.entries = [...(myRing ? [myRing] : []), ...others.map((o) => ({ ...o, ringId: o.ringId as string | null }))];
    this.current = current;
    const cur = this.entries.find((e) => e.ringId === current) ?? this.entries[0];
    if (!cur || others.length === 0) {
      this.hide();
      return;
    }
    const [a, b] = cur.slots;
    const nm = (slot: number) => {
      const won = cur.winnerSlot === slot;
      return `<a class="sb-name ${won ? 'won' : ''}" data-build-slot="${slot}">${won ? '🏆 ' : ''}${escapeHtml(cur.names[slot] ?? '?')}</a>`;
    };
    const state = cur.ended || cur.winnerSlot >= 0 ? '끝남' : '진행 중';
    const idx = this.entries.indexOf(cur) + 1;
    const html = `
      <button class="sb-btn" data-spec-prev title="이전 판">◀</button>
      <span class="sb-label">
        <span class="sb-tag">${cur.ringId === null ? '내 판' : `👀 관전 ${idx}/${this.entries.length}`}</span>
        ${nm(a)} <span class="sb-vs">vs</span> ${nm(b)}
        <span class="sb-state">${state}</span>
      </span>
      <button class="sb-btn" data-spec-next title="다음 판">▶</button>
      ${myRing && current !== null ? '<button class="sb-btn sb-mine" data-spec-mine>내 판</button>' : ''}`;
    this.root.classList.add('open');
    if (html !== this.lastHtml) {
      this.lastHtml = html;
      this.root.innerHTML = html;
    }
  }

  hide(): void {
    this.root.classList.remove('open');
    this.lastHtml = '';
  }

  private step(dir: number): void {
    const n = this.entries.length;
    if (n === 0) return;
    const i = Math.max(0, this.entries.findIndex((e) => e.ringId === this.current));
    const next = this.entries[(i + dir + n) % n];
    if (next) this.onSelect(next.ringId);
  }
}
