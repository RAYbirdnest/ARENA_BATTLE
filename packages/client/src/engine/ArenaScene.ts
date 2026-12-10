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
import { ACTION_CODE, CompactRingSnapshot, JOB_CODE, readCompactUnit } from '@augmentia/shared/domain/ringState';
import { decodeEntities } from '@augmentia/shared/domain/ringEntities';
import { STATUS_FLAG } from '@augmentia/shared/domain/statusEffects';
import { IMatchTransport, MatchEvent, RingAssignment, Unsubscribe } from '@augmentia/shared/protocol/transport';
import { MatchPublicState } from '@augmentia/shared/simulation/matchDirector';
import { InputController } from '../input/InputController';
import { hexToInt, JOB_PALETTES } from './rendering/AssetManifest';

export interface ArenaHooks {
  onHudUpdate?: (snap: CompactRingSnapshot, mySlotId: number) => void;
  onMatchStateUpdate?: (state: MatchPublicState, mySlotId: number) => void;
  onEvent?: (event: MatchEvent, mySlotId: number) => void;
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
  private fx = new Map<number, UnitFx>();
  private lastWinnerShown = -2;

  private bgG!: Phaser.GameObjects.Graphics;
  private dynG!: Phaser.GameObjects.Graphics;
  private unitG!: Phaser.GameObjects.Graphics;
  private fgG!: Phaser.GameObjects.Graphics;
  private uiG!: Phaser.GameObjects.Graphics;
  private labels = new Map<number, { name: Phaser.GameObjects.Text; status: Phaser.GameObjects.Text }>();
  private bannerEl: HTMLDivElement;
  private bannerTimer = 0;
  private pointerWorld: { x: number; y: number } | null = null;
  /** 카메라가 따라가는 지점 · 배율 (부드럽게 보간) */
  private camTarget = { x: 0, y: 0, zoom: 1 };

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
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => {
      this.pointerWorld = p.wasTouch ? null : { x: p.worldX, y: p.worldY };
    });
    this.scale.on('resize', () => this.fitCamera(true));
    this.fitCamera(true);
    this.drawArena();
    this.ready = true;
  }

  /** 화면 짧은 변에 담을 월드 지름: 평소엔 560px(유닛이 크게 보이게), 두 유닛이 멀면 넓힘 */
  private desiredView(): { x: number; y: number; zoom: number } {
    const w = this.scale.width;
    const h = this.scale.height;
    const portrait = h > w;
    // 모바일 세로 화면은 아래쪽 조작 버튼 자리를 남긴다
    const usableH = portrait ? h * 0.7 : h;
    const short = Math.min(w, usableH);
    const fullDiameter = this.arena.radiusPx * 2 + 70;
    const me = this.curr ? this.unitPos(this.mySlot) : null;
    const oppSlot = this.opponentSlot();
    const opp = oppSlot !== null && this.curr && this.isVisible(oppSlot) ? this.unitPos(oppSlot) : null;
    if (!me) return { x: 0, y: portrait ? (h - usableH) / 2 / (short / fullDiameter) : 0, zoom: short / fullDiameter };
    const focus = opp ? { x: (me.x + opp.x) / 2, y: (me.y + opp.y) / 2 } : me;
    const span = opp ? Math.hypot(me.x - opp.x, me.y - opp.y) : 0;
    const diameter = Phaser.Math.Clamp(Math.max(560, span + 300), 560, fullDiameter);
    const zoom = short / diameter;
    // 결계 밖이 너무 많이 보이지 않게 중심을 안쪽으로 당김
    const maxOff = Math.max(0, this.arena.radiusPx + 35 - diameter / 2);
    const len = Math.hypot(focus.x, focus.y);
    const k = len > maxOff ? maxOff / len : 1;
    return { x: focus.x * k, y: focus.y * k + (portrait ? (h - usableH) / 2 / zoom : 0), zoom };
  }

  private fitCamera(snap = true): void {
    const cam = this.cameras.main;
    const want = this.desiredView();
    if (snap) {
      this.camTarget = want;
    } else {
      this.camTarget.x += (want.x - this.camTarget.x) * 0.08;
      this.camTarget.y += (want.y - this.camTarget.y) * 0.08;
      this.camTarget.zoom += (want.zoom - this.camTarget.zoom) * 0.05;
    }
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
      const alpha = Phaser.Math.Clamp((performance.now() - this.currAt) / SNAPSHOT_MS, 0, 1);
      this.drawBarrier(snap.b);
      this.drawCrystals(snap);
      this.drawAreas(snap, time);
      this.drawEntities(snap);
      this.drawProjectiles(snap, alpha);
      this.drawUnits(snap, alpha, time);
      this.drawBushesOver();
      this.drawAim();
    } else {
      this.drawBushesOver();
    }
    this.fitCamera(false);
  }

  // ---------------------------------------------------------------- 수신

  private onSnapshot(snap: CompactRingSnapshot): void {
    this.prev = this.curr ?? snap;
    this.curr = snap;
    this.currAt = performance.now();
    const me = snap.u[this.mySlot];
    const alive = me ? readCompactUnit(me).hp > 0 : false;
    this.opts?.inputCtrl.setEnabled(snap.r < 0 && alive && this.ring !== null);
    this.opts?.hooks?.onHudUpdate?.(snap, this.mySlot);
    if (snap.r >= 0 && this.lastWinnerShown !== snap.r && this.ready) {
      this.lastWinnerShown = snap.r;
      const won = snap.r === this.mySlot;
      this.showBanner(won ? '승리!' : '패배', won ? '#feca57' : '#ff6b81', won ? '라운드를 가져왔어요' : '생명의 불꽃이 줄어들어요', 2600);
    }
  }

  private onMatchEvent(e: MatchEvent): void {
    this.opts?.hooks?.onEvent?.(e, this.mySlot);
    if (!this.ready) return;
    const now = this.time.now;
    switch (e.type) {
      case 'RING_START': {
        this.ring = e.ring;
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
        this.showBanner(`R${e.ring.round} · ${this.arena.name}`, '#ffffff', `vs ${oppName}`, 2200);
        break;
      }
      case 'PHASE':
        if (e.phase === 'PREP') {
          this.ring = null;
          this.curr = null;
          this.prev = null;
          this.clearLabels();
          this.opts?.inputCtrl.setEnabled(false);
        }
        break;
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

  private unitPos(slot: number): { x: number; y: number } | null {
    const cu = this.curr?.u[slot];
    if (!cu) return null;
    const u = readCompactUnit(cu);
    return { x: u.x, y: u.y };
  }

  /** 적이 보이는가: 은신 · 수풀 (같은 수풀 안이거나 가까우면 보임) */
  private isVisible(slot: number): boolean {
    if (slot === this.mySlot) return true;
    const cu = this.curr?.u[slot];
    if (!cu) return false;
    const u = readCompactUnit(cu);
    if (u.flags & STATUS_FLAG.STEALTH) return false;
    const me = this.unitPos(this.mySlot);
    for (const b of this.arena.bushes) {
      if (Math.hypot(u.x - b.x, u.y - b.y) > b.radiusPx) continue;
      if (!me) return false;
      const sameBush = Math.hypot(me.x - b.x, me.y - b.y) <= b.radiusPx;
      const close = Math.hypot(me.x - u.x, me.y - u.y) <= b.revealRangePx;
      return sameBush || close;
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
    return owner === this.mySlot ? MY_COLOR : ENEMY_COLOR;
  }

  private drawAreas(snap: CompactRingSnapshot, time: number): void {
    const g = this.dynG;
    for (const [, owner = -1, , x = 0, y = 0, radius = 0, delay10 = 0] of snap.a) {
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

  private drawEntities(snap: CompactRingSnapshot): void {
    const g = this.dynG;
    for (const e of decodeEntities(snap.z)) {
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
          break;
        case 'DEATH_KNIGHT':
          g.fillStyle(0x2f3542, 1).fillCircle(e.x, e.y, 16);
          g.lineStyle(3, c, 1).strokeCircle(e.x, e.y, 17);
          g.fillStyle(0x7bed9f, 1).fillCircle(e.x - 5, e.y - 3, 2.5).fillCircle(e.x + 5, e.y - 3, 2.5);
          if (e.extra > 0) this.bar(g, e.x, e.y - 26, 30, 4, e.radiusOrHp / e.extra, 0x7bed9f);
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
      // 숨어 있는 적이 쏜 투사체도 그린다 (보고 피할 수 있어야 하므로)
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
      const x = jumped ? u.x : Phaser.Math.Linear(pu.x, u.x, alpha);
      const y = jumped ? u.y : Phaser.Math.Linear(pu.y, u.y, alpha);
      const job = JOB_BY_CODE[u.jobCode] ?? 'vanguard';
      const pal = JOB_PALETTES[job];
      const mine = slot === this.mySlot;
      const label = this.labelOf(slot);
      const visible = this.isVisible(slot);
      const dead = u.hp <= 0;
      const stealthed = (u.flags & STATUS_FLAG.STEALTH) !== 0;
      const fx = this.fxOf(slot);

      if (!visible) {
        label.name.setVisible(false);
        label.status.setVisible(false);
        continue;
      }
      const bodyAlpha = dead ? 0.3 : stealthed ? 0.45 : 1;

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
      g.fillStyle(hexToInt(pal.secondary), bodyAlpha).fillCircle(x - Math.cos(u.facingRad) * 5, y - Math.sin(u.facingRad) * 5, R * 0.95);
      g.fillStyle(flash ? 0xffffff : hexToInt(pal.primary), bodyAlpha).fillCircle(x, y, R);
      g.lineStyle(2, 0x10121a, bodyAlpha).strokeCircle(x, y, R);

      // 무기 (바라보는 방향)
      const melee = JOBS[job].autoAttack.kind === 'MELEE_ARC';
      const fx2 = x + Math.cos(u.facingRad) * (R + 8);
      const fy2 = y + Math.sin(u.facingRad) * (R + 8);
      g.lineStyle(4, hexToInt(pal.accent), bodyAlpha).lineBetween(x + Math.cos(u.facingRad) * 6, y + Math.sin(u.facingRad) * 6, fx2, fy2);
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
      label.name.setVisible(!mine).setPosition(x, top - 3).setAlpha(bodyAlpha);
      const st = STATUS_LABELS.find(([flag]) => (u.flags & flag) !== 0);
      label.status.setVisible(!!st && !dead).setPosition(x, y + R + 6);
      if (st) label.status.setText(st[1]).setColor(st[2]);
    }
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
      const nameText = this.ring?.names?.[slot] ?? (slot === MATCH_RULES.ECHO_SLOT ? '영혼 잔상' : `플레이어 ${slot}`);
      const style = { fontFamily: 'system-ui, sans-serif', fontSize: '12px', color: '#ffffff', stroke: '#000000', strokeThickness: 3 };
      l = {
        name: this.add.text(0, 0, nameText, { ...style, color: slot === this.mySlot ? '#a5d8ff' : '#ffc9c9' }).setOrigin(0.5, 1).setDepth(50),
        status: this.add.text(0, 0, '', { ...style, fontSize: '11px', fontStyle: 'bold' }).setOrigin(0.5, 0).setDepth(50),
      };
      this.labels.set(slot, l);
    }
    return l;
  }

  private clearLabels(): void {
    for (const l of this.labels.values()) {
      l.name.destroy();
      l.status.destroy();
    }
    this.labels.clear();
  }

  private floatText(slot: number, text: string, color: string, size: number): void {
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
