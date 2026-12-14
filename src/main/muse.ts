// Muse Code を「会話」の形で使う。Muse Code の SDK（@muse-code/sdk）で `muse serve` を起動し、
// 発言・ツールの実行・許可の確認・質問を画面に送る。会話はタブ（slot）ごとに分かれていて、いくつも同時に進められる。
// muse serve は1つを全部のタブで共有する。ログインだけは、Muse Code を端末（terms.ts）で開いてしてもらう。
// ファイルの変更やコマンドの実行などの許可は、こちらで勝手に出さず、毎回画面で聞く。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as history from './history';
import { answerLines, answerText, museDisplayText } from '../shared/muse-text';
import type { Settings } from './store';
import type {
  ApprovalView, ConvEntry, ConvLog, Emit, EventMap, ExternalList, MuseSlotEvent, MuseAttachment, MuseItemView, MuseModel, MuseModelList, MuseSendMode, Ok, OpenResult, QuestionAnswer, UsageResult, UsageRow,
} from '../shared/types';

// SDK のオブジェクト（MuseClient・会話・イベント）は版で形が変わるので、使うところで確かめる
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
type MuseSdk = typeof import('@muse-code/sdk');
interface MuseStore { get(): Settings; save?(patch: { museModel?: string }): unknown }
interface MuseProblem extends Error { code?: string; userMessage?: string }

// package.json の @muse-code/sdk と揃える。SDK は Muse Code 本体と同じ版どうしで使う前提
const SDK_VERSION = '1.4.25';
const CLIENT_NAME = 'hikidashi';

let emit: Emit = () => {};
let store: MuseStore | null = null;
let expandHome = (p: string): string => p;
let appVersion = '0.0.0';

let sdkLoad: Promise<MuseSdk> | null = null;
let client: Loose = null;      // muse serve につないだ MuseClient（会話のタブで1つを共有する）
let hostStart: Promise<Loose> | null = null;   // 起動中の Promise（2つのタブから同時に送っても、muse serve は1つだけ起動する）
let lastUsage: Loose = null;   // 最後に届いた使用状況
const museInfo = new Map<string, string>(); // sessionId -> title（一覧に出した Muse Code 側の会話）
// 送り直しのあいだ activeTurn に入れておく目印（idle を出さない・ほかから送らせない）
interface Recovering { recovering: true }

// 会話のタブ1つ分。タブごとに Muse Code の会話（session）を1つ持ち、返事・順番待ち・許可の確認・質問もタブごとに分ける
interface Slot {
  id: string;
  closed: boolean;
  session: Loose;          // このタブの会話
  root: string;            // 会話を開いたフォルダ
  resumed: boolean;        // 一覧から開き直した会話か
  eventsAbort: AbortController | null;
  opening: Promise<Loose> | null;   // 会話を始めている途中の Promise（二重に始めないため）
  activeTurn: Loose;
  // 今の返事が終わったら送る予定のやりとり（送った順）と、その中身（取り消したとき入力欄に戻す）
  queuedTurns: Loose[];
  queuedBodies: Map<Loose, string>;
  gen: number;             // 会話を開き直すたびに増やす（古い会話の許可の確認に答えないため）
  log: string | null;      // このタブの会話の記録の id（history.ts）
  imported: { title: string; entries: ConvEntry[] } | null;  // Muse Code 側の会話を開いたとき、続きを送ったら記録に写す中身
  approvals: Map<string, { resolve: (v: { choiceId: string }) => void; gen: number }>;
  askedInputs: Set<string>;
  // 出した質問の中身（答えたとき、何を選んだかを会話の記録に残すため）
  askedSets: Map<string, { id: string; header: string; question: string }[]>;
  // 要約（compaction）が終わるのを待っているとき、その結果を渡す
  compactWait: ((outcome: string) => void) | null;
  // 今の会話に合わせ済みのモデル（'<会話の id>|<モデル>'）。'!' は「次に送るとき、必ず選び直す」
  modelApplied: string;
}
const SLOT_RE = /^[A-Za-z0-9_-]{1,40}$/;
const MAX_SLOTS = 8;
const slots = new Map<string, Slot>();
function newSlot(id: string): Slot {
  return {
    id, closed: false, session: null, root: '', resumed: false, eventsAbort: null, opening: null, activeTurn: null,
    queuedTurns: [], queuedBodies: new Map(), gen: 0, log: null, imported: null,
    approvals: new Map(), askedInputs: new Set(), askedSets: new Map(), compactWait: null, modelApplied: '',
  };
}
// タブの id からそのタブの入れ物を出す（初めての id なら作る）。数が多すぎるときは、使っていないものを片づけてから
function slotOf(id: unknown): Slot | null {
  const k = String(id || '');
  if (!SLOT_RE.test(k)) return null;
  let sl = slots.get(k);
  if (sl) return sl;
  if (slots.size >= MAX_SLOTS) {
    for (const o of [...slots.values()]) if (!o.session && !o.activeTurn && !o.opening) slots.delete(o.id);
    if (slots.size >= MAX_SLOTS) return null;
  }
  sl = newSlot(k);
  slots.set(k, sl);
  return sl;
}
const NO_SLOT: Ok = { ok: false, message: '会話のタブが多すぎます。使っていないタブを閉じてください。' };
// タブあての知らせ（画面は slot で、どのタブの知らせかを見分ける）
function emitS<K extends MuseSlotEvent>(sl: Slot, ch: K, p: Omit<EventMap[K], 'slot'>): void {
  emit(ch, { ...p, slot: sl.id } as EventMap[K]);
}
const sessionsOpen = () => [...slots.values()].filter((o) => o.session);

// モデル：最後に読んだ一覧（model/list）
let modelRows: Loose[] = [];

let usageFile = '';  // 最後に届いた使用状況を、Hikidashi を閉じても覚えておく（userData/muse-usage.json）
// モデルの一覧と、断られたモデルの控え（Hikidashi のフォルダの out/diag。git には入らない。原因を調べるため。鍵などは書かない）
let diagFile = '';
const deniedModels = new Set<string>();
let lastSelection: Loose = null;
let lastDenied: Loose = null;

export function init(send: Emit, settingsStore: MuseStore, helpers: { expandHome?: (p: string) => string; appVersion?: string; dataDir?: string; diagDir?: string } = {}): void {
  emit = send;
  store = settingsStore;
  if (helpers.diagDir) diagFile = path.join(helpers.diagDir, 'muse-models.json');
  if (helpers.expandHome) expandHome = helpers.expandHome;
  if (helpers.appVersion) appVersion = helpers.appVersion;
  if (helpers.dataDir) {
    usageFile = path.join(helpers.dataDir, 'muse-usage.json');
    try {
      const u = JSON.parse(fs.readFileSync(usageFile, 'utf8'));
      if (u && typeof u === 'object' && Number(u.observedAtMs) > 0) lastUsage = u;
    } catch { /* まだ無い */ }
  }
}
function keepUsage(u: Loose): void {
  if (!u || typeof u !== 'object') return;
  lastUsage = u;
  if (!usageFile) return;
  try { fs.writeFileSync(usageFile, JSON.stringify(u)); } catch { /* 書けなくても続ける */ }
}
function settings(): Settings {
  if (!store) throw problem('init', 'Hikidashi の準備がまだです。');
  return store.get();
}

function problem(code: string, message: string): MuseProblem { const e: MuseProblem = new Error(message); e.code = code; e.userMessage = message; return e; }
const clip = (s: unknown, n: number): string => { const t = String(s == null ? '' : s); return t.length > n ? `${t.slice(0, n)}…` : t; };
const shq = (s: string) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const minor = (v: unknown) => String(v || '').split('.').slice(0, 2).join('.');
const msgOf = (e: unknown): string => (e as MuseProblem)?.message ?? '';

// 「起動コマンド」の最初の語（muse や /path/to/muse）を取り出す
function firstWord(cmd: unknown): string {
  const m = String(cmd || '').trim().match(/^(?:'([^']*)'|"([^"]*)"|(\S+))/);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
}

// Finder から開いた Hikidashi は PATH が短いので、ふだんのターミナルと同じ設定で muse の場所と PATH を調べる
function lookupInLoginShell(name: string): Promise<{ bin: string; path: string }> {
  const shell = process.env.SHELL || '/bin/zsh';
  const script = `printf '\\n__MUSE_BIN__%s\\n' "$(command -v ${shq(name)} 2>/dev/null)"; printf '__PATH__%s\\n' "$PATH"`;
  return new Promise((resolve) => {
    execFile(shell, ['-ilc', script], { timeout: 15000, env: { ...process.env, TERM: 'dumb' } }, (_err, stdout) => {
      const out = String(stdout || '');
      const bin = ((out.match(/__MUSE_BIN__(.*)/) || [])[1] || '').trim();
      const p = ((out.match(/__PATH__(.*)/) || [])[1] || '').trim();
      resolve({ bin: bin.startsWith('/') ? bin : '', path: p });
    });
  });
}

