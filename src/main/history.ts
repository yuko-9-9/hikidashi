// 会話の記録（Claude 欄と Muse Code の会話）。会話ごとに1つの JSON ファイルにし、
// 一覧（タイトル・日時・続きから話すための session id）は index.json にまとめる。置き場所は userData/conversations。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { ConvEntry, ConvKind, ConvLog, ConvMeta, Ok, RenameResult } from '../shared/types';

const KINDS: ConvKind[] = ['claude', 'muse'];
const MAX_PER_KIND = 300;   // これより古い会話は、一覧と記録から消す
const MAX_ENTRIES = 2000;   // 1つの会話に残す発言の数
const MAX_TEXT = 200000;
const FLUSH_MS = 1000;

let dir = '';
let index: ConvMeta[] = [];
const logs = new Map<string, ConvLog>(); // 読み込んだ・書きかけの会話
const dirty = new Set<string>();
let timer: NodeJS.Timeout | null = null;

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Hikidashi の外で話した会話（Claude Code は cc:、Muse Code は ms:）。名前を変えても元の記録は書き換えず、ここ（titles.json）にだけ持つ
const EXT_RE = /^(cc|ms):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TITLES = 1000;
let titles: Record<string, string> = {};
// 一覧から外した外の会話（hidden.json）。元の記録（Claude Code・Muse Code 側）は消さない。Muse Code の SDK にも会話を消す窓口が無い
const MAX_HIDDEN = 5000;
let hidden = new Set<string>();
const now = () => new Date().toISOString();
const META_KEYS = ['id', 'kind', 'title', 'titleSet', 'createdAt', 'updatedAt', 'sessionId', 'profileId', 'root'] as const;
const metaOf = (o: ConvMeta): ConvMeta => Object.fromEntries(META_KEYS.map((k) => [k, o[k]])) as unknown as ConvMeta;
const str = (v: unknown, n: number): string => { const s = typeof v === 'string' ? v : v == null ? '' : String(v); return s.length > n ? s.slice(0, n) : s; };

export function init(userDataDir: string): void {
  dir = path.join(userDataDir, 'conversations');
  fs.mkdirSync(dir, { recursive: true });
  logs.clear(); dirty.clear();
  try {
    const a = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    index = Array.isArray(a) ? (a as ConvMeta[]).filter((m) => m && ID_RE.test(m.id) && KINDS.includes(m.kind)).map(metaOf) : [];
  } catch { index = []; }
  try {
    const t = JSON.parse(fs.readFileSync(path.join(dir, 'titles.json'), 'utf8'));
    titles = {};
    if (t && typeof t === 'object') for (const [k, v] of Object.entries(t)) if (EXT_RE.test(k) && typeof v === 'string' && v.trim()) titles[k] = v.slice(0, 80);
  } catch { titles = {}; }
  try {
    const h = JSON.parse(fs.readFileSync(path.join(dir, 'hidden.json'), 'utf8'));
    hidden = new Set(Array.isArray(h) ? h.filter((k) => typeof k === 'string' && EXT_RE.test(k)).slice(-MAX_HIDDEN) : []);
  } catch { hidden = new Set(); }
}

// 外の会話を一覧から外す・外したかどうか・外した数・全部戻す
const extPrefix = (kind: ConvKind) => (kind === 'muse' ? 'ms:' : 'cc:');
export const isHidden = (id: string): boolean => hidden.has(String(id));
export const hiddenCount = (kind: ConvKind): number => [...hidden].filter((k) => k.startsWith(extPrefix(kind))).length;
function writeHidden(): boolean {
  try { writeAtomic(path.join(dir, 'hidden.json'), JSON.stringify([...hidden].slice(-MAX_HIDDEN))); return true; } catch { return false; }
}
function hide(id: string): Ok {
  hidden.delete(id);
  hidden.add(id);
  return writeHidden() ? { ok: true } : { ok: false, message: '一覧から外せませんでした。' };
}
export function unhideAll(kind: ConvKind): Ok & { count: number } {
  const p = extPrefix(kind);
  const back = [...hidden].filter((k) => k.startsWith(p));
  for (const k of back) hidden.delete(k);
  return writeHidden() ? { ok: true, count: back.length } : { ok: false, count: 0, message: '戻せませんでした。' };
}

