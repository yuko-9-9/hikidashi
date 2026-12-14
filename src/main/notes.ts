// Mac の「メモ」アプリ（Apple Notes）。osascript の JavaScript（JXA）で、一覧・中身を読み、新しいメモを作り、メモで開く。
// 台本は決まったものだけ。メモの中身や ID は台本に埋め込まず、引数（argv）で渡す（文字の混ぜ込みで台本が変わらないように）。
// 初めて使うとき、macOS が「“Hikidashi”が“メモ”を操作しようとしています」と聞く（.app の Info.plist に NSAppleEventsUsageDescription が要る）。
import { execFile } from 'node:child_process';
import type { MemoItem, MemoList, MemoNote, Ok, Wrapped } from '../shared/types';

const LIST = `function run(argv) {
  const Notes = Application('Notes');
  const limit = Number(argv[0]) || 150;
  const all = Notes.notes;
  const ids = all.id(); const names = all.name(); const mods = all.modificationDate();
  const folderOf = {}; const deleted = {};
  let folders = [];
  try { folders = Notes.folders(); } catch (e) { folders = []; }
  for (let k = 0; k < folders.length; k++) {
    let fname = ''; let fids = [];
    try { fname = folders[k].name(); fids = folders[k].notes.id(); } catch (e) { continue; }
    const gone = /^(Recently Deleted|最近削除した項目)$/.test(fname);
    for (let j = 0; j < fids.length; j++) { if (gone) deleted[fids[j]] = 1; else if (!folderOf[fids[j]]) folderOf[fids[j]] = fname; }
  }
  const out = [];
  for (let i = 0; i < ids.length; i++) {
    if (deleted[ids[i]]) continue;
    out.push({ id: ids[i], name: names[i] || '', mod: mods[i] ? mods[i].toISOString() : '', folder: folderOf[ids[i]] || '' });
  }
  out.sort(function (a, b) { return a.mod < b.mod ? 1 : a.mod > b.mod ? -1 : 0; });
  return JSON.stringify(out.slice(0, limit));
}`;

const READ = `function run(argv) {
  const Notes = Application('Notes');
  const n = Notes.notes.byId(argv[0]);
  let folder = ''; try { folder = n.container().name(); } catch (e) {}
  return JSON.stringify({ id: n.id(), name: n.name(), text: n.plaintext(), mod: n.modificationDate().toISOString(), folder: folder });
}`;

const CREATE = `function run(argv) {
  const Notes = Application('Notes');
  const note = Notes.Note({ body: argv[0] });
  Notes.notes.push(note);
  let id = ''; try { id = note.id(); } catch (e) {}
  return JSON.stringify({ id: id });
}`;

const SHOW = `function run(argv) {
  const Notes = Application('Notes');
  Notes.activate();
  try { Notes.notes.byId(argv[0]).show(); } catch (e) {}
  return '{}';
}`;

const ID_RE = /^x-coredata:\/\/[A-Za-z0-9\-/]+$/;
let asked = false; // 初めての問い合わせは、許可の確認に答える時間を長めにとる

function problemOf(stderr: string, err: Error | null): string {
  const s = `${stderr} ${err ? err.message : ''}`;
  if (/-1743|not allowed|許可されていません|Not authorized/i.test(s)) {
    return '「メモ」を操作する許可がありません。システム設定 →「プライバシーとセキュリティ」→「オートメーション」で、Hikidashi の「メモ」をオンにしてください（デスクトップのアイコンから開いているときは、先にターミナルで npm run app を一度実行してください）。';
  }
  if (/-1712|timed out|タイムアウト/i.test(s) || (err && (err as { killed?: boolean }).killed)) return '「メモ」から返事がありませんでした。許可の確認が出ていたら「OK」を押して、もう一度開いてください。';
  if (/-1728|Can't get|取り出せません/i.test(s)) return 'そのメモは見つかりませんでした（消されたか、移されたかもしれません）。';
  return `「メモ」を読めませんでした：${s.trim().slice(0, 200)}`;
}

function jxa<T>(script: string, args: string[]): Promise<Wrapped<T>> {
  if (process.platform !== 'darwin') return Promise.resolve({ ok: false, code: 'unsupported', message: '「メモ」は Mac でだけ使えます。' });
  const timeout = asked ? 30000 : 90000;
  asked = true;
  return new Promise((resolve) => {
    execFile('osascript', ['-l', 'JavaScript', '-e', script, ...args], { timeout, maxBuffer: 20 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) { resolve({ ok: false, code: 'notes', message: problemOf(String(stderr || ''), err) }); return; }
      try { resolve({ ok: true, value: JSON.parse(String(stdout || '').trim()) as T }); } catch {
        resolve({ ok: false, code: 'parse', message: '「メモ」の返事を読めませんでした。' });
      }
    });
  });
}

// 失敗の返事を、別の型の失敗として返す（試験の型の確かめでも通るように、形を作り直す）
const fail = (r: unknown): { ok: false; code: string; message: string } => { const x = r as { code?: string; message?: string }; return { ok: false, code: x.code || 'notes', message: x.message || '「メモ」を読めませんでした。' }; };
const str = (v: unknown, max: number) => (typeof v === 'string' ? v : '').slice(0, max);

export async function list(limit = 150): Promise<MemoList> {
  const r = await jxa<unknown[]>(LIST, [String(Math.min(500, Math.max(1, limit)))]);
  if (!r.ok) return { ok: false, message: fail(r).message, items: [] };
  const items: MemoItem[] = (Array.isArray(r.value) ? r.value : [])
    .map((x) => x as Record<string, unknown>)
    .filter((x) => ID_RE.test(str(x.id, 300)))
    .map((x) => ({ id: str(x.id, 300), name: str(x.name, 200) || '（タイトルなし）', mod: str(x.mod, 40), folder: str(x.folder, 100) }));
  return { ok: true, items };
}

export async function read(id: string): Promise<Wrapped<MemoNote>> {
  if (!ID_RE.test(String(id || ''))) return { ok: false, code: 'bad', message: 'メモの指定が正しくありません。' };
  const r = await jxa<Record<string, unknown>>(READ, [id]);
  if (!r.ok) return fail(r);
  const v = (r as { value: Record<string, unknown> }).value || {};
  return { ok: true, value: { id: str(v.id, 300), name: str(v.name, 200) || '（タイトルなし）', text: str(v.text, 200000), mod: str(v.mod, 40), folder: str(v.folder, 100) } };
}

// 書いた文から、メモの中身（HTML）を作る。1行目がメモの名前になる。文字はすべて HTML の書き方に直す
export function toBody(text: string): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return String(text || '').slice(0, 20000).replace(/\r\n?/g, '\n').split('\n').map((l) => `<div>${esc(l) || '<br>'}</div>`).join('');
}

export async function create(text: string): Promise<Wrapped<{ id: string }>> {
  if (!String(text || '').trim()) return { ok: false, code: 'empty', message: '書く内容がありません。' };
  const r = await jxa<{ id?: string }>(CREATE, [toBody(text)]);
  if (!r.ok) return fail(r);
  const v = (r as { value: { id?: string } }).value;
  const id = str(v && v.id, 300);
  return { ok: true, value: { id: ID_RE.test(id) ? id : '' } };
}

export async function show(id: string): Promise<Ok> {
  if (!ID_RE.test(String(id || ''))) return { ok: false, message: 'メモの指定が正しくありません。' };
  const r = await jxa<unknown>(SHOW, [id]);
  return r.ok ? { ok: true } : { ok: false, message: fail(r).message };
}

export const _test = { toBody, ID_RE, problemOf };
