// =============================================================================
// ArenaScene — CompactRingSnapshot을 받아 결계 전투를 그린다 (Phaser 3)
//
// - 도트 이미지가 아직 없어서 도형으로 그린다 (직업 색표: rendering/AssetManifest.ts)
// - 스냅샷은 20Hz로 오고, 화면은 두 스냅샷 사이를 보간해 매끄럽게 움직인다
// - 수풀 · 은신은 클라이언트에서 가린다 (서버는 위치를 다 보내므로 "보이는 것"만 그림)
// - 화면 크기에 맞춰 결계 전체가 보이도록 카메라 배율을 정한다
// =============================================================================

import Phaser from 'phaser';
import { JobId, MATCH_RULES, SIM } from '@augmentia/shared/data/constants';
import { ARENAS, ArenaDef, ArenaId } from '@augmentia/shared/data/arenas';
import { JOBS } from '@augmentia/shared/data/jobs';
import { ACTION_CODE, CompactRingSnapshot, JOB_CODE, readCompactStats, readCompactUnit, ReadStats } from '@augmentia/shared/domain/ringState';
import { decodeEntities } from '@augmentia/shared/domain/ringEntities';
import { STATUS_FLAG } from '@augmentia/shared/domain/statusEffects';
import { IMatchTransport, MatchEvent, RingAssignment, Unsubscribe } from '@augmentia/shared/protocol/transport';
import { MatchPublicState } from '@augmentia/shared/simulation/matchDirector';
import { InputController } from '../input/InputController';
import { canSeePoint, canSeeUnit, fogLiftedAt, inRevealZone, RevealZone, Viewer, visionPolygon, visionProfileFor } from '@augmentia/shared/simulation/vision';
import { cameraTaus, settings, zoomFactor } from '../settings';
import { hexToInt, JOB_PALETTES } from './rendering/AssetManifest';
import { QUICK_CHAT_BY_ID, QUICK_CHAT_RULES } from '@augmentia/shared/data/quickChat';
import { AURA_COLORS, CLOAK_STYLES, CloakStyle, emblemIcon, titleName, WEAPON_STYLES } from './rendering/cosmeticLooks';

/** 무지개 색 (성광 오라 · 오로라 망토) */
const rainbow = (time: number, speed: number, s = 0.55, v = 1) =>
  (Phaser.Display.Color.HSVToRGB(((time / speed) % 360) / 360, s, v) as Phaser.Types.Display.ColorObject).color;

export interface ArenaHooks {
  onHudUpdate?: (snap: CompactRingSnapshot, mySlotId: number) => void;
  onMatchStateUpdate?: (state: MatchPublicState, mySlotId: number) => void;
  onEvent?: (event: MatchEvent, mySlotId: number) => void;
  /** 선수를 탭(모바일) · 클릭(관전 중)했을 때 — 스탯 창 열기 */
  onUnitTap?: (slot: number) => void;
}

/** 스탯 창 한 칸 (지금 보는 링의 선수 한 명) */
export interface UnitStatsView {
  slot: number;
  name: string;
  jobId: JobId;
  /** 한 번도 못 봤으면 null */
  stats: ReadStats | null;
  /** 지금 보이는가 (아니면 마지막으로 본 값) */
  live: boolean;
  /** 마지막으로 본 뒤 지난 시간(초) */
  ageSec: number;
  /** 내 캐릭터 (관전 중엔 1번 선수) */
  mine: boolean;
}

export interface AttachOptions {
  transport: IMatchTransport;
  inputCtrl: InputController;
  hooks?: ArenaHooks;
}

const JOB_BY_CODE: Record<number, JobId> = Object.fromEntries(
  Object.entries(JOB_CODE).map(([job, code]) => [code, job as JobId])
);

/** 화면에 띄울 상태이상 (앞쪽일수록 우선) */
const STATUS_LABELS: [number, string, string][] = [
  [STATUS_FLAG.STUN, '기절', '#feca57'],
  [STATUS_FLAG.FEAR, '공포', '#a55eea'],
  [STATUS_FLAG.AIRBORNE, '에어본', '#70a1ff'],
  [STATUS_FLAG.ROOT, '속박', '#2ed573'],
  [STATUS_FLAG.SILENCE, '침묵', '#a4b0be'],
  [STATUS_FLAG.INVULNERABLE, '무적', '#ffffff'],
  [STATUS_FLAG.UNSTOPPABLE, '저지불가', '#ffa502'],
  [STATUS_FLAG.UNDYING, '불사', '#ff6b81'],
  [STATUS_FLAG.SLOW, '둔화', '#7bed9f'],
  [STATUS_FLAG.WEAKEN, '약화', '#ced6e0'],
  [STATUS_FLAG.HASTE, '가속', '#70a1ff'],
];

const MY_COLOR = 0x70a1ff;
const ENEMY_COLOR = 0xff4757;
const SNAPSHOT_MS = 1000 / SIM.TICK_RATE;

interface UnitFx {
  flashUntil: number;
  swingUntil: number;
  castUntil: number;
  trail: { x: number; y: number; at: number }[];
}

export class ArenaScene extends Phaser.Scene {
  private ready = false;
  private opts: AttachOptions | null = null;
  private subs: Unsubscribe[] = [];

  private arena: ArenaDef = ARENAS.sanctuary_courtyard;
  private ring: RingAssignment | null = null;
  private prev: CompactRingSnapshot | null = null;
  private curr: CompactRingSnapshot | null = null;
  private currAt = 0;
  /** 스냅샷이 오는 간격 (로컬 50ms, 온라인 참가자 약 100ms) — 이 시간에 걸쳐 앞 모습에서 지금 모습으로 옮긴다 */
  private snapIntervalMs = SNAPSHOT_MS;
  /**
   * 온라인 참가자 이동 예측: 내 입력이 방장을 거쳐 돌아오는 동안(0.1~0.3초) 캐릭터가 늦게 움직여 보이므로
   * '서버가 보낸 위치 + 지금 누르는 방향 × 속도 × 지연'에 부드럽게 맞춰 내 캐릭터를 먼저 그린다.
   * 화면에만 쓰는 값이고 실제 위치 · 판정은 방장(서버)이 정한다.
   */
  private pred: { x: number; y: number } | null = null;
  private predAt = 0;
  private fx = new Map<number, UnitFx>();
  private lastWinnerShown = -2;

  private bgG!: Phaser.GameObjects.Graphics;
  private dynG!: Phaser.GameObjects.Graphics;
  private unitG!: Phaser.GameObjects.Graphics;
  private fgG!: Phaser.GameObjects.Graphics;
  private uiG!: Phaser.GameObjects.Graphics;
  private labels = new Map<number, { name: Phaser.GameObjects.Text; status: Phaser.GameObjects.Text; title: Phaser.GameObjects.Text | null }>();
  private bannerEl: HTMLDivElement;
  private bannerTimer = 0;
  private pointerWorld: { x: number; y: number } | null = null;
  /** 카메라가 따라가는 지점 · 배율 (부드럽게 보간) */
  private camTarget = { x: 0, y: 0, zoom: 1 };
  /** 바라보는 쪽으로 미리 보여 주는 거리 (천천히 따라가서 마우스를 휘둘러도 화면이 흔들리지 않게) */
  private camLook = { x: 0, y: 0 };
  /** 마지막 입력이 마우스였나 (마우스면 마우스 쪽을, 터치면 적 · 이동 방향을 바라본다) */
  private mouseMode = false;

  // 시야 (전장의 안개)
  private fogRT!: Phaser.GameObjects.RenderTexture;
  private fogShape!: Phaser.GameObjects.Graphics;
  private fogHalf = 0;
  /** 이번 프레임의 내 시선 방향 (라디안) */
  private lookRad = 0;
  /** 안개를 켜는가 (전투 중 · 살아 있을 때) */
  private fogOn = false;
  /** 적을 마지막으로 본 곳 (안개에 흐린 표시) */
  private lastSeenEnemy: { x: number; y: number; at: number } | null = null;
  /** 이번 라운드에 '자기장 시작 · 안개 걷힘' 알림을 띄웠나 */
  private fogLiftAnnounced = false;

  // 관전
  /** 다른 링을 보는 중 (안개 없음 · 입력 없음 · 두 선수 모두 표시) */
  private spectating = false;
  /** 이번 라운드 내 링 (관전에서 돌아올 때) */
  private myRing: RingAssignment | null = null;
  /** 승패 배너를 띄운 링 (관전하다 돌아와도 다시 띄우지 않게) */
  private winnerShown = new Set<string>();
  /** 스탯: 슬롯 → 마지막으로 본 값 (상대는 보일 때만 갱신) */
  private statsSeen = new Map<number, { cs: number[]; tick: number }>();

