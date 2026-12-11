// =============================================================================
// 서버 상태 (점검 · 공지) · 새 버전 확인 · 연결 상태
//
// 점검과 공지는 Realtime Database의 /status를 Firebase 콘솔에서 직접 바꿔 켠다 (firebase/SETUP.md 5단계).
// 누구나 읽을 수 있고(로그인 전에도) 아무도 쓸 수 없다 (database.rules.json).
//
//   status/maintenance         true면 점검 화면 (false · 없음이면 정상)
//   status/maintenanceMessage  점검 화면에 보일 문구 (없으면 기본 문구)
//   status/maintenanceEnd      예상 종료 시각, 한국 시간 "2026-12-11 16:00" 또는 "16:00"(오늘)
//   status/notice              로비 위쪽 공지 한 줄 (비우면 숨김)
//   status/noticeLevel         "warn"이면 눈에 띄는 색
// =============================================================================

import { Database, onValue, ref } from 'firebase/database';

export interface ServerStatus {
  maintenance: boolean;
  message: string;
  /** 예상 종료 시각 (ms) */
  endsAt: number | null;
  notice: string;
  noticeLevel: 'info' | 'warn';
}

export const NO_STATUS: ServerStatus = { maintenance: false, message: '', endsAt: null, notice: '', noticeLevel: 'info' };

const KST_MS = 9 * 3600 * 1000;

/** 콘솔에서 손으로 넣는 값이라 모양이 조금 달라도 받아 준다 */
function truthy(v: unknown): boolean {
  if (v === true || v === 1) return true;
  return typeof v === 'string' && ['true', 'on', '1', 'yes'].includes(v.trim().toLowerCase());
}

function text(v: unknown, max: number): string {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

/** "2026-12-11 16:00" · "2026-12-11T16:00" · "16:00"(오늘, 한국 시간) · 밀리초 숫자 */
export function parseKstTime(v: unknown, nowMs: number): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v < 1e11 ? v * 1000 : v;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const full = /^(\d{4})[-.\/](\d{1,2})[-.\/](\d{1,2})[ T]+(\d{1,2}):(\d{2})$/.exec(s);
  if (full) {
    const [, y, mo, d, h, mi] = full.map(Number) as [number, number, number, number, number, number];
    return Date.UTC(y, mo - 1, d, h, mi) - KST_MS;
  }
  const hm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hm) {
    const kst = new Date(nowMs + KST_MS);
    return Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate(), Number(hm[1]), Number(hm[2])) - KST_MS;
  }
  return null;
}

export function parseStatus(v: unknown, nowMs = Date.now()): ServerStatus {
  if (!v || typeof v !== 'object') return NO_STATUS;
  const o = v as Record<string, unknown>;
  return {
    maintenance: truthy(o.maintenance),
    message: text(o.maintenanceMessage, 300),
    endsAt: parseKstTime(o.maintenanceEnd, nowMs),
    notice: text(o.notice, 200),
    noticeLevel: text(o.noticeLevel, 10).toLowerCase() === 'warn' ? 'warn' : 'info',
  };
}

/** 상태가 바뀔 때마다. 읽기가 막히면(규칙 배포 전) 정상으로 본다 */
export function watchServerStatus(db: Database, cb: (s: ServerStatus) => void): () => void {
  return onValue(
    ref(db, 'status'),
    (snap) => cb(parseStatus(snap.val())),
    () => cb(NO_STATUS),
  );
}

/** 접속 때 한 번: 첫 값을 기다리되 timeoutMs가 지나면 정상으로 보고 넘어간다 */
export function firstServerStatus(db: Database, timeoutMs: number): Promise<ServerStatus> {
  return new Promise((resolve) => {
    let off: (() => void) | null = null;
    const done = (s: ServerStatus) => {
      window.clearTimeout(timer);
      off?.();
      off = null;
      resolve(s);
    };
    const timer = window.setTimeout(() => done(NO_STATUS), timeoutMs);
    off = watchServerStatus(db, done);
  });
}

// ---------------------------------------------------------------- 새 버전

/** 배포된 version.json의 빌드 ID가 지금 실행 중인 것과 다르면 한 번 알린다 (개발 서버에서는 안 함) */
export function watchNewVersion(onNew: () => void): void {
  if (import.meta.env.DEV) return;
  let lastCheck = 0;
  let found = false;
  const check = async () => {
    if (found || Date.now() - lastCheck < 60_000) return;
    lastCheck = Date.now();
    try {
      const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) return;
      const j = (await res.json()) as { build?: unknown };
      if (typeof j.build === 'string' && j.build !== __BUILD_ID__) {
        found = true;
        onNew();
      }
    } catch {
      /* 오프라인 등: 다음에 다시 */
    }
  };
  window.setInterval(() => void check(), 5 * 60_000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
}

// ---------------------------------------------------------------- 연결 상태

/** RTDB 연결 여부 (처음 연결되기 전에는 false가 먼저 온다) */
export function watchConnection(db: Database, cb: (connected: boolean) => void): () => void {
  return onValue(ref(db, '.info/connected'), (snap) => cb(snap.val() === true));
}
