// 左の欄の見出しに出す、各サービスのアイコン。絵は自分で描かない。
//   1. Mac に入っているそのアプリ（Slack・Notion・Chatwork）のアイコン（Finder や Dock と同じもの）
//   2. 無ければ、そのサービスのサイトのアイコン（ファビコン）を読みに行って、userData/icons に30日覚えておく
//   どちらも無ければ空（画面は代わりの絵を出す）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, net } from 'electron';

export type IconKey = 'cal' | 'cw' | 'slack' | 'notion';
const DOMAIN: Record<IconKey, string> = { cal: 'calendar.google.com', cw: 'www.chatwork.com', slack: 'slack.com', notion: 'www.notion.so' };
const KEEP = 30 * 86400000;
// Mac のアプリの名前（Googleカレンダーはアプリが無いので、サイトのアイコン）
const APP_NAMES: Partial<Record<IconKey, string[]>> = { slack: ['Slack.app'], notion: ['Notion.app'], cw: ['Chatwork.app', 'ChatWork.app'] };
let dir = '';
const memo = new Map<IconKey, string>();

export function init(dataDir: string): void { dir = path.join(dataDir, 'icons'); }

const isPng = (b: Buffer) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const toData = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;

async function appIcon(key: IconKey): Promise<string> {
  if (process.platform !== 'darwin') return '';
  for (const name of APP_NAMES[key] || []) {
    for (const dir of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      const p = path.join(dir, name);
      if (!fs.existsSync(p)) continue;
      try {
        const img = await app.getFileIcon(p, { size: 'normal' });
        if (!img.isEmpty()) return img.toDataURL();
      } catch { /* 次を見る */ }
    }
  }
  return '';
}

export async function get(key: IconKey): Promise<string> {
  if (!(key in DOMAIN)) return '';
  const hit = memo.get(key);
  if (hit) return hit;
  const fromApp = await appIcon(key);
  if (fromApp) { memo.set(key, fromApp); return fromApp; }
  const file = dir ? path.join(dir, `${key}.png`) : '';
  try {
    if (file && Date.now() - fs.statSync(file).mtimeMs < KEEP) {
      const b = fs.readFileSync(file);
      if (isPng(b)) { memo.set(key, toData(b)); return memo.get(key) || ''; }
    }
  } catch { /* まだ無い */ }
  try {
    const res = await net.fetch(`https://www.google.com/s2/favicons?domain=${DOMAIN[key]}&sz=64`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return '';
    const b = Buffer.from(await res.arrayBuffer());
    if (!isPng(b) || b.length > 200000) return '';
    if (file) { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, b); } catch { /* 覚えられなくても出す */ } }
    memo.set(key, toData(b));
    return memo.get(key) || '';
  } catch {
    return '';
  }
}
