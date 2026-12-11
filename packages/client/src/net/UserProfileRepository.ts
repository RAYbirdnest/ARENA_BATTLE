// Firestore와 같은 이름의 함수 — 온라인이면 Firestore, 오프라인 게스트면 localStorage (profileDb.ts)
import {
  doc,
  getDoc,
  setDoc,
  runTransaction,
  collection,
  addDoc,
  query,
  limit,
  getDocs,
} from './profileDb';
import {
  JobId,
  MATCH_RULES,
  PROGRESSION_RULES,
  RebirthJobId,
} from '@augmentia/shared/data/constants';
import { ARCANE_ARTS, ArcaneArtId } from '@augmentia/shared/data/arcaneArts';
import { ENGRAVINGS, ENGRAVING_UNLOCK_COST } from '@augmentia/shared/data/engravings';
import { getJobMasteryMilestones } from '@augmentia/shared/data/cosmetics';
import { applyMatchRating, seasonIdAt, seasonRewardFor, softResetRating } from '@augmentia/shared/domain/ranking';
import { ACHIEVEMENTS_BY_ID, achievementValue } from '@augmentia/shared/domain/achievements';
import {
  QuestState,
  applyMatchToQuests,
  claimQuest as claimQuestState,
  questDayIndex,
  questWeekIndex,
  refreshQuests as refreshQuestState,
} from '@augmentia/shared/domain/quests';
import { checkShopPurchase, shopPriceOf } from '@augmentia/shared/data/shop';
import { isRebirthJob } from '@augmentia/shared/data/jobs';
import {
  calculateMatchExp,
  calculateMatchSoulStones,
  calculateRebirthSoulStones,
  executeRebirth,
  getRequiredMasteryExp,
  getRequiredSoulExp,
  JobMasteryState,
  SoulProgressionState,
} from '@augmentia/shared/domain/progression';
import { getFirebaseServices, getServerNowMs } from './firebaseClient';

export interface CosmeticPartsLoadout {
  body: string;
  weapon: string;
  cloak: string | null;
  aura: 'none' | 'silver' | 'gold' | 'prismatic';
  /** 숙련 Lv.4 칭호 (cosmetics.ts의 title_*), 없으면 표시 안 함 */
  title?: string | null;
  /** 숙련 Lv.10 문장 (cosmetics.ts의 emblem_*) */
  emblem?: string | null;
}

export interface UserProfileDoc {
  uid: string;
  nickname: string;
  authProvider: 'anonymous' | 'email' | 'google';
  createdAt: number;
  lastLoginAt: number;
  economy: {
    soulStones: number;
    fateStones: number;
    adFreePass: boolean;
    lastAdRewardAt: number;
    /** 운명석 충전 하루 횟수 (한국 시간 날짜 번호 · 그날 횟수) — 첫 충전 때 생김 */
    adRewardDay?: number;
    adRewardsToday?: number;
  };
  progression: SoulProgressionState & {
    unlockedEngravings: string[];
    unlockedArts: ArcaneArtId[];
    ownedCosmetics: string[];
    achievements: Record<string, number>;
  };
  loadout: {
    selectedJobId: JobId;
    defaultArtId: ArcaneArtId;
    cosmeticParts?: CosmeticPartsLoadout;
  };
  stats: {
    matchesPlayed: number;
    wins: number;
    top3: number;
    rating: number;
  };
  /** 일일 · 주간 과제 (refreshQuests()가 처음 만든다) */
  quests?: QuestState;
  /** 시즌 번호 · 이번 시즌 최고 RP (첫 시즌 넘김 때 생긴다) */
  season?: { id: number; peakRating: number };
}

const DEFAULT_ARTS: ArcaneArtId[] = ['blink', 'aegis_ward', 'flame_brand', 'purify'];
const ALL_JOBS: JobId[] = [
  'vanguard',
  'arcanist',
  'ranger',
  'berserker',
  'necromancer',
  'shadowblade',
];

