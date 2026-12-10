import '../styles/lobby.css';
import {
  BaseJobId,
  JOB_PROMOTION_MAP,
  JobId,
  MATCH_RULES,
  PROGRESSION_RULES,
  RebirthJobId,
} from '@augmentia/shared/data/constants';
import { JOBS } from '@augmentia/shared/data/jobs';
import { ARCANE_ARTS, ArcaneArtId, ART_UNLOCK_COST } from '@augmentia/shared/data/arcaneArts';
import { tipAttrs } from './Tooltip';
import { artTip } from './skillTips';
import { ENGRAVINGS, ENGRAVING_UNLOCK_COST } from '@augmentia/shared/data/engravings';
import { COSMETICS, getJobMasteryMilestones } from '@augmentia/shared/data/cosmetics';
import {
  calculateRebirthSoulStones,
  getEligiblePromotionJobs,
  getRequiredMasteryExp,
  getRequiredSoulExp,
} from '@augmentia/shared/domain/progression';
import { DEFAULT_JOB_LOADOUT, JOB_PALETTES } from '../engine/rendering/AssetManifest';
import { UserProfileDoc } from '../net/UserProfileRepository';
import { RANK_TIERS, rankInfo, seasonEndsAt } from '@augmentia/shared/domain/ranking';
import { BoardData, boardRatingOf, LEADERBOARD_SIZE } from '../net/leaderboard';
import { describeError } from './errorText';

export type LobbyTab = 'PLAY' | 'REBIRTH' | 'MASTERY' | 'SANCTUARY' | 'RANKING';

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface LobbyCallbacks {
  onStartMatchmaking: (opts: { region: 'asia' | 'na' | 'eu'; useFateStones: number }) => Promise<void>;
  onStartLocalPractice: () => void;
  onChangeNickname: (newName: string) => Promise<boolean>;
  onSaveLoadout: (loadout: {
    selectedJobId: JobId;
    defaultArtId: ArcaneArtId;
    cosmeticParts: { body: string; weapon: string; cloak: string | null; aura: 'none' | 'silver' | 'gold' | 'prismatic' };
  }) => Promise<void>;
  onPerformRebirth: (chosenPromotionJob?: RebirthJobId) => Promise<void>;
  onClaimMilestone: (jobId: JobId, level: 2 | 3 | 4 | 5 | 7 | 10) => Promise<void>;
  onUnlockItem: (target: { kind: 'ART'; id: ArcaneArtId } | { kind: 'ENGRAVING'; id: string }) => Promise<void>;
  onChargeFateStone: () => Promise<void>;
  onLoadLeaderboard: () => Promise<BoardData>;
}

const JOB_ORDER: JobId[] = ['vanguard', 'arcanist', 'ranger', 'berserker', 'necromancer', 'shadowblade'];

export class LobbyView {
  private root: HTMLDivElement;
  private profile: UserProfileDoc | null = null;
  private activeTab: LobbyTab = 'PLAY';
  private inspectMasteryJob: JobId = 'vanguard';
  private selectedRegion: 'asia' | 'na' | 'eu' = 'asia';
  private useFateStonesCount = 0;
  private selectedPromotionTarget: RebirthJobId | undefined;
  private matchingBusy = false;
  private board: BoardData | null = null;
  private boardLoadedAt = 0;
  private boardState: 'idle' | 'loading' | 'error' = 'idle';
  private toastMsg = '';

  constructor(parent: HTMLElement, private readonly cb: LobbyCallbacks) {
    this.root = document.createElement('div');
    this.root.id = 'lobby-root';
    parent.appendChild(this.root);
  }

  public show(profile: UserProfileDoc): void {
    this.profile = profile;
    this.inspectMasteryJob = profile.loadout.selectedJobId;
    this.useFateStonesCount = Math.min(this.useFateStonesCount, profile.economy.fateStones);
    this.root.style.display = 'flex';
    this.render();
  }

  public hide(): void {
    this.root.style.display = 'none';
  }

  public setToast(msg: string): void {
    this.toastMsg = msg;
    this.render();
    window.setTimeout(() => {
      if (this.toastMsg === msg) {
        this.toastMsg = '';
        this.render();
      }
    }, 2600);
  }

  /** 콜백 실행: 실패하면 이유를 알림으로 보여 주고 false */
  private async safe(fn: () => Promise<unknown>): Promise<boolean> {
    try {
      await fn();
      return true;
    } catch (err) {
      this.setToast(describeError(err));
      return false;
    }
  }