function loadSdk(): Promise<MuseSdk> {
  if (!sdkLoad) sdkLoad = import('@muse-code/sdk').catch((e) => { sdkLoad = null; throw e; });
  return sdkLoad;
}

function stderrLine(tail: unknown): string {
  const lines = (Array.isArray(tail) ? tail : []).join('\n').split('\n').map((s) => s.trim()).filter(Boolean);
  return lines.length ? clip(lines[lines.length - 1], 200) : '';
}

// 起動に失敗したときの理由を、画面に出す日本語にする
function startProblem(e: Loose): MuseProblem {
  const f = e && e.failure;
  if (f && f.kind === 'spawnFailed') {
    const why = (f.error && (f.error.code || f.error.message)) || '不明';
    return problem('noMuse', `Muse Code を起動できませんでした（${why}）。設定の「起動コマンド」を確かめてください。`);
  }
  if (f && f.kind === 'hostExited') {
    const x = f.exit || {};
    const tail = stderrLine((e && e.stderrTail) || x.stderrTail);
    if (x.kind === 'sdkSurfaceUnavailable') return problem('noSdkSurface', 'この Muse Code では、会話の表示（SDK）が使えない設定になっています。「ターミナル」のタブで muse と入力して使ってください。');
    if (x.kind === 'leaseUnavailable') return problem('busy', 'ほかの Muse Code が使っているため、起動できませんでした。少し待ってから送ってください。');
    if (x.kind === 'configError' || x.kind === 'usageError') return problem('config', `Muse Code の設定のため起動できませんでした${tail ? `（${tail}）` : ''}。「ターミナル」のタブで muse と入力して起動すると、詳しい理由が出ます。`);
    return problem('exited', `Muse Code がすぐに終了しました${tail ? `（${tail}）` : ''}。`);
  }
  if (e && e.name === 'SchemaCompatibilityError') return problem('schema', `Muse Code と、このアプリの部品（${SDK_VERSION}）の版が合わず、つなげませんでした。`);
  return problem('start', `Muse Code につなげませんでした：${clip(e && e.message, 200)}`);
}

function exitMessage(x: Loose): string {
  if (!x || x.kind === 'cleanShutdown') return 'Muse Code を終了しました。次に送るとき、もう一度起動します。';
  const tail = stderrLine(x.stderrTail);
  return `Muse Code が止まりました${tail ? `（${tail}）` : ''}。次に送るとき、もう一度起動します。`;
}

async function startHost(): Promise<Loose> {
  let mod: MuseSdk;
  try { mod = await loadSdk(); } catch {
    throw problem('noSdk', 'Muse Code の部品（@muse-code/sdk）が入っていません。Hikidashi のフォルダで npm install を実行してから、開き直してください。');
  }
  const name = firstWord(settings().museCmd || 'muse') || 'muse';
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let bin = '';
  if (name.includes('/')) bin = expandHome(name);
  else {
    const found = await lookupInLoginShell(name);
    if (found.path) env.PATH = found.path;
    bin = found.bin;
  }
  if (!bin || !fs.existsSync(bin)) throw problem('noMuse', `「${name}」が見つかりません。Muse Code が入っているか、設定の「起動コマンド」を確かめてください。`);
  let c: Loose;
  try {
    c = await mod.MuseClient.spawn({ museBin: bin, args: ['serve'], cwd: os.homedir(), env, clientInfo: { name: CLIENT_NAME, version: appVersion } });
  } catch (e) { throw startProblem(e); }
  client = c;
  try {
    c.onNotification((n: Loose) => {
      if (n && n.method === 'usage/changed' && n.params) keepUsage(n.params);
      // 会話を手放し終わった（session/leave は受け付けだけで、手放し終わるのはこの知らせのとき）
      if (n && n.method === 'session/leaveCompleted' && n.params) leftDone(String(n.params.sessionId || ''));
    });
  } catch { /* 古い版 */ }
  const info = c.initializeResult && c.initializeResult.serverInfo;
  const ver = (info && info.version) || '';
  emit('muse:host', { version: ver, sdk: SDK_VERSION, mismatch: !!ver && minor(ver) !== minor(SDK_VERSION) });
  c.exit.then((x: Loose) => {
    if (client !== c) return;
    client = null;
    for (const sl of slots.values()) dropLocal(sl);
    emit('muse:ended', { message: exitMessage(x) });
  }, () => {});
  return c;
}
// つないでいる muse serve（無ければ起動する。起動している途中なら、それを待つ）
function host(): Promise<Loose> {
  if (client) return Promise.resolve(client);
  if (!hostStart) hostStart = startHost().finally(() => { hostStart = null; });
  return hostStart;
}

// 閉じたタブに、あとから届いた会話を付けないため（開いている途中にタブが閉じられたとき）
function closedProblem(sl: Slot, s: Loose): MuseProblem {
  const sid = String((s && s.sessionId) || '');
  markLeaving(sid);
  try { Promise.resolve(s.leave()).catch(() => leftDone(sid)); } catch { leftDone(sid); }
  return problem('closed', 'この会話のタブは閉じられました。');
}

async function ensureSession(sl: Slot): Promise<Loose> {
  const root = path.resolve(expandHome(settings().museDir || '~'));
  if (!fs.existsSync(root)) throw problem('noDir', `Muse Code で開くフォルダが見つかりません：${root}`);
  // 一覧から開き直した会話は、その会話のフォルダのまま続ける
  if (sl.session && (sl.resumed || sl.root === root)) return sl.session;
  if (sl.opening) return sl.opening;
  sl.opening = (async () => {
    if (sl.session) await dropSession(sl);
    const c = await host();
    let s: Loose;
    // 選んだモデルがあれば、それで会話を始める（無ければ Muse Code の既定）
    const want = settings().museModel || '';
    try { s = await c.startSession({ workspaceRoot: root, ...(want ? { modelId: want } : {}) }); } catch (e) {
      throw problem('session', `Muse Code で会話を始められませんでした：${clip(msgOf(e), 200)}`);
    }
    if (sl.closed) throw closedProblem(sl, s);
    const g = ++sl.gen;
    s.onApproval(approvalHandler(sl, g));
    s.onApprovalError(() => { if (g === sl.gen) emitS(sl, 'muse:problem', { message: '許可の返事を Muse Code に送れませんでした。' }); });
    sl.session = s;
    sl.root = root;
    sl.resumed = false;
    if (want) sl.modelApplied = `${s.sessionId}|${want}`;
    pump(sl, s);
    return s;
  })().finally(() => { sl.opening = null; });
  return sl.opening;
}

// ---------- 画面に送る形 ----------
function toolLabel(it: Loose): string {
  const d = it.displayLabel;
  if (d) return (it.status === 'inProgress' ? d.active : it.status === 'completed' ? d.done : d.neutral) || it.tool || 'ツール';
  if (it.bashTitle) return it.bashTitle;
  return it.tool || 'ツール';
}
function toolDetail(it: Loose): string {
  let a: Loose = null;
  try { a = it.args ? JSON.parse(it.args) : null; } catch { a = null; }
  if (a && typeof a === 'object') {
    for (const k of ['command', 'cmd', 'path', 'file_path', 'filePath', 'pattern', 'query', 'url']) {
      if (typeof a[k] === 'string' && a[k]) return clip(a[k].replace(/\s+/g, ' '), 160);
      if (Array.isArray(a[k]) && a[k].length) return clip(a[k].join(' '), 160);
    }
  }
  return it.statusLine ? clip(it.statusLine, 160) : '';
}
function viewItem(it: Loose): MuseItemView | null {
  if (!it || !it.itemId) return null;
  // turn：そのやりとりの id（分岐するときの区切りに使う）
  const base = { id: it.itemId, status: it.status || '', at: it.recordedAt || '', ...(it.turnId ? { turn: String(it.turnId) } : {}) };
  switch (it.kind) {
    case 'userMessage':
      return { ...base, role: 'user', text: it.displayText || it.text || '', retracted: !!it.retracted, ...(it.steered ? { steered: true } : {}) };
    case 'agentMessage':
      return { ...base, role: 'muse', text: it.text || '', sub: it.messagePhase === 'commentary', cutOff: !!it.cutOff };
    case 'toolCall':
      return { ...base, role: 'tool', label: toolLabel(it), detail: toolDetail(it), reason: it.failureReason ? clip(it.failureReason, 200) : '' };
    case 'userShell':
      return { ...base, role: 'tool', label: 'シェル', detail: clip(it.commandText, 160), reason: '' };
    case 'subagent':
      return { ...base, role: 'tool', label: `サブエージェント${it.role ? `（${it.role}）` : ''}`, detail: clip(it.objective, 160), reason: it.failureReason ? clip(it.failureReason, 200) : '' };
    case 'compaction': {
      if (it.status === 'inProgress' || it.outcome === 'noop') return null;
      const ok = it.outcome === 'compacted' || (!it.outcome && it.status === 'completed');
      return { ...base, role: 'notice', text: ok ? '会話の前半を要約しました。' : '会話の要約ができませんでした。' };
    }
    case 'systemNotice': {
      const t = it.text || it.fallbackText;
      return t ? { ...base, role: 'notice', text: clip(t, 300) } : null;
    }
    default:
      return null; // 考えている途中の中身（reasoning）や内部の記録は出さない
  }
}

