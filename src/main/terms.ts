// アプリの中の端末。Muse Code 用と、Claude アカウントのログイン用と、「ターミナル」のタブのシェル（仕事場ごと）を扱う。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IPty } from 'node-pty';
import type { Emit, Ok, TermId, TermStartOpts } from '../shared/types';
import type { StoreLike } from './claude';
import { binPath, cleanEnv, expandHome } from './claude';

// node-pty は端末を開くときに spawn-helper を実行する。npm の入れ方によっては実行権限が付かず、
// 「posix_spawnp failed」で端末が開けないので、起動時に権限を付けておく。
// .app にしたときは asar の外（app.asar.unpacked）にあるものを使う。
function ensureSpawnHelper(): void {
  if (process.platform === 'win32') return;
  let root: string;
  try { root = path.dirname(require.resolve('node-pty/package.json')); } catch { return; }
  root = root.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  for (const dir of [`prebuilds/${process.platform}-${process.arch}`, 'build/Release', 'build/Debug']) {
    const file = path.join(root, dir, 'spawn-helper');
    try {
      const st = fs.statSync(file);
      if ((st.mode & 0o111) !== 0o111) fs.chmodSync(file, st.mode | 0o755);
    } catch { /* 無い・変えられない（署名済みの .app など）ときはそのまま */ }
  }
}
ensureSpawnHelper();

// 部品が入っていなくてもアプリ全体は動くように、ここだけ読み込みに失敗しても続ける
let pty: typeof import('node-pty') | null = null;
try { pty = require('node-pty') as typeof import('node-pty'); } catch { pty = null; }

let emit: Emit = () => {};
let store: StoreLike | null = null;
const sessions = new Map<TermId, IPty>();

export function init(send: Emit, settingsStore: StoreLike): void { emit = send; store = settingsStore; }

const shq = (s: string) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export function start(id: TermId, { kind, cols = 100, rows = 30, profileId }: TermStartOpts): Ok & { already?: boolean } {
  if (!pty || !store) return { ok: false, message: '端末の部品（node-pty）を読み込めませんでした。README の「困ったとき」を見てください。' };
  const shellOf = /^shell:([a-z0-9-]{1,40})$/i.exec(String(id));
  if (id !== 'muse' && id !== 'login' && !shellOf) return { ok: false, message: '不明な端末です。' };
  if ((kind === 'shell') !== !!shellOf) return { ok: false, message: '不明な端末の種類です。' };
  if (sessions.has(id)) return { ok: true, already: true };

  const settings = store.get();
  let env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: process.env.LANG || 'ja_JP.UTF-8' };
  delete env.ELECTRON_RUN_AS_NODE;
  let cwd = os.homedir();
  let firstCommand = '';

  if (kind === 'muse') {
    cwd = expandHome(settings.museDir || '~');
    if (!fs.existsSync(cwd)) return { ok: false, message: `Muse Code で開くフォルダが見つかりません：${cwd}` };
    firstCommand = settings.museCmd || 'muse';
  } else if (kind === 'login') {
    const profile = settings.profiles.find((p) => p.id === profileId) || store.activeProfile();
    // API キーや、ほかの Claude Code から受け継いだ変数を外して、アカウントのログインだけで動かす
    env = cleanEnv(env);
    if (profile.configDir) {
      const dir = expandHome(profile.configDir);
      fs.mkdirSync(dir, { recursive: true });
      env.CLAUDE_CONFIG_DIR = dir;
    } else {
      delete env.CLAUDE_CONFIG_DIR;
    }
    // 会話の画面（「このフォルダを信頼しますか」が出る）を開かず、ログインだけをする（Claude のプラン＝claude.ai のアカウントで）
    const bin = binPath();
    firstCommand = `${bin ? shq(bin) : 'claude'} auth login --claudeai`;
  } else if (kind === 'shell') {
    // 「ターミナル」のタブ：ふだんのターミナルと同じログインシェルを、設定のフォルダで開くだけ（何も打ち込まない）
    if (!shellOf || !settings.profiles.some((p) => p.id === shellOf[1])) return { ok: false, message: 'その仕事場はありません。' };
    cwd = expandHome(settings.termDir || '~');
    if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return { ok: false, message: `ターミナルで開くフォルダが見つかりません：${cwd}（設定の「AI・ターミナル」で変えられます）` };
  } else {
    return { ok: false, message: '不明な端末の種類です。' };
  }

  const shell = process.env.SHELL || '/bin/zsh';
  let p: IPty;
  try {
    // ログインシェルで開くので、ふだんのターミナルと同じ PATH で muse や claude が見つかる
    p = pty.spawn(shell, ['-l'], { name: 'xterm-256color', cols, rows, cwd, env: env as Record<string, string> });
  } catch (e) {
    return { ok: false, message: `端末を開けませんでした：${(e as Error).message}` };
  }
  sessions.set(id, p);
  let sent = false;
  p.onData((d) => {
    emit('term:data', { id, data: d });
    if (!sent && firstCommand) {
      sent = true;
      setTimeout(() => { try { p.write(firstCommand + '\r'); } catch { /* 閉じた後 */ } }, 250);
    }
  });
  p.onExit(({ exitCode }) => {
    sessions.delete(id);
    emit('term:exit', { id, exitCode });
  });
  return { ok: true };
}

export function write(id: TermId, data: string): void { const p = sessions.get(id); if (p && typeof data === 'string') p.write(data); }
export function resize(id: TermId, cols: number, rows: number): void {
  const p = sessions.get(id);
  if (p && cols > 1 && rows > 0) { try { p.resize(Math.min(cols, 500), Math.min(rows, 300)); } catch { /* 閉じた後 */ } }
}
export function kill(id: TermId): Ok { const p = sessions.get(id); if (p) { try { p.kill(); } catch { /* 閉じた後 */ } } return { ok: true }; }
export function killAll(): void { for (const id of [...sessions.keys()]) kill(id); }