// 外の会話に、Hikidashi で付けた名前（無ければ空）
export function externalTitle(id: string): string { return titles[String(id)] || ''; }

function fileOf(id: string): string {
  if (!ID_RE.test(String(id))) throw new Error('会話のIDが正しくありません');
  return path.join(dir, `${id}.json`);
}
function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// 最初に送った文からタイトルを作る（40文字まで）
export function titleFrom(text: unknown): string {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '無題の会話';
  const chars = [...t];
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : t;
}

// 記録に残す項目だけを取り出す（画面に出す文字列だけ。長すぎるものは切る）
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function clean(e: any): ConvEntry {
  const out: Record<string, unknown> = {};
  for (const k of ['id', 'role', 'text', 'label', 'detail', 'status', 'at', 'error', 'reason']) if (e[k] != null && e[k] !== '') out[k] = str(e[k], MAX_TEXT);
  if (e.turn) out.turn = str(e.turn, 200);   // Muse Code のやりとりの id（分岐の区切り）
  if (e.steered) out.steered = true;
  if (e.sub) out.sub = true;
  if (e.retracted) out.retracted = true;
  if (Array.isArray(e.tools)) out.tools = e.tools.slice(0, 200).map((x: unknown) => str(x, 200));
  if (!out.role) out.role = 'notice';
  return out as unknown as ConvEntry;
}

// fromExternal：外の会話（cc:・ms:）の続きを送って記録に写すとき。Hikidashi で付けた名前があれば、それを引き継ぐ
export function create(kind: ConvKind, { text = '', sessionId = '', profileId = '', root = '', fromExternal = '' }: { text?: string; sessionId?: string; profileId?: string; root?: string; fromExternal?: string } = {}): ConvMeta {
  if (!KINDS.includes(kind)) throw new Error('不明な会話の種類です');
  const t = now();
  const named = fromExternal ? externalTitle(fromExternal) : '';
  const meta: ConvMeta = { id: crypto.randomUUID(), kind, title: named || titleFrom(text), titleSet: !!named, createdAt: t, updatedAt: t, sessionId: str(sessionId, 200), profileId: str(profileId, 200), root: str(root, 2000) };
  index.unshift(meta);
  logs.set(meta.id, { ...meta, entries: [] });
  prune(kind);
  touch(meta.id);
  return { ...meta };
}

function load(id: string): ConvLog | null {
  if (logs.has(id)) return logs.get(id) ?? null;
  const meta = index.find((m) => m.id === id);
  if (!meta) return null;
  let entries: ConvEntry[] = [];
  try {
    const o = JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
    if (Array.isArray(o.entries)) entries = (o.entries as unknown[]).filter((e) => e && typeof e === 'object').map(clean);
  } catch { /* 記録が無い・壊れているときは空 */ }
  const log: ConvLog = { ...meta, entries };
  logs.set(id, log);
  return log;
}

function change(id: string, fn: (log: ConvLog, meta: ConvMeta) => void): boolean {
  const meta = index.find((m) => m.id === id);
  const log = meta && load(id);
  if (!log) return false;
  fn(log, meta);
  if (log.entries.length > MAX_ENTRIES) log.entries.splice(0, log.entries.length - MAX_ENTRIES);
  meta.updatedAt = now();
  Object.assign(log, metaOf(meta));
  touch(id);
  return true;
}
export const append = (id: string, entry: Partial<ConvEntry>): boolean => change(id, (log) => { log.entries.push(clean(entry)); });
export const patchLast = (id: string, fn: (e: ConvEntry) => void): boolean => change(id, (log) => {
  const e = log.entries[log.entries.length - 1];
  if (e) { fn(e); Object.assign(e, clean(e)); }
});
export const upsert = (id: string, entry: Partial<ConvEntry>): boolean => change(id, (log) => {
  const e = clean(entry);
  const i = e.id ? log.entries.findIndex((x) => x.id === e.id) : -1;
  if (i >= 0) log.entries[i] = e; else log.entries.push(e);
});
// 中身を入れ替える（Hikidashi の外で続いた会話を、Claude Code の記録に合わせるとき）
export const replaceEntries = (id: string, entries: Partial<ConvEntry>[]): boolean => change(id, (log) => { log.entries = entries.map(clean); });
export const setSession = (id: string, sessionId: string): boolean => change(id, (_log, meta) => { meta.sessionId = str(sessionId, 200); });

