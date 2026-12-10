// =============================================================================
// Augmentia.io — Firestore 보안 규칙 자동 테스트
//
// 실행 (ARENA_BATTLE 폴더에서):
//   firebase emulators:exec --only firestore --project demo-augmentia "npm --prefix firebase/tests test"
//
// UserProfileRepository.ts가 실제로 보내는 데이터 모양을 흉내 내서
//   - 정상 동작은 통과(허용)하는지
//   - 조작 시도는 막히는지(거부)
// 를 확인한다.
// =============================================================================
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const rules = readFileSync(resolve(here, '../firestore.rules'), 'utf8');

// emulators:exec로 실행하면 FIRESTORE_EMULATOR_HOST가 자동 설정된다.
// 에뮬레이터를 따로 켜 두고 npm test만 돌리는 경우를 위해 기본 주소도 지정.
const firestoreOpts = process.env.FIRESTORE_EMULATOR_HOST
  ? { rules }
  : { rules, host: '127.0.0.1', port: 8080 };

const env = await initializeTestEnvironment({
  projectId: 'demo-augmentia',
  firestore: firestoreOpts,
});

// ---------------------------------------------------------------- 테스트 데이터
const U = 'alice01';
const OTHER = 'bob0002';
const JOBS = ['vanguard', 'arcanist', 'ranger', 'berserker', 'necromancer', 'shadowblade'];
const MIN = 60 * 1000;

const freshMastery = () => ({ level: 1, exp: 0, totalExp: 0, matches: 0, wins: 0, claimedMilestones: [] });
// 한국 시간 기준 날짜 번호 · 월요일 시작 주 번호 (shared quests.ts와 같은 계산)
const today = () => Math.floor((Date.now() + 9 * 3600 * 1000) / 86400000);
const weekOf = (day) => Math.floor((day + 3) / 7);
const q = (id, progress = 0, claimed = false) => ({ id, progress, claimed });
function freshQuests(day = today()) {
  return {
    day, week: weekOf(day),
    daily: [q('qd_play_3'), q('qd_top4_2'), q('qd_rounds_8')],
    weekly: [q('qw_play_15'), q('qw_rounds_40'), q('qw_win_2')],
  };
}

// UserProfileRepository.loadOrCreateProfile()의 기본 프로필과 같은 모양
function freshProfile(uid, now = Date.now()) {
  return {
    uid,
    nickname: `기사_${uid.slice(0, 5)}`,
    authProvider: 'anonymous',
    createdAt: now,
    lastLoginAt: now,
    economy: { soulStones: 0, fateStones: 0, adFreePass: false, lastAdRewardAt: 0 },
    progression: {
      rebirthCount: 0,
      soulLevel: 1,
      soulExp: 0,
      overflowExp: 0,
      unlockedJobs: ['vanguard', 'arcanist', 'ranger'],
      jobMastery: Object.fromEntries(JOBS.map((j) => [j, freshMastery()])),
      unlockedEngravings: [],
      unlockedArts: ['blink', 'aegis_ward', 'flame_brand', 'purify'],
      ownedCosmetics: [],
      achievements: {},
    },
    loadout: {
      selectedJobId: 'vanguard',
      defaultArtId: 'blink',
      cosmeticParts: { body: 'body_vanguard', weapon: 'wpn_sword', cloak: null, aura: 'none' },
    },
    stats: { matchesPlayed: 0, wins: 0, top3: 0, rating: 1000 },
  };
}

const clone = (o) => structuredClone(o);
const db = (uid) => env.authenticatedContext(uid).firestore();
const userDoc = (uid, asUid = uid) => db(asUid).doc(`users/${uid}`);

// 규칙을 끄고 미리 데이터를 넣어 둔다 (테스트 준비용)
async function seed(profile) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc(`users/${profile.uid}`).set(profile);
  });
  return profile;
}

// 10분 전에 만든 계정 (정산 간격 제한을 통과하도록)
function oldProfile(mutate) {
  const p = freshProfile(U, Date.now() - 10 * MIN);
  if (mutate) mutate(p);
  return p;
}

// 업적 20종 (shared achievements.ts와 같은 순서)
const ALL_ACH = ['ach_play_1', 'ach_play_10', 'ach_play_50', 'ach_play_200',
  'ach_top3_1', 'ach_top3_20', 'ach_win_1', 'ach_win_10', 'ach_win_50',
  'ach_rating_1300', 'ach_rating_1700', 'ach_rebirth_1', 'ach_rebirth_5',
  'ach_mastery_5', 'ach_mastery_10', 'ach_jobs_3', 'ach_jobs_6',
  'ach_eng_5', 'ach_eng_15', 'ach_arts_3'];

