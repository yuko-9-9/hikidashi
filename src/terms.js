'use strict';
// アプリの中の端末。Muse Code 用と、Claude アカウントのログイン用の2つを扱う。
const fs = require('fs');
const os = require('os');
const path = require('path');

// node-pty は端末を開くときに spawn-helper を実行する。npm の入れ方によっては実行権限が付かず、
// 「posix_spawnp failed」で端末が開けないので、起動時に権限を付けておく。
// .app にしたときは asar の外（app.asar.unpacked）にあるものを使う。
function ensureSpawnHelper() {
  if (process.platform === 'win32') return;
  let root;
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

let pty = null;
try { pty = require('node-pty'); } catch (e) { pty = null; }

let emit = () => {};
let store = null;
let claude = null;
const sessions = new Map(); // id -> pty

function init(send, settingsStore, claudeModule) { emit = send; store = settingsStore; claude = claudeModule; }

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function start(id, { kind, cols = 100, rows = 30, profileId } = {}) {
  if (!pty) return { ok: false, message: '端末の部品（node-pty）を読み込めませんでした。README の「困ったとき」を見てください。' };
  if (!['muse', 'login'].includes(id)) return { ok: false, message: '不明な端末です。' };
  if (sessions.has(id)) return { ok: true, already: true };

  const settings = store.get();
  let env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: process.env.LANG || 'ja_JP.UTF-8' };
  delete env.ELECTRON_RUN_AS_NODE;
  let cwd = os.homedir();
  let firstCommand = '';

  if (kind === 'muse') {
    cwd = claude.expandHome(settings.museDir || '~');
    if (!fs.existsSync(cwd)) return { ok: false, message: `Muse Code で開くフォルダが見つかりません：${cwd}` };
    firstCommand = settings.museCmd || 'muse';
  } else if (kind === 'login') {
    const profile = settings.profiles.find((p) => p.id === profileId) || store.activeProfile();
    // API キーや、ほかの Claude Code から受け継いだ変数を外して、アカウントのログインだけで動かす
    env = claude.cleanEnv(env);
    if (profile.configDir) {
      const dir = claude.expandHome(profile.configDir);
      fs.mkdirSync(dir, { recursive: true });
      env.CLAUDE_CONFIG_DIR = dir;
    } else {
      delete env.CLAUDE_CONFIG_DIR;
    }
    const bin = claude.binPath();
    firstCommand = bin ? shq(bin) : 'claude';
  } else {
    return { ok: false, message: '不明な端末の種類です。' };
  }

  const shell = process.env.SHELL || '/bin/zsh';
  let p;
  try {
    // ログインシェルで開くので、ふだんのターミナルと同じ PATH で muse や claude が見つかる
    p = pty.spawn(shell, ['-l'], { name: 'xterm-256color', cols, rows, cwd, env });
  } catch (e) {
    return { ok: false, message: `端末を開けませんでした：${e.message}` };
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

function write(id, data) { const p = sessions.get(id); if (p && typeof data === 'string') p.write(data); }
function resize(id, cols, rows) {
  const p = sessions.get(id);
  if (p && cols > 1 && rows > 0) { try { p.resize(Math.min(cols, 500), Math.min(rows, 300)); } catch { /* 閉じた後 */ } }
}
function kill(id) { const p = sessions.get(id); if (p) { try { p.kill(); } catch { /* 閉じた後 */ } } return { ok: true }; }
function killAll() { for (const id of [...sessions.keys()]) kill(id); }

module.exports = { init, start, write, resize, kill, killAll };
