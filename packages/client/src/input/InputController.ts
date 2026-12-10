// =============================================================================
// 전투 입력 → RingInput (20Hz 전송)
//
// PC:     WASD · 방향키 이동, 마우스 조준, Q · E · R 스킬, Space 대쉬, F 고유 비술
//         스킬은 누르는 즉시 마우스 위치로 시전 (빠른 시전)
// 모바일: 왼쪽 조이스틱 이동, 오른쪽 버튼은 가장 가까운 적에게 자동 조준(quickTap)
//
// 월드 좌표 변환 · 내 위치 · 적 위치는 ArenaScene이 setWorldBridge로 알려 준다.
// =============================================================================

import { SIM } from '@augmentia/shared/data/constants';
import { RingAction } from '@augmentia/shared/domain/ringState';
import { IMatchTransport } from '@augmentia/shared/protocol/transport';

type CastSlot = 'Q' | 'E' | 'R' | 'ART';

export interface WorldBridge {
  /** 브라우저 화면 좌표 → 결계 월드 좌표 */
  clientToWorld(clientX: number, clientY: number): { x: number; y: number } | null;
  myPosition(): { x: number; y: number } | null;
  enemyPosition(): { x: number; y: number } | null;
}

const KEY_TO_CAST: Record<string, CastSlot> = { KeyQ: 'Q', KeyE: 'E', KeyR: 'R', KeyF: 'ART' };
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
  private cleanups: (() => void)[] = [];

  constructor(private readonly transport: IMatchTransport) {
    this.bindKeyboard();
    this.bindPointer();
    this.bindTouchControls();
    this.sendTimer = window.setInterval(() => this.flush(), 1000 / SIM.TICK_RATE);
  }

  setWorldBridge(bridge: WorldBridge): void {
    this.bridge = bridge;
  }

  /** 전투 중에만 켠다 (정비 · 결과 화면에서는 입력을 보내지 않음) */
  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    this.pending = [];
    if (!on) this.held.clear();
  }

  destroy(): void {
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
        this.queueCast(cast, false);
        e.preventDefault();
      } else if (e.code === 'Space') {
        this.queueDash();
        e.preventDefault();
      }
    });
    this.on(window, 'keyup', (e) => {
      this.held.delete(e.code);
    });
    this.on(window, 'blur', () => this.held.clear());
  }

  private bindPointer(): void {
    this.on(window, 'pointermove', (e) => {
      if (e.pointerType === 'mouse') this.pointer = { clientX: e.clientX, clientY: e.clientY };
    });
    this.on(window, 'pointerdown', (e) => {
      document.body.classList.toggle('input-touch', e.pointerType === 'touch');
      document.body.classList.toggle('input-pc', e.pointerType !== 'touch');
    });
  }

  private bindTouchControls(): void {
    const zone = document.getElementById('mobile-joy-zone');
    const knob = document.getElementById('mobile-joy-knob');
    if (zone && knob) {
      const move = (e: PointerEvent) => {
        if (e.pointerId !== this.joy.pointerId) return;
        const rect = zone.getBoundingClientRect();
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const max = rect.width / 2 - 20;
        let dx = e.clientX - cx;
        let dy = e.clientY - cy;
        const len = Math.hypot(dx, dy);
        if (len > max) { dx = (dx / len) * max; dy = (dy / len) * max; }
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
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
      };
      this.on(zone, 'pointerdown', (e) => {
        this.joy.pointerId = e.pointerId;
        try {
          zone.setPointerCapture(e.pointerId);
        } catch {
          /* 캡처를 못 해도 zone 안에서는 동작 */
        }
        move(e);
      });
      this.on(zone, 'pointermove', move);
      this.on(zone, 'pointerup', end);
      this.on(zone, 'pointercancel', end);
    }

    document.querySelectorAll<HTMLElement>('[data-skill-slot]').forEach((btn) => {
      this.on(btn, 'pointerdown', (e) => {
        e.preventDefault();
        if (!this.enabled) return;
        const slot = btn.dataset.skillSlot;
        if (slot === 'DASH') this.queueDash();
        else if (slot === 'Q' || slot === 'E' || slot === 'R' || slot === 'ART') this.queueCast(slot, true);
      });
    });
  }

  // ---------------------------------------------------------------- 행동 만들기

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

  /** 조준 지점: 마우스 → 월드, 없으면(모바일) 적 위치 → 이동 방향 앞 */
  private aimPoint(preferEnemy: boolean): { x: number; y: number } {
    const me = this.bridge?.myPosition() ?? { x: 0, y: 0 };
    const enemy = this.bridge?.enemyPosition() ?? null;
    if (preferEnemy && enemy) return enemy;
    if (this.pointer && this.bridge) {
      const w = this.bridge.clientToWorld(this.pointer.clientX, this.pointer.clientY);
      if (w) return w;
    }
    if (enemy) return enemy;
    return { x: me.x + this.lastMoveDir.x * 120, y: me.y + this.lastMoveDir.y * 120 };
  }

  private queueCast(slot: CastSlot, touch: boolean): void {
    const aim = this.aimPoint(touch);
    this.pending.push({ kind: 'CAST', slot, aimX: Math.round(aim.x), aimY: Math.round(aim.y), quickTap: touch });
  }

  private queueDash(): void {
    const mv = this.moveVector();
    let dx = mv.x;
    let dy = mv.y;
    if (Math.hypot(dx, dy) < 0.1) {
      // 서 있으면 조준 방향으로
      const me = this.bridge?.myPosition();
      const aim = this.aimPoint(false);
      if (me) { dx = aim.x - me.x; dy = aim.y - me.y; }
    }
    const len = Math.hypot(dx, dy) || 1;
    this.pending.push({ kind: 'DASH', dirX: dx / len, dirY: dy / len });
  }

  private flush(): void {
    if (!this.enabled) return;
    const mv = this.moveVector();
    const aim = this.aimPoint(false);
    this.transport.sendInput({
      seq: ++this.seq,
      moveX: mv.x,
      moveY: mv.y,
      aimX: Math.round(aim.x),
      aimY: Math.round(aim.y),
      actions: this.pending,
    });
    this.pending = [];
  }
}
