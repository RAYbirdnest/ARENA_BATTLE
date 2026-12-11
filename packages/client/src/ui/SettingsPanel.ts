import '../styles/settings.css';
import { GameSettings, settings } from '../settings';
import { controlLayout } from './ControlLayout';

// =============================================================================
// 옵션 창 — 로비 상단 ⚙️ · 경기 중 상단 ⚙️ 에서 연다. Esc · 바깥 누르기 · 닫기로 닫힌다.
// =============================================================================

type Choice<K extends keyof GameSettings> = { key: K; label: string; options: [GameSettings[K], string][]; hint?: string };

const CHOICES: Choice<'cameraFollow' | 'zoom' | 'castMode' | 'orientation'>[] = [
  { key: 'cameraFollow', label: '카메라 따라가기', options: [['smooth', '부드럽게'], ['normal', '보통'], ['snappy', '빠르게']], hint: '부드럽게 할수록 화면 흔들림(멀미)이 줄어요' },
  { key: 'zoom', label: '화면 확대', options: [['near', '가깝게'], ['normal', '보통'], ['far', '멀리']] },
  { key: 'castMode', label: '스킬 시전 (PC)', options: [['release', '누르고 떼기'], ['press', '누르면 바로']], hint: '누르고 떼기: 누르는 동안 범위가 보이고 떼면 시전' },
  { key: 'orientation', label: '화면 방향 (모바일)', options: [['auto', '자동'], ['landscape', '가로'], ['portrait', '세로']], hint: '전체 화면이나 홈 화면 앱에서만 고정돼요' },
];

const TOGGLES: { key: 'cameraLookAhead' | 'showDamageNumbers' | 'showTooltips' | 'showChat' | 'chatFilter' | 'autoFullscreen'; label: string }[] = [
  { key: 'cameraLookAhead', label: '바라보는 쪽 미리 보기' },
  { key: 'showDamageNumbers', label: '피해 숫자 표시' },
  { key: 'showTooltips', label: '설명 툴팁' },
  { key: 'showChat', label: '인게임 채팅 · 말풍선 보기' },
  { key: 'chatFilter', label: '채팅 욕설 가리기' },
  { key: 'autoFullscreen', label: '경기 시작 때 전체 화면 (모바일)' },
];

export class SettingsPanel {
  private root: HTMLDivElement;