// 오래 플레이한 계정: 6직업 숙련 Lv.5, 업적 20개 모두 받음, 각인 · 비술 · 외형 다수
// 규칙이 가장 많은 값을 따져야 하는 경우라서, 식 평가 한도(1000개)에 여유가 있는지 확인하는 데 쓴다.
function veteranProfile(mutate) {
  const p = oldProfile((x) => {
    x.economy.soulStones = 5000;
    x.progression.rebirthCount = 5;
    x.progression.soulLevel = 8;
    x.progression.unlockedJobs = [...JOBS];
    for (const j of JOBS) {
      x.progression.jobMastery[j] = { level: 5, exp: 40, totalExp: 3000, matches: 60, wins: 12, claimedMilestones: [2, 3, 4, 5] };
    }
    x.progression.unlockedEngravings = Array.from({ length: 16 }, (_, i) => `eng_r${String(i + 1).padStart(2, '0')}`);
    x.progression.unlockedArts.push('frost_nova', 'time_rewind', 'soul_chain');
    x.progression.ownedCosmetics = ['aura_silver', 'aura_gold', 'aura_prismatic', 'title_ach_veteran',
      'title_ach_champion', 'title_ach_reborn', 'shop_r_cloak_ember', 'title_season_gold'];
    x.progression.achievements = Object.fromEntries(ALL_ACH.map((id) => [id, Date.now() - 60 * MIN]));
    x.stats = { matchesPlayed: 360, wins: 72, top3: 150, rating: 1750 };
  });
  if (mutate) mutate(p);
  return p;
}

// commitMatchResult()와 같은 방식으로 다음 프로필을 만든다
function settled(prev, { stones, exp, rank, job = 'vanguard', lastLoginAt = Date.now() }) {
  const n = clone(prev);
  const win = rank === 1 ? 1 : 0;
  n.lastLoginAt = lastLoginAt;
  n.economy.soulStones += stones;
  n.progression.soulExp += exp;
  const m = n.progression.jobMastery[job];
  m.exp += exp;
  m.totalExp += exp;
  m.matches += 1;
  m.wins += win;
  n.stats.matchesPlayed += 1;
  n.stats.wins += win;
  n.stats.top3 += rank <= 3 ? 1 : 0;
  n.stats.rating = Math.max(100, n.stats.rating + (rank <= 4 ? (5 - rank) * 12 : -(rank - 4) * 10));
  return n;
}

// ---------------------------------------------------------------- 실행기
const results = [];
async function test(name, fn) {
  await env.clearFirestore();
  try {
    await fn();
    results.push({ ok: true, name });
  } catch (e) {
    results.push({ ok: false, name, msg: (e && e.message) || String(e) });
  }
}

// ================================================================= 테스트 목록

// --- 프로필 생성 / 읽기
await test('[허용] 기본값으로 프로필 생성', async () => {
  await assertSucceeds(userDoc(U).set(freshProfile(U)));
});
await test('[거부] 생성할 때 영혼석 99999로 시작', async () => {
  const p = freshProfile(U);
  p.economy.soulStones = 99999;
  await assertFails(userDoc(U).set(p));
});
await test('[허용] 내 프로필 읽기', async () => {
  await seed(freshProfile(U));
  await assertSucceeds(userDoc(U).get());
});
await test('[거부] 남의 프로필 읽기', async () => {
  await seed(freshProfile(OTHER));
  await assertFails(userDoc(OTHER, U).get());
});
await test('[거부] 남의 프로필에 영혼석 쓰기', async () => {
  const p = await seed(freshProfile(OTHER));
  const n = clone(p);
  n.economy.soulStones = 5000;
  await assertFails(userDoc(OTHER, U).set(n));
});

// --- 닉네임 (reserveNickname과 같은 트랜잭션)
async function reserve(uid, name) {
  const d = db(uid);
  const nameRef = d.doc(`nicknames/${name.trim().toLowerCase()}`);
  const userRef = d.doc(`users/${uid}`);
  return d.runTransaction(async (tx) => {
    await tx.get(nameRef);
    tx.set(nameRef, { uid, displayName: name.trim(), createdAt: Date.now() });
    tx.update(userRef, { nickname: name.trim() });
  });
}
await test('[허용] 닉네임 변경 (용사Alice)', async () => {
  await seed(freshProfile(U));
  await assertSucceeds(reserve(U, '용사Alice'));
});
await test('[거부] 닉네임에 HTML 넣기 (XSS)', async () => {
  await seed(freshProfile(U));
  await assertFails(reserve(U, '<img src=x>'));
});
await test('[거부] 예약 없이 닉네임만 바꾸기', async () => {
  await seed(freshProfile(U));
  await assertFails(userDoc(U).update({ nickname: '몰래바꾼이름' }));
});