function choiceLabel(c: Loose): string {
  const d = String(c.decision || '');
  if (d === 'approved') return c.scope === 'session' ? 'この会話の間は許可' : c.scope === 'localPersistent' ? '今後も許可（保存）' : '今回だけ許可';
  if (d === 'approvedForSession') return 'この会話の間は許可';
  if (d === 'approvedPolicyAmendment') return '今後も許可（保存）';
  if (d === 'denied') return '許可しない';
  if (d === 'deniedPolicyAmendment') return '今後も許可しない（保存）';
  if (d === 'abort') return '止める';
  return c.label || c.choiceId || '選ぶ';
}
function approvalTitle(req: Loose): string {
  const s = req.subject || {};
  switch (s.kind) {
    case 'shell': return 'コマンドを実行しようとしています';
    case 'fileAccess': return s.access === 'write' ? 'ファイルを書き換えようとしています' : 'ファイルを読もうとしています';
    case 'network': return '外部のサーバーにつなごうとしています';
    case 'unixSocket': return 'ソケットにつなごうとしています';
    case 'process': return 'ほかのプロセスを操作しようとしています';
    case 'computerUseTakeover': return '画面の操作を引き継ごうとしています';
    default: return `「${req.toolName || 'ツール'}」を使おうとしています`;
  }
}
function approvalDetail(req: Loose): string {
  const s = req.subject || {};
  if (s.kind === 'shell' && s.command) return clip(s.command, 2000);
  if (s.kind === 'fileAccess' && s.path) return clip(s.path, 500);
  if (s.kind === 'network' && s.host) return `${s.protocol ? `${s.protocol}://` : ''}${s.host}${s.port ? `:${s.port}` : ''}`;
  if (s.kind === 'unixSocket' && s.path) return clip(s.path, 500);
  if (s.kind === 'process' && s.target) return clip(s.target, 500);
  return clip(req.rawArgs, 1200);
}
function approvalView(req: Loose): ApprovalView {
  return {
    id: req.approvalId,
    itemId: req.itemId || '',
    title: approvalTitle(req),
    detail: approvalDetail(req),
    reason: req.reviewerReason || '',
    protectedWrite: !!req.protectedWrite,
    choices: (req.availableChoices || []).map((c: Loose) => ({
      id: c.choiceId, label: choiceLabel(c), raw: c.label || '', approve: /^approved/.test(String(c.decision || '')), preview: c.rulePreview || '',
    })),
  };
}
function approvalHandler(sl: Slot, g: number) {
  // 許可は画面で選んでもらうまで待つ（自動では出さない）
  return (req: Loose) => new Promise<{ choiceId: string }>((resolve) => {
    sl.approvals.set(req.approvalId, { resolve, gen: g });
    emitS(sl, 'muse:approval', approvalView(req));
  });
}

// 時間がたった会話の続きを送ると、Muse Code 側で前の考えた内容（encrypted_content）の期限切れになることがある
const EXPIRED_RE = /encrypted_content[\s\S]*expired|expired[\s\S]*encrypted_content/i;
const EXPIRED_MSG = 'Muse Code 側で、前の続きに使う情報の期限が切れていて送れませんでした（時間がたった会話で起きます）。「新しい会話」で始めてください（この会話は一覧に残っています）。';
function isExpired(err: Loose, reason?: string): boolean { return EXPIRED_RE.test(`${(err && err.message) || ''} ${reason || ''}`); }

const LOGIN_MSG = 'Muse Code にログインしていません。下の「ログインする」で Muse Code を開いてログインしてから、送り直してください。';
export const isModelDenied = (m: unknown): boolean => /does not exist or you (?:lack|do not have) access|lack access to (?:the )?model|model_not_found/i.test(String(m || ''));
function turnErrorMessage(err: Loose, reason?: string, sl?: Slot): string {
  if (!err) return reason ? `途中で止まりました（${clip(reason, 200)}）。` : '途中で止まりました。';
  if (err.kind === 'authRequired') return LOGIN_MSG;
  if (err.kind === 'stepLimit') return '手順が長くなりすぎたので止まりました。続けるなら「続けて」と送ってください。';
  if (err.quota) return 'Muse Code の利用上限に達しました。時間をおいて送ってください。';
  if (isExpired(err, reason)) return EXPIRED_MSG;
  if (isModelDenied(err.message)) {
    if (sl) sl.modelApplied = '!'; // 次に送るときに選び直す
    const label = (modelRows.find((m) => m.modelId === settings().museModel) || {}).displayLabel || settings().museModel || '今のモデル';
    return `選んだモデル（${clip(label, 40)}）で呼べませんでした。Muse Code の契約でこのモデルが使えないか、接続先の指定が合っていません。下の「モデル」を「既定」に戻すと送れます。（${clip(err.message, 160)}）`;
  }
  return `途中で止まりました：${clip(err.message, 300)}`;
}

// ---------- 会話の流れ ----------
function pump(sl: Slot, s: Loose): void {
  const ac = new AbortController();
  sl.eventsAbort = ac;
  (async () => {
    try {
      for await (const ev of s.events({ signal: ac.signal })) {
        if (s !== sl.session) break;
        try { handleEvent(sl, s, ev); } catch { /* 1件の表示に失敗しても続ける */ }
      }
    } catch (e) {
      if (s === sl.session && !ac.signal.aborted) emitS(sl, 'muse:problem', { message: `Muse Code との接続が切れました：${clip(msgOf(e), 200)}` });
    }
  })();
}

function handleEvent(sl: Slot, s: Loose, ev: Loose): void {
  const method: string = (ev.frame && ev.frame.method) || '';
  const p = (ev.frame && ev.frame.params) || {};
  if (method.startsWith('item/')) {
    const it = ev.item;
    if (it && it.kind === 'compaction' && it.status !== 'inProgress' && sl.compactWait) {
      const done = sl.compactWait;
      sl.compactWait = null;
      done(it.outcome === 'compacted' || (!it.outcome && it.status === 'completed') ? 'compacted' : String(it.outcome || it.status || 'failed'));
    }
    const v = viewItem(it);
    if (v) {
      emitS(sl, 'muse:item', v);
      if (sl.log) history.upsert(sl.log, { ...v, at: v.at || new Date().toISOString() });
    }
    return;
  }
  if (method === 'approval/resolved') {
    sl.approvals.delete(p.approvalId);
    emitS(sl, 'muse:approval-closed', { id: p.approvalId, decision: p.decision || '' });
    return;
  }
  if (method === 'userInput/requested') { offerQuestions(sl, s); return; }
  if (method === 'userInput/settled') {
    sl.askedInputs.delete(p.userInputId);
    emitS(sl, 'muse:question-closed', { id: p.userInputId });
  }
}

function offerQuestions(sl: Slot, s: Loose): void {
  for (const q of s.fold.pendingUserInputs()) {
    if (sl.askedInputs.has(q.userInputId)) continue;
    sl.askedInputs.add(q.userInputId);
    sl.askedSets.set(String(q.userInputId), (q.questions || []).map((x: Loose) => ({ id: String(x.id), header: String(x.header || ''), question: String(x.question || '') })));
    emitS(sl, 'muse:question', {
      id: q.userInputId,
      questions: (q.questions || []).map((x: Loose) => ({
        id: x.id,
        header: x.header || '',
        question: x.question || '',
        mode: (x.selection && x.selection.mode) === 'multiple' ? 'multiple' : 'single',
        options: (x.options || []).map((o: Loose) => ({ label: o.label, description: o.description || '' })),
      })),
    });
  }
}

