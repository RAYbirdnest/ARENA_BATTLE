// =============================================================================
// 전투 입력 → RingInput (20Hz 전송)
//
// PC:     WASD · 방향키 이동, 마우스 조준, Q · E · R 스킬, Space 대쉬, F 고유 비술
//         G 조명탄(공용). 스킬 키를 누르고 있으면 범위가 보이고, 떼면 마우스 쪽으로 시전 (Esc · 우클릭: 취소)
//         옵션에서 '누르면 바로'를 고르면 누르는 즉시 마우스 쪽으로 시전
// 모바일: 왼쪽 조이스틱 이동. 스킬 버튼을 끌면 방향 · 거리를 정해 범위를 보며 조준하고 떼면 시전,
//         끌지 않고 톡 누르면 캐릭터가 바라보는(이동하는) 방향으로 시전, 위쪽 ✕로 끌어다 놓으면 취소
// 평타: PC는 마우스 왼쪽 버튼을 누르고 있으면 마우스 쪽으로, 모바일은 공격 스틱을 누른 채 돌려서 방향을 정한다.
//       원거리 직업은 자동 사격(T · 🎯 버튼)을 켜면 마지막으로 조준한 방향(PC는 마우스 쪽)으로 계속 쏜다.
// 스킬 · 평타 모두 캐릭터를 자동으로 노리지 않는다 (직접 조준).
//
// 월드 좌표 변환 · 내 위치 · 적 위치는 ArenaScene이 setWorldBridge로 알려 준다.
// =============================================================================

import { SIM } from '@augmentia/shared/data/constants';
import { RingAction } from '@augmentia/shared/domain/ringState';
import { IMatchTransport } from '@augmentia/shared/protocol/transport';
import { JobId } from '@augmentia/shared/data/constants';
import { ArcaneArtId } from '@augmentia/shared/data/arcaneArts';
import { AimSlot, Indicator, indicatorFor, indicatorReach } from '../engine/skillIndicators';
import { settings } from '../settings';
import { isMeleeJob } from '@augmentia/shared/data/flare';

const isAimSlot = (v: string | undefined): v is AimSlot => v === 'Q' || v === 'E' || v === 'R' || v === 'ART' || v === 'FLARE';
/** 모바일: 이만큼(px) 안에서 떼면 톡 누른 것(자동 조준) */
const TOUCH_DEAD_PX = 16;
/** 모바일: 이만큼 끌면 사거리 끝 (옵션의 스킬 조준 감도로 나눔) */
const TOUCH_FULL_DRAG_PX = 100;
const fullDragPx = () => TOUCH_FULL_DRAG_PX / Math.max(0.3, settings.get().aimSensitivity);

type Aiming =
  | { slot: AimSlot; source: 'key'; code: string }
  | { slot: AimSlot; source: 'touch'; pointerId: number; ox: number; oy: number; dx: number; dy: number; overCancel: boolean };

/** 화면에 그릴 조준 미리보기 */
export interface AimPreview {
  slot: AimSlot;
  indicator: Indicator;
  /** 조준 지점 (월드) */
  point: { x: number; y: number };
  /** 모바일에서 끌지 않은 상태 (떼면 자동 조준) */
  quick: boolean;
  /** 취소 칸 위에 있음 */
  cancelling: boolean;
}

export interface WorldBridge {
  /** 브라우저 화면 좌표 → 결계 월드 좌표 */
  clientToWorld(clientX: number, clientY: number): { x: number; y: number } | null;
  myPosition(): { x: number; y: number } | null;
  enemyPosition(): { x: number; y: number } | null;
}

const KEY_TO_CAST: Record<string, AimSlot> = { KeyQ: 'Q', KeyE: 'E', KeyR: 'R', KeyF: 'ART', KeyG: 'FLARE' };
const MOVE_KEYS: Record<string, [number, number]> = {
  KeyW: [0, -1], ArrowUp: [0, -1],
  KeyS: [0, 1], ArrowDown: [0, 1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0],
  KeyD: [1, 0], ArrowRight: [1, 0],
};

