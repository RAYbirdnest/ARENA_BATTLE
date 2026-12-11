import { defineConfig, type Plugin } from 'vite';
import { fileURLToPath } from 'node:url';

// 빌드마다 새 ID. 게임은 몇 분마다 배포된 version.json을 읽어 자기 ID와 다르면 '새 버전' 안내를 띄운다
const BUILD_ID = new Date().toISOString().replace(/\D/g, '').slice(0, 14);

function versionFile(): Plugin {
  return {
    name: 'augmentia-version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) });
    },
  };
}

// shared 패키지는 빌드 없이 TypeScript 원본을 바로 가져온다 (tsconfig.base.json의 paths와 같은 규칙)
export default defineConfig({
  // 상대 경로로 빌드해서 GitHub Pages(…github.io/ARENA_BATTLE/)에서도, 로컬에서도 같은 결과가 나온다
  base: './',
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  plugins: [versionFile()],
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