  /** 빠른 채팅 말풍선 (슬롯 → 글자 · 사라질 시각) */
  private bubbles = new Map<number, { t: Phaser.GameObjects.Text; until: number }>();
  /** 이번 프레임에 그린 선수 위치 · 이름표 높이 (말풍선 자리) */
  private drawnAt = new Map<number, { x: number; y: number }>();

  // 전투 시작 카운트다운 (3-2-1)
  private countdownEndAt = 0;
  private countdownShown = 0;
  private countdownSub = '';

  constructor() {
    super('arena');
    this.bannerEl = document.createElement('div');
    this.bannerEl.id = 'ring-banner';
    document.body.appendChild(this.bannerEl);
  }

  // ---------------------------------------------------------------- 연결

  attachTransport(opts: AttachOptions): void {
    this.detachTransport();
    this.opts = opts;
    this.prev = null;
    this.curr = null;
    this.ring = null;
    this.fx.clear();
    this.lastWinnerShown = -2;
    this.spectating = false;
    this.myRing = null;
    this.winnerShown.clear();
    this.statsSeen.clear();
    const t = opts.transport;
    this.subs.push(
      t.onRingSnapshot((snap) => this.onSnapshot(snap)),
      t.onEvent((e) => this.onMatchEvent(e)),
      t.onMatchState((s) => opts.hooks?.onMatchStateUpdate?.(s, t.mySlotId)),
    );
    opts.inputCtrl.setWorldBridge({
      clientToWorld: (cx, cy) => this.clientToWorld(cx, cy),
      myPosition: () => this.unitPos(t.mySlotId),
      enemyPosition: () => {
        const opp = this.opponentSlot();
        return opp === null || !this.isVisible(opp) ? null : this.unitPos(opp);
      },
    });
    if (this.ready) this.clearLabels();
  }

  detachTransport(): void {
    for (const off of this.subs) off();
    this.subs = [];
    this.opts?.inputCtrl.setEnabled(false);
    this.opts = null;
    this.ring = null;
    this.prev = null;
    this.curr = null;
    if (this.ready) this.clearLabels();
    this.hideBanner();
  }

  private get mySlot(): number {
    return this.opts?.transport.mySlotId ?? -1;
  }

  /** 화면 기준 슬롯 (색 · 체력바): 평소엔 나, 관전 중엔 그 링의 1번 선수 */
  private get viewSlot(): number {
    return this.spectating ? this.ring?.slots[0] ?? -1 : this.mySlot;
  }

  get isSpectating(): boolean {
    return this.spectating;
  }

  /** 스탯 창용: 지금 보는 링의 두 선수 (내 링이면 나 먼저). 전투 화면이 아니면 null */
  statsView(): UnitStatsView[] | null {
    const ring = this.ring;
    const snap = this.curr;
    if (!ring || !snap) return null;
    const order = !this.spectating && ring.slots[1] === this.mySlot ? [ring.slots[1], ring.slots[0]] : [...ring.slots];
    return order.map((slot) => {
      const seen = this.statsSeen.get(slot);
      const u = readCompactUnit(snap.u[slot]);
      return {
        slot,
        name: ring.names?.[slot] ?? (slot === MATCH_RULES.ECHO_SLOT ? '영혼 잔상' : `플레이어 ${slot}`),
        jobId: JOB_BY_CODE[u.jobCode] ?? 'vanguard',
        stats: seen ? readCompactStats(seen.cs) : null,
        live: this.isVisible(slot),
        ageSec: seen ? Math.max(0, (snap.t - seen.tick) / SIM.TICK_RATE) : 0,
        mine: slot === this.viewSlot,
      };
    });
  }

  /** 전투 시작 카운트다운 중인가 (이 동안 입력을 받지 않음) */
  get inCountdown(): boolean {
    return this.countdownEndAt > 0 && performance.now() < this.countdownEndAt;
  }

  private startCountdown(ms: number | undefined, sub: string): boolean {
    this.countdownShown = 0;
    this.countdownSub = sub;
    this.countdownEndAt = ms && ms > 0 ? performance.now() + ms : 0;
    return this.countdownEndAt > 0;
  }

  /** 3 → 2 → 1 → 싸움 시작! (배너 재사용) */
  private updateCountdown(): void {
    if (!this.countdownEndAt) return;
    const left = this.countdownEndAt - performance.now();
    if (left > 0) {
      const n = Math.ceil(left / 1000);
      if (n !== this.countdownShown) {
        this.countdownShown = n;
        this.showBanner(String(n), '#ffffff', this.countdownSub, 1100);
      }
      return;
    }
    this.countdownEndAt = 0;
    this.countdownShown = 0;
    this.showBanner('싸움 시작!', '#feca57', '', 700);
  }

  /** 화면 가운데 알림 (대회 종료 등) */
  announce(title: string, color: string, sub: string, ms: number): void {
    if (this.ready) this.showBanner(title, color, sub, ms);
  }

  private opponentSlot(): number | null {
    const slots = this.ring?.slots;
    if (!slots) return null;
    return slots[0] === this.mySlot ? slots[1] : slots[0];
  }

  // ---------------------------------------------------------------- Phaser 수명

