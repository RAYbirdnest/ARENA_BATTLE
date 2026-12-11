// =============================================================================
// OnlineMatchTransport — Firebase 1단계 온라인 8인 토너먼트 (IMatchTransport)
//
// Firebase에는 게임 서버가 없어서 참가자 중 한 명(방장)의 브라우저가 MatchHost를 돌린다.
//   방장  : MatchHost로 매치 진행 → 상태 · 전투 명단 · 누가 보는 판의 스냅샷(초당 10번)을 RTDB에 쓴다.
//           다른 사람의 입력(in) · 정비 명령(cmd) · 접속(conn)을 읽어 반영한다. 자기 화면은 RTDB를 거치지 않는다.
//   참가자: 입력 · 명령만 쓰고, 상태 · 명단 · 보고 있는 판 스냅샷을 읽어 화면에 그린다.
// 방장이 나가거나(연결 끊김) 하트비트가 6초 넘게 멈추면, 남은 사람 중 슬롯이 가장 낮은 사람이
// meta를 트랜잭션으로 넘겨받고 마지막 상태로 이어서 돌린다 (MatchHost.resume).
//
// 화면 쪽(이벤트 · 관전 · 순위)은 로컬과 같은 TournamentView가 맡는다.
// Colyseus(2단계): 방장 역할을 서버가 하므로 이 파일은 '참가자' 부분만 남기고 통신을 웹소켓으로 바꾸면 된다.
// =============================================================================

import {
  Database, DataSnapshot, onChildAdded, onDisconnect, onValue, push, ref, remove, runTransaction, serverTimestamp, set, update,
} from 'firebase/database';
import { MATCH_RULES } from '@augmentia/shared/data/constants';
import type { CompactRingSnapshot, RingAction, RingEvent, RingInput } from '@augmentia/shared/domain/ringState';
import { createIdleInput } from '@augmentia/shared/domain/ringState';
import { BOT_REPLIES, QUICK_CHAT_BY_ID, QUICK_CHAT_RULES } from '@augmentia/shared/data/quickChat';
import { CombatRoster, MatchCheckpoint, MatchHost } from '@augmentia/shared/match/MatchHost';
import {
  ClientCommand, ConnectionState, Emitter, IMatchTransport, MatchEvent, SpectateRingInfo, Unsubscribe,
} from '@augmentia/shared/protocol/transport';
import type { BotDifficulty } from '@augmentia/shared/simulation/botController';
import type { MatchPublicState, PlayerSeed } from '@augmentia/shared/simulation/matchDirector';
import { getServerNowMs } from '../firebaseClient';
import { TournamentView } from '../TournamentView';
import { CmdMsg, InputMsg, inputToMsg, msgToInput, parseJson, RingFrameMsg } from './onlineProtocol';

/** 방장이 판 스냅샷을 보내는 간격 (초당 10번) */
const FRAME_MS = 100;
/** 방장이 매치 상태를 보내는 최소 간격 */
const STATE_MIN_MS = 100;
const BEAT_MS = 1500;
/** 이 시간 넘게 하트비트가 없으면 방장이 멈춘 것으로 본다 (규칙은 6초) */
const HOST_STALE_MS = 6500;
/** 참가자 입력을 보내는 최소 간격 · 변화가 없어도 보내는 간격 */
const INPUT_MIN_MS = 80;
const INPUT_KEEPALIVE_MS = 1000;
const LOOP_MS = 25;

interface MetaVal {
  host: string;
  epoch: number;
  createdAt: number;
  startAt: number;
  state: 'waiting' | 'running' | 'ended' | 'cancelled';
  beat?: number;
}

export interface OnlineMatchOptions {
  db: Database;
  mid: string;
  uid: string;
  mySlot: number;
  botDifficulty: BotDifficulty;
  /** 처음 시작하는 방장: 매치 설정 (사람 + 봇 시드) */
  fresh?: { seed: number; players: PlayerSeed[]; seats: Record<string, number> };
}

