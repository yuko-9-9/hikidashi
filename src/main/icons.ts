// 左の欄の見出しに出す、各サービスのアイコン（そのサービスのサイトのアイコン＝ファビコン）。
// 絵を自分で描かず、サイトが出しているアイコンを読みに行って、userData/icons に30日覚えておく。読めなければ空（画面は代わりの絵を出す）。
import fs from 'node:fs';
import path from 'node:path';
import { net } from 'electron';

export type IconKey = 'cal' | 'cw' | 'slack' | 'notion';
const DOMAIN: Record<IconKey, string> = { cal: 'calendar.google.com', cw: 'www.chatwork.com', slack: 'slack.com', notion: 'www.notion.so' };
const KEEP = 30 * 86400000;
let dir = '';
const memo = new Map<IconKey, string>();

export function init(dataDir: string): void { dir = path.join(dataDir, 'icons'); }

const isPng = (b: Buffer) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const toData = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;

export async function get(key: IconKey): Promise<string> {
  if (!(key in DOMAIN)) return '';
  const hit = memo.get(key);
  if (hit) return hit;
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
