import '../styles/result.css';
import { JobId, PROGRESSION_RULES } from '@augmentia/shared/data/constants';
import { JOBS } from '@augmentia/shared/data/jobs';
import { calculateMatchExp, calculateMatchSoulStones } from '@augmentia/shared/domain/progression';

export interface MatchSummaryInput {
  jobId: JobId;
  rank: number;
  roundWins: number;
  isDailyBonus: boolean;
  canWatchDoubleAd: boolean;
  /** 대회가 아직 진행 중 (탈락) — 정산 후 계속 관전 가능 */
  canSpectate?: boolean;
}

export class MatchResultModal {
  private root: HTMLDivElement;

  constructor(
    parent: HTMLElement,
    /** stay: 정산 후 로비로 가지 않고 계속 관전 */
    private readonly onClaim: (doubled: boolean, stay: boolean) => Promise<{ soulLevelAfter: number; masteryLevelAfter: number }>
  ) {
    this.root = document.createElement('div');
    this.root.id = 'result-modal';
    parent.appendChild(this.root);
  }

  public open(summary: MatchSummaryInput): void {
    const baseExp = calculateMatchExp({
      rank: summary.rank,
      roundWins: summary.roundWins,
      isDailyBonus: summary.isDailyBonus,
      isAdDoubled: false,
    });
    const baseStones = calculateMatchSoulStones({
      rank: summary.rank,
      roundWins: summary.roundWins,
      isAdDoubled: false,
    });

    this.root.classList.add('open');
    this.root.innerHTML = `
      <div class="result-card">
        <h2 class="result-title">${summary.rank === 1 ? '👑 아레나 우승!' : `⚔️ 최종 ${summary.rank}위`}</h2>
        <div class="result-meta">${JOBS[summary.jobId].name} · 라운드 ${summary.roundWins}승${summary.isDailyBonus ? ' · 일일 첫 3판 +50%' : ''}</div>

        <div class="result-rewards">
          <div>🌀 영혼 경험치: <strong class="result-exp-soul">+${baseExp} EXP</strong></div>
          <div>🎖️ ${JOBS[summary.jobId].name} 숙련도: <strong class="result-exp-mastery">+${baseExp} EXP</strong></div>
          <div>💎 영혼석: <strong class="result-stones">+${baseStones}</strong></div>
        </div>

        <div id="res-actions" class="result-actions">
          ${summary.canWatchDoubleAd ? `
            <button id="btn-claim-2x" class="lb-cta mythic">📺 정산 보상 2배 받기 (+${baseExp * 2} EXP / +${baseStones * 2}💎)</button>
          ` : ''}
          <button id="btn-claim-1x" class="lb-secondary">일반 수령 후 로비로</button>
          ${summary.canSpectate ? '<button id="btn-claim-watch" class="lb-secondary">👀 수령하고 남은 경기 관전</button>' : ''}
        </div>
      </div>
    `;

    const handle = async (doubled: boolean, stay = false) => {
      const box = this.root.querySelector<HTMLElement>('#res-actions')!;
      box.innerHTML = '<div class="result-saving">정산 저장 중...</div>';
      const { soulLevelAfter } = await this.onClaim(doubled, stay);
      this.close();
      if (soulLevelAfter >= PROGRESSION_RULES.MAX_SOUL_LEVEL) {
        window.alert('✨ 영혼 레벨 Lv.10 달성! [환생 제단]에서 환생 및 상위 직업 전직이 가능합니다.');
      }
    };

    const btn2x = this.root.querySelector<HTMLButtonElement>('#btn-claim-2x');
    if (btn2x) btn2x.onclick = () => void handle(true);
    this.root.querySelector<HTMLButtonElement>('#btn-claim-1x')!.onclick = () => void handle(false);
    const btnWatch = this.root.querySelector<HTMLButtonElement>('#btn-claim-watch');
    if (btnWatch) btnWatch.onclick = () => void handle(false, true);
  }

  public close(): void {
    this.root.classList.remove('open');
  }
}