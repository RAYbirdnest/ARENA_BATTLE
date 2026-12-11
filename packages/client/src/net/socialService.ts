// =============================================================================
// 소셜 서비스 — 로비 전체 채팅 · 친구(코드로 신청) · 1:1 대화 · 접속 표시 · 차단 · 신고
//
// Firebase Realtime Database를 쓴다 (규칙: firebase/database.rules.json).
// 오프라인(봇전) 모드나 RTDB 주소가 없으면 status로 알려 주고 아무것도 하지 않는다.
// 화면(SocialDock)은 onChange로 바뀐 것을 받아 다시 그린다.
// =============================================================================

import {
  Database, get, limitToFirst, limitToLast, onDisconnect, onValue, push, query, ref, remove, serverTimestamp, set, update,
} from 'firebase/database';
import { cleanChatText, dmPairKey, normalizeFriendCode, randomFriendCode, SOCIAL_RULES } from '@augmentia/shared/domain/social';

export type SocialStatus = 'OFFLINE' | 'NO_RTDB' | 'CONNECTING' | 'READY' | 'ERROR';

export interface ChatMessage {
  id: string;
  uid: string;
  name: string;
  code: string;
  text: string;
  at: number;
}

export interface FriendInfo {
  uid: string;
  name: string;
  code: string;
  since: number;
  /** 접속 중이면 위치 (없으면 접속 안 함) */
  presence: 'lobby' | 'match' | null;
  unread: boolean;
}

export interface PersonRef {
  uid: string;
  name: string;
  code: string;
}

export type RequestResult = 'SENT' | 'BAD_CODE' | 'NOT_FOUND' | 'SELF' | 'ALREADY_FRIEND' | 'BLOCKED_BY_ME' | 'FRIEND_CAP' | 'DENIED';

type Unsub = () => void;
interface CardVal { name?: string; code?: string }

export class SocialService {
  status: SocialStatus = 'CONNECTING';
  errorText = '';
  myCode = '';
  global: ChatMessage[] = [];
  friends = new Map<string, FriendInfo>();
  requests = new Map<string, PersonRef & { at: number }>();
  blocked = new Map<string, { uid: string; name: string }>();
  /** 열려 있는 1:1 대화 (친구 uid) */
  dmWith: string | null = null;
  dmMessages: ChatMessage[] = [];

  private myName = '';
  private presenceState: 'lobby' | 'match' = 'lobby';
  private lastSentAt = 0;
  private inbox: Record<string, number> = {};
  private unsubs: Unsub[] = [];
  private friendSubs = new Map<string, Unsub[]>();
  private dmUnsub: Unsub | null = null;
  private listeners = new Set<() => void>();
  private readKey: string;

  constructor(private readonly rtdb: Database | null, private readonly uid: string, private readonly online: boolean) {
    this.readKey = `augmentia.dmRead.${uid}`;
  }