  private getCurrentCosmeticParts(p: UserProfileDoc) {
    const def = DEFAULT_JOB_LOADOUT[p.loadout.selectedJobId];
    const saved = (p.loadout as unknown as {
      cosmeticParts?: { body: string; weapon: string; cloak: string | null; aura: 'none' | 'silver' | 'gold' | 'prismatic' };
    }).cosmeticParts;
    return {
      body: saved?.body ?? def.body,
      weapon: saved?.weapon ?? def.weapon,
      cloak: saved?.cloak !== undefined ? saved.cloak : def.cloak,
      aura: saved?.aura ?? def.aura,
    };
  }

  private render(): void {
    const p = this.profile;
    if (!p) return;

    const reqSoulExp = getRequiredSoulExp(p.progression.soulLevel, p.progression.rebirthCount);
    const soulPct = p.progression.soulLevel >= PROGRESSION_RULES.MAX_SOUL_LEVEL
      ? 100
      : Math.min(100, Math.round((p.progression.soulExp / Math.max(1, reqSoulExp)) * 100));
    const canRebirth = p.progression.soulLevel >= PROGRESSION_RULES.MAX_SOUL_LEVEL;

    const claimableCount = JOB_ORDER.reduce((acc, jobId) => {
      const m = p.progression.jobMastery[jobId];
      if (!m) return acc;
      const ready = getJobMasteryMilestones(jobId).filter(
        (ms) => m.level >= ms.level && !m.claimedMilestones.includes(ms.level)
      ).length;
      return acc + ready;
    }, 0);

    this.root.innerHTML = `
      <header class="lb-header">
        <div class="lb-profile">
          <div class="lb-name-row">
            <span class="lb-rebirth-badge">${p.progression.rebirthCount}차 환생</span>
            <strong class="lb-nickname">${p.nickname}</strong>
            <button id="lb-edit-name" class="lb-mini-btn">이름 변경</button>
            <button class="lb-mini-btn" data-open-settings title="소리 · 카메라 · 조작 옵션">⚙️ 옵션</button>
          </div>
          <div class="lb-soul-bar-wrap">
            <span>영혼 Lv.${p.progression.soulLevel}/${PROGRESSION_RULES.MAX_SOUL_LEVEL}</span>
            <div class="lb-bar"><div class="lb-bar-fill soul" style="width:${soulPct}%"></div></div>
            <small>${canRebirth ? `환생 가능! (+이월 ${p.progression.overflowExp})` : `${p.progression.soulExp}/${reqSoulExp}`}</small>
          </div>
        </div>

        <div class="lb-currencies">
          <span class="lb-chip">💎 영혼석 <strong>${p.economy.soulStones}</strong></span>
          <span class="lb-chip">🎲 운명석 <strong>${p.economy.fateStones}/${MATCH_RULES.MAX_FATE_STONES}</strong>
            ${p.economy.fateStones < MATCH_RULES.MAX_FATE_STONES ? '<button id="lb-charge-fate" class="lb-mini-btn">+충전</button>' : ''}
          </span>
          <span class="lb-chip">🏆 ${rankInfo(p.stats.rating).label} · ${p.stats.rating} RP</span>
        </div>
      </header>

      <nav class="lb-tabs">
        <button class="lb-tab ${this.activeTab === 'PLAY' ? 'active' : ''}" data-tab="PLAY">⚔️ 출전 · 직업</button>
        <button class="lb-tab ${this.activeTab === 'REBIRTH' ? 'active' : ''}" data-tab="REBIRTH">
          🌀 환생 제단 ${canRebirth ? '<span class="lb-dot">!</span>' : ''}
        </button>
        <button class="lb-tab ${this.activeTab === 'MASTERY' ? 'active' : ''}" data-tab="MASTERY">
          🎖️ 숙련도 · 외형 ${claimableCount > 0 ? `<span class="lb-dot">${claimableCount}</span>` : ''}
        </button>
        <button class="lb-tab ${this.activeTab === 'SANCTUARY' ? 'active' : ''}" data-tab="SANCTUARY">📜 성소 해금</button>
        <button class="lb-tab ${this.activeTab === 'RANKING' ? 'active' : ''}" data-tab="RANKING">🏆 랭킹</button>
      </nav>

      <main class="lb-body">
        ${this.activeTab === 'PLAY' ? this.renderPlayTab(p) : ''}
        ${this.activeTab === 'REBIRTH' ? this.renderRebirthTab(p, canRebirth) : ''}
        ${this.activeTab === 'MASTERY' ? this.renderMasteryTab(p) : ''}
        ${this.activeTab === 'SANCTUARY' ? this.renderSanctuaryTab(p) : ''}
        ${this.activeTab === 'RANKING' ? this.renderRankingTab(p) : ''}
      </main>

      ${this.toastMsg ? `<div class="lb-toast">${this.toastMsg}</div>` : ''}
    `;

    this.bindEvents(p);
    if (this.activeTab === 'MASTERY' || this.activeTab === 'PLAY') {
      this.drawPixelPreview(p);
    }
  }

