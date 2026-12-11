/// <reference types="vite/client" />

// packages/client/.env.local (Git에 올리지 않음). 비어 있으면 오프라인(게스트) 모드로 실행된다.
interface ImportMetaEnv {
  readonly VITE_FIREBASE_API_KEY?: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN?: string;
  readonly VITE_FIREBASE_DATABASE_URL?: string;
  readonly VITE_FIREBASE_PROJECT_ID?: string;
  readonly VITE_FIREBASE_APP_ID?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** 빌드할 때마다 바뀌는 ID (vite.config.ts). 배포된 version.json과 다르면 새 버전이 나온 것 */
declare const __BUILD_ID__: string;
