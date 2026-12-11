// 토너먼트 순위판 (전투 · 결과 단계에서 화면 왼쪽에 표시)
import '../styles/standings.css';
import { JOBS } from '@augmentia/shared/data/jobs';
import { MATCH_RULES } from '@augmentia/shared/data/constants';
import { MatchPublicState } from '@augmentia/shared/simulation/matchDirector';
import { escapeHtml } from './html';
import { emblemIcon } from '../engine/rendering/cosmeticLooks';

export class StandingsView {
  private root: HTMLDivElement;
  private lastHtml = '';

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.id = 'match-standings';
    this.root.style.display = 'none';
    parent.appendChild(this.root);
  }

  render(state: MatchPublicState, mySlotId: number): void {
    if (state.phase === 'PREP' || state.phase === 'LOBBY') {
      this.hide();
      return;
    }
    const rows = [...state.players].sort((a, b) =>
      Number(a.eliminated) - Number(b.eliminated) || b.lifeFlame - a.lifeFlame || b.roundWins - a.roundWins,
    );
    const lastResult = (slot: number) => {
      const pr = state.pairings.find((p) => p.p1Slot === slot || p.p2Slot === slot);
      if (!pr || pr.winnerSlot === undefined) return '';
      return pr.winnerSlot === slot ? '<span class="st-win">승</span>' : '<span class="st-lose">패</span>';
    };
    const html = `
      <div class="st-title">R${state.round} · 생존 ${state.players.filter((p) => !p.eliminated).length}/${state.players.length}</div>
      ${rows.map((p) => `
        <div class="st-row ${p.slotId === mySlotId ? 'me' : ''} ${p.eliminated ? 'out' : ''}" data-build-slot="${p.slotId}" title="눌러서 빌드 보기">
          <span class="st-name">${emblemIcon(p.look)}${escapeHtml(p.name)}</span>
          <span class="st-job">${JOBS[p.jobId].name}</span>
          <span class="st-flame"><i style="width:${Math.max(0, (p.lifeFlame / MATCH_RULES.INITIAL_LIFE_FLAME) * 100)}%"></i></span>
          <span class="st-num">${p.eliminated ? `${p.placement}위` : `🔥${p.lifeFlame}`}</span>
          ${state.phase === 'ROUND_RESULT' ? lastResult(p.slotId) : ''}
        </div>`).join('')}
    `;
    this.root.style.display = 'block';
    if (html !== this.lastHtml) {
      this.lastHtml = html;
      this.root.innerHTML = html;
    }
  }

  hide(): void {
    this.root.style.display = 'none';
    this.lastHtml = '';
  }
}
