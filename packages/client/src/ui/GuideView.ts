// =============================================================================
// 게임 가이드: 게임 흐름을 6장으로 (처음 접속 때 자동으로, 로비 ❓ 가이드 · 옵션에서 다시 보기)
// =============================================================================

import { COMBAT_RULES, MATCH_RULES, PROGRESSION_RULES } from '@augmentia/shared/data/constants';
import { DRAFT_OPTION_COUNT } from '@augmentia/shared/simulation/draftGenerator';

const SEEN_KEY = 'augmentia.guideSeen.v1';

interface Page {
  icon: string;
  title: string;
  /** 줄마다 한 항목 (모바일이면 touch를 대신 씀) */
  lines: string[];
  touch?: string[];
}

const LOSS = MATCH_RULES.LIFE_LOSS_BY_ROUND;

const PAGES: Page[] = [
  {
    icon: '🎯',
    title: '목표: 끝까지 살아남기',
    lines: [
      `8명이 <b>생명의 불꽃 ${MATCH_RULES.INITIAL_LIFE_FLAME}</b>을 들고 시작해요.`,
      '라운드마다 한 명과 <b>1 대 1</b>로 싸워요. 남은 인원이 홀수면 다른 플레이어의 빌드를 본뜬 <b>영혼 잔상</b>과 싸워요.',
      `지면 불꽃이 줄어요 (초반 ${LOSS[0]} → 후반 ${LOSS[LOSS.length - 1]}). <b>0이 되면 탈락</b>이에요.`,
      '마지막까지 남은 한 명이 우승! 늦게 탈락할수록 순위와 보상이 좋아요.',
    ],
  },
  {
    icon: '🎮',
    title: '조작',
    lines: [
      '<b>WASD</b> 이동 · 마우스로 바라보기',
      '<b>마우스 왼쪽</b>을 누르고 있으면 평타 (원거리는 <b>T</b>로 자동 사격)',
      '<b>Q · E · R</b> 직업 스킬 · <b>F</b> 비술 · <b>G</b> 조명탄 — 누르면 범위가 보이고 떼면 시전',
      '<b>Space</b> 대쉬로 피하기 · <b>Tab</b> 스탯 · <b>Enter</b> 빠른 채팅',
    ],
    touch: [
      '<b>왼쪽 조이스틱</b>으로 이동',
      '<b>공격 스틱</b>을 누르고 있으면 평타, 누른 채 돌리면 조준 (원거리는 🎯 자동 사격)',
      '<b>스킬 버튼</b>을 끌어서 조준하고 떼면 시전, 살짝 톡 누르면 바라보는 쪽으로',
      '<b>대쉬</b>로 피하기 · 위쪽 📊 스탯 · 💬 빠른 채팅',
    ],
  },
  {
    icon: '🛠️',
    title: '정비 시간: 빌드 키우기',
    lines: [
      `전투 사이에 정비 시간이 있어요 (처음 ${MATCH_RULES.PREP_MS_FIRST / 1000}초, 이후 ${MATCH_RULES.PREP_MS / 1000}초).`,
      `카드 ${DRAFT_OPTION_COUNT}장 중 <b>1장</b>을 골라요. R1 · R3 · R6부터는 <b>각인</b>, R2 · R4는 <b>무구</b>, R5는 <b>신화 성물</b>.`,
      '⭐ <b>추천</b> 카드는 내 직업 · 빌드와 잘 맞는 카드예요. 마음에 안 들면 🎲로 다시 뽑아요.',
      '라운드마다 받는 <b>골드</b>로 스크롤과 무구를 사요. 다 골랐으면 <b>준비 완료</b>!',
    ],
  },
  {
    icon: '⚔️',
    title: '전투',
    lines: [
      '3 · 2 · 1 카운트다운 뒤에 시작해요. 시야가 좁아서 <b>안개 속 상대는 안 보여요</b>. 공격하면 잠깐 드러나요.',
      '<b>조명탄</b>을 던지면 그 자리가 밝아져서 수풀 · 은신 속 상대가 보여요.',
      `${COMBAT_RULES.BARRIER_SHRINK_START_SEC}초가 지나면 <b>자기장</b>이 줄어들고 안개가 걷혀요. 바깥은 아프니 안쪽으로!`,
      `${COMBAT_RULES.ROUND_TIMEOUT_SEC}초 안에 못 끝내면 체력 비율이 높은 쪽이 이겨요.`,
    ],
  },
  {
    icon: '🏆',
    title: '경기가 끝나면',
    lines: [
      '탈락해도 남은 경기를 ◀ ▶로 넘기며 <b>관전</b>할 수 있어요.',
      '순위에 따라 <b>영혼 경험치 · 영혼석 · 직업 숙련도 · 랭크 점수</b>를 받아요.',
      `영혼 레벨 ${PROGRESSION_RULES.MAX_SOUL_LEVEL}이 되면 🌀 <b>환생 제단</b>에서 환생해 새 직업(광전사 · 강령술사 · 그림자 암살자)을 열어요.`,
      '하루 첫 3판은 경험치를 50% 더 받아요.',
    ],
  },
  {
    icon: '🏠',
    title: '로비 둘러보기',
    lines: [
      '⚔️ <b>출전</b>: 직업과 비술을 고르고 8인 아레나나 <b>1v1 연습전</b>을 시작해요.',
      '📋 <b>과제 · 업적</b>으로 영혼석을 모으고, 🛒 <b>상점</b>에서 외형을, 📜 <b>성소</b>에서 각인 · 비술을 해금해요.',
      '💬 오른쪽 아래 버튼으로 <b>채팅</b>하고 친구 코드로 <b>친구</b>를 추가해요.',
      '처음이라면 <b>1v1 연습전</b>으로 손부터 풀어 보세요!',
    ],
  },
];

