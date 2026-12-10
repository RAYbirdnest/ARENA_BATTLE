import '../styles/prep.css';
import { MATCH_RULES } from '@augmentia/shared/data/constants';
import { JOBS } from '@augmentia/shared/data/jobs';
import { ARCANE_ARTS, ArcaneArtId } from '@augmentia/shared/data/arcaneArts';
import { ENGRAVINGS } from '@augmentia/shared/data/engravings';
import { RELICS } from '@augmentia/shared/data/relics';
import { MatchPublicState, TournamentPlayer } from '@augmentia/shared/simulation/matchDirector';

export interface PrepUiCallbacks {
  onPickDraft: (optionIndex: number) => void;
  onReroll: () => void;
  onBuyScroll: () => void;
  onSelectArt: (artId: ArcaneArtId) => void;
  onToggleReady: (ready: boolean) => void;
}

export class PrepOverlayView {
  private root: HTMLDivElement;
  /** 직전에 그린 화면 (타이머 제외). 같으면 타이머 글자만 바꿔 버튼이 다시 만들어지지 않게 한다 */
  private lastKey = '';

  constructor(parent: HTMLElement, private readonly cb: PrepUiCallbacks) {
    this.root = document.createElement('div');
    this.root.id = 'prep-overlay';
    this.root.style.display = 'none';
    parent.appendChild(this.root);
  }

  public render(state: MatchPublicState, mySlotId: number, serverNowMs: number): void {
    if (state.phase !== 'PREP') {
      this.hide();
      return;
    }

    const me = state.players.find((p) => p.slotId === mySlotId);
    if (!me || me.eliminated) {
      this.hide();
      return;
    }

    this.root.style.display = 'flex';
    const remainSec = Math.max(0, (state.phaseEndsAt - serverNowMs) / 1000).toFixed(1);

    const myPair = state.pairings.find((pr) => pr.p1Slot === mySlotId || pr.p2Slot === mySlotId);
    let oppText = '상대 배정 중...';
    let oppBadges = '';

    if (myPair) {
      if (myPair.isSpiritEcho) {
        oppText = `${myPair.echoName} (${JOBS[myPair.echoJobId ?? 'vanguard'].name})`;
        oppBadges = `<span class="prep-badge echo">영혼 잔상</span>`;
      } else {
        const oppSlot = myPair.p1Slot === mySlotId ? myPair.p2Slot : myPair.p1Slot;
        const opp = state.players.find((p) => p.slotId === oppSlot);
        if (opp) {
          oppText = `${opp.name} · ${JOBS[opp.jobId].name} · 비술: ${ARCANE_ARTS[opp.artId].name}`;
          const items = [
            ...opp.engravings.map((id) => ENGRAVINGS[id]?.name ?? id),
            ...opp.armory.map((id) => RELICS[id]?.name ?? id),
            ...(opp.mythicRelic ? [RELICS[opp.mythicRelic]?.name ?? opp.mythicRelic] : []),
          ];
          oppBadges = items.map((n) => `<span class="prep-badge">${n}</span>`).join('');
        }
      }
    }

    const hasScribe = me.engravings.includes('eng_e06');
    const scrollCost = hasScribe ? MATCH_RULES.SCROLL_DISCOUNT_GOLD : MATCH_RULES.SCROLL_COST_GOLD;
    const canBuyScroll = me.activeDraft === null && me.gold >= scrollCost;
    const lockArt = me.engravings.includes('eng_m05');

    const html = `
      <div class="prep-topbar">
        <div class="prep-round">
          <strong>R${state.round} 정비</strong>
          ${state.isMythicResonance ? '<span class="prep-mythic-tag">✨ 신화 각인 공명</span>' : ''}
          <span class="prep-timer" id="prep-timer">__TIMER__</span>
        </div>
        <div class="prep-scouting">
          <div class="scout-title">🔮 예지의 수정 (다음 상대): <strong>${oppText}</strong></div>
          <div class="scout-badges">${oppBadges || '<span class="prep-badge">보유 빌드 없음</span>'}</div>
        </div>
        <div class="prep-economy">
          <span>🔥 ${me.lifeFlame}</span>
          <span>💰 ${me.gold}G</span>
          <span>🎲 ${me.fateDice}</span>
        </div>
      </div>

      <div class="prep-center">
        ${me.activeDraft ? this.renderDraftCards(me) : this.renderIdleBuildPanel(me)}
      </div>

      <div class="prep-bottom">
        <div class="prep-arts">
          <span class="art-label">고유 비술(F):</span>
          ${me.unlockedArts.map((id) => {
            const art = ARCANE_ARTS[id as ArcaneArtId];
            if (!art) return '';
            const active = me.artId === art.id ? 'active' : '';
            return `<button class="prep-art-btn ${active}" data-art-id="${art.id}" ${lockArt ? 'disabled' : ''}>${art.name}</button>`;
          }).join('')}
        </div>

        <div class="prep-actions">
          <button id="btn-buy-scroll" class="prep-btn gold" ${canBuyScroll ? '' : 'disabled'}>
            📜 스크롤 구매 (${scrollCost}G) · 천장 ${me.scrollPity}/${MATCH_RULES.SCROLL_PITY_THRESHOLD}
          </button>
          <button id="btn-ready" class="prep-btn ${me.ready ? 'ready-on' : 'primary'}" ${me.activeDraft ? 'disabled' : ''}>
            ${me.ready ? '✅ 준비 완료 (단축 대기)' : '⚔️ 전투 준비 완료'}
          </button>
        </div>
      </div>
    `;

    if (html !== this.lastKey) {
      this.lastKey = html;
      this.root.innerHTML = html;
      this.bindEvents(me);
    }
    const timer = this.root.querySelector<HTMLElement>('#prep-timer');
    if (timer) timer.textContent = `${remainSec}s`;
  }

