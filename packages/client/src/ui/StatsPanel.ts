// =============================================================================
// 스탯 창 (📊 버튼 · PC는 Tab · 모바일은 선수 탭)
//  - 전투: 나와 상대. 상대는 보일 때만 실시간, 안 보이면 마지막으로 본 값
//  - 관전: 두 선수 모두 실시간
//  - 정비: 다음 라운드 내 예상 스탯
// 버프 · 디버프로 라운드 시작 값과 달라진 칸(공속 · 흡혈 · 이속)은 초록 / 빨강
// =============================================================================

import '../styles/matchinfo.css';
import { ReadStats } from '@augmentia/shared/domain/ringState';
import { escapeHtml } from './html';

export interface StatsColumn {
  name: string;
  /** 직업 등 한 줄 설명 */
  sub: string;
  /** 실시간 · n초 전 확인 등 */
  note: string;
  stats: ReadStats | null;
  mine: boolean;
  /** 지금 안 보여서 오래된 값 */
  stale: boolean;
}

export interface StatsData {
  title: string;
  columns: StatsColumn[];
  /** 준 · 받은 피해 줄을 보일지 (전투 · 관전) */
  showDamage: boolean;
  footer?: string;
}

interface Row {
  label: string;
  tip: string;
  val: (s: ReadStats) => string;
  /** 라운드 시작 값과의 차이 (양수 버프 · 음수 디버프) */
  diff?: (s: ReadStats) => number;
}

const fmt = (n: number) => Math.round(n).toLocaleString('ko-KR');

const ROWS: Row[] = [
  { label: '최대 체력', tip: '라운드마다 조금씩 늘어나요', val: (s) => fmt(s.maxHp) },
  { label: '공격력', tip: '물리 평타 · 스킬 피해', val: (s) => fmt(s.ad) },
  { label: '주문력', tip: '마법 스킬 · 소환수 피해', val: (s) => fmt(s.ap) },
  { label: '방어력', tip: '받는 물리 피해 감소', val: (s) => fmt(s.armor) },
  { label: '마법 저항', tip: '받는 마법 피해 감소', val: (s) => fmt(s.mr) },
  { label: '공격 속도', tip: '1초에 평타 몇 번', val: (s) => s.atkSpd.toFixed(2), diff: (s) => (Math.abs(s.atkSpd - s.baseAtkSpd) < 0.005 ? 0 : s.atkSpd - s.baseAtkSpd) },
  { label: '스킬 가속', tip: '높을수록 스킬 쿨타임이 짧아요', val: (s) => fmt(s.haste) },
  { label: '치명타', tip: '치명타 확률', val: (s) => `${s.critPct}%` },
  { label: '치명타 피해', tip: '치명타일 때 피해 배율', val: (s) => `${s.critMultPct}%` },
  { label: '관통', tip: '상대 방어력 · 마법 저항 무시 비율', val: (s) => `${s.penPct}%` },
  { label: '흡혈', tip: '준 피해의 일부를 체력으로', val: (s) => `${s.vampPct}%`, diff: (s) => s.vampPct - s.baseVampPct },
  { label: '이동 속도', tip: '둔화 · 가속 반영 (평타 뒤 잠깐 느려지는 것은 제외)', val: (s) => fmt(s.moveSpd), diff: (s) => (Math.abs(s.moveSpd - s.baseMoveSpd) < 1 ? 0 : s.moveSpd - s.baseMoveSpd) },
  { label: '강인함', tip: '기절 · 둔화 같은 상태이상 시간 감소', val: (s) => `${s.tenacityPct}%` },
  { label: '사거리', tip: '평타 사거리', val: (s) => fmt(s.range) },
];

const DAMAGE_ROWS: Row[] = [
  { label: '준 피해', tip: '이번 판에 준 피해', val: (s) => fmt(s.dealt) },
  { label: '받은 피해', tip: '이번 판에 받은 피해', val: (s) => fmt(s.taken) },
];

export class StatsPanel {
  private root: HTMLDivElement;
  private timer = 0;
  private lastHtml = '';

  constructor(private readonly getData: () => StatsData | null) {
    this.root = document.createElement('div');
    this.root.id = 'stats-panel';
    this.root.addEventListener('click', (e) => {
      if (e.target instanceof Element && e.target.closest('[data-stats-close]')) this.close();
    });
    document.body.appendChild(this.root);
  }

  get isOpen(): boolean {
    return this.root.classList.contains('open');
  }

  open(): void {
    this.root.classList.add('open');
    this.refresh();
    window.clearInterval(this.timer);
    this.timer = window.setInterval(() => this.refresh(), 300);
  }

  close(): void {
    this.root.classList.remove('open');
    window.clearInterval(this.timer);
    this.timer = 0;
    this.lastHtml = '';
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  private refresh(): void {
    const d = this.getData();
    const html = d ? this.html(d) : `
      <div class="sp-head"><strong>📊 스탯</strong><button class="sp-x" data-stats-close>✕</button></div>
      <div class="sp-empty">지금은 볼 스탯이 없어요</div>`;
    if (html !== this.lastHtml) {
      this.lastHtml = html;
      this.root.innerHTML = html;
    }
  }

  private html(d: StatsData): string {
    const cols = d.columns;
    const rows = d.showDamage ? [...ROWS, ...DAMAGE_ROWS] : ROWS;
    const head = cols.map((c) => `
      <th class="${c.mine ? 'mine' : 'enemy'}">
        <div class="sp-name">${escapeHtml(c.name)}</div>
        <div class="sp-sub">${escapeHtml(c.sub)}</div>
        <div class="sp-note ${c.stale ? 'stale' : ''}">${escapeHtml(c.note)}</div>
      </th>`).join('');
    const body = rows.map((r, i) => {
      const cells = cols.map((c) => {
        if (!c.stats) return '<td class="dim">—</td>';
        const diff = r.diff?.(c.stats) ?? 0;
        const cls = [diff > 0 ? 'buff' : diff < 0 ? 'debuff' : '', c.stale ? 'dim' : ''].join(' ');
        return `<td class="${cls}">${r.val(c.stats)}</td>`;
      }).join('');
      return `<tr class="${i === ROWS.length ? 'sp-sep' : ''}"><th title="${escapeHtml(r.tip)}">${r.label}</th>${cells}</tr>`;
    }).join('');
    return `
      <div class="sp-head"><strong>${escapeHtml(d.title)}</strong><button class="sp-x" data-stats-close>✕</button></div>
      <table class="sp-table"><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table>
      <div class="sp-foot">${d.footer ? `${escapeHtml(d.footer)} · ` : ''}<span class="buff">초록</span> 버프 · <span class="debuff">빨강</span> 디버프</div>`;
  }
}