function createDefaultMasteryMap(): Record<JobId, JobMasteryState> {
  const map = {} as Record<JobId, JobMasteryState>;
  for (const jobId of ALL_JOBS) {
    map[jobId] = {
      level: 1,
      exp: 0,
      totalExp: 0,
      matches: 0,
      wins: 0,
      claimedMilestones: [],
    };
  }
  return map;
}

export class UserProfileRepository {
  /** 최초 접속 시 프로필 자동 생성, 기존 유저는 로드 */
  public async loadOrCreateProfile(uid: string): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);
    const snap = await getDoc(userRef);

    if (snap.exists()) {
      return snap.data() as UserProfileDoc;
    }

    const now = getServerNowMs();
    const fresh: UserProfileDoc = {
      uid,
      nickname: `기사_${uid.slice(0, 5)}`,
      authProvider: 'anonymous',
      createdAt: now,
      lastLoginAt: now,
      economy: {
        soulStones: 0,
        fateStones: 0,
        adFreePass: false,
        lastAdRewardAt: 0,
      },
      progression: {
        rebirthCount: 0,
        soulLevel: 1,
        soulExp: 0,
        overflowExp: 0,
        unlockedJobs: ['vanguard', 'arcanist', 'ranger'],
        jobMastery: createDefaultMasteryMap(),
        unlockedEngravings: [],
        unlockedArts: [...DEFAULT_ARTS],
        ownedCosmetics: [],
        achievements: {},
      },
      loadout: {
        selectedJobId: 'vanguard',
        defaultArtId: 'blink',
        cosmeticParts: {
          body: 'body_vanguard',
          weapon: 'wpn_sword',
          cloak: null,
          aura: 'none',
        },
      },
      stats: {
        matchesPlayed: 0,
        wins: 0,
        top3: 0,
        rating: 1000,
      },
    };

    await setDoc(userRef, fresh);
    return fresh;
  }

  /** 닉네임 중복 방지 원자적 예약 */
  public async reserveNickname(uid: string, rawName: string): Promise<boolean> {
    const trimmed = rawName.trim();
    const normalized = trimmed.toLowerCase();
    // Firestore 규칙과 같은 조건: 한글 · 영문 · 숫자 · 밑줄 2~16자
    if (!/^[가-힣A-Za-z0-9_]{2,16}$/.test(trimmed)) return false;

    const { db } = getFirebaseServices();
    const nameRef = doc(db, 'nicknames', normalized);
    const userRef = doc(db, 'users', uid);

    return runTransaction(db, async (tx) => {
      const nameSnap = await tx.get(nameRef);
      if (nameSnap.exists() && nameSnap.data().uid !== uid) return false;

      tx.set(nameRef, { uid, displayName: trimmed, createdAt: getServerNowMs() });
      tx.update(userRef, { nickname: trimmed });
      return true;
    });
  }

  /** 직업 · 기본 고유 비술 · 코스메틱 파츠 장착 저장 */
  public async saveLoadout(
    uid: string,
    loadout: {
      selectedJobId: JobId;
      defaultArtId: ArcaneArtId;
      cosmeticParts: CosmeticPartsLoadout;
    }
  ): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);

    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;

      if (!data.progression.unlockedJobs.includes(loadout.selectedJobId)) {
        throw new Error('JOB_LOCKED');
      }
      if (!data.progression.unlockedArts.includes(loadout.defaultArtId)) {
        throw new Error('ART_LOCKED');
      }

      const next: UserProfileDoc = { ...data, loadout };
      tx.set(userRef, next);
      return next;
    });
  }

  /** 매치 종료 정산: 영혼 EXP · 직업 숙련도 EXP · 영혼석 · 전적 원자적 저장 */
  public async commitMatchResult(params: {
    uid: string;
    jobId: JobId;
    rank: number;
    roundWins: number;
    consumedFateStones: number;
    isDailyBonus: boolean;
    isAdDoubled: boolean;
  }): Promise<{ gainedExp: number; gainedSoulStones: number; profile: UserProfileDoc }> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', params.uid);

    const gainedExp = calculateMatchExp({
      rank: params.rank,
      roundWins: params.roundWins,
      isDailyBonus: params.isDailyBonus,
      isAdDoubled: params.isAdDoubled,
    });
    const gainedSoulStones = calculateMatchSoulStones({
      rank: params.rank,
      roundWins: params.roundWins,
      isAdDoubled: params.isAdDoubled,
    });

    const updated = await runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;
      const nextRating = applyMatchRating(data.stats.rating, params.rank);

      // 1) 영혼 레벨업 & 만렙 초과 이월(최대 300)
      let soulLevel = data.progression.soulLevel;
      let soulExp = data.progression.soulExp + gainedExp;
      let overflowExp = data.progression.overflowExp;

      while (soulLevel < PROGRESSION_RULES.MAX_SOUL_LEVEL) {
        const req = getRequiredSoulExp(soulLevel, data.progression.rebirthCount);
        if (soulExp < req) break;
        soulExp -= req;
        soulLevel += 1;
      }
      if (soulLevel >= PROGRESSION_RULES.MAX_SOUL_LEVEL) {
        overflowExp = Math.min(PROGRESSION_RULES.MAX_OVERFLOW_EXP, overflowExp + soulExp);
        soulExp = 0;
      }

      // 2) 직업 숙련도 영구 누적 (Lv.1 ~ Lv.10)
      const mastery = data.progression.jobMastery[params.jobId] ?? {
        level: 1,
        exp: 0,
        totalExp: 0,
        matches: 0,
        wins: 0,
        claimedMilestones: [],
      };
      let mLevel = mastery.level;
      let mExp = mastery.exp + gainedExp;
      while (mLevel < PROGRESSION_RULES.MAX_MASTERY_LEVEL) {
        const req = getRequiredMasteryExp(mLevel);
        if (req <= 0 || mExp < req) break;
        mExp -= req;
        mLevel += 1;
      }
      if (mLevel >= PROGRESSION_RULES.MAX_MASTERY_LEVEL) mExp = 0;

      const nextProfile: UserProfileDoc = {
        ...data,
        lastLoginAt: getServerNowMs(),
        economy: {
          ...data.economy,
          soulStones: data.economy.soulStones + gainedSoulStones,
          fateStones: Math.max(
            0,
            Math.min(
              MATCH_RULES.MAX_FATE_STONES,
              data.economy.fateStones - params.consumedFateStones
            )
          ),
        },
        progression: {
          ...data.progression,
          soulLevel,
          soulExp,
          overflowExp,
          jobMastery: {
            ...data.progression.jobMastery,
            [params.jobId]: {
              ...mastery,
              level: mLevel,
              exp: mExp,
              totalExp: mastery.totalExp + gainedExp,
              matches: mastery.matches + 1,
              wins: mastery.wins + (params.rank === 1 ? 1 : 0),
            },
          },
        },
        stats: {
          matchesPlayed: data.stats.matchesPlayed + 1,
          wins: data.stats.wins + (params.rank === 1 ? 1 : 0),
          top3: data.stats.top3 + (params.rank <= 3 ? 1 : 0),
          // 1위 +48 ~ 8위 -40, 1000 RP 미만은 잃는 RP 절반 (shared ranking.ts)
          rating: nextRating,
        },
      };
      // 과제 진행: 오늘 · 이번 주 과제일 때만 (날이 바뀌었으면 refreshQuests() 후 다음 판부터)
      const now = getServerNowMs();
      if (data.quests && data.quests.day === questDayIndex(now) && data.quests.week === questWeekIndex(now)) {
        nextProfile.quests = applyMatchToQuests(data.quests, { jobId: params.jobId, rank: params.rank, roundWins: params.roundWins });
      }
      // 시즌 최고 RP
      if (data.season) {
        nextProfile.season = { id: data.season.id, peakRating: Math.max(data.season.peakRating, nextRating) };
      }

      tx.set(userRef, nextProfile);
      return nextProfile;
    });

    return { gainedExp, gainedSoulStones, profile: updated };
  }

  /** 환생 의식 실행 (만렙 Lv.10 + 기본 직업 숙련 Lv.5 → 상위 직업 전직 & 1/3/5차 환생 오라 해금) */
  public async performRebirth(
    uid: string,
    chosenPromotionJob?: RebirthJobId
  ): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);

    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;

      const res = executeRebirth(data.progression, chosenPromotionJob);
      if (!res.ok) throw new Error(res.reason);

      const nextCount = res.nextState.rebirthCount;
      const rebirthBonusStones = calculateRebirthSoulStones(nextCount);

      // 환생 차수별 오라 코스메틱 자동 지급
      const nextCosmetics = new Set(data.progression.ownedCosmetics);
      if (nextCount >= 1) nextCosmetics.add('aura_silver');
      if (nextCount >= 3) nextCosmetics.add('aura_gold');
      if (nextCount >= 5) nextCosmetics.add('aura_prismatic');

      const nextProfile: UserProfileDoc = {
        ...data,
        economy: {
          ...data.economy,
          soulStones: data.economy.soulStones + rebirthBonusStones,
        },
        progression: {
          ...data.progression,
          ...res.nextState,
          ownedCosmetics: [...nextCosmetics],
        },
      };

      tx.set(userRef, nextProfile);
      return nextProfile;
    });
  }

  /** 직업 숙련도 마일스톤 보상 수령 (영혼석 · 무기/망토 스킨 · 환생 전용 신화 각인) */
  public async claimMasteryMilestone(
    uid: string,
    jobId: JobId,
    level: 2 | 3 | 4 | 5 | 7 | 10
  ): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);

    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;

      const mastery = data.progression.jobMastery[jobId];
      if (!mastery || mastery.level < level) throw new Error('MASTERY_LEVEL_TOO_LOW');
      if (mastery.claimedMilestones.includes(level)) throw new Error('ALREADY_CLAIMED');

      const milestone = getJobMasteryMilestones(jobId).find((m) => m.level === level);
      if (!milestone) throw new Error('MILESTONE_NOT_FOUND');

      const nextCosmetics = new Set(data.progression.ownedCosmetics);
      if (milestone.cosmeticId) nextCosmetics.add(milestone.cosmeticId);

      const nextEngravings = new Set(data.progression.unlockedEngravings);
      if (milestone.unlockMythicEngravingId) {
        nextEngravings.add(milestone.unlockMythicEngravingId);
      }

      const nextProfile: UserProfileDoc = {
        ...data,
        economy: {
          ...data.economy,
          soulStones: data.economy.soulStones + (milestone.soulStones ?? 0),
        },
        progression: {
          ...data.progression,
          ownedCosmetics: [...nextCosmetics],
          unlockedEngravings: [...nextEngravings],
          jobMastery: {
            ...data.progression.jobMastery,
            [jobId]: {
              ...mastery,
              claimedMilestones: [...mastery.claimedMilestones, level],
            },
          },
        },
      };

      tx.set(userRef, nextProfile);
      return nextProfile;
    });
  }

  /** 성소 수평 해금: 영혼석으로 고유 비술(450) 또는 공용 해금 각인(350/500/700) 구매 */
  public async unlockWithSoulStones(
    uid: string,
    target: { kind: 'ART'; id: ArcaneArtId } | { kind: 'ENGRAVING'; id: string }
  ): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);

    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;

      if (target.kind === 'ART') {
        const def = ARCANE_ARTS[target.id];
        if (!def || data.progression.unlockedArts.includes(target.id)) {
          throw new Error('INVALID_UNLOCK');
        }
        if (data.economy.soulStones < def.soulStoneCost) {
          throw new Error('INSUFFICIENT_SOUL_STONES');
        }

        const next: UserProfileDoc = {
          ...data,
          economy: {
            ...data.economy,
            soulStones: data.economy.soulStones - def.soulStoneCost,
          },
          progression: {
            ...data.progression,
            unlockedArts: [...data.progression.unlockedArts, target.id],
          },
        };
        tx.set(userRef, next);
        return next;
      }

      const eng = ENGRAVINGS[target.id];
      if (!eng || eng.unlockedByDefault || eng.requiredJob) {
        throw new Error('INVALID_UNLOCK');
      }
      if (data.progression.unlockedEngravings.includes(target.id)) {
        throw new Error('ALREADY_UNLOCKED');
      }

      const cost = ENGRAVING_UNLOCK_COST[eng.tier];
      if (data.economy.soulStones < cost) {
        throw new Error('INSUFFICIENT_SOUL_STONES');
      }

      const next: UserProfileDoc = {
        ...data,
        economy: {
          ...data.economy,
          soulStones: data.economy.soulStones - cost,
        },
        progression: {
          ...data.progression,
          unlockedEngravings: [...data.progression.unlockedEngravings, target.id],
        },
      };
      tx.set(userRef, next);
      return next;
    });
  }

  /** 오늘 남은 운명석 충전 횟수 · 다음 충전 가능 시각 (UI 표시용) */
  public static fateChargeStatus(profile: UserProfileDoc, now = getServerNowMs()): { remainingToday: number; nextAvailableAt: number; full: boolean } {
    const today = questDayIndex(now);
    const used = profile.economy.adRewardDay === today ? profile.economy.adRewardsToday ?? 0 : 0;
    return {
      remainingToday: Math.max(0, MATCH_RULES.MAX_FATE_CHARGES_PER_DAY - used),
      nextAvailableAt: profile.economy.lastAdRewardAt + MATCH_RULES.FATE_CHARGE_COOLDOWN_MS,
      full: profile.economy.fateStones >= MATCH_RULES.MAX_FATE_STONES,
    };
  }

  /** 운명석 +1 충전 (보상형 광고 연동) — 상한 3개, 30분 간격, 하루 3회 */
  public async grantFateStone(uid: string): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);

    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;
      const now = getServerNowMs();
      const status = UserProfileRepository.fateChargeStatus(data, now);
      if (status.full) throw new Error('FATE_STONES_FULL');
      if (status.remainingToday <= 0) throw new Error('FATE_DAILY_LIMIT');
      if (now < status.nextAvailableAt) throw new Error('FATE_COOLDOWN');
      const today = questDayIndex(now);

      const next: UserProfileDoc = {
        ...data,
        economy: {
          ...data.economy,
          fateStones: data.economy.fateStones + 1,
          lastAdRewardAt: now,
          adRewardDay: today,
          adRewardsToday: (data.economy.adRewardDay === today ? data.economy.adRewardsToday ?? 0 : 0) + 1,
        },
      };
      tx.set(userRef, next);
      return next;
    });
  }

  /** 외형 상점 구매 (가격은 ID 접두사로 정해짐, shop.ts) */
  public async purchaseShopCosmetic(uid: string, cosmeticId: string): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);
    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;
      const err = checkShopPurchase(cosmeticId, data.economy.soulStones, data.progression.ownedCosmetics);
      if (err) throw new Error(err);
      const next: UserProfileDoc = {
        ...data,
        economy: { ...data.economy, soulStones: data.economy.soulStones - (shopPriceOf(cosmeticId) ?? 0) },
        progression: { ...data.progression, ownedCosmetics: [...data.progression.ownedCosmetics, cosmeticId] },
      };
      tx.set(userRef, next);
      return next;
    });
  }

  /** 업적 보상 받기 (조건은 프로필 값으로 판정, 규칙도 같은 값으로 검증) */
  public async claimAchievement(uid: string, achievementId: string): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);
    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;
      const def = ACHIEVEMENTS_BY_ID[achievementId];
      if (!def) throw new Error('NO_SUCH_ACHIEVEMENT');
      if (data.progression.achievements[achievementId] !== undefined) throw new Error('ALREADY_CLAIMED');
      if (achievementValue(def.metric, data) < def.target) throw new Error('NOT_COMPLETE');
      const cos = def.rewardCosmeticId;
      const next: UserProfileDoc = {
        ...data,
        economy: { ...data.economy, soulStones: data.economy.soulStones + def.rewardSoulStones },
        progression: {
          ...data.progression,
          achievements: { ...data.progression.achievements, [achievementId]: getServerNowMs() },
          ownedCosmetics: cos && !data.progression.ownedCosmetics.includes(cos)
            ? [...data.progression.ownedCosmetics, cos]
            : data.progression.ownedCosmetics,
        },
      };
      tx.set(userRef, next);
      return next;
    });
  }

  /** 날짜 · 주가 바뀌었으면 과제 교체 (로비 진입 시 호출). 바뀐 게 없으면 쓰지 않는다 */
  public async refreshQuests(uid: string): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);
    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;
      const hasRebirthJob = data.progression.unlockedJobs.some((j) => isRebirthJob(j));
      const quests = refreshQuestState(data.quests, uid, getServerNowMs(), hasRebirthJob);
      if (quests === data.quests) return data;
      const next: UserProfileDoc = { ...data, quests };
      tx.set(userRef, next);
      return next;
    });
  }

  /** 완료한 과제 보상 받기 */
  public async claimQuest(uid: string, questId: string): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);
    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;
      if (!data.quests) throw new Error('NO_QUESTS');
      const res = claimQuestState(data.quests, questId);
      if ('error' in res) throw new Error(res.error);
      const next: UserProfileDoc = {
        ...data,
        economy: { ...data.economy, soulStones: data.economy.soulStones + res.soulStones },
        quests: res.state,
      };
      tx.set(userRef, next);
      return next;
    });
  }

  /** 시즌이 바뀌었으면 RP 소프트 리셋 + 지난 시즌 최고 티어 보상 (로비 진입 시 호출) */
  public async rolloverSeasonIfNeeded(uid: string): Promise<{ profile: UserProfileDoc; reward: { soulStones: number; cosmeticId: string | null } | null }> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);
    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;
      const current = seasonIdAt(getServerNowMs());
      const prev = data.season ?? { id: 0, peakRating: data.stats.rating };
      if (prev.id >= current) return { profile: data, reward: null };
      const reward = seasonRewardFor(prev.peakRating, data.progression.ownedCosmetics);
      const rating = softResetRating(data.stats.rating);
      const next: UserProfileDoc = {
        ...data,
        season: { id: current, peakRating: rating },
        stats: { ...data.stats, rating },
        economy: { ...data.economy, soulStones: data.economy.soulStones + reward.soulStones },
        progression: {
          ...data.progression,
          ownedCosmetics: reward.cosmeticId ? [...data.progression.ownedCosmetics, reward.cosmeticId] : data.progression.ownedCosmetics,
        },
      };
      tx.set(userRef, next);
      return { profile: next, reward: { soulStones: reward.soulStones, cosmeticId: reward.cosmeticId } };
    });
  }

  /** 영혼 잔상(AI 고스트) 빌드 기여 저장 */
  public async saveSpiritEchoSnapshot(params: {
    round: number;
    sourceNickname: string;
    jobId: JobId;
    artId: ArcaneArtId;
    engravings: string[];
    armoryItems: string[];
    mythicRelic: string | null;
    scrolls: string[];
  }): Promise<void> {
    const { db } = getFirebaseServices();
    const colRef = collection(db, 'spiritEchoes', `R${params.round}`, 'pool');
    await addDoc(colRef, { ...params, recordedAt: getServerNowMs() });
  }

  /** 홀수 라운드용 영혼 잔상 1건 랜덤 조회 */
  public async fetchRandomSpiritEcho(round: number): Promise<Record<string, unknown> | null> {
    const { db } = getFirebaseServices();
    const q = query(collection(db, 'spiritEchoes', `R${round}`, 'pool'), limit(20));
    const snap = await getDocs(q);
    if (snap.empty) return null;
    const docs = snap.docs;
    const picked = docs[Math.floor(Math.random() * docs.length)];
    return picked ? picked.data() : null;
  }
}