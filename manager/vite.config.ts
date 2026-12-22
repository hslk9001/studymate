import { defineConfig, type Plugin } from 'vite';
import { resolve } from 'node:path';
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
  build: {
    target: 'safari15',
    outDir: 'dist',
    chunkSizeWarningLimit: 2000,
    // 매니저(index.html)와 학생 웹앱(student/index.html, 아이폰·아이패드용), 총괄(admin/index.html, 운영자용)을 같이 만든다
    rollupOptions: { input: { main: resolve(__dirname, 'index.html'), student: resolve(__dirname, 'student/index.html'), admin: resolve(__dirname, 'admin/index.html') } },
  },
});