// --- 로드아웃
await test('[허용] 해금한 직업(arcanist) 선택', async () => {
  const p = await seed(freshProfile(U));
  const n = clone(p);
  n.loadout = {
    selectedJobId: 'arcanist',
    defaultArtId: 'blink',
    cosmeticParts: { body: 'body_arcanist', weapon: 'wpn_staff', cloak: null, aura: 'none' },
  };
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 잠긴 직업(berserker) 선택', async () => {
  const p = await seed(freshProfile(U));
  const n = clone(p);
  n.loadout = { ...n.loadout, selectedJobId: 'berserker' };
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 없는 황금 오라 장착', async () => {
  const p = await seed(freshProfile(U));
  const n = clone(p);
  n.loadout.cosmeticParts.aura = 'gold';
  await assertFails(userDoc(U).set(n));
});

// --- 매치 정산
await test('[허용] 정상 정산 (1위, 영혼석 +290)', async () => {
  const p = await seed(oldProfile());
  await assertSucceeds(userDoc(U).set(settled(p, { stones: 290, exp: 150, rank: 1 })));
});
await test('[허용] 정상 정산 (8위, RP -40)', async () => {
  const p = await seed(oldProfile());
  await assertSucceeds(userDoc(U).set(settled(p, { stones: 60, exp: 40, rank: 8 })));
});
await test('[거부] 정산 영혼석 +99999', async () => {
  const p = await seed(oldProfile());
  await assertFails(userDoc(U).set(settled(p, { stones: 99999, exp: 150, rank: 1 })));
});
await test('[거부] 정산 EXP +700 (최대 600)', async () => {
  const p = await seed(oldProfile());
  await assertFails(userDoc(U).set(settled(p, { stones: 290, exp: 700, rank: 1 })));
});
await test('[거부] 정산 RP +500', async () => {
  const p = await seed(oldProfile());
  const n = settled(p, { stones: 290, exp: 150, rank: 1 });
  n.stats.rating = p.stats.rating + 500;
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 30초 만에 또 정산 (연속 정산)', async () => {
  const p = await seed(oldProfile((x) => { x.lastLoginAt = Date.now() - 30 * 1000; }));
  await assertFails(userDoc(U).set(settled(p, { stones: 290, exp: 150, rank: 1 })));
});
await test('[거부] 정산하면서 두 직업 숙련도를 동시에 올리기', async () => {
  const p = await seed(oldProfile());
  const n = settled(p, { stones: 290, exp: 150, rank: 1 });
  n.progression.jobMastery.ranger.matches += 1;
  n.progression.jobMastery.ranger.totalExp += 150;
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 정산하면서 숙련도 대신 없는 직업 키 추가', async () => {
  const p = await seed(oldProfile());
  const n = settled(p, { stones: 200, exp: 140, rank: 4 });
  n.progression.jobMastery.vanguard = clone(p.progression.jobMastery.vanguard);
  n.progression.jobMastery.paladin = { level: 1, exp: 140, totalExp: 140, matches: 1, wins: 0, claimedMilestones: [] };
  await assertFails(userDoc(U).set(n));
});

// --- 운명석 충전
await test('[허용] 운명석 +1 충전', async () => {
  const p = await seed(freshProfile(U));
  const n = clone(p);
  n.economy.fateStones = 1;
  n.economy.lastAdRewardAt = Date.now();
  n.economy.adRewardDay = today();
  n.economy.adRewardsToday = 1;
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 1분 만에 또 충전 (쿨타임)', async () => {
  const p = await seed(oldProfile((x) => {
    x.economy.fateStones = 1;
    x.economy.lastAdRewardAt = Date.now() - 1 * MIN;
    x.economy.adRewardDay = today();
    x.economy.adRewardsToday = 1;
  }));
  const n = clone(p);
  n.economy.fateStones = 2;
  n.economy.lastAdRewardAt = Date.now();
  n.economy.adRewardsToday = 2;
  await assertFails(userDoc(U).set(n));
});
await test('[허용] 같은 날 세 번째 충전', async () => {
  const p = await seed(oldProfile((x) => {
    x.economy.fateStones = 0;
    x.economy.lastAdRewardAt = Date.now() - 40 * MIN;
    x.economy.adRewardDay = today();
    x.economy.adRewardsToday = 2;
  }));
  const n = clone(p);
  n.economy.fateStones = 1;
  n.economy.lastAdRewardAt = Date.now();
  n.economy.adRewardsToday = 3;
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 같은 날 네 번째 충전 (하루 3회)', async () => {
  const p = await seed(oldProfile((x) => {
    x.economy.fateStones = 0;
    x.economy.lastAdRewardAt = Date.now() - 40 * MIN;
    x.economy.adRewardDay = today();
    x.economy.adRewardsToday = 3;
  }));
  const n = clone(p);
  n.economy.fateStones = 1;
  n.economy.lastAdRewardAt = Date.now();
  n.economy.adRewardsToday = 4;
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 횟수를 0으로 되돌려 충전', async () => {
  const p = await seed(oldProfile((x) => {
    x.economy.lastAdRewardAt = Date.now() - 40 * MIN;
    x.economy.adRewardDay = today();
    x.economy.adRewardsToday = 3;
  }));
  const n = clone(p);
  n.economy.fateStones = 1;
  n.economy.lastAdRewardAt = Date.now();
  n.economy.adRewardsToday = 1;
  await assertFails(userDoc(U).set(n));
});

