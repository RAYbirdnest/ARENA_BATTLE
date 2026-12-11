import { JobId, MATCH_RULES } from '../data/constants';
import { ArcaneArtId } from '../data/arcaneArts';
import type { CosmeticLook } from '../data/cosmetics';
import { ENGRAVINGS } from '../data/engravings';
import { RELICS } from '../data/relics';
import { JOBS, JOB_IDS } from '../data/jobs';
import { createRng, nextFloat, pickOne, RngState, shuffled } from '../domain/rng';
import {
  draftKindForRound, generateEngravingDraft, generateRelicDraft, generateScrollDraft, rollEngravingTier,
} from './draftGenerator';
import { withRecommendation } from './draftAdvisor';
import type { ClientCommand } from '../protocol/transport';
import type { RingParticipant } from './ringSimulator';

// =============================================================================
// 8인 토너먼트 매치 진행 (가이드 3장 A)
//
// 앞부분: 클라이언트 UI(PrepOverlayView)와 통신 규격이 함께 쓰는 공개 상태 타입
// 뒷부분: MatchDirector — 페이즈 진행 · 대진(영혼 잔상) · 드래프트 · 명령 처리 · 생명의 불꽃 · 탈락 순위
//
// 시간은 모두 호출하는 쪽이 넘겨주는 서버 시각(ms)을 쓴다(Date.now()를 직접 부르지 않음).
// 링 전투 자체는 RingSimulator가 돌리고, 결과만 reportRingResult로 받는다.
// =============================================================================

export type MatchPhase = 'LOBBY' | 'PREP' | 'COMBAT' | 'ROUND_RESULT' | 'ENDED';

export type DraftKind = 'ENGRAVING' | 'ARMORY' | 'MYTHIC_RELIC' | 'SCROLL';

/** 드래프트 카드 한 장 (UI는 tier를 소문자로 CSS 클래스에 씀: tier-rare · tier-gold 등) */
export interface DraftOption {
  /** 각인 · 무구 · 성물 · 스크롤 ID */
  id: string;
  name: string;
  desc: string;
  tier: string;
  /** 태그 매칭으로 나온 카드면 직업 태그 라벨 */
  tagLabel?: string;
  /** 추천 카드 (드래프트당 1장, draftAdvisor.ts) */
  recommended?: boolean;
  /** 추천 이유: "직업 전용 각인" · "지금 빌드와 시너지" 등 */
  recommendReason?: string;
}

export interface DraftOffer {
  kind: DraftKind;
  options: DraftOption[];
  /** 이 드래프트에서 이미 리롤한 횟수 */
  rerolls: number;
}

export interface TournamentPlayer {
  slotId: number;
  uid: string | null;
  name: string;
  isBot: boolean;
  jobId: JobId;
  artId: ArcaneArtId;
  /** 로비에서 해금해 온 비술 (정비 단계에서 교체 가능) */
  unlockedArts: ArcaneArtId[];
  /** 성소에서 해금한 각인 (드래프트 풀에 추가) */
  unlockedEngravings: string[];
  lifeFlame: number;
  gold: number;
  /** 리롤 주사위 (기본 2 + 로비에서 투입한 운명석) */
  fateDice: number;
  eliminated: boolean;
  /** 탈락 순위 (탈락하거나 우승하면 확정, 아니면 0) */
  placement: number;
  ready: boolean;
  engravings: string[];
  armory: string[];
  /** 정비 상점 무구 진열대 (라운드마다 새로 뽑음, 산 무구는 빠진다). RTDB는 빈 배열을 지우므로 선택 필드 */
  armoryShop?: string[];
  /** 장착 외형 (화면 표시용) */
  look?: CosmeticLook;
  mythicRelic: string | null;
  scrolls: string[];
  /** 성광 없이 스크롤을 산 횟수 */
  scrollPity: number;
  activeDraft: DraftOffer | null;
  roundWins: number;
  loseStreak: number;
  /** 접속 중인가 (봇은 항상 true) */
  connected: boolean;
  /** 직전 라운드 상대 (같은 상대 연속 매칭 회피) */
  lastOpponentSlot: number;
}