class GuideView {
  private root: HTMLDivElement | null = null;
  private page = 0;

  /** 처음 접속이면 한 번 자동으로 */
  openIfFirst(): void {
    let seen = true;
    try {
      seen = localStorage.getItem(SEEN_KEY) === '1';
    } catch {
      seen = true;
    }
    if (!seen) this.open();
  }

  open(): void {
    if (!this.root) {
      this.root = document.createElement('div');
      this.root.id = 'guide-overlay';
      this.root.addEventListener('click', (e) => this.onClick(e));
      window.addEventListener('keydown', (e) => {
        if (!this.root?.classList.contains('open')) return;
        if (e.key === 'Escape') this.close();
        else if (e.key === 'ArrowRight') this.go(this.page + 1);
        else if (e.key === 'ArrowLeft') this.go(this.page - 1);
      });
      document.body.appendChild(this.root);
    }
    this.page = 0;
    this.render();
    this.root.classList.add('open');
  }

  close(): void {
    this.root?.classList.remove('open');
    try {
      localStorage.setItem(SEEN_KEY, '1');
    } catch {
      /* 무시 */
    }
  }

  private go(n: number): void {
    if (n < 0) return;
    if (n >= PAGES.length) {
      this.close();
      return;
    }
    this.page = n;
    this.render();
  }

  private onClick(e: MouseEvent): void {
    const t = e.target as HTMLElement;
    if (t === this.root || t.closest('[data-guide-close]')) this.close();
    else if (t.closest('[data-guide-next]')) this.go(this.page + 1);
    else if (t.closest('[data-guide-prev]')) this.go(this.page - 1);
    else {
      const dot = t.closest<HTMLElement>('[data-guide-dot]');
      if (dot) this.go(Number(dot.dataset.guideDot));
    }
  }

  private render(): void {
    if (!this.root) return;
    const p = PAGES[this.page]!;
    const touch = document.body.classList.contains('input-touch');
    const lines = touch && p.touch ? p.touch : p.lines;
    const last = this.page === PAGES.length - 1;
    this.root.innerHTML = `
      <div class="guide-card" role="dialog" aria-label="게임 가이드">
        <div class="guide-head">
          <span class="guide-step">게임 가이드 ${this.page + 1} / ${PAGES.length}</span>
          <button class="guide-skip" data-guide-close>${last ? '닫기' : '건너뛰기'}</button>
        </div>
        <div class="guide-icon">${p.icon}</div>
        <h3 class="guide-title">${p.title}</h3>
        <ul class="guide-lines">${lines.map((l) => `<li>${l}</li>`).join('')}</ul>
        <div class="guide-dots">${PAGES.map((_, i) => `<button class="guide-dot ${i === this.page ? 'on' : ''}" data-guide-dot="${i}" aria-label="${i + 1}쪽"></button>`).join('')}</div>
        <div class="guide-nav">
          <button class="guide-btn" data-guide-prev ${this.page === 0 ? 'disabled' : ''}>이전</button>
          <button class="guide-btn primary" data-guide-next>${last ? '시작하기' : '다음'}</button>
        </div>
      </div>`;
  }
}

export const guide = new GuideView();
