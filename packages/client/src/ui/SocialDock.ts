// =============================================================================
// 로비 💬 채팅 · 친구 패널 (화면 오른쪽 아래 버튼 → 패널)
//  - 전체 채팅: 이름을 누르면 친구 신청 · 차단 · 신고
//  - 친구: 내 친구 코드(복사) · 코드로 신청 · 받은 신청 · 친구 목록(접속 표시 · 1:1 · 삭제 · 차단) · 차단 목록
//  - 1:1 대화: 친구 목록에서 [대화]
// 매치 중에는 숨긴다 (인게임은 빠른 채팅).
// =============================================================================

import '../styles/social.css';
import { hasProfanity, maskProfanity, SOCIAL_RULES } from '@augmentia/shared/domain/social';
import { ChatMessage, RequestResult, SocialService } from '../net/socialService';
import type { PartyService } from '../net/online/PartyService';
import { escapeHtml } from './html';
import { settings } from '../settings';

type View = 'GLOBAL' | 'FRIENDS' | 'DM';

const REQUEST_TEXT: Record<RequestResult, string> = {
  SENT: '친구 신청을 보냈어요',
  BAD_CODE: '코드 모양이 달라요 (예: #K7P2QX)',
  NOT_FOUND: '그 코드를 가진 사람이 없어요',
  SELF: '내 코드예요',
  ALREADY_FRIEND: '이미 친구예요',
  BLOCKED_BY_ME: '차단한 사람이에요. 차단을 먼저 풀어 주세요',
  FRIEND_CAP: `친구는 ${SOCIAL_RULES.FRIEND_CAP}명까지예요`,
  DENIED: '신청할 수 없는 상대예요',
};

const REPORT_REASONS = ['욕설 · 비하', '도배 · 광고', '사칭', '부적절한 이름', '기타'];

function errText(err: unknown): string {
  const m = err instanceof Error ? err.message : String(err);
  if (m === 'TOO_FAST') return '조금 천천히 보내 주세요 (1.5초)';
  if (m === 'EMPTY') return '';
  if (m === 'SOCIAL_OFFLINE') return '온라인 연결이 필요해요';
  if (m === 'NOT_LEADER') return '파티장만 초대할 수 있어요';
  if (m === 'PARTY_FULL') return '파티가 꽉 찼어요 (8명)';
  if (/permission|PERMISSION_DENIED/i.test(m)) return '보낼 수 없어요 (연결 · 차단 · 이용 제한을 확인해 주세요)';
  return `오류가 났어요: ${m}`;
}