  private renderPlayTab(p: UserProfileDoc): string {
    const selJob = JOBS[p.loadout.selectedJobId];
    return `
      <section class="lb-play-grid">
        <div class="lb-job-list">
          <h3>직업 선택 (기본 3 · 환생 3)</h3>
          <div class="lb-cards">
            ${JOB_ORDER.map((jobId) => {
              const def = JOBS[jobId];
              const unlocked = p.progression.unlockedJobs.includes(jobId);
              const active = p.loadout.selectedJobId === jobId;
              const mastery = p.progression.jobMastery[jobId];
              const lockHint = def.promotesFrom
                ? `${JOBS[def.promotesFrom].name} 숙련 Lv.5 + 환생 필요`
                : '';

              return `
                <button class="lb-job-card ${active ? 'selected' : ''} ${unlocked ? '' : 'locked'}"
                        data-select-job="${jobId}" ${unlocked ? '' : 'disabled'}>
                  <div class="job-top">
                    <strong>${def.name}</strong>
                    <span class="job-tier ${def.tier.toLowerCase()}">${def.tier === 'BASE' ? '기본' : '환생'}</span>
                  </div>
                  <div class="job-meta">숙련 Lv.${mastery?.level ?? 1} · ${def.dash.type === 'MELEE' ? '돌파 스텝' : '회피 스텝'}</div>
                  ${!unlocked ? `<div class="job-lock">🔒 ${lockHint}</div>` : `<div class="job-tags">${def.tags.join(' · ')}</div>`}
                </button>
              `;
            }).join('')}
          </div>

          <h3 style="margin-top:12px;">기본 장착 고유 비술 (F)</h3>
          <div class="lb-art-row">
            ${p.progression.unlockedArts.map((artId) => {
              const art = ARCANE_ARTS[artId];
              const on = p.loadout.defaultArtId === artId;
              return `<button class="lb-art-btn ${on ? 'active' : ''}" data-select-art="${artId}" ${tipAttrs(artTip(artId))}>${art.name} (${art.cooldownSec}s)</button>`;
            }).join('')}
          </div>
        </div>

        <aside class="lb-launch-panel">
          <canvas id="lb-pixel-preview" width="96" height="96"></canvas>
          <div class="launch-job-name">${selJob.name}</div>
          <div class="launch-stats">
            HP ${selJob.baseStats.maxHp} · ${selJob.baseStats.primaryAdaptive === 'AD' ? `공격 ${selJob.baseStats.ad}` : `마력 ${selJob.baseStats.ap}`} · 이속 ${selJob.baseStats.moveSpd}
          </div>

          <div class="launch-options">
            <label>서버 지역
              <select id="lb-region">
                <option value="asia" ${this.selectedRegion === 'asia' ? 'selected' : ''}>아시아 (Asia)</option>
                <option value="na" ${this.selectedRegion === 'na' ? 'selected' : ''}>북미 (NA)</option>
                <option value="eu" ${this.selectedRegion === 'eu' ? 'selected' : ''}>유럽 (EU)</option>
              </select>
            </label>
            <label>운명석 사전 투입 (리롤 +${this.useFateStonesCount})
              <div class="fate-stepper">
                <button id="lb-fate-minus" class="lb-mini-btn">-</button>
                <span>${this.useFateStonesCount} / ${p.economy.fateStones}</span>
                <button id="lb-fate-plus" class="lb-mini-btn">+</button>
              </div>
            </label>
          </div>

          <button id="lb-btn-match" class="lb-cta" ${this.matchingBusy ? 'disabled' : ''}>
            ${this.matchingBusy ? '⏳ 결투 결계 탐색 중 (최대 3.5초)...' : '⚔️ 8인 아레나 입장 (3초 매칭)'}
          </button>
          <button id="lb-btn-practice" class="lb-secondary" ${this.matchingBusy ? 'disabled' : ''}>
            🤖 로컬 1v1 연습전
          </button>
        </aside>
      </section>
    `;
  }

