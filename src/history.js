'use strict';
// 会話の記録（Claude 欄と Muse Code の会話）。会話ごとに1つの JSON ファイルにし、
// 一覧（タイトル・日時・続きから話すための session id）は index.json にまとめる。置き場所は userData/conversations。
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const KINDS = ['claude', 'muse'];
const MAX_PER_KIND = 300;   // これより古い会話は、一覧と記録から消す
const MAX_ENTRIES = 2000;   // 1つの会話に残す発言の数
const MAX_TEXT = 200000;
const FLUSH_MS = 1000;

let dir = '';
let index = [];
const logs = new Map();     // 読み込んだ・書きかけの会話
const dirty = new Set();
let timer = null;

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const now = () => new Date().toISOString();
const META_KEYS = ['id', 'kind', 'title', 'titleSet', 'createdAt', 'updatedAt', 'sessionId', 'profileId', 'root'];
const metaOf = (o) => Object.fromEntries(META_KEYS.map((k) => [k, o[k]]));
const str = (v, n) => { const s = typeof v === 'string' ? v : v == null ? '' : String(v); return s.length > n ? s.slice(0, n) : s; };

function init(userDataDir) {
  dir = path.join(userDataDir, 'conversations');
  fs.mkdirSync(dir, { recursive: true });
  logs.clear(); dirty.clear();
  try {
    const a = JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'));
    index = Array.isArray(a) ? a.filter((m) => m && ID_RE.test(m.id) && KINDS.includes(m.kind)).map(metaOf) : [];
  } catch { index = []; }
}

function fileOf(id) {
  if (!ID_RE.test(String(id))) throw new Error('会話のIDが正しくありません');
  return path.join(dir, `${id}.json`);
}
function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// 最初に送った文からタイトルを作る（40文字まで）
function titleFrom(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return '無題の会話';
  const chars = [...t];
  return chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : t;
}

// 記録に残す項目だけを取り出す（画面に出す文字列だけ。長すぎるものは切る）
function clean(e) {
  const out = {};
  for (const k of ['id', 'role', 'text', 'label', 'detail', 'status', 'at', 'error', 'reason']) if (e[k] != null && e[k] !== '') out[k] = str(e[k], MAX_TEXT);
  if (e.sub) out.sub = true;
  if (e.retracted) out.retracted = true;
  if (Array.isArray(e.tools)) out.tools = e.tools.slice(0, 200).map((x) => str(x, 200));
  return out;
}

function create(kind, { text = '', sessionId = '', profileId = '', root = '' } = {}) {
  if (!KINDS.includes(kind)) throw new Error('不明な会話の種類です');
  const t = now();
  const meta = { id: crypto.randomUUID(), kind, title: titleFrom(text), titleSet: false, createdAt: t, updatedAt: t, sessionId: str(sessionId, 200), profileId: str(profileId, 200), root: str(root, 2000) };
  index.unshift(meta);
  logs.set(meta.id, { ...meta, entries: [] });
  prune(kind);
  touch(meta.id);
  return { ...meta };
}

function load(id) {
  if (logs.has(id)) return logs.get(id);
  const meta = index.find((m) => m.id === id);
  if (!meta) return null;
  let entries = [];
  try {
    const o = JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
    if (Array.isArray(o.entries)) entries = o.entries.filter((e) => e && typeof e === 'object').map(clean);
  } catch { /* 記録が無い・壊れているときは空 */ }
  const log = { ...meta, entries };
  logs.set(id, log);
  return log;
}

function change(id, fn) {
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
const append = (id, entry) => change(id, (log) => { log.entries.push(clean(entry)); });
const patchLast = (id, fn) => change(id, (log) => {
  const e = log.entries[log.entries.length - 1];
  if (e) { fn(e); Object.assign(e, clean(e)); }
});
const upsert = (id, entry) => change(id, (log) => {
  const e = clean(entry);
  const i = e.id ? log.entries.findIndex((x) => x.id === e.id) : -1;
  if (i >= 0) log.entries[i] = e; else log.entries.push(e);
});
const setSession = (id, sessionId) => change(id, (_log, meta) => { meta.sessionId = str(sessionId, 200); });

function list(kind) {
  return index.filter((m) => !kind || m.kind === kind)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    .map((m) => ({ ...m }));
}
function get(id) {
  const log = load(String(id));
  return log ? { ...log, entries: log.entries.map((e) => ({ ...e })) } : null;
}
function rename(id, title) {
  const t = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!t) return { ok: false, message: '名前が空です。' };
  const meta = index.find((m) => m.id === id);
  if (!meta) return { ok: false, message: 'この会話は見つかりません。' };
  meta.title = t; meta.titleSet = true;
  const log = logs.get(id);
  if (log) Object.assign(log, metaOf(meta));
  touch(id);
  return { ok: true, title: t };
}
function remove(id) {
  const i = index.findIndex((m) => m.id === id);
  if (i < 0) return { ok: false, message: 'この会話は見つかりません。' };
  index.splice(i, 1);
  logs.delete(id); dirty.delete(id);
  try { fs.unlinkSync(fileOf(id)); } catch { /* もう無い */ }
  writeIndex();
  return { ok: true };
}

function prune(kind) {
  const mine = index.filter((m) => m.kind === kind).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  for (const m of mine.slice(MAX_PER_KIND)) remove(m.id);
}

function touch(id) {
  dirty.add(id);
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
}
function writeIndex() { writeAtomic(path.join(dir, 'index.json'), JSON.stringify(index)); }
function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  if (!dir) return;
  for (const id of dirty) {
    const log = logs.get(id);
    if (log) { try { writeAtomic(fileOf(id), JSON.stringify(log)); } catch { /* 書けなくても続ける */ } }
  }
  dirty.clear();
  try { writeIndex(); } catch { /* 書けなくても続ける */ }
}

module.exports = { init, create, append, patchLast, upsert, setSession, list, get, rename, remove, flush, titleFrom };