  constructor() {
    this.root = document.createElement('div');
    this.root.id = 'settings-overlay';
    this.root.addEventListener('pointerdown', (e) => {
      if (e.target === this.root) this.close();
    });
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Escape' && this.isOpen()) this.close();
    });
    document.body.appendChild(this.root);
  }

  isOpen(): boolean {
    return this.root.classList.contains('open');
  }

  open(): void {
    this.render();
    this.root.classList.add('open');
  }

  close(): void {
    this.root.classList.remove('open');
  }

  toggle(): void {
    if (this.isOpen()) this.close();
    else this.open();
  }

  private render(): void {
    const s = settings.get();
    this.root.innerHTML = `
      <div class="set-panel" role="dialog" aria-label="옵션">
        <div class="set-head"><strong>⚙️ 옵션</strong><button class="set-close" data-close>닫기</button></div>

        <section>
          <h4>🔊 소리</h4>
          <label class="set-row">
            <span>효과음 크기 <em id="set-vol-val">${Math.round(s.volume * 100)}%</em></span>
            <input type="range" min="0" max="100" step="5" value="${Math.round(s.volume * 100)}" data-volume />
          </label>
          <label class="set-row set-toggle"><span>음소거</span><input type="checkbox" data-toggle="muted" ${s.muted ? 'checked' : ''} /></label>
        </section>

        <section>
          <h4>🎥 카메라 · 화면</h4>
          ${CHOICES.slice(0, 2).map((c) => this.choiceRow(c, s)).join('')}
          ${this.choiceRow(CHOICES[3]!, s)}
          ${this.toggleRow(TOGGLES[TOGGLES.length - 1]!, s)}
          <div class="set-row set-help set-fs"><button class="set-help-btn" data-fullscreen>⛶ 전체 화면 켜기 · 끄기</button></div>
          ${this.toggleRow(TOGGLES[0]!, s)}
        </section>

        <section>
          <h4>🎮 조작</h4>
          ${this.choiceRow(CHOICES[2]!, s)}
          ${this.sliderRow('aimSensitivity', '스킬 · 공격 조준 감도 (모바일)', '높을수록 조금만 끌어도 멀리 조준돼요', s.aimSensitivity)}
          ${this.sliderRow('joystickSensitivity', '이동 조이스틱 감도 (모바일)', '높을수록 조금만 밀어도 최고 속도로 움직여요', s.joystickSensitivity)}
          <div class="set-row set-help">
            <button class="set-help-btn" data-edit-controls>📱 모바일 버튼 배치 편집</button>
          </div>
          <small class="set-note">위치 · 크기 · 투명도 · 따라오는 조이스틱. 이 기기에 저장돼요.</small>
        </section>

        <section>
          <h4>🖥️ 표시</h4>
          ${TOGGLES.slice(1, -1).map((t) => this.toggleRow(t, s)).join('')}
        </section>

        <section>
          <h4>📖 도움말</h4>
          <div class="set-row set-help">
            <button class="set-help-btn" data-open-guide>게임 가이드 보기</button>
          </div>
        </section>

        <div class="set-foot"><button class="set-reset" data-reset>기본값으로</button></div>
      </div>
    `;
    this.bind();
  }

  private choiceRow(c: Choice<'cameraFollow' | 'zoom' | 'castMode' | 'orientation'>, s: GameSettings): string {
    return `
      <div class="set-row">
        <span>${c.label}${c.hint ? `<small>${c.hint}</small>` : ''}</span>
        <div class="set-seg">
          ${c.options.map(([v, label]) => `<button class="${s[c.key] === v ? 'on' : ''}" data-choice="${c.key}" data-value="${v}">${label}</button>`).join('')}
        </div>
      </div>`;
  }

  private sliderRow(key: 'aimSensitivity' | 'joystickSensitivity', label: string, hint: string, v: number): string {
    return `
      <label class="set-row">
        <span>${label} <em data-sens-val="${key}">${v.toFixed(1)}</em><small>${hint}</small></span>
        <input type="range" min="0.5" max="2" step="0.1" value="${v}" data-sens="${key}" />
      </label>`;
  }

  private toggleRow(t: (typeof TOGGLES)[number], s: GameSettings): string {
    return `<label class="set-row set-toggle"><span>${t.label}</span><input type="checkbox" data-toggle="${t.key}" ${s[t.key] ? 'checked' : ''} /></label>`;
  }

  private bind(): void {
    this.root.querySelector('[data-close]')?.addEventListener('click', () => this.close());
    // 가이드는 문서 전체의 [data-open-guide] 처리(main.ts)가 연다. 옵션 창은 닫아 준다
    this.root.querySelector('[data-open-guide]')?.addEventListener('click', () => this.close());
    this.root.querySelector('[data-edit-controls]')?.addEventListener('click', () => {
      this.close();
      controlLayout.openEditor();
    });

    this.root.querySelector('[data-reset]')?.addEventListener('click', () => {
      settings.reset();
      this.render();
    });
    const vol = this.root.querySelector<HTMLInputElement>('[data-volume]');
    vol?.addEventListener('input', () => {
      const v = Number(vol.value) / 100;
      settings.set({ volume: v, muted: v === 0 }); // 0이면 음소거, 올리면 음소거 해제
      const label = this.root.querySelector('#set-vol-val');
      if (label) label.textContent = `${vol.value}%`;
      const mute = this.root.querySelector<HTMLInputElement>('[data-toggle="muted"]');
      if (mute) mute.checked = settings.get().muted;
    });
    this.root.querySelectorAll<HTMLInputElement>('[data-sens]').forEach((el) => {
      el.addEventListener('input', () => {
        const key = el.dataset.sens as 'aimSensitivity' | 'joystickSensitivity';
        settings.set({ [key]: Number(el.value) } as Partial<GameSettings>);
        const label = this.root.querySelector(`[data-sens-val="${key}"]`);
        if (label) label.textContent = Number(el.value).toFixed(1);
      });
    });
    this.root.querySelectorAll<HTMLInputElement>('[data-toggle]').forEach((el) => {
      el.addEventListener('change', () => settings.set({ [el.dataset.toggle as string]: el.checked } as Partial<GameSettings>));
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-choice]').forEach((el) => {
      el.addEventListener('click', () => {
        settings.set({ [el.dataset.choice as string]: el.dataset.value } as Partial<GameSettings>);
        this.render();
      });
    });
  }
}
