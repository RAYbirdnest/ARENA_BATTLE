import { collection, doc, getDocs, limit, orderBy, query, setDoc, type Firestore } from 'firebase/firestore';
import { JobId } from '@augmentia/shared/data/constants';
import { seasonIdAt } from '@augmentia/shared/domain/ranking';
import { getFirebaseServices, getServerNowMs } from './firebaseClient';
import type { UserProfileDoc } from './UserProfileRepository';

// =============================================================================
// 시즌 리더보드 — leaderboards/s{시즌}/players/{uid}
//   순위 값: 시즌 최고 RP (시즌 프로필이 생기기 전에는 지금 RP). Firestore 규칙이 프로필 값과 같은지 검사한다.
//   오프라인(게스트)에서는 서버가 없으므로 내 기록만 보여 준다.
// =============================================================================

export const LEADERBOARD_SIZE = 50;

export interface BoardEntry {
  uid: string;
  nickname: string;
  rating: number;
  jobId: JobId;
  updatedAt: number;
}

export interface BoardData {
  online: boolean;
  seasonId: number;
  /** 상위 LEADERBOARD_SIZE명 (높은 순) */
  top: BoardEntry[];
}

/** 리더보드에 올라가는 내 값 */
export function boardRatingOf(p: UserProfileDoc): number {
  return p.season ? p.season.peakRating : p.stats.rating;
}

/** 내 기록을 지금 시즌 리더보드에 올린다. 실패해도 게임 진행에는 영향 없음 (다음 정산 때 다시 시도) */
export async function syncLeaderboard(p: UserProfileDoc): Promise<void> {
  const svc = getFirebaseServices();
  if (!svc.online) return;
  const seasonId = seasonIdAt(getServerNowMs());
  // 시즌이 막 바뀌어 프로필이 아직 지난 시즌이면 넘김이 끝난 뒤에 올린다
  if ((p.season?.id ?? 0) !== seasonId) return;
  try {
    await setDoc(doc(svc.db as Firestore, 'leaderboards', `s${seasonId}`, 'players', p.uid), {
      nickname: p.nickname,
      rating: boardRatingOf(p),
      jobId: p.loadout.selectedJobId,
      updatedAt: getServerNowMs(),
    });
  } catch (err) {
    console.warn('[leaderboard] 기록 올리기 실패', err);
  }
}

export async function fetchLeaderboard(): Promise<BoardData> {
  const svc = getFirebaseServices();
  const seasonId = seasonIdAt(getServerNowMs());
  if (!svc.online) return { online: false, seasonId, top: [] };
  const q = query(
    collection(svc.db as Firestore, 'leaderboards', `s${seasonId}`, 'players'),
    orderBy('rating', 'desc'),
    limit(LEADERBOARD_SIZE),
  );
  const snap = await getDocs(q);
  return {
    online: true,
    seasonId,
    top: snap.docs.map((d) => ({ uid: d.id, ...(d.data() as Omit<BoardEntry, 'uid'>) })),
  };
}
