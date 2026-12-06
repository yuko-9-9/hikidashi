// 左の欄の見出しに出す、各サービスのアイコン。絵は自分で描かない。上から順に試す。
//   1. Mac に入っているそのアプリのアイコン（Finder や Dock と同じもの）
//      a. そのアプリが受け持つ slack:// などの形から、アプリを探してもらう（どこに入れていても見つかる）
//      b. /Applications と ~/Applications にある Slack.app などのアイコン
//   2. 無ければ、そのサービスのサイトのアイコン（ファビコン）を読みに行って、userData/icons に30日覚えておく
//   どれもだめなら url は空にして、why に理由を入れる（画面は代わりの絵を出し、マウスを乗せると理由が見える）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, nativeImage, net } from 'electron';
import type { IconResult } from '../shared/types';

export type IconKey = 'cal' | 'cw' | 'slack' | 'notion';
const DOMAIN: Record<IconKey, string> = { cal: 'calendar.google.com', cw: 'www.chatwork.com', slack: 'slack.com', notion: 'www.notion.so' };
const KEEP = 30 * 86400000;
const RETRY_AFTER = 10 * 60000; // 読めなかったときは、10分は試し直さない（開くたびに通信しない）
// Mac のアプリ（Googleカレンダーはアプリが無いので、サイトのアイコン）
const APPS: Partial<Record<IconKey, { scheme: string; names: string[] }>> = {
  slack: { scheme: 'slack://', names: ['Slack.app'] },
  notion: { scheme: 'notion://', names: ['Notion.app'] },
  cw: { scheme: 'chatwork://', names: ['Chatwork.app', 'ChatWork.app'] },
};
let dir = '';
const memo = new Map<IconKey, string>();
const failed = new Map<IconKey, { at: number; why: string }>();

export function init(dataDir: string): void { dir = path.join(dataDir, 'icons'); }

export const isPng = (b: Buffer): boolean => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
const toData = (b: Buffer) => `data:image/png;base64,${b.toString('base64')}`;
const short = (e: unknown) => String((e as Error)?.message || e).replace(/\s+/g, ' ').slice(0, 80);

async function appIcon(key: IconKey, why: string[]): Promise<string> {
  const a = APPS[key];
  if (!a) return '';
  if (process.platform !== 'darwin') { why.push('Mac ではないのでアプリのアイコンは使わない'); return ''; }
  // a. slack:// などを受け持つアプリ
  try {
    const info = await app.getApplicationInfoForProtocol(a.scheme);
    if (info && info.icon && !info.icon.isEmpty()) return info.icon.toDataURL();
    why.push(`${a.scheme} のアプリ：アイコンが空`);
  } catch (e) {
    why.push(`${a.scheme} のアプリ：見つからない（${short(e)}）`);
  }
  // b. よくある置き場所
  let seen = false;
  for (const name of a.names) {
    for (const where of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      const p = path.join(where, name);
      if (!fs.existsSync(p)) continue;
      seen = true;
      try {
        const img = await app.getFileIcon(p, { size: 'normal' });
        if (!img.isEmpty()) return img.toDataURL();
        why.push(`${name}：アイコンが空`);
      } catch (e) { why.push(`${name}：アイコンを読めない（${short(e)}）`); }
      try {
        const thumb = await nativeImage.createThumbnailFromPath(p, { width: 64, height: 64 });
        if (!thumb.isEmpty()) return thumb.toDataURL();
      } catch (e) { why.push(`${name}：縮小画像も作れない（${short(e)}）`); }
    }
  }
  if (!seen) why.push(`${a.names[0]}：アプリのフォルダに無い`);
  return '';
}

// サイトのアイコン。PNG はそのまま、ほかの形（.ico など）は Electron に読めたら PNG にする
function asPng(b: Buffer): Buffer | null {
  if (isPng(b)) return b;
  try {
    const img = nativeImage.createFromBuffer(b);
    return img.isEmpty() ? null : img.toPNG();
  } catch { return null; }
}
async function siteIcon(key: IconKey, why: string[]): Promise<string> {
  const urls = [
    { label: 'Googleのアイコン置き場', url: `https://www.google.com/s2/favicons?domain=${DOMAIN[key]}&sz=64` },
    { label: 'DuckDuckGoのアイコン置き場', url: `https://icons.duckduckgo.com/ip3/${DOMAIN[key]}.ico` },
  ];
  for (const u of urls) {
    try {
      const res = await net.fetch(u.url, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) { why.push(`${u.label}：HTTP ${res.status}`); continue; }
      const raw = Buffer.from(await res.arrayBuffer());
      if (raw.length > 200000) { why.push(`${u.label}：大きすぎる`); continue; }
      const png = asPng(raw);
      if (!png) { why.push(`${u.label}：画像として読めない`); continue; }
      const file = dir ? path.join(dir, `${key}.png`) : '';
      if (file) { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, png); } catch { /* 覚えられなくても出す */ } }
      return toData(png);
    } catch (e) {
      why.push(`${u.label}：つながらない（${short(e)}）`);
    }
  }
  return '';
}

export async function get(key: IconKey): Promise<IconResult> {
  if (!(key in DOMAIN)) return { url: '', why: '知らない欄' };
  const hit = memo.get(key);
  if (hit) return { url: hit, why: '' };
  const f = failed.get(key);
  if (f && Date.now() - f.at < RETRY_AFTER) return { url: '', why: f.why };
  const why: string[] = [];
  let url = await appIcon(key, why);
  if (!url) {
    const file = dir ? path.join(dir, `${key}.png`) : '';
    try {
      if (file && Date.now() - fs.statSync(file).mtimeMs < KEEP) {
        const b = fs.readFileSync(file);
        if (isPng(b)) url = toData(b);
      }
    } catch { /* まだ無い */ }
  }
  if (!url) url = await siteIcon(key, why);
  if (url) { memo.set(key, url); failed.delete(key); return { url, why: '' }; }
  const text = why.join('／') || '理由はわかりません';
  failed.set(key, { at: Date.now(), why: text });
  return { url: '', why: text };
}