export interface Pairing {
  ringId: string;
  p1Slot: number;
  /** 영혼 잔상 상대면 -1 */
  p2Slot: number;
  isSpiritEcho: boolean;
  echoName?: string;
  echoJobId?: JobId;
  /** 라운드가 끝나면 승자 슬롯 (영혼 잔상이 이기면 -1) */
  winnerSlot?: number;
}

export interface MatchPublicState {
  matchId: string;
  phase: MatchPhase;
  round: number;
  /** 현재 페이즈가 끝나는 서버 시각(ms) */
  phaseEndsAt: number;
  /** 이번 각인 드래프트가 신화 각인 공명(전원 신화)인가 */
  isMythicResonance: boolean;
  players: TournamentPlayer[];
  pairings: Pairing[];
  /** 매치 시드 (모든 난수의 출발점) */
  seed: number;
  /** 매치 진행 난수 상태 (방장이 바뀌어도 이어서 쓰기 위해 저장) */
  rngState: number;
}

// =============================================================================
// MatchDirector
// =============================================================================

export interface PlayerSeed {
  slotId: number;
  uid: string | null;
  name: string;
  isBot: boolean;
  jobId: JobId;
  artId: ArcaneArtId;
  unlockedArts: ArcaneArtId[];
  unlockedEngravings: string[];
  /** 로비에서 투입한 운명석 (리롤 주사위에 더해짐) */
  fateStones: number;
  /** 장착 외형 (화면 표시용, 전투력과 무관) */
  look?: CosmeticLook;
}

/** 영혼 잔상(홀수 인원일 때 상대) 빌드 */
export interface SpiritEchoBuild {
  name: string;
  jobId: JobId;
  artId: ArcaneArtId;
  engravings: string[];
  armory: string[];
  mythicRelic: string | null;
  scrolls: string[];
}

export interface MatchDirectorOptions {
  matchId: string;
  seed: number;
  nowMs: number;
  players: PlayerSeed[];
  /** 영혼 잔상 빌드 공급 (Firestore spiritEchoes 등). 없으면 다른 생존자 빌드를 복제 */
  echoProvider?: (round: number) => SpiritEchoBuild | null;
}

export type CommandResult = { ok: true } | { ok: false; reason: string };

export interface DirectorUpdate {
  phaseChanged: boolean;
  /** 이번 업데이트로 시작된 링들 (전투 페이즈 진입 시) */
  startedRings: Pairing[];
  /** 이번 업데이트로 탈락한 슬롯 */
  eliminated: number[];
}

const lifeLossForRound = (round: number): number =>
  MATCH_RULES.LIFE_LOSS_BY_ROUND[Math.min(round, MATCH_RULES.LIFE_LOSS_BY_ROUND.length) - 1] ?? 30;

function scrollCostFor(p: TournamentPlayer): number {
  return p.engravings.includes('eng_e06') ? MATCH_RULES.SCROLL_DISCOUNT_GOLD : MATCH_RULES.SCROLL_COST_GOLD;
}

function scrollLuckFor(p: TournamentPlayer): number {
  const v = ENGRAVINGS.eng_e06?.params.tierLuckBonus;
  return p.engravings.includes('eng_e06') && typeof v === 'number' ? v : 0;
}

export class MatchDirector {
  readonly state: MatchPublicState;
  private rng: RngState;
  private echoBuilds = new Map<string, SpiritEchoBuild>();
  private readonly echoProvider?: (round: number) => SpiritEchoBuild | null;

  private constructor(state: MatchPublicState, echoProvider?: (round: number) => SpiritEchoBuild | null) {
    this.state = state;
    this.rng = createRng(state.rngState);
    this.echoProvider = echoProvider;
  }

