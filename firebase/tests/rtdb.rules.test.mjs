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

// ---------------------------------------------------------------- 결과
await env.cleanup();
const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? '✅' : '❌'} ${r.name}${r.ok ? '' : ` — ${r.msg}`}`);
console.log(`\nRTDB 규칙: ${results.length - failed.length}/${results.length} 통과`);
process.exit(failed.length > 0 ? 1 : 0);
