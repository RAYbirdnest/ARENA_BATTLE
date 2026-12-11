// =============================================================================
// 앱 흐름: 로그인 → 프로필 → 로비 ↔ 매치 → 정산 → 로비
//
// 매치 통신은 지금 LocalBotTransport (나 + 봇 7명)만 있다.
// Firebase 실시간 매칭(FirebaseMatchTransport)이 생기면 startTournament()에서 교체한다.
// =============================================================================

import { JobId } from '@augmentia/shared/data/constants';
import { COSMETICS, CosmeticLook } from '@augmentia/shared/data/cosmetics';
import { fetchLeaderboard, syncLeaderboard } from '../net/leaderboard';
import { botDifficultyForRating } from '@augmentia/shared/domain/ranking';
import { questDayIndex } from '@augmentia/shared/domain/quests';
import { IMatchTransport, MatchEvent } from '@augmentia/shared/protocol/transport';
import { claimableRewardCount, LobbyView } from '../ui/LobbyView';
import { MatchResultModal } from '../ui/MatchResultModal';
import { describeError } from '../ui/errorText';
import { ensureSignedIn, FirebaseConfigInput, initFirebase, waitServerOffset } from '../net/firebaseClient';
import { firstServerStatus, watchConnection, watchNewVersion, watchServerStatus } from '../net/serverStatus';
import { StatusUI } from '../ui/StatusUI';
import { BootError, bootScreen, BootStep } from '../ui/BootScreen';
import { guide } from '../ui/GuideView';
import { LocalBotTransport } from '../net/LocalBotTransport';
import { SocialService } from '../net/socialService';
import { SocialDock } from '../ui/SocialDock';
import { UserProfileDoc, UserProfileRepository } from '../net/UserProfileRepository';

export interface MatchMountOptions {
  mode: 'TOURNAMENT' | 'PRACTICE';
  /** 슬롯 → 직업 (근접 · 원거리 효과음 구분용) */
  jobOf: (slot: number) => JobId | null;
}

export interface AppShellHooks {
  /** 매치 화면에 통신 연결 (Phaser 씬 · 입력 · 효과음) */
  mountMatch(transport: IMatchTransport, opts: MatchMountOptions): void;
  /** 매치 화면 정리 */
  unmountMatch(): void;
}

const DAILY_BONUS_KEY = 'augmentia.dailyMatches';
/** 하루 첫 3판은 경험치 +50% (progression.ts calculateMatchExp의 isDailyBonus) */
const DAILY_BONUS_MATCHES = 3;

export class LobbyAppController {
  private readonly repo = new UserProfileRepository();
  private uid = '';
  private online = false;
  private profile: UserProfileDoc | null = null;
  private lobby!: LobbyView;
  private result!: MatchResultModal;
  private social: SocialService | null = null;
  /** 점검 화면 · 공지 · 새 버전 · 연결 끊김 */
  private readonly statusUi = new StatusUI();
  private shell!: AppShellHooks;
  private transport: LocalBotTransport | null = null;
  private offEvents: (() => void) | null = null;
  private consumedFateStones = 0;
  private pendingSummary: { jobId: JobId; rank: number; roundWins: number; isDailyBonus: boolean; canSpectate: boolean } | null = null;

  get isOnline(): boolean {
    return this.online;
  }

  /** 지금 장착한 고유 비술 (HUD 이름 표시) */
  currentArt(): import('@augmentia/shared/data/arcaneArts').ArcaneArtId {
    return this.profile?.loadout.defaultArtId ?? 'blink';
  }