  /** 새 매치 (R1 정비 단계에서 시작) */
  static create(opts: MatchDirectorOptions): MatchDirector {
    const players: TournamentPlayer[] = opts.players.map((p) => ({
      slotId: p.slotId, uid: p.uid, name: p.name, isBot: p.isBot, jobId: p.jobId, artId: p.artId,
      unlockedArts: p.unlockedArts.length > 0 ? [...p.unlockedArts] : [p.artId],
      unlockedEngravings: [...p.unlockedEngravings],
      lifeFlame: MATCH_RULES.INITIAL_LIFE_FLAME, gold: 0,
      fateDice: MATCH_RULES.BASE_FATE_DICE + Math.max(0, Math.min(MATCH_RULES.MAX_FATE_STONES, p.fateStones)),
      eliminated: false, placement: 0, ready: false,
      engravings: [], armory: [], mythicRelic: null, scrolls: [], scrollPity: 0, activeDraft: null,
      roundWins: 0, loseStreak: 0, connected: true, lastOpponentSlot: -1,
      ...(p.look ? { look: { ...p.look } } : {}),
    }));
    const state: MatchPublicState = {
      matchId: opts.matchId, phase: 'LOBBY', round: 0, phaseEndsAt: opts.nowMs, isMythicResonance: false,
      players, pairings: [], seed: opts.seed, rngState: opts.seed >>> 0,
    };
    const d = new MatchDirector(state, opts.echoProvider);
    d.startPrep(opts.nowMs);
    return d;
  }

  /** 저장된 상태로 이어서 진행 (방장 승계) */
  static resume(state: MatchPublicState, echoProvider?: (round: number) => SpiritEchoBuild | null): MatchDirector {
    return new MatchDirector(state, echoProvider);
  }

  private saveRng(): void {
    this.state.rngState = this.rng.seed;
  }

  player(slotId: number): TournamentPlayer | undefined {
    return this.state.players.find((p) => p.slotId === slotId);
  }

  alivePlayers(): TournamentPlayer[] {
    return this.state.players.filter((p) => !p.eliminated);
  }

  // ---------------------------------------------------------------- 명령

  applyCommand(slotId: number, cmd: ClientCommand, nowMs: number): CommandResult {
    const p = this.player(slotId);
    if (!p || p.eliminated) return { ok: false, reason: 'NOT_IN_MATCH' };
    if (this.state.phase !== 'PREP') return { ok: false, reason: 'NOT_PREP_PHASE' };

    let result: CommandResult;
    switch (cmd.type) {
      case 'PICK_DRAFT':
        result = this.pickDraft(p, cmd.optionIndex);
        break;
      case 'REROLL_DRAFT':
        result = this.rerollDraft(p);
        break;
      case 'BUY_SCROLL':
        result = this.buyScroll(p);
        break;
      case 'BUY_ARMORY':
        result = this.buyArmory(p, cmd.relicId);
        break;
      case 'SELECT_ART':
        if (p.engravings.includes('eng_m05')) result = { ok: false, reason: 'ART_LOCKED_BY_ENGRAVING' };
        else if (!p.unlockedArts.includes(cmd.artId)) result = { ok: false, reason: 'ART_NOT_UNLOCKED' };
        else {
          p.artId = cmd.artId;
          result = { ok: true };
        }
        break;
      case 'SET_READY':
        if (cmd.ready && p.activeDraft) result = { ok: false, reason: 'DRAFT_PENDING' };
        else {
          p.ready = cmd.ready;
          result = { ok: true };
        }
        break;
    }
    if (result.ok) this.checkFastForward(nowMs);
    this.saveRng();
    return result;
  }

  private pickDraft(p: TournamentPlayer, index: number): CommandResult {
    const draft = p.activeDraft;
    const opt = draft?.options[index];
    if (!draft || !opt) return { ok: false, reason: 'NO_SUCH_OPTION' };
    switch (draft.kind) {
      case 'ENGRAVING':
        p.engravings.push(opt.id);
        break;
      case 'ARMORY':
        this.equipArmory(p, opt.id);
        // 진열대에 같은 무구가 있으면 뺀다 (중복 구매 방지)
        if (p.armoryShop?.includes(opt.id)) p.armoryShop = p.armoryShop.filter((id) => id !== opt.id);
        break;
      case 'MYTHIC_RELIC':
        p.mythicRelic = opt.id;
        break;
      case 'SCROLL':
        p.scrolls.push(opt.id);
        break;
    }
    // 공간 도약광: 비술이 공간 도약으로 고정
    if (opt.id === 'eng_m05') p.artId = 'blink';
    p.activeDraft = null;
    return { ok: true };
  }