// mode：new（ふつう）・steer（考えている途中に足す）・queue（今の返事が終わったら送る）・replace（今の考えを止めて、これで考え直す）。
// 何も動いていないときは、どれもふつうに送る
// 添付：画像は決まった形式・大きさまで、ファイルは Mac の中にあるものだけ。数も絞る
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGES = 6;
const MAX_FILES = 10;
const MAX_IMAGE_B64 = 8 * 1024 * 1024; // base64 で 8MB（元の大きさで約6MB）まで
interface Prepared { input: Loose[]; display: string; prompt: string; text: string }
export function prepareInput(body: string, attachments: unknown, root: string): Prepared | { error: string } {
  const list = Array.isArray(attachments) ? attachments as MuseAttachment[] : [];
  const images = list.filter((a) => a && a.kind === 'image').slice(0, MAX_IMAGES) as Extract<MuseAttachment, { kind: 'image' }>[];
  const files = list.filter((a) => a && a.kind === 'file').slice(0, MAX_FILES) as Extract<MuseAttachment, { kind: 'file' }>[];
  for (const im of images) {
    if (!IMAGE_TYPES.has(String(im.mediaType))) return { error: `この形式の画像は送れません：${clip(String(im.name || ''), 60)}（PNG・JPEG・GIF・WebP）` };
    const b = String(im.base64 || '');
    if (!b || b.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/]+=*$/.test(b)) return { error: `画像が大きすぎるか、読めませんでした：${clip(String(im.name || ''), 60)}` };
  }
  const paths: string[] = [];
  for (const f of files) {
    const p = String(f.path || '');
    if (!path.isAbsolute(p)) return { error: `ファイルの場所がわかりませんでした：${clip(String(f.name || ''), 60)}` };
    try { fs.statSync(p); } catch { return { error: `ファイルが見つかりません：${clip(p, 120)}` }; }
    paths.push(p);
  }
  // ファイルは場所を書いて渡す（Muse Code が自分で読む）。開くフォルダの中なら @相対パス の形
  const mention = (p: string) => {
    const rel = root ? path.relative(root, p) : '';
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `@${rel}` : p;
  };
  const prompt = [body, ...(paths.length ? ['', '添付したファイル：', ...paths.map((p) => `- ${mention(p)}`)] : [])].join('\n').trim();
  const input: Loose[] = [];
  if (prompt) input.push({ type: 'text', text: prompt });
  for (const im of images) {
    const w = Math.trunc(Number(im.width));
    const h = Math.trunc(Number(im.height));
    input.push({ type: 'image', base64Data: im.base64, mediaType: im.mediaType, ...(w > 0 && h > 0 ? { width: w, height: h } : {}) });
  }
  if (!input.length) return { error: '送る内容がありません。' };
  return { input, prompt, text: body, display: museDisplayText(body, images.length, paths.map((p) => path.basename(p))) };
}

export async function send(slotId: string, { text, mode = 'new', attachments }: { text?: string; mode?: MuseSendMode; attachments?: MuseAttachment[] } = {}): Promise<Ok & { queued?: boolean }> {
  const body = String(text || '').trim();
  if (!body && !(Array.isArray(attachments) && attachments.length)) return { ok: false, message: '送る内容がありません。' };
  const sl = slotOf(slotId);
  if (!sl) return NO_SLOT;
  const prep0 = prepareInput(body, attachments, sl.root || expandHome(settings().museDir || '~'));
  if ('error' in prep0) return { ok: false, message: prep0.error };
  const how: MuseSendMode = ['new', 'steer', 'queue', 'replace'].includes(mode) ? mode : 'new';
  if (sl.activeTurn && (sl.activeTurn as Recovering).recovering) return { ok: false, message: '送り直しの準備をしているところです。少し待ってから送ってください。' };
  if (sl.activeTurn && how === 'new') return { ok: false, message: 'Muse Code の返事を待っているところです。' };
  if (sl.activeTurn && how === 'steer') {
    // 割り込み：今考えている途中に、この発言を足す（Muse Code は止まらずに、足した内容も入れて考え続ける）
    try { await sl.activeTurn.steer({ input: prep0.input, composerInput: body }); return { ok: true }; } catch (e) {
      return { ok: false, message: `割り込めませんでした（返事がちょうど終わったのかもしれません）：${clip(msgOf(e), 160)}` };
    }
  }
  let s: Loose;
  try { s = await ensureSession(sl); } catch (e) {
    return { ok: false, message: (e as MuseProblem).userMessage || `Muse Code で会話を始められませんでした：${clip(msgOf(e), 200)}` };
  }
  if (!sl.log || !history.get(sl.log)) {
    const meta = history.create('muse', { text: sl.imported ? sl.imported.title : prep0.display, sessionId: s.sessionId, profileId: settings().activeProfile || '', root: sl.root, fromExternal: sl.imported ? `ms:${s.sessionId}` : '' });
    sl.log = meta.id;
    // Muse Code 側で話した会話の続きなら、それまでのやりとりも記録に写す
    if (sl.imported) { for (const e of sl.imported.entries) history.upsert(sl.log, e); sl.imported = null; }
    emitS(sl, 'muse:history', { id: meta.id, title: meta.title, sessionId: s.sessionId || '' });
  }
  // 会話を始めたあとの開くフォルダで、ファイルの書き方（@相対パス）を決め直す
  const prep = prepareInput(body, attachments, sl.root);
  if ('error' in prep) return { ok: false, message: prep.error };
  return startTurn(sl, s, prep, false, sl.activeTurn ? (how === 'queue' ? 'queue' : how === 'replace' ? 'replace' : undefined) : undefined);
}

// 1回分のやりとりを送る。前の考えた内容の期限切れで止まったら、1回だけ要約してから送り直す
async function startTurn(sl: Slot, s: Loose, prep: Prepared, retried: boolean, ifBusy?: 'queue' | 'replace'): Promise<Ok & { queued?: boolean }> {
  const body = prep.display;
  let t: Loose;
  // 選んだモデルに合わせてから送る（一覧から開き直した会話や、会話の途中で選び直したとき）
  try { await ensureModel(sl, s); } catch (e) {
    return { ok: false, message: (e as MuseProblem).userMessage || `Muse Code のモデルを切り替えられませんでした：${clip(msgOf(e), 200)}` };
  }
  const effort = effortFor(settings().museModel || '', settings().museEffort || '');
  // displayText：画面と記録に出す形（画像は枚数・ファイルは名前だけ）。Muse Code には input（本文・ファイルの場所・画像）を渡す
  try { t = await s.sendUserTurn({ input: prep.input, displayText: prep.display, composerInput: body, ...(ifBusy ? { ifBusy } : {}), ...(effort ? { reasoningEffort: effort } : {}) }); } catch (e) {
    return { ok: false, message: `Muse Code に送れませんでした：${clip(msgOf(e), 200)}` };
  }
  if (ifBusy === 'queue' && sl.activeTurn) {
    // 今の返事が終わったら送られる。終わるまでは順番待ち
    sl.queuedTurns.push(t);
    sl.queuedBodies.set(t, prep.text);
    emitS(sl, 'muse:queue', { count: sl.queuedTurns.length });
  } else {
    // replace のときは、前のやりとりは Muse Code が止める（前の終わりの知らせは、もう今のやりとりではないので出さない）
    sl.activeTurn = t;
  }
  t.completed.then((o: Loose) => {
    if (sl.activeTurn !== t) {
      // 順番待ちのまま取り消されたもの
      if (o && o.kind === 'unqueued' && sl.queuedTurns.includes(t)) { sl.queuedTurns = sl.queuedTurns.filter((x) => x !== t); sl.queuedBodies.delete(t); emitS(sl, 'muse:queue', { count: sl.queuedTurns.length }); }
      return;
    }
    if (o && o.kind === 'completed') {
      const p = o.params || {};
      // 選んだモデルが断られたら、1回だけ既定のモデルに戻して送り直す
      if (p.terminal === 'failed' && !retried && s === sl.session && settings().museModel && isModelDenied(`${(p.error && p.error.message) || ''} ${p.reason || ''}`)) {
        const hold: Recovering = { recovering: true };
        sl.activeTurn = hold;
        fallbackModel(sl, s, prep, hold, `${(p.error && p.error.message) || ''} ${p.reason || ''}`);
        return;
      }
      if (p.terminal === 'failed' && !retried && s === sl.session && isExpired(p.error, p.reason)) {
        const hold: Recovering = { recovering: true };
        sl.activeTurn = hold;
        recover(sl, s, prep, hold);
        return;
      }
      if (p.terminal === 'failed') emitS(sl, 'muse:done', { ok: false, message: turnErrorMessage(p.error, p.reason, sl), ...(p.error && p.error.kind === 'authRequired' ? { code: 'auth' } : {}) });
      else if (p.terminal === 'cancelled') emitS(sl, 'muse:done', { ok: false, cancelled: true, message: '止めました。' });
      else emitS(sl, 'muse:done', { ok: true });
    } else if (o && o.kind === 'unqueued') emitS(sl, 'muse:done', { ok: false, cancelled: true, message: '送るのを取り消しました。' });
  }, (e: unknown) => {
    if (sl.activeTurn !== t) return;
    if (!retried && s === sl.session && settings().museModel && isModelDenied(msgOf(e))) {
      const hold: Recovering = { recovering: true };
      sl.activeTurn = hold;
      fallbackModel(sl, s, prep, hold, msgOf(e));
      return;
    }
    // 期限切れが、終わりの知らせではなくエラーとして届いたときも、同じく1回だけ要約して送り直す
    if (!retried && s === sl.session && isExpired({ message: msgOf(e) })) {
      const hold: Recovering = { recovering: true };
      sl.activeTurn = hold;
      recover(sl, s, prep, hold);
      return;
    }
    emitS(sl, 'muse:done', { ok: false, message: isExpired({ message: msgOf(e) }) ? EXPIRED_MSG : `途中で止まりました：${clip(msgOf(e), 200)}` });
  })
    .finally(() => {
      if (sl.activeTurn !== t) return;
      // 順番待ちがあれば、それが次のやりとり（Muse Code が続けて送る）
      const next = sl.queuedTurns.shift();
      if (next && s === sl.session) {
        sl.queuedBodies.delete(next);
        sl.activeTurn = next;
        emitS(sl, 'muse:queue', { count: sl.queuedTurns.length });
        return;
      }
      sl.activeTurn = null;
      emitS(sl, 'muse:idle', {});
    });
  return { ok: true, ...(ifBusy === 'queue' && sl.queuedTurns.includes(t) ? { queued: true } : {}) };
}

