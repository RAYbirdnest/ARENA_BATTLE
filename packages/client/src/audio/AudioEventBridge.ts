// 매치 이벤트 → 효과음 연결
import { JOBS } from '@augmentia/shared/data/jobs';
import { IMatchTransport, MatchEvent } from '@augmentia/shared/protocol/transport';
import { audioManager } from './AudioManager';

/** 슬롯 → 근접 직업인가 (평타 소리 구분용). 모르면 원거리 소리 */
export type MeleeLookup = (slot: number) => boolean;

export function bindAudioToTransport(transport: IMatchTransport, isMelee: MeleeLookup = () => false): () => void {
  const onEvent = (e: MatchEvent) => {
    const me = transport.mySlotId;
    switch (e.type) {
      case 'PHASE':
        if (e.phase === 'PREP') audioManager.playSfx('prep_start');
        break;
      case 'RING_START':
        audioManager.playSfx('combat_start');
        break;
      case 'MATCH_END':
        audioManager.playSfx(e.placement === 1 ? 'match_win' : 'match_end');
        break;
      case 'RING': {
        const ev = e.event;
        if (e.spectate) {
          // 관전 중인 판: 내 승패 · 피격 소리 대신 작게 몇 가지만
          if (ev.type === 'CAST') audioManager.playSfx('cast', 120);
          else if (ev.type === 'HIT') audioManager.playSfx(ev.isCrit ? 'hit_crit' : 'hit', 140);
          else if (ev.type === 'DEATH') audioManager.playSfx('death');
          break;
        }
        switch (ev.type) {
          case 'AUTO_FIRE':
            if (ev.slot === me) audioManager.playSfx(isMelee(ev.slot) ? 'auto_melee' : 'auto_ranged', 60);
            break;
          case 'CAST':
            audioManager.playSfx('cast', 60);
            break;
          case 'DASH':
            audioManager.playSfx('dash', 60);
            break;
          case 'HIT':
            if (ev.targetSlot === me) audioManager.playSfx('hurt', 70);
            else if (ev.sourceSlot === me) audioManager.playSfx(ev.isCrit ? 'hit_crit' : 'hit', 50);
            break;
          case 'HEAL':
            if (ev.slot === me && ev.amount >= 20) audioManager.playSfx('heal', 300);
            break;
          case 'DEATH':
            audioManager.playSfx('death');
            break;
          case 'ROUND_END':
            audioManager.playSfx(ev.winnerSlot === me ? 'round_win' : 'round_lose');
            break;
          default:
            break;
        }
        break;
      }
      default:
        break;
    }
  };
  return transport.onEvent(onEvent);
}

export const jobIsMelee = (jobId: keyof typeof JOBS): boolean => JOBS[jobId].autoAttack.kind === 'MELEE_ARC';