  private rerollDraft(p: TournamentPlayer): CommandResult {
    const draft = p.activeDraft;
    if (!draft) return { ok: false, reason: 'NO_DRAFT' };
    if (p.fateDice <= 0) return { ok: false, reason: 'NO_FATE_DICE' };
    p.fateDice--;
    const exclude = draft.options.map((o) => o.id);
    let next: DraftOffer;
    if (draft.kind === 'ENGRAVING') {
      const tier = (draft.options[0]?.tier ?? 'RARE') as 'RARE' | 'EPIC' | 'MYTHIC';
      next = generateEngravingDraft(this.rng, { jobId: p.jobId, tier, unlockedEngravings: p.unlockedEngravings, owned: p.engravings, exclude });
    } else if (draft.kind === 'SCROLL') {
      const tier = (draft.options[0]?.tier ?? 'SILVER') as 'SILVER' | 'GOLD' | 'PRISMATIC';
      next = generateScrollDraft(this.rng, p.scrollPity, 0, tier).offer;
    } else {
      next = generateRelicDraft(this.rng, draft.kind === 'ARMORY' ? 'ARMORY' : 'MYTHIC_RELIC', this.ownedRelics(p), exclude);
    }
    p.activeDraft = this.recommend(p, { ...next, rerolls: draft.rerolls + 1 });
    return { ok: true };
  }

  private buyScroll(p: TournamentPlayer): CommandResult {
    if (p.activeDraft) return { ok: false, reason: 'DRAFT_PENDING' };
    const cost = scrollCostFor(p);
    if (p.gold < cost) return { ok: false, reason: 'NOT_ENOUGH_GOLD' };
    p.gold -= cost;
    const res = generateScrollDraft(this.rng, p.scrollPity, scrollLuckFor(p));
    p.scrollPity = res.nextPity;
    p.activeDraft = this.recommend(p, res.offer);
    p.ready = false;
    return { ok: true };
  }

  private ownedRelics(p: TournamentPlayer): string[] {
    return [...p.armory, ...(p.mythicRelic ? [p.mythicRelic] : [])];
  }

  /** 무구 장착: 칸이 가득 차면 가장 먼저 얻은 무구를 바꾼다 (무구 상자 선택과 같은 규칙) */
  private equipArmory(p: TournamentPlayer, id: string): void {
    if (p.armory.length >= MATCH_RULES.MAX_ARMORY_SLOTS) p.armory.shift();
    p.armory.push(id);
  }

  /** 진열대의 무구를 바로 구매 */
  private buyArmory(p: TournamentPlayer, relicId: string): CommandResult {
    if (p.activeDraft) return { ok: false, reason: 'DRAFT_PENDING' };
    const shop = p.armoryShop ?? [];
    if (!shop.includes(relicId)) return { ok: false, reason: 'NOT_IN_SHOP' };
    if (p.armory.includes(relicId)) return { ok: false, reason: 'ALREADY_OWNED' };
    if (p.gold < MATCH_RULES.ARMORY_SHOP_COST_GOLD) return { ok: false, reason: 'NOT_ENOUGH_GOLD' };
    p.gold -= MATCH_RULES.ARMORY_SHOP_COST_GOLD;
    p.armoryShop = shop.filter((id) => id !== relicId);
    this.equipArmory(p, relicId);
    return { ok: true };
  }

  /** 살아있는 사람 플레이어가 모두 준비 완료면 남은 정비 시간을 2초로 줄임 */
  private checkFastForward(nowMs: number): void {
    const humans = this.alivePlayers().filter((p) => !p.isBot && p.connected);
    if (humans.length === 0) return;
    if (humans.every((p) => p.ready && !p.activeDraft)) {
      this.state.phaseEndsAt = Math.min(this.state.phaseEndsAt, nowMs + MATCH_RULES.FAST_FORWARD_MS);
    }
  }

  // ---------------------------------------------------------------- 페이즈 진행

