// =============================================================================
// 앱 흐름: 로그인 → 프로필 → 로비 ↔ 매치 → 정산 → 로비
//
// 매치 통신은 지금 LocalBotTransport (나 + 봇 7명)만 있다.
// Firebase 실시간 매칭(FirebaseMatchTransport)이 생기면 startTournament()에서 교체한다.
// =============================================================================

import { JobId } from '@augmentia/shared/data/constants';
import { fetchLeaderboard, syncLeaderboard } from '../net/leaderboard';
import { botDifficultyForRating } from '@augmentia/shared/domain/ranking';
import { questDayIndex } from '@augmentia/shared/domain/quests';
import { IMatchTransport, MatchEvent } from '@augmentia/shared/protocol/transport';
import { LobbyView } from '../ui/LobbyView';
import { MatchResultModal } from '../ui/MatchResultModal';
import { describeError } from '../ui/errorText';
import { ensureSignedIn, FirebaseConfigInput, initFirebase } from '../net/firebaseClient';
import { LocalBotTransport } from '../net/LocalBotTransport';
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
          if (this.profile) void syncLeaderboard(this.profile);
        }
        return ok;
      },
      onSaveLoadout: async (loadout) => this.apply(await this.repo.saveLoadout(this.uid, loadout)),
      onPerformRebirth: async (job) => this.apply(await this.repo.performRebirth(this.uid, job)),
      onClaimMilestone: async (jobId, level) => this.apply(await this.repo.claimMasteryMilestone(this.uid, jobId, level)),
      onUnlockItem: async (target) => this.apply(await this.repo.unlockWithSoulStones(this.uid, target)),
      onChargeFateStone: async () => this.apply(await this.repo.grantFateStone(this.uid)),
      onLoadLeaderboard: () => fetchLeaderboard(),
    });
    this.result = new MatchResultModal(mount, (doubled, stay) => this.claimResult(doubled, stay));

    const services = initFirebase(config);
    this.online = services.online;
    this.uid = await ensureSignedIn();
    this.profile = await this.repo.loadOrCreateProfile(this.uid);
    // 시즌 넘김 · 과제 갱신 (실패해도 로비는 연다)
    try {
      const season = await this.repo.rolloverSeasonIfNeeded(this.uid);
      this.profile = season.profile;
      this.profile = await this.repo.refreshQuests(this.uid);
    } catch (err) {
      console.warn('[lobby] 시즌 · 과제 갱신 실패', err);
    }
    this.lobby.show(this.profile);
    void syncLeaderboard(this.profile);
    if (!this.online) this.lobby.setToast('오프라인 모드: 진행도는 이 브라우저에만 저장돼요.');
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
    });
  }

  private enterMatch(t: LocalBotTransport, mode: 'TOURNAMENT' | 'PRACTICE'): void {
    this.leaveMatch();
    this.transport = t;
    this.lobby.hide();
    document.body.classList.add('in-match');
    document.body.dataset.matchMode = mode;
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