// 会話を要約（compaction）してから、同じ内容を送り直す
async function recover(sl: Slot, s: Loose, prep: Prepared, hold: Recovering): Promise<void> {
  const end = (message: string) => {
    if (sl.activeTurn !== hold) return;
    sl.activeTurn = null;
    emitS(sl, 'muse:done', { ok: false, message });
    emitS(sl, 'muse:idle', {});
  };
  emitS(sl, 'muse:notice', { message: '前の続きに使う情報の期限が切れていたので（時間がたった会話で起きます）、会話を要約してから送り直します…' });
  let outcome = 'failed';
  try {
    const waiting = new Promise<string>((resolve) => {
      sl.compactWait = resolve;
      setTimeout(() => { if (sl.compactWait === resolve) { sl.compactWait = null; resolve('timedOut'); } }, 3 * 60000);
    });
    const r = await s.compact();
    if (r && r.status === 'noop') { sl.compactWait = null; outcome = 'noop'; } else outcome = await waiting;
  } catch { sl.compactWait = null; outcome = 'failed'; }
  if (sl.activeTurn !== hold || s !== sl.session) return;
  if (outcome !== 'compacted') { end(EXPIRED_MSG); return; }
  const r = await startTurn(sl, s, prep, true);
  if (!r.ok && sl.activeTurn === hold) end(r.message || '送り直せませんでした。');
}

// 選んだモデルが「無いか、使う権限がない」と断られたとき：そのモデルを覚えて、設定を既定のモデルに戻し、同じ内容を送り直す
async function fallbackModel(sl: Slot, s: Loose, prep: Prepared, hold: Recovering, why: string): Promise<void> {
  const end = (message: string) => {
    if (sl.activeTurn !== hold) return;
    sl.activeTurn = null;
    emitS(sl, 'muse:done', { ok: false, message });
    emitS(sl, 'muse:idle', {});
  };
  const want = settings().museModel || '';
  const label = (modelRows.find((m) => m.modelId === want) || {}).displayLabel || want;
  deniedModels.add(want);
  lastDenied = { at: new Date().toISOString(), modelId: want, selection: lastSelection, error: clip(why, 300) };
  writeDiag();
  try { store?.save?.({ museModel: '' }); } catch { /* 戻せなくても送り直しは試す */ }
  // ほかのタブの会話も、次に送るときに既定のモデルへ選び直す
  for (const o of slots.values()) o.modelApplied = '!';
  emit('muse:modelReset', { model: want });
  emitS(sl, 'muse:notice', { message: `選んだモデル（${clip(label, 40)}）は、この Muse Code では呼べませんでした。既定のモデルに戻して送り直します…` });
  try { await ensureModel(sl, s, true); } catch (e) { end((e as MuseProblem).userMessage || `既定のモデルに戻せませんでした：${clip(msgOf(e), 200)}`); return; }
  if (sl.activeTurn !== hold || s !== sl.session) return;
  const r = await startTurn(sl, s, prep, true);
  if (!r.ok && sl.activeTurn === hold) end(r.message || '送り直せませんでした。');
}

// 順番待ちを全部取り消して、その中身を返す（入力欄に戻すため）
async function unqueueSlot(sl: Slot): Promise<Ok & { restored?: string }> {
  const list = sl.queuedTurns;
  sl.queuedTurns = [];
  const back: string[] = [];
  for (const t of list) {
    const body = sl.queuedBodies.get(t) || '';
    sl.queuedBodies.delete(t);
    try {
      const r = await t.unqueue();
      if (r && r.ack && r.ack.status === 'accepted' && body) back.push(body);
    } catch { /* もう送られていた */ }
  }
  emitS(sl, 'muse:queue', { count: 0 });
  return { ok: true, restored: back.join('\n\n') };
}
export async function unqueue(slotId: string): Promise<Ok & { restored?: string }> {
  const sl = slots.get(String(slotId || ''));
  return sl ? unqueueSlot(sl) : { ok: true, restored: '' };
}

// 止める：今の考えを、優先の窓口（turn/interrupt）で止める。まだ返事が出ていなければ、送った発言も取り下げる（retract）。
// 順番待ちも取り消す。止まった知らせが来ないときは、少し待ってから通常の窓口（turn/cancel）でも止める
export async function stop(slotId: string): Promise<Ok & { restored?: string }> {
  const sl = slots.get(String(slotId || ''));
  if (!sl) return { ok: true, restored: '' };
  const queued = sl.queuedTurns.length ? await unqueueSlot(sl) : { ok: true, restored: '' };
  const t = sl.activeTurn;
  if (!t) return { ok: true, restored: queued.restored };
  if ((t as Recovering).recovering) {
    sl.activeTurn = null;
    if (sl.compactWait) { const done = sl.compactWait; sl.compactWait = null; done('cancelled'); }
    emitS(sl, 'muse:done', { ok: false, cancelled: true, message: '止めました。' });
    emitS(sl, 'muse:idle', {});
    return { ok: true, restored: queued.restored };
  }
  try { await t.interrupt({ retract: true }); } catch { try { await t.cancel(); } catch { /* もう終わっている */ } }
  setTimeout(() => { if (sl.activeTurn === t) { try { t.cancel(); } catch { /* もう終わっている */ } } }, 8000);
  return { ok: true, restored: queued.restored };
}

export function answerApproval(slotId: string, id: string, choiceId: string): Ok {
  const sl = slots.get(String(slotId || ''));
  const a = sl && sl.approvals.get(id);
  if (!sl || !a || a.gen !== sl.gen || !sl.session) return { ok: false, message: 'この確認はもう終わっています。' };
  sl.approvals.delete(id);
  a.resolve({ choiceId: String(choiceId) });
  return { ok: true };
}

export async function answerQuestion(slotId: string, id: string, answers: QuestionAnswer[]): Promise<Ok> {
  const sl = slots.get(String(slotId || ''));
  if (!sl || !sl.session) return { ok: false, message: '会話が終わっています。' };
  const clean = (Array.isArray(answers) ? answers : []).map((a): QuestionAnswer => {
    const out: QuestionAnswer = { questionId: String(a && a.questionId) };
    if (a && a.selectedLabel) out.selectedLabel = String(a.selectedLabel);
    if (a && Array.isArray(a.selectedLabels)) out.selectedLabels = a.selectedLabels.map(String);
    if (a && a.freeText) out.freeText = String(a.freeText);
    if (a && a.note) out.note = String(a.note);
    return out;
  });
  try {
    await sl.session.answerUserInput(String(id), clean);
    // 何を選んだか・何と書いたかを、会話の記録に残す（開き直したときも見えるように）
    const lines = answerLines(sl.askedSets.get(String(id)) || [], clean);
    if (sl.log && lines.length) history.upsert(sl.log, { id: `answer:${id}`, role: 'user', text: answerText(lines), at: new Date().toISOString() });
    sl.askedSets.delete(String(id));
    return { ok: true };
  } catch (e) {
    return { ok: false, message: `答えを送れませんでした：${clip(msgOf(e), 200)}` };
  }
}