  /** 주기적으로 호출. 시간이 되면 다음 페이즈로 */
  update(nowMs: number): DirectorUpdate {
    const out: DirectorUpdate = { phaseChanged: false, startedRings: [], eliminated: [] };
    const s = this.state;
    if (s.phase === 'ENDED') return out;

    if (s.phase === 'PREP' && nowMs >= s.phaseEndsAt) {
      this.finishPrep();
      out.startedRings = this.startCombat(nowMs);
      out.phaseChanged = true;
    } else if (s.phase === 'COMBAT' && (nowMs >= s.phaseEndsAt || s.pairings.every((p) => p.winnerSlot !== undefined))) {
      // 결과가 안 온 링은 시드 난수로 정리
      for (const pr of s.pairings) {
        if (pr.winnerSlot === undefined) this.applyRingResult(pr, nextFloat(this.rng) < 0.5 ? pr.p1Slot : pr.p2Slot, {});
      }
      out.eliminated = this.resolveEliminations();
      s.phase = this.alivePlayers().length <= 1 ? 'ENDED' : 'ROUND_RESULT';
      s.phaseEndsAt = nowMs + MATCH_RULES.RESULT_MS;
      if (s.phase === 'ENDED') this.finishMatch();
      out.phaseChanged = true;
    } else if (s.phase === 'ROUND_RESULT' && nowMs >= s.phaseEndsAt) {
      this.startPrep(nowMs);
      out.phaseChanged = true;
    }
    this.saveRng();
    return out;
  }

  private startPrep(nowMs: number): void {
    const s = this.state;
    s.round++;
    s.phase = 'PREP';
    s.phaseEndsAt = nowMs + (s.round === 1 ? MATCH_RULES.PREP_MS_FIRST : MATCH_RULES.PREP_MS);
    s.pairings = [];

    const kind = draftKindForRound(s.round);
    let engravingTier: { tier: 'RARE' | 'EPIC' | 'MYTHIC'; resonance: boolean } | null = null;
    if (kind === 'ENGRAVING') engravingTier = rollEngravingTier(this.rng, s.round);
    s.isMythicResonance = engravingTier?.resonance ?? false;

    for (const p of this.alivePlayers()) {
      p.gold += MATCH_RULES.ROUND_INCOME_GOLD;
      p.ready = false;
      p.armoryShop = generateRelicDraft(this.rng, 'ARMORY', this.ownedRelics(p)).options
        .slice(0, MATCH_RULES.ARMORY_SHOP_SIZE).map((o) => o.id);
      if (kind === 'ENGRAVING' && engravingTier) {
        p.activeDraft = this.recommend(p, generateEngravingDraft(this.rng, { jobId: p.jobId, tier: engravingTier.tier, unlockedEngravings: p.unlockedEngravings, owned: p.engravings }));
      } else if (kind === 'ARMORY' || kind === 'MYTHIC_RELIC') {
        p.activeDraft = this.recommend(p, generateRelicDraft(this.rng, kind, this.ownedRelics(p)));
      } else {
        p.activeDraft = null;
      }
      if (p.isBot) this.playBotPrep(p);
    }
    // 사람이 모두 탈락했으면(관전만 남음) 봇 정비를 오래 기다리지 않는다
    const hadHumans = s.players.some((p) => !p.isBot);
    if (hadHumans && !this.alivePlayers().some((p) => !p.isBot && p.connected)) {
      s.phaseEndsAt = Math.min(s.phaseEndsAt, nowMs + MATCH_RULES.SPECTATOR_PREP_MS);
    }
  }

  private recommend(p: TournamentPlayer, offer: DraftOffer): DraftOffer {
    return withRecommendation(offer, { jobId: p.jobId, engravings: p.engravings, armory: p.armory, mythicRelic: p.mythicRelic });
  }