// --- 외형 상점
await test('[허용] 희귀 외형(shop_r_) 600에 구매', async () => {
  const p = await seed(oldProfile((x) => { x.economy.soulStones = 1000; }));
  const n = clone(p);
  n.economy.soulStones -= 600;
  n.progression.ownedCosmetics.push('shop_r_cloak_ember');
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 에픽 외형(shop_e_)을 600에 구매', async () => {
  const p = await seed(oldProfile((x) => { x.economy.soulStones = 1500; }));
  const n = clone(p);
  n.economy.soulStones -= 600;
  n.progression.ownedCosmetics.push('shop_e_cloak_aurora');
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 시즌 칭호를 상점 가격으로 구매', async () => {
  const p = await seed(oldProfile((x) => { x.economy.soulStones = 1000; }));
  const n = clone(p);
  n.economy.soulStones -= 300;
  n.progression.ownedCosmetics.push('title_season_master');
  await assertFails(userDoc(U).set(n));
});

// --- 업적
await test('[허용] 업적 보상: 매치 1판 (+50)', async () => {
  const p = await seed(oldProfile((x) => { x.stats.matchesPlayed = 1; }));
  const n = clone(p);
  n.economy.soulStones += 50;
  n.progression.achievements.ach_play_1 = Date.now();
  await assertSucceeds(userDoc(U).set(n));
});
await test('[허용] 업적 보상 + 칭호: 매치 200판', async () => {
  const p = await seed(oldProfile((x) => { x.stats.matchesPlayed = 200; }));
  const n = clone(p);
  n.economy.soulStones += 300;
  n.progression.achievements.ach_play_200 = Date.now();
  n.progression.ownedCosmetics.push('title_ach_veteran');
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 조건 미달 업적 (1위 0회로 ach_win_1)', async () => {
  const p = await seed(oldProfile());
  const n = clone(p);
  n.economy.soulStones += 100;
  n.progression.achievements.ach_win_1 = Date.now();
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 업적 보상 부풀리기 (ach_play_1에 +300)', async () => {
  const p = await seed(oldProfile((x) => { x.stats.matchesPlayed = 1; }));
  const n = clone(p);
  n.economy.soulStones += 300;
  n.progression.achievements.ach_play_1 = Date.now();
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 업적 두 개 한꺼번에', async () => {
  const p = await seed(oldProfile((x) => { x.stats.matchesPlayed = 10; }));
  const n = clone(p);
  n.economy.soulStones += 150;
  n.progression.achievements.ach_play_1 = Date.now();
  n.progression.achievements.ach_play_10 = Date.now();
  await assertFails(userDoc(U).set(n));
});

