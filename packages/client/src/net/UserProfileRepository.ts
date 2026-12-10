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
} from 'firebase/firestore';
import {
  JobId,
  MATCH_RULES,
  PROGRESSION_RULES,
  RebirthJobId,
} from '@augmentia/shared/data/constants';
import { ARCANE_ARTS, ArcaneArtId } from '@augmentia/shared/data/arcaneArts';
import { ENGRAVINGS, ENGRAVING_UNLOCK_COST } from '@augmentia/shared/data/engravings';
import { getJobMasteryMilestones } from '@augmentia/shared/data/cosmetics';
import { applyMatchRating } from '@augmentia/shared/domain/ranking';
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
import { getFirebaseServices } from './firebaseClient';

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

    const now = Date.now();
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
    if (trimmed.length < 2 || trimmed.length > 16) return false;

    const { db } = getFirebaseServices();
    const nameRef = doc(db, 'nicknames', normalized);
    const userRef = doc(db, 'users', uid);

    return runTransaction(db, async (tx) => {
      const nameSnap = await tx.get(nameRef);
      if (nameSnap.exists() && nameSnap.data().uid !== uid) return false;

      tx.set(nameRef, { uid, displayName: trimmed, createdAt: Date.now() });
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
        lastLoginAt: Date.now(),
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
          rating: applyMatchRating(data.stats.rating, params.rank),
        },
      };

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

  /** 운명석 사전 충전 (상한 3개 — 보상형 광고/일일 충전 연동용) */
  public async grantFateStone(uid: string, amount = 1): Promise<UserProfileDoc> {
    const { db } = getFirebaseServices();
    const userRef = doc(db, 'users', uid);

    return runTransaction(db, async (tx) => {
      const snap = await tx.get(userRef);
      if (!snap.exists()) throw new Error('USER_NOT_FOUND');
      const data = snap.data() as UserProfileDoc;
      const nextFate = Math.min(MATCH_RULES.MAX_FATE_STONES, data.economy.fateStones + amount);

      const next: UserProfileDoc = {
        ...data,
        economy: {
          ...data.economy,
          fateStones: nextFate,
          lastAdRewardAt: Date.now(),
        },
      };
      tx.set(userRef, next);
      return next;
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
    await addDoc(colRef, { ...params, recordedAt: Date.now() });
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