function dropLocal(sl: Slot): void {
  if (sl.eventsAbort) { sl.eventsAbort.abort(); sl.eventsAbort = null; }
  sl.session = null;
  sl.root = '';
  sl.resumed = false;
  sl.modelApplied = '';
  sl.log = null;
  sl.imported = null;
  sl.activeTurn = null;
  sl.queuedTurns = [];
  sl.queuedBodies.clear();
  if (sl.compactWait) { const done = sl.compactWait; sl.compactWait = null; done('cancelled'); }
  sl.gen += 1;
  sl.approvals.clear();
  sl.askedInputs.clear();
  sl.askedSets.clear();
}
// 手放している途中の会話（session/leave を送って、手放し終わる知らせを待っているもの）。
// 手放し終わる前に同じ会話を開き直すと「a session/leave is in progress」と断られるので、開く前に待つ
const leaving = new Map<string, { done: Promise<void>; resolve: () => void }>();
function leftDone(sid: string): void {
  const w = leaving.get(sid);
  if (w) { leaving.delete(sid); w.resolve(); }
}
function markLeaving(sid: string): void {
  if (!sid || leaving.has(sid)) return;
  let resolve: () => void = () => {};
  const done = new Promise<void>((r) => { resolve = r; });
  leaving.set(sid, { done, resolve });
  setTimeout(() => leftDone(sid), 15000); // 知らせが来なくても、15秒で待つのをやめる
}
export async function waitLeft(sid: string, ms = 15000): Promise<void> {
  const w = leaving.get(sid);
  if (!w) return;
  await Promise.race([w.done, new Promise<void>((r) => setTimeout(r, ms))]);
}
export const isLeaveBusy = (m: unknown): boolean => /session\/leave is in progress/i.test(String(m || ''));
async function dropSession(sl: Slot): Promise<void> {
  const s = sl.session;
  const t = sl.activeTurn;
  dropLocal(sl);
  if (t && !(t as Recovering).recovering) { try { await t.interrupt(); } catch { /* もう終わっている */ } }
  if (s) {
    const sid = String(s.sessionId || '');
    markLeaving(sid);
    try { await s.leave(); } catch { leftDone(sid); /* 対応していない版など */ }
  }
}
// タブを閉じる（その会話を手放す）。返事の途中なら閉じない（先に止めてもらう）
export async function close(slotId: string): Promise<Ok> {
  const sl = slots.get(String(slotId || ''));
  if (!sl) return { ok: true };
  if (sl.activeTurn) return { ok: false, message: '返事の途中なので閉じられません。止めてから閉じてください。' };
  sl.closed = true;
  slots.delete(sl.id);
  await dropSession(sl);
  return { ok: true };
}
// 画面を読み込み直したとき：前の画面のタブの会話を全部手放す（返事の途中でも止める）
export async function closeAll(): Promise<Ok> {
  const all = [...slots.values()];
  slots.clear();
  for (const sl of all) { sl.closed = true; await dropSession(sl); }
  return { ok: true };
}

// ---------- Muse Code 側の会話（端末などで話したもの）を一覧に出す ----------
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 一覧に出す外の会話の数と、読むページの数の上限（Muse Code の一覧には、サブエージェントや何も話していない会話も入っていて、
// 新しい順に決まった数だけ読むと、それらで埋まって前の会話が出なくなるので、出せる会話が集まるまでページをめくる）
const EXT_MAX = 150;
const EXT_PAGES = 6;
export async function externalSessions(): Promise<ExternalList> {
  const rows: Loose[] = [];
  try {
    const c = await host();
    let cursor: string | null = null;
    for (let page = 0; page < EXT_PAGES; page++) {
      const r: Loose = await c.listSessions({ limit: 200, ...(cursor ? { cursor } : {}) });
      const list = (r && Array.isArray(r.sessions) ? r.sessions : []) as Loose[];
      rows.push(...list);
      cursor = (r && r.nextCursor) || null;
      if (!cursor || rows.filter((x) => x && (!x.kind || x.kind === 'root') && (x.turnCount || x.firstUserPrompt)).length >= EXT_MAX * 2) break;
    }
  } catch (e) {
    return { ok: false, message: (e as MuseProblem)?.userMessage || `Muse Code の会話を読めませんでした：${clip(msgOf(e), 200)}`, items: [] };
  }
  // Hikidashi の記録にある会話（続きを送った会話も）は、Hikidashi の方で出す。タブで開いているだけの会話は、外の会話のまま出す
  const known = new Set(history.list('muse').map((m) => m.sessionId).filter(Boolean));
  const seen = new Set<string>();
  const items: ExternalList['items'] = [];
  for (const x of rows) {
    if (items.length >= EXT_MAX) break;
    if (!x || !SID_RE.test(String(x.sessionId || '')) || known.has(x.sessionId) || seen.has(x.sessionId)) continue;
    seen.add(x.sessionId);
    if (x.kind && x.kind !== 'root') continue; // サブエージェントの会話は出さない
    if (!x.turnCount && !x.firstUserPrompt) continue; // 何も話していない会話は出さない
    // Muse Code が自動で付ける名前（willow-iapetus のような英語の言葉）より、自分の最初の発言を先に使う
    const title = history.externalTitle(`ms:${x.sessionId}`) || history.titleFrom(x.firstUserPrompt || x.generatedName || x.name || x.title);
    museInfo.set(x.sessionId, title);
    const when = String(x.lastActivityAt || x.updatedAt || x.createdAt || new Date().toISOString());
    items.push({ id: `ms:${x.sessionId}`, kind: 'muse', source: 'muse', title, createdAt: String(x.createdAt || when), updatedAt: when, sessionId: x.sessionId, root: '' });
  }
  return { ok: true, items };
}

