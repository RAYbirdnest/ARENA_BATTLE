// =============================================================================
// 프로필 저장소 어댑터 — Firestore 함수와 같은 이름 · 모양
//
// UserProfileRepository는 원래 'firebase/firestore'를 직접 불렀다. 이 파일이 같은 이름의 함수를
// 내보내므로 import 한 줄만 바꾸면 된다:
//   - db가 Firestore면 그대로 Firestore 호출
//   - db가 LocalDb(오프라인 게스트)면 localStorage에 저장
// 쓰는 함수만 흉내 낸다: doc · getDoc · setDoc · runTransaction · collection · addDoc · query · limit · getDocs
// =============================================================================

import * as fs from 'firebase/firestore';

type Data = fs.DocumentData;

const STORAGE_KEY = 'augmentia.localdb.v1';

/** 오프라인 게스트용 문서 저장소: 경로 → 문서 (localStorage에 JSON으로 저장) */
export class LocalDb {
  private docs: Record<string, Data>;

  constructor(private readonly storageKey = STORAGE_KEY) {
    this.docs = {};
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) this.docs = JSON.parse(raw) as Record<string, Data>;
    } catch {
      this.docs = {};
    }
  }

  read(path: string): Data | undefined {
    const d = this.docs[path];
    return d ? structuredClone(d) : undefined;
  }

  writeAll(changes: ReadonlyMap<string, Data>): void {
    for (const [path, data] of changes) this.docs[path] = structuredClone(data);
    try {
      localStorage.setItem(this.storageKey, JSON.stringify(this.docs));
    } catch {
      /* 용량 초과 · 사생활 보호 모드: 메모리에만 남는다 */
    }
  }

  /** 컬렉션 바로 아래 문서들 */
  list(colPath: string, max: number): Data[] {
    const prefix = `${colPath}/`;
    return Object.entries(this.docs)
      .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .slice(0, max)
      .map(([, d]) => structuredClone(d));
  }
}

class LocalDocRef {
  constructor(readonly db: LocalDb, readonly path: string) {}
}
class LocalColRef {
  constructor(readonly db: LocalDb, readonly path: string) {}
}
class LocalQuery {
  constructor(readonly col: LocalColRef, readonly max: number) {}
}
class LocalLimit {
  constructor(readonly max: number) {}
}

export type Db = fs.Firestore | LocalDb;
export type DocRef = fs.DocumentReference | LocalDocRef;
export type ColRef = fs.CollectionReference | LocalColRef;
export type QueryRef = fs.Query | LocalQuery;
export type LimitRef = fs.QueryLimitConstraint | LocalLimit;

/** Firestore 스냅샷 중 쓰는 부분 (data()는 없으면 빈 객체) */
export interface DocSnap {
  exists(): boolean;
  data(): Data;
}

export interface QuerySnap {
  empty: boolean;
  docs: { data(): Data }[];
}

export interface Tx {
  get(ref: DocRef): Promise<DocSnap>;
  set(ref: DocRef, data: Data): void;
  update(ref: DocRef, partial: Data): void;
}

const snapOf = (d: Data | undefined): DocSnap => ({ exists: () => d !== undefined, data: () => d ?? {} });

export function doc(db: Db, path: string, ...segments: string[]): DocRef {
  if (db instanceof LocalDb) return new LocalDocRef(db, [path, ...segments].join('/'));
  return fs.doc(db, path, ...segments);
}

export function collection(db: Db, path: string, ...segments: string[]): ColRef {
  if (db instanceof LocalDb) return new LocalColRef(db, [path, ...segments].join('/'));
  return fs.collection(db, path, ...segments);
}

export function limit(n: number): LimitRef {
  return new LocalLimit(n);
}

export function query(col: ColRef, lim: LimitRef): QueryRef {
  const n = lim instanceof LocalLimit ? lim.max : 20;
  if (col instanceof LocalColRef) return new LocalQuery(col, n);
  return fs.query(col, fs.limit(n));
}

export async function getDoc(ref: DocRef): Promise<DocSnap> {
  if (ref instanceof LocalDocRef) return snapOf(ref.db.read(ref.path));
  const s = await fs.getDoc(ref);
  return snapOf(s.exists() ? s.data() : undefined);
}

export async function setDoc(ref: DocRef, data: Data): Promise<void> {
  if (ref instanceof LocalDocRef) {
    ref.db.writeAll(new Map([[ref.path, data]]));
    return;
  }
  await fs.setDoc(ref, data);
}

export async function addDoc(col: ColRef, data: Data): Promise<void> {
  if (col instanceof LocalColRef) {
    const id = Math.random().toString(36).slice(2, 12);
    col.db.writeAll(new Map([[`${col.path}/${id}`, data]]));
    return;
  }
  await fs.addDoc(col, data);
}

export async function getDocs(q: QueryRef): Promise<QuerySnap> {
  if (q instanceof LocalQuery) {
    const docs = q.col.db.list(q.col.path, q.max).map((d) => ({ data: () => d }));
    return { empty: docs.length === 0, docs };
  }
  const s = await fs.getDocs(q);
  return { empty: s.empty, docs: s.docs.map((d) => ({ data: () => d.data() })) };
}

/** 읽기-계산-쓰기를 한 번에. 오프라인은 모아 둔 쓰기를 마지막에 한꺼번에 저장 */
export async function runTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (db instanceof LocalDb) {
    const staged = new Map<string, Data>();
    const pathOf = (ref: DocRef) => {
      if (!(ref instanceof LocalDocRef)) throw new Error('MIXED_DB_REF');
      return ref.path;
    };
    const tx: Tx = {
      get: async (ref) => snapOf(staged.get(pathOf(ref)) ?? db.read(pathOf(ref))),
      set: (ref, data) => { staged.set(pathOf(ref), structuredClone(data)); },
      update: (ref, partial) => {
        const p = pathOf(ref);
        const base = staged.get(p) ?? db.read(p);
        if (!base) throw new Error('NOT_FOUND');
        staged.set(p, { ...base, ...structuredClone(partial) });
      },
    };
    const result = await fn(tx);
    db.writeAll(staged);
    return result;
  }
  return fs.runTransaction(db, async (ftx) => {
    const asFs = (ref: DocRef) => {
      if (ref instanceof LocalDocRef) throw new Error('MIXED_DB_REF');
      return ref;
    };
    const tx: Tx = {
      get: async (ref) => {
        const s = await ftx.get(asFs(ref));
        return snapOf(s.exists() ? s.data() : undefined);
      },
      set: (ref, data) => { ftx.set(asFs(ref), data); },
      update: (ref, partial) => { ftx.update(asFs(ref), partial); },
    };
    return fn(tx);
  });
}