  public hide(): void {
    this.root.style.display = 'none';
    this.lastKey = '';
  }

  private renderDraftCards(me: TournamentPlayer): string {
    const draft = me.activeDraft!;
    const titleMap = {
      ENGRAVING: '고대 각인 선택',
      ARMORY: '무구 상자 개봉',
      MYTHIC_RELIC: '신화 성물함 개봉',
      SCROLL: '마법 스크롤 선택',
    };

    return `
      <div class="draft-header">
        <h3>${titleMap[draft.kind]}</h3>
        <button id="btn-reroll" class="prep-btn" ${me.fateDice > 0 ? '' : 'disabled'}>
          🎲 운명의 주사위 (${me.fateDice})
        </button>
      </div>
      <div class="draft-grid">
        ${draft.options.map((opt, idx) => `
          <button class="draft-card tier-${opt.tier.toLowerCase()} ${opt.recommended ? 'recommended' : ''}" data-draft-idx="${idx}">
            ${opt.recommended ? `<div class="card-reco">추천${opt.recommendReason ? ` · ${opt.recommendReason}` : ''}</div>` : ''}
            <div class="card-tier">${opt.tier}${opt.tagLabel ? ` · ${opt.tagLabel}` : ''}</div>
            <div class="card-name">${opt.name}</div>
            <div class="card-desc">${opt.desc}</div>
          </button>
        `).join('')}
      </div>
    `;
  }

  private renderIdleBuildPanel(me: TournamentPlayer): string {
    const engs = me.engravings.map((id) => ENGRAVINGS[id]?.name ?? id).join(', ') || '없음';
    const items = [
      ...me.armory.map((id) => RELICS[id]?.name ?? id),
      ...(me.mythicRelic ? [`★ ${RELICS[me.mythicRelic]?.name}`] : []),
    ].join(', ') || '없음';
    return `
      <div class="idle-summary">
        <div><strong>내 각인:</strong> ${engs}</div>
        <div><strong>장착 무구/성물:</strong> ${items}</div>
        <div><strong>누적 스크롤:</strong> ${me.scrolls.length}장</div>
        <p class="idle-hint">남는 골드로 스크롤을 구매하거나 고유 비술을 교체한 뒤 [전투 준비 완료]를 누르세요.</p>
      </div>
    `;
  }

  private bindEvents(me: TournamentPlayer): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-draft-idx]').forEach((btn) => {
      btn.onclick = () => this.cb.onPickDraft(Number(btn.dataset.draftIdx));
    });

    const rerollBtn = this.root.querySelector<HTMLButtonElement>('#btn-reroll');
    if (rerollBtn) rerollBtn.onclick = () => this.cb.onReroll();

    const scrollBtn = this.root.querySelector<HTMLButtonElement>('#btn-buy-scroll');
    if (scrollBtn) scrollBtn.onclick = () => this.cb.onBuyScroll();

    const readyBtn = this.root.querySelector<HTMLButtonElement>('#btn-ready');
    if (readyBtn) readyBtn.onclick = () => this.cb.onToggleReady(!me.ready);

    this.root.querySelectorAll<HTMLButtonElement>('[data-art-id]').forEach((btn) => {
      btn.onclick = () => this.cb.onSelectArt(btn.dataset.artId as ArcaneArtId);
    });
  }
}