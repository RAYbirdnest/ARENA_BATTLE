// =============================================================================
// 효과음 — 음원 파일 없이 Web Audio로 짧은 소리를 합성한다
//   (나중에 실제 음원을 넣을 때는 playSfx 안에서 파일 재생으로 바꾸면 된다)
// 브라우저 정책상 첫 클릭 · 키 입력 뒤에만 소리가 난다.
// =============================================================================

export type SfxName =
  | 'ui_click' | 'draft_pick' | 'prep_start' | 'combat_start'
  | 'auto_melee' | 'auto_ranged' | 'cast' | 'dash'
  | 'hit' | 'hit_crit' | 'hurt' | 'heal'
  | 'death' | 'round_win' | 'round_lose' | 'match_win' | 'match_end';

interface Tone {
  type: OscillatorType;
  from: number;
  to: number;
  dur: number;
  gain: number;
  delay?: number;
  noise?: boolean;
}

const SFX: Record<SfxName, Tone[]> = {
  ui_click: [{ type: 'square', from: 660, to: 520, dur: 0.05, gain: 0.05 }],
  draft_pick: [{ type: 'triangle', from: 520, to: 880, dur: 0.12, gain: 0.08 }, { type: 'triangle', from: 880, to: 1320, dur: 0.1, gain: 0.06, delay: 0.08 }],
  prep_start: [{ type: 'sine', from: 440, to: 440, dur: 0.12, gain: 0.07 }, { type: 'sine', from: 660, to: 660, dur: 0.16, gain: 0.07, delay: 0.12 }],
  combat_start: [{ type: 'sawtooth', from: 180, to: 360, dur: 0.25, gain: 0.06 }, { type: 'square', from: 360, to: 360, dur: 0.15, gain: 0.04, delay: 0.22 }],
  auto_melee: [{ type: 'triangle', from: 0, to: 0, dur: 0.06, gain: 0.05, noise: true }],
  auto_ranged: [{ type: 'square', from: 900, to: 500, dur: 0.05, gain: 0.025 }],
  cast: [{ type: 'sawtooth', from: 300, to: 900, dur: 0.14, gain: 0.045 }],
  dash: [{ type: 'triangle', from: 0, to: 0, dur: 0.12, gain: 0.06, noise: true }],
  hit: [{ type: 'square', from: 220, to: 110, dur: 0.07, gain: 0.05 }],
  hit_crit: [{ type: 'square', from: 440, to: 160, dur: 0.11, gain: 0.07 }],
  hurt: [{ type: 'sawtooth', from: 160, to: 70, dur: 0.1, gain: 0.07 }],
  heal: [{ type: 'sine', from: 600, to: 900, dur: 0.12, gain: 0.04 }],
  death: [{ type: 'sawtooth', from: 300, to: 40, dur: 0.5, gain: 0.08 }],
  round_win: [{ type: 'triangle', from: 523, to: 523, dur: 0.12, gain: 0.08 }, { type: 'triangle', from: 659, to: 659, dur: 0.12, gain: 0.08, delay: 0.12 }, { type: 'triangle', from: 784, to: 784, dur: 0.25, gain: 0.08, delay: 0.24 }],
  round_lose: [{ type: 'triangle', from: 392, to: 392, dur: 0.15, gain: 0.07 }, { type: 'triangle', from: 311, to: 311, dur: 0.3, gain: 0.07, delay: 0.15 }],
  match_win: [{ type: 'triangle', from: 523, to: 523, dur: 0.12, gain: 0.09 }, { type: 'triangle', from: 659, to: 659, dur: 0.12, gain: 0.09, delay: 0.12 }, { type: 'triangle', from: 784, to: 784, dur: 0.12, gain: 0.09, delay: 0.24 }, { type: 'triangle', from: 1047, to: 1047, dur: 0.4, gain: 0.09, delay: 0.36 }],
  match_end: [{ type: 'sine', from: 330, to: 330, dur: 0.2, gain: 0.07 }, { type: 'sine', from: 262, to: 262, dur: 0.4, gain: 0.07, delay: 0.2 }],
};

const MUTE_KEY = 'augmentia.muted';

class AudioManager {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastPlayed = new Map<SfxName, number>();
  muted = false;

  constructor() {
    try {
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      this.muted = false;
    }
    const unlock = () => {
      this.ensureContext();
      void this.ctx?.resume();
    };
    window.addEventListener('pointerdown', unlock, { passive: true });
    window.addEventListener('keydown', unlock);
  }

  /** 음원 파일을 쓰게 되면 여기서 미리 불러온다 (지금은 합성음이라 할 일 없음) */
  async preloadConfiguredAssets(): Promise<void> {}

  private volume = 0.8;

  /** 효과음 크기 0~1 (옵션 창) */
  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    if (this.master) this.master.gain.value = this.volume;
  }

  setMuted(on: boolean): void {
    this.muted = on;
    try {
      localStorage.setItem(MUTE_KEY, on ? '1' : '0');
    } catch {
      /* 무시 */
    }
  }

  private ensureContext(): void {
    if (this.ctx) return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    this.ctx = new Ctx();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.ctx.destination);
    const len = Math.floor(this.ctx.sampleRate * 0.3);
    this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  }

  playSfx(name: SfxName, minGapMs = 40): void {
    if (this.muted) return;
    this.ensureContext();
    const ctx = this.ctx;
    const master = this.master;
    if (!ctx || !master || ctx.state !== 'running') return;
    // 같은 소리가 한 프레임에 몰리면 시끄러우므로 간격 제한
    const nowMs = performance.now();
    if (nowMs - (this.lastPlayed.get(name) ?? 0) < minGapMs) return;
    this.lastPlayed.set(name, nowMs);

    for (const tone of SFX[name]) {
      const t0 = ctx.currentTime + (tone.delay ?? 0);
      const g = ctx.createGain();
      g.gain.setValueAtTime(tone.gain, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + tone.dur);
      g.connect(master);
      if (tone.noise && this.noiseBuf) {
        const src = ctx.createBufferSource();
        src.buffer = this.noiseBuf;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 1800;
        src.connect(filter).connect(g);
        src.start(t0);
        src.stop(t0 + tone.dur);
      } else {
        const osc = ctx.createOscillator();
        osc.type = tone.type;
        osc.frequency.setValueAtTime(Math.max(1, tone.from), t0);
        osc.frequency.exponentialRampToValueAtTime(Math.max(1, tone.to), t0 + tone.dur);
        osc.connect(g);
        osc.start(t0);
        osc.stop(t0 + tone.dur + 0.02);
      }
    }
  }
}

export const audioManager = new AudioManager();