  /** 봇 정비: 추천 카드 선택(사람에게 보이는 추천과 같은 기준), 무구 칸이 비면 진열대 구매, 골드가 남으면 스크롤 1장, 준비 완료 */
  private playBotPrep(p: TournamentPlayer): void {
    const pickBest = () => {
      const d = p.activeDraft;
      if (!d) return;
      this.pickDraft(p, Math.max(0, d.options.findIndex((o) => o.recommended)));
    };
    pickBest();
    // 무구 칸이 비어 있으면 진열대에서 추천 무구를 산다
    const shop = p.armoryShop ?? [];
    if (p.armory.length < MATCH_RULES.MAX_ARMORY_SLOTS && shop.length > 0 && p.gold >= MATCH_RULES.ARMORY_SHOP_COST_GOLD) {
      const offer = this.recommend(p, {
        kind: 'ARMORY', rerolls: 0,
        options: shop.map((id) => ({ id, name: RELICS[id]?.name ?? id, desc: RELICS[id]?.desc ?? '', tier: 'GOLD', tagLabel: '무구' })),
      });
      const pick = offer.options.find((o) => o.recommended) ?? offer.options[0];
      if (pick) this.buyArmory(p, pick.id);
    }
    if (p.gold >= scrollCostFor(p) + 100) {
      this.buyScroll(p);
      pickBest();
    }
    p.ready = true;
  }

  /** 정비 종료: 고르지 않은 드래프트는 자동 선택 */
  private finishPrep(): void {
    for (const p of this.alivePlayers()) {
      if (p.activeDraft) this.pickDraft(p, Math.floor(nextFloat(this.rng) * p.activeDraft.options.length));
      p.ready = false;
    }
  }

  /** 대진 편성 (직전 상대는 되도록 피함), 홀수면 마지막 1명은 영혼 잔상 */
  private startCombat(nowMs: number): Pairing[] {
    const s = this.state;
    s.phase = 'COMBAT';
    s.phaseEndsAt = nowMs + MATCH_RULES.COMBAT_MAX_MS;

    const order = shuffled(this.rng, this.alivePlayers());
    const pairings: Pairing[] = [];
    const used = new Set<number>();
    let ringIndex = 0;
    for (const p of order) {
      if (used.has(p.slotId)) continue;
      used.add(p.slotId);
      const candidates = order.filter((q) => !used.has(q.slotId));
      const opp = candidates.find((q) => q.slotId !== p.lastOpponentSlot) ?? candidates[0];
      const ringId = `${s.matchId}-r${s.round}-${ringIndex++}`;
      if (opp) {
        used.add(opp.slotId);
        p.lastOpponentSlot = opp.slotId;
        opp.lastOpponentSlot = p.slotId;
        pairings.push({ ringId, p1Slot: p.slotId, p2Slot: opp.slotId, isSpiritEcho: false });
      } else {
        const echo = this.pickEcho(p);
        this.echoBuilds.set(ringId, echo);
        pairings.push({ ringId, p1Slot: p.slotId, p2Slot: -1, isSpiritEcho: true, echoName: echo.name, echoJobId: echo.jobId });
      }
    }
    s.pairings = pairings;
    return pairings;
  }

  private pickEcho(forPlayer: TournamentPlayer): SpiritEchoBuild {
    const fromProvider = this.echoProvider?.(this.state.round);
    if (fromProvider) return fromProvider;
    const others = this.alivePlayers().filter((p) => p.slotId !== forPlayer.slotId);
    const src = pickOne(this.rng, others);
    if (src) {
      return { name: `${src.name}의 잔상`, jobId: src.jobId, artId: src.artId, engravings: [...src.engravings], armory: [...src.armory], mythicRelic: src.mythicRelic, scrolls: [...src.scrolls] };
    }
    const jobId = pickOne(this.rng, JOB_IDS.filter((j) => JOBS[j].tier === 'BASE')) ?? 'vanguard';
    return { name: '영혼 잔상', jobId, artId: 'blink', engravings: [], armory: [], mythicRelic: null, scrolls: [] };
  }

