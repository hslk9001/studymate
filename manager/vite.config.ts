import { defineConfig, type Plugin } from 'vite';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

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

/**
 * 우리 코드와 정해 둔 서버 말고는 아무것도 실행하거나 부르지 못하게 하는 정책(CSP).
 * GitHub Pages 는 응답 머리글을 못 바꿔서 <meta> 로 넣는다 (액자 막기는 meta 로 안 돼서 화면마다 첫 스크립트가 한다).
 */
function csp(): Plugin {
  const dev = process.env.NODE_ENV === 'development'; // 시험용 빌드만 로컬 에뮬레이터에 붙는다
  const ai = process.env.VITE_AI_BASE ? [new URL(process.env.VITE_AI_BASE).origin] : ['https://api.anthropic.com', 'https://api.openai.com', 'https://generativelanguage.googleapis.com'];
  return {
    name: 'csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
        const policy = [
          "default-src 'self'",
          `script-src 'self' ${inline.join(' ')} https://apis.google.com`, // 구글 로그인 창
          "style-src 'self' 'unsafe-inline'",
          "img-src 'self' data: blob:",
          `connect-src 'self' https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com ${ai.join(' ')}${dev ? ' http://127.0.0.1:* http://localhost:*' : ''}`,
          'frame-src https://*.firebaseapp.com',
          "object-src 'none'",
          "base-uri 'none'",
          "form-action 'none'",
        ].join('; ');
        return html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
      },
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [versionFile(), csp()],
  define: { __BUILD_ID__: JSON.stringify(BUILD_ID) },
  build: {
    target: 'safari15',
    outDir: 'dist',
    license: { fileName: 'licenses.txt' }, // 묶어 넣은 오픈소스의 저작권 표시 (설정 → 보안·기타 → 버전)
    chunkSizeWarningLimit: 2000,
    // 매니저(index.html)와 학생 웹앱(student/index.html, 아이폰·아이패드용), 총괄(admin/index.html, 운영자용)을 같이 만든다
    rollupOptions: { input: { main: resolve(__dirname, 'index.html'), student: resolve(__dirname, 'student/index.html'), admin: resolve(__dirname, 'admin/index.html') } },
  },
});
