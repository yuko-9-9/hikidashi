// Hikidashi の組み立て（electron-vite）。
//   main     … 裏方（src/main）。Claude Code の会話を読む係（claude-sessions）も別のファイルとして出す
//   preload  … 画面に渡す窓口（src/preload）。サンドボックスで動くので electron 以外は読まない
//   renderer … 画面（src/renderer、React）
// 出力は out/。npm start（electron-vite dev）では画面の変更がすぐ反映される。
import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// 本番の画面は外のものを読まない（index.html の CSP）。開発中だけ、Vite の仕組みに要るものを許す
const CSP_PROD = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; object-src 'none'; base-uri 'none'";
const CSP_DEV = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://localhost:* http://localhost:*; object-src 'none'; base-uri 'none'";
function devCsp(): Plugin {
  return {
    name: 'hikidashi-dev-csp',
    transformIndexHtml(html, ctx) {
      return ctx.server ? html.replace(CSP_PROD, CSP_DEV) : html;
    },
  };
}

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'claude-sessions': resolve('src/main/claude-sessions.ts'),
        },
      },
    },
  },
  preload: {},
  renderer: {
    plugins: [react(), devCsp()],
  },
});
