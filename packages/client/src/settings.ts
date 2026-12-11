// =============================================================================
// 게임 옵션 — 이 브라우저에 저장 (localStorage). 바뀌면 구독한 곳(카메라 · 소리 · 입력)이 바로 반영한다.
// =============================================================================

export interface GameSettings {
  /** 효과음 크기 0~1 */
  volume: number;
  muted: boolean;
  /** 카메라가 캐릭터를 따라가는 빠르기 (부드럽게 = 멀미가 덜함) */
  cameraFollow: 'smooth' | 'normal' | 'snappy';
  /** 바라보는 쪽을 조금 더 보여 주기 */
  cameraLookAhead: boolean;
  /** 화면 확대 */
  zoom: 'near' | 'normal' | 'far';
  /** PC 스킬 시전: 누르고 있으면 범위 표시 → 떼면 시전 / 누르는 즉시 시전 */
  castMode: 'release' | 'press';
  /** 피해 · 회복 숫자 표시 */
  showDamageNumbers: boolean;
  /** 스킬 · 아이템 설명 툴팁 */
  showTooltips: boolean;
  /** 모바일 스킬 · 공격 조준 감도 (높을수록 조금만 끌어도 멀리 · 방향이 빨리 잡힘) 0.5~2 */
  aimSensitivity: number;
  /** 모바일 이동 조이스틱 감도 (높을수록 조금만 밀어도 최고 속도) 0.5~2 */
  joystickSensitivity: number;
  /** 인게임 빠른 채팅 · 말풍선 보기 (내 것은 항상 보임) */
  showChat: boolean;
  /** 채팅 욕설 가리기 */
  chatFilter: boolean;
  /** 모바일 화면 방향 고정 (전체 화면 · 홈 화면 앱에서만 적용) */
  orientation: 'auto' | 'landscape' | 'portrait';
  /** 모바일에서 경기를 시작하면 전체 화면으로 */
  autoFullscreen: boolean;
}

export const DEFAULT_SETTINGS: GameSettings = {
  volume: 0.8,
  muted: false,
  cameraFollow: 'smooth',
  cameraLookAhead: true,
  zoom: 'normal',
  castMode: 'release',
  showDamageNumbers: true,
  showTooltips: true,
  aimSensitivity: 1,
  joystickSensitivity: 1,
  showChat: true,
  chatFilter: true,
  orientation: 'auto',
  autoFullscreen: true,
};

const KEY = 'augmentia.settings.v1';
const OLD_MUTE_KEY = 'augmentia.muted';

function load(): GameSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<GameSettings>) };
    // 예전 음소거 설정 이어받기
    return { ...DEFAULT_SETTINGS, muted: localStorage.getItem(OLD_MUTE_KEY) === '1' };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

type Listener = (s: GameSettings) => void;

class SettingsStore {
  private value: GameSettings = load();
  private listeners = new Set<Listener>();

  get(): GameSettings {
    return this.value;
  }

  set(patch: Partial<GameSettings>): void {
    this.value = { ...this.value, ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(this.value));
    } catch {
      /* 저장 못 해도 이번 접속 동안은 적용 */
    }
    for (const l of this.listeners) l(this.value);
  }

  reset(): void {
    this.set({ ...DEFAULT_SETTINGS });
  }

  /** 구독하면 지금 값으로 한 번 바로 불린다. 반환값을 부르면 구독 해제 */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    fn(this.value);
    return () => this.listeners.delete(fn);
  }
}

export const settings = new SettingsStore();

/** 카메라 따라가기 시간 상수(초): [위치, 미리 보기] */
export function cameraTaus(s: GameSettings): { pos: number; look: number } {
  return s.cameraFollow === 'smooth' ? { pos: 0.45, look: 1.1 } : s.cameraFollow === 'normal' ? { pos: 0.3, look: 0.8 } : { pos: 0.15, look: 0.45 };
}

/** 화면 짧은 변에 담을 월드 지름 배율 */
export function zoomFactor(s: GameSettings): number {
  return s.zoom === 'near' ? 0.85 : s.zoom === 'far' ? 1.2 : 1;
}
