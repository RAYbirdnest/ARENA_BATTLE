// =============================================================================
// 온라인 매칭 (Firebase 1단계)
//
// mm/open 하나에 '지금 사람을 모으는 매치'를 두고 트랜잭션으로 자리를 예약한다.
//   - 열린 매치가 없거나 꽉 찼거나 곧 시작하면 → 내가 새로 만들고 방장이 된다 (20초 뒤 시작)
//   - 있으면 → 자리 수만 늘리고 그 매치에 들어간다
// 시작 시각이 되거나 8명이 차면 방장이 접속 중인 사람에게 자리를 주고 빈자리는 봇으로 채워 시작한다.
// 파티는 파티장이 파티 인원만큼 한 번에 예약하고, 파티원은 그 매치로 바로 들어온다 (joinMid).
// Colyseus(2단계)에서는 이 파일 대신 서버의 매칭 방(joinOrCreate)이 같은 일을 한다.
// =============================================================================

import {
  Database, endAt, get, limitToFirst, onDisconnect, onValue, orderByValue, push, query, ref, remove, runTransaction, serverTimestamp, set, update,
} from 'firebase/database';
import { MATCH_RULES } from '@augmentia/shared/data/constants';
import { botDifficultyForRating } from '@augmentia/shared/domain/ranking';
import { createRng } from '@augmentia/shared/domain/rng';
import type { PlayerSeed } from '@augmentia/shared/simulation/matchDirector';
import { getServerNowMs } from '../firebaseClient';
import { botSeeds } from '../LocalBotTransport';
import { OnlineMatchTransport } from './OnlineMatchTransport';
import { LobbySeed, parseJson } from './onlineProtocol';

/** 사람을 기다리는 시간 (지나면 빈자리는 봇) */
export const QUEUE_WAIT_MS = 20_000;
/** 시작이 이만큼 안 남았으면 새 매치를 연다 (막 시작하려는 매치에 들어가지 않게) */
const JOIN_CUTOFF_MS = 2500;
/** 방장이 매치를 닫은 뒤 들어오던 사람의 기록이 도착하길 기다리는 시간 */
const CLOSE_GRACE_MS = 800;
const OLD_MATCH_MS = 2 * 3600 * 1000;

interface OpenSlot {
  mid: string;
  host: string;
  createdAt: number;
  startAt: number;
  count: number;
}

interface MetaVal {
  host: string;
  epoch: number;
  createdAt: number;
  startAt: number;
  state: 'waiting' | 'running' | 'ended' | 'cancelled';
}

export interface QueueStatus {
  /** 이 매치에 들어온 사람 수 */
  count: number;
  startAt: number;
  isHost: boolean;
}

export interface MatchFound {
  transport: OnlineMatchTransport;
  mid: string;
}

export class Matchmaker {
  private cancelled = false;
  private mid: string | null = null;
  private isHost = false;
  private offs: (() => void)[] = [];
  private wake: (() => void) | null = null;
  /** 서버 규칙에 막혀 매칭을 못 함 (온라인 규칙이 아직 배포되지 않음 등) */
  failure: 'PERMISSION' | null = null;

  constructor(
    private readonly db: Database,
    private readonly uid: string,
  ) {}

  /**
   * 매치를 찾아 시작될 때까지 기다린다. 취소하면 null.
   * size: 파티면 파티 인원 (파티장만), joinMid: 파티원이 파티장이 잡은 매치로 바로 들어갈 때
   */
  async find(seed: LobbySeed, opts: { size?: number; joinMid?: string; onReserved?: (mid: string) => void }, onStatus: (s: QueueStatus) => void): Promise<MatchFound | null> {
    void this.pruneOld();
    let joinMid = opts.joinMid;
    for (let attempt = 0; attempt < 6 && !this.cancelled; attempt++) {
      const found = await this.tryOnce(seed, opts.size ?? 1, joinMid, opts.onReserved, onStatus).catch((err: unknown) => {
        console.warn('[matchmaking]', err);
        if (/permission/i.test(String((err as { code?: string })?.code ?? err))) this.failure = 'PERMISSION';
        return null;
      });
      if (found) return found;
      if (this.failure) break;
      joinMid = undefined; // 파티 매치에 못 들어가면 일반 매칭으로
      await this.sleep(400 + Math.random() * 600);
    }
    return null;
  }

  /** 대기열 나가기 (이미 시작했으면 아무것도 안 함) */
  cancel(): void {
    if (this.cancelled) return;
    this.cancelled = true;
    this.wake?.();
    void this.leaveWaiting();
  }

  // ---------------------------------------------------------------- 한 번 시도

