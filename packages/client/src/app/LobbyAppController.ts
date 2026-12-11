// =============================================================================
// 앱 흐름: 로그인 → 프로필 → 로비 ↔ 매치 → 정산 → 로비
//
// 매치 통신: 온라인이면 8인 아레나는 Firebase 매칭(Matchmaker → OnlineMatchTransport),
// 오프라인이거나 연습전은 LocalBotTransport (나 + 봇). 둘 다 IMatchTransport라 화면 쪽은 같다.
// 매치 코드(시뮬레이션 · 통신)는 크기가 커서 처음 경기를 시작할 때(또는 로비에서 미리) 따로 받는다.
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
import { onMatchStartGesture } from '../ui/ScreenMode';
import type { Matchmaker } from '../net/online/Matchmaker';
import type { PartyService } from '../net/online/PartyService';
import type { LobbySeed } from '../net/online/onlineProtocol';
import { getFirebaseServices } from '../net/firebaseClient';
import { QueueOverlay } from '../ui/QueueOverlay';
import { RejoinPrompt } from '../ui/RejoinPrompt';
import { get, ref } from 'firebase/database';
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
  /** 전투 엔진(Phaser)을 받을 때까지 (첫 경기 전에 한 번) */
  prepareMatch(): Promise<void>;
}

const DAILY_BONUS_KEY = 'augmentia.dailyMatches';
/** 진행 중인 온라인 경기 (새로고침 뒤 돌아가기) */
const ACTIVE_MATCH_KEY = 'augmentia.activeMatch';
const ACTIVE_MATCH_MAX_AGE_MS = 2 * 3600 * 1000;

interface ActiveMatchRecord {
  uid: string;
  mid: string;
  slot: number;
  at: number;
  /** 들어갈 때 넣은 운명석 (정산 때 차감) */
  fate: number;
}

function loadActiveMatch(uid: string): ActiveMatchRecord | null {
  try {
    const r = JSON.parse(localStorage.getItem(ACTIVE_MATCH_KEY) ?? 'null') as ActiveMatchRecord | null;
    return r && r.uid === uid && Date.now() - r.at < ACTIVE_MATCH_MAX_AGE_MS ? r : null;
  } catch {
    return null;
  }
}

