'use strict';
// しごと机そのものの情報：今の版（git のコミット）・コードが変わったか・部品が足りているか。
// 「開き直して最新にする」のお知らせと、デスクトップのアイコンから開いたときの PATH に使う。
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');

// .git を直接読んで、今のコミットの短い番号を返す（git コマンドは使わない）
function gitHead(root = ROOT) {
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

// package.json に書いてあるのに node_modules に入っていない部品（npm install が要る）
function missingDeps(root = ROOT) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return Object.keys(pkg.dependencies || {}).filter((d) => !fs.existsSync(path.join(root, 'node_modules', ...d.split('/'), 'package.json')));
  } catch { return []; }
}

function info(root = ROOT) {
  let version = '';
  try { version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version || ''; } catch { /* 無くても続ける */ }
  return { version, commit: gitHead(root), root, launcher: process.env.SHIGOTO_LAUNCHER === '1', missing: missingDeps(root) };
}

// src・renderer・package.json が変わったら知らせる（続けて変わるときは、まとめて1回）
function watchCode(onChange, root = ROOT, wait = 1500) {
  let timer = null;
  const fire = () => {
    clearTimeout(timer);
    timer = setTimeout(() => onChange({ commit: gitHead(root), missing: missingDeps(root) }), wait);
  };
  const ignore = (f) => !f || /(^|[\\/])\.|\.tmp$|~$/.test(String(f));
  const watchers = [];
  for (const sub of ['src', 'renderer']) {
    try { watchers.push(fs.watch(path.join(root, sub), { recursive: true }, (_ev, f) => { if (!ignore(f)) fire(); })); } catch { /* 見張れなくても続ける */ }
  }
  try { watchers.push(fs.watch(root, (_ev, f) => { if (f === 'package.json' || f === 'package-lock.json') fire(); })); } catch { /* 同上 */ }
  return () => { clearTimeout(timer); for (const w of watchers) w.close(); };
}

// デスクトップのアイコンから開くと PATH が短いので、ふだんのターミナルと同じ PATH をもらう
function loginPath() {
  const shell = process.env.SHELL || '/bin/zsh';
  return new Promise((resolve) => {
    execFile(shell, ['-ilc', 'printf "\\n__PATH__%s\\n" "$PATH"'], { timeout: 15000, env: { ...process.env, TERM: 'dumb' } }, (_err, stdout) => {
      const m = String(stdout || '').match(/__PATH__(.*)/);
      resolve(m ? m[1].trim() : '');
    });
  });
}

module.exports = { gitHead, missingDeps, info, watchCode, loginPath, ROOT };
