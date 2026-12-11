// =============================================================================
// TournamentView — 8인 토너먼트를 '내 화면' 쪽에서 보는 부분 (로컬 · 온라인 공용)
//
// 매치 상태 · 전투 명단 · 링 스냅샷을 받아서 화면(main.ts · ArenaScene)이 듣는 이벤트로 바꾼다:
//   상태가 바뀌면 PHASE · ELIMINATED · MATCH_END, 명단이 오면 내 판 RING_START,
//   내 판이 끝나거나 탈락하면 다른 판으로 자동 관전(SPECTATE).
// 상태를 어디서 받는지(내 브라우저의 MatchHost인지, RTDB인지)는 상관하지 않는다.
// =============================================================================

import { MATCH_RULES } from '@augmentia/shared/data/constants';
import type { CompactRingSnapshot, RingEvent } from '@augmentia/shared/domain/ringState';
import type { CombatRoster, RingInfo } from '@augmentia/shared/match/MatchHost';
import type { MatchEvent, RingAssignment, SpectateRingInfo } from '@augmentia/shared/protocol/transport';
import type { MatchPublicState } from '@augmentia/shared/simulation/matchDirector';

/** 내 판이 끝나고 다른 판 관전으로 넘어가기까지 (승패 연출을 볼 시간) */
const AUTO_SPECTATE_AFTER_MY_RING_MS = 3000;
/** 관전하던 판이 끝나고 다음 판으로 넘어가기까지 */
const AUTO_SPECTATE_NEXT_MS = 2500;
/** 정비 · 결과 단계 타이머 표시용으로 상태를 다시 보내는 간격 */
const STATE_REEMIT_MS = 250;

export interface ViewSink {
  state(s: MatchPublicState): void;
  event(e: MatchEvent): void;
  snap(s: CompactRingSnapshot): void;
}

export interface ViewSource {
  /** 그 판의 가장 최근 스냅샷 (아직 없으면 null). withStats: 가능하면 스탯을 바로 */
  snapshot(ringId: string, withStats: boolean): CompactRingSnapshot | null;
  now(): number;
}

export class TournamentView {
  private state: MatchPublicState | null = null;
  private roster: CombatRoster | null = null;
  private myRingId: string | null = null;
  private startedRingId: string | null = null;
  private spectateId: string | null = null;
  private autoSpectateAt = 0;
  private resultSent = false;
  private lastStateEmit = 0;
  private endedRings = new Set<string>();

  constructor(
    readonly mySlot: number,
    private readonly sink: ViewSink,
    private readonly src: ViewSource,
  ) {}

  /** 지금 화면에 보이는 판 (내 판 또는 관전 중인 판). 온라인 참가자는 이 판만 받는다 */
  get viewRingId(): string | null {
    return this.spectateId ?? this.myRingId;
  }

  get spectatingRingId(): string | null {
    return this.spectateId;
  }

  get resultDelivered(): boolean {
    return this.resultSent;
  }

  get currentState(): MatchPublicState | null {
    return this.state;
  }

  // ---------------------------------------------------------------- 입력

  /** 매치 상태가 바뀜. 넘긴 객체는 바로 복사해 둔다 (방장 쪽 원본은 계속 바뀌므로 비교하려면 복사본이 필요) */
  setState(source: MatchPublicState): void {
    const prev = this.state;
    const next = structuredClone(source);
    this.state = next;
    const phaseChanged = !prev || prev.phase !== next.phase || prev.round !== next.round;
    if (phaseChanged && next.phase === 'PREP') this.resetRound();
    this.sink.state(structuredClone(next));
    this.lastStateEmit = this.src.now();
    if (phaseChanged) this.sink.event({ type: 'PHASE', phase: next.phase, round: next.round });
    for (const p of next.players) {
      const was = prev?.players.find((x) => x.slotId === p.slotId);
      if (p.eliminated && was && !was.eliminated) this.sink.event({ type: 'ELIMINATED', slotId: p.slotId, placement: p.placement });
    }
    // 판 결과 (자동 관전 판단)
    if (next.phase === 'COMBAT' || next.phase === 'ROUND_RESULT') {
      for (const pr of next.pairings) {
        if (pr.winnerSlot === undefined || this.endedRings.has(pr.ringId)) continue;
        this.endedRings.add(pr.ringId);
        this.onRingEnded(pr.ringId);
      }
    }
    // 내 순위: 탈락하거나 대회가 끝나면 한 번
    const me = next.players.find((p) => p.slotId === this.mySlot);
    const over = next.phase === 'ENDED';
    if (me && !this.resultSent && (me.eliminated || over)) {
      this.resultSent = true;
      this.sink.event({ type: 'MATCH_END', placement: me.placement || 1, roundWins: me.roundWins, canSpectate: !over });
    }
    if (this.roster && !this.startedRingId) this.maybeStartMine();
  }

  setRoster(roster: CombatRoster | null): void {
    if (!roster) return;
    if (this.roster && this.roster.round === roster.round && this.roster.startAt === roster.startAt) return;
    this.roster = roster;
    this.maybeStartMine();
  }