const hhmm = (at: number) => {
  if (!at) return '';
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export class SocialDock {
  private fab: HTMLButtonElement;
  private panel: HTMLDivElement;
  private body: HTMLDivElement;
  private form: HTMLFormElement;
  private input: HTMLInputElement;
  private notice: HTMLDivElement;
  private view: View = 'GLOBAL';
  private lastBodyHtml = '';
  private menu: HTMLDivElement;
  private noticeTimer = 0;

  private party: PartyService | null = null;

  constructor(private readonly svc: SocialService) {
    this.fab = document.createElement('button');
    this.fab.id = 'social-fab';
    this.fab.title = '채팅 · 친구';
    this.fab.addEventListener('click', () => this.toggle());

    this.panel = document.createElement('div');
    this.panel.id = 'social-panel';
    this.panel.innerHTML = `
      <div class="sd-head">
        <div class="sd-tabs">
          <button data-sview="GLOBAL">💬 전체</button>
          <button data-sview="FRIENDS">👥 친구 <span class="sd-badge"></span></button>
        </div>
        <button class="sd-x" data-sclose title="닫기">✕</button>
      </div>
      <div class="sd-body"></div>
      <div class="sd-notice"></div>
      <form class="sd-form" autocomplete="off">
        <input type="text" maxlength="${SOCIAL_RULES.CHAT_MAX_LEN}" placeholder="메시지 (최대 ${SOCIAL_RULES.CHAT_MAX_LEN}자)" />
        <button type="submit">보내기</button>
      </form>`;
    this.body = this.panel.querySelector('.sd-body')!;
    this.form = this.panel.querySelector('.sd-form')!;
    this.input = this.form.querySelector('input')!;
    this.notice = this.panel.querySelector('.sd-notice')!;

    this.menu = document.createElement('div');
    this.menu.id = 'social-menu';

    this.panel.addEventListener('click', (e) => this.onClick(e));
    this.menu.addEventListener('click', (e) => this.onMenuClick(e));
    document.addEventListener('pointerdown', (e) => {
      if (e.target instanceof Node && !this.menu.contains(e.target) && !(e.target instanceof Element && e.target.closest('[data-user]'))) this.hideMenu();
    });
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.send();
    });
    // 로비에서 게임 단축키가 눌리지 않게
    this.input.addEventListener('keydown', (e) => e.stopPropagation());

    document.body.append(this.fab, this.panel, this.menu);
    svc.onChange(() => this.render());
    settings.subscribe(() => this.render());
    this.render();
  }

  /** 파티 (온라인일 때만) */
  attachParty(party: PartyService): void {
    this.party = party;
    party.onChange(() => this.render());
    this.render();
  }

  toggle(): void {
    this.panel.classList.toggle('open');
    if (this.panel.classList.contains('open')) {
      this.render(true);
      this.scrollToBottom();
    } else {
      this.hideMenu();
    }
  }

  private setView(v: View): void {
    this.view = v;
    if (v !== 'DM') this.svc.closeDm();
    this.hideMenu();
    this.render(true);
    this.scrollToBottom();
  }

  private say(msg: string, ok = false): void {
    if (!msg) return;
    this.notice.textContent = msg;
    this.notice.classList.toggle('ok', ok);
    this.notice.classList.add('show');
    window.clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => this.notice.classList.remove('show'), 2600);
  }

  private async send(): Promise<void> {
    const text = this.input.value;
    if (!text.trim()) return;
    try {
      if (this.view === 'DM') await this.svc.sendDm(text);
      else await this.svc.sendGlobal(text);
      this.input.value = '';
      if (hasProfanity(text)) this.say('욕설은 다른 사람 화면에서 가려져요');
      this.scrollToBottom();
    } catch (err) {
      this.say(errText(err));
    }
  }

  // ---------------------------------------------------------------- 그리기

  private render(force = false): void {
    const svc = this.svc;
    const badge = svc.status === 'READY' ? svc.badgeCount + (this.party?.invites.length ?? 0) : 0;
    this.fab.innerHTML = `💬${badge > 0 ? `<span class="sf-badge">${badge}</span>` : ''}`;
    const fb = this.panel.querySelector('.sd-badge');
    if (fb) fb.textContent = badge > 0 ? String(badge) : '';
    this.panel.querySelectorAll<HTMLElement>('[data-sview]').forEach((b) => b.classList.toggle('active', b.dataset.sview === (this.view === 'DM' ? 'FRIENDS' : this.view)));

    const ready = svc.status === 'READY';
    if (this.view === 'DM' && !svc.dmWith) this.view = 'FRIENDS';
    this.form.style.display = ready && this.view !== 'FRIENDS' ? 'flex' : 'none';

    let html: string;
    if (!ready) html = this.statusHtml();
    else if (this.view === 'GLOBAL') html = this.messagesHtml(svc.global, '아직 아무도 말하지 않았어요. 먼저 인사해 보세요!');
    else if (this.view === 'DM') html = this.dmHtml();
    else html = this.friendsHtml();

    if (!force && html === this.lastBodyHtml) return;
    // 친구 탭의 코드 입력칸은 다시 그려도 글자가 남게
    const codeInput = this.body.querySelector<HTMLInputElement>('#sd-code');
    const keep = codeInput?.value ?? '';
    const focused = document.activeElement === codeInput;
    const atBottom = this.body.scrollHeight - this.body.scrollTop - this.body.clientHeight < 40;
    this.lastBodyHtml = html;
    this.body.innerHTML = html;
    const ci = this.body.querySelector<HTMLInputElement>('#sd-code');
    if (ci) {
      ci.value = keep;
      ci.addEventListener('keydown', (e) => e.stopPropagation());
      if (focused) ci.focus();
    }
    if (this.view !== 'FRIENDS' && atBottom) this.scrollToBottom();
  }

  private scrollToBottom(): void {
    this.body.scrollTop = this.body.scrollHeight;
  }

  private statusHtml(): string {
    const s = this.svc.status;
    if (s === 'CONNECTING') return '<div class="sd-empty">연결 중...</div>';
    if (s === 'ERROR') return `<div class="sd-empty">채팅 서버에 연결하지 못했어요.<br><small>${escapeHtml(this.svc.errorText)}</small></div>`;
    if (s === 'NO_RTDB') return '<div class="sd-empty">채팅 서버 주소가 설정되지 않았어요.<br><small>Firebase Realtime Database 주소(VITE_FIREBASE_DATABASE_URL)가 필요해요.</small></div>';
    return `<div class="sd-empty">🌐 온라인 연결이 필요해요<br><small>지금은 오프라인(봇전) 모드예요. 서버(Firebase)가 연결되면 전체 채팅 · 친구 · 1:1 대화를 쓸 수 있어요.</small></div>`;
  }

  private text(t: string): string {
    return escapeHtml(settings.get().chatFilter ? maskProfanity(t) : t);
  }

  private messagesHtml(list: readonly ChatMessage[], empty: string): string {
    const blocked = this.svc.blocked;
    const me = this.svc.myUid;
    const rows = list.filter((m) => !blocked.has(m.uid)).map((m) => {
      const mine = m.uid === me;
      return `
        <div class="sd-msg ${mine ? 'mine' : ''}">
          <button class="sd-name" ${mine ? '' : `data-user="${escapeHtml(m.uid)}" data-uname="${escapeHtml(m.name)}" data-utext="${escapeHtml(m.text.slice(0, 200))}"`}>${escapeHtml(m.name)}<small>#${escapeHtml(m.code.slice(0, 6))}</small></button>
          <span class="sd-text">${this.text(m.text)}</span>
          <time>${hhmm(m.at)}</time>
        </div>`;
    }).join('');
    return rows || `<div class="sd-empty">${empty}</div>`;
  }

  private dmHtml(): string {
    const f = this.svc.dmWith ? this.svc.friends.get(this.svc.dmWith) : undefined;
    return `
      <div class="sd-dm-head">
        <button class="sd-link" data-back>← 친구 목록</button>
        <strong>${escapeHtml(f?.name ?? '?')}</strong><small>#${escapeHtml(f?.code ?? '')}</small>
        <span class="sd-pres ${f?.presence ?? 'off'}">${f?.presence === 'match' ? '게임 중' : f?.presence === 'lobby' ? '접속 중' : '오프라인'}</span>
      </div>
      ${this.messagesHtml(this.svc.dmMessages, '첫 메시지를 보내 보세요')}`;
  }

  private friendsHtml(): string {
    const svc = this.svc;
    const requests = [...svc.requests.values()].sort((a, b) => b.at - a.at);
    const order = (p: 'lobby' | 'match' | null) => (p === 'lobby' ? 0 : p === 'match' ? 1 : 2);
    const friends = [...svc.friends.values()].sort((a, b) => Number(b.unread) - Number(a.unread) || order(a.presence) - order(b.presence) || a.name.localeCompare(b.name));
    const presText = (p: 'lobby' | 'match' | null) => (p === 'match' ? '게임 중' : p === 'lobby' ? '접속 중' : '오프라인');
    const party = this.party;
    const inParty = new Set(party?.party?.members.map((m) => m.uid) ?? []);
    const canInvite = !!party && (!party.party || party.isLeader) && party.size < 8;
    const partyHtml = !party ? '' : `
      ${party.invites.length ? `<h4>🎮 파티 초대</h4>${party.invites.map((i) => `
        <div class="sd-row sd-invite">
          <span class="sd-who">${escapeHtml(i.name)}<em>같이 하자고 해요</em></span>
          <button class="sd-mini primary" data-paccept="${escapeHtml(i.pid)}">수락</button>
          <button class="sd-mini" data-pdecline="${escapeHtml(i.pid)}">거절</button>
        </div>`).join('')}` : ''}
      ${party.party ? `<div class="sd-party">
        <div class="sd-party-head">🎮 파티 ${party.party.members.length}/8 <button class="sd-mini" data-pleave>${party.isLeader ? '해산' : '나가기'}</button></div>
        <div class="sd-party-members">${party.party.members.map((m) => `<span class="sd-pm">${m.uid === party.party!.leader ? '👑 ' : ''}${escapeHtml(m.name)}</span>`).join('')}</div>
        <small>${party.isLeader ? '8인 아레나를 누르면 파티원과 같은 경기에 들어가요' : '파티장이 8인 아레나를 시작하면 같이 들어가요'}</small>
      </div>` : ''}`;
    return `
      ${partyHtml}
      <div class="sd-mycode">
        내 친구 코드 <strong>#${escapeHtml(svc.myCode)}</strong>
        <button class="sd-mini" data-copy>복사</button>
      </div>
      <div class="sd-add">
        <input id="sd-code" type="text" maxlength="10" placeholder="친구 코드 (예: #K7P2QX)" />
        <button class="sd-mini primary" data-add>신청</button>
      </div>

      ${requests.length ? `<h4>받은 신청 ${requests.length}</h4>${requests.map((r) => `
        <div class="sd-row">
          <span class="sd-who">${escapeHtml(r.name)}<small>#${escapeHtml(r.code)}</small></span>
          <button class="sd-mini primary" data-accept="${escapeHtml(r.uid)}">수락</button>
          <button class="sd-mini" data-decline="${escapeHtml(r.uid)}">거절</button>
          <button class="sd-mini danger" data-block="${escapeHtml(r.uid)}" data-uname="${escapeHtml(r.name)}">차단</button>
        </div>`).join('')}` : ''}

      <h4>친구 ${friends.length}/${SOCIAL_RULES.FRIEND_CAP}</h4>
      ${friends.length ? friends.map((f) => `
        <div class="sd-row">
          <span class="sd-dot ${f.presence ?? 'off'}" title="${presText(f.presence)}"></span>
          <span class="sd-who">${escapeHtml(f.name)}<small>#${escapeHtml(f.code)}</small><em>${presText(f.presence)}</em></span>
          ${f.unread ? '<span class="sd-new">새 메시지</span>' : ''}
          ${canInvite && f.presence === 'lobby' && !inParty.has(f.uid) ? `<button class="sd-mini" data-pinvite="${escapeHtml(f.uid)}" title="파티에 초대해서 같은 경기로">🎮 초대</button>` : ''}
          <button class="sd-mini primary" data-dm="${escapeHtml(f.uid)}">대화</button>
          <button class="sd-mini" data-user="${escapeHtml(f.uid)}" data-uname="${escapeHtml(f.name)}" data-ufriend="1">⋯</button>
        </div>`).join('') : '<div class="sd-empty small">아직 친구가 없어요. 친구 코드를 주고받아 보세요.</div>'}

      ${svc.blocked.size ? `<details class="sd-blocked"><summary>차단 목록 ${svc.blocked.size}</summary>${[...svc.blocked.values()].map((b) => `
        <div class="sd-row"><span class="sd-who">${escapeHtml(b.name)}</span><button class="sd-mini" data-unblock="${escapeHtml(b.uid)}">차단 해제</button></div>`).join('')}</details>` : ''}`;
  }

  // ---------------------------------------------------------------- 누르기

  private async run(fn: () => Promise<unknown>, okMsg = ''): Promise<void> {
    try {
      await fn();
      if (okMsg) this.say(okMsg, true);
    } catch (err) {
      this.say(errText(err));
    }
  }

  private onClick(e: Event): void {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    const svc = this.svc;
    const el = (sel: string) => t.closest<HTMLElement>(sel);
    if (el('[data-sclose]')) return this.toggle();
    const tab = el('[data-sview]');
    if (tab) return this.setView(tab.dataset.sview as View);
    if (el('[data-back]')) return this.setView('FRIENDS');
    if (el('[data-copy]')) {
      void navigator.clipboard?.writeText(`#${svc.myCode}`).then(() => this.say('코드를 복사했어요', true), () => this.say(`내 코드: #${svc.myCode}`));
      return;
    }
    if (el('[data-add]')) {
      const input = this.body.querySelector<HTMLInputElement>('#sd-code');
      const v = input?.value ?? '';
      void this.run(async () => {
        const r = await svc.requestByCode(v);
        this.say(REQUEST_TEXT[r], r === 'SENT');
        if (r === 'SENT' && input) input.value = '';
      });
      return;
    }
    const pinv = el('[data-pinvite]');
    if (pinv && this.party) return void this.run(() => this.party!.invite(pinv.dataset.pinvite!), '파티 초대를 보냈어요');
    const pacc = el('[data-paccept]');
    const findInv = (pid: string | undefined) => this.party?.invites.find((i) => i.pid === pid);
    if (pacc && this.party) {
      const inv = findInv(pacc.dataset.paccept);
      if (inv) return void this.run(() => this.party!.accept(inv), '파티에 들어갔어요');
    }
    const pdec = el('[data-pdecline]');
    if (pdec && this.party) {
      const inv = findInv(pdec.dataset.pdecline);
      if (inv) return void this.run(() => this.party!.decline(inv));
    }
    if (el('[data-pleave]') && this.party) return void this.run(() => this.party!.leave(), '파티에서 나왔어요');
    const acc = el('[data-accept]');
    if (acc) return void this.run(() => svc.accept(acc.dataset.accept!), '친구가 되었어요!');
    const dec = el('[data-decline]');
    if (dec) return void this.run(() => svc.decline(dec.dataset.decline!));
    const unb = el('[data-unblock]');
    if (unb) return void this.run(() => svc.unblock(unb.dataset.unblock!), '차단을 풀었어요');
    const blk = el('[data-block]');
    if (blk) return this.confirmBlock(blk.dataset.block!, blk.dataset.uname ?? '');
    const dm = el('[data-dm]');
    if (dm) {
      svc.openDm(dm.dataset.dm!);
      this.view = 'DM';
      this.render(true);
      this.scrollToBottom();
      this.input.focus();
      return;
    }
    const user = el('[data-user]');
    if (user) this.showMenu(user);
  }

  /** 이름 누르면 뜨는 메뉴: 친구 신청 · 1:1 · 친구 삭제 · 차단 · 신고 */
  private showMenu(anchor: HTMLElement): void {
    const uid = anchor.dataset.user!;
    const friend = this.svc.friends.has(uid);
    this.menu.dataset.uid = uid;
    this.menu.dataset.uname = anchor.dataset.uname ?? '';
    this.menu.dataset.utext = anchor.dataset.utext ?? '';
    this.menu.innerHTML = `
      <div class="sm-title">${escapeHtml(anchor.dataset.uname ?? '')}</div>
      ${friend ? '<button data-m="dm">💬 1:1 대화</button><button data-m="unfriend">친구 삭제</button>' : '<button data-m="friend">➕ 친구 신청</button>'}
      <button data-m="block">🚫 차단</button>
      <button data-m="report">🚩 신고</button>`;
    const r = anchor.getBoundingClientRect();
    this.menu.style.left = `${Math.min(window.innerWidth - 170, Math.max(8, r.left))}px`;
    this.menu.style.top = `${Math.min(window.innerHeight - 190, r.bottom + 4)}px`;
    this.menu.classList.add('open');
  }

  private hideMenu(): void {
    this.menu.classList.remove('open');
  }

  private onMenuClick(e: Event): void {
    const b = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-m]') : null;
    if (!b) return;
    const uid = this.menu.dataset.uid ?? '';
    const name = this.menu.dataset.uname ?? '';
    const text = this.menu.dataset.utext ?? '';
    this.hideMenu();
    switch (b.dataset.m) {
      case 'friend':
        void this.run(async () => {
          const r = await this.svc.requestByUid(uid);
          this.say(REQUEST_TEXT[r], r === 'SENT');
        });
        break;
      case 'dm':
        this.svc.openDm(uid);
        this.view = 'DM';
        this.render(true);
        this.scrollToBottom();
        break;
      case 'unfriend':
        if (window.confirm(`${name} 님을 친구에서 지울까요?`)) void this.run(() => this.svc.removeFriend(uid), '친구에서 지웠어요');
        break;
      case 'block':
        this.confirmBlock(uid, name);
        break;
      case 'report': {
        const pick = window.prompt(`${name} 님을 신고하는 이유 번호를 적어 주세요\n${REPORT_REASONS.map((r, i) => `${i + 1}. ${r}`).join('\n')}`, '1');
        if (pick === null) break;
        const reason = REPORT_REASONS[Math.max(0, Math.min(REPORT_REASONS.length - 1, Number(pick) - 1 || 0))] ?? '기타';
        void this.run(() => this.svc.report(uid, reason, text), '신고했어요. 운영진이 확인할게요');
        break;
      }
      default:
        break;
    }
  }

  private confirmBlock(uid: string, name: string): void {
    if (!window.confirm(`${name} 님을 차단할까요?\n채팅이 안 보이고, 친구 · 신청 · 1:1이 모두 끊겨요.`)) return;
    void this.run(() => this.svc.block(uid, name), '차단했어요');
  }
}
