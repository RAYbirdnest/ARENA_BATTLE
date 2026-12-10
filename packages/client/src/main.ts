import './styles/base.css';
import './styles/hud.css';
import Phaser from 'phaser';
import { JobId } from '@augmentia/shared/data/constants';
import { CompactRingSnapshot } from '@augmentia/shared/domain/ringState';
import { IMatchTransport } from '@augmentia/shared/protocol/transport';
import { MatchPublicState } from '@augmentia/shared/simulation/matchDirector';
import { LobbyAppController } from './app/LobbyAppController';
import { ArenaScene } from './engine/ArenaScene';
import { InputController } from './input/InputController';
import { PrepOverlayView } from './ui/PrepOverlayView';
import { audioManager } from './audio/AudioManager';
import { bindAudioToTransport } from './audio/AudioEventBridge';
import { getServerNowMs } from './net/firebaseClient';
import { LocalBotTransport } from './net/LocalBotTransport';

const uiMount = document.body;
const arenaScene = new ArenaScene();

new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game-root',
  width: 640,
  height: 360,
  pixelArt: true,
  roundPixels: false,
  scale: {
    mode: Phaser.Scale.FIT,
    autoCenter: Phaser.Scale.CENTER_BOTH,
  },
  scene: [arenaScene],
});

let activeTransport: IMatchTransport | null = null;
let activeInput: InputController | null = null;
let unbindAudio: (() => void) | null = null;

const prepView = new PrepOverlayView(uiMount, {
  onPickDraft: (optionIndex) => {
    audioManager.playSfx('draft_pick');
    activeTransport?.sendCommand({ type: 'PICK_DRAFT', optionIndex });
  },
  onReroll: () => {
    audioManager.playSfx('ui_click');
    activeTransport?.sendCommand({ type: 'REROLL_DRAFT' });
  },
  onBuyScroll: () => {
    audioManager.playSfx('ui_click');
    activeTransport?.sendCommand({ type: 'BUY_SCROLL' });
  },
  onSelectArt: (artId) => {
    audioManager.playSfx('ui_click');
    activeTransport?.sendCommand({ type: 'SELECT_ART', artId });
  },
  onToggleReady: (ready) => {
    audioManager.playSfx('ui_click');
    activeTransport?.sendCommand({ type: 'SET_READY', ready });
  },
});

const fmtCd = (cd10: number) => (cd10 <= 0 ? 'READY' : `${(cd10 / 10).toFixed(1)}s`);

function updateCombatHud(snap: CompactRingSnapshot, mySlotId: number): void {
  const me = snap.u[mySlotId];
  if (!me) return;
  const [, , , , , , , , , , q10 = 0, e10 = 0, r10 = 0, d10 = 0, a10 = 0] = me;

  const setTxt = (id: string, text: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  setTxt('cd-q', fmtCd(q10));     setTxt('mcd-q', fmtCd(q10));
  setTxt('cd-e', fmtCd(e10));     setTxt('mcd-e', fmtCd(e10));
  setTxt('cd-r', fmtCd(r10));     setTxt('mcd-r', fmtCd(r10));
  setTxt('cd-dash', fmtCd(d10));  setTxt('mcd-dash', fmtCd(d10));
  setTxt('cd-art', fmtCd(a10));   setTxt('mcd-art', fmtCd(a10));

  // r: 승자 슬롯, 진행 중이면 -1 (RTDB가 null을 저장하지 않아 숫자로 바꿈)
  if (snap.r >= 0) {
    setTxt('txt-status', snap.r === mySlotId ? '🏆 라운드 승리!' : '💀 라운드 패배');
  } else {
    setTxt('txt-status', `⚔️ 전투 ${(snap.t / 20).toFixed(1)}s`);
  }
}

function mountTransportToArena(
  transport: IMatchTransport,
  opts?: { slotJobs?: Record<number, JobId>; localCosmetics?: Record<string, unknown> }
): void {
  activeInput?.destroy();
  unbindAudio?.();

  activeTransport = transport;
  activeInput = new InputController(transport as unknown as LocalBotTransport);
  unbindAudio = bindAudioToTransport(transport);

  arenaScene.attachTransport({
    transport,
    inputCtrl: activeInput,
    slotJobs: opts?.slotJobs,
    localCosmetics: opts?.localCosmetics,
    hooks: {
      onHudUpdate: updateCombatHud,
      onMatchStateUpdate: (state: MatchPublicState, mySlotId: number) => {
        prepView.render(state, mySlotId, getServerNowMs());
      },
    },
  });
}

// Vite 환경변수에서 Firebase 설정 로드 (packages/client/.env.local)
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY ?? '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? '',
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL ?? '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID ?? '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID ?? '',
};

const app = new LobbyAppController();
void audioManager.preloadConfiguredAssets();

void app.boot(
  firebaseConfig,
  uiMount,
  // 1) 8인 아레나 실시간 매칭 입장 (FirebaseMatchTransport → 추후 ColyseusMatchTransport 1줄 교체)
  (transport) => {
    mountTransportToArena(transport);
  },
  // 2) 로컬 1v1 연습전 입장 (네트워크 0, 내 로드아웃 그대로 즉시 테스트)
  (profile) => {
    const botCandidates: JobId[] = [
      'vanguard',
      'arcanist',
      'ranger',
      'berserker',
      'necromancer',
      'shadowblade',
    ].filter((j) => j !== profile.loadout.selectedJobId) as JobId[];
    const botJob = botCandidates[Math.floor(Math.random() * botCandidates.length)] ?? 'vanguard';

    const localTransport = new LocalBotTransport();
    mountTransportToArena(localTransport as unknown as IMatchTransport, {
      slotJobs: { 0: profile.loadout.selectedJobId, 1: botJob },
    });
    localTransport.startLocalDuel({
      playerJob: profile.loadout.selectedJobId,
      playerArt: profile.loadout.defaultArtId,
      botJob,
      mapId: 'sanctuary_courtyard',
      round: 1,
    });
  }
);