  async boot(config: FirebaseConfigInput, mount: HTMLElement, shell: AppShellHooks): Promise<void> {
    this.shell = shell;
    this.lobby = new LobbyView(mount, {
      onStartMatchmaking: async ({ useFateStones }) => this.startTournament(useFateStones),
      onStartLocalPractice: () => this.startPractice(),
      onChangeNickname: async (name) => {
        const ok = await this.repo.reserveNickname(this.uid, name);
        if (ok) {
          await this.reload();
          if (this.profile) {
            void syncLeaderboard(this.profile);
            this.social?.setName(this.profile.nickname);
          }
        }
        return ok;
      },
      onSaveLoadout: async (loadout) => this.apply(await this.repo.saveLoadout(this.uid, loadout)),
      onPerformRebirth: async (job) => this.apply(await this.repo.performRebirth(this.uid, job)),
      onClaimMilestone: async (jobId, level) => this.apply(await this.repo.claimMasteryMilestone(this.uid, jobId, level)),
      onUnlockItem: async (target) => this.apply(await this.repo.unlockWithSoulStones(this.uid, target)),
      onChargeFateStone: async () => this.apply(await this.repo.grantFateStone(this.uid)),
      onLoadLeaderboard: () => fetchLeaderboard(),
      onClaimQuest: async (id) => this.apply(await this.repo.claimQuest(this.uid, id)),
      onClaimAchievement: async (id) => this.apply(await this.repo.claimAchievement(this.uid, id)),
      onBuyCosmetic: async (id) => this.apply(await this.repo.purchaseShopCosmetic(this.uid, id)),
      onRefreshQuests: async () => this.apply(await this.repo.refreshQuests(this.uid)),
    });
    this.result = new MatchResultModal(mount, (doubled, stay) => this.claimResult(doubled, stay));

    watchNewVersion(() => this.statusUi.showNewVersion());
    let step: BootStep = 'status';
    try {
      const services = initFirebase(config);
      this.online = services.online;
      const rtdb = services.rtdb;
      if (rtdb) {
        // 점검 중이면 로그인 · 프로필을 건드리지 않고 점검 화면만 (점검이 끝나면 StatusUI가 새로고침)
        bootScreen.step('status');
        const [status] = await Promise.all([firstServerStatus(rtdb, 3000), waitServerOffset(2500)]);
        this.statusUi.setStatus(status);
        watchServerStatus(rtdb, (s) => this.statusUi.setStatus(s));
        watchConnection(rtdb, (on) => this.statusUi.setConnected(on));
        if (status.maintenance) {
          bootScreen.done();
          return;
        }
      }
      step = 'auth';
      bootScreen.step('auth');
      this.uid = await ensureSignedIn();
      // 로비 채팅 · 친구 (오프라인이면 패널에 '온라인 연결 필요'만 보임)
      this.social = new SocialService(services.rtdb, this.uid, services.online);
      new SocialDock(this.social);
      step = 'profile';
      bootScreen.step('profile');
      this.profile = await this.repo.loadOrCreateProfile(this.uid);
      // 시즌 넘김 · 과제 갱신 (실패해도 로비는 연다)
      try {
        const season = await this.repo.rolloverSeasonIfNeeded(this.uid);
        this.profile = season.profile;
        this.profile = await this.repo.refreshQuests(this.uid);
      } catch (err) {
        console.warn('[lobby] 시즌 · 과제 갱신 실패', err);
      }
      step = 'lobby';
      this.lobby.show(this.profile);
    } catch (err) {
      throw new BootError(step, err);
    }
    bootScreen.done();
    void syncLeaderboard(this.profile);
    void this.social.start(this.profile.nickname);
    if (!this.online) this.lobby.setToast('오프라인 모드: 진행도는 이 브라우저에만 저장돼요.');
    // 처음 온 사람에게 게임 흐름 안내 (점검 화면이 떠 있으면 다음 접속 때)
    if (!this.statusUi.isMaintenance) guide.openIfFirst();
  }

  private apply(next: UserProfileDoc): void {
    this.profile = next;
    this.lobby.show(next);
  }

  private async reload(): Promise<void> {
    this.apply(await this.repo.loadOrCreateProfile(this.uid));
  }

  // ---------------------------------------------------------------- 매치

  private startTournament(useFateStones: number): void {
    const p = this.profile;
    if (!p) return;
    const t = new LocalBotTransport();
    this.consumedFateStones = Math.min(useFateStones, p.economy.fateStones);
    this.enterMatch(t, 'TOURNAMENT');
    t.startTournament({
      myName: p.nickname,
      myJob: p.loadout.selectedJobId,
      myArt: p.loadout.defaultArtId,
      unlockedArts: p.progression.unlockedArts,
      unlockedEngravings: p.progression.unlockedEngravings,
      fateStones: this.consumedFateStones,
      botDifficulty: botDifficultyForRating(p.stats.rating),
      myLook: lookOf(p),
    });
  }

  private startPractice(): void {
    const p = this.profile;
    if (!p) return;
    const t = new LocalBotTransport();
    this.consumedFateStones = 0;
    this.enterMatch(t, 'PRACTICE');
    t.startLocalDuel({
      playerJob: p.loadout.selectedJobId,
      playerArt: p.loadout.defaultArtId,
      myName: p.nickname,
      botDifficulty: 'NORMAL',
      myLook: lookOf(p),
    });
  }

  private enterMatch(t: LocalBotTransport, mode: 'TOURNAMENT' | 'PRACTICE'): void {
    this.leaveMatch();
    this.transport = t;
    this.lobby.hide();
    document.body.classList.add('in-match');
    document.body.dataset.matchMode = mode;
    this.statusUi.setInMatch(true);
    this.social?.setPresence('match');
    const jobs = new Map<number, JobId>();
    this.offEvents = t.onEvent((e) => this.onMatchEvent(e));
    const offState = t.onMatchState((s) => {
      for (const pl of s.players) jobs.set(pl.slotId, pl.jobId);
    });
    const prevOff = this.offEvents;
    this.offEvents = () => { prevOff(); offState(); };
    const myJob = this.profile?.loadout.selectedJobId ?? 'vanguard';
    this.shell.mountMatch(t, {
      mode,
      jobOf: (slot) => (slot === t.mySlotId ? myJob : jobs.get(slot) ?? null),
    });
  }