  private async tryOnce(seed: LobbySeed, size: number, joinMid: string | undefined, onReserved: ((mid: string) => void) | undefined, onStatus: (s: QueueStatus) => void): Promise<MatchFound | null> {
    this.cleanupWatchers();
    let mid: string;
    let isHost = false;
    let startAt = 0;
    if (joinMid) {
      mid = joinMid;
    } else {
      const res = await this.reserve(size);
      mid = res.mid;
      isHost = res.created;
      startAt = res.startAt;
    }
    if (this.cancelled) return null;
    this.mid = mid;
    this.isHost = isHost;

    const base = `matches/${mid}`;
    if (isHost) {
      const now = getServerNowMs();
      await set(ref(this.db, `${base}/meta`), { host: this.uid, epoch: 0, createdAt: Math.round(now), startAt, state: 'waiting' });
      void set(ref(this.db, `mm/index/${mid}`), Math.round(now)).catch(() => undefined);
    }
    const meta = await this.waitMeta(mid, isHost ? 2000 : 6000);
    if (!meta || meta.state !== 'waiting' || this.cancelled) return null;
    startAt = meta.startAt;
    onReserved?.(mid);

    // 내 정보 · 접속 표시
    await set(ref(this.db, `${base}/lobby/${this.uid}`), { seed: JSON.stringify(seed), at: serverTimestamp() });
    const connRef = ref(this.db, `${base}/conn/${this.uid}`);
    await onDisconnect(connRef).remove();
    await set(connRef, true);

    // 대기 화면: 들어온 사람 수
    let count = 1;
    this.offs.push(onValue(ref(this.db, `${base}/lobby`), (s) => {
      count = Math.max(1, s.size);
      onStatus({ count, startAt, isHost });
      if (isHost && count >= MATCH_RULES.MAX_PLAYERS) this.wake?.();
    }, () => undefined));
    onStatus({ count, startAt, isHost });

    if (isHost) return this.hostStart(mid, startAt, () => count);
    return this.waitStart(mid, startAt);
  }

  /** mm/open 트랜잭션: 열린 매치에 자리 예약, 없으면 새로 */
  private async reserve(size: number): Promise<{ mid: string; created: boolean; startAt: number }> {
    const myMid = push(ref(this.db, 'mm/index')).key!;
    const res = await runTransaction(ref(this.db, 'mm/open'), (cur: OpenSlot | null) => {
      const now = getServerNowMs();
      if (cur && cur.count + size <= MATCH_RULES.MAX_PLAYERS && cur.startAt - now > JOIN_CUTOFF_MS && cur.host !== this.uid) {
        return { ...cur, count: cur.count + size };
      }
      return { mid: myMid, host: this.uid, createdAt: Math.round(now), startAt: Math.round(now + QUEUE_WAIT_MS), count: size };
    });
    const v = res.snapshot.val() as OpenSlot;
    return { mid: v.mid, created: v.mid === myMid, startAt: v.startAt };
  }

  private waitMeta(mid: string, timeoutMs: number): Promise<MetaVal | null> {
    return new Promise((resolve) => {
      let done = false;
      const finish = (m: MetaVal | null) => {
        if (done) return;
        done = true;
        window.clearTimeout(t);
        off();
        resolve(m);
      };
      const t = window.setTimeout(() => finish(null), timeoutMs);
      const off = onValue(ref(this.db, `matches/${mid}/meta`), (s) => {
        const m = s.val() as MetaVal | null;
        if (m) finish(m);
      }, () => finish(null));
    });
  }

  /** 방장: 시작 시각(또는 8명)까지 기다렸다가 자리 배정 · 봇 채우기 · 시작 */
  private async hostStart(mid: string, startAt: number, count: () => number): Promise<MatchFound | null> {
    while (!this.cancelled && getServerNowMs() < startAt && count() < MATCH_RULES.MAX_PLAYERS) {
      await this.sleep(Math.min(500, Math.max(50, startAt - getServerNowMs())));
    }
    if (this.cancelled) return null;
    // 더 들어오지 못하게 닫고, 들어오던 사람의 기록을 잠깐 기다린다
    await runTransaction(ref(this.db, 'mm/open'), (cur: OpenSlot | null) => (cur && cur.mid === mid ? null : undefined)).catch(() => undefined);
    await this.sleep(CLOSE_GRACE_MS);
    if (this.cancelled) return null;

    const base = `matches/${mid}`;
    const [lobbySnap, connSnap] = await Promise.all([get(ref(this.db, `${base}/lobby`)), get(ref(this.db, `${base}/conn`))]);
    const conn = (connSnap.val() as Record<string, boolean> | null) ?? {};
    const entries = Object.entries((lobbySnap.val() as Record<string, { seed: string; at: number }> | null) ?? {})
      .map(([uid, v]) => ({ uid, at: v.at ?? 0, seed: parseJson<LobbySeed>(v.seed) }))
      .filter((e): e is { uid: string; at: number; seed: LobbySeed } => e.seed !== null && (conn[e.uid] === true || e.uid === this.uid))
      .sort((a, b) => (a.uid === this.uid ? -1 : b.uid === this.uid ? 1 : a.at - b.at))
      .slice(0, MATCH_RULES.MAX_PLAYERS);

    const seats: Record<string, number> = {};
    const players: PlayerSeed[] = entries.map((e, i) => {
      seats[e.uid] = i;
      const s = e.seed;
      return {
        slotId: i, uid: e.uid, name: s.name.slice(0, 16), isBot: false, jobId: s.jobId, artId: s.artId,
        unlockedArts: s.unlockedArts ?? [s.artId], unlockedEngravings: s.unlockedEngravings ?? [],
        fateStones: Math.max(0, Math.min(MATCH_RULES.MAX_FATE_STONES, s.fateStones ?? 0)),
        ...(s.look ? { look: s.look } : {}),
      };
    });
    const seed = (Math.floor(Math.random() * 0x7fffffff) ^ Date.now()) >>> 0;
    const rng = createRng(seed);
    players.push(...botSeeds(rng, players.length, MATCH_RULES.MAX_PLAYERS - players.length, players.map((p) => p.name)));
    const avgRating = entries.reduce((a, e) => a + (e.seed.rating ?? 1000), 0) / Math.max(1, entries.length);

    const transport = new OnlineMatchTransport({
      db: this.db, mid, uid: this.uid, mySlot: seats[this.uid] ?? 0,
      botDifficulty: botDifficultyForRating(avgRating),
      fresh: { seed, players, seats },
    });
    this.done();
    return { transport, mid };
  }

