import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// shared 패키지는 빌드 없이 TypeScript 원본을 바로 가져온다 (tsconfig.base.json의 paths와 같은 규칙)
export default defineConfig({
  // 상대 경로로 빌드해서 GitHub Pages(…github.io/ARENA_BATTLE/)에서도, 로컬에서도 같은 결과가 나온다
  base: './',
  resolve: {
    alias: [
      { find: /^@augmentia\/shared\/(.*)$/, replacement: fileURLToPath(new URL('../shared/src/$1', import.meta.url)) },
    ],
  },
  server: { port: 5173, host: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2600,
  },
});