export class InputController {
  private enabled = false;
  private seq = 0;
  private held = new Set<string>();
  private pending: RingAction[] = [];
  private pointer: { clientX: number; clientY: number } | null = null;
  private joy = { x: 0, y: 0, pointerId: -1 };
  private lastMoveDir = { x: 1, y: 0 };
  private bridge: WorldBridge | null = null;
  private sendTimer: number;
  private aiming: Aiming | null = null;
  private jobId: JobId = 'vanguard';
  private artId: ArcaneArtId = 'blink';
  private cancelEl: HTMLDivElement;
  private cleanups: (() => void)[] = [];
  /** PC: 마우스 왼쪽 버튼을 누르고 있음 (평타) */
  private mouseAttack = false;
  /** 모바일 공격 스틱 */
  private attackStick: { pointerId: number; ox: number; oy: number; dx: number; dy: number } | null = null;
  /** 마지막으로 평타를 조준한 방향 (자동 사격에 사용) */
  private lastAttackDir = { x: 1, y: 0 };
  /** 원거리 자동 사격 */
  private autoFire = false;
  /** 자동 사격이 켜지고 꺼질 때 (HUD 버튼 표시용) */
  onAutoFireChange: ((on: boolean) => void) | null = null;

  constructor(private readonly transport: IMatchTransport) {
    this.cancelEl = (document.getElementById('aim-cancel') as HTMLDivElement | null) ?? (() => {
      const el = document.createElement('div');
      el.id = 'aim-cancel';
      el.textContent = '✕ 취소';
      document.body.appendChild(el);
      return el;
    })();
    this.bindKeyboard();
    this.bindAttackStick();
    this.bindPointer();
    this.bindTouchControls();
    this.sendTimer = window.setInterval(() => this.flush(), 1000 / SIM.TICK_RATE);
  }

  setWorldBridge(bridge: WorldBridge): void {
    this.bridge = bridge;
  }

  /** 범위 표시에 쓰는 직업 · 비술 */
  setLoadout(jobId: JobId, artId: ArcaneArtId): void {
    this.jobId = jobId;
    this.artId = artId;
    if (isMeleeJob(jobId) && this.autoFire) this.setAutoFire(false);
  }

  /** 원거리 직업만: 자동 사격 켜기/끄기 */
  toggleAutoFire(): void {
    if (!isMeleeJob(this.jobId)) this.setAutoFire(!this.autoFire);
  }

  private setAutoFire(on: boolean): void {
    this.autoFire = on;
    this.onAutoFireChange?.(on);
  }

  get autoFireOn(): boolean {
    return this.autoFire;
  }

  /** 지금 평타를 누르고(또는 자동 사격 중) 있으면 그 방향 — 화면에 사거리 선을 그릴 때 */
  attackPreview(): { dirRad: number } | null {
    if (!this.enabled) return null;
    const a = this.attackState();
    return a.attack ? { dirRad: Math.atan2(a.dir.y, a.dir.x) } : null;
  }

  /** 지금 조준 중인 스킬의 범위 미리보기 (없으면 null) */
  aimPreview(): AimPreview | null {
    const a = this.aiming;
    if (!a || !this.enabled) return null;
    const indicator = indicatorFor(this.jobId, this.artId, a.slot);
    if (a.source === 'key') return { slot: a.slot, indicator, point: this.skillAimPoint(), quick: false, cancelling: false };
    const quick = Math.hypot(a.dx, a.dy) < TOUCH_DEAD_PX;
    return { slot: a.slot, indicator, point: quick ? this.quickPoint(indicator) : this.dragPoint(a, indicator), quick, cancelling: a.overCancel };
  }