  private renderRebirthTab(p: UserProfileDoc, canRebirth: boolean): string {
    const eligible = getEligiblePromotionJobs(p.progression);
    if (!this.selectedPromotionTarget && eligible[0]) {
      this.selectedPromotionTarget = eligible[0];
    }

    const nextCount = p.progression.rebirthCount + 1;
    const rewardStones = calculateRebirthSoulStones(nextCount);
    const auraReward =
      nextCount === 1 ? '은빛 환생 오라' :
      nextCount === 3 ? '황금 환생 오라' :
      nextCount === 5 ? '성광 초월 오라' : '환생 칭호 & 명예 배지';

    return `
      <section class="lb-rebirth-box">
        <div class="rebirth-head">
          <h2>🌀 영혼 환생 의식 (${p.progression.rebirthCount}차 → ${nextCount}차)</h2>
          <p>영혼 레벨이 <strong>Lv.10 → Lv.1</strong>로 초기화되며, 모든 직업 숙련도는 영구 보존됩니다. 전투 스탯 증가는 없으며 상위 직업과 코스메틱이 개방됩니다.</p>
        </div>

        <div class="rebirth-rewards">
          <div>💎 영혼석 <strong>+${rewardStones}</strong></div>
          <div>✨ 환생 보상: <strong>${auraReward}</strong></div>
          <div>⚡ 초과 이월 경험치 <strong>+${p.progression.overflowExp} EXP</strong> 즉시 반영</div>
        </div>

        <div class="rebirth-promo">
          <h3>전직 해금 선택 (기본 직업 숙련 Lv.5 달성 시 활성화)</h3>
          <div class="promo-grid">
            ${(['vanguard', 'arcanist', 'ranger'] as BaseJobId[]).map((baseId) => {
              const targetId = JOB_PROMOTION_MAP[baseId];
              const already = p.progression.unlockedJobs.includes(targetId);
              const masteryLv = p.progression.jobMastery[baseId]?.level ?? 1;
              const ok = eligible.includes(targetId);
              const picked = this.selectedPromotionTarget === targetId;

              return `
                <button class="promo-card ${picked ? 'selected' : ''} ${already ? 'done' : ''}"
                        data-promo-job="${targetId}" ${ok ? '' : 'disabled'}>
                  <div class="promo-arrow">${JOBS[baseId].name} (Lv.${masteryLv}/5) → <strong>${JOBS[targetId].name}</strong></div>
                  <small>${already ? '✅ 전직 완료' : ok ? '✨ 이번 환생으로 해금 가능' : `🔒 ${JOBS[baseId].name} 숙련 Lv.5 필요`}</small>
                </button>
              `;
            }).join('')}
          </div>
        </div>

        <button id="lb-btn-rebirth" class="lb-cta mythic" ${canRebirth ? '' : 'disabled'}>
          ${canRebirth
            ? `🌀 ${nextCount}차 환생 실행${this.selectedPromotionTarget ? ` (${JOBS[this.selectedPromotionTarget].name} 전직)` : ''}`
            : `영혼 Lv.10 도달 시 환생 가능 (현재 Lv.${p.progression.soulLevel})`}
        </button>
      </section>
    `;
  }

