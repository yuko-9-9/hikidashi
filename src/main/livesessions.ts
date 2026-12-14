// いま動いている Claude Code の会話を調べる（Claude のアプリの Code・ターミナル・VS Code で動いているもの）。
// Claude Code は、動いているあいだ「設定のフォルダ（~/.claude など）/sessions/<プロセスの番号>.json」に、
// どの会話か（sessionId）・いまの様子（busy＝返事を書いている／waiting＝許可か返事を待っている／idle＝止まっている）・どこから動かしたか（entrypoint）を書き、終わると消す。
// Remote Control でつながっている会話は bridgeSessionId（session_… か cse_…）も書くので、claude.ai で開くリンクを作る。
// ここでは読むだけで、書き換えない。Hikidashi の Claude 欄など SDK から動かしたもの（entrypoint が sdk- で始まる）は数えない。
import fs from 'node:fs';
import path from 'node:path';
import type { LiveSession } from '../shared/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FILES = 300;
const MAX_BYTES = 256 * 1024;

// どこで動いているか（画面に出す呼び名）
export function whereOf(entrypoint: unknown): string {
  const e = String(entrypoint || '');
  if (e.startsWith('claude-desktop') || e === 'local-agent') return 'Claude のアプリ';
  if (e === 'cli') return 'ターミナル';
  if (e === 'claude-vscode') return 'VS Code';
  return 'Hikidashi の外';
}
// Remote Control の会話を claude.ai で開くリンク（cse_… は session_… と同じ会話）。形が違えば空
export function remoteUrl(id: unknown): string {
  const m = /^(?:session|cse)_([A-Za-z0-9_-]{8,200})$/.exec(String(id || ''));
  return m ? `https://claude.ai/code/session_${m[1]}` : '';
}
const STATE: Record<string, LiveSession['state']> = { busy: 'busy', shell: 'busy', waiting: 'waiting', idle: 'idle' };
const RANK: Record<LiveSession['state'], number> = { busy: 3, waiting: 2, idle: 1 };

// プロセスが生きているか（同じ Mac の中だけ。EPERM は「ある」）
export function pidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

// dir：設定のフォルダの sessions。known：そのフォルダを読めたか（読めなければ、動いているかは分からない）
export function readLive(dir: string, alive: (pid: number) => boolean = pidAlive): { known: boolean; items: LiveSession[] } {
  let names: string[];
  try { names = fs.readdirSync(dir).filter((n) => /^\d+\.json$/.test(n)).slice(0, MAX_FILES); } catch { return { known: false, items: [] }; }
  const best = new Map<string, LiveSession>();
  for (const n of names) {
    let j: Record<string, unknown>;
    try {
      const file = path.join(dir, n);
      if (fs.statSync(file).size > MAX_BYTES) continue;
      j = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    const sessionId = String(j.sessionId || '');
    const pid = Number(j.pid ?? parseInt(n, 10));
    const ep = String(j.entrypoint || '');
    if (!UUID.test(sessionId) || ep.startsWith('sdk-') || !alive(pid)) continue;
    const state = STATE[String(j.status || '')] || 'idle';
    const prev = best.get(sessionId);
    const remote = remoteUrl(j.bridgeSessionId);
    if (!prev || RANK[state] > RANK[prev.state]) best.set(sessionId, { sessionId, state, where: whereOf(ep), ...(remote ? { remote } : prev?.remote ? { remote: prev.remote } : {}) });
    else if (remote && !prev.remote) prev.remote = remote;
  }
  return { known: true, items: [...best.values()] };
}