  /** 전투 중에만 켠다 (정비 · 결과 화면에서는 입력을 보내지 않음) */
  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    this.pending = [];
    if (!on) {
      this.held.clear();
      this.cancelAim();
    }
  }

  destroy(): void {
    this.cancelAim();
    window.clearInterval(this.sendTimer);
    for (const off of this.cleanups) off();
    this.cleanups = [];
  }

  // ---------------------------------------------------------------- 입력 모으기

  private on<K extends keyof WindowEventMap>(target: Window, type: K, fn: (e: WindowEventMap[K]) => void): void;
  private on<K extends keyof HTMLElementEventMap>(target: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void): void;
  private on(target: Window | HTMLElement, type: string, fn: (e: Event) => void): void {
    target.addEventListener(type, fn as EventListener, { passive: false });
    this.cleanups.push(() => target.removeEventListener(type, fn as EventListener));
  }

  private isTyping(e: KeyboardEvent): boolean {
    const t = e.target as HTMLElement | null;
    return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
  }

  private bindKeyboard(): void {
    this.on(window, 'keydown', (e) => {
      if (!this.enabled || this.isTyping(e)) return;
      if (MOVE_KEYS[e.code]) {
        this.held.add(e.code);
        e.preventDefault();
        return;
      }
      if (e.repeat) return;
      const cast = KEY_TO_CAST[e.code];
      if (cast) {
        if (settings.get().castMode === 'press') {
          this.queueAim(cast, this.skillAimPoint()); // 누르면 바로 시전
        } else {
          // 누르고 있는 동안 범위 표시 (다른 스킬 키를 누르면 그 스킬로 바뀜)
          this.aiming = { slot: cast, source: 'key', code: e.code };
        }
        e.preventDefault();
      } else if (e.code === 'Space') {
        this.queueDash();
        e.preventDefault();
      } else if (e.code === 'Escape') {
        this.cancelAim();
      } else if (e.code === 'KeyT') {
        this.toggleAutoFire();
      }
    });
    this.on(window, 'keyup', (e) => {
      this.held.delete(e.code);
      const a = this.aiming;
      if (a?.source === 'key' && a.code === e.code) {
        this.aiming = null;
        if (this.enabled) this.queueAim(a.slot, this.skillAimPoint());
      }
    });
    this.on(window, 'blur', () => {
      this.held.clear();
      this.cancelAim();
      this.mouseAttack = false;
    });
    // 우클릭: 조준 취소
    this.on(window, 'contextmenu', (e) => {
      if (this.aiming) {
        e.preventDefault();
        this.cancelAim();
      }
    });
  }

  private bindPointer(): void {
    this.on(window, 'pointermove', (e) => {
      if (e.pointerType === 'mouse') this.pointer = { clientX: e.clientX, clientY: e.clientY };
    });
    this.on(window, 'pointerdown', (e) => {
      document.body.classList.toggle('input-touch', e.pointerType === 'touch');
      document.body.classList.toggle('input-pc', e.pointerType !== 'touch');
      if (e.pointerType === 'mouse' && e.button === 2 && this.aiming) this.cancelAim();
      if (e.pointerType === 'mouse' && e.button === 0 && e.target instanceof HTMLCanvasElement && this.enabled) this.mouseAttack = true;
    });
    this.on(window, 'pointerup', (e) => {
      if (e.pointerType === 'mouse' && e.button === 0) this.mouseAttack = false;
    });
  }

  private bindTouchControls(): void {
    const zone = document.getElementById('mobile-joy-zone');
    const knob = document.getElementById('mobile-joy-knob');
    const area = document.getElementById('mobile-joy-area');
    if (zone && knob) {
      // 조이스틱 중심: 고정이면 원의 중심, 따라오는 조이스틱이면 처음 누른 자리
      let cx = 0;
      let cy = 0;
      /** 따라오는 조이스틱으로 옮기기 전 원래 자리 (놓으면 되돌림) */
      let restStyle: string | null | undefined;
      const move = (e: PointerEvent) => {
        if (e.pointerId !== this.joy.pointerId) return;
        const half = zone.offsetWidth / 2;
        const max = (half - 20) / Math.max(0.3, settings.get().joystickSensitivity);
        let dx = e.clientX - cx;
        let dy = e.clientY - cy;
        const len = Math.hypot(dx, dy);
        if (len > max) { dx = (dx / len) * max; dy = (dy / len) * max; }
        // 감도를 높이면 조금만 밀어도 최고 속도 — 손잡이는 바깥 원까지만 그린다
        const knobMax = half - 20;
        const kk = Math.min(1, knobMax / Math.max(1, Math.hypot(dx, dy)));
        knob.style.transform = `translate(${dx * kk}px, ${dy * kk}px)`;
        const dead = 0.18;
        const nx = dx / max;
        const ny = dy / max;
        this.joy.x = Math.hypot(nx, ny) < dead ? 0 : nx;
        this.joy.y = Math.hypot(nx, ny) < dead ? 0 : ny;
        e.preventDefault();
      };
      const end = (e: PointerEvent) => {
        if (e.pointerId !== this.joy.pointerId) return;
        this.joy = { x: 0, y: 0, pointerId: -1 };
        knob.style.transform = '';
        if (restStyle !== undefined) {
          if (restStyle === null) zone.removeAttribute('style');
          else zone.setAttribute('style', restStyle);
          restStyle = undefined;
          zone.classList.remove('floating-on');
        }
      };
      const start = (e: PointerEvent, target: HTMLElement, floating: boolean) => {
        if (this.joy.pointerId !== -1) return;
        this.joy.pointerId = e.pointerId;
        if (floating) {
          restStyle = zone.getAttribute('style');
          const half = zone.offsetWidth / 2;
          zone.style.position = 'fixed';
          zone.style.left = `${e.clientX - half}px`;
          zone.style.top = `${e.clientY - half}px`;
          zone.style.right = 'auto';
          zone.style.bottom = 'auto';
          zone.classList.add('floating-on');
          cx = e.clientX;
          cy = e.clientY;
        } else {
          const rect = zone.getBoundingClientRect();
          cx = rect.left + rect.width / 2;
          cy = rect.top + rect.height / 2;
        }
        try {
          target.setPointerCapture(e.pointerId);
        } catch {
          /* 캡처를 못 해도 영역 안에서는 동작 */
        }
        move(e);
      };
      this.on(zone, 'pointerdown', (e) => start(e, zone, false));
      this.on(zone, 'pointermove', move);
      this.on(zone, 'pointerup', end);
      this.on(zone, 'pointercancel', end);
      if (area) {
        this.on(area, 'pointerdown', (e) => {
          e.preventDefault();
          start(e, area, true);
        });
        this.on(area, 'pointermove', move);
        this.on(area, 'pointerup', end);
        this.on(area, 'pointercancel', end);
      }
    }

    document.querySelectorAll<HTMLElement>('[data-skill-slot]').forEach((btn) => {
      this.on(btn, 'pointerdown', (e) => {
        e.preventDefault();
        if (!this.enabled) return;
        const slot = btn.dataset.skillSlot;
        if (slot === 'DASH') {
          this.queueDash();
          return;
        }
        if (!isAimSlot(slot)) return;
        const r = btn.getBoundingClientRect();
        this.aiming = { slot, source: 'touch', pointerId: e.pointerId, ox: r.left + r.width / 2, oy: r.top + r.height / 2, dx: 0, dy: 0, overCancel: false };
        try {
          btn.setPointerCapture(e.pointerId);
        } catch {
          /* 캡처를 못 하면 버튼 밖으로 끌 때 놓칠 수 있다 */
        }
      });
      this.on(btn, 'pointermove', (e) => {
        const a = this.aiming;
        if (a?.source !== 'touch' || a.pointerId !== e.pointerId) return;
        a.dx = e.clientX - a.ox;
        a.dy = e.clientY - a.oy;
        const dragging = Math.hypot(a.dx, a.dy) >= TOUCH_DEAD_PX;
        const cr = this.cancelEl.getBoundingClientRect();
        a.overCancel = dragging && e.clientX >= cr.left && e.clientX <= cr.right && e.clientY >= cr.top && e.clientY <= cr.bottom;
        this.cancelEl.classList.toggle('show', dragging);
        this.cancelEl.classList.toggle('hot', a.overCancel);
        e.preventDefault();
      });
      this.on(btn, 'pointerup', (e) => {
        const a = this.aiming;
        if (a?.source !== 'touch' || a.pointerId !== e.pointerId) return;
        this.cancelAim();
        if (!this.enabled || a.overCancel) return;
        const ind = indicatorFor(this.jobId, this.artId, a.slot);
        // 톡: 바라보는 방향으로 · 끌기: 끈 방향 · 거리로
        this.queueAim(a.slot, Math.hypot(a.dx, a.dy) < TOUCH_DEAD_PX ? this.quickPoint(ind) : this.dragPoint(a, ind));
      });
      this.on(btn, 'pointercancel', (e) => {
        const a = this.aiming;
        if (a?.source === 'touch' && a.pointerId === e.pointerId) this.cancelAim();
      });
    });
  }

  /** 모바일 공격 스틱: 누른 채 돌리면 그 방향으로 평타 (끌지 않으면 바라보는 방향) */
  private bindAttackStick(): void {
    const stick = document.getElementById('mobile-attack');
    const knob = document.getElementById('mobile-attack-knob');
    if (!stick) return;
    this.on(stick, 'pointerdown', (e) => {
      e.preventDefault();
      if (!this.enabled) return;
      const r = stick.getBoundingClientRect();
      this.attackStick = { pointerId: e.pointerId, ox: r.left + r.width / 2, oy: r.top + r.height / 2, dx: 0, dy: 0 };
      try {
        stick.setPointerCapture(e.pointerId);
      } catch {
        /* 캡처를 못 하면 버튼 밖으로 끌 때 놓칠 수 있다 */
      }
    });
    this.on(stick, 'pointermove', (e) => {
      const a = this.attackStick;
      if (!a || a.pointerId !== e.pointerId) return;
      a.dx = e.clientX - a.ox;
      a.dy = e.clientY - a.oy;
      const len = Math.hypot(a.dx, a.dy);
      const lim = Math.max(20, stick.offsetWidth * 0.34);
      if (knob) knob.style.transform = len > 0 ? `translate(${(a.dx / len) * Math.min(len, lim)}px, ${(a.dy / len) * Math.min(len, lim)}px)` : '';
      e.preventDefault();
    });
    const end = (e: PointerEvent) => {
      if (this.attackStick?.pointerId !== e.pointerId) return;
      this.attackStick = null;
      if (knob) knob.style.transform = '';
    };
    this.on(stick, 'pointerup', end);
    this.on(stick, 'pointercancel', end);
  }

  /** 이번 틱 평타: 누르고 있는가 · 방향 */
  private attackState(): { attack: boolean; dir: { x: number; y: number } } {
    const me = this.bridge?.myPosition() ?? null;
    const st = this.attackStick;
    if (st) {
      const len = Math.hypot(st.dx, st.dy);
      const dead = TOUCH_DEAD_PX / Math.max(0.3, settings.get().aimSensitivity);
      if (len >= dead) this.lastAttackDir = { x: st.dx / len, y: st.dy / len };
      else if (!this.autoFire) this.lastAttackDir = { ...this.lastMoveDir };
      return { attack: true, dir: this.lastAttackDir };
    }
    const mouseDir = (): { x: number; y: number } | null => {
      if (!this.pointer || !this.bridge || !me) return null;
      const w = this.bridge.clientToWorld(this.pointer.clientX, this.pointer.clientY);
      if (!w) return null;
      const len = Math.hypot(w.x - me.x, w.y - me.y);
      return len > 1 ? { x: (w.x - me.x) / len, y: (w.y - me.y) / len } : null;
    };
    if (this.mouseAttack) {
      const d = mouseDir();
      if (d) this.lastAttackDir = d;
      return { attack: true, dir: this.lastAttackDir };
    }
    if (this.autoFire && !isMeleeJob(this.jobId)) {
      // PC는 마우스가 곧 조준이라 마우스 쪽, 모바일은 마지막으로 조준한 방향
      const d = mouseDir();
      if (d) this.lastAttackDir = d;
      return { attack: true, dir: this.lastAttackDir };
    }
    return { attack: false, dir: this.lastAttackDir };
  }

  private cancelAim(): void {
    this.aiming = null;
    this.cancelEl.classList.remove('show', 'hot');
  }

  /** 모바일 드래그 → 월드 조준 지점: 방향은 끈 방향, 땅 찍기 스킬은 끈 거리만큼 사거리 안에서 */
  private dragPoint(a: Extract<Aiming, { source: 'touch' }>, ind: Indicator): { x: number; y: number } {
    const me = this.bridge?.myPosition() ?? { x: 0, y: 0 };
    const len = Math.hypot(a.dx, a.dy) || 1;
    const reach = indicatorReach(ind) || 120;
    const frac = ind.kind === 'POINT' ? Math.min(1, len / fullDragPx()) : 1;
    return { x: me.x + (a.dx / len) * reach * frac, y: me.y + (a.dy / len) * reach * frac };
  }

  /** 모바일 톡 누르기: 캐릭터가 이동하는(바라보는) 방향으로 (적을 자동으로 노리지 않음) */
  private quickPoint(ind: Indicator): { x: number; y: number } {
    const me = this.bridge?.myPosition() ?? { x: 0, y: 0 };
    const reach = indicatorReach(ind) || 120;
    return { x: me.x + this.lastMoveDir.x * reach, y: me.y + this.lastMoveDir.y * reach };
  }

  // ---------------------------------------------------------------- 행동 만들기

  /** 지금 누르고 있는 이동 방향 (길이 0~1). 온라인 참가자 화면의 이동 예측용 */
  moveIntent(): { x: number; y: number } {
    return this.enabled ? this.moveVector() : { x: 0, y: 0 };
  }

  private moveVector(): { x: number; y: number } {
    let x = this.joy.x;
    let y = this.joy.y;
    for (const code of this.held) {
      const v = MOVE_KEYS[code];
      if (v) { x += v[0]; y += v[1]; }
    }
    const len = Math.hypot(x, y);
    if (len > 1) { x /= len; y /= len; }
    if (len > 0.01) this.lastMoveDir = { x: x / Math.max(len, 1e-6), y: y / Math.max(len, 1e-6) };
    return { x, y };
  }

  /**
   * 바라보는 지점 (서버로 보내는 조준 = 시야 방향): 마우스 → 월드.
   * 마우스가 없으면(모바일) 보이는 적 쪽을 바라보고, 없으면 이동 방향 — 시야만 따라가고 스킬 조준에는 쓰지 않는다.
   */
  private aimPoint(): { x: number; y: number } {
    const me = this.bridge?.myPosition() ?? { x: 0, y: 0 };
    const enemy = this.bridge?.enemyPosition() ?? null;
    if (this.pointer && this.bridge) {
      const w = this.bridge.clientToWorld(this.pointer.clientX, this.pointer.clientY);
      if (w) return w;
    }
    if (enemy) return enemy;
    return { x: me.x + this.lastMoveDir.x * 120, y: me.y + this.lastMoveDir.y * 120 };
  }

  /** 스킬 조준 지점: 마우스, 없으면 이동 방향 앞 (적 위치는 쓰지 않음) */
  private skillAimPoint(): { x: number; y: number } {
    if (this.pointer && this.bridge) {
      const w = this.bridge.clientToWorld(this.pointer.clientX, this.pointer.clientY);
      if (w) return w;
    }
    const me = this.bridge?.myPosition() ?? { x: 0, y: 0 };
    return { x: me.x + this.lastMoveDir.x * 120, y: me.y + this.lastMoveDir.y * 120 };
  }

  private queueAim(slot: AimSlot, p: { x: number; y: number }): void {
    const aimX = Math.round(p.x);
    const aimY = Math.round(p.y);
    this.pending.push(slot === 'FLARE' ? { kind: 'FLARE', aimX, aimY } : { kind: 'CAST', slot, aimX, aimY });
  }

  private queueDash(): void {
    const mv = this.moveVector();
    let dx = mv.x;
    let dy = mv.y;
    if (Math.hypot(dx, dy) < 0.1) {
      // 서 있으면 마우스(모바일은 마지막 이동) 방향으로 — 적을 자동으로 향하지 않음
      const me = this.bridge?.myPosition();
      const aim = this.skillAimPoint();
      if (me) { dx = aim.x - me.x; dy = aim.y - me.y; }
    }
    const len = Math.hypot(dx, dy) || 1;
    this.pending.push({ kind: 'DASH', dirX: dx / len, dirY: dy / len });
  }

  private flush(): void {
    if (!this.enabled) return;
    const mv = this.moveVector();
    const aim = this.aimPoint();
    this.transport.sendInput({
      seq: ++this.seq,
      moveX: mv.x,
      moveY: mv.y,
      aimX: Math.round(aim.x),
      aimY: Math.round(aim.y),
      actions: this.pending,
      ...(() => {
        const a = this.attackState();
        return a.attack ? { attack: true, attackDirX: Math.round(a.dir.x * 1000) / 1000, attackDirY: Math.round(a.dir.y * 1000) / 1000 } : {};
      })(),
    });
    this.pending = [];
  }
}