await test('[허용] 무거운 업적: 6직업 Lv.5 · 업적 19개 보유 상태에서 ach_jobs_6 (+칭호)', async () => {
  const p = await seed(veteranProfile((x) => { delete x.progression.achievements.ach_jobs_6; }));
  const n = clone(p);
  n.economy.soulStones += 300;
  n.progression.achievements.ach_jobs_6 = Date.now();
  n.progression.ownedCosmetics.push('title_ach_allrounder');
  await assertSucceeds(userDoc(U).set(n));
});
await test('[허용] 무거운 업적: 마지막 직업만 숙련 Lv.10에서 ach_mastery_10', async () => {
  const p = await seed(veteranProfile((x) => {
    delete x.progression.achievements.ach_mastery_10;
    x.progression.jobMastery.shadowblade.level = 10;
  }));
  const n = clone(p);
  n.economy.soulStones += 250;
  n.progression.achievements.ach_mastery_10 = Date.now();
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 새 업적을 받으면서 이미 받은 업적 시각 바꾸기', async () => {
  const p = await seed(veteranProfile((x) => { delete x.progression.achievements.ach_jobs_6; }));
  const n = clone(p);
  n.economy.soulStones += 300;
  n.progression.achievements.ach_jobs_6 = Date.now();
  n.progression.achievements.ach_play_1 = Date.now();
  n.progression.ownedCosmetics.push('title_ach_allrounder');
  await assertFails(userDoc(U).set(n));
});
await test('[허용] 고유 비술 3개 해금 후 ach_arts_3 (+150)', async () => {
  const p = await seed(oldProfile((x) => { x.progression.unlockedArts.push('frost_nova', 'time_rewind', 'soul_chain'); }));
  const n = clone(p);
  n.economy.soulStones += 150;
  n.progression.achievements.ach_arts_3 = Date.now();
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 목록에 없는 업적(ach_fake_1)', async () => {
  const p = await seed(oldProfile((x) => { x.stats.matchesPlayed = 1; }));
  const n = clone(p);
  n.economy.soulStones += 50;
  n.progression.achievements.ach_fake_1 = Date.now();
  await assertFails(userDoc(U).set(n));
});

// --- 일일 · 주간 과제
await test('[허용] 과제 처음 받기', async () => {
  const p = await seed(oldProfile());
  const n = clone(p);
  n.quests = freshQuests();
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 진행도를 채운 채로 과제 받기', async () => {
  const p = await seed(oldProfile());
  const n = clone(p);
  n.quests = freshQuests();
  n.quests.daily[0].progress = 3;
  await assertFails(userDoc(U).set(n));
});
await test('[허용] 완료한 일일 과제 보상 (+60)', async () => {
  const p = await seed(oldProfile((x) => { x.quests = freshQuests(); x.quests.daily[0].progress = 3; }));
  const n = clone(p);
  n.economy.soulStones += 60;
  n.quests.daily[0].claimed = true;
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 미완료 과제 보상', async () => {
  const p = await seed(oldProfile((x) => { x.quests = freshQuests(); x.quests.daily[0].progress = 2; }));
  const n = clone(p);
  n.economy.soulStones += 60;
  n.quests.daily[0].claimed = true;
  await assertFails(userDoc(U).set(n));
});
await test('[허용] 정산 때 과제 진행 +1', async () => {
  const p = await seed(oldProfile((x) => { x.quests = freshQuests(); }));
  const n = settled(p, { stones: 200, exp: 140, rank: 4 });
  n.quests.daily[0].progress = 1;
  n.quests.daily[1].progress = 1;
  n.quests.weekly[0].progress = 1;
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 정산 때 과제 진행 +15', async () => {
  const p = await seed(oldProfile((x) => { x.quests = freshQuests(); }));
  const n = settled(p, { stones: 200, exp: 140, rank: 4 });
  n.quests.weekly[0].progress = 15;
  await assertFails(userDoc(U).set(n));
});

await test('[허용] 무거운 정산: 과제 6개 모두 진행 + 시즌 최고 RP + 업적 20개 보유', async () => {
  const p = await seed(veteranProfile((x) => {
    x.quests = freshQuests();
    x.season = { id: 1, peakRating: x.stats.rating };
  }));
  const n = settled(p, { stones: 290, exp: 210, rank: 1 });
  n.season.peakRating = n.stats.rating;
  n.quests.daily[0].progress = 1;
  n.quests.daily[1].progress = 1;
  n.quests.daily[2].progress = 7;
  n.quests.weekly[0].progress = 1;
  n.quests.weekly[1].progress = 7;
  n.quests.weekly[2].progress = 1;
  await assertSucceeds(userDoc(U).set(n));
});

// --- 시즌
await test('[거부] 이미 지금 시즌인데 시즌 넘김 보상', async () => {
  const p = await seed(oldProfile((x) => { x.stats.rating = 1600; x.season = { id: 999, peakRating: 1600 }; }));
  const n = clone(p);
  n.season = { id: 999, peakRating: 1300 };
  n.stats.rating = 1300;
  n.economy.soulStones += 400;
  await assertFails(userDoc(U).set(n));
});
await test('[허용] 정산 때 시즌 최고 RP 갱신', async () => {
  const p = await seed(oldProfile((x) => { x.season = { id: 1, peakRating: 1000 }; }));
  const n = settled(p, { stones: 200, exp: 140, rank: 1 });
  n.season.peakRating = n.stats.rating;
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 정산 때 시즌 최고 RP 부풀리기', async () => {
  const p = await seed(oldProfile((x) => { x.season = { id: 1, peakRating: 1000 }; }));
  const n = settled(p, { stones: 200, exp: 140, rank: 1 });
  n.season.peakRating = 2500;
  await assertFails(userDoc(U).set(n));
});

