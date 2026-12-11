// =============================================================================
// Firebase 초기화 · 익명 로그인 · 서버 시각
//
// .env.local에 Firebase 설정이 없으면 오프라인(게스트) 모드:
//   - 프로필은 이 브라우저의 localStorage에 저장 (profileDb.ts의 LocalDb)
//   - 매치는 LocalBotTransport(봇 7명)로 진행
// 설정이 있으면 Firestore(프로필) · RTDB(서버 시각, 나중에 매치 통신)를 쓴다.
// =============================================================================

import { FirebaseApp, initializeApp } from 'firebase/app';
import { Auth, getAuth, onAuthStateChanged, signInAnonymously } from 'firebase/auth';
import { Firestore, getFirestore } from 'firebase/firestore';
import { Database, getDatabase, onValue, ref } from 'firebase/database';
import { LocalDb } from './profileDb';

export interface FirebaseConfigInput {
  apiKey: string;
  authDomain: string;
  databaseURL: string;
  projectId: string;
  appId: string;
}

export interface FirebaseServices {
  online: boolean;
  /** 온라인이면 Firestore, 오프라인이면 LocalDb (profileDb.ts의 함수들이 둘 다 처리) */
  db: Firestore | LocalDb;
  app: FirebaseApp | null;
  auth: Auth | null;
  rtdb: Database | null;
}

let services: FirebaseServices | null = null;
let serverOffsetMs = 0;
let offsetKnown = false;
const offsetWaiters: (() => void)[] = [];

export function isFirebaseConfigured(cfg: FirebaseConfigInput): boolean {
  return Boolean(cfg.apiKey && cfg.projectId && cfg.appId);
}

/** 앱 시작 시 한 번. 설정이 비어 있으면 오프라인 모드 */
export function initFirebase(cfg: FirebaseConfigInput): FirebaseServices {
  if (services) return services;
  if (!isFirebaseConfigured(cfg)) {
    services = { online: false, db: new LocalDb(), app: null, auth: null, rtdb: null };
    return services;
  }
  const app = initializeApp({
    apiKey: cfg.apiKey,
    authDomain: cfg.authDomain || `${cfg.projectId}.firebaseapp.com`,
    projectId: cfg.projectId,
    appId: cfg.appId,
    ...(cfg.databaseURL ? { databaseURL: cfg.databaseURL } : {}),
  });
  const rtdb = cfg.databaseURL ? getDatabase(app) : null;
  services = { online: true, db: getFirestore(app), app, auth: getAuth(app), rtdb };
  if (rtdb) {
    // RTDB가 알려주는 서버 시각 차이 (정비 타이머 · 매치 동기화 기준)
    onValue(ref(rtdb, '.info/serverTimeOffset'), (snap) => {
      const v = snap.val();
      if (typeof v !== 'number') return;
      serverOffsetMs = v;
      offsetKnown = true;
      offsetWaiters.splice(0).forEach((fn) => fn());
    });
  }
  return services;
}

export function getFirebaseServices(): FirebaseServices {
  if (!services) throw new Error('FIREBASE_NOT_INITIALIZED');
  return services;
}

/** 서버 기준 현재 시각 (오프라인이면 내 시계). 저장 규칙이 시각을 서버와 ±2분으로 확인하므로 저장하는 시각은 모두 이것을 쓴다 */
export function getServerNowMs(): number {
  return Date.now() + serverOffsetMs;
}

/** 서버 시각 차이를 처음 받을 때까지 (최대 timeoutMs). 기기 시계가 틀려도 첫 저장이 거부되지 않게 */
export function waitServerOffset(timeoutMs: number): Promise<void> {
  if (offsetKnown || !services?.rtdb) return Promise.resolve();
  return new Promise((resolve) => {
    const t = window.setTimeout(resolve, timeoutMs);
    offsetWaiters.push(() => {
      window.clearTimeout(t);
      resolve();
    });
  });
}

/** 기기 시계가 서버보다 얼마나 다른지 (ms, 양수면 기기가 느림). 모르면 null */
export function clockSkewMs(): number | null {
  return offsetKnown ? serverOffsetMs : null;
}

const GUEST_UID_KEY = 'augmentia.guestUid';

function guestUid(): string {
  try {
    const saved = localStorage.getItem(GUEST_UID_KEY);
    if (saved) return saved;
  } catch {
    /* 사생활 보호 모드 등에서 localStorage가 막혀 있으면 매번 새 게스트 */
  }
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let id = 'guest';
  for (let i = 0; i < 16; i++) id += alphabet[Math.floor(Math.random() * alphabet.length)];
  try {
    localStorage.setItem(GUEST_UID_KEY, id);
  } catch {
    /* 저장 실패는 무시 */
  }
  return id;
}

/** 로그인된 uid (온라인: 익명 로그인, 오프라인: 이 브라우저의 게스트 ID) */
export async function ensureSignedIn(): Promise<string> {
  const s = getFirebaseServices();
  if (!s.online || !s.auth) return guestUid();
  const auth = s.auth;
  const existing = await new Promise<string | null>((resolve) => {
    const off = onAuthStateChanged(auth, (user) => {
      off();
      resolve(user?.uid ?? null);
    });
  });
  if (existing) return existing;
  const cred = await signInAnonymously(auth);
  return cred.user.uid;
}
