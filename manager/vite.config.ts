import { defineConfig, type Plugin } from 'vite';
import preact from '@preact/preset-vite';

// 빌드마다 바뀌는 값. 웹앱이 version.json 과 비교해서 새 버전이면 새로고침한다 (src/update.ts)
const BUILD_ID = process.env.GITHUB_SHA || (process.env.NODE_ENV === 'production' ? `local-${Date.now()}` : 'dev');

function versionFile(): Plugin {
  return {
    name: 'version-file',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify({ build: BUILD_ID }) + '\n' });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [preact(), versionFile()],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  build: { target: 'safari15', outDir: 'dist', chunkSizeWarningLimit: 2000 },
});