// --- 성소 해금
await test('[허용] 레어 각인(eng_r01) 350에 해금', async () => {
  const p = await seed(oldProfile((x) => { x.economy.soulStones = 1000; }));
  const n = clone(p);
  n.economy.soulStones -= 350;
  n.progression.unlockedEngravings.push('eng_r01');
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 신화 각인(eng_m01)을 350에 해금', async () => {
  const p = await seed(oldProfile((x) => { x.economy.soulStones = 1000; }));
  const n = clone(p);
  n.economy.soulStones -= 350;
  n.progression.unlockedEngravings.push('eng_m01');
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 직업 전용 신화 각인(eng_m11)을 700에 구매', async () => {
  const p = await seed(oldProfile((x) => { x.economy.soulStones = 1000; }));
  const n = clone(p);
  n.economy.soulStones -= 700;
  n.progression.unlockedEngravings.push('eng_m11');
  await assertFails(userDoc(U).set(n));
});
await test('[허용] 고유 비술 450에 해금', async () => {
  const p = await seed(oldProfile((x) => { x.economy.soulStones = 1000; }));
  const n = clone(p);
  n.economy.soulStones -= 450;
  n.progression.unlockedArts.push('frost_nova');
  await assertSucceeds(userDoc(U).set(n));
});

// --- 환생
function rebirthFrom(p, { stones = 400, addJob = 'berserker', soulLevel = 1, soulExp = p.progression.overflowExp } = {}) {
  const n = clone(p);
  n.economy.soulStones += stones;
  n.progression.rebirthCount = 1;
  n.progression.soulLevel = soulLevel;
  n.progression.soulExp = soulExp;
  n.progression.overflowExp = 0;
  if (addJob) n.progression.unlockedJobs.push(addJob);
  n.progression.ownedCosmetics.push('aura_silver');
  return n;
}
const lv10 = (x, vanguardLv = 5) => {
  x.progression.soulLevel = 10;
  x.progression.jobMastery.vanguard.level = vanguardLv;
};
await test('[허용] 영혼 Lv.10 · 전사 숙련 Lv.5에서 1차 환생 (+400, 은빛 오라, 광전사)', async () => {
  const p = await seed(oldProfile((x) => { lv10(x); x.progression.overflowExp = 40; }));
  await assertSucceeds(userDoc(U).set(rebirthFrom(p)));
});
await test('[허용] 이월 EXP 300으로 환생 직후 Lv.4', async () => {
  const p = await seed(oldProfile((x) => { lv10(x); x.progression.overflowExp = 300; }));
  await assertSucceeds(userDoc(U).set(rebirthFrom(p, { soulLevel: 4, soulExp: 93 })));
});
await test('[거부] 전사 숙련 Lv.1인데 광전사로 전직', async () => {
  const p = await seed(oldProfile((x) => lv10(x, 1)));
  await assertFails(userDoc(U).set(rebirthFrom(p)));
});
await test('[거부] 영혼 Lv.9에서 환생', async () => {
  const p = await seed(oldProfile((x) => { lv10(x); x.progression.soulLevel = 9; }));
  await assertFails(userDoc(U).set(rebirthFrom(p)));
});
await test('[거부] 환생 보상 영혼석 +9999', async () => {
  const p = await seed(oldProfile((x) => lv10(x)));
  await assertFails(userDoc(U).set(rebirthFrom(p, { stones: 9999 })));
});

// --- 숙련도 마일스톤
async function seedMasteryLv3() {
  return seed(oldProfile((x) => { x.progression.jobMastery.vanguard.level = 3; }));
}
await test('[허용] 숙련 Lv.3에서 Lv.2 보상 수령', async () => {
  const p = await seedMasteryLv3();
  const n = clone(p);
  n.economy.soulStones += 100;
  n.progression.jobMastery.vanguard.claimedMilestones.push(2);
  await assertSucceeds(userDoc(U).set(n));
});
await test('[거부] 마일스톤 영혼석 +500 (최대 300)', async () => {
  const p = await seedMasteryLv3();
  const n = clone(p);
  n.economy.soulStones += 500;
  n.progression.jobMastery.vanguard.claimedMilestones.push(2);
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 숙련 Lv.3에서 Lv.5 보상 수령', async () => {
  const p = await seedMasteryLv3();
  const n = clone(p);
  n.economy.soulStones += 100;
  n.progression.jobMastery.vanguard.claimedMilestones.push(5);
  await assertFails(userDoc(U).set(n));
});
await test('[거부] 마일스톤에 상점 외형 끼워 넣기', async () => {
  const p = await seedMasteryLv3();
  const n = clone(p);
  n.economy.soulStones += 100;
  n.progression.jobMastery.vanguard.claimedMilestones.push(2);
  n.progression.ownedCosmetics.push('shop_e_cloak_void');
  await assertFails(userDoc(U).set(n));
});