function saveActiveMatch(r: ActiveMatchRecord | null): void {
  try {
    if (r) localStorage.setItem(ACTIVE_MATCH_KEY, JSON.stringify(r));
    else localStorage.removeItem(ACTIVE_MATCH_KEY);
  } catch {
    /* 무시 */
  }
}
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
  private transport: IMatchTransport | null = null;
  /** 온라인 매칭 · 파티 (온라인일 때만) */
  private matchmaker: Matchmaker | null = null;
  private party: PartyService | null = null;
  private dock: SocialDock | null = null;
  private readonly queueUi = new QueueOverlay();
  private matchCode: Promise<typeof import('../net/matchModules')> | null = null;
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
      onStartLocalPractice: () => void this.startPractice(),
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
      this.dock = new SocialDock(this.social);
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
      this.lobby.setOnlineMatch(this.online && !!services.rtdb);
      this.lobby.show(this.profile);
    } catch (err) {
      throw new BootError(step, err);
    }
    bootScreen.done();
    void syncLeaderboard(this.profile);
    void this.social.start(this.profile.nickname);
    void this.startParty();
    void this.offerRejoin();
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

  /** 로비에 있는 동안 매치 코드를 미리 받아 둔다 */
  prefetchMatchCode(): void {
    void this.loadMatchCode().catch(() => undefined);
  }

  private loadMatchCode(): Promise<typeof import('../net/matchModules')> {
    this.matchCode ??= import('../net/matchModules');
    return this.matchCode;
  }

  /** 온라인이면 파티 기능을 켠다 (파티장이 매치를 잡으면 파티원도 따라 들어감) */
  private async startParty(): Promise<void> {
    const rtdb = this.online ? getFirebaseServices().rtdb : null;
    if (!rtdb || !this.dock) return;
    const { PartyService } = await this.loadMatchCode();
    const party = new PartyService(rtdb, this.uid, () => this.profile?.nickname ?? '');
    this.party = party;
    party.start();
    this.dock.attachParty(party);
    party.onMatch((mid) => {
      if (this.transport || this.matchmaker) return; // 이미 경기 중 · 매칭 중
      this.lobby.setToast('🎮 파티장이 경기를 잡았어요. 같이 들어가요!');
      void this.startOnline(0, mid);
    });
  }

  private async startTournament(useFateStones: number): Promise<void> {
    const p = this.profile;
    if (!p) return;
    onMatchStartGesture();
    if (this.online && getFirebaseServices().rtdb) {
      await this.startOnline(useFateStones);
      return;
    }
    await this.startLocalTournament(useFateStones);
  }

  /** 봇 7명과 8인 아레나 (오프라인 · 온라인 매칭을 못 쓸 때) */
  private async startLocalTournament(useFateStones: number): Promise<void> {
    const p = this.profile;
    if (!p) return;
    if (!(await this.ensureEngine())) return;
    const { LocalBotTransport } = await this.loadMatchCode();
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

  /**
   * 온라인 8인 아레나: 20초 동안 사람을 모으고 빈자리는 봇. joinMid: 파티원이 파티장이 잡은 매치로
   */
  private async startOnline(useFateStones: number, joinMid?: string): Promise<void> {
    const p = this.profile;
    const rtdb = getFirebaseServices().rtdb;
    if (!p || !rtdb || this.matchmaker) return;
    const party = this.party;
    if (!joinMid && party?.party && !party.isLeader) {
      this.lobby.setToast('파티장이 8인 아레나를 시작하면 같이 들어가요');
      return;
    }
    if (!(await this.ensureEngine())) return;
    const { Matchmaker } = await this.loadMatchCode();
    this.consumedFateStones = Math.min(useFateStones, p.economy.fateStones);
    const seed: LobbySeed = {
      name: p.nickname,
      jobId: p.loadout.selectedJobId,
      artId: p.loadout.defaultArtId,
      unlockedArts: p.progression.unlockedArts,
      unlockedEngravings: p.progression.unlockedEngravings,
      fateStones: this.consumedFateStones,
      look: lookOf(p),
      rating: p.stats.rating,
      ...(party?.party ? { party: party.party.pid } : {}),
    };
    const mm = new Matchmaker(rtdb, this.uid);
    this.matchmaker = mm;
    const partySize = party?.isLeader ? party.size : 1;
    let cancelled = false;
    this.queueUi.open(joinMid ? party?.size ?? 1 : partySize, () => {
      cancelled = true;
      mm.cancel();
    });
    const found = await mm.find(seed, {
      size: partySize,
      ...(joinMid ? { joinMid } : {}),
      onReserved: (mid) => {
        if (party?.isLeader && !joinMid) void party.announceMatch(mid);
      },
    }, (st) => this.queueUi.update(st));
    this.matchmaker = null;
    this.queueUi.close();
    if (!found) {
      if (mm.failure === 'PERMISSION' && !joinMid) {
        // 온라인 매칭 규칙이 아직 서버에 없으면 봇전으로 (운영자가 규칙을 배포하면 자동으로 온라인)
        this.lobby.setToast('온라인 매칭을 쓸 수 없어서 봇전으로 시작할게요.');
        await this.startLocalTournament(useFateStones);
      } else if (!cancelled) {
        this.lobby.setToast('경기를 찾지 못했어요. 잠시 뒤 다시 시도해 주세요.');
      }
      return;
    }
    this.enterMatch(found.transport, 'TOURNAMENT');
    try {
      await found.transport.joinArena();
      saveActiveMatch({ uid: this.uid, mid: found.mid, slot: found.transport.mySlotId, at: Date.now(), fate: this.consumedFateStones });
    } catch (err) {
      this.backToLobby();
      this.lobby.setToast(`경기에 들어가지 못했어요. ${describeError(err)}`);
    }
  }

  private async startPractice(): Promise<void> {
    const p = this.profile;
    if (!p) return;
    onMatchStartGesture();
    if (!(await this.ensureEngine())) return;
    const { LocalBotTransport } = await this.loadMatchCode();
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

  /** 전투 엔진이 아직이면 받기 (보통 로비에 있는 동안 미리 받아져 있다) */
  private async ensureEngine(): Promise<boolean> {
    let slow = 0;
    try {
      slow = window.setTimeout(() => this.lobby.setToast('⚔️ 전투 화면 불러오는 중…'), 250);
      await Promise.all([this.shell.prepareMatch(), this.loadMatchCode()]);
      return true;
    } catch (err) {
      this.lobby.setToast(`전투 화면을 불러오지 못했어요. 새로고침해 주세요. (${describeError(err)})`);
      return false;
    } finally {
      window.clearTimeout(slow);
    }
  }

  private enterMatch(t: IMatchTransport, mode: 'TOURNAMENT' | 'PRACTICE'): void {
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

  /**
   * 새로고침 · 앱 재시작 전에 하던 온라인 경기가 아직 진행 중이면 돌아가기 (끝났으면 결과 받기).
   * 그동안에는 봇이 대신 싸웠고, 혼자 남은 방장이었다면 경기가 멈춰 있다가 이어서 진행된다.
   */
  private async offerRejoin(): Promise<void> {
    const rec = loadActiveMatch(this.uid);
    const rtdb = this.online ? getFirebaseServices().rtdb : null;
    if (!rec || !rtdb) return;
    try {
      const base = `matches/${rec.mid}`;
      const [meta, seat, st] = await Promise.all([get(ref(rtdb, `${base}/meta`)), get(ref(rtdb, `${base}/seats/${this.uid}`)), get(ref(rtdb, `${base}/state`))]);
      const m = meta.val() as { state?: string } | null;
      if (!m || (m.state !== 'running' && m.state !== 'ended') || seat.val() !== rec.slot) {
        saveActiveMatch(null);
        return;
      }
      const state = typeof st.val() === 'string' ? (JSON.parse(st.val() as string) as { phase: string; round: number; players: { slotId: number; eliminated: boolean; placement: number }[] }) : null;
      const me = state?.players.find((p) => p.slotId === rec.slot);
      const ended = m.state === 'ended' || state?.phase === 'ENDED' || me?.eliminated === true;
      const phaseName: Record<string, string> = { PREP: '정비', COMBAT: '전투', ROUND_RESULT: '결과', ENDED: '종료' };
      const detail = ended
        ? `최종 ${me?.placement || '?'}위로 끝났어요. 보상을 받아 가세요.`
        : `R${state?.round ?? '?'} ${phaseName[state?.phase ?? ''] ?? ''} 중이에요. 자리를 비운 동안에는 봇이 대신 싸웠어요.`;
      const yes = await new RejoinPrompt().ask({ title: ended ? '끝난 경기가 있어요' : '진행 중인 경기가 있어요', detail, ended });
      if (!yes) {
        saveActiveMatch(null);
        return;
      }
      if (this.transport || this.matchmaker) return;
      if (!(await this.ensureEngine())) return;
      const { OnlineMatchTransport } = await this.loadMatchCode();
      const t = new OnlineMatchTransport({ db: rtdb, mid: rec.mid, uid: this.uid, mySlot: rec.slot, botDifficulty: 'NORMAL' });
      this.consumedFateStones = rec.fate;
      this.enterMatch(t, 'TOURNAMENT');
      await t.joinArena();
      saveActiveMatch({ ...rec, at: Date.now() });
    } catch (err) {
      console.warn('[rejoin]', err);
    }
  }

  /** 매치 화면에서 나가기 (토너먼트는 보상 없이 포기) */
  leaveMatch(): void {
    // 스스로 나가면(포기 · 정산 후) 다시 들어가기 대상이 아니다
    if (this.transport) saveActiveMatch(null);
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
    saveActiveMatch(null); // 정산했으면 다시 들어가 보상을 또 받지 않게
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
