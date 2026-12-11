// =============================================================================
// 인게임 빠른 채팅 · 이모트
//  - 💬 버튼(상단) · PC는 Enter로 열고 1~8로 문구, 이모트는 누르기 (Esc 닫기)
//  - 보낸 말은 왼쪽 채팅 기록에 잠깐 남고, 같은 판 선수는 머리 위 말풍선 (ArenaScene)
//  - 옵션 '인게임 채팅 · 말풍선 보기'를 끄면 남의 말은 안 보임 (내 것은 보임)
// =============================================================================

import '../styles/social.css';
import { EMOTES, QUICK_CHAT, QUICK_CHAT_BY_ID } from '@augmentia/shared/data/quickChat';
import { escapeHtml } from './html';
import { settings } from '../settings';

const LOG_MAX = 5;
const LOG_MS = 8000;

export class QuickChatUI {
  private picker: HTMLDivElement;
  private log: HTMLDivElement;

  constructor(private readonly send: (chatId: number) => void) {
    this.picker = document.createElement('div');
    this.picker.id = 'quick-chat';
    this.picker.innerHTML = `
      <div class="qc-grid">${QUICK_CHAT.map((q, i) => `<button data-qc="${q.id}"><kbd>${i + 1}</kbd>${escapeHtml(q.text)}</button>`).join('')}</div>
      <div class="qc-emotes">${EMOTES.map((q) => `<button data-qc="${q.id}">${q.text}</button>`).join('')}</div>`;
    this.picker.addEventListener('pointerdown', (e) => {
      const b = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-qc]') : null;
      if (!b) return;
      e.preventDefault();
      this.pick(Number(b.dataset.qc));
    });
    this.log = document.createElement('div');
    this.log.id = 'chat-log';
    document.body.append(this.picker, this.log);

    document.getElementById('btn-chat')?.addEventListener('click', () => this.toggle());
    document.addEventListener('pointerdown', (e) => {
      if (!this.isOpen || !(e.target instanceof Node)) return;
      if (this.picker.contains(e.target) || (e.target instanceof Element && e.target.closest('#btn-chat'))) return;
      this.close();
    });
    window.addEventListener('keydown', (e) => this.onKey(e), true);
  }

  get isOpen(): boolean {
    return this.picker.classList.contains('open');
  }

  toggle(): void {
    this.picker.classList.toggle('open');
  }

  close(): void {
    this.picker.classList.remove('open');
  }

  private pick(chatId: number): void {
    this.send(chatId);
    this.close();
  }

  /** PC: Enter 열기 · 닫기, 열려 있으면 1~8 */
  private onKey(e: KeyboardEvent): void {
    if (!document.body.classList.contains('in-match')) return;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      this.toggle();
      return;
    }
    if (!this.isOpen) return;
    if (e.key === 'Escape') {
      this.close();
      return;
    }
    const n = Number(e.key);
    const q = Number.isInteger(n) && n >= 1 ? QUICK_CHAT[n - 1] : undefined;
    if (q) {
      e.preventDefault();
      e.stopPropagation();
      this.pick(q.id);
    }
  }

  /** 채팅 기록에 한 줄 (남의 말은 옵션을 따름) */
  add(name: string, chatId: number, mine: boolean): void {
    if (!mine && !settings.get().showChat) return;
    const q = QUICK_CHAT_BY_ID[chatId];
    if (!q) return;
    const line = document.createElement('div');
    line.className = `cl-line ${mine ? 'mine' : ''}`;
    line.innerHTML = `<b>${escapeHtml(name)}</b> <span class="${q.emote ? 'emote' : ''}">${escapeHtml(q.text)}</span>`;
    this.log.appendChild(line);
    while (this.log.children.length > LOG_MAX) this.log.firstElementChild?.remove();
    window.setTimeout(() => line.classList.add('fade'), LOG_MS - 600);
    window.setTimeout(() => line.remove(), LOG_MS);
  }

  clear(): void {
    this.close();
    this.log.innerHTML = '';
  }
}
