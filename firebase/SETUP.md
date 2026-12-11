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

- Windows PowerShell에서 "스크립트를 실행할 수 없으므로"가 나오면 **명령 프롬프트(cmd)** 에서 실행하세요.
- 배포 뒤 콘솔 **Firestore Database → 규칙** 탭이 몇백 줄로 바뀌었는지 확인하세요. 짧은 기본 규칙 그대로면
  게임에서 "Missing or insufficient permissions"가 나와요. 그때는 `firebase deploy --only firestore:rules --project 프로젝트ID`로 다시 올리거나,
  `firebase/firestore.rules` 내용을 규칙 탭에 붙여 넣고 **게시**하세요.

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

## 5. 점검 · 공지 켜고 끄기 (운영)

콘솔 **Realtime Database → 데이터** 탭의 맨 위(루트)에서 **+** 를 눌러 `status` 아래에 값을 넣어요.
접속 중인 사람에게도 바로 반영돼요. 이 경로는 누구나 읽을 수 있고, 콘솔에서만 바꿀 수 있어요.

| 키 | 값 | 하는 일 |
|---|---|---|
| `maintenance` | `true` / `false` | `true`면 **점검 화면**. 로비에 있던 사람은 바로, 경기 중인 사람은 경기가 끝난 뒤 점검 화면으로 가요. `false`로 바꾸면 모두 자동 새로고침돼요. |
| `maintenanceMessage` | 문구 | 점검 화면 안내 문구 (없으면 기본 문구) |
| `maintenanceEnd` | `2026-12-11 16:00` 또는 `16:00` | 예상 종료 시각 (한국 시간, `16:00`만 쓰면 오늘). 남은 시간이 함께 보여요. |
| `notice` | 문구 | 로비 위쪽 **공지 한 줄**. 비우거나 지우면 사라져요. 사용자가 ✕로 닫으면 문구가 바뀔 때까지 다시 안 보여요. |
| `noticeLevel` | `warn` | 공지를 눈에 띄는 주황색으로 (없으면 파란색) |

예) 점검 예고 → `notice`에 "오늘 16:00~17:00 서버 점검이 있어요", 시작할 때 `maintenance`를 `true`, 끝나면 `false`.

새 버전을 배포하면 게임이 몇 분 안에 알아채고 "새 버전이 나왔어요 [새로고침]" 줄을 띄워요 (따로 할 일 없음).

## 6. 온라인 매칭 · 파티 (8인 아레나)

8인 아레나는 온라인이면 진짜 사람끼리 매칭돼요. **보안 규칙을 한 번 더 배포**해야 켜져요
(배포 전에는 8인 아레나를 눌러도 자동으로 봇전으로 시작해요).

```bash
firebase deploy --only database --project 프로젝트ID
```

- **매칭:** 20초 동안 사람을 모으고, 빈자리는 봇이 채워요. 혼자면 봇 7명과 해요.
- **방장:** 게임 서버가 없어서 참가자 중 한 명(처음 매치를 연 사람)의 브라우저가 경기를 돌려요.
  방장이 나가거나 연결이 끊기면(또는 탭을 내려 6초 넘게 멈추면) 남은 사람이 이어받아요.
  전투 중에 이어받으면 그 판은 남은 체력 비율로 승패를 정하고 다음 라운드로 넘어가요.
- **파티:** 친구 목록의 **🎮 초대** → 친구가 수락 → 파티장이 8인 아레나를 누르면 같은 경기로 들어가요.
- **반응 속도:** 참가자는 방장을 거쳐서 0.1~0.3초쯤 늦게 반응해요. Colyseus 서버로 바꾸면 줄어요.
- **데이터 사용량:** 사람 1명이 한 판(6분 안팎)에 대략 4~5MB를 내려받아요. 무료(Spark) 요금제의
  Realtime Database 한도(월 10GB, 동시 접속 100)면 한 달에 사람 기준 2천 판 정도예요.
  콘솔 **Realtime Database → 사용량**에서 확인할 수 있어요.

## 권장: API 키 사용처 제한

Google Cloud 콘솔 → API 및 서비스 → 사용자 인증 정보 → 브라우저 키 → **애플리케이션 제한사항: HTTP 리퍼러**
`https://raybirdnest.github.io/*`, `http://localhost:*/*` 만 허용하면 남이 키를 가져가 할당량을 쓰는 것을 막을 수 있어요.

## 알아 둘 것

- **오프라인 진행은 옮겨지지 않아요.** 오프라인에서 쌓은 진행은 그 브라우저에만 있고, 온라인은 새 프로필로 시작해요.
- **익명 로그인이라** 브라우저 데이터를 지우면 계정(친구 목록 포함)을 잃어요. 나중에 Google 로그인 연결을 붙이는 게 좋아요.
- **운영:** 신고는 Realtime Database `reports`에 쌓여요. 이용 정지는 `bans/{uid}`에 `true`를 넣으면 채팅 · 친구 신청이 막혀요.
- **전체 채팅 정리:** 서버가 없어서 접속한 사람이 하루 지난 글을 조금씩 지워요.
- **욕설 가림**은 받는 사람 화면에서 해요 (옵션에서 끄기 가능). 서버에서 막는 것은 글자 수 · 도배 간격 · 사칭뿐이에요.