// Muse Code の会話を開き直す（excludeItems=false なら、Muse Code 側の発言も受け取る）
async function resumeInto(sl: Slot, sessionId: string, withItems: boolean): Promise<Loose> {
  await dropSession(sl);
  const c = await host();
  // 手放している途中なら、手放し終わるのを待ってから開く。それでも「手放している途中」と断られたら、少し待って開き直す
  await waitLeft(sessionId);
  const g = ++sl.gen;
  const open = () => c.resumeSession({
    sessionId,
    excludeItems: !withItems,
    ...(withItems ? { history: 'inline' } : {}),
    onApproval: approvalHandler(sl, g),
    onApprovalError: () => { if (g === sl.gen) emitS(sl, 'muse:problem', { message: '許可の返事を Muse Code に送れませんでした。' }); },
  });
  let s: Loose = null;
  for (let i = 0; ; i++) {
    try { s = await open(); break; } catch (e) {
      if (i >= 4 || !isLeaveBusy(msgOf(e)) || g !== sl.gen) throw e;
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  if (sl.closed) throw closedProblem(sl, s);
  if (g !== sl.gen) throw problem('busy', '別の会話を開いている途中でした。もう一度選んでください。');
  sl.session = s;
  sl.resumed = true;
  pump(sl, s);
  offerQuestions(sl, s);
  return s;
}

async function openExternal(sl: Slot, sessionId: string): Promise<OpenResult> {
  const title = history.externalTitle(`ms:${sessionId}`) || museInfo.get(sessionId) || '無題の会話';
  let s: Loose;
  try { s = await resumeInto(sl, sessionId, true); } catch (e) {
    const pe = e as MuseProblem;
    return { ok: false, message: `Muse Code の会話を開けませんでした：${clip((pe && (pe.userMessage || pe.message)) || '不明', 150)}` };
  }
  const h = s.opening && s.opening.result && s.opening.result.history;
  const entries: ConvEntry[] = [];
  for (const it of (h && Array.isArray(h.items) ? h.items : []) as Loose[]) {
    const v = viewItem(it);
    if (v) entries.push({ ...v, at: v.at || '' });
  }
  sl.root = '';
  sl.imported = { title, entries };
  const createdAt = String((s.opening && s.opening.result && s.opening.result.session && s.opening.result.session.createdAt) || '');
  const log: ConvLog = { id: `ms:${sessionId}`, kind: 'muse', source: 'muse', title, entries, sessionId, root: '', createdAt, updatedAt: createdAt };
  const note = h && h.mode !== 'inline'
    ? 'Muse Code 側で話した会話です。長い会話なので、前の発言はここには出せません。続きは話せます。'
    : 'Muse Code 側（端末など）で話した会話です。続きを送ると、Hikidashi の一覧にも残ります。';
  return { ok: true, log, readonly: false, note };
}

// 会話を分岐する：元のタブ（from）の会話を Muse Code の session/fork で新しい会話に写し、新しいタブ（to）で開く。
// lastTurnId を渡すと、そのやりとりまで（含む）を写す。渡さなければ、終わっているやりとりを全部写す。元の会話はそのまま。
// 分岐した会話は、すぐに Hikidashi の記録にする（一覧に「〇〇（分岐）」で出る）
export async function fork(fromSlot: string, toSlot: string, opts: { lastTurnId?: string } = {}): Promise<OpenResult> {
  const src = slots.get(String(fromSlot || ''));
  if (!src || !src.session) return { ok: false, message: '分岐できるのは、続きから話せる会話だけです。' };
  const dst = slotOf(toSlot);
  if (!dst) return NO_SLOT;
  if (dst === src) return { ok: false, message: '分岐した会話は、別のタブで開きます。' };
  if (dst.activeTurn) return { ok: false, message: 'このタブは返事の途中です。' };
  const lastTurnId = String(opts.lastTurnId || '').slice(0, 200);
  let r: Loose;
  try { r = await src.session.fork({ ...(lastTurnId ? { cutPoint: { lastTurnId } } : {}), excludeItems: true }); } catch (e) {
    const why = `${msgOf(e)} ${JSON.stringify((e as Loose)?.data || {})}`;
    if (/forkBoundaryInvalid/i.test(why)) return { ok: false, message: 'このやりとりはまだ終わっていないので、ここからは分岐できません。返事が終わってから分岐してください。' };
    return { ok: false, message: `分岐できませんでした：${clip(msgOf(e), 200)}` };
  }
  const sid = String((r && r.session && r.session.sessionId) || '');
  if (!SID_RE.test(sid)) return { ok: false, message: '分岐した会話が見つかりませんでした。' };
  let s: Loose;
  try { s = await resumeInto(dst, sid, true); } catch (e) {
    const pe = e as MuseProblem;
    return { ok: false, message: `分岐した会話を開けませんでした：${clip((pe && (pe.userMessage || pe.message)) || '不明', 150)}` };
  }
  // 画面に出す中身：Muse Code が返した分岐後の履歴。長くて返ってこないときは、元の記録から区切りまでを写す
  const srcLog = src.log ? history.get(src.log) : null;
  const h = s.opening && s.opening.result && s.opening.result.history;
  let entries: ConvEntry[] = [];
  let partial = false;
  if (h && h.mode === 'inline' && Array.isArray(h.items)) {
    for (const it of h.items as Loose[]) { const v = viewItem(it); if (v) entries.push({ ...v, at: v.at || '' }); }
  } else if (srcLog) {
    const all = srcLog.entries || [];
    const end = lastTurnId ? all.map((e) => e.turn).lastIndexOf(lastTurnId) : all.length - 1;
    if (end >= 0) entries = all.slice(0, end + 1); else partial = true;
  } else partial = true;
  const title = `${clip((srcLog && srcLog.title) || '会話', 60)}（分岐）`;
  const meta = history.create('muse', { text: title, sessionId: sid, profileId: settings().activeProfile || '', root: src.root || '' });
  history.rename(meta.id, title);
  for (const e of entries) history.upsert(meta.id, e);
  dst.root = src.root || '';
  dst.log = meta.id;
  const log = history.get(meta.id);
  if (!log) return { ok: false, message: '分岐した会話を記録できませんでした。' };
  const note = partial
    ? '分岐しました。長い会話なので、前の発言はここには出せません（Muse Code は前の内容を覚えています）。'
    : `「${clip((srcLog && srcLog.title) || '会話', 40)}」から分岐しました。ここから先は、元の会話とは別に進みます。`;
  return { ok: true, log, readonly: false, note };
}

// ほかのタブで開いている会話か（同じ会話を2つのタブで開くと、返事が混ざるので開かない）
function openElsewhere(sl: Slot, sid: string, logId: string): boolean {
  return [...slots.values()].some((o) => o !== sl && ((sid && o.session && o.session.sessionId === sid) || (logId && o.log === logId)));
}

// 一覧から選んだ会話を、そのタブで開く。Muse Code の会話（session）を開き直して、続きから話せるようにする
export async function openConversation(slotId: string, id: string): Promise<OpenResult> {
  const sl = slotOf(slotId);
  if (!sl) return NO_SLOT;
  if (sl.activeTurn) return { ok: false, message: 'このタブは返事の途中です。止めてから開くか、ほかのタブで開いてください。' };
  if (String(id).startsWith('ms:')) {
    const sid = String(id).slice(3);
    if (!SID_RE.test(sid)) return { ok: false, message: 'この会話は見つかりません。' };
    if (openElsewhere(sl, sid, '')) return { ok: false, message: 'この会話は、ほかのタブで開いています。' };
    return openExternal(sl, sid);
  }
  const log = history.get(id);
  if (!log || log.kind !== 'muse') return { ok: false, message: 'この会話は見つかりません。' };
  // ほかの仕事場の会話は開かない（中身も出さない）
  if (!history.belongsTo(log, settings().activeProfile || '')) return { ok: false, message: 'この会話はほかの仕事場のものなので、ここでは開けません。' };
  if (openElsewhere(sl, log.sessionId || '', log.id)) return { ok: false, message: 'この会話は、ほかのタブで開いています。' };
  if (!log.sessionId) { await dropSession(sl); sl.log = log.id; return { ok: true, log, readonly: true, note: 'この会話は続きから話せません（Muse Code の記録がありません）。' }; }
  // いま開いている会話をもう一度選んだときは、手放さずにそのまま使う（手放してすぐ開き直すと断られる）
  if (sl.session && sl.session.sessionId === log.sessionId) { sl.log = log.id; return { ok: true, log, readonly: false }; }
  try {
    await resumeInto(sl, log.sessionId, false); // 表示はこちらの記録を使う
    sl.root = log.root || '';
    sl.log = log.id;
    return { ok: true, log, readonly: false };
  } catch (e) {
    const pe = e as MuseProblem;
    sl.log = log.id;
    return { ok: true, log, readonly: true, note: `Muse Code で続きを開けませんでした（${clip((pe && (pe.userMessage || pe.message)) || '不明', 150)}）。記録の表示だけしています。` };
  }
}

// 使用状況：Muse Code に最後に届いた利用枠（今の枠と1週間の枠）
function shapeUsage(u: Loose): Pick<UsageResult, 'plan' | 'observedAt' | 'rows'> {
  const w = (u && u.window) || {};
  const wk = (u && u.weekly) || {};
  const mins = Number(w.windowDurationMins) || 0;
  const label = mins ? (mins % 60 === 0 ? `${mins / 60}時間ごとの枠` : `${mins}分ごとの枠`) : '今の枠';
  const rows: UsageRow[] = [];
  if (w.usedPercent != null || w.resetsAtMs) rows.push({ label, percent: w.usedPercent == null ? null : Number(w.usedPercent), resetsAt: w.resetsAtMs || null });
  if (wk.usedPercent != null || wk.resetsAtMs) rows.push({ label: '1週間の枠', percent: wk.usedPercent == null ? null : Number(wk.usedPercent), resetsAt: wk.resetsAtMs || null });
  return { plan: (u && u.tier) || '', observedAt: (u && u.observedAtMs) || null, rows };
}
// Muse Code の使用状況は、Muse Code がモデルを呼んだときの返事に乗ってくる（usage/read は「最後に届いたもの」を返すだけ）。
// なので「最新にする」のときは、ごく短い問い合わせ（model/complete、出力1トークン）を1回して、届いた状況を読む
async function probeUsage(c: Loose): Promise<void> {
  const settled = new Promise<void>((resolve) => {
    let off: () => void = () => {};
    const done = () => { clearTimeout(timer); try { off(); } catch { /* 済み */ } resolve(); };
    const timer = setTimeout(done, 30000);
    try {
      off = c.onNotification((n: Loose) => {
        if (n && n.method === 'usage/changed') done();
        else if (n && n.method === 'model/completed') setTimeout(done, 1000);
      });
    } catch { done(); }
  });
  await c.command('model/complete', { maxTokens: 1, messages: [{ role: 'user', text: 'ok' }] });
  await settled;
}

export async function usage({ refresh = false }: { refresh?: boolean } = {}): Promise<UsageResult> {
  let note = '';
  try {
    const c = await host();
    let r = await c.readUsage();
    if (r && r.usage) keepUsage(r.usage);
    // 2分より古い（または何も届いていない）ときだけ、問い合わせて取り直す
    const fresh = lastUsage && Date.now() - Number(lastUsage.observedAtMs || 0) < 2 * 60000;
    if (refresh && !fresh) {
      try {
        await probeUsage(c);
        r = await c.readUsage();
        if (r && r.usage) keepUsage(r.usage);
        note = 'Muse Code に短く問い合わせて取りました（利用枠をほんの少し使います）。';
      } catch (e) {
        note = `問い合わせられなかったので、前に届いた情報を出しています（${clip(msgOf(e), 120)}）。`;
      }
    }
  } catch (e) {
    if (!lastUsage) return { ok: false, at: Date.now(), message: (e as MuseProblem)?.userMessage || `使用状況を取れませんでした：${clip(msgOf(e), 200)}` };
  }
  if (!lastUsage) {
    return { ok: false, info: true, at: Date.now(), message: refresh ? 'Muse Code から使用状況が返ってきませんでした。Muse Code に一度送ると、そのときの状況が出ます。' : 'まだ使用状況が届いていません。「最新にする」を押すと、Muse Code に短く問い合わせて取ります。' };
  }
  if (!note && Date.now() - Number(lastUsage.observedAtMs || 0) > 10 * 60000) note = '前に届いた情報です。「最新にする」で取り直せます。';
  return { ok: true, at: Date.now(), ...shapeUsage(lastUsage), ...(note ? { note } : {}) };
}
// ---------- モデルと考える深さ ----------
function toModel(m: Loose): MuseModel {
  const tiers = Array.isArray(m && m.variants) ? m.variants.map(String) : [];
  const desc = new Map<string, string>();
  for (const v of Array.isArray(m && m.reasoningEffortVariants) ? m.reasoningEffortVariants : []) if (v && v.tier) desc.set(String(v.tier), clip(v.description || '', 120));
  return {
    id: String((m && m.modelId) || ''),
    label: clip((m && m.displayLabel) || (m && m.modelId) || '', 60),
    description: clip((m && m.description) || '', 200),
    isDefault: !!(m && m.isDefault),
    isActive: !!(m && m.isActive),
    efforts: tiers.map((t: string) => ({ tier: t, description: desc.get(t) || '' })),
    defaultEffort: String((m && m.defaultReasoningEffort) || ''),
    ...(deniedModels.has(String((m && m.modelId) || '')) ? { denied: true } : {}),
  };
}

// モデルの一覧（catalog）の接続先。一覧の行に接続先（providerId・profileId）が書かれていないときは、一覧全体のものを使う。
// profileId を空（null）で送ると「プロファイルなし」になり、契約のプロファイルを通らないので「そのモデルは無いか、使う権限がない」と断られる
let catalog: { providerId: string; profileId: string | null } = { providerId: '', profileId: null };
function keepCatalog(r: Loose): void {
  modelRows = Array.isArray(r && r.models) ? r.models : [];
  catalog = { providerId: String((r && r.providerId) || ''), profileId: (r && typeof r.profileId === 'string' && r.profileId) ? r.profileId : null };
  catalogSource = String((r && r.source) || '');
  writeDiag();
}
let catalogSource = '';
function writeDiag(): void {
  if (!diagFile) return;
  const rows = modelRows.map((m) => ({ modelId: m.modelId, displayLabel: m.displayLabel, providerId: m.providerId, profileId: m.profileId, isDefault: !!m.isDefault, isActive: !!m.isActive }));
  const out = { at: new Date().toISOString(), sdk: SDK_VERSION, source: catalogSource, providerId: catalog.providerId, profileId: catalog.profileId, rows, lastSelection, denied: [...deniedModels], lastDenied };
  try { fs.mkdirSync(path.dirname(diagFile), { recursive: true }); fs.writeFileSync(diagFile, JSON.stringify(out, null, 2)); } catch { /* 書けなくても続ける */ }
}
export function selectionOf(row: Loose, cat: { providerId: string; profileId: string | null }): Loose {
  const providerId = String((row && row.providerId) || cat.providerId || '');
  const profileId = (row && typeof row.profileId === 'string' && row.profileId) ? row.profileId : cat.profileId;
  return { modelId: String(row.modelId), ...(providerId ? { providerId } : {}), profileId: profileId || null, ...(row.displayLabel ? { displayLabel: String(row.displayLabel) } : {}) };
}

// Muse Code で選べるモデル。会話があれば、その会話の今のモデルに印が付く（モデルは呼ばないので利用枠は使わない）
export async function models(slotId?: string): Promise<MuseModelList> {
  try {
    const c = await host();
    const sl = (slotId && slots.get(String(slotId))) || sessionsOpen()[0];
    const r = await c.listModels(sl && sl.session ? { sessionId: sl.session.sessionId } : {});
    keepCatalog(r);
    return { ok: true, models: modelRows.map(toModel).filter((m) => m.id) };
  } catch (e) {
    return { ok: false, models: [], message: (e as MuseProblem)?.userMessage || `Muse Code のモデルの一覧を読めませんでした：${clip(msgOf(e), 200)}` };
  }
}

// そのモデルで選べる深さなら、その深さ。選べるかわからない・選べないときは付けない（モデルの既定）
function effortFor(modelId: string, effort: string): string {
  if (!effort) return '';
  // モデルを選んでいないときは、会話の今のモデル（無ければ既定のモデル）で確かめる
  const row = modelId ? modelRows.find((m) => m && m.modelId === modelId) : (modelRows.find((m) => m && m.isActive) || modelRows.find((m) => m && m.isDefault));
  const tiers = row && Array.isArray(row.variants) ? row.variants.map(String) : null;
  return tiers && tiers.includes(effort) ? effort : '';
}

// 今の会話を、選んだモデルに合わせる。モデルを選んでいない（既定）ときは、会話のモデルをそのままにする
// （断られて既定に戻したときや、設定で選び直したとき（modelApplied が '!'）は、既定のモデルにも選び直す）
async function ensureModel(sl: Slot, s: Loose, force = false): Promise<void> {
  const want = settings().museModel || '';
  const must = force || sl.modelApplied === '!';
  // 考える深さを選んでいるときは、そのモデルで選べるかを確かめるために一覧を読んでおく
  if (client && !want && !must && settings().museEffort && !modelRows.length) {
    try { keepCatalog(await client.listModels({ sessionId: s.sessionId })); } catch { /* 読めなければ深さは付けない */ }
  }
  if (!client || (!want && !must)) return;
  const key = `${s.sessionId}|${want}`;
  if (!must && sl.modelApplied === key) return;
  keepCatalog(await client.listModels({ sessionId: s.sessionId }));
  const target = want ? modelRows.find((m) => m.modelId === want) : modelRows.find((m) => m.isDefault);
  if (!target) {
    if (want) throw problem('model', `選んだモデル（${want}）が、今の Muse Code の一覧にありません。モデルを選び直してください。`);
    sl.modelApplied = key;
    return;
  }
  // 同じモデルでも、前に接続先なしで選んでいたことがあるので、毎回選び直す（呼ぶだけで利用枠は使わない）
  lastSelection = selectionOf(target, catalog);
  await s.setModel(lastSelection);
  sl.modelApplied = key;
  writeDiag();
}

// 設定でモデルを選び直したとき：返事を待っていないタブの会話は、すぐに合わせる（既定に戻したときは既定のモデルに）。
// 返事の途中のタブは、次に送るときに合わせる
export async function applyModel(): Promise<Ok> {
  let fail = '';
  for (const sl of slots.values()) {
    sl.modelApplied = '!';
    if (!sl.session || sl.activeTurn) continue;
    try { await ensureModel(sl, sl.session, true); } catch (e) {
      fail = fail || (e as MuseProblem).userMessage || `Muse Code のモデルを切り替えられませんでした：${clip(msgOf(e), 200)}`;
    }
  }
  return fail ? { ok: false, message: fail } : { ok: true };
}

export async function shutdown(): Promise<void> {
  const c = client;
  client = null;
  for (const sl of slots.values()) dropLocal(sl);
  slots.clear();
  if (c) { try { await Promise.race([c.close(), new Promise((r) => setTimeout(r, 3000))]); } catch { /* 終了済み */ } }
}

// 試験用
export const _test = { toModel, effortFor: (rows: Loose[], id: string, effort: string) => { modelRows = rows; return effortFor(id, effort); }, isExpired, shapeUsage, firstWord, viewItem, toolLabel, toolDetail, choiceLabel, approvalTitle, approvalDetail, approvalView, turnErrorMessage, startProblem, exitMessage, SDK_VERSION };
