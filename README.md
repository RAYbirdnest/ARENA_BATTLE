# ARENA_BATTLE 0.1

아레나 형식의 1 vs 1 배틀 테스트 게임입니다.

## 실행 방법

Node.js 20 이상이 필요합니다.

```bash
npm install          # 처음 한 번
npm run dev:client   # 개발 서버 → 브라우저에서 http://localhost:5173
```

- Firebase 설정 없이 실행하면 **오프라인(게스트) 모드**입니다. 진행도는 그 브라우저에만 저장됩니다.
- Firebase를 쓰려면 `packages/client/.env.example`을 `packages/client/.env.local`로 복사하고 값을 채우세요. (`.env.local`은 Git에 올라가지 않습니다.)
- 지금 매치는 모두 로컬 봇전입니다: **8인 아레나**(나 + 봇 7명), **1v1 연습전**. 여러 사람이 함께하는 온라인 매칭은 다음 단계에서 붙입니다.

## 조작

| PC | 모바일 |
|---|---|
| WASD · 방향키 이동, 마우스 조준 | 왼쪽 조이스틱 이동 |
| Q · E · R · F: 누르고 있으면 범위 표시, 떼면 마우스 쪽으로 시전 (Esc · 우클릭 취소) | 스킬 버튼을 끌어 방향 · 거리 조준, 떼면 시전 / 톡 누르면 보이는 적 자동 조준 / 위쪽 ✕로 끌면 취소 |
| Space 대쉬 | 대쉬 버튼 |
| 평타는 사거리 안의 **보이는** 적에게 자동 | 같음 |
| 시야: 마우스 쪽 부채꼴 + 몸 주변만 보이고 석주 뒤는 가려짐 | 시야는 보이는 적 → 이동 방향 쪽 |

## 폴더

- `packages/shared` — 게임 규칙 · 전투 시뮬레이션 (브라우저 · 서버 공용, DOM 없음)
- `packages/client` — 브라우저 클라이언트 (Vite · Phaser 3)
- `firebase` — Firestore · RTDB 보안 규칙과 규칙 테스트