// --- 영혼 잔상
function echo(sourceNickname) {
  return {
    round: 3, sourceNickname, jobId: 'ranger', artId: 'blink',
    engravings: ['eng_r01'], armoryItems: [], mythicRelic: null, scrolls: [],
    recordedAt: Date.now(),
  };
}
await test('[허용] 내 닉네임으로 영혼 잔상 저장', async () => {
  const p = await seed(freshProfile(U));
  await assertSucceeds(db(U).collection('spiritEchoes/R3/pool').add(echo(p.nickname)));
});
await test('[거부] 남의 이름/HTML로 영혼 잔상 저장', async () => {
  await seed(freshProfile(U));
  await assertFails(db(U).collection('spiritEchoes/R3/pool').add(echo('<script>')));
});

// --- 리더보드 (시즌 키는 shared ranking.ts seasonIdAt과 같은 계산)
const seasonNowId = () => {
  const now = Date.now();
  return now < 1799020800000 ? 0 : Math.floor((now - 1799020800000) / 4838400000) + 1;
};
const boardDoc = (uid, asUid = uid) => db(asUid).doc(`leaderboards/s${seasonNowId()}/players/${uid}`);
function boardProfile(rating) {
  return oldProfile((x) => {
    x.stats.rating = rating;
    if (seasonNowId() > 0) x.season = { id: seasonNowId(), peakRating: rating };
  });
}
await test('[허용] 내 리더보드 기록 쓰기 (프로필 RP 그대로)', async () => {
  const p = await seed(boardProfile(1234));
  await assertSucceeds(boardDoc(U).set({ nickname: p.nickname, rating: 1234, jobId: 'ranger', updatedAt: Date.now() }));
});
await test('[거부] 리더보드에 RP 부풀려 쓰기', async () => {
  const p = await seed(boardProfile(1234));
  await assertFails(boardDoc(U).set({ nickname: p.nickname, rating: 2500, jobId: 'ranger', updatedAt: Date.now() }));
});
await test('[거부] 남의 리더보드 기록 쓰기', async () => {
  const p = await seed(boardProfile(1234));
  await assertFails(boardDoc(U, OTHER).set({ nickname: p.nickname, rating: 1234, jobId: 'ranger', updatedAt: Date.now() }));
});
await test('[허용] 리더보드 상위 50명 읽기', async () => {
  await assertSucceeds(db(U).collection(`leaderboards/s${seasonNowId()}/players`).orderBy('rating', 'desc').limit(50).get());
});
await test('[거부] 리더보드를 개수 제한 없이 읽기', async () => {
  await assertFails(db(U).collection(`leaderboards/s${seasonNowId()}/players`).get());
});

// ================================================================= 결과 출력
await env.cleanup();

const passed = results.filter((r) => r.ok).length;
console.log('');
for (const r of results) {
  console.log(`${r.ok ? '  OK  ' : ' FAIL '} ${r.name}${r.ok ? '' : `\n        → ${r.msg}`}`);
}
console.log(`\n${passed}/${results.length} 통과`);
if (passed !== results.length) {
  console.log('FAIL 항목은 규칙과 실제 데이터 모양이 어긋난 부분입니다. 출력 전체를 Claude에게 보여 주세요.');
  process.exit(1);
}

if (!process.env.BUDGET) process.exit(0);

// ================================================================= 식 여유 측정 (참고용 — 결과는 통과 여부에 영향 없음)
// 에뮬레이터를 60번 가까이 다시 띄워서 오래 걸리므로 평소엔 건너뛴다. 규칙을 크게 바꿨을 때만:
//   BUDGET=1 firebase emulators:exec --only firestore --project demo-augmentia "npm --prefix firebase/tests test"
// 규칙은 요청 한 번에 식을 1000개까지만 평가한다. 무거운 요청이 한도까지 얼마나 남았는지 대략 잰다.
// 방법: allow 조건 앞에 "1을 K번 더하는" 식을 붙여 여전히 통과하는 최대 K를 찾는다.
//       읽기(get) 요청은 규칙 비용이 거의 없으므로, 읽기에서 찾은 K로 "더하기 1번 = 식 몇 개"를 맞춘다.
const PROBE_HOST = process.env.FIRESTORE_EMULATOR_HOST ? {} : { host: '127.0.0.1', port: 8080 };
function padExpr(k) {
  if (k <= 0) return 'true';
  const groups = [];
  for (let i = 0; i < k; i += 20) groups.push('(' + Array(Math.min(20, k - i)).fill('1').join(' + ') + ')');
  return `(${groups.join(' + ')}) > 0`;
}
function paddedRules(k, kind) {
  return kind === 'get'
    ? rules.replace('allow get: if isSelf(uid);', `allow get: if ${padExpr(k)} && isSelf(uid);`)
    : rules.replace('allow update: if isSelf(uid) && ', `allow update: if ${padExpr(k)} && isSelf(uid) && `);
}
let probeSeq = 0;
async function passesWithPad(k, kind, scenario) {
  const penv = await initializeTestEnvironment({
    projectId: `demo-budget-${++probeSeq}`,
    firestore: { rules: paddedRules(k, kind), ...PROBE_HOST },
  });
  try {
    const { prev, next } = scenario();
    await penv.withSecurityRulesDisabled(async (ctx) => { await ctx.firestore().doc(`users/${prev.uid}`).set(prev); });
    const d = penv.authenticatedContext(prev.uid).firestore().doc(`users/${prev.uid}`);
    if (kind === 'get') await d.get(); else await d.set(next);
    return true;
  } catch {
    return false;
  } finally {
    await penv.cleanup();
  }
}
async function maxPad(kind, scenario) {
  if (!(await passesWithPad(0, kind, scenario))) return -1;
  let lo = 0, hi = 1600;
  while (hi - lo > 10) {
    const mid = Math.floor((lo + hi) / 2);
    if (await passesWithPad(mid, kind, scenario)) lo = mid; else hi = mid;
  }
  return lo;
}

const probes = [
  ['정산 (과제 3개 진행)', () => {
    const prev = oldProfile((x) => { x.quests = freshQuests(); });
    const next = settled(prev, { stones: 200, exp: 140, rank: 4 });
    next.quests.daily[0].progress = 1; next.quests.daily[1].progress = 1; next.quests.weekly[0].progress = 1;
    return { prev, next };
  }],
  ['정산 (과제 6개 + 시즌, 오래 한 계정)', () => {
    const prev = veteranProfile((x) => { x.quests = freshQuests(); x.season = { id: 1, peakRating: x.stats.rating }; });
    const next = settled(prev, { stones: 290, exp: 210, rank: 1 });
    next.season.peakRating = next.stats.rating;
    for (const l of [next.quests.daily, next.quests.weekly]) for (const e of l) e.progress += 1;
    return { prev, next };
  }],
  ['업적 ach_jobs_6 (+칭호)', () => {
    const prev = veteranProfile((x) => { delete x.progression.achievements.ach_jobs_6; });
    const next = clone(prev);
    next.economy.soulStones += 300;
    next.progression.achievements.ach_jobs_6 = Date.now();
    next.progression.ownedCosmetics.push('title_ach_allrounder');
    return { prev, next };
  }],
  ['업적 ach_mastery_10', () => {
    const prev = veteranProfile((x) => { delete x.progression.achievements.ach_mastery_10; x.progression.jobMastery.shadowblade.level = 10; });
    const next = clone(prev);
    next.economy.soulStones += 250;
    next.progression.achievements.ach_mastery_10 = Date.now();
    return { prev, next };
  }],
  ['과제 보상 수령', () => {
    const prev = veteranProfile((x) => { x.quests = freshQuests(); x.quests.weekly[2].progress = 2; });
    const next = clone(prev);
    next.economy.soulStones += 250;
    next.quests.weekly[2].claimed = true;
    return { prev, next };
  }],
];

try {
  console.log('\n식 여유 측정 (참고용)');
  const kGet = await maxPad('get', () => ({ prev: oldProfile(), next: null }));
  if (kGet <= 0) throw new Error('읽기 기준값을 잴 수 없음');
  const unit = 992 / kGet; // 읽기 요청 자체 비용(식 약 8개)을 뺀 값
  for (const [name, scenario] of probes) {
    const k = await maxPad('update', scenario);
    if (k < 0) { console.log(`  ${name}: 패딩 없이도 거부됨 (측정 불가)`); continue; }
    const left = Math.round(k * unit);
    console.log(`  ${name}: 사용 약 ${1000 - left}개 · 남은 여유 약 ${left}개`);
  }
} catch (e) {
  console.log(`  측정 생략: ${(e && e.message) || e}`);
}
process.exit(0);
