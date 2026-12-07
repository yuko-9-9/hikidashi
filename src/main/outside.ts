// 外のターミナル（Warp・Ghostty・iTerm2・Mac のターミナル）で、フォルダを開く。
//   Warp：公式の warp:// の形（warp://action/new_window?path=<フォルダ>）で新しい窓を開く
//   ほか：macOS の open -a <アプリ> <フォルダ>（フォルダを渡すと、そのフォルダで開く）
// 入っているかは、アプリのフォルダ（/Applications・~/Applications・Mac の「ユーティリティ」）にあるかで見る。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import type { Ok, TermApp, TermAppInfo } from '../shared/types';

type AppId = Exclude<TermApp, 'auto'>;
export const APPS: { id: AppId; name: string; bundles: string[] }[] = [
  { id: 'warp', name: 'Warp', bundles: ['Warp.app'] },
  { id: 'ghostty', name: 'Ghostty', bundles: ['Ghostty.app'] },
  { id: 'iterm', name: 'iTerm2', bundles: ['iTerm.app'] },
  { id: 'terminal', name: 'ターミナル（Mac標準）', bundles: ['Terminal.app'] },
];
const WHERE = () => ['/Applications', path.join(os.homedir(), 'Applications'), '/System/Applications/Utilities', '/Applications/Utilities'];

export function appPath(id: AppId, exists: (p: string) => boolean = fs.existsSync): string {
  const a = APPS.find((x) => x.id === id);
  if (!a) return '';
  for (const where of WHERE()) for (const b of a.bundles) { const p = path.join(where, b); if (exists(p)) return p; }
  return '';
}

export function list(exists: (p: string) => boolean = fs.existsSync): TermAppInfo[] {
  return APPS.map((a) => ({ id: a.id, name: a.name, installed: !!appPath(a.id, exists) }));
}

// 使うアプリ：選んだものが入っていればそれ。auto（または選んだものが無い）なら、入っているものを上から
export function choose(choice: TermApp, apps: TermAppInfo[]): TermAppInfo | null {
  const picked = choice !== 'auto' ? apps.find((a) => a.id === choice && a.installed) : undefined;
  return picked || apps.find((a) => a.installed) || null;
}

export const warpUrl = (dir: string): string => `warp://action/new_window?path=${encodeURIComponent(dir)}`;

export async function open(choice: TermApp, dir: string, openUrl: (u: string) => Promise<void>): Promise<Ok> {
  if (process.platform !== 'darwin') return { ok: false, message: '外のターミナルを開けるのは Mac だけです。' };
  let st: fs.Stats | null = null;
  try { st = fs.statSync(dir); } catch { st = null; }
  if (!st || !st.isDirectory()) return { ok: false, message: `フォルダが見つかりません：${dir}` };
  const app = choose(choice, list());
  if (!app) return { ok: false, message: 'ターミナルのアプリが見つかりませんでした。' };
  if (app.id === 'warp') {
    try { await openUrl(warpUrl(dir)); return { ok: true }; } catch (e) { return { ok: false, message: `Warp を開けませんでした：${(e as Error).message}` }; }
  }
  const p = appPath(app.id);
  return new Promise((resolve) => {
    execFile('open', ['-a', p, dir], { timeout: 15000 }, (err) => {
      resolve(err ? { ok: false, message: `${app.name} を開けませんでした：${err.message.split('\n')[0]}` } : { ok: true });
    });
  });
}