export class OnlineMatchTransport implements IMatchTransport {
  readonly mySlotId: number;

  private readonly stateEm = new Emitter<MatchPublicState>();
  private readonly snapEm = new Emitter<CompactRingSnapshot>();
  private readonly eventEm = new Emitter<MatchEvent>();
  private readonly connEm = new Emitter<ConnectionState>();

  private readonly db: Database;
  private readonly mid: string;
  private readonly uid: string;
  private readonly base: string;
  private readonly botDifficulty: BotDifficulty;
  private readonly view: TournamentView;

  private role: 'host' | 'client' = 'client';
  private host: MatchHost | null = null;
  private meta: MetaVal | null = null;
  private seats: Record<string, number> = {};
  private conn: Record<string, boolean> = {};
  private watch: Record<string, string> = {};
  /** RTDB에서 받은 마지막 상태 · 명단 · 체력 (이어받기용) */
  private remoteState: MatchPublicState | null = null;
  private remoteRoster: CombatRoster | null = null;
  private remoteRingHp: MatchCheckpoint['ringHp'] = {};
  private frames = new Map<string, RingFrameMsg>();

  private offs: Unsubscribe[] = [];
  private hostOffs: Unsubscribe[] = [];
  private ringSub: { ringId: string; off: Unsubscribe } | null = null;
  private watchSent: string | null = null;
  private loopId: number | null = null;
  private left = false;
  private joinedAt = 0;
  private claiming = false;
  private lastMigrationCheck = 0;
  /** 방장이 바뀐 시각 (새 방장의 첫 하트비트가 오기 전에 또 이어받지 않게) */
  private hostSeen: { uid: string; at: number } | null = null;
  /** 혼자 남은 방장이 탭을 내린 시각 (로컬처럼 멈춤) */
  private pausedAt = 0;

  // 참가자 입력
  private latestInput: RingInput = createIdleInput();
  private pendingActs: [number, RingAction][] = [];
  /** 행동 번호: 시각에서 시작해서 새로고침 뒤 다시 들어와도 예전 번호보다 커진다 (방장이 중복으로 거르지 않게) */
  private actSeq = Date.now();
  private lastInputSentAt = 0;
  private lastInputJson = '';
  private cmdSeq = 0;
  private chatAt = new Map<number, number>();
  /** 행동 번호 → 보낸 시각 (방장 확인까지 걸린 시간으로 지연을 잰다) */
  private actSentAt = new Map<number, number>();
  private lagMs = 220;

  // 방장 보내기
  private stateDirty = false;
  private lastStatePubAt = 0;
  private lastFramePubAt = 0;
  private lastHpPubAt = 0;
  private lastBeatAt = 0;
  private endedSent = false;
  private ringEvents = new Map<string, RingEvent[]>();
  private ringStatsTick = new Map<string, number>();
  private lastAct = new Map<number, number>();
  private doneCmds = new Set<string>();
  private sentTick = new Map<string, number>();

  constructor(opts: OnlineMatchOptions) {
    this.db = opts.db;
    this.mid = opts.mid;
    this.uid = opts.uid;
    this.mySlotId = opts.mySlot;
    this.base = `matches/${opts.mid}`;
    this.botDifficulty = opts.botDifficulty;
    this.view = new TournamentView(opts.mySlot, {
      state: (s) => this.stateEm.emit(s),
      event: (e) => this.eventEm.emit(e),
      snap: (s) => this.snapEm.emit(s),
    }, {
      snapshot: (ringId, withStats) => (this.host ? this.host.snapshot(ringId, withStats) : this.frames.get(ringId)?.s ?? null),
      now: () => getServerNowMs(),
    });
    if (opts.fresh) {
      this.seats = { ...opts.fresh.seats };
      this.becomeHost(MatchHost.create({ matchId: opts.mid, seed: opts.fresh.seed, players: opts.fresh.players }, this.hostOpts(), this.hostListener()));
    }
  }

  private r(path: string) {
    return ref(this.db, `${this.base}/${path}`);
  }

  // ---------------------------------------------------------------- 시작 · 끝

  async joinArena(): Promise<void> {
    this.joinedAt = getServerNowMs();
    const connRef = this.r(`conn/${this.uid}`);
    await onDisconnect(connRef).remove();
    await set(connRef, true);
    if (this.role === 'host' && this.host) {
      // 처음 방장: 자리 · 상태를 쓰고 시작
      await update(ref(this.db, this.base), {
        seats: this.seats,
        state: JSON.stringify(this.host.state),
        'meta/state': 'running',
        'meta/beat': serverTimestamp(),
      });
      this.lastBeatAt = getServerNowMs();
    }
    this.subscribe();
    this.connEm.emit('CONNECTED');
    this.loopId = window.setInterval(() => this.loop(), LOOP_MS);
    document.addEventListener('visibilitychange', this.onVisibility);
    if (this.host) {
      this.view.setState(this.host.state);
      if (this.host.roster) this.view.setRoster(this.host.roster);
    }
  }

  /**
   * 방장이 탭을 내리면 브라우저가 타이머를 느리게 돌려 매치가 느려진다.
   * 다른 사람이 있으면 하트비트를 멈춰 넘겨주고(6초 뒤 이어받기), 혼자면 로컬처럼 멈췄다가 이어서 한다.
   */
  private readonly onVisibility = (): void => {
    if (document.hidden) {
      if (this.host && !this.othersConnected()) this.pausedAt = getServerNowMs();
      return;
    }
    if (this.pausedAt && this.host) this.host.shiftTime(getServerNowMs() - this.pausedAt);
    this.pausedAt = 0;
  };

  private othersConnected(): boolean {
    return Object.keys(this.seats).some((uid) => uid !== this.uid && this.conn[uid] === true);
  }

