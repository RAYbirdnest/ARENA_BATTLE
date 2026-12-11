// =============================================================================
// 선수 빌드 카드: 직업 · 비술 · 각인 · 무구 · 신화 성물
//  - flash: 라운드 시작 때 상대 카드를 잠깐 (자동으로 사라짐)
//  - popup: 순위판 · 관전 막대에서 이름을 누르면 (✕ · 바깥 클릭으로 닫힘)
// =============================================================================

import '../styles/matchinfo.css';
import { JobId, MATCH_RULES } from '@augmentia/shared/data/constants';
import { JOBS } from '@augmentia/shared/data/jobs';
import { ARCANE_ARTS } from '@augmentia/shared/data/arcaneArts';
import { ENGRAVINGS } from '@augmentia/shared/data/engravings';
import { RELICS } from '@augmentia/shared/data/relics';
import { MatchPublicState } from '@augmentia/shared/simulation/matchDirector';
import { escapeHtml } from './html';
import { tipAttrs } from './Tooltip';
import { relicTip } from './skillTips';
import { emblemIcon, titleName } from '../engine/rendering/cosmeticLooks';

export class BuildCard {
  private root: HTMLDivElement;
  private timer = 0;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'build-card';
    this.root.addEventListener('click', (e) => {
      if (!this.root.classList.contains('popup') || (e.target instanceof Element && e.target.closest('[data-build-close]'))) this.hide();
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.root.classList.contains('popup') && e.target instanceof Node && !this.root.contains(e.target)
        && !(e.target instanceof Element && e.target.closest('[data-build-slot]'))) this.hide();
    });
    document.body.appendChild(this.root);
  }

  /** 라운드 시작: 상대 빌드를 잠깐 */
  flash(state: MatchPublicState | null, slot: number, ms = 4500): void {
    const html = this.html(state, slot, '⚔️ 이번 상대');
    if (!html) return;
    this.show(html, false);
    this.timer = window.setTimeout(() => this.hide(), ms);
  }

  /** 이름을 눌렀을 때 */
  popup(state: MatchPublicState | null, slot: number): void {
    const html = this.html(state, slot, '🔍 빌드');
    if (html) this.show(html, true);
  }

  hide(): void {
    window.clearTimeout(this.timer);
    this.root.classList.remove('open', 'popup');
  }

  private show(html: string, popup: boolean): void {
    window.clearTimeout(this.timer);
    this.root.innerHTML = html;
    this.root.classList.toggle('popup', popup);
    this.root.classList.add('open');
  }

  private html(state: MatchPublicState | null, slot: number, heading: string): string | null {
    if (!state) return null;
    const close = '<button class="bc-x" data-build-close>✕</button>';
    if (slot === MATCH_RULES.ECHO_SLOT) {
      const pr = state.pairings.find((p) => p.isSpiritEcho);
      const job: JobId = pr?.echoJobId ?? 'vanguard';
      return `
        <div class="bc-head"><span class="bc-tag">${heading}</span>${close}</div>
        <div class="bc-name">${escapeHtml(pr?.echoName ?? '영혼 잔상')}</div>
        <div class="bc-sub">${JOBS[job].name} · 영혼 잔상 (다른 선수의 빌드를 따라 해요)</div>`;
    }
    const p = state.players.find((q) => q.slotId === slot);
    if (!p) return null;
    const badge = (text: string, cls = '', tip = '') => `<span class="bc-badge ${cls}" ${tip}>${escapeHtml(text)}</span>`;
    const engs = p.engravings.map((id) => badge(ENGRAVINGS[id]?.name ?? id));
    const relics = p.armory.map((id) => badge(RELICS[id]?.name ?? id, '', tipAttrs(relicTip(id))));
    const mythic = p.mythicRelic ? [badge(`★ ${RELICS[p.mythicRelic]?.name ?? p.mythicRelic}`, 'mythic', tipAttrs(relicTip(p.mythicRelic)))] : [];
    const line = (label: string, items: string[]) => `<div class="bc-line"><b>${label}</b>${items.length ? items.join('') : '<span class="bc-none">없음</span>'}</div>`;
    return `
      <div class="bc-head"><span class="bc-tag">${heading}</span>${close}</div>
      <div class="bc-name">${emblemIcon(p.look)} ${escapeHtml(p.name)}${p.eliminated ? ` <small>(${p.placement}위 탈락)</small>` : ''}</div>
      ${titleName(p.look) ? `<div class="bc-title">「${escapeHtml(titleName(p.look) ?? '')}」</div>` : ''}
      <div class="bc-sub">${JOBS[p.jobId].name} · 비술 ${ARCANE_ARTS[p.artId]?.name ?? p.artId} · 🔥${p.lifeFlame} · ${p.roundWins}승</div>
      ${line('각인', engs)}
      ${line('무구', [...relics, ...mythic])}
      ${p.scrolls.length > 0 ? `<div class="bc-line"><b>스크롤</b><span class="bc-none">${p.scrolls.length}장</span></div>` : ''}`;
  }
}