  /** 링 시뮬레이터에 넣을 두 참가자 (영혼 잔상은 ECHO_SLOT) */
  buildRingParticipants(pairing: Pairing): [RingParticipant, RingParticipant] {
    const toParticipant = (p: TournamentPlayer): RingParticipant => ({
      slotId: p.slotId, jobId: p.jobId, artId: p.artId, isBot: p.isBot || !p.connected,
      engravings: p.engravings, armory: p.armory, mythicRelic: p.mythicRelic, scrolls: p.scrolls,
    });
    const p1 = this.player(pairing.p1Slot);
    if (!p1) throw new Error(`NO_PLAYER:${pairing.p1Slot}`);
    if (pairing.isSpiritEcho) {
      const echo = this.echoBuilds.get(pairing.ringId) ?? this.pickEcho(p1);
      return [toParticipant(p1), {
        slotId: MATCH_RULES.ECHO_SLOT, jobId: echo.jobId, artId: echo.artId, isBot: true,
        engravings: echo.engravings, armory: echo.armory, mythicRelic: echo.mythicRelic, scrolls: echo.scrolls,
      }];
    }
    const p2 = this.player(pairing.p2Slot);
    if (!p2) throw new Error(`NO_PLAYER:${pairing.p2Slot}`);
    return [toParticipant(p1), toParticipant(p2)];
  }

  /**
   * 링 결과 보고. winnerSlot은 플레이어 슬롯 또는 영혼 잔상 승리면 ECHO_SLOT(-1도 허용).
   * goldEarned: 링에서 번 골드(마나의 샘 · 마력 수확자) 슬롯별
   */
  reportRingResult(ringId: string, winnerSlot: number, goldEarned: Record<number, number> = {}): boolean {
    if (this.state.phase !== 'COMBAT') return false;
    const pr = this.state.pairings.find((p) => p.ringId === ringId);
    if (!pr || pr.winnerSlot !== undefined) return false;
    this.applyRingResult(pr, winnerSlot, goldEarned);
    this.saveRng();
    return true;
  }

  private applyRingResult(pr: Pairing, winnerSlot: number, goldEarned: Record<number, number>): void {
    const echoWon = pr.isSpiritEcho && (winnerSlot === MATCH_RULES.ECHO_SLOT || winnerSlot === -1);
    pr.winnerSlot = echoWon ? -1 : winnerSlot;
    const slots = pr.isSpiritEcho ? [pr.p1Slot] : [pr.p1Slot, pr.p2Slot];
    for (const slot of slots) {
      const p = this.player(slot);
      if (!p) continue;
      p.gold += Math.max(0, Math.floor(goldEarned[slot] ?? 0));
      if (slot === pr.winnerSlot) {
        p.roundWins++;
        p.loseStreak = 0;
        p.gold += MATCH_RULES.ROUND_WIN_GOLD;
      } else {
        p.lifeFlame -= lifeLossForRound(this.state.round);
        p.loseStreak++;
        if (p.loseStreak >= MATCH_RULES.LOSE_STREAK_BONUS_FROM) {
          p.gold += MATCH_RULES.LOSE_STREAK_BONUS_GOLD;
          p.fateDice++;
        }
      }
    }
  }

  /** 생명의 불꽃 0 이하 탈락 처리. 같은 라운드 탈락자는 남은 불꽃이 적은 쪽이 낮은 순위 */
  private resolveEliminations(): number[] {
    const alive = this.alivePlayers();
    const out = alive.filter((p) => p.lifeFlame <= 0).sort((a, b) => a.lifeFlame - b.lifeFlame || a.roundWins - b.roundWins);
    let placement = alive.length;
    for (const p of out) {
      p.eliminated = true;
      p.placement = placement--;
      p.activeDraft = null;
    }
    // 전원이 동시에 탈락하면 마지막 순위를 가장 잘 버틴 사람에게 1위로
    if (alive.length > 0 && out.length === alive.length) {
      const best = out[out.length - 1];
      if (best) {
        best.eliminated = false;
        best.placement = 0;
        out.pop();
      }
    }
    return out.map((p) => p.slotId);
  }

  private finishMatch(): void {
    const winner = this.alivePlayers()[0];
    if (winner) winner.placement = 1;
    this.state.phase = 'ENDED';
  }

  /** 접속 끊김 · 재접속 (끊긴 사람은 봇이 대신 조종) */
  setConnected(slotId: number, connected: boolean): void {
    const p = this.player(slotId);
    if (p) p.connected = connected;
  }
}
