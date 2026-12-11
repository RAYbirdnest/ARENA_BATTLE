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
import { COSMETICS, CosmeticSlot, getJobMasteryMilestones } from '@augmentia/shared/data/cosmetics';
import { nextDailyResetAt, nextWeeklyResetAt, questDayIndex, questWeekIndex, QUESTS_BY_ID, QuestEntry } from '@augmentia/shared/domain/quests';
import { AchievementCategory, achievementStatuses } from '@augmentia/shared/domain/achievements';
import { shopPriceOf, shopPriceTierOf, shopRotation } from '@augmentia/shared/data/shop';
import { AURA_COLORS, CLOAK_STYLES, EMBLEM_ICONS, toCss, WEAPON_STYLES } from '../engine/rendering/cosmeticLooks';
import {
  calculateRebirthSoulStones,
  getEligiblePromotionJobs,
  getRequiredMasteryExp,
  getRequiredSoulExp,
} from '@augmentia/shared/domain/progression';
import { DEFAULT_JOB_LOADOUT, JOB_PALETTES } from '../engine/rendering/AssetManifest';
import { CosmeticPartsLoadout, UserProfileDoc } from '../net/UserProfileRepository';
import { RANK_TIERS, rankInfo, seasonEndsAt } from '@augmentia/shared/domain/ranking';
import { BoardData, boardRatingOf, LEADERBOARD_SIZE } from '../net/leaderboard';
import { describeError } from './errorText';

export type LobbyTab = 'PLAY' | 'REBIRTH' | 'MASTERY' | 'QUESTS' | 'SHOP' | 'SANCTUARY' | 'RANKING';

const ACH_CATEGORY_LABEL: Record<AchievementCategory, string> = { PLAY: '🎮 플레이', VICTORY: '🏅 승리', GROWTH: '🌱 성장', COLLECTION: '📚 수집' };
const SLOT_LABEL: Partial<Record<CosmeticSlot, string>> = { cloak: '망토', title: '칭호', emblem: '문장', weapon: '무기 스킨', aura: '오라' };
const TIER_LABEL = { COMMON: '일반', RARE: '희귀', EPIC: '영웅' } as const;

/** 남은 시간 "3일 4시간" · "5시간 12분" · "8분" */
function fmtRemain(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60000));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d > 0) return `${d}일 ${h}시간`;
  if (h > 0) return `${h}시간 ${m % 60}분`;
  return `${m % 60}분`;
}

/** 받을 수 있는 과제 · 업적 수 (탭 알림 · 매치 뒤 안내) */
export function claimableRewardCount(p: UserProfileDoc): number {
  const q = p.quests ? [...p.quests.daily, ...p.quests.weekly] : [];
  const quests = q.filter((e) => !e.claimed && e.progress >= (QUESTS_BY_ID[e.id]?.target ?? Infinity)).length;
  const achs = achievementStatuses(p).filter((a) => a.done && !a.claimed).length;
  return quests + achs;
}

const escHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export interface LobbyCallbacks {
  onStartMatchmaking: (opts: { region: 'asia' | 'na' | 'eu'; useFateStones: number }) => Promise<void>;
  onStartLocalPractice: () => void;
  onChangeNickname: (newName: string) => Promise<boolean>;
  onSaveLoadout: (loadout: {
    selectedJobId: JobId;
    defaultArtId: ArcaneArtId;
    cosmeticParts: CosmeticPartsLoadout;
  }) => Promise<void>;
  onClaimQuest: (questId: string) => Promise<void>;
  onClaimAchievement: (achievementId: string) => Promise<void>;
  onBuyCosmetic: (cosmeticId: string) => Promise<void>;
  /** 날짜 · 주가 바뀌었으면 과제 교체 */
  onRefreshQuests: () => Promise<void>;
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
  /** 온라인 매칭을 쓰는가 (버튼 문구) */
  private onlineMatch = false;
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

  /** 온라인 매칭 여부 (버튼 문구만 바뀜) */
  public setOnlineMatch(on: boolean): void {
    this.onlineMatch = on;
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

  private getCurrentCosmeticParts(p: UserProfileDoc): CosmeticPartsLoadout {
    const def = DEFAULT_JOB_LOADOUT[p.loadout.selectedJobId];
    const saved = p.loadout.cosmeticParts;
    const owned = (id: string | null | undefined) => (id && p.progression.ownedCosmetics.includes(id) ? id : null);
    return {
      body: saved?.body ?? def.body,
      weapon: saved?.weapon ?? def.weapon,
      cloak: saved?.cloak !== undefined ? saved.cloak : def.cloak,
      aura: saved?.aura ?? def.aura,
      // 칭호 · 문장은 직업을 바꾸거나 비술을 바꿔도 유지 (가지고 있는 것만)
      title: owned(saved?.title),
      emblem: owned(saved?.emblem),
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

    const rewardCount = claimableRewardCount(p);

    this.root.innerHTML = `
      <header class="lb-header">
        <div class="lb-profile">
          <div class="lb-name-row">
            <span class="lb-rebirth-badge">${p.progression.rebirthCount}차 환생</span>
            ${(() => {
              const parts = this.getCurrentCosmeticParts(p);
              const icon = parts.emblem ? EMBLEM_ICONS[parts.emblem] ?? '' : '';
              const title = parts.title ? COSMETICS[parts.title]?.name : '';
              return `${icon ? `<span class="lb-emblem" title="${escHtml(COSMETICS[parts.emblem ?? '']?.name ?? '')}">${icon}</span>` : ''}<strong class="lb-nickname">${escHtml(p.nickname)}</strong>${title ? `<span class="lb-title">「${escHtml(title)}」</span>` : ''}`;
            })()}
            <button id="lb-edit-name" class="lb-mini-btn">이름 변경</button>
            <button class="lb-mini-btn" data-open-settings title="소리 · 카메라 · 조작 옵션">⚙️ 옵션</button>
            <button class="lb-mini-btn" data-open-guide title="게임 흐름 안내">❓ 가이드</button>
            <button class="lb-mini-btn lb-fs-btn" data-fullscreen title="전체 화면">⛶</button>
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
        <button class="lb-tab ${this.activeTab === 'QUESTS' ? 'active' : ''}" data-tab="QUESTS">
          📋 과제 · 업적 ${rewardCount > 0 ? `<span class="lb-dot">${rewardCount}</span>` : ''}
        </button>
        <button class="lb-tab ${this.activeTab === 'SHOP' ? 'active' : ''}" data-tab="SHOP">🛒 상점</button>
        <button class="lb-tab ${this.activeTab === 'SANCTUARY' ? 'active' : ''}" data-tab="SANCTUARY">📜 성소 해금</button>
        <button class="lb-tab ${this.activeTab === 'RANKING' ? 'active' : ''}" data-tab="RANKING">🏆 랭킹</button>
      </nav>

      <main class="lb-body">
        ${this.activeTab === 'PLAY' ? this.renderPlayTab(p) : ''}
        ${this.activeTab === 'REBIRTH' ? this.renderRebirthTab(p, canRebirth) : ''}
        ${this.activeTab === 'MASTERY' ? this.renderMasteryTab(p) : ''}
        ${this.activeTab === 'QUESTS' ? this.renderQuestsTab(p) : ''}
        ${this.activeTab === 'SHOP' ? this.renderShopTab(p) : ''}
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
            ${this.matchingBusy ? '⏳ 매치 찾는 중…' : this.onlineMatch ? '⚔️ 8인 아레나 입장 (온라인 · 빈자리는 봇)' : '⚔️ 8인 아레나 입장 (봇 7명)'}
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
    const ownedOf = (slot: CosmeticSlot) => Object.values(COSMETICS).filter((c) => c.slot === slot && p.progression.ownedCosmetics.includes(c.id));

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

          <div class="cos-group">
            <label>칭호 (이름 위에 표시)</label>
            <select id="cos-title">
              <option value="">없음</option>
              ${ownedOf('title').map((c) => `<option value="${c.id}" ${parts.title === c.id ? 'selected' : ''}>${c.name}</option>`).join('')}
            </select>
          </div>

          <div class="cos-group">
            <label>문장 (이름 앞 아이콘)</label>
            <select id="cos-emblem">
              <option value="">없음</option>
              ${ownedOf('emblem').map((c) => `<option value="${c.id}" ${parts.emblem === c.id ? 'selected' : ''}>${EMBLEM_ICONS[c.id] ?? ''} ${c.name}</option>`).join('')}
            </select>
          </div>

          <button id="lb-save-cosmetics" class="lb-cta">외형 저장</button>
          <small class="cos-hint">외형은 전투 화면에서 모두에게 보여요 (능력치와 무관). 더 얻으려면 숙련도 · 업적 · 🛒 상점</small>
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

  private renderQuestsTab(p: UserProfileDoc): string {
    const now = Date.now();
    const questRow = (e: QuestEntry) => {
      const def = QUESTS_BY_ID[e.id];
      if (!def) return '';
      const done = e.progress >= def.target;
      const pct = Math.min(100, Math.round((e.progress / def.target) * 100));
      return `
        <div class="qa-row ${e.claimed ? 'claimed' : done ? 'ready' : ''}">
          <div class="qa-main">
            <div class="qa-name">${def.name}</div>
            <div class="qa-prog"><div class="lb-bar"><div class="lb-bar-fill mastery" style="width:${pct}%"></div></div><small>${Math.min(e.progress, def.target)}/${def.target}</small></div>
          </div>
          <span class="qa-reward">💎${def.rewardSoulStones}</span>
          ${e.claimed ? '<span class="ms-done">✓ 받음</span>'
            : done ? `<button class="lb-mini-btn claim" data-claim-quest="${def.id}">받기</button>`
            : '<span class="ms-lock">진행 중</span>'}
        </div>`;
    };
    const q = p.quests;
    const statuses = achievementStatuses(p);
    const cats: AchievementCategory[] = ['PLAY', 'VICTORY', 'GROWTH', 'COLLECTION'];
    const achRows = (cat: AchievementCategory) => statuses.filter((a) => a.def.category === cat).map((a) => {
      const cos = a.def.rewardCosmeticId ? ` <span class="qa-cos">+ 칭호 「${COSMETICS[a.def.rewardCosmeticId]?.name ?? ''}」</span>` : '';
      return `
        <div class="qa-row ${a.claimed ? 'claimed' : a.done ? 'ready' : ''}">
          <div class="qa-main">
            <div class="qa-name">${a.def.name} <small>${a.def.desc}</small></div>
            <div class="qa-prog"><div class="lb-bar"><div class="lb-bar-fill soul" style="width:${Math.round(a.progress * 100)}%"></div></div><small>${Math.min(a.current, a.def.target)}/${a.def.target}</small></div>
          </div>
          <span class="qa-reward">💎${a.def.rewardSoulStones}${cos}</span>
          ${a.claimed ? '<span class="ms-done">✓ 받음</span>'
            : a.done ? `<button class="lb-mini-btn claim" data-claim-ach="${a.def.id}">받기</button>`
            : '<span class="ms-lock">진행 중</span>'}
        </div>`;
    }).join('');
    const total = claimableRewardCount(p);
    const achDone = statuses.filter((a) => a.claimed).length;
    return `
      <section class="qa-wrap">
        ${total > 0 ? `<button id="lb-claim-all" class="lb-cta qa-claim-all">🎁 받을 수 있는 보상 ${total}개 모두 받기</button>` : ''}
        <div class="qa-cols">
          <div>
            <h3>📅 일일 과제 <small>초기화까지 ${fmtRemain(nextDailyResetAt(now) - now)}</small></h3>
            ${q ? q.daily.map(questRow).join('') : '<div class="ms-lock">과제를 불러오지 못했어요</div>'}
            <h3 style="margin-top:14px;">🗓️ 주간 과제 <small>초기화까지 ${fmtRemain(nextWeeklyResetAt(now) - now)}</small></h3>
            ${q ? q.weekly.map(questRow).join('') : ''}
            <p class="qa-hint">과제는 8인 아레나를 끝내면 진행돼요 (연습전은 제외). 한국 시간 자정 · 월요일에 바뀌어요.</p>
          </div>
          <div>
            <h3>🏆 업적 <small>${achDone}/${statuses.length} 달성</small></h3>
            ${cats.map((c) => `<div class="qa-cat">${ACH_CATEGORY_LABEL[c]}</div>${achRows(c)}`).join('')}
          </div>
        </div>
      </section>`;
  }

  private renderShopTab(p: UserProfileDoc): string {
    const now = Date.now();
    const items = shopRotation(questWeekIndex(now));
    const swatch = (id: string) => {
      const c = COSMETICS[id];
      if (!c) return '';
      if (c.slot === 'cloak') {
        const st = CLOAK_STYLES[id];
        const bg = st?.shimmer ? 'linear-gradient(135deg,#20bf6b,#4b7bec,#a29bfe,#ff6b81)' : toCss(st?.main ?? 0x555555);
        return `<div class="shop-swatch cloak" style="background:${bg};border-color:${toCss(st?.trim ?? 0x999999)}"></div>`;
      }
      if (c.slot === 'emblem') return `<div class="shop-swatch icon">${EMBLEM_ICONS[id] ?? '✦'}</div>`;
      return `<div class="shop-swatch title">「${escHtml(c.name)}」</div>`;
    };
    return `
      <section class="shop-wrap">
        <h3>🛒 외형 상점 <small>이번 주 진열 · 바뀌기까지 ${fmtRemain(nextWeeklyResetAt(now) - now)}</small></h3>
        <p class="qa-hint">영혼석으로 외형만 팔아요 (능력치와 무관). 산 외형은 🎖️ 숙련도 · 외형 탭에서 장착해요. 보유 💎${p.economy.soulStones}</p>
        <div class="shop-grid">
          ${items.map((c) => {
            const owned = p.progression.ownedCosmetics.includes(c.id);
            const price = shopPriceOf(c.id) ?? 0;
            const tier = shopPriceTierOf(c.id) ?? 'COMMON';
            const afford = p.economy.soulStones >= price;
            return `
              <div class="shop-card tier-${tier.toLowerCase()} ${owned ? 'owned' : ''}">
                ${swatch(c.id)}
                <div class="shop-name">${escHtml(c.name)}</div>
                <div class="shop-meta">${SLOT_LABEL[c.slot] ?? c.slot} · ${TIER_LABEL[tier]}</div>
                ${owned ? '<span class="ms-done">✓ 보유 중</span>'
                  : `<button class="lb-mini-btn ${afford ? 'claim' : ''}" data-buy-cos="${c.id}" ${afford ? '' : 'disabled title="영혼석이 부족해요"'}>💎 ${price}</button>`}
              </div>`;
          }).join('')}
        </div>
      </section>`;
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
      ctx.strokeStyle = toCss(AURA_COLORS[parts.aura]);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(5, 21, 22, 7);
    }

    if (parts.cloak) {
      const st = CLOAK_STYLES[parts.cloak];
      ctx.fillStyle = st ? toCss(st.trim) : pal.secondary;
      ctx.fillRect(6, 12, 10, 14);
      ctx.fillStyle = st ? toCss(st.main) : pal.secondary;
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
    const ws = WEAPON_STYLES[parts.weapon];
    if (ws) {
      ctx.fillStyle = toCss(ws.glow);
      ctx.fillRect(21, 10, 7, 13);
    }
    ctx.fillStyle = ws ? toCss(ws.color) : pal.accent;
    ctx.fillRect(22, 11, 5, 11);

    ctx.restore();
  }

  private bindEvents(p: UserProfileDoc): void {
    this.root.querySelectorAll<HTMLButtonElement>('[data-tab]').forEach((btn) => {
      btn.onclick = () => {
        this.activeTab = btn.dataset.tab as LobbyTab;
        this.render();
        if (this.activeTab === 'RANKING') void this.loadBoard(false);
        // 날짜가 바뀐 채로 로비에 머물렀으면 과제 교체
        const q = this.profile?.quests;
        if (this.activeTab === 'QUESTS' && (!q || q.day !== questDayIndex(Date.now()) || q.week !== questWeekIndex(Date.now()))) {
          void this.safe(() => this.cb.onRefreshQuests());
        }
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

    this.root.querySelectorAll<HTMLButtonElement>('[data-claim-quest]').forEach((btn) => {
      btn.onclick = async () => {
        const def = QUESTS_BY_ID[btn.dataset.claimQuest!];
        btn.disabled = true;
        if (await this.safe(() => this.cb.onClaimQuest(btn.dataset.claimQuest!))) this.setToast(`💎 영혼석 +${def?.rewardSoulStones ?? 0}`);
      };
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-claim-ach]').forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        const st = achievementStatuses(p).find((a) => a.def.id === btn.dataset.claimAch);
        if (await this.safe(() => this.cb.onClaimAchievement(btn.dataset.claimAch!))) {
          const cos = st?.def.rewardCosmeticId ? ` · 칭호 「${COSMETICS[st.def.rewardCosmeticId]?.name ?? ''}」` : '';
          this.setToast(`🏅 ${st?.def.name ?? '업적'} — 💎 +${st?.def.rewardSoulStones ?? 0}${cos}`);
        }
      };
    });
    const claimAllBtn = this.root.querySelector<HTMLButtonElement>('#lb-claim-all');
    if (claimAllBtn) {
      claimAllBtn.onclick = async () => {
        claimAllBtn.disabled = true;
        const before = p.economy.soulStones;
        const quests = p.quests ? [...p.quests.daily, ...p.quests.weekly] : [];
        const ok = await this.safe(async () => {
          for (const e of quests) {
            if (!e.claimed && e.progress >= (QUESTS_BY_ID[e.id]?.target ?? Infinity)) await this.cb.onClaimQuest(e.id);
          }
          for (const a of achievementStatuses(p)) if (a.done && !a.claimed) await this.cb.onClaimAchievement(a.def.id);
        });
        const after = this.profile?.economy.soulStones ?? before;
        if (ok) this.setToast(`모두 받았어요 — 💎 +${after - before}`);
      };
    }
    this.root.querySelectorAll<HTMLButtonElement>('[data-buy-cos]').forEach((btn) => {
      btn.onclick = async () => {
        const id = btn.dataset.buyCos!;
        const c = COSMETICS[id];
        const price = shopPriceOf(id) ?? 0;
        if (!c || !window.confirm(`「${c.name}」을(를) 영혼석 ${price}개로 살까요?`)) return;
        btn.disabled = true;
        if (await this.safe(() => this.cb.onBuyCosmetic(id))) this.setToast(`구매 완료! 🎖️ 숙련도 · 외형 탭에서 장착하세요`);
      };
    });

    const saveCosBtn = this.root.querySelector<HTMLButtonElement>('#lb-save-cosmetics');
    if (saveCosBtn) {
      saveCosBtn.onclick = async () => {
        const weapon = this.root.querySelector<HTMLSelectElement>('#cos-weapon')!.value;
        const cloakVal = this.root.querySelector<HTMLSelectElement>('#cos-cloak')!.value;
        const aura = this.root.querySelector<HTMLSelectElement>('#cos-aura')!.value as 'none' | 'silver' | 'gold' | 'prismatic';
        const title = this.root.querySelector<HTMLSelectElement>('#cos-title')?.value || null;
        const emblem = this.root.querySelector<HTMLSelectElement>('#cos-emblem')?.value || null;
        const saved = await this.safe(() => this.cb.onSaveLoadout({
          selectedJobId: p.loadout.selectedJobId,
          defaultArtId: p.loadout.defaultArtId,
          cosmeticParts: {
            body: DEFAULT_JOB_LOADOUT[p.loadout.selectedJobId].body,
            weapon,
            cloak: cloakVal || null,
            aura,
            title,
            emblem,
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