  leave(): void {
    if (this.left) return;
    this.left = true;
    if (this.loopId !== null) window.clearInterval(this.loopId);
    this.loopId = null;
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const off of [...this.offs, ...this.hostOffs]) off();
    this.offs = [];
    this.hostOffs = [];
    this.ringSub?.off();
    this.ringSub = null;
    // 방장이 마지막 상태를 남기고 나가면 다음 사람이 바로 이어받는다
    if (this.host) void set(this.r('state'), JSON.stringify(this.host.state)).catch(() => undefined);
    void remove(this.r(`conn/${this.uid}`)).catch(() => undefined);
    void onDisconnect(this.r(`conn/${this.uid}`)).cancel().catch(() => undefined);
    this.host = null;
    this.connEm.emit('DISCONNECTED');
  }

  // ---------------------------------------------------------------- 구독

  private subscribe(): void {
    const on = (path: string, cb: (s: DataSnapshot) => void) => this.offs.push(onValue(this.r(path), cb, () => undefined));
    on('meta', (s) => this.onMeta(s.val() as MetaVal | null));
    on('seats', (s) => {
      this.seats = (s.val() as Record<string, number> | null) ?? {};
    });
    on('conn', (s) => {
      this.conn = (s.val() as Record<string, boolean> | null) ?? {};
      this.syncConnected();
    });
    on('watch', (s) => {
      this.watch = (s.val() as Record<string, string> | null) ?? {};
    });
    on('state', (s) => {
      const st = parseJson<MatchPublicState>(s.val());
      if (!st) return;
      this.remoteState = st;
      if (this.role === 'client') this.view.setState(st);
      this.adoptHostIfMine();
    });
    on('roster', (s) => {
      const ro = parseJson<CombatRoster>(s.val());
      this.remoteRoster = ro;
      if (this.role === 'client' && ro) this.view.setRoster(ro);
    });
    on('ringhp', (s) => {
      this.remoteRingHp = parseJson<MatchCheckpoint['ringHp']>(s.val()) ?? {};
    });
    this.offs.push(onChildAdded(this.r('chat'), (s) => this.onChat(s.val() as { uid: string; slot: number; c: number; at: number } | null)));
  }

  private onMeta(m: MetaVal | null): void {
    this.meta = m;
    if (!m) return;
    if (this.hostSeen?.uid !== m.host) this.hostSeen = { uid: m.host, at: getServerNowMs() };
    if (m.host !== this.uid && this.role === 'host') this.demote();
    else this.adoptHostIfMine();
  }

  /** meta의 방장이 나인데 아직 돌리고 있지 않음 (혼자 남은 방장이 새로고침 등) → 마지막 상태로 이어서 */
  private adoptHostIfMine(): void {
    const m = this.meta;
    if (!m || m.host !== this.uid || this.role === 'host' || this.claiming || !this.remoteState || m.state !== 'running') return;
    this.becomeHost(this.resumeHost());
    this.attachHostListeners();
  }

  // ---------------------------------------------------------------- 방장

  private hostOpts() {
    return { now: () => getServerNowMs(), botDifficulty: this.botDifficulty };
  }

  private hostListener() {
    return {
      onStateChanged: () => {
        this.stateDirty = true;
        if (this.host) this.view.setState(this.host.state);
      },
      onCombatStart: (roster: CombatRoster) => {
        this.view.setRoster(roster);
        this.ringEvents.clear();
        this.ringStatsTick.clear();
        void set(this.r('roster'), JSON.stringify(roster)).catch(() => undefined);
      },
      onRingEvents: (ringId: string, events: RingEvent[]) => {
        this.view.ringEvents(ringId, events);
        if (this.isWatchedByOthers(ringId)) {
          const buf = this.ringEvents.get(ringId) ?? [];
          buf.push(...events);
          this.ringEvents.set(ringId, buf);
        }
      },
    };
  }

  private resumeHost(): MatchHost {
    const cp: MatchCheckpoint = {
      state: structuredClone(this.remoteState!),
      roster: this.remoteRoster,
      ringHp: this.remoteRingHp,
    };
    return MatchHost.resume(cp, this.hostOpts(), this.hostListener());
  }

  private becomeHost(h: MatchHost): void {
    this.host = h;
    this.role = 'host';
    this.ringSub?.off();
    this.ringSub = null;
    this.lastAct.clear();
    this.doneCmds.clear();
    this.stateDirty = true;
    this.lastBeatAt = 0;
    // 화면이 붙기 전(처음 방장)에는 joinArena에서 보낸다
    if (this.joinedAt) {
      this.view.setState(h.state);
      if (h.roster) this.view.setRoster(h.roster);
    }
    if (this.loopId !== null) this.attachHostListeners();
  }

  private demote(): void {
    for (const off of this.hostOffs) off();
    this.hostOffs = [];
    this.host = null;
    this.role = 'client';
    if (this.remoteState) this.view.setState(this.remoteState);
  }

  /** 방장만: 다른 사람 입력 · 명령 */
  private attachHostListeners(): void {
    if (this.hostOffs.length > 0) return;
    this.hostOffs.push(onValue(this.r('in'), (s) => {
      const all = (s.val() as Record<string, string> | null) ?? {};
      for (const [uid, raw] of Object.entries(all)) {
        if (uid === this.uid) continue;
        const slot = this.seats[uid];
        const msg = parseJson<InputMsg>(raw);
        if (slot === undefined || !msg || !this.host) continue;
        const { input, lastAct } = msgToInput(msg, this.lastAct.get(slot) ?? 0);
        this.lastAct.set(slot, lastAct);
        this.host.setInput(slot, input);
      }
    }, () => undefined));
    this.hostOffs.push(onValue(this.r('cmd'), (s) => {
      const all = (s.val() as Record<string, Record<string, string>> | null) ?? {};
      for (const [uid, list] of Object.entries(all)) {
        const slot = this.seats[uid];
        for (const [id, raw] of Object.entries(list ?? {})) {
          const key = `${uid}/${id}`;
          if (this.doneCmds.has(key)) continue;
          this.doneCmds.add(key);
          const msg = parseJson<CmdMsg>(raw);
          if (slot !== undefined && msg && this.host) this.host.applyCommand(slot, msg.c);
          void remove(this.r(`cmd/${key}`)).catch(() => undefined);
        }
      }
    }, () => undefined));
  }

  /** 접속이 끊긴 사람은 봇이 대신 (방장만) */
  private syncConnected(): void {
    const h = this.host;
    if (!h) return;
    for (const [uid, slot] of Object.entries(this.seats)) {
      if (uid === this.uid) continue;
      h.setConnected(slot, this.conn[uid] === true);
    }
  }

  private isWatchedByOthers(ringId: string): boolean {
    for (const [uid, rid] of Object.entries(this.watch)) {
      if (uid !== this.uid && rid === ringId && this.conn[uid]) return true;
    }
    return false;
  }

  private hostLoop(now: number): void {
    const h = this.host!;
    h.update();
    // 내 화면
    const id = this.view.viewRingId;
    if (id) {
      const snap = h.snapshot(id);
      if (snap && this.sentTick.get(id) !== snap.t) {
        this.sentTick.set(id, snap.t);
        this.view.frame(id, snap);
      }
    }
    // 상태
    if (this.stateDirty && now - this.lastStatePubAt >= STATE_MIN_MS) {
      this.stateDirty = false;
      this.lastStatePubAt = now;
      void set(this.r('state'), JSON.stringify(h.state)).catch(() => undefined);
    }
    // 다른 사람이 보는 판 스냅샷
    if (now - this.lastFramePubAt >= FRAME_MS) {
      this.lastFramePubAt = now;
      for (const info of h.ringInfos()) {
        if (!this.isWatchedByOthers(info.ringId)) continue;
        const snap = h.snapshot(info.ringId);
        if (!snap) continue;
        const out: CompactRingSnapshot = { ...snap };
        const st = h.statsSince(info.ringId, this.ringStatsTick.get(info.ringId) ?? -1);
        if (st && !out.s) out.s = st.stats;
        if (st) this.ringStatsTick.set(info.ringId, st.tick);
        const acks: Record<number, number> = {};
        for (const slot of info.slots) {
          const a = this.lastAct.get(slot);
          if (a !== undefined) acks[slot] = a;
        }
        const frame: RingFrameMsg = { s: out, e: this.ringEvents.get(info.ringId) ?? [], a: acks };
        this.ringEvents.set(info.ringId, []);
        void set(this.r(`rings/${info.ringId}`), JSON.stringify(frame)).catch(() => undefined);
      }
    }
    // 이어받기용 체력 · 하트비트
    if (h.state.phase === 'COMBAT' && now - this.lastHpPubAt >= 1000) {
      this.lastHpPubAt = now;
      void set(this.r('ringhp'), JSON.stringify(h.ringHp())).catch(() => undefined);
    }
    // 탭이 숨겨져 있으면 하트비트를 멈춰 다른 사람이 이어받게 한다
    if (now - this.lastBeatAt >= BEAT_MS && !document.hidden) {
      this.lastBeatAt = now;
      void update(this.r('meta'), { beat: serverTimestamp() }).catch(() => undefined);
    }
    if (h.isEnded && !this.endedSent) {
      this.endedSent = true;
      void set(this.r('state'), JSON.stringify(h.state)).catch(() => undefined);
      void update(this.r('meta'), { state: 'ended' }).catch(() => undefined);
    }
  }

  // ---------------------------------------------------------------- 참가자

  private clientLoop(now: number): void {
    // 보고 있는 판만 받는다 (방장은 누가 보는 판만 보낸다)
    const want = this.view.viewRingId;
    if (want !== (this.ringSub?.ringId ?? null)) {
      this.ringSub?.off();
      this.ringSub = null;
      if (want) {
        const off = onValue(this.r(`rings/${want}`), (s) => this.onFrame(want, s.val()), () => undefined);
        this.ringSub = { ringId: want, off };
      }
    }
    if (want !== this.watchSent && want) {
      this.watchSent = want;
      void set(this.r(`watch/${this.uid}`), want).catch(() => undefined);
    }
    this.sendInputIfNeeded(now);
    this.checkHost(now);
  }

  private onFrame(ringId: string, raw: unknown): void {
    const f = parseJson<RingFrameMsg>(raw);
    if (!f?.s) return;
    const prev = this.frames.get(ringId);
    if (prev && prev.s.t >= f.s.t) return;
    this.frames.set(ringId, f);
    // 방장이 처리한 내 행동은 다시 보내지 않는다 + 그 왕복 시간으로 입력 지연을 잰다
    const ack = f.a?.[this.mySlotId];
    if (ack !== undefined) {
      this.pendingActs = this.pendingActs.filter(([n]) => n > ack);
      const sent = this.actSentAt.get(ack);
      if (sent !== undefined) {
        const rtt = getServerNowMs() - sent;
        if (rtt > 0 && rtt < 2000) this.lagMs = this.lagMs * 0.7 + rtt * 0.3;
      }
      for (const n of [...this.actSentAt.keys()]) if (n <= ack) this.actSentAt.delete(n);
    }
    if (f.e?.length) this.view.ringEvents(ringId, f.e);
    this.view.frame(ringId, f.s);
  }

  private sendInputIfNeeded(now: number): void {
    if (now - this.lastInputSentAt < INPUT_MIN_MS) return;
    const json = JSON.stringify(inputToMsg(this.latestInput, this.pendingActs));
    if (json === this.lastInputJson && now - this.lastInputSentAt < INPUT_KEEPALIVE_MS) return;
    this.lastInputJson = json;
    this.lastInputSentAt = now;
    void set(this.r(`in/${this.uid}`), json).catch(() => undefined);
  }

  /** 방장이 사라졌으면, 남은 사람 중 슬롯이 가장 낮은 내가 이어받는다 */
  private checkHost(now: number): void {
    const m = this.meta;
    if (!m || m.state !== 'running' || this.claiming || now - this.lastMigrationCheck < 1000) return;
    this.lastMigrationCheck = now;
    // 방장이 막 바뀌었으면 새 방장의 첫 하트비트를 기다린다
    const fresh = this.hostSeen?.uid === m.host && now - this.hostSeen.at < HOST_STALE_MS + 2000;
    const hostGone = this.conn[m.host] !== true || (!fresh && m.beat !== undefined && now - m.beat > HOST_STALE_MS);
    if (!hostGone || !this.remoteState) return;
    const candidates = Object.entries(this.seats)
      .filter(([uid]) => uid !== m.host && this.conn[uid] === true)
      .sort((a, b) => a[1] - b[1]);
    if (candidates[0]?.[0] !== this.uid) return;
    this.claiming = true;
    const oldHost = m.host;
    const epoch = m.epoch;
    void runTransaction(this.r('meta'), (cur: MetaVal | null) => {
      if (!cur || cur.host !== oldHost || cur.epoch !== epoch) return undefined;
      return { ...cur, host: this.uid, epoch: epoch + 1 };
    })
      .then((res) => {
        if (res.committed && !this.left) {
          this.becomeHost(this.resumeHost());
          this.attachHostListeners();
        }
      })
      .catch(() => undefined)
      .finally(() => {
        this.claiming = false;
      });
  }

  // ---------------------------------------------------------------- 루프

  private loop(): void {
    if (this.left || this.pausedAt) return;
    const now = getServerNowMs();
    if (this.role === 'host' && this.host) {
      this.attachHostListeners();
      this.hostLoop(now);
    } else {
      this.clientLoop(now);
    }
    this.view.tick();
  }

  // ---------------------------------------------------------------- IMatchTransport

  sendCommand(cmd: ClientCommand): void {
    if (this.host) {
      this.host.applyCommand(this.mySlotId, cmd);
      return;
    }
    const msg: CmdMsg = { q: ++this.cmdSeq, c: cmd };
    void push(this.r(`cmd/${this.uid}`), JSON.stringify(msg)).catch(() => undefined);
  }

  sendInput(input: RingInput): void {
    if (this.host) {
      this.host.setInput(this.mySlotId, input);
      return;
    }
    this.latestInput = input;
    for (const a of input.actions) {
      this.pendingActs.push([++this.actSeq, a]);
      this.actSentAt.set(this.actSeq, getServerNowMs());
    }
    // 행동은 바로 보낸다 (이동만 바뀐 건 다음 주기에)
    if (input.actions.length > 0) this.lastInputSentAt = 0;
  }

  sendChat(chatId: number): void {
    if (!QUICK_CHAT_BY_ID[chatId]) return;
    const now = Date.now();
    if (now - (this.chatAt.get(this.mySlotId) ?? 0) < QUICK_CHAT_RULES.MIN_INTERVAL_MS) return;
    this.chatAt.set(this.mySlotId, now);
    void push(this.r('chat'), { uid: this.uid, slot: this.mySlotId, c: chatId, at: serverTimestamp() }).catch(() => undefined);
  }

  private onChat(v: { uid: string; slot: number; c: number; at: number } | null): void {
    if (!v || typeof v.slot !== 'number' || !QUICK_CHAT_BY_ID[v.c]) return;
    if (typeof v.at === 'number' && v.at < this.joinedAt - 2000) return; // 들어오기 전 채팅
    this.eventEm.emit({ type: 'CHAT', slotId: v.slot, chatId: v.c });
    // 방장: 사람이 말하면 봇이 가끔 대답
    const h = this.host;
    if (!h || v.slot === MATCH_RULES.ECHO_SLOT || h.state.players.find((p) => p.slotId === v.slot)?.isBot) return;
    const options = BOT_REPLIES[v.c];
    if (!options || Math.random() > 0.4) return;
    const ringId = h.ringIdOf(v.slot);
    const opp = ringId ? h.ringInfos().find((r) => r.ringId === ringId)?.slots.find((s) => s !== v.slot) : undefined;
    const bot = opp !== undefined && opp !== MATCH_RULES.ECHO_SLOT && h.state.players.find((p) => p.slotId === opp)?.isBot ? opp : undefined;
    if (bot === undefined) return;
    const reply = options[Math.floor(Math.random() * options.length)];
    if (reply === undefined) return;
    window.setTimeout(() => {
      if (!this.left && this.host) void push(this.r('chat'), { uid: this.uid, slot: bot, c: reply, at: serverTimestamp() }).catch(() => undefined);
    }, 700 + Math.random() * 900);
  }

  onMatchState(cb: (state: MatchPublicState) => void): Unsubscribe {
    return this.stateEm.on(cb);
  }
  onRingSnapshot(cb: (snap: CompactRingSnapshot) => void): Unsubscribe {
    return this.snapEm.on(cb);
  }
  onEvent(cb: (event: MatchEvent) => void): Unsubscribe {
    return this.eventEm.on(cb);
  }
  onConnectionState(cb: (state: ConnectionState) => void): Unsubscribe {
    return this.connEm.on(cb);
  }

  get spectatingRingId(): string | null {
    return this.view.spectatingRingId;
  }

  spectateRings(): SpectateRingInfo[] {
    return this.view.spectateRings();
  }

  spectate(ringId: string | null): void {
    this.view.spectate(ringId);
  }

  /** 지금 방장인가 (화면 표시용) */
  get isHost(): boolean {
    return this.role === 'host';
  }

  /** 방장이 아니면 내 이동을 화면에서 먼저 그린다 (ArenaScene 이동 예측) */
  get predictLocal(): boolean {
    return this.role === 'client';
  }

  /** 입력이 돌아오기까지 걸리는 시간: 방장 확인 왕복 + 스냅샷 간격의 절반 */
  get inputLagMs(): number {
    return this.lagMs + FRAME_MS / 2;
  }
}