  create(): void {
    this.cameras.main.setBackgroundColor('#0b0c12');
    this.bgG = this.add.graphics().setDepth(0);
    this.dynG = this.add.graphics().setDepth(10);
    this.unitG = this.add.graphics().setDepth(20);
    this.fgG = this.add.graphics().setDepth(30);
    this.uiG = this.add.graphics().setDepth(40);
    // 안개: 결계 전체를 덮는 어두운 판에서 시야 다각형만 지운다 (지형은 흐리게 보이고, 적 · 투사체는 숨김)
    this.fogHalf = SIM.ARENA_RADIUS_PX + 160;
    this.fogRT = this.add.renderTexture(0, 0, this.fogHalf * 2, this.fogHalf * 2).setOrigin(0.5).setDepth(35).setVisible(false);
    this.fogShape = this.make.graphics({ x: 0, y: 0 }, false);
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      this.mouseMode = !p.wasTouch;
    });
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      this.mouseMode = !p.wasTouch;
      // 선수 탭 → 스탯 창 (PC 전투 중 왼쪽 클릭은 평타라 관전 중에만)
      if (p.wasTouch || this.spectating) {
        const slot = this.unitAt(p.worldX, p.worldY);
        if (slot !== null) this.opts?.hooks?.onUnitTap?.(slot);
      }
    });
    this.scale.on('resize', () => this.fitCamera(true));
    this.fitCamera(true);
    this.drawArena();
    this.ready = true;
  }

  /** 카메라: 내 캐릭터를 중심으로 바라보는 쪽을 조금 더 보여 준다 (상대 위치로 카메라가 움직이면 위치가 새므로) */
  private desiredView(): { x: number; y: number; zoom: number } {
    const w = this.scale.width;
    const h = this.scale.height;
    const portrait = h > w;
    // 모바일 세로 화면은 아래쪽 조작 버튼 자리를 남긴다
    const usableH = portrait ? h * 0.7 : h;
    const short = Math.min(w, usableH);
    const fullDiameter = this.arena.radiusPx * 2 + 70;
    if (this.spectating) return this.spectateView(w, h, portrait, usableH, short, fullDiameter);
    const me = this.curr ? this.unitPos(this.mySlot) : null;
    if (!me) return { x: 0, y: portrait ? (h - usableH) / 2 / (short / fullDiameter) : 0, zoom: short / fullDiameter };
    // 화면 짧은 변에 담을 월드 지름 (필드 전체를 담지 않고 가깝게. 세로 화면은 더 가깝게)
    const diameter = (portrait ? 540 : 640) * zoomFactor(settings.get());
    const zoom = short / diameter;
    const focus = { x: me.x + this.camLook.x, y: me.y + this.camLook.y };
    // 결계 밖이 너무 많이 보이지 않게 중심을 안쪽으로 당김
    const maxOff = Math.max(0, this.arena.radiusPx + 35 - diameter / 2);
    const len = Math.hypot(focus.x, focus.y);
    const k = len > maxOff ? maxOff / len : 1;
    return { x: focus.x * k, y: focus.y * k + (portrait ? (h - usableH) / 2 / zoom : 0), zoom };
  }

  /** 관전 카메라: 두 선수의 가운데를 보고, 둘 다 들어오게 배율을 맞춘다 */
  private spectateView(w: number, h: number, portrait: boolean, usableH: number, short: number, fullDiameter: number): { x: number; y: number; zoom: number } {
    const pts = (this.ring?.slots ?? []).map((s) => this.unitPos(s)).filter((p): p is { x: number; y: number } => p !== null);
    const base = (portrait ? 540 : 640) * zoomFactor(settings.get());
    let cx = 0;
    let cy = 0;
    let diameter = fullDiameter;
    if (pts.length > 0) {
      cx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
      cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
      const span = pts.length === 2 ? Math.hypot(pts[0]!.x - pts[1]!.x, pts[0]!.y - pts[1]!.y) : 0;
      diameter = Phaser.Math.Clamp(span + 240, base, fullDiameter);
    }
    const zoom = short / diameter;
    const maxOff = Math.max(0, this.arena.radiusPx + 35 - diameter / 2);
    const len = Math.hypot(cx, cy);
    const k = len > maxOff ? maxOff / Math.max(1, len) : 1;
    void w;
    return { x: cx * k, y: cy * k + (portrait ? (h - usableH) / 2 / zoom : 0), zoom };
  }

  /**
   * 화면 흔들림(멀미) 줄이기: 프레임 속도와 상관없이 시간 기준으로 천천히 따라간다.
   *  - 미리 보기 거리는 작게(가로 60px · 세로 35px), 마우스가 캐릭터에서 멀 때만, 0.8초에 걸쳐 바뀜
   *  - 위치는 0.3초, 배율은 0.6초에 걸쳐 따라감
   */
  private fitCamera(snap = true): void {
    const cam = this.cameras.main;
    const dt = Math.min(0.1, this.game.loop.delta / 1000);
    const ease = (tau: number) => (snap ? 1 : 1 - Math.exp(-dt / tau));
    const portrait = this.scale.height > this.scale.width;
    const me = this.curr ? this.unitPos(this.mySlot) : null;
    let strength = 0;
    const opt = settings.get();
    const taus = cameraTaus(opt);
    if (me && this.fogOn && opt.cameraLookAhead) {
      if (this.mouseMode && this.pointerWorld) {
        const d = Math.hypot(this.pointerWorld.x - me.x, this.pointerWorld.y - me.y);
        strength = Phaser.Math.Clamp((d - 120) / 280, 0, 1);
      } else {
        strength = 0.5;
      }
    }
    const ahead = (portrait ? 35 : 60) * strength;
    const k = ease(taus.look);
    this.camLook.x += (Math.cos(this.lookRad) * ahead - this.camLook.x) * k;
    this.camLook.y += (Math.sin(this.lookRad) * ahead - this.camLook.y) * k;
    const want = this.desiredView();
    const kp = ease(taus.pos);
    const kz = ease(0.6);
    this.camTarget.x += (want.x - this.camTarget.x) * kp;
    this.camTarget.y += (want.y - this.camTarget.y) * kp;
    this.camTarget.zoom += (want.zoom - this.camTarget.zoom) * kz;
    cam.setZoom(this.camTarget.zoom);
    cam.centerOn(this.camTarget.x, this.camTarget.y);
  }

  update(time: number): void {
    if (!this.ready) return;
    this.dynG.clear();
    this.unitG.clear();
    this.fgG.clear();
    this.uiG.clear();
    const snap = this.curr;
    if (snap && this.ring) {
      const alpha = Phaser.Math.Clamp((performance.now() - this.currAt) / this.snapIntervalMs, 0, 1);
      this.updatePrediction(alpha);
      this.updateLook();
      this.updateCountdown();
      this.drawBarrier(snap.b);
      this.drawCrystals(snap);
      this.drawAreas(snap, time);
      this.drawFlares(snap, time);
      this.drawEntities(snap);
      this.drawProjectiles(snap, alpha);
      this.drawUnits(snap, alpha, time);
      this.updateBubbles(time);
      this.drawBushesOver();
      this.drawFog();
      this.drawLastSeen(time);
      if (!this.drawIndicator(snap)) this.drawAim();
      this.drawAttackAim(snap);
    } else {
      this.fogOn = false;
      this.fogRT.setVisible(false);
      this.drawBushesOver();
    }
    this.fitCamera(false);
  }

  // ---------------------------------------------------------------- 수신

  private onSnapshot(snap: CompactRingSnapshot): void {
    const at = performance.now();
    // 같은 판에서 이어지는 스냅샷이면 도착 간격을 부드럽게 따라간다 (네트워크 흔들림 흡수)
    if (this.curr && snap.t > this.curr.t && this.currAt > 0) {
      const dt = Phaser.Math.Clamp(at - this.currAt, SNAPSHOT_MS, 250);
      this.snapIntervalMs = this.snapIntervalMs * 0.8 + dt * 0.2;
    }
    this.prev = this.curr ?? snap;
    this.curr = snap;
    this.currAt = at;
    const me = snap.u[this.mySlot];
    const alive = me ? readCompactUnit(me).hp > 0 : false;
    this.opts?.inputCtrl.setEnabled(!this.spectating && !this.inCountdown && snap.r < 0 && alive && this.ring !== null);
    this.opts?.hooks?.onHudUpdate?.(snap, this.mySlot);
    // 스탯: 내 것 · 관전 · 라운드 끝은 늘 갱신, 상대는 보일 때만 (안 보이면 마지막으로 본 값)
    if (snap.s) {
      for (const [slotStr, cs] of Object.entries(snap.s)) {
        const slot = Number(slotStr);
        if (slot === this.mySlot || this.spectating || snap.r >= 0 || this.isVisible(slot)) this.statsSeen.set(slot, { cs, tick: snap.t });
      }
    }
    const ringId = this.ring?.ringId ?? '';
    if (snap.r >= 0 && this.lastWinnerShown !== snap.r && this.ready && !this.winnerShown.has(ringId)) {
      this.lastWinnerShown = snap.r;
      this.winnerShown.add(ringId);
      this.showRingEndBanner(snap);
    }
  }

  /** 판 종료: 승패 + 준 · 받은 피해 요약 (관전 중이면 누가 이겼는지) */
  private showRingEndBanner(snap: CompactRingSnapshot): void {
    const fmt = (n: number) => Math.round(n).toLocaleString('ko-KR');
    const dmgLine = (slot: number) => {
      const cs = snap.s?.[slot];
      if (!cs) return '';
      const st = readCompactStats(cs);
      return `준 피해 ${fmt(st.dealt)} · 받은 피해 ${fmt(st.taken)}`;
    };
    if (this.spectating) {
      const name = this.ring?.names?.[snap.r] ?? '승자';
      this.showBanner(`${name} 승리`, '#feca57', dmgLine(snap.r), 2400);
      return;
    }
    const won = snap.r === this.mySlot;
    const line = won ? '라운드를 가져왔어요' : '생명의 불꽃이 줄어들어요';
    const dmg = dmgLine(this.mySlot);
    this.showBanner(won ? '승리!' : '패배', won ? '#feca57' : '#ff6b81', dmg ? `${line}\n${dmg}` : line, 3000);
  }

  private onMatchEvent(e: MatchEvent): void {
    this.opts?.hooks?.onEvent?.(e, this.mySlot);
    if (!this.ready) return;
    const now = this.time.now;
    switch (e.type) {
      case 'RING_START': {
        this.ring = e.ring;
        this.myRing = e.ring;
        this.spectating = false;
        this.statsSeen.clear();
        this.prev = null;
        this.curr = null;
        this.fx.clear();
        this.lastWinnerShown = -2;
        this.clearLabels();
        const nextArena = ARENAS[e.ring.arenaId as ArenaId] ?? ARENAS.sanctuary_courtyard;
        if (nextArena.id !== this.arena.id) {
          this.arena = nextArena;
          this.drawArena();
        }
        this.fitCamera(true);
        const oppName = e.ring.names?.[this.opponentSlot() ?? -1] ?? '상대';
        if (!this.startCountdown(e.ring.countdownMs, `R${e.ring.round} · ${this.arena.name} · vs ${oppName}`)) {
          this.showBanner(`R${e.ring.round} · ${this.arena.name}`, '#ffffff', `vs ${oppName}`, 2200);
        }
        break;
      }
      case 'SPECTATE': {
        this.spectating = e.ring !== null;
        this.ring = e.ring ?? this.myRing;
        this.prev = null;
        this.curr = null;
        this.fx.clear();
        this.lastWinnerShown = -2;
        this.lastSeenEnemy = null;
        this.statsSeen.clear();
        this.clearLabels();
        this.opts?.inputCtrl.setEnabled(false);
        const ring = this.ring;
        if (ring) {
          const nextArena = ARENAS[ring.arenaId as ArenaId] ?? ARENAS.sanctuary_courtyard;
          if (nextArena.id !== this.arena.id) {
            this.arena = nextArena;
            this.drawArena();
          }
        }
        this.countdownEndAt = 0;
        if (e.ring) {
          const [a, b] = e.ring.slots;
          const vs = `👀 ${e.ring.names?.[a] ?? '?'} vs ${e.ring.names?.[b] ?? '?'}`;
          if (!this.startCountdown(e.ring.countdownMs, vs)) this.showBanner('👀 관전', '#ffffff', vs.slice(3), 1600);
        }
        break;
      }
      case 'PHASE':
        if (e.phase === 'PREP') {
          this.ring = null;
          this.myRing = null;
          this.spectating = false;
          this.countdownEndAt = 0;
          this.winnerShown.clear();
          this.statsSeen.clear();
          this.curr = null;
          this.prev = null;
          this.clearLabels();
          this.opts?.inputCtrl.setEnabled(false);
        }
        break;
      case 'CHAT': {
        // 같은 판 선수만 말풍선. 안개 속 상대는 위치가 드러나지 않게 말풍선을 띄우지 않음 (채팅 기록에만)
        const slot = e.slotId;
        if (!this.ring?.slots.includes(slot)) break;
        if (slot !== this.mySlot && !settings.get().showChat) break;
        if (!this.isVisible(slot)) break;
        this.showBubble(slot, e.chatId);
        break;
      }
      case 'RING': {
        const ev = e.event;
        if (ev.type === 'HIT') {
          this.fxOf(ev.targetSlot).flashUntil = now + 110;
          this.floatText(ev.targetSlot, `${Math.round(ev.amount)}`, ev.isCrit ? '#feca57' : ev.damageType === 'MAGIC' ? '#a29bfe' : ev.damageType === 'TRUE' ? '#ffffff' : '#ff9f43', ev.isCrit ? 22 : 16);
        } else if (ev.type === 'HEAL' && ev.amount >= 1) {
          this.floatText(ev.slot, `+${Math.round(ev.amount)}`, '#2ed573', 15);
        } else if (ev.type === 'AUTO_FIRE') {
          this.fxOf(ev.slot).swingUntil = now + 140;
        } else if (ev.type === 'CAST') {
          this.fxOf(ev.slot).castUntil = now + 260;
        } else if (ev.type === 'CLEAVE') {
          this.floatText(ev.slot, '베어냄!', '#70a1ff', 14);
        }
        break;
      }
      default:
        break;
    }
  }

  private fxOf(slot: number): UnitFx {
    let f = this.fx.get(slot);
    if (!f) {
      f = { flashUntil: 0, swingUntil: 0, castUntil: 0, trail: [] };
      this.fx.set(slot, f);
    }
    return f;
  }

  // ---------------------------------------------------------------- 좌표 · 가시성

  private clientToWorld(clientX: number, clientY: number): { x: number; y: number } | null {
    if (!this.ready) return null;
    const canvas = this.game.canvas;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const x = ((clientX - rect.left) / rect.width) * this.scale.width;
    const y = ((clientY - rect.top) / rect.height) * this.scale.height;
    const p = this.cameras.main.getWorldPoint(x, y);
    return { x: p.x, y: p.y };
  }

  /** 선수 이름 (채팅 기록용) */
  nameOf(slot: number): string | null {
    return this.ring?.names?.[slot] ?? null;
  }

  private unitPos(slot: number): { x: number; y: number } | null {
    if (slot === this.mySlot && this.pred && !this.spectating) return this.pred;
    const cu = this.curr?.u[slot];
    if (!cu) return null;
    const u = readCompactUnit(cu);
    return { x: u.x, y: u.y };
  }

  /** 온라인 참가자 이동 예측 (위 pred 설명) */
  private updatePrediction(alpha: number): void {
    const t = this.opts?.transport;
    const now = performance.now();
    const dt = Math.min(100, now - (this.predAt || now));
    this.predAt = now;
    const cu = this.curr?.u[this.mySlot];
    if (!t?.predictLocal || this.spectating || !cu || !this.curr || this.curr.r >= 0 || this.inCountdown) {
      this.pred = null;
      return;
    }
    const u = readCompactUnit(cu);
    if (u.hp <= 0) {
      this.pred = null;
      return;
    }
    const pu = readCompactUnit(this.prev?.u[this.mySlot] ?? cu);
    const jumped = Math.hypot(u.x - pu.x, u.y - pu.y) > 90;
    const sx = jumped ? u.x : Phaser.Math.Linear(pu.x, u.x, alpha);
    const sy = jumped ? u.y : Phaser.Math.Linear(pu.y, u.y, alpha);
    // 기절 · 속박 · 밀려나는 중에는 앞질러 그리지 않는다
    const held = STATUS_FLAG.STUN | STATUS_FLAG.ROOT | STATUS_FLAG.KNOCKBACK | STATUS_FLAG.PULL | STATUS_FLAG.AIRBORNE | STATUS_FLAG.FEAR;
    const mv = (u.flags & held) === 0 ? this.opts?.inputCtrl.moveIntent() ?? { x: 0, y: 0 } : { x: 0, y: 0 };
    const seen = this.statsSeen.get(this.mySlot);
    const speed = seen ? readCompactStats(seen.cs).moveSpd : JOBS[JOB_BY_CODE[u.jobCode] ?? 'vanguard'].baseStats.moveSpd;
    const lead = Phaser.Math.Clamp(t.inputLagMs ?? 200, 60, 450) / 1000;
    let tx = sx + mv.x * speed * lead;
    let ty = sy + mv.y * speed * lead;
    // 석주 · 결계 벽 안으로 들어가 보이지 않게
    for (const p of this.arena.pillars) {
      const d = Math.hypot(tx - p.x, ty - p.y);
      const min = p.radiusPx + SIM.UNIT_RADIUS_PX;
      if (d < min && d > 0.01) {
        tx = p.x + ((tx - p.x) / d) * min;
        ty = p.y + ((ty - p.y) / d) * min;
      }
    }
    const lim = (this.curr.b > 0 ? Math.min(this.curr.b, this.arena.radiusPx) : this.arena.radiusPx) - SIM.UNIT_RADIUS_PX;
    const fromC = Math.hypot(tx, ty);
    if (fromC > lim && fromC > 0) {
      tx = (tx / fromC) * lim;
      ty = (ty / fromC) * lim;
    }
    // 대쉬 · 순간이동처럼 크게 벗어나면 바로 맞추고, 아니면 부드럽게 따라간다
    if (!this.pred || Math.hypot(this.pred.x - sx, this.pred.y - sy) > 160) {
      this.pred = { x: sx, y: sy };
    }
    const k = 1 - Math.exp(-dt / 70);
    this.pred = { x: this.pred.x + (tx - this.pred.x) * k, y: this.pred.y + (ty - this.pred.y) * k };
  }

  /** 이 월드 좌표에 있는 (보이는) 선수 */
  private unitAt(x: number, y: number): number | null {
    for (const slot of this.ring?.slots ?? []) {
      const p = this.unitPos(slot);
      if (p && this.isVisible(slot) && Math.hypot(p.x - x, p.y - y) <= SIM.UNIT_RADIUS_PX + 14) return slot;
    }
    return null;
  }

  /** 적이 보이는가: 시야(바라보는 방향 · 석주) · 은신 · 수풀. 라운드가 끝났거나 내가 쓰러지면 다 보인다. 관전은 다 보임 */
  private isVisible(slot: number): boolean {
    if (slot === this.mySlot || this.spectating) return true;
    const cu = this.curr?.u[slot];
    if (!cu) return false;
    const u = readCompactUnit(cu);
    if (!this.fogOn) {
      // 안개가 없을 때(자기장 이후 · 라운드 끝)도 은신은 숨는다 — 내 조명탄 안이면 보임
      return (u.flags & STATUS_FLAG.STEALTH) === 0 || inRevealZone(this.myRevealZones(), u.x, u.y, SIM.UNIT_RADIUS_PX);
    }
    const v = this.myViewer();
    if (!v) return false;
    return canSeeUnit(this.arena, v, { x: u.x, y: u.y, stealthed: (u.flags & STATUS_FLAG.STEALTH) !== 0, revealed: u.revealed },
      SIM.UNIT_RADIUS_PX, this.myRevealZones());
  }

  /** 내 시야 (직업 계열별 시야 범위 · 이번 프레임 시선) */
  private myViewer(): Viewer | null {
    const cu = this.curr?.u[this.mySlot];
    if (!cu) return null;
    const u = readCompactUnit(cu);
    const job = JOB_BY_CODE[u.jobCode] ?? 'vanguard';
    const at = this.pred ?? u;
    return { x: at.x, y: at.y, lookRad: this.lookRad, profile: visionProfileFor(job) };
  }

  /** 내가 던진 조명탄이 밝힌 구역 */
  private myRevealZones(): RevealZone[] {
    return (this.curr?.f ?? []).filter((f) => f[1] === this.mySlot).map((f) => ({ x: f[2] ?? 0, y: f[3] ?? 0, radiusPx: f[4] ?? 0 }));
  }

  /** 적의 물체(투사체 · 장판 · 소환수)가 보이는가. 내 것은 항상 보인다 */
  private seesPoint(owner: number, x: number, y: number, pad: number): boolean {
    if (owner === this.mySlot || !this.fogOn || this.spectating) return true;
    const v = this.myViewer();
    if (!v) return true;
    return canSeePoint(this.arena, v, x, y, pad, this.myRevealZones());
  }

  /** 내 시선: 마우스면 마우스 쪽, 터치면 보이는 적 → 바라보는 방향 (입력이 서버로 보내는 조준과 같은 규칙) */
  private updateLook(): void {
    if (this.spectating) {
      this.fogOn = false;
      this.pointerWorld = null;
      return;
    }
    const me = this.unitPos(this.mySlot);
    const cu = this.curr?.u[this.mySlot];
    const alive = cu ? readCompactUnit(cu).hp > 0 : false;
    const lifted = fogLiftedAt(this.curr?.t ?? 0);
    this.fogOn = !!me && alive && (this.curr?.r ?? 0) < 0 && !lifted;
    // 자기장이 줄어들기 시작하면 안개가 걷힌다 — 한 번 알림
    if (lifted && (this.curr?.r ?? 0) < 0 && !this.fogLiftAnnounced) {
      this.fogLiftAnnounced = true;
      this.showBanner('🔥 자기장이 줄어들어요', '#ff9f43', '안개가 걷혀 서로가 모두 보여요', 1600);
    } else if (!lifted) {
      this.fogLiftAnnounced = false;
    }
    if (!me || !cu) return;
    if (this.mouseMode) {
      const p = this.input.activePointer;
      const w = this.cameras.main.getWorldPoint(p.x, p.y);
      this.pointerWorld = { x: w.x, y: w.y };
      if (Math.hypot(w.x - me.x, w.y - me.y) > 8) this.lookRad = Math.atan2(w.y - me.y, w.x - me.x);
      return;
    }
    this.pointerWorld = null;
    const oppSlot = this.opponentSlot();
    const opp = oppSlot !== null ? this.unitPos(oppSlot) : null;
    if (opp && oppSlot !== null && this.lastSeenEnemy && this.time.now - this.lastSeenEnemy.at < 120) {
      this.lookRad = Math.atan2(opp.y - me.y, opp.x - me.x);
    } else {
      this.lookRad = readCompactUnit(cu).facingRad;
    }
  }

  private drawFog(): void {
    const rt = this.fogRT;
    const me = this.unitPos(this.mySlot);
    if (!this.fogOn || !me) {
      rt.setVisible(false);
      return;
    }
    const v = this.myViewer();
    if (!v) return;
    const poly = visionPolygon(this.arena, v);
    const g = this.fogShape;
    g.clear();
    g.fillStyle(0xffffff, 1);
    g.beginPath();
    g.moveTo(poly[0] ?? me.x, poly[1] ?? me.y);
    for (let i = 2; i < poly.length; i += 2) g.lineTo(poly[i] ?? 0, poly[i + 1] ?? 0);
    g.closePath();
    g.fillPath();
    for (const z of this.myRevealZones()) g.fillCircle(z.x, z.y, z.radiusPx);
    rt.setVisible(true);
    rt.clear();
    rt.fill(0x05060a, 0.86); // 안 보이는 곳은 확실히 어둡게 (0.72 → 0.86)
    rt.erase(g, this.fogHalf, this.fogHalf);
  }

  /** 안개 속으로 사라진 적: 마지막으로 본 곳에 1.5초 동안 흐린 표시 */
  private drawLastSeen(time: number): void {
    const oppSlot = this.opponentSlot();
    if (oppSlot === null || this.spectating) return;
    const opp = this.unitPos(oppSlot);
    if (opp && this.isVisible(oppSlot)) {
      this.lastSeenEnemy = { x: opp.x, y: opp.y, at: time };
      return;
    }
    const ls = this.lastSeenEnemy;
    if (!ls || !this.fogOn) return;
    const age = time - ls.at;
    if (age > 1500) return;
    const a = 0.5 * (1 - age / 1500);
    const g = this.uiG;
    g.lineStyle(2, ENEMY_COLOR, a);
    for (let i = 0; i < 12; i += 2) {
      g.beginPath();
      g.arc(ls.x, ls.y, SIM.UNIT_RADIUS_PX + 4, (i * Math.PI) / 6, ((i + 1) * Math.PI) / 6);
      g.strokePath();
    }
    g.fillStyle(ENEMY_COLOR, a).fillCircle(ls.x, ls.y, 2.5);
  }

  /** 평타를 누르고(자동 사격 포함) 있으면 평타 방향 · 사거리를 그린다 (근접은 부채꼴, 원거리는 직선) */
  private drawAttackAim(snap: CompactRingSnapshot): void {
    const pv = this.opts?.inputCtrl.attackPreview();
    const cu = snap.u[this.mySlot];
    const me = this.unitPos(this.mySlot);
    if (!pv || !cu || !me) return;
    const job = JOB_BY_CODE[readCompactUnit(cu).jobCode] ?? 'vanguard';
    const def = JOBS[job];
    const reach = def.baseStats.attackRange + SIM.UNIT_RADIUS_PX * 2;
    const g = this.uiG;
    const a = pv.dirRad;
    if (def.autoAttack.kind === 'MELEE_ARC') {
      const half = ((def.autoAttack.arcDeg / 2) * Math.PI) / 180;
      g.fillStyle(0xff6b6b, 0.12);
      g.slice(me.x, me.y, reach, a - half, a + half, false);
      g.fillPath();
      g.lineStyle(2, 0xff6b6b, 0.5);
      g.beginPath();
      g.arc(me.x, me.y, reach, a - half, a + half, false);
      g.strokePath();
    } else {
      const len = reach + 60;
      for (let d = SIM.UNIT_RADIUS_PX + 4; d < len; d += 18) {
        const e = Math.min(len, d + 9);
        g.lineStyle(2, 0xff6b6b, 0.5).lineBetween(me.x + Math.cos(a) * d, me.y + Math.sin(a) * d, me.x + Math.cos(a) * e, me.y + Math.sin(a) * e);
      }
    }
  }

  /** 스킬 조준 중이면 범위를 그린다 (그렸으면 true) */
  private drawIndicator(snap: CompactRingSnapshot): boolean {
    const pv = this.opts?.inputCtrl.aimPreview();
    const meCu = snap.u[this.mySlot];
    const me = this.unitPos(this.mySlot);
    if (!pv || !me || !meCu) return false;
    const u = readCompactUnit(meCu);
    const cd = pv.slot === 'ART' ? u.cooldownSec.ART : u.cooldownSec[pv.slot];
    const color = pv.cancelling ? 0x95a5a6 : cd > 0 ? 0xff6b6b : 0x7fd1ff;
    const g = this.uiG;
    const ind = pv.indicator;
    const ang = Math.atan2(pv.point.y - me.y, pv.point.x - me.x);
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    if (ind.kind === 'LINE') {
      const hw = Math.max(6, ind.width / 2);
      const pts = [
        { x: me.x - sin * hw, y: me.y + cos * hw },
        { x: me.x + cos * ind.length - sin * hw, y: me.y + sin * ind.length + cos * hw },
        { x: me.x + cos * ind.length + sin * hw, y: me.y + sin * ind.length - cos * hw },
        { x: me.x + sin * hw, y: me.y - cos * hw },
      ];
      g.fillStyle(color, 0.16).fillPoints(pts, true);
      g.lineStyle(2, color, 0.7).strokePoints(pts, true);
    } else if (ind.kind === 'POINT') {
      const d = Math.min(ind.range, Math.hypot(pv.point.x - me.x, pv.point.y - me.y));
      const tx = me.x + cos * d;
      const ty = me.y + sin * d;
      g.lineStyle(2, color, 0.3).strokeCircle(me.x, me.y, ind.range);
      g.lineStyle(2, color, 0.45).lineBetween(me.x, me.y, tx, ty);
      g.fillStyle(color, 0.2).fillCircle(tx, ty, ind.radius);
      g.lineStyle(2, color, 0.85).strokeCircle(tx, ty, ind.radius);
    } else {
      g.fillStyle(color, 0.14).fillCircle(me.x, me.y, ind.radius);
      g.lineStyle(2, color, 0.8).strokeCircle(me.x, me.y, ind.radius);
    }
    return true;
  }

  // ---------------------------------------------------------------- 그리기: 결계

  private drawArena(): void {
    const g = this.bgG;
    const a = this.arena;
    g.clear();
    // 바닥
    g.fillStyle(0x1b1e2b, 1).fillCircle(0, 0, a.radiusPx);
    g.lineStyle(1, 0x2a2f42, 0.7);
    for (let r = 60; r < a.radiusPx; r += 60) g.strokeCircle(0, 0, r);
    for (let i = 0; i < 12; i++) {
      const ang = (i / 12) * Math.PI * 2;
      g.lineBetween(0, 0, Math.cos(ang) * a.radiusPx, Math.sin(ang) * a.radiusPx);
    }
    g.lineStyle(4, 0x57606f, 1).strokeCircle(0, 0, a.radiusPx);
    // 시작 위치
    for (const s of a.spawns) g.lineStyle(2, 0x3b4259, 1).strokeCircle(s.x, s.y, 20);
    // 용암
    for (const l of a.lavaPools) {
      g.fillStyle(0xe55039, 0.55).fillCircle(l.x, l.y, l.radiusPx);
      g.lineStyle(2, 0xfa983a, 0.9).strokeCircle(l.x, l.y, l.radiusPx);
    }
    // 바람길
    for (const w of a.windLanes) {
      const ang = Math.atan2(w.to.y - w.from.y, w.to.x - w.from.x);
      const len = Math.hypot(w.to.x - w.from.x, w.to.y - w.from.y);
      const nx = -Math.sin(ang) * (w.widthPx / 2);
      const ny = Math.cos(ang) * (w.widthPx / 2);
      g.fillStyle(0x82ccdd, 0.12);
      g.fillPoints([
        new Phaser.Math.Vector2(w.from.x + nx, w.from.y + ny),
        new Phaser.Math.Vector2(w.to.x + nx, w.to.y + ny),
        new Phaser.Math.Vector2(w.to.x - nx, w.to.y - ny),
        new Phaser.Math.Vector2(w.from.x - nx, w.from.y - ny),
      ], true);
      g.lineStyle(2, 0x82ccdd, 0.5);
      for (let d = 30; d < len; d += 60) {
        const cx = w.from.x + Math.cos(ang) * d;
        const cy = w.from.y + Math.sin(ang) * d;
        g.lineBetween(cx - Math.cos(ang - 0.5) * 12, cy - Math.sin(ang - 0.5) * 12, cx, cy);
        g.lineBetween(cx - Math.cos(ang + 0.5) * 12, cy - Math.sin(ang + 0.5) * 12, cx, cy);
      }
    }
    // 차원문
    for (const p of a.portals) {
      for (const pt of [p.a, p.b]) {
        g.fillStyle(0x6c5ce7, 0.35).fillCircle(pt.x, pt.y, p.radiusPx);
        g.lineStyle(3, 0xa29bfe, 0.9).strokeCircle(pt.x, pt.y, p.radiusPx);
      }
    }
    // 석주
    for (const p of a.pillars) {
      g.fillStyle(0x000000, 0.35).fillCircle(p.x + 4, p.y + 6, p.radiusPx);
      g.fillStyle(0x747d8c, 1).fillCircle(p.x, p.y, p.radiusPx);
      g.fillStyle(0xa4b0be, 1).fillCircle(p.x - p.radiusPx * 0.25, p.y - p.radiusPx * 0.25, p.radiusPx * 0.45);
      g.lineStyle(2, 0x2f3542, 1).strokeCircle(p.x, p.y, p.radiusPx);
    }
  }

  private drawBushesOver(): void {
    const g = this.fgG;
    for (const b of this.arena.bushes) {
      g.fillStyle(0x218c74, 0.72).fillCircle(b.x, b.y, b.radiusPx);
      g.fillStyle(0x33d9b2, 0.25).fillCircle(b.x - 12, b.y - 10, b.radiusPx * 0.6);
      g.lineStyle(2, 0x0f5c4a, 0.9).strokeCircle(b.x, b.y, b.radiusPx);
    }
  }

  private drawBarrier(b: number): void {
    const R = this.arena.radiusPx;
    if (b >= R - 1) return;
    const g = this.dynG;
    // 결계 밖 고리 (b ~ R): 삼각형 띠로 채움 (두꺼운 선은 이음매가 겹쳐 줄무늬가 생김)
    const N = 96;
    g.fillStyle(0xff4757, 0.2);
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2;
      const a1 = ((i + 1) / N) * Math.PI * 2;
      const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
      g.fillTriangle(c0 * b, s0 * b, c0 * R, s0 * R, c1 * R, s1 * R);
      g.fillTriangle(c0 * b, s0 * b, c1 * R, s1 * R, c1 * b, s1 * b);
    }
    g.lineStyle(3, 0xff4757, 0.95).strokeCircle(0, 0, b);
  }

  private drawCrystals(snap: CompactRingSnapshot): void {
    const g = this.dynG;
    for (const [, x = 0, y = 0, hits = 0] of snap.c) {
      g.fillStyle(0x48dbfb, 0.9);
      g.fillTriangle(x, y - 14, x + 10, y, x - 10, y);
      g.fillTriangle(x, y + 14, x + 10, y, x - 10, y);
      g.lineStyle(2, 0xc7ecee, 1).strokeTriangle(x, y - 14, x + 10, y, x - 10, y);
      for (let i = 0; i < hits; i++) g.fillStyle(0xffffff, 1).fillCircle(x - 8 + i * 8, y + 20, 2.5);
    }
  }

  private teamColor(owner: number): number {
    return owner === this.viewSlot ? MY_COLOR : ENEMY_COLOR;
  }

  /** 체력바 색: 내 편 초록 · 상대 빨강 (관전 중엔 1번 선수 쪽이 초록) */
  private hpColor(owner: number): number {
    return owner === this.viewSlot ? 0x2ed573 : 0xff4757;
  }

  private drawAreas(snap: CompactRingSnapshot, time: number): void {
    const g = this.dynG;
    for (const [, owner = -1, , x = 0, y = 0, radius = 0, delay10 = 0] of snap.a) {
      if (!this.seesPoint(owner, x, y, radius)) continue;
      const c = this.teamColor(owner);
      if (delay10 > 0) {
        // 예고: 테두리 + 안쪽이 차오름
        const pulse = 0.5 + 0.5 * Math.sin(time / 80);
        g.lineStyle(2, c, 0.6 + pulse * 0.4).strokeCircle(x, y, radius);
        g.fillStyle(c, 0.12).fillCircle(x, y, radius * Math.max(0.15, 1 - delay10 / 15));
      } else {
        g.fillStyle(c, 0.2).fillCircle(x, y, radius);
        g.lineStyle(2, c, 0.75).strokeCircle(x, y, radius);
      }
    }
  }

  /** 조명탄: 내 것은 따뜻한 빛, 상대 것은 테두리만 (상대가 어디를 살피는지 알 수 있게) */
  private drawFlares(snap: CompactRingSnapshot, time: number): void {
    const g = this.dynG;
    for (const [, owner = -1, x = 0, y = 0, radius = 0, rem10 = 0] of snap.f ?? []) {
      const fade = Math.min(1, rem10 / 8);
      const pulse = 0.85 + 0.15 * Math.sin(time / 120);
      if (owner === this.viewSlot) {
        g.fillStyle(0xffe08a, 0.1 * fade).fillCircle(x, y, radius);
        g.lineStyle(2, 0xffd86b, 0.55 * fade).strokeCircle(x, y, radius);
        g.fillStyle(0xfff3c4, 0.9 * fade * pulse).fillCircle(x, y, 5);
      } else {
        g.lineStyle(2, 0xff9f43, 0.4 * fade).strokeCircle(x, y, radius);
        g.fillStyle(0xff9f43, 0.7 * fade * pulse).fillCircle(x, y, 4);
      }
    }
  }

  private drawEntities(snap: CompactRingSnapshot): void {
    const g = this.dynG;
    for (const e of decodeEntities(snap.z)) {
      if (!this.seesPoint(e.ownerSlot, e.x, e.y, e.type === 'CURSE_ZONE' ? e.radiusOrHp : 14)) continue;
      const c = this.teamColor(e.ownerSlot);
      switch (e.type) {
        case 'AXE_PICKUP':
          g.lineStyle(2, 0xfd9644, 0.6).strokeCircle(e.x, e.y, Math.max(10, e.radiusOrHp));
          g.fillStyle(0xfd9644, 1).fillRect(e.x - 3, e.y - 9, 6, 18);
          g.fillStyle(0xd1d8e0, 1).fillTriangle(e.x + 3, e.y - 9, e.x + 11, e.y - 5, e.x + 3, e.y);
          break;
        case 'SKELETON':
          g.fillStyle(0xf1f2f6, 1).fillCircle(e.x, e.y, 8);
          g.lineStyle(2, c, 1).strokeCircle(e.x, e.y, 9);
          if (e.extra) g.fillStyle(0xff4757, 1).fillCircle(e.x, e.y, 3);
          // 해골은 여러 마리라 맞아서 닳았을 때만 얇은 체력바
          if (e.extra2 > 0 && e.radiusOrHp < e.extra2) this.bar(g, e.x, e.y - 16, 20, 3, e.radiusOrHp / e.extra2, this.hpColor(e.ownerSlot));
          break;
        case 'DEATH_KNIGHT':
          g.fillStyle(0x2f3542, 1).fillCircle(e.x, e.y, 16);
          g.lineStyle(3, c, 1).strokeCircle(e.x, e.y, 17);
          g.fillStyle(0x7bed9f, 1).fillCircle(e.x - 5, e.y - 3, 2.5).fillCircle(e.x + 5, e.y - 3, 2.5);
          if (e.extra > 0) this.bar(g, e.x, e.y - 26, 32, 4, e.radiusOrHp / e.extra, this.hpColor(e.ownerSlot));
          break;
        case 'SHADOW_CLONE': {
          const pal = JOB_PALETTES.shadowblade;
          g.fillStyle(hexToInt(pal.primary), 0.45).fillCircle(e.x, e.y, SIM.UNIT_RADIUS_PX);
          g.lineStyle(2, c, 0.6).strokeCircle(e.x, e.y, SIM.UNIT_RADIUS_PX + 1);
          break;
        }
        case 'CURSE_ZONE':
          g.fillStyle(0x6c5ce7, 0.2).fillCircle(e.x, e.y, e.radiusOrHp);
          g.lineStyle(2, 0xa29bfe, 0.8).strokeCircle(e.x, e.y, e.radiusOrHp);
          break;
      }
    }
  }

  private drawProjectiles(snap: CompactRingSnapshot, alpha: number): void {
    const g = this.dynG;
    const prevById = new Map<number, number[]>();
    for (const p of this.prev?.p ?? []) prevById.set(p[0] ?? -1, p);
    for (const p of snap.p) {
      const [id = 0, owner = -1, kind = 1, x = 0, y = 0, deg = 0] = p;
      // 적 투사체는 내 시야 안에 들어와야 보인다
      if (!this.seesPoint(owner, x, y, 6)) continue;
      const pv = prevById.get(id);
      const px = pv ? Phaser.Math.Linear(pv[3] ?? x, x, alpha) : x;
      const py = pv ? Phaser.Math.Linear(pv[4] ?? y, y, alpha) : y;
      const ang = (deg * Math.PI) / 180;
      const c = this.teamColor(owner);
      const r = kind === 1 ? 4 : kind === 2 ? 7 : 6;
      g.lineStyle(r, c, 0.25).lineBetween(px - Math.cos(ang) * r * 3, py - Math.sin(ang) * r * 3, px, py);
      g.fillStyle(c, 1).fillCircle(px, py, r);
      g.fillStyle(0xffffff, 0.8).fillCircle(px, py, r * 0.45);
    }
  }

  private bar(g: Phaser.GameObjects.Graphics, cx: number, y: number, w: number, h: number, pct: number, color: number): void {
    g.fillStyle(0x000000, 0.7).fillRect(cx - w / 2 - 1, y - 1, w + 2, h + 2);
    g.fillStyle(color, 1).fillRect(cx - w / 2, y, w * Phaser.Math.Clamp(pct, 0, 1), h);
  }

  private drawUnits(snap: CompactRingSnapshot, alpha: number, time: number): void {
    const g = this.unitG;
    const R = SIM.UNIT_RADIUS_PX;
    for (const [slotStr, cu] of Object.entries(snap.u)) {
      const slot = Number(slotStr);
      const u = readCompactUnit(cu);
      const pu = readCompactUnit(this.prev?.u[slot] ?? cu);
      const jumped = Math.hypot(u.x - pu.x, u.y - pu.y) > 90; // 차원문 · 순간이동은 보간하지 않음
      let x = jumped ? u.x : Phaser.Math.Linear(pu.x, u.x, alpha);
      let y = jumped ? u.y : Phaser.Math.Linear(pu.y, u.y, alpha);
      if (slot === this.mySlot && this.pred && !this.spectating) {
        x = this.pred.x;
        y = this.pred.y;
      }
      const job = JOB_BY_CODE[u.jobCode] ?? 'vanguard';
      const pal = JOB_PALETTES[job];
      const mine = slot === this.viewSlot;
      const label = this.labelOf(slot);
      const visible = this.isVisible(slot);
      const dead = u.hp <= 0;
      const stealthed = (u.flags & STATUS_FLAG.STEALTH) !== 0;
      const fx = this.fxOf(slot);

      if (!visible) {
        label.name.setVisible(false);
        label.status.setVisible(false);
        label.title?.setVisible(false);
        this.drawnAt.delete(slot);
        continue;
      }
      const bodyAlpha = dead ? 0.3 : stealthed ? 0.45 : 1;
      const look = this.ring?.looks?.[slot];

      // 환생 오라 (발밑 빛 고리)
      if (look?.aura && look.aura !== 'none' && !dead) {
        const c = look.aura === 'prismatic' ? rainbow(time, 12) : AURA_COLORS[look.aura];
        const pulse = 0.5 + 0.5 * Math.sin(time / 260);
        g.fillStyle(c, (0.1 + 0.06 * pulse) * bodyAlpha).fillCircle(x, y, R + 12);
        g.lineStyle(2, c, (0.45 + 0.25 * pulse) * bodyAlpha).strokeCircle(x, y, R + 9 + pulse * 2);
      }

      // 대쉬 잔상
      fx.trail.push({ x, y, at: time });
      fx.trail = fx.trail.filter((t) => time - t.at < 160);
      if (u.actionCode === ACTION_CODE.DASH) {
        for (const t of fx.trail) g.fillStyle(hexToInt(pal.primary), 0.18).fillCircle(t.x, t.y, R);
      }

      // 그림자 · 팀 고리
      g.fillStyle(0x000000, 0.35).fillEllipse(x, y + R * 0.8, R * 2.2, R * 0.9);
      g.lineStyle(3, mine ? MY_COLOR : ENEMY_COLOR, 0.9 * bodyAlpha).strokeCircle(x, y, R + 4);

      // 시전 파동
      if (time < fx.castUntil) {
        const k = 1 - (fx.castUntil - time) / 260;
        g.lineStyle(3, hexToInt(pal.accent), 1 - k).strokeCircle(x, y, R + 6 + k * 22);
      }

      // 몸통 · 망토
      const flash = time < fx.flashUntil;
      const cloak = look?.cloak ? CLOAK_STYLES[look.cloak] : undefined;
      if (cloak) this.drawCloak(g, x, y, u.facingRad, cloak, bodyAlpha, time);
      else g.fillStyle(hexToInt(pal.secondary), bodyAlpha).fillCircle(x - Math.cos(u.facingRad) * 5, y - Math.sin(u.facingRad) * 5, R * 0.95);
      g.fillStyle(flash ? 0xffffff : hexToInt(pal.primary), bodyAlpha).fillCircle(x, y, R);
      g.lineStyle(2, 0x10121a, bodyAlpha).strokeCircle(x, y, R);

      // 무기 (바라보는 방향)
      const melee = JOBS[job].autoAttack.kind === 'MELEE_ARC';
      const fx2 = x + Math.cos(u.facingRad) * (R + 8);
      const fy2 = y + Math.sin(u.facingRad) * (R + 8);
      const ws = look?.weapon ? WEAPON_STYLES[look.weapon] : undefined;
      const wx = x + Math.cos(u.facingRad) * 6;
      const wy = y + Math.sin(u.facingRad) * 6;
      if (ws) g.lineStyle(9, ws.glow, 0.25 * bodyAlpha).lineBetween(wx, wy, fx2, fy2);
      g.lineStyle(4, ws ? ws.color : hexToInt(pal.accent), bodyAlpha).lineBetween(wx, wy, fx2, fy2);
      if (ws) g.fillStyle(ws.glow, 0.9 * bodyAlpha).fillCircle(fx2, fy2, 3);
      if (time < fx.swingUntil && melee) {
        const k = 1 - (fx.swingUntil - time) / 140;
        g.lineStyle(3, 0xffffff, 0.8 * (1 - k));
        g.beginPath();
        g.arc(x, y, R + 22, u.facingRad - 0.9, u.facingRad + 0.9);
        g.strokePath();
      }
      // 눈 (방향 표시)
      g.fillStyle(0xffffff, bodyAlpha).fillCircle(x + Math.cos(u.facingRad) * 6 - Math.sin(u.facingRad) * 4, y + Math.sin(u.facingRad) * 6 + Math.cos(u.facingRad) * 4, 2.2);
      g.fillStyle(0xffffff, bodyAlpha).fillCircle(x + Math.cos(u.facingRad) * 6 + Math.sin(u.facingRad) * 4, y + Math.sin(u.facingRad) * 6 - Math.cos(u.facingRad) * 4, 2.2);

      if (dead) {
        g.lineStyle(3, 0xff4757, 0.9).lineBetween(x - 8, y - 8, x + 8, y + 8).lineBetween(x + 8, y - 8, x - 8, y + 8);
      }

      // HP · 보호막 바
      const barW = 48;
      const hpPct = u.maxHp > 0 ? u.hp / u.maxHp : 0;
      const top = y - R - 16;
      g.fillStyle(0x000000, 0.75).fillRect(x - barW / 2 - 1, top - 1, barW + 2, 7);
      g.fillStyle(mine ? 0x2ed573 : 0xff4757, 1).fillRect(x - barW / 2, top, barW * Phaser.Math.Clamp(hpPct, 0, 1), 5);
      if (u.shield > 0 && u.maxHp > 0) {
        const sw = Math.min(barW, (barW * u.shield) / u.maxHp);
        g.fillStyle(0xffffff, 0.85).fillRect(x - barW / 2, top - 4, sw, 3);
      }
      // 대쉬 충전
      for (let i = 0; i < u.dashCharges; i++) g.fillStyle(0x70a1ff, 1).fillCircle(x - barW / 2 + 3 + i * 7, top + 10, 2.5);

      // 내 이름은 숨김 (HP 바 색으로 구분) — 붙어 싸울 때 이름이 겹치지 않게
      const showName = !mine || this.spectating;
      label.name.setVisible(showName).setPosition(x, top - 3).setAlpha(bodyAlpha);
      label.title?.setVisible(showName).setPosition(x, top - 18).setAlpha(bodyAlpha);
      this.drawnAt.set(slot, { x, y: top - 3 - (showName ? 15 : 0) - (showName && label.title ? 13 : 0) });
      const st = STATUS_LABELS.find(([flag]) => (u.flags & flag) !== 0);
      label.status.setVisible(!!st && !dead).setPosition(x, y + R + 6);
      if (st) label.status.setText(st[1]).setColor(st[2]);
    }
  }

  private showBubble(slot: number, chatId: number): void {
    const q = QUICK_CHAT_BY_ID[chatId];
    if (!q) return;
    this.bubbles.get(slot)?.t.destroy();
    const t = this.add.text(0, 0, q.text, q.emote
      ? { fontFamily: 'system-ui, sans-serif', fontSize: '28px' }
      : { fontFamily: 'system-ui, sans-serif', fontSize: '13px', color: '#14151c', backgroundColor: '#f1f2f6', padding: { x: 7, y: 4 } },
    ).setOrigin(0.5, 1).setDepth(57).setVisible(false);
    this.bubbles.set(slot, { t, until: this.time.now + QUICK_CHAT_RULES.BUBBLE_MS });
  }

  /** 말풍선: 선수 머리 위를 따라다니고, 안 보이게 되거나 시간이 지나면 사라짐 */
  private updateBubbles(time: number): void {
    for (const [slot, b] of this.bubbles) {
      const at = this.drawnAt.get(slot);
      if (time > b.until) {
        b.t.destroy();
        this.bubbles.delete(slot);
        continue;
      }
      if (!at || !this.isVisible(slot)) {
        b.t.setVisible(false);
        continue;
      }
      const left = b.until - time;
      b.t.setVisible(true).setPosition(at.x, at.y - 4).setAlpha(left < 400 ? left / 400 : 1);
    }
  }

  /** 망토: 등 뒤로 펄럭이는 천 */
  private drawCloak(g: Phaser.GameObjects.Graphics, x: number, y: number, facing: number, st: CloakStyle, alpha: number, time: number): void {
    const R = SIM.UNIT_RADIUS_PX;
    const back = facing + Math.PI;
    const flutter = Math.sin(time / 140 + x * 0.013) * 0.12;
    const px = -Math.sin(facing);
    const py = Math.cos(facing);
    const sx = x + Math.cos(back) * R * 0.2;
    const sy = y + Math.sin(back) * R * 0.2;
    const len = R * 1.75;
    const tip = back + flutter;
    const pts = [
      { x: sx + px * R * 0.85, y: sy + py * R * 0.85 },
      { x: x + Math.cos(tip + 0.38) * len, y: y + Math.sin(tip + 0.38) * len },
      { x: x + Math.cos(tip) * len * 1.05, y: y + Math.sin(tip) * len * 1.05 },
      { x: x + Math.cos(tip - 0.38) * len, y: y + Math.sin(tip - 0.38) * len },
      { x: sx - px * R * 0.85, y: sy - py * R * 0.85 },
    ];
    g.fillStyle(st.shimmer ? rainbow(time, 30, 0.45, 0.8) : st.main, alpha).fillPoints(pts, true);
    g.lineStyle(2, st.trim, alpha).strokePoints(pts, true);
  }

  private drawAim(): void {
    const me = this.unitPos(this.mySlot);
    if (!me || !this.pointerWorld || document.body.classList.contains('input-touch')) return;
    if (this.curr && this.curr.r >= 0) return;
    const g = this.uiG;
    const { x, y } = this.pointerWorld;
    const ang = Math.atan2(y - me.y, x - me.x);
    const dist = Math.min(Math.hypot(x - me.x, y - me.y), 420);
    g.lineStyle(2, 0xffffff, 0.18);
    for (let d = 24; d < dist; d += 18) {
      g.lineBetween(me.x + Math.cos(ang) * d, me.y + Math.sin(ang) * d, me.x + Math.cos(ang) * Math.min(dist, d + 9), me.y + Math.sin(ang) * Math.min(dist, d + 9));
    }
    g.lineStyle(2, 0xffffff, 0.5).strokeCircle(x, y, 7);
  }

  // ---------------------------------------------------------------- 글자

  private labelOf(slot: number) {
    let l = this.labels.get(slot);
    if (!l) {
      const look = this.ring?.looks?.[slot];
      const icon = emblemIcon(look);
      const baseName = this.ring?.names?.[slot] ?? (slot === MATCH_RULES.ECHO_SLOT ? '영혼 잔상' : `플레이어 ${slot}`);
      const nameText = icon ? `${icon} ${baseName}` : baseName;
      const title = titleName(look);
      const style = { fontFamily: 'system-ui, sans-serif', fontSize: '12px', color: '#ffffff', stroke: '#000000', strokeThickness: 3 };
      l = {
        name: this.add.text(0, 0, nameText, { ...style, color: slot === this.viewSlot ? '#a5d8ff' : '#ffc9c9' }).setOrigin(0.5, 1).setDepth(50),
        status: this.add.text(0, 0, '', { ...style, fontSize: '11px', fontStyle: 'bold' }).setOrigin(0.5, 0).setDepth(50),
        title: title ? this.add.text(0, 0, `「${title}」`, { ...style, fontSize: '10px', color: '#feca57' }).setOrigin(0.5, 1).setDepth(50) : null,
      };
      this.labels.set(slot, l);
    }
    return l;
  }

  private clearLabels(): void {
    for (const l of this.labels.values()) {
      l.name.destroy();
      l.status.destroy();
      l.title?.destroy();
    }
    this.labels.clear();
    for (const b of this.bubbles.values()) b.t.destroy();
    this.bubbles.clear();
    this.drawnAt.clear();
  }

  private floatText(slot: number, text: string, color: string, size: number): void {
    if (!settings.get().showDamageNumbers) return;
    if (!this.isVisible(slot)) return;
    const pos = this.unitPos(slot);
    if (!pos) return;
    const t = this.add.text(pos.x + Phaser.Math.Between(-10, 10), pos.y - 30, text, {
      fontFamily: 'system-ui, sans-serif', fontSize: `${size}px`, fontStyle: 'bold', color, stroke: '#000000', strokeThickness: 4,
    }).setOrigin(0.5).setDepth(55);
    this.tweens.add({ targets: t, y: t.y - 34, alpha: 0, duration: 750, ease: 'Cubic.easeOut', onComplete: () => t.destroy() });
  }

  private showBanner(title: string, color: string, sub: string, ms: number): void {
    const el = this.bannerEl;
    el.innerHTML = '';
    const t = document.createElement('div');
    t.className = 'rb-title';
    t.textContent = title;
    t.style.color = color;
    const st = document.createElement('div');
    st.className = 'rb-sub';
    st.textContent = sub;
    el.append(t, st);
    el.classList.remove('show');
    void el.offsetWidth; // 애니메이션 다시 시작
    el.classList.add('show');
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.hideBanner(), ms);
  }

  private hideBanner(): void {
    this.bannerEl.classList.remove('show');
  }
}
