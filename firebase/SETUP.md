# Firebase 연결하기 (온라인 모드: 프로필 저장 · 랭킹 · 로비 채팅 · 친구)

지금 배포판은 Firebase 설정이 없어서 **오프라인(봇전) 모드**예요. 아래 순서대로 하면 배포판이 온라인 모드로 바뀌어요.
보안 규칙 두 개(`firestore.rules`, `database.rules.json`)는 GitHub CI 에뮬레이터 테스트를 모두 통과했어요.

## 1. Firebase 콘솔 준비

`packages/client/.env.local`에 넣어 둔 값의 Firebase 프로젝트를 그대로 써요. 프로젝트가 없으면 https://console.firebase.google.com 에서 새로 만드세요.

1. **Authentication** → 로그인 방법 → **익명** 사용 설정
2. Authentication → 설정 → **승인된 도메인**에 `raybirdnest.github.io` 추가 (나중에 Google 로그인을 붙일 때 필요)
3. **Firestore Database** → 데이터베이스 만들기 → **프로덕션 모드** (위치는 가까운 곳, 예: 서울 `asia-northeast3`)
4. **Realtime Database** → 데이터베이스 만들기 → **잠금 모드** (위치 예: 싱가포르 `asia-southeast1`)
   → 만든 뒤 위쪽에 보이는 주소(`https://…firebasedatabase.app`)를 복사해 두세요

## 2. 보안 규칙 배포 (내 PC, ARENA_BATTLE 폴더에서)

```bash
npm install -g firebase-tools
firebase login
firebase deploy --only firestore:rules,database --project 프로젝트ID
```

`--only firestore:rules,database`를 꼭 붙이세요 (호스팅 등 다른 것은 배포하지 않음).

## 3. GitHub에 설정 값 등록

저장소 **Settings → Secrets and variables → Actions → Variables 탭 → New repository variable** 로 5개를 등록해요.
값은 Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹 앱)의 설정 값, 또는 `.env.local`과 같아요.

| 이름 | 예시 |
|---|---|
| `VITE_FIREBASE_API_KEY` | `AIza…` |
| `VITE_FIREBASE_AUTH_DOMAIN` | `프로젝트ID.firebaseapp.com` |
| `VITE_FIREBASE_DATABASE_URL` | 1-4에서 복사한 Realtime Database 주소 |
| `VITE_FIREBASE_PROJECT_ID` | `프로젝트ID` |
| `VITE_FIREBASE_APP_ID` | `1:…:web:…` |

웹 설정 값은 브라우저에 그대로 실리는 공개 값이라 Secrets가 아니라 Variables에 둬요. 데이터는 보안 규칙이 지켜요.

## 4. 다시 배포하고 확인

1. GitHub **Actions → 게임 배포 (GitHub Pages) → Run workflow** (또는 다음 푸시 때 자동)
2. 사이트에 들어가 로비 오른쪽 아래 **💬** → **👥 친구** 탭에 `내 친구 코드 #XXXXXX`가 보이면 성공

## 권장: API 키 사용처 제한

Google Cloud 콘솔 → API 및 서비스 → 사용자 인증 정보 → 브라우저 키 → **애플리케이션 제한사항: HTTP 리퍼러**
`https://raybirdnest.github.io/*`, `http://localhost:*/*` 만 허용하면 남이 키를 가져가 할당량을 쓰는 것을 막을 수 있어요.

## 알아 둘 것

- **오프라인 진행은 옮겨지지 않아요.** 오프라인에서 쌓은 진행은 그 브라우저에만 있고, 온라인은 새 프로필로 시작해요.
- **익명 로그인이라** 브라우저 데이터를 지우면 계정(친구 목록 포함)을 잃어요. 나중에 Google 로그인 연결을 붙이는 게 좋아요.
- **운영:** 신고는 Realtime Database `reports`에 쌓여요. 이용 정지는 `bans/{uid}`에 `true`를 넣으면 채팅 · 친구 신청이 막혀요.
- **전체 채팅 정리:** 서버가 없어서 접속한 사람이 하루 지난 글을 조금씩 지워요.
- **욕설 가림**은 받는 사람 화면에서 해요 (옵션에서 끄기 가능). 서버에서 막는 것은 글자 수 · 도배 간격 · 사칭뿐이에요.