  /** 그 판에서 일어난 일 (보고 있는 판이면 화면으로) */
  ringEvents(ringId: string, events: readonly RingEvent[]): void {
    if (ringId !== this.viewRingId) return;
    const spectate = ringId !== this.myRingId;
    for (const event of events) this.sink.event(spectate ? { type: 'RING', event, spectate: true } : { type: 'RING', event });
  }

  /** 그 판의 새 스냅샷이 왔다 */
  frame(ringId: string, snap?: CompactRingSnapshot | null): void {
    if (ringId !== this.viewRingId) return;
    const s = snap ?? this.src.snapshot(ringId, false);
    if (s) this.sink.snap(s);
  }

  /** 자주 부른다: 자동 관전 · 타이머 표시 */
  tick(): void {
    const now = this.src.now();
    if (this.state && now - this.lastStateEmit >= STATE_REEMIT_MS) {
      this.lastStateEmit = now;
      this.sink.state(structuredClone(this.state));
    }
    if (this.autoSpectateAt && now >= this.autoSpectateAt) {
      this.autoSpectateAt = 0;
      const phase = this.state?.phase;
      if (phase !== 'COMBAT' && phase !== 'ROUND_RESULT') return;
      const viewing = this.viewRingId;
      if (viewing && !this.endedRings.has(viewing)) return;
      const live = this.roster?.rings.find((r) => !this.endedRings.has(r.ringId) && r.ringId !== this.myRingId && r.ringId !== this.spectateId);
      if (live) this.setView(live.ringId);
    }
  }

  // ---------------------------------------------------------------- 관전

  spectateRings(): SpectateRingInfo[] {
    const rings = this.roster?.rings ?? [];
    return rings
      .filter((r) => r.ringId !== this.myRingId)
      .map((r) => ({ ringId: r.ringId, slots: r.slots, names: r.names, winnerSlot: this.winnerOf(r.ringId) }));
  }

  spectate(ringId: string | null): void {
    // 내 판이 진행 중이면 관전 불가
    if (this.myRingId && !this.endedRings.has(this.myRingId)) return;
    this.autoSpectateAt = 0;
    this.setView(ringId);
  }

  // ---------------------------------------------------------------- 내부

  private winnerOf(ringId: string): number {
    const pr = this.state?.pairings.find((p) => p.ringId === ringId);
    if (!pr || pr.winnerSlot === undefined) return -1;
    return pr.winnerSlot === -1 ? MATCH_RULES.ECHO_SLOT : pr.winnerSlot;
  }

  private resetRound(): void {
    this.roster = null;
    this.myRingId = null;
    this.startedRingId = null;
    this.autoSpectateAt = 0;
    this.endedRings.clear();
    if (this.spectateId !== null) {
      this.spectateId = null;
      this.sink.event({ type: 'SPECTATE', ring: null });
    }
  }

  /** 명단에 내 판이 있으면 RING_START, 없으면(탈락) 곧 관전 */
  private maybeStartMine(): void {
    const roster = this.roster;
    if (!roster || this.state?.phase !== 'COMBAT' || this.state.round !== roster.round) return;
    const mine = roster.rings.find((r) => r.slots.includes(this.mySlot));
    if (!mine) {
      if (!this.spectateId && !this.autoSpectateAt) this.autoSpectateAt = this.src.now() + 300;
      return;
    }
    if (this.startedRingId === mine.ringId) return;
    this.startedRingId = mine.ringId;
    this.myRingId = mine.ringId;
    this.sink.event({ type: 'RING_START', ring: this.assignment(mine) });
    const snap = this.src.snapshot(mine.ringId, true);
    if (snap) this.sink.snap(snap);
  }

  private assignment(r: RingInfo): RingAssignment {
    const countdownMs = Math.max(0, (this.roster?.startAt ?? 0) - this.src.now());
    return {
      ringId: r.ringId, round: r.round, arenaId: r.arenaId, slots: r.slots, vsAi: true, names: r.names, looks: r.looks,
      ...(countdownMs > 0 ? { countdownMs } : {}),
    };
  }

  private onRingEnded(ringId: string): void {
    const now = this.src.now();
    if (ringId === this.myRingId && !this.spectateId) this.autoSpectateAt = now + AUTO_SPECTATE_AFTER_MY_RING_MS;
    else if (ringId === this.spectateId) this.autoSpectateAt = now + AUTO_SPECTATE_NEXT_MS;
  }

  /** 관전 대상 바꾸기: 화면에 알리고 그 판 스냅샷을 바로 보낸다 */
  private setView(ringId: string | null): void {
    const r = ringId ? this.roster?.rings.find((x) => x.ringId === ringId) : undefined;
    const next = r ? r.ringId : null;
    if (next === this.spectateId) return;
    if (next === null && !this.myRingId) return; // 돌아갈 내 판이 없음
    this.spectateId = next;
    this.sink.event({ type: 'SPECTATE', ring: r ? this.assignment(r) : null });
    const id = this.viewRingId;
    const snap = id ? this.src.snapshot(id, true) : null;
    if (snap) this.sink.snap(snap);
  }
}