  private renderMasteryTab(p: UserProfileDoc): string {
    const jobId = this.inspectMasteryJob;
    const m = p.progression.jobMastery[jobId];
    const req = getRequiredMasteryExp(m?.level ?? 1);
    const pct = (m?.level ?? 1) >= PROGRESSION_RULES.MAX_MASTERY_LEVEL
      ? 100
      : Math.min(100, Math.round(((m?.exp ?? 0) / Math.max(1, req)) * 100));

    const milestones = getJobMasteryMilestones(jobId);
    const parts = this.getCurrentCosmeticParts(p);

    const ownedWeapons = Object.values(COSMETICS).filter(
      (c) => c.slot === 'weapon' && c.jobId === p.loadout.selectedJobId && p.progression.ownedCosmetics.includes(c.id)
    );
    const ownedCloaks = Object.values(COSMETICS).filter(
      (c) => c.slot === 'cloak' && p.progression.ownedCosmetics.includes(c.id)
    );
    const ownedAuras = Object.values(COSMETICS).filter(
      (c) => c.slot === 'aura' && p.progression.ownedCosmetics.includes(c.id)
    );

    return `
      <section class="lb-mastery-grid">
        <div class="mastery-left">
          <div class="mastery-job-pills">
            ${JOB_ORDER.map((id) => `
              <button class="lb-art-btn ${id === jobId ? 'active' : ''}" data-inspect-job="${id}">
                ${JOBS[id].name} Lv.${p.progression.jobMastery[id]?.level ?? 1}
              </button>
            `).join('')}
          </div>

          <div class="mastery-progress-card">
            <strong>${JOBS[jobId].name} 숙련도 Lv.${m?.level ?? 1} / 10</strong>
            <div class="lb-bar"><div class="lb-bar-fill mastery" style="width:${pct}%"></div></div>
            <small>누적 ${m?.totalExp ?? 0} EXP · ${m?.matches ?? 0}전 ${m?.wins ?? 0}승</small>
          </div>

          <div class="milestone-list">
            ${milestones.map((ms) => {
              const reached = (m?.level ?? 1) >= ms.level;
              const claimed = m?.claimedMilestones.includes(ms.level) ?? false;
              return `
                <div class="milestone-row ${reached ? 'reached' : ''}">
                  <div><strong>Lv.${ms.level}</strong> · ${ms.label}</div>
                  ${claimed
                    ? '<span class="ms-done">수령 완료</span>'
                    : reached
                      ? `<button class="lb-mini-btn claim" data-claim-ms="${jobId}:${ms.level}">보상 수령</button>`
                      : '<span class="ms-lock">미달성</span>'}
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <aside class="cosmetic-panel">
          <h3>외형 장착 (${JOBS[p.loadout.selectedJobId].name})</h3>
          <canvas id="lb-pixel-preview" width="96" height="96"></canvas>

          <div class="cos-group">
            <label>무기 스킨</label>
            <select id="cos-weapon">
              <option value="${DEFAULT_JOB_LOADOUT[p.loadout.selectedJobId].weapon}">기본 무기</option>
              ${ownedWeapons.map((w) => `<option value="${w.id}" ${parts.weapon === w.id ? 'selected' : ''}>${w.name}</option>`).join('')}
            </select>
          </div>

          <div class="cos-group">
            <label>망토 파츠</label>
            <select id="cos-cloak">
              <option value="">미착용</option>
              ${ownedCloaks.map((c) => `<option value="${c.id}" ${parts.cloak === c.id ? 'selected' : ''}>${c.name}</option>`).join('')}
            </select>
          </div>

          <div class="cos-group">
            <label>환생 오라</label>
            <select id="cos-aura">
              <option value="none" ${parts.aura === 'none' ? 'selected' : ''}>없음</option>
              ${ownedAuras.map((a) => {
                const auraKey = a.id.replace('aura_', '') as 'silver' | 'gold' | 'prismatic';
                return `<option value="${auraKey}" ${parts.aura === auraKey ? 'selected' : ''}>${a.name}</option>`;
              }).join('')}
            </select>
          </div>

          <button id="lb-save-cosmetics" class="lb-cta">외형 저장</button>
        </aside>
      </section>
    `;
  }

  /** 순위표를 불러온다 (30초 안에 다시 열면 그대로 사용) */
  private async loadBoard(force: boolean): Promise<void> {
    if (this.boardState === 'loading') return;
    if (!force && this.board && Date.now() - this.boardLoadedAt < 30_000) return;
    this.boardState = 'loading';
    this.render();
    try {
      this.board = await this.cb.onLoadLeaderboard();
      this.boardLoadedAt = Date.now();
      this.boardState = 'idle';
    } catch (err) {
      console.warn('[lobby] 순위표 불러오기 실패', err);
      this.boardState = 'error';
    }
    this.render();
  }

  private renderRankingTab(p: UserProfileDoc): string {
    const now = Date.now();
    const seasonId = this.board?.seasonId ?? p.season?.id ?? 0;
    const endsAt = seasonEndsAt(seasonId);
    const days = Math.max(0, Math.ceil((endsAt - now) / 86_400_000));
    const seasonTitle = seasonId === 0
      ? `프리시즌 · 시즌 1은 ${new Date(endsAt).toLocaleDateString('ko-KR')} 시작 (${days}일 남음)`
      : `시즌 ${seasonId} · 종료까지 ${days}일`;
    const best = boardRatingOf(p);
    const cur = rankInfo(p.stats.rating);
    const bestInfo = rankInfo(best);

    const myCard = `
      <div class="rk-me">
        <div class="rk-me-tier">${cur.label}</div>
        <div class="rk-me-rp">${p.stats.rating} RP</div>
        <div class="rk-bar"><div style="width:${Math.round(cur.progress * 100)}%"></div></div>
        <div class="rk-me-sub">${seasonId === 0 ? '순위는 지금 RP 기준' : `시즌 최고 ${best} RP (${bestInfo.label}) — 순위 · 시즌 보상 기준`}</div>
      </div>`;

    let list = '';
    if (this.boardState === 'loading' && !this.board) {
      list = '<p class="rk-note">순위표를 불러오는 중...</p>';
    } else if (this.boardState === 'error') {
      list = '<p class="rk-note">순위표를 불러오지 못했어요. <button id="rk-retry" class="lb-secondary">다시 시도</button></p>';
    } else if (this.board && !this.board.online) {
      list = '<p class="rk-note">오프라인 모드에서는 다른 플레이어 순위를 볼 수 없어요. Firebase를 연결하면 시즌 순위표가 열려요.</p>';
    } else if (this.board) {
      const rows = this.board.top;
      const myIdx = rows.findIndex((r) => r.uid === p.uid);
      list = rows.length === 0
        ? '<p class="rk-note">아직 이번 시즌 기록이 없어요. 아레나에서 첫 기록을 남겨 보세요.</p>'
        : `<table class="rk-table">
            <thead><tr><th>순위</th><th>닉네임</th><th>직업</th><th>티어</th><th>RP</th></tr></thead>
            <tbody>
              ${rows.map((r, i) => `
                <tr class="${r.uid === p.uid ? 'rk-mine' : ''} ${i < 3 ? `rk-top${i + 1}` : ''}">
                  <td>${i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}</td>
                  <td>${escHtml(r.nickname)}</td>
                  <td>${JOBS[r.jobId]?.name ?? ''}</td>
                  <td>${rankInfo(r.rating).label}</td>
                  <td>${r.rating}</td>
                </tr>`).join('')}
            </tbody>
          </table>
          ${myIdx < 0 ? `<p class="rk-note">내 순위: ${LEADERBOARD_SIZE}위 밖 · ${best} RP (아레나를 한 판 하면 기록이 올라가요)</p>` : ''}`;
    }

    const ladder = RANK_TIERS.slice().reverse().map((t) => `
      <li class="${bestInfo.tier.id === t.id ? 'on' : ''}">
        <strong>${t.name}</strong><span>${t.minRating}+ RP</span>
        <em>${t.seasonRewardSoulStones ? `시즌 보상 💎${t.seasonRewardSoulStones}${t.seasonRewardCosmeticId ? ' + 칭호' : ''}` : '보상 없음'}</em>
      </li>`).join('');

    return `
      <section class="lb-ranking">
        <div class="rk-head">
          <h3>🏆 ${seasonTitle}</h3>
          ${this.board?.online ? '<button id="rk-refresh" class="lb-secondary">새로고침</button>' : ''}
        </div>
        <div class="rk-grid">
          <div>${myCard}<ul class="rk-ladder">${ladder}</ul></div>
          <div class="rk-list">${list}</div>
        </div>
      </section>
    `;
  }

  private renderSanctuaryTab(p: UserProfileDoc): string {
    const lockedArts = Object.values(ARCANE_ARTS).filter((a) => !a.unlockedByDefault);
    const unlockableEngravings = Object.values(ENGRAVINGS).filter(
      (e) => !e.unlockedByDefault && !e.requiredJob
    );

    return `
      <section class="lb-sanctuary">
        <h3>고유 비술 해금 (수평 확장 · ${ART_UNLOCK_COST} 영혼석)</h3>
        <div class="sanctuary-grid">
          ${lockedArts.map((a) => {
            const owned = p.progression.unlockedArts.includes(a.id);
            return `
              <div class="sanctuary-card">
                <strong>${a.name}</strong>
                <small>쿨타임 ${a.cooldownSec}초</small>
                ${owned
                  ? '<span class="ms-done">보유 중</span>'
                  : `<button class="lb-mini-btn claim" data-unlock-art="${a.id}" ${p.economy.soulStones < a.soulStoneCost ? 'disabled' : ''}>💎 ${a.soulStoneCost} 해금</button>`}
              </div>
            `;
          }).join('')}
        </div>

        <h3 style="margin-top:14px;">공용 각인 풀 확장 (매치 3지선다 등장 Pool 추가)</h3>
        <div class="sanctuary-grid">
          ${unlockableEngravings.map((e) => {
            const owned = p.progression.unlockedEngravings.includes(e.id);
            const cost = ENGRAVING_UNLOCK_COST[e.tier];
            return `
              <div class="sanctuary-card">
                <strong>[${e.tier}] ${e.name}</strong>
                <small>${e.desc}</small>
                ${owned
                  ? '<span class="ms-done">해금 완료</span>'
                  : `<button class="lb-mini-btn claim" data-unlock-eng="${e.id}" ${p.economy.soulStones < cost ? 'disabled' : ''}>💎 ${cost} 해금</button>`}
              </div>
            `;
          }).join('')}
        </div>
      </section>
    `;
  }

  private drawPixelPreview(p: UserProfileDoc): void {
    const canvas = this.root.querySelector<HTMLCanvasElement>('#lb-pixel-preview');
    if (!canvas) return;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, 96, 96);

    const pal = JOB_PALETTES[p.loadout.selectedJobId];
    const parts = this.getCurrentCosmeticParts(p);

    ctx.save();
    ctx.scale(3, 3);

    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(8, 25, 16, 4);

    if (parts.aura !== 'none') {
      ctx.strokeStyle = parts.aura === 'silver' ? '#ced6e0' : parts.aura === 'gold' ? '#feca57' : '#a29bfe';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(5, 21, 22, 7);
    }

    if (parts.cloak) {
      ctx.fillStyle = pal.secondary;
      ctx.fillRect(7, 13, 8, 12);
    }

    ctx.fillStyle = '#14121d';
    ctx.fillRect(9, 12, 14, 12);
    ctx.fillStyle = pal.primary;
    ctx.fillRect(10, 13, 12, 10);
    ctx.fillStyle = '#f5d6ba';
    ctx.fillRect(11, 5, 10, 8);
    ctx.fillStyle = pal.primary;
    ctx.fillRect(10, 4, 12, 3);
    ctx.fillStyle = pal.accent;
    ctx.fillRect(22, 11, 5, 11);

    ctx.restore();
  }

  private bindEvents(p: UserProfileDoc): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.onclick = () => {
        this.activeTab = btn.dataset.tab as LobbyTab;
        this.render();
        if (this.activeTab === 'RANKING') void this.loadBoard(false);
      };
    });

    for (const id of ['#rk-refresh', '#rk-retry']) {
      const b = this.root.querySelector<HTMLButtonElement>(id);
      if (b) b.onclick = () => void this.loadBoard(true);
    }

    const editNameBtn = this.root.querySelector<HTMLButtonElement>('#lb-edit-name');
    if (editNameBtn) {
      editNameBtn.onclick = async () => {
        const next = window.prompt('새 닉네임 (2~16자)', p.nickname);
        if (!next || next.trim() === p.nickname) return;
        let ok = false;
        if (!(await this.safe(async () => { ok = await this.cb.onChangeNickname(next); }))) return;
        this.setToast(ok ? '닉네임이 변경되었습니다.' : '이미 쓰는 이름이거나 형식이 맞지 않아요 (한글 · 영문 · 숫자 · _ 2~16자).');
      };
    }

    const chargeFateBtn = this.root.querySelector<HTMLButtonElement>('#lb-charge-fate');
    if (chargeFateBtn) {
      chargeFateBtn.onclick = async () => {
        if (await this.safe(() => this.cb.onChargeFateStone())) this.setToast('운명석 +1 충전 완료!');
      };
    }

    this.root.querySelectorAll<HTMLButtonElement>('[data-select-job]').forEach((btn) => {
      btn.onclick = async () => {
        const jobId = btn.dataset.selectJob as JobId;
        const def = DEFAULT_JOB_LOADOUT[jobId];
        await this.safe(() => this.cb.onSaveLoadout({
          selectedJobId: jobId,
          defaultArtId: p.loadout.defaultArtId,
          cosmeticParts: { ...this.getCurrentCosmeticParts(p), body: def.body, weapon: def.weapon },
        }));
      };
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-select-art]').forEach((btn) => {
      btn.onclick = async () => {
        await this.safe(() => this.cb.onSaveLoadout({
          selectedJobId: p.loadout.selectedJobId,
          defaultArtId: btn.dataset.selectArt as ArcaneArtId,
          cosmeticParts: this.getCurrentCosmeticParts(p),
        }));
      };
    });

    const regSel = this.root.querySelector<HTMLSelectElement>('#lb-region');
    if (regSel) regSel.onchange = () => { this.selectedRegion = regSel.value as 'asia' | 'na' | 'eu'; };

    const fMinus = this.root.querySelector<HTMLButtonElement>('#lb-fate-minus');
    const fPlus = this.root.querySelector<HTMLButtonElement>('#lb-fate-plus');
    if (fMinus) fMinus.onclick = () => { this.useFateStonesCount = Math.max(0, this.useFateStonesCount - 1); this.render(); };
    if (fPlus) fPlus.onclick = () => { this.useFateStonesCount = Math.min(p.economy.fateStones, this.useFateStonesCount + 1); this.render(); };

    const matchBtn = this.root.querySelector<HTMLButtonElement>('#lb-btn-match');
    if (matchBtn) {
      matchBtn.onclick = async () => {
        this.matchingBusy = true;
        this.render();
        try {
          await this.cb.onStartMatchmaking({ region: this.selectedRegion, useFateStones: this.useFateStonesCount });
        } catch (err) {
          this.setToast(`매칭 실패: ${(err as Error).message}`);
        } finally {
          this.matchingBusy = false;
          this.render();
        }
      };
    }

    const pracBtn = this.root.querySelector<HTMLButtonElement>('#lb-btn-practice');
    if (pracBtn) pracBtn.onclick = () => this.cb.onStartLocalPractice();

    this.root.querySelectorAll<HTMLButtonElement>('[data-promo-job]').forEach((btn) => {
      btn.onclick = () => {
        this.selectedPromotionTarget = btn.dataset.promoJob as RebirthJobId;
        this.render();
      };
    });

    const rebirthBtn = this.root.querySelector<HTMLButtonElement>('#lb-btn-rebirth');
    if (rebirthBtn) {
      rebirthBtn.onclick = async () => {
        if (!window.confirm('영혼 레벨을 Lv.1로 초기화하고 환생 의식을 진행할까요? (직업 숙련도는 보존됩니다)')) return;
        if (!(await this.safe(() => this.cb.onPerformRebirth(this.selectedPromotionTarget)))) return;
        this.selectedPromotionTarget = undefined;
        this.setToast('🌀 환생 의식이 완료되었습니다!');
      };
    }

    this.root.querySelectorAll<HTMLButtonElement>('[data-inspect-job]').forEach((btn) => {
      btn.onclick = () => {
        this.inspectMasteryJob = btn.dataset.inspectJob as JobId;
        this.render();
      };
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-claim-ms]').forEach((btn) => {
      btn.onclick = async () => {
        const [jId, lvStr] = (btn.dataset.claimMs ?? '').split(':');
        if (await this.safe(() => this.cb.onClaimMilestone(jId as JobId, Number(lvStr) as 2 | 3 | 4 | 5 | 7 | 10))) {
          this.setToast('숙련도 보상을 수령했습니다!');
        }
      };
    });

    const saveCosBtn = this.root.querySelector<HTMLButtonElement>('#lb-save-cosmetics');
    if (saveCosBtn) {
      saveCosBtn.onclick = async () => {
        const weapon = this.root.querySelector<HTMLSelectElement>('#cos-weapon')!.value;
        const cloakVal = this.root.querySelector<HTMLSelectElement>('#cos-cloak')!.value;
        const aura = this.root.querySelector<HTMLSelectElement>('#cos-aura')!.value as 'none' | 'silver' | 'gold' | 'prismatic';
        const saved = await this.safe(() => this.cb.onSaveLoadout({
          selectedJobId: p.loadout.selectedJobId,
          defaultArtId: p.loadout.defaultArtId,
          cosmeticParts: {
            body: DEFAULT_JOB_LOADOUT[p.loadout.selectedJobId].body,
            weapon,
            cloak: cloakVal || null,
            aura,
          },
        }));
        if (saved) this.setToast('외형이 저장되었습니다.');
      };
    }

    this.root.querySelectorAll<HTMLButtonElement>('[data-unlock-art]').forEach((btn) => {
      btn.onclick = async () => {
        if (await this.safe(() => this.cb.onUnlockItem({ kind: 'ART', id: btn.dataset.unlockArt as ArcaneArtId }))) {
          this.setToast('고유 비술이 해금되었습니다!');
        }
      };
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-unlock-eng]').forEach((btn) => {
      btn.onclick = async () => {
        if (await this.safe(() => this.cb.onUnlockItem({ kind: 'ENGRAVING', id: btn.dataset.unlockEng! }))) {
          this.setToast('새 각인이 매치 풀에 추가되었습니다!');
        }
      };
    });
  }
}