export function list(kind?: ConvKind): ConvMeta[] {
  return index.filter((m) => !kind || m.kind === kind)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .map((m) => ({ ...m }));
}
// その仕事場の会話だけ（会社の会話を個人の仕事場に出さないため）。
// Claude は話した仕事場で決める（仕事場の記録が無い古い会話は、最初の仕事場＝会社のもの）。Muse Code は仕事場の記録が無い古い会話なら、どの仕事場にも出す（Muse Code は個人の仕事場だけで使うため）
export function ownerOf(m: Pick<ConvMeta, 'kind' | 'profileId'>): string {
  return m.profileId || (m.kind === 'claude' ? 'default' : '');
}
export function belongsTo(m: Pick<ConvMeta, 'kind' | 'profileId'>, profileId: string): boolean {
  const o = ownerOf(m);
  return !o || o === profileId;
}
export function listFor(kind: ConvKind, profileId: string): ConvMeta[] {
  return list(kind).filter((m) => belongsTo(m, profileId));
}
export function get(id: string): ConvLog | null {
  const log = load(String(id));
  return log ? { ...log, entries: log.entries.map((e) => ({ ...e })) } : null;
}
export function rename(id: string, title: string): RenameResult {
  const t = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!t) return { ok: false, message: '名前が空です。' };
  if (EXT_RE.test(String(id))) {
    titles[String(id)] = t;
    const keys = Object.keys(titles);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX_TITLES))) delete titles[k];
    try { writeAtomic(path.join(dir, 'titles.json'), JSON.stringify(titles)); } catch { return { ok: false, message: '名前を保存できませんでした。' }; }
    return { ok: true, title: t };
  }
  const meta = index.find((m) => m.id === id);
  if (!meta) return { ok: false, message: 'この会話は見つかりません。' };
  meta.title = t; meta.titleSet = true;
  const log = logs.get(id);
  if (log) Object.assign(log, metaOf(meta));
  touch(id);
  return { ok: true, title: t };
}
// 会話を消す。Hikidashi の外の会話（cc:・ms:）は、一覧から外すだけ（元の記録はそのまま。「戻す」で一覧に戻せる）
export function remove(id: string): Ok {
  if (EXT_RE.test(String(id))) return hide(String(id));
  const i = index.findIndex((m) => m.id === id);
  if (i < 0) return { ok: false, message: 'この会話は見つかりません。' };
  index.splice(i, 1);
  logs.delete(id); dirty.delete(id);
  try { fs.unlinkSync(fileOf(id)); } catch { /* もう無い */ }
  writeIndex();
  return { ok: true };
}

function prune(kind: ConvKind): void {
  const mine = index.filter((m) => m.kind === kind).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  for (const m of mine.slice(MAX_PER_KIND)) remove(m.id);
}

function touch(id: string): void {
  dirty.add(id);
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
}
function writeIndex(): void { writeAtomic(path.join(dir, 'index.json'), JSON.stringify(index)); }
export function flush(): void {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!dir) return;
  for (const id of dirty) {
    const log = logs.get(id);
    if (log) { try { writeAtomic(fileOf(id), JSON.stringify(log)); } catch { /* 書けなくても続ける */ } }
  }
  dirty.clear();
  try { writeIndex(); } catch { /* 書けなくても続ける */ }
}

