// =============================================================================
// 파티: 친구를 초대해 같은 매치로 들어가기 (Firebase 1단계)
//
//   parties/{pid}                 { leader, createdAt, members/{uid}: {name, at}, match: {mid, at} }
//   social/{uid}/partyInvite/{pid} { from, name, at }   파티장 → 친구
//
// 파티장이 8인 아레나를 누르면 파티 인원만큼 자리를 한 번에 잡고 parties/{pid}/match에 매치를 적는다.
// 파티원은 그걸 보고 같은 매치로 바로 들어간다 (Matchmaker.find의 joinMid).
// =============================================================================

import { Database, onValue, push, ref, remove, serverTimestamp, set } from 'firebase/database';
import { MATCH_RULES } from '@augmentia/shared/data/constants';
import { getServerNowMs } from '../firebaseClient';

export interface PartyMember {
  uid: string;
  name: string;
}

export interface PartyState {
  pid: string;
  leader: string;
  members: PartyMember[];
}

export interface PartyInvite {
  pid: string;
  from: string;
  name: string;
  at: number;
}

/** 파티장이 잡은 매치 알림이 이보다 오래됐으면 무시 (이미 시작했거나 끝남) */
const MATCH_FRESH_MS = 25_000;

export class PartyService {
  party: PartyState | null = null;
  invites: PartyInvite[] = [];
  private listeners = new Set<() => void>();
  private matchListeners = new Set<(mid: string) => void>();
  private offParty: (() => void) | null = null;
  private offInvites: (() => void) | null = null;
  private lastMatchMid = '';
  private readonly key: string;

  constructor(
    private readonly db: Database,
    private readonly uid: string,
    private readonly myName: () => string,
  ) {
    this.key = `augmentia.party.${uid}`;
  }

  start(): void {
    this.offInvites = onValue(ref(this.db, `social/${this.uid}/partyInvite`), (s) => {
      const v = (s.val() as Record<string, { from: string; name: string; at: number }> | null) ?? {};
      this.invites = Object.entries(v).map(([pid, x]) => ({ pid, from: x.from, name: x.name, at: x.at })).sort((a, b) => b.at - a.at);
      this.emit();
    }, () => undefined);
    // 새로고침 전에 들어가 있던 파티
    let saved = '';
    try {
      saved = localStorage.getItem(this.key) ?? '';
    } catch {
      /* 무시 */
    }
    if (saved) this.watch(saved);
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** 파티원: 파티장이 매치를 잡으면 (그 매치로 들어갈 것) */
  onMatch(cb: (mid: string) => void): () => void {
    this.matchListeners.add(cb);
    return () => this.matchListeners.delete(cb);
  }

  get isLeader(): boolean {
    return this.party?.leader === this.uid;
  }

  get size(): number {
    return this.party?.members.length ?? 1;
  }

  /** 친구 초대 (파티가 없으면 내가 파티장이 되어 만든다) */
  async invite(friendUid: string): Promise<void> {
    if (this.party && !this.isLeader) throw new Error('NOT_LEADER');
    if (this.size >= MATCH_RULES.MAX_PLAYERS) throw new Error('PARTY_FULL');
    let pid = this.party?.pid;
    if (!pid) {
      pid = push(ref(this.db, 'parties')).key!;
      await set(ref(this.db, `parties/${pid}`), {
        leader: this.uid,
        createdAt: Math.round(getServerNowMs()),
        members: { [this.uid]: { name: this.myName().slice(0, 24), at: serverTimestamp() } },
      });
      this.watch(pid);
    }
    await set(ref(this.db, `social/${friendUid}/partyInvite/${pid}`), { from: this.uid, name: this.myName().slice(0, 24), at: serverTimestamp() });
  }

  async accept(inv: PartyInvite): Promise<void> {
    if (this.party) await this.leave();
    await set(ref(this.db, `parties/${inv.pid}/members/${this.uid}`), { name: this.myName().slice(0, 24), at: serverTimestamp() });
    await remove(ref(this.db, `social/${this.uid}/partyInvite/${inv.pid}`)).catch(() => undefined);
    this.watch(inv.pid);
  }

  async decline(inv: PartyInvite): Promise<void> {
    await remove(ref(this.db, `social/${this.uid}/partyInvite/${inv.pid}`));
  }

  /** 나가기 (파티장이면 파티 해산) */
  async leave(): Promise<void> {
    const p = this.party;
    if (!p) return;
    if (p.leader === this.uid) await remove(ref(this.db, `parties/${p.pid}`)).catch(() => undefined);
    else await remove(ref(this.db, `parties/${p.pid}/members/${this.uid}`)).catch(() => undefined);
    this.setParty(null);
  }

  /** 파티장: 잡은 매치를 파티원에게 알린다 */
  async announceMatch(mid: string): Promise<void> {
    const p = this.party;
    if (!p || p.leader !== this.uid) return;
    await set(ref(this.db, `parties/${p.pid}/match`), { mid, at: serverTimestamp() }).catch(() => undefined);
  }

  // ---------------------------------------------------------------- 내부

  private watch(pid: string): void {
    this.offParty?.();
    this.offParty = onValue(ref(this.db, `parties/${pid}`), (s) => {
      const v = s.val() as { leader: string; members?: Record<string, { name: string }>; match?: { mid: string; at: number } } | null;
      const members = Object.entries(v?.members ?? {}).map(([uid, m]) => ({ uid, name: m.name }));
      // 해산됐거나 내가 빠졌으면 파티 없음
      if (!v || !members.some((m) => m.uid === this.uid)) {
        this.setParty(null);
        return;
      }
      members.sort((a, b) => (a.uid === v.leader ? -1 : b.uid === v.leader ? 1 : a.name.localeCompare(b.name)));
      this.setParty({ pid, leader: v.leader, members });
      const m = v.match;
      if (m && v.leader !== this.uid && m.mid !== this.lastMatchMid && getServerNowMs() - (m.at ?? 0) < MATCH_FRESH_MS) {
        this.lastMatchMid = m.mid;
        for (const cb of this.matchListeners) cb(m.mid);
      }
    }, () => this.setParty(null));
  }

  private setParty(p: PartyState | null): void {
    if (!p) {
      this.offParty?.();
      this.offParty = null;
    }
    this.party = p;
    try {
      if (p) localStorage.setItem(this.key, p.pid);
      else localStorage.removeItem(this.key);
    } catch {
      /* 무시 */
    }
    this.emit();
  }

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  stop(): void {
    this.offParty?.();
    this.offInvites?.();
  }
}