  /** 참가자: 방장이 시작하면 내 자리를 받아 들어간다. 자리가 없거나 방장이 사라지면 다시 찾기 */
  private waitStart(mid: string, startAt: number): Promise<MatchFound | null> {
    return new Promise((resolve) => {
      let finished = false;
      const finish = (v: MatchFound | null) => {
        if (finished) return;
        finished = true;
        window.clearInterval(timer);
        offMeta();
        this.wake = null;
        resolve(v);
      };
      this.wake = () => finish(null);
      // 방장이 시작 시각이 한참 지나도 시작하지 않으면(창을 닫음 등) 다시 찾는다
      const timer = window.setInterval(() => {
        if (getServerNowMs() > startAt + 9000) finish(null);
      }, 1000);
      const offMeta = onValue(ref(this.db, `matches/${mid}/meta`), (s) => {
        const m = s.val() as MetaVal | null;
        if (!m || m.state === 'cancelled') finish(null);
        else if (m.state === 'running') {
          void get(ref(this.db, `matches/${mid}/seats/${this.uid}`)).then((seat) => {
            const slot = seat.val();
            if (typeof slot !== 'number') {
              finish(null); // 늦게 들어와 자리가 없음 → 다시 찾기
              return;
            }
            const transport = new OnlineMatchTransport({ db: this.db, mid, uid: this.uid, mySlot: slot, botDifficulty: 'NORMAL' });
            this.done();
            finish({ transport, mid });
          }).catch(() => finish(null));
        }
      }, () => finish(null));
    });
  }

  // ---------------------------------------------------------------- 정리

  private done(): void {
    this.cleanupWatchers();
    this.mid = null;
  }

  private cleanupWatchers(): void {
    for (const off of this.offs) off();
    this.offs = [];
  }

  /** 대기 중에 나감: 내 기록 지우기, 방장이면 매치 취소 */
  private async leaveWaiting(): Promise<void> {
    this.cleanupWatchers();
    const mid = this.mid;
    if (!mid) return;
    const base = `matches/${mid}`;
    await Promise.all([
      remove(ref(this.db, `${base}/lobby/${this.uid}`)),
      remove(ref(this.db, `${base}/conn/${this.uid}`)),
    ]).catch(() => undefined);
    if (this.isHost) {
      await update(ref(this.db, `${base}/meta`), { state: 'cancelled' }).catch(() => undefined);
      await runTransaction(ref(this.db, 'mm/open'), (cur: OpenSlot | null) => (cur && cur.mid === mid ? null : undefined)).catch(() => undefined);
    } else {
      await runTransaction(ref(this.db, 'mm/open'), (cur: OpenSlot | null) => (cur && cur.mid === mid ? { ...cur, count: Math.max(1, cur.count - 1) } : undefined)).catch(() => undefined);
    }
    this.mid = null;
  }

  /** 2시간 지난 매치 몇 개를 지운다 (서버가 없어서 들어온 사람이 조금씩 정리) */
  private async pruneOld(): Promise<void> {
    try {
      const old = await get(query(ref(this.db, 'mm/index'), orderByValue(), endAt(getServerNowMs() - OLD_MATCH_MS), limitToFirst(3)));
      const ids = Object.keys((old.val() as Record<string, number> | null) ?? {});
      for (const id of ids) {
        await remove(ref(this.db, `matches/${id}`)).catch(() => undefined);
        await remove(ref(this.db, `mm/index/${id}`)).catch(() => undefined);
      }
    } catch {
      /* 정리는 실패해도 괜찮다 */
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const t = window.setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        window.clearTimeout(t);
        this.wake = null;
        resolve();
      };
    });
  }
}