  onChange(cb: () => void): Unsub {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(): void {
    for (const cb of [...this.listeners]) cb();
  }

  get myUid(): string {
    return this.uid;
  }

  /** 받은 신청 + 안 읽은 1:1 (💬 버튼 숫자) */
  get badgeCount(): number {
    let unread = 0;
    for (const f of this.friends.values()) if (f.unread) unread++;
    return this.requests.size + unread;
  }

  // ---------------------------------------------------------------- 시작 · 끝

  async start(name: string): Promise<void> {
    this.myName = name.slice(0, SOCIAL_RULES.NAME_MAX_LEN);
    if (!this.online) return this.setStatus('OFFLINE');
    const db = this.rtdb;
    if (!db) return this.setStatus('NO_RTDB');
    try {
      await this.ensureCard(db);
      this.watchPresence(db);
      this.watchLists(db);
      void this.pruneOldGlobal(db);
      this.setStatus('READY');
    } catch (err) {
      console.warn('[social] 시작 실패', err);
      this.errorText = err instanceof Error ? err.message : String(err);
      this.setStatus('ERROR');
    }
  }

  stop(): void {
    for (const u of this.unsubs) u();
    this.unsubs = [];
    for (const list of this.friendSubs.values()) for (const u of list) u();
    this.friendSubs.clear();
    this.dmUnsub?.();
    this.dmUnsub = null;
  }

  private setStatus(s: SocialStatus): void {
    this.status = s;
    this.emit();
  }

  /** 친구 코드가 없으면 비어 있는 코드를 골라 이름표와 함께 만든다 */
  private async ensureCard(db: Database): Promise<void> {
    const snap = await get(ref(db, `cards/${this.uid}`));
    const card = snap.val() as CardVal | null;
    if (card?.code) {
      this.myCode = card.code;
      if (card.name !== this.myName) await set(ref(db, `cards/${this.uid}/name`), this.myName);
      return;
    }
    for (let i = 0; i < 6; i++) {
      const code = randomFriendCode();
      try {
        await update(ref(db), { [`friendCodes/${code}`]: this.uid, [`cards/${this.uid}`]: { name: this.myName, code } });
        this.myCode = code;
        return;
      } catch {
        // 이미 누가 가진 코드 → 다시 뽑기
      }
    }
    throw new Error('친구 코드를 만들지 못했어요');
  }

  private watchPresence(db: Database): void {
    const me = ref(db, `presence/${this.uid}`);
    this.unsubs.push(onValue(ref(db, '.info/connected'), (snap) => {
      if (snap.val() !== true) return;
      void onDisconnect(me).remove().then(() => set(me, { state: this.presenceState, at: serverTimestamp() })).catch(() => undefined);
    }));
  }

  /** 로비 · 게임 중 표시 (친구 목록에 보임) */
  setPresence(state: 'lobby' | 'match'): void {
    this.presenceState = state;
    if (this.status !== 'READY' || !this.rtdb) return;
    void set(ref(this.rtdb, `presence/${this.uid}`), { state, at: serverTimestamp() }).catch(() => undefined);
  }

  /** 닉네임을 바꾸면 이름표도 */
  setName(name: string): void {
    this.myName = name.slice(0, SOCIAL_RULES.NAME_MAX_LEN);
    if (this.status !== 'READY' || !this.rtdb) return;
    void set(ref(this.rtdb, `cards/${this.uid}/name`), this.myName).catch(() => undefined);
  }

  private watchLists(db: Database): void {
    const base = `social/${this.uid}`;
    this.unsubs.push(onValue(query(ref(db, 'chat/global'), limitToLast(SOCIAL_RULES.GLOBAL_HISTORY)), (snap) => {
      const list: ChatMessage[] = [];
      snap.forEach((c) => {
        const m = c.val() as Partial<ChatMessage> | null;
        if (m && typeof m.text === 'string') list.push({ id: c.key ?? '', uid: m.uid ?? '', name: m.name ?? '?', code: m.code ?? '', text: m.text, at: m.at ?? 0 });
      });
      this.global = list;
      this.emit();
    }));
    this.unsubs.push(onValue(ref(db, `${base}/friends`), (snap) => {
      const now = new Set<string>();
      snap.forEach((c) => {
        const uid = c.key ?? '';
        if (!uid) return;
        now.add(uid);
        if (!this.friends.has(uid)) {
          this.friends.set(uid, { uid, name: '…', code: '', since: (c.val() as { since?: number })?.since ?? 0, presence: null, unread: false });
          this.watchFriend(db, uid);
        }
      });
      for (const uid of [...this.friends.keys()]) {
        if (now.has(uid)) continue;
        this.friends.delete(uid);
        for (const u of this.friendSubs.get(uid) ?? []) u();
        this.friendSubs.delete(uid);
        if (this.dmWith === uid) this.closeDm();
      }
      this.refreshUnread();
      this.emit();
    }));
    this.unsubs.push(onValue(ref(db, `${base}/requests`), (snap) => {
      const next = new Map<string, PersonRef & { at: number }>();
      const jobs: Promise<void>[] = [];
      snap.forEach((c) => {
        const uid = c.key ?? '';
        if (!uid) return;
        const at = (c.val() as { at?: number })?.at ?? 0;
        const known = this.requests.get(uid);
        if (known) next.set(uid, { ...known, at });
        else jobs.push(this.readCard(db, uid).then((card) => { next.set(uid, { ...card, at }); }));
      });
      void Promise.all(jobs).then(() => {
        this.requests = next;
        this.emit();
      });
    }));
    this.unsubs.push(onValue(ref(db, `${base}/blocked`), (snap) => {
      const next = new Map<string, { uid: string; name: string }>();
      snap.forEach((c) => {
        if (c.key) next.set(c.key, { uid: c.key, name: (c.val() as { name?: string })?.name ?? '?' });
      });
      this.blocked = next;
      this.emit();
    }));
    this.unsubs.push(onValue(ref(db, `${base}/inbox`), (snap) => {
      const next: Record<string, number> = {};
      snap.forEach((c) => {
        if (c.key) next[c.key] = (c.val() as { at?: number })?.at ?? 0;
      });
      this.inbox = next;
      this.refreshUnread();
      this.emit();
    }));
  }

  /** 친구 이름표 · 접속 표시 구독 */
  private watchFriend(db: Database, uid: string): void {
    const subs: Unsub[] = [
      onValue(ref(db, `cards/${uid}`), (snap) => {
        const f = this.friends.get(uid);
        const card = snap.val() as CardVal | null;
        if (f && card) {
          f.name = card.name ?? '?';
          f.code = card.code ?? '';
          this.emit();
        }
      }),
      onValue(ref(db, `presence/${uid}`), (snap) => {
        const f = this.friends.get(uid);
        const p = snap.val() as { state?: 'lobby' | 'match' } | null;
        if (f) {
          f.presence = p?.state ?? null;
          this.emit();
        }
      }),
    ];
    this.friendSubs.set(uid, subs);
  }

  private async readCard(db: Database, uid: string): Promise<PersonRef> {
    try {
      const card = (await get(ref(db, `cards/${uid}`))).val() as CardVal | null;
      return { uid, name: card?.name ?? '?', code: card?.code ?? '' };
    } catch {
      return { uid, name: '?', code: '' };
    }
  }

  /** 하루 지난 전체 채팅 몇 개 정리 (서버가 없어서 접속한 사람이 조금씩) */
  private async pruneOldGlobal(db: Database): Promise<void> {
    try {
      const snap = await get(query(ref(db, 'chat/global'), limitToFirst(20)));
      const cut = Date.now() - SOCIAL_RULES.GLOBAL_TTL_MS - 60_000;
      const jobs: Promise<void>[] = [];
      snap.forEach((c) => {
        const at = (c.val() as { at?: number })?.at ?? 0;
        if (c.key && at < cut) jobs.push(remove(ref(db, `chat/global/${c.key}`)).catch(() => undefined));
      });
      await Promise.all(jobs);
    } catch {
      /* 정리는 실패해도 괜찮음 */
    }
  }

  // ---------------------------------------------------------------- 보내기

  private checkSend(text: string): string {
    if (this.status !== 'READY' || !this.rtdb) throw new Error('SOCIAL_OFFLINE');
    const clean = cleanChatText(text);
    if (!clean) throw new Error('EMPTY');
    if (Date.now() - this.lastSentAt < SOCIAL_RULES.CHAT_COOLDOWN_MS) throw new Error('TOO_FAST');
    return clean;
  }

  async sendGlobal(text: string): Promise<void> {
    const clean = this.checkSend(text);
    const db = this.rtdb!;
    const key = push(ref(db, 'chat/global')).key;
    this.lastSentAt = Date.now();
    await update(ref(db), {
      [`chat/global/${key}`]: { uid: this.uid, name: this.myName, code: this.myCode, text: clean, at: serverTimestamp() },
      [`social/${this.uid}/lastChatAt`]: serverTimestamp(),
    });
  }

  async sendDm(text: string): Promise<void> {
    const to = this.dmWith;
    if (!to) throw new Error('NO_DM');
    const clean = this.checkSend(text);
    const db = this.rtdb!;
    const pair = dmPairKey(this.uid, to);
    const key = push(ref(db, `dm/${pair}`)).key;
    this.lastSentAt = Date.now();
    await update(ref(db), {
      [`dm/${pair}/${key}`]: { from: this.uid, to, text: clean, at: serverTimestamp() },
      [`social/${to}/inbox/${this.uid}`]: { at: serverTimestamp() },
      [`social/${this.uid}/lastChatAt`]: serverTimestamp(),
    });
  }

  // ---------------------------------------------------------------- 1:1 대화

  openDm(friendUid: string): void {
    if (!this.rtdb || !this.friends.has(friendUid)) return;
    this.closeDm();
    this.dmWith = friendUid;
    this.dmMessages = [];
    const pair = dmPairKey(this.uid, friendUid);
    this.dmUnsub = onValue(query(ref(this.rtdb, `dm/${pair}`), limitToLast(SOCIAL_RULES.DM_HISTORY)), (snap) => {
      const list: ChatMessage[] = [];
      snap.forEach((c) => {
        const m = c.val() as { from?: string; text?: string; at?: number } | null;
        if (!m || typeof m.text !== 'string') return;
        const f = this.friends.get(friendUid);
        const mine = m.from === this.uid;
        list.push({
          id: c.key ?? '', uid: m.from ?? '', text: m.text, at: m.at ?? 0,
          name: mine ? this.myName : f?.name ?? '?', code: mine ? this.myCode : f?.code ?? '',
        });
      });
      this.dmMessages = list;
      this.markRead(friendUid);
      this.emit();
    });
    this.markRead(friendUid);
    this.emit();
  }

  closeDm(): void {
    this.dmUnsub?.();
    this.dmUnsub = null;
    this.dmWith = null;
    this.dmMessages = [];
  }

  private lastRead(): Record<string, number> {
    try {
      return JSON.parse(localStorage.getItem(this.readKey) ?? '{}') as Record<string, number>;
    } catch {
      return {};
    }
  }

  private markRead(friendUid: string): void {
    const r = this.lastRead();
    r[friendUid] = Math.max(Date.now(), this.inbox[friendUid] ?? 0);
    try {
      localStorage.setItem(this.readKey, JSON.stringify(r));
    } catch {
      /* 저장 못 해도 괜찮음 */
    }
    this.refreshUnread();
  }

  private refreshUnread(): void {
    const r = this.lastRead();
    for (const f of this.friends.values()) {
      const at = this.inbox[f.uid] ?? 0;
      f.unread = this.dmWith !== f.uid && at > (r[f.uid] ?? 0);
    }
  }

  // ---------------------------------------------------------------- 친구

  async requestByCode(input: string): Promise<RequestResult> {
    if (this.status !== 'READY' || !this.rtdb) throw new Error('SOCIAL_OFFLINE');
    const code = normalizeFriendCode(input);
    if (!code) return 'BAD_CODE';
    if (code === this.myCode) return 'SELF';
    const target = (await get(ref(this.rtdb, `friendCodes/${code}`))).val() as string | null;
    if (!target) return 'NOT_FOUND';
    if (target === this.uid) return 'SELF';
    if (this.friends.has(target)) return 'ALREADY_FRIEND';
    if (this.blocked.has(target)) return 'BLOCKED_BY_ME';
    if (this.friends.size >= SOCIAL_RULES.FRIEND_CAP) return 'FRIEND_CAP';
    // 상대가 이미 나에게 신청했으면 바로 수락
    if (this.requests.has(target)) {
      await this.accept(target);
      return 'SENT';
    }
    try {
      await set(ref(this.rtdb, `social/${target}/requests/${this.uid}`), { at: serverTimestamp() });
      return 'SENT';
    } catch {
      return 'DENIED';
    }
  }

  /** 이름표에서 바로 신청 (채팅에서 이름 누르기) */
  async requestByUid(uid: string): Promise<RequestResult> {
    if (this.status !== 'READY' || !this.rtdb) throw new Error('SOCIAL_OFFLINE');
    if (uid === this.uid) return 'SELF';
    if (this.friends.has(uid)) return 'ALREADY_FRIEND';
    if (this.blocked.has(uid)) return 'BLOCKED_BY_ME';
    if (this.friends.size >= SOCIAL_RULES.FRIEND_CAP) return 'FRIEND_CAP';
    if (this.requests.has(uid)) {
      await this.accept(uid);
      return 'SENT';
    }
    try {
      await set(ref(this.rtdb, `social/${uid}/requests/${this.uid}`), { at: serverTimestamp() });
      return 'SENT';
    } catch {
      return 'DENIED';
    }
  }

  async accept(fromUid: string): Promise<void> {
    if (!this.rtdb) return;
    await update(ref(this.rtdb), {
      [`social/${this.uid}/friends/${fromUid}`]: { since: serverTimestamp() },
      [`social/${fromUid}/friends/${this.uid}`]: { since: serverTimestamp() },
      [`social/${this.uid}/requests/${fromUid}`]: null,
    });
  }

  async decline(fromUid: string): Promise<void> {
    if (!this.rtdb) return;
    await remove(ref(this.rtdb, `social/${this.uid}/requests/${fromUid}`));
  }

  async removeFriend(uid: string): Promise<void> {
    if (!this.rtdb) return;
    await update(ref(this.rtdb), {
      [`social/${this.uid}/friends/${uid}`]: null,
      [`social/${uid}/friends/${this.uid}`]: null,
    });
  }

  /** 차단: 친구 관계 · 받은 신청도 함께 정리 */
  async block(uid: string, name: string): Promise<void> {
    if (!this.rtdb || uid === this.uid) return;
    await update(ref(this.rtdb), {
      [`social/${this.uid}/blocked/${uid}`]: { name: name.slice(0, SOCIAL_RULES.NAME_MAX_LEN), at: serverTimestamp() },
      [`social/${this.uid}/friends/${uid}`]: null,
      [`social/${uid}/friends/${this.uid}`]: null,
      [`social/${this.uid}/requests/${uid}`]: null,
    });
  }

  async unblock(uid: string): Promise<void> {
    if (!this.rtdb) return;
    await remove(ref(this.rtdb, `social/${this.uid}/blocked/${uid}`));
  }

  async report(targetUid: string, reason: string, text: string): Promise<void> {
    if (!this.rtdb) throw new Error('SOCIAL_OFFLINE');
    const key = push(ref(this.rtdb, 'reports')).key;
    await set(ref(this.rtdb, `reports/${key}`), {
      reporter: this.uid, target: targetUid, reason: reason.slice(0, 40), text: text.slice(0, 200), at: serverTimestamp(),
    });
  }
}
