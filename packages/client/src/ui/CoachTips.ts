// =============================================================================
// 첫 경기 상황별 팁: 처음 그 상황이 왔을 때 한 번씩만 짧게 (옵션에서 끄기 · 다시 보기)
// =============================================================================

import { settings } from '../settings';

const SEEN_KEY = 'augmentia.coachSeen.v1';
const SHOW_MS = 9000;

export type CoachTipId = 'prep' | 'combat' | 'fog' | 'barrier' | 'flame' | 'spectate';

interface Tip {
  title: string;
  pc: string;
  touch?: string;
}

const TIPS: Record<CoachTipId, Tip> = {
  prep: {
    title: '🛠️ 정비 시간',
    pc: '카드 1장을 골라 빌드를 키워요. ⭐는 추천 카드예요. 골드로 스크롤 · 무구도 살 수 있고, 다 골랐으면 <b>준비 완료</b>! Tab으로 예상 스탯도 볼 수 있어요.',
    touch: '카드 1장을 골라 빌드를 키워요. ⭐는 추천 카드예요. 골드로 스크롤 · 무구도 살 수 있고, 다 골랐으면 <b>준비 완료</b>! 📊로 예상 스탯도 볼 수 있어요.',
  },
  combat: {
    title: '⚔️ 전투 시작',
    pc: '<b>WASD</b>로 움직이고 <b>마우스 왼쪽</b>을 누르고 있으면 평타. <b>Q · E · R</b> 스킬은 누르고 조준한 뒤 떼면 나가요. <b>Space</b>로 대쉬!',
    touch: '<b>왼쪽 조이스틱</b>으로 움직이고 <b>공격 스틱</b>을 누르고 있으면 평타. 스킬 버튼은 끌어서 조준하고 떼면 나가요.',
  },
  fog: {
    title: '🌫️ 상대가 안 보이나요?',
    pc: '시야 밖은 안개로 가려져요. <b>G</b> 조명탄을 던지면 그 자리가 밝아지고, 상대가 공격하면 잠깐 위치가 드러나요.',
    touch: '시야 밖은 안개로 가려져요. <b>조명</b> 버튼으로 조명탄을 던지면 그 자리가 밝아지고, 상대가 공격하면 잠깐 위치가 드러나요.',
  },
  barrier: {
    title: '🔥 자기장이 줄어들어요',
    pc: '곧 자기장이 안쪽으로 좁혀지고 안개가 걷혀요. 자기장 바깥에 있으면 피해를 입으니 안쪽으로 이동하세요.',
  },
  flame: {
    title: '❤️‍🔥 생명의 불꽃',
    pc: '라운드에서 지면 생명의 불꽃이 줄고, 0이 되면 탈락이에요. 순위판에서 모두의 불꽃을 확인할 수 있어요.',
  },
  spectate: {
    title: '👀 관전',
    pc: '다른 경기를 ◀ ▶로 넘겨 볼 수 있어요. 선수 이름을 누르면 그 선수의 빌드가 보여요.',
  },
};

function loadSeen(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

class CoachTips {
  private seen = loadSeen();
  private queue: CoachTipId[] = [];
  private el: HTMLDivElement | null = null;
  private timer = 0;
  private current: CoachTipId | null = null;

  /** 처음이면 띄운다 (다른 팁이 떠 있으면 다음 차례로) */
  show(id: CoachTipId): void {
    if (!settings.get().showCoachTips || this.seen.has(id) || this.current === id || this.queue.includes(id)) return;
    if (this.current) {
      this.queue.push(id);
      return;
    }
    this.display(id);
  }

  /** 경기에서 나갈 때 (아직 못 본 대기 팁은 다음 경기에서) */
  clear(): void {
    window.clearTimeout(this.timer);
    this.queue = [];
    this.current = null;
    this.el?.classList.remove('show');
  }

  /** 옵션의 '가이드 · 팁 다시 보기' */
  reset(): void {
    this.seen.clear();
    this.save();
  }

  private display(id: CoachTipId): void {
    const tip = TIPS[id];
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.id = 'coach-tip';
      this.el.addEventListener('click', (e) => {
        if ((e.target as HTMLElement).closest('[data-coach-ok]')) this.next();
      });
      document.body.appendChild(this.el);
    }
    this.current = id;
    this.seen.add(id);
    this.save();
    const touch = document.body.classList.contains('input-touch');
    this.el.innerHTML = `
      <div class="coach-title">${tip.title}</div>
      <div class="coach-body">${touch && tip.touch ? tip.touch : tip.pc}</div>
      <button class="coach-ok" data-coach-ok>알겠어요</button>`;
    this.el.classList.add('show');
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.next(), SHOW_MS);
  }

  private next(): void {
    window.clearTimeout(this.timer);
    this.current = null;
    this.el?.classList.remove('show');
    const n = this.queue.shift();
    if (n) this.timer = window.setTimeout(() => this.display(n), 350);
  }

  private save(): void {
    try {
      localStorage.setItem(SEEN_KEY, JSON.stringify([...this.seen]));
    } catch {
      /* 무시 */
    }
  }
}

export const coach = new CoachTips();