  /** 매치 화면에서 나가기 (토너먼트는 보상 없이 포기) */
  leaveMatch(): void {
    this.offEvents?.();
    this.offEvents = null;
    this.transport?.leave();
    this.transport = null;
    this.shell.unmountMatch();
    document.body.classList.remove('in-match');
    this.statusUi.setInMatch(false);
    this.social?.setPresence('lobby');
    delete document.body.dataset.matchMode;
  }

  backToLobby(): void {
    this.leaveMatch();
    if (this.profile) this.lobby.show(this.profile);
  }

  private onMatchEvent(e: MatchEvent): void {
    if (e.type !== 'MATCH_END' || !this.profile) return;
    const isDailyBonus = this.takeDailyBonusSlot();
    this.pendingSummary = { jobId: this.profile.loadout.selectedJobId, rank: e.placement, roundWins: e.roundWins, isDailyBonus, canSpectate: e.canSpectate === true };
    // 마지막 장면을 잠깐 보여 준 뒤 결과 창
    window.setTimeout(() => {
      if (!this.pendingSummary) return;
      this.result.open({ ...this.pendingSummary, canWatchDoubleAd: false });
    }, 1800);
  }

  /** 오늘 몇 번째 판인지 (이 브라우저 기준). 3판까지 일일 보너스 */
  private takeDailyBonusSlot(): boolean {
    const today = questDayIndex(Date.now());
    let rec = { day: today, count: 0 };
    try {
      const raw = localStorage.getItem(DAILY_BONUS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as { day: number; count: number };
        if (parsed.day === today) rec = parsed;
      }
      rec.count += 1;
      localStorage.setItem(DAILY_BONUS_KEY, JSON.stringify(rec));
    } catch {
      rec.count += 1;
    }
    return rec.count <= DAILY_BONUS_MATCHES;
  }

  /** stay: 정산만 하고 매치 화면에 남아 관전 (나가기는 확인 없이) */
  private async claimResult(doubled: boolean, stay = false): Promise<{ soulLevelAfter: number; masteryLevelAfter: number }> {
    const s = this.pendingSummary;
    this.pendingSummary = null;
    const before = this.profile;
    if (!s || !before) {
      this.backToLobby();
      return { soulLevelAfter: 1, masteryLevelAfter: 1 };
    }
    try {
      const res = await this.repo.commitMatchResult({
        uid: this.uid,
        jobId: s.jobId,
        rank: s.rank,
        roundWins: s.roundWins,
        consumedFateStones: this.consumedFateStones,
        isDailyBonus: s.isDailyBonus,
        isAdDoubled: doubled,
      });
      this.profile = res.profile;
      void syncLeaderboard(res.profile);
      if (stay && this.transport) document.body.dataset.matchMode = 'SPECTATOR';
      else this.backToLobby();
      // 이번 판으로 끝낸 과제 · 업적 안내
      const n = claimableRewardCount(res.profile);
      if (n > 0 && !stay) window.setTimeout(() => this.lobby.setToast(`🎁 받을 수 있는 과제 · 업적 보상이 ${n}개 있어요 (📋 탭)`), 300);
      return {
        soulLevelAfter: res.profile.progression.soulLevel,
        masteryLevelAfter: res.profile.progression.jobMastery[s.jobId]?.level ?? 1,
      };
    } catch (err) {
      this.backToLobby();
      this.lobby.setToast(`정산을 저장하지 못했어요. ${describeError(err)}`);
      return {
        soulLevelAfter: before.progression.soulLevel,
        masteryLevelAfter: before.progression.jobMastery[s.jobId]?.level ?? 1,
      };
    }
  }
}

/** 프로필에 저장된 장착 외형 → 전투 화면 외형 (가지고 있는 것만, 무기 스킨은 그 직업 것만) */
function lookOf(p: UserProfileDoc): CosmeticLook {
  const c = p.loadout.cosmeticParts;
  if (!c) return {};
  const owned = (id: string | null | undefined) => (id && p.progression.ownedCosmetics.includes(id) ? id : null);
  const weapon = owned(c.weapon) && COSMETICS[c.weapon]?.jobId === p.loadout.selectedJobId ? c.weapon : null;
  const aura = c.aura !== 'none' && owned(`aura_${c.aura}`) ? c.aura : 'none';
  return { ...(weapon ? { weapon } : {}), cloak: owned(c.cloak), aura, title: owned(c.title), emblem: owned(c.emblem) };
}
