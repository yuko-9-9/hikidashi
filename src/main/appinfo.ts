// Hikidashi そのものの情報：今の版（git のコミット）・コードが変わったか・部品が足りているか。
// 「開き直して最新にする」のお知らせと、デスクトップのアイコンから開いたときの PATH に使う。
import fs from 'node:fs';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import type { AppInfo, CodeChange } from '../shared/types';

// Hikidashi のフォルダ。デスクトップのアイコン（Hikidashi.app）から開いたときは起動役が SHIGOTO_ROOT を渡す。
// 組み立てたあと（out/main）でも、試験（src/main）でも、2つ上が Hikidashi のフォルダ。
export const ROOT = process.env.SHIGOTO_ROOT || path.resolve(__dirname, '..', '..');

// .git を直接読んで、今のコミットの短い番号を返す（git コマンドは使わない）
export function gitHead(root = ROOT): string {
  try {
    const head = fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head.slice(0, 7);
    const ref = head.slice(4).trim();
    const file = path.join(root, '.git', ...ref.split('/'));
    if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim().slice(0, 7);
    const packed = fs.readFileSync(path.join(root, '.git', 'packed-refs'), 'utf8');
    const line = packed.split('\n').find((l) => l.endsWith(` ${ref}`));
    return line ? line.slice(0, 7) : '';
  } catch { return ''; }
}

// package.json に書いてあるのに node_modules に入っていない部品（npm install が要る）。
// 組み立てに使う部品（devDependencies）も見る。足りないと「開き直す前の組み立て」ができないため
export function missingDeps(root = ROOT): string[] {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
    const names = [...Object.keys(pkg.dependencies || {}), ...Object.keys(pkg.devDependencies || {})];
    return names.filter((d) => !fs.existsSync(path.join(root, 'node_modules', ...d.split('/'), 'package.json')));
  } catch { return []; }
}

export function info(root = ROOT): AppInfo {
  let version = '';
  try { version = (JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version?: string }).version || ''; } catch { /* 無くても続ける */ }
  return { version, commit: gitHead(root), root, launcher: process.env.SHIGOTO_LAUNCHER === '1', missing: missingDeps(root) };
}

// src と package.json が変わったら知らせる（続けて変わるときは、まとめて1回）。
// フォルダの見張り（fs.watch）は、別の場所（Cowork の作業場など）から書き換えたときに届かないことがあるので、
// コミット（.git の HEAD）と package.json の更新時刻も、every ミリ秒ごとに見比べる
const mtimeOf = (f: string) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
export function watchCode(onChange: (c: CodeChange) => void, root = ROOT, wait = 1500, every = 10000): () => void {
  let timer: NodeJS.Timeout | undefined;
  const pkg = path.join(root, 'package.json');
  let head = gitHead(root);
  let pkgAt = mtimeOf(pkg);
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      head = gitHead(root);
      pkgAt = mtimeOf(pkg);
      onChange({ commit: head, missing: missingDeps(root) });
    }, wait);
  };
  const ignore = (f: string | Buffer | null) => !f || /(^|[\\/])\.|\.tmp$|~$/.test(String(f));
  const watchers: fs.FSWatcher[] = [];
  try { watchers.push(fs.watch(path.join(root, 'src'), { recursive: true }, (_ev, f) => { if (!ignore(f)) fire(); })); } catch { /* 見張れなくても続ける */ }
  try { watchers.push(fs.watch(root, (_ev, f) => { if (f === 'package.json' || f === 'package-lock.json') fire(); })); } catch { /* 同上 */ }
  const poll = setInterval(() => {
    const h = gitHead(root);
    const p = mtimeOf(pkg);
    if ((h && h !== head) || p !== pkgAt) { head = h || head; pkgAt = p; fire(); }
  }, every);
  poll.unref?.();
  return () => { clearTimeout(timer); clearInterval(poll); for (const w of watchers) w.close(); };
}

// デスクトップのアイコンから開くと PATH が短いので、ふだんのターミナルと同じ PATH をもらう
export function loginPath(): Promise<string> {
  const shell = process.env.SHELL || '/bin/zsh';
  return new Promise((resolve) => {
    execFile(shell, ['-ilc', 'printf "\\n__PATH__%s\\n" "$PATH"'], { timeout: 15000, env: { ...process.env, TERM: 'dumb' } }, (_err, stdout) => {
      const m = String(stdout || '').match(/__PATH__(.*)/);
      resolve(m ? m[1].trim() : '');
    });
  });
}

// 開き直す前の組み立て（electron-vite build）。Hikidashi のフォルダの部品を、Electron の Node として動かす
export function build(root = ROOT): Promise<{ ok: boolean; message: string }> {
  const cli = path.join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');
  if (!fs.existsSync(cli)) return Promise.resolve({ ok: false, message: '組み立ての部品（electron-vite）が入っていません。ターミナルで npm install をしてください。' });
  return new Promise((resolve) => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const child = spawn(process.execPath, [cli, 'build'], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let tail = '';
    const keep = (d: Buffer) => { tail = (tail + d.toString()).slice(-2000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill(), 5 * 60000);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, message: `組み立てを始められませんでした：${e.message}` }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const last = tail.split('\n').map((s) => s.trim()).filter(Boolean).slice(-3).join(' / ');
      resolve(code === 0 ? { ok: true, message: '' } : { ok: false, message: `組み立てに失敗しました${last ? `（${last.slice(0, 300)}）` : ''}。` });
    });
  });
}
