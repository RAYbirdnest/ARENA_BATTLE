// =============================================================================
// 전투 엔진 (Phaser + 결투 화면). 크기가 커서 첫 화면(로비)과 따로 나눠 받는다.
// main.ts가 로비를 띄운 뒤 미리 받아 두고, 경기를 시작할 때 아직이면 기다린다.
// =============================================================================

import Phaser from 'phaser';
import { ArenaScene } from './ArenaScene';

export interface Engine {
  game: Phaser.Game;
  scene: ArenaScene;
}

export function createEngine(parent: string): Engine {
  const scene = new ArenaScene();
  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    backgroundColor: '#0b0c12',
    antialias: true,
    scale: {
      mode: Phaser.Scale.RESIZE,
      width: window.innerWidth,
      height: window.innerHeight,
    },
    scene: [scene],
  });
  return { game, scene };
}
