// =============================================================================
// Augmentia.io — Realtime Database 보안 규칙 테스트 (로비 채팅 · 친구)
//
// 실행 (ARENA_BATTLE 폴더에서):
//   firebase emulators:exec --only database --project demo-augmentia "npm --prefix firebase/tests run test:rtdb"
//
// socialService.ts가 보내는 모양 그대로 정상 동작은 허용, 조작 · 사칭 · 도배는 거부되는지 확인한다.
// =============================================================================
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const rules = readFileSync(resolve(here, '../database.rules.json'), 'utf8');
const dbOpts = process.env.FIREBASE_DATABASE_EMULATOR_HOST ? { rules } : { rules, host: '127.0.0.1', port: 9000 };

const env = await initializeTestEnvironment({ projectId: 'demo-augmentia', database: dbOpts });

const NOW = { '.sv': 'timestamp' };
const A = 'alice0000000000000000000001';
const B = 'bobby0000000000000000000002';
const C = 'carol0000000000000000000003';
const DAY = 86_400_000;

const db = (uid) => env.authenticatedContext(uid).database();
const anon = () => env.unauthenticatedContext().database();
async function seed(data) {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await ctx.database().ref().update(data);
  });
}
/** 코드 + 이름표가 있는 사람 */
const person = (uid, code, name) => ({ [`friendCodes/${code}`]: uid, [`cards/${uid}`]: { name, code } });
const pair = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`);

const results = [];
async function test(name, fn) {
  await env.clearDatabase();
  try {
    await fn();
    results.push({ ok: true, name });
  } catch (e) {
    results.push({ ok: false, name, msg: (e && e.message) || String(e) });
  }
}

// --- 친구 코드 · 이름표
await test('[허용] 코드 발급 + 이름표 (한 번에)', async () => {
  await assertSucceeds(db(A).ref().update({ 'friendCodes/K7P2QX': A, [`cards/${A}`]: { name: '앨리스', code: 'K7P2QX' } }));
});
await test('[거부] 남의 uid로 코드 발급', async () => {
  await assertFails(db(A).ref('friendCodes/K7P2QX').set(B));
});
await test('[거부] 이미 있는 코드 가로채기', async () => {
  await seed(person(B, 'K7P2QX', '밥'));
  await assertFails(db(A).ref('friendCodes/K7P2QX').set(A));
});
await test('[거부] 모양이 틀린 코드 (O · 0 포함)', async () => {
  await assertFails(db(A).ref('friendCodes/AB0OQX').set(A));
});
await test('[거부] 이름표에 남의 코드', async () => {
  await seed(person(B, 'K7P2QX', '밥'));
  await assertFails(db(A).ref(`cards/${A}`).set({ name: '밥', code: 'K7P2QX' }));
});
await test('[거부] 이름표가 있는데 코드 하나 더 만들기', async () => {
  await seed(person(A, 'K7P2QX', '앨리스'));
  await assertFails(db(A).ref('friendCodes/ZZZZZZ').set(A));
});
await test('[거부] 로그인 없이 이름표 읽기', async () => {
  await seed(person(A, 'K7P2QX', '앨리스'));
  await assertFails(anon().ref(`cards/${A}`).get());
});

// --- 전체 채팅
const chatUpdate = (uid, name, code, text, extra = {}) => ({
  [`chat/global/m_${Math.random().toString(36).slice(2, 10)}`]: { uid, name, code, text, at: NOW, ...extra },
  [`social/${uid}/lastChatAt`]: NOW,
});
await test('[허용] 전체 채팅 보내기 · 읽기', async () => {
  await seed(person(A, 'K7P2QX', '앨리스'));
  await assertSucceeds(db(A).ref().update(chatUpdate(A, '앨리스', 'K7P2QX', '안녕하세요')));
  await assertSucceeds(db(B).ref('chat/global').limitToLast(50).get());
});
await test('[거부] 도배 시각(lastChatAt) 없이 채팅', async () => {
  await seed(person(A, 'K7P2QX', '앨리스'));
  await assertFails(db(A).ref('chat/global/m1').set({ uid: A, name: '앨리스', code: 'K7P2QX', text: '안녕', at: NOW }));
});
await test('[거부] 1.5초 안에 또 보내기', async () => {
  await seed({ ...person(A, 'K7P2QX', '앨리스'), [`social/${A}/lastChatAt`]: Date.now() });
  await assertFails(db(A).ref().update(chatUpdate(A, '앨리스', 'K7P2QX', '또')));
});
await test('[거부] 다른 이름으로 채팅 (사칭)', async () => {
  await seed({ ...person(A, 'K7P2QX', '앨리스'), ...person(B, 'BBBBBB', '운영자') });
  await assertFails(db(A).ref().update(chatUpdate(A, '운영자', 'K7P2QX', '공지입니다')));
});
await test('[거부] 남의 uid로 채팅', async () => {
  await seed({ ...person(A, 'K7P2QX', '앨리스'), ...person(B, 'BBBBBB', '밥') });
  await assertFails(db(A).ref().update(chatUpdate(B, '밥', 'BBBBBB', '안녕')));
});
await test('[거부] 121자 채팅', async () => {
  await seed(person(A, 'K7P2QX', '앨리스'));
  await assertFails(db(A).ref().update(chatUpdate(A, '앨리스', 'K7P2QX', '가'.repeat(121))));
});
await test('[거부] 이용 정지된 사람의 채팅', async () => {
  await seed({ ...person(A, 'K7P2QX', '앨리스'), [`bans/${A}`]: true });
  await assertFails(db(A).ref().update(chatUpdate(A, '앨리스', 'K7P2QX', '안녕')));
});
await test('[거부] 남의 채팅 고치기', async () => {
  await seed({ ...person(A, 'K7P2QX', '앨리스'), 'chat/global/m1': { uid: A, name: '앨리스', code: 'K7P2QX', text: '안녕', at: Date.now() } });
  await assertFails(db(B).ref('chat/global/m1/text').set('바보'));
});
await test('[허용] 하루 지난 채팅 정리 / [거부] 최근 채팅 지우기', async () => {
  await seed({
    'chat/global/old': { uid: A, name: '앨리스', code: 'K7P2QX', text: '옛날', at: Date.now() - 2 * DAY },
    'chat/global/new': { uid: A, name: '앨리스', code: 'K7P2QX', text: '방금', at: Date.now() },
  });
  await assertSucceeds(db(B).ref('chat/global/old').remove());
  await assertFails(db(B).ref('chat/global/new').remove());
});

// --- 친구 신청 · 수락 · 차단
await test('[허용] 친구 신청 보내기 · 받은 사람이 읽기', async () => {
  await assertSucceeds(db(A).ref(`social/${B}/requests/${A}`).set({ at: NOW }));
  await assertSucceeds(db(B).ref(`social/${B}/requests`).get());
});
await test('[거부] 남의 이름으로 신청 / 남이 받은 신청 읽기', async () => {
  await assertFails(db(A).ref(`social/${B}/requests/${C}`).set({ at: NOW }));
  await seed({ [`social/${B}/requests/${C}`]: { at: Date.now() } });
  await assertFails(db(A).ref(`social/${B}/requests`).get());
});
await test('[거부] 나를 차단한 사람에게 신청', async () => {
  await seed({ [`social/${B}/blocked/${A}`]: { name: '앨리스', at: Date.now() } });
  await assertFails(db(A).ref(`social/${B}/requests/${A}`).set({ at: NOW }));
});
await test('[허용] 신청 수락 (양쪽 친구 + 신청 지우기, 한 번에)', async () => {
  await seed({ [`social/${B}/requests/${A}`]: { at: Date.now() } });
  await assertSucceeds(db(B).ref().update({
    [`social/${B}/friends/${A}`]: { since: NOW },
    [`social/${A}/friends/${B}`]: { since: NOW },
    [`social/${B}/requests/${A}`]: null,
  }));
});
await test('[거부] 신청 없이 상대 친구 목록에 나를 넣기', async () => {
  await assertFails(db(A).ref(`social/${B}/friends/${A}`).set({ since: NOW }));
  await assertFails(db(A).ref(`social/${A}/friends/${B}`).set({ since: NOW }));
});
await test('[허용] 친구 삭제 (양쪽 지우기)', async () => {
  await seed({ [`social/${A}/friends/${B}`]: { since: 1 }, [`social/${B}/friends/${A}`]: { since: 1 } });
  await assertSucceeds(db(A).ref().update({ [`social/${A}/friends/${B}`]: null, [`social/${B}/friends/${A}`]: null }));
});
await test('[거부] 남의 친구 목록 읽기 / 남의 친구 관계 지우기', async () => {
  await seed({ [`social/${B}/friends/${C}`]: { since: 1 } });
  await assertFails(db(A).ref(`social/${B}/friends`).get());
  await assertFails(db(A).ref(`social/${B}/friends/${C}`).remove());
});

// --- 1:1 대화
const dmUpdate = (from, to, text) => ({
  [`dm/${pair(from, to)}/d_${Math.random().toString(36).slice(2, 10)}`]: { from, to, text, at: NOW },
  [`social/${to}/inbox/${from}`]: { at: NOW },
  [`social/${from}/lastChatAt`]: NOW,
});
await test('[허용] 친구에게 1:1 보내기 · 두 사람만 읽기', async () => {
  await seed({ [`social/${A}/friends/${B}`]: { since: 1 }, [`social/${B}/friends/${A}`]: { since: 1 } });
  await assertSucceeds(db(A).ref().update(dmUpdate(A, B, '같이 할래?')));
  await assertSucceeds(db(B).ref(`dm/${pair(A, B)}`).limitToLast(50).get());
  await assertFails(db(C).ref(`dm/${pair(A, B)}`).get());
});
await test('[거부] 친구가 아닌 사람에게 1:1', async () => {
  await assertFails(db(A).ref().update(dmUpdate(A, C, '안녕')));
});
await test('[거부] 나를 지운(차단한) 친구에게 1:1', async () => {
  await seed({ [`social/${A}/friends/${B}`]: { since: 1 } }); // B 쪽에서는 이미 지움
  await assertFails(db(A).ref().update(dmUpdate(A, B, '왜 지웠어')));
});

// --- 접속 표시 · 신고 · 이용 정지
await test('[허용] 내 접속 표시 / [거부] 남의 접속 표시', async () => {
  await assertSucceeds(db(A).ref(`presence/${A}`).set({ state: 'lobby', at: NOW }));
  await assertFails(db(A).ref(`presence/${B}`).set({ state: 'lobby', at: NOW }));
});
await test('[허용] 신고 쓰기 / [거부] 신고 읽기', async () => {
  await assertSucceeds(db(A).ref('reports/r1').set({ reporter: A, target: B, reason: '욕설', text: '나쁜 말', at: NOW }));
  await assertFails(db(A).ref('reports').get());
});
await test('[거부] 이용 정지 스스로 풀기', async () => {
  await seed({ [`bans/${A}`]: true });
  await assertFails(db(A).ref(`bans/${A}`).remove());
});

// --- 서버 상태 (점검 · 공지)
await test('[허용] 로그인 전에도 서버 상태 읽기', async () => {
  await seed({ status: { maintenance: true, maintenanceMessage: '점검 중' } });
  await assertSucceeds(anon().ref('status').get());
});
await test('[거부] 서버 상태 바꾸기 (점검 끄기)', async () => {
  await seed({ status: { maintenance: true } });
  await assertFails(db(A).ref('status/maintenance').set(false));
  await assertFails(anon().ref('status').remove());
});

// --- 온라인 매칭 · 매치 (방장 · 이어받기)
const M = 'm1';
const meta = (host, extra = {}) => ({ host, epoch: 0, createdAt: Date.now(), startAt: Date.now() + 20000, state: 'waiting', ...extra });
const running = (host, extra = {}) => ({
  [`matches/${M}/meta`]: meta(host, { state: 'running', beat: Date.now(), ...extra }),
  [`matches/${M}/lobby/${A}`]: { seed: '{}', at: Date.now() },
  [`matches/${M}/lobby/${B}`]: { seed: '{}', at: Date.now() },
  [`matches/${M}/seats/${A}`]: 0,
  [`matches/${M}/seats/${B}`]: 1,
  [`matches/${M}/conn/${A}`]: true,
  [`matches/${M}/conn/${B}`]: true,
});
await test('[허용] 열린 매치 자리 예약 / [거부] 9명', async () => {
  await assertSucceeds(db(A).ref('mm/open').set({ mid: M, host: A, createdAt: Date.now(), startAt: Date.now() + 20000, count: 1 }));
  await assertFails(db(A).ref('mm/open/count').set(9));
});
await test('[허용] 매치 만들기(방장=나) / [거부] 남을 방장으로', async () => {
  await assertSucceeds(db(A).ref(`matches/${M}/meta`).set(meta(A)));
  await assertFails(db(B).ref(`matches/m2/meta`).set(meta(A)));
});
await test('[허용] 대기 중 들어가기 / [거부] 시작한 매치에 들어가기', async () => {
  await seed({ [`matches/${M}/meta`]: meta(A) });
  await assertSucceeds(db(B).ref(`matches/${M}/lobby/${B}`).set({ seed: '{"name":"밥"}', at: NOW }));
  await seed({ [`matches/${M}/meta/state`]: 'running' });
  await assertFails(db(C).ref(`matches/${M}/lobby/${C}`).set({ seed: '{}', at: NOW }));
});
await test('[거부] 들어오지 않은 사람이 매치 읽기 / [허용] 들어온 사람', async () => {
  await seed(running(A));
  await assertFails(db(C).ref(`matches/${M}/state`).get());
  await assertSucceeds(db(B).ref(`matches/${M}/state`).get());
});
await test('[허용] 방장만 상태 · 판 쓰기 / [거부] 참가자가 상태 쓰기', async () => {
  await seed(running(A));
  await assertSucceeds(db(A).ref(`matches/${M}/state`).set('{"phase":"PREP"}'));
  await assertSucceeds(db(A).ref(`matches/${M}/rings/r1-0`).set('{"s":{}}'));
  await assertFails(db(B).ref(`matches/${M}/state`).set('{"phase":"ENDED"}'));
  await assertFails(db(B).ref(`matches/${M}/seats/${B}`).set(0));
});
await test('[허용] 자리 있는 사람 입력 · 명령 / [거부] 남의 입력 · 남의 명령 지우기', async () => {
  await seed(running(A));
  await assertSucceeds(db(B).ref(`matches/${M}/in/${B}`).set('{"mx":1}'));
  await assertFails(db(B).ref(`matches/${M}/in/${A}`).set('{"mx":1}'));
  await assertFails(db(C).ref(`matches/${M}/in/${C}`).set('{"mx":1}'));
  await assertSucceeds(db(B).ref(`matches/${M}/cmd/${B}/c1`).set('{"q":1}'));
  await assertFails(db(C).ref(`matches/${M}/cmd/${B}/c1`).remove());
  await assertSucceeds(db(A).ref(`matches/${M}/cmd/${B}/c1`).remove());
});
await test('[거부] 방장이 살아 있으면 이어받기 / [허용] 방장 연결이 끊기면 epoch+1로', async () => {
  await seed(running(A));
  await assertFails(db(B).ref(`matches/${M}/meta`).update({ host: B, epoch: 1 }));
  await seed({ [`matches/${M}/conn/${A}`]: null });
  await assertFails(db(B).ref(`matches/${M}/meta`).update({ host: B, epoch: 5 }));
  await assertSucceeds(db(B).ref(`matches/${M}/meta`).update({ host: B, epoch: 1 }));
});
await test('[허용] 하트비트가 6초 넘게 멈추면 이어받기 / [거부] 자리 없는 사람', async () => {
  await seed(running(A, { beat: Date.now() - 10000 }));
  await assertFails(db(C).ref(`matches/${M}/meta`).update({ host: C, epoch: 1 }));
  await assertSucceeds(db(B).ref(`matches/${M}/meta`).update({ host: B, epoch: 1 }));
});
await test('[허용] 매치 채팅 / [거부] 남의 이름으로', async () => {
  await seed(running(A));
  await assertSucceeds(db(B).ref(`matches/${M}/chat/x1`).set({ uid: B, slot: 1, c: 2, at: NOW }));
  await assertFails(db(B).ref(`matches/${M}/chat/x2`).set({ uid: A, slot: 0, c: 2, at: NOW }));
});
await test('[허용] 2시간 지난 매치 정리 / [거부] 새 매치 지우기', async () => {
  await seed({ ...running(A), [`mm/index/${M}`]: Date.now() - 3 * 3600 * 1000, [`matches/m3/meta`]: meta(A), [`mm/index/m3`]: Date.now() });
  await assertSucceeds(db(C).ref(`matches/${M}`).remove());
  await assertFails(db(C).ref(`matches/m3`).remove());
});

// --- 파티
await test('[허용] 파티 만들고 친구 초대 / [거부] 친구 아닌 사람 초대', async () => {
  await seed({ [`social/${B}/friends/${A}`]: { since: Date.now() } });
  await assertSucceeds(db(A).ref('parties/p1').set({ leader: A, createdAt: Date.now(), members: { [A]: { name: '앨리스', at: NOW } } }));
  await assertSucceeds(db(A).ref(`social/${B}/partyInvite/p1`).set({ from: A, name: '앨리스', at: NOW }));
  await assertFails(db(A).ref(`social/${C}/partyInvite/p1`).set({ from: A, name: '앨리스', at: NOW }));
});
await test('[허용] 초대받은 사람 들어가기 / [거부] 초대 없이 들어가기 · 파티장이 아닌 사람이 매치 알림', async () => {
  await seed({
    'parties/p1': { leader: A, createdAt: Date.now(), members: { [A]: { name: '앨리스', at: Date.now() } } },
    [`social/${B}/partyInvite/p1`]: { from: A, name: '앨리스', at: Date.now() },
  });
  await assertSucceeds(db(B).ref(`parties/p1/members/${B}`).set({ name: '밥', at: NOW }));
  await assertFails(db(C).ref(`parties/p1/members/${C}`).set({ name: '캐럴', at: NOW }));
  await assertFails(db(B).ref('parties/p1/match').set({ mid: 'm9', at: NOW }));
  await assertSucceeds(db(A).ref('parties/p1/match').set({ mid: 'm9', at: NOW }));
});

// ---------------------------------------------------------------- 결과
await env.cleanup();
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? '' : ` — ${r.msg}`}`);
console.log(`\nRTDB 규칙: ${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length > 0 ? 1 : 0);
