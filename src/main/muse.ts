// Muse Code を「会話」の形で使う。Muse Code の SDK（@muse-code/sdk）で `muse serve` を起動し、
// 発言・ツールの実行・許可の確認・質問を画面に送る。端末で使う Muse Code（terms.js）とは別に動く。
// ファイルの変更やコマンドの実行などの許可は、こちらで勝手に出さず、毎回画面で聞く。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as history from './history';
import { answerLines, answerText, museDisplayText } from '../shared/muse-text';
import type { Settings } from './store';
import type {
  ApprovalView, ConvEntry, ConvLog, Emit, ExternalList, MuseAttachment, MuseItemView, MuseModel, MuseModelList, MuseSendMode, Ok, OpenResult, QuestionAnswer, UsageResult, UsageRow,
} from '../shared/types';

// SDK のオブジェクト（MuseClient・会話・イベント）は版で形が変わるので、使うところで確かめる
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
type MuseSdk = typeof import('@muse-code/sdk');
interface MuseStore { get(): Settings; save?(patch: { museModel?: string }): unknown }
interface MuseProblem extends Error { code?: string; userMessage?: string }

// package.json の @muse-code/sdk と揃える。SDK は Muse Code 本体と同じ版どうしで使う前提
const SDK_VERSION = '1.4.25';
const CLIENT_NAME = 'shigoto_tsukue';

let emit: Emit = () => {};
let store: MuseStore | null = null;
let expandHome = (p: string): string => p;
let appVersion = '0.0.0';

let sdkLoad: Promise<MuseSdk> | null = null;
let client: Loose = null;      // muse serve につないだ MuseClient
let session: Loose = null;     // 今の会話
let sessionRoot = '';
let eventsAbort: AbortController | null = null;
let opening: Promise<Loose> | null = null;     // 起動中の Promise（二重に起動しないため）
let activeTurn: Loose = null;
// 今の返事が終わったら送る予定のやりとり（送った順）と、その中身（取り消したとき入力欄に戻す）
let queuedTurns: Loose[] = [];
const queuedBodies = new Map<Loose, string>();
let gen = 0;            // 会話を開き直すたびに増やす（古い会話の許可の確認に答えないため）
let sessionResumed = false;
let museLog: string | null = null;     // 今の会話の記録の id（history.ts）
let lastUsage: Loose = null;   // 最後に届いた使用状況
let museImport: { title: string; entries: ConvEntry[] } | null = null;  // Muse Code 側の会話を開いたとき、続きを送ったら記録に写す中身
const museInfo = new Map<string, string>(); // sessionId -> title（一覧に出した Muse Code 側の会話）
const approvals = new Map<string, { resolve: (v: { choiceId: string }) => void; gen: number }>();
const askedInputs = new Set<string>();
// 出した質問の中身（答えたとき、何を選んだかを会話の記録に残すため）
const askedSets = new Map<string, { id: string; header: string; question: string }[]>();
// 要約（compaction）が終わるのを待っているとき、その結果を渡す
let compactWait: ((outcome: string) => void) | null = null;
// 送り直しのあいだ activeTurn に入れておく目印（idle を出さない・ほかから送らせない）
interface Recovering { recovering: true }

// モデル：最後に読んだ一覧（model/list）と、今の会話に合わせ済みのモデル（'<会話の id>|<モデル>'）
let modelRows: Loose[] = [];
let modelApplied = '';

let usageFile = '';  // 最後に届いた使用状況を、しごと机を閉じても覚えておく（userData/muse-usage.json）
// モデルの一覧と、断られたモデルの控え（しごと机のフォルダの out/diag。git には入らない。原因を調べるため。鍵などは書かない）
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
  if (!store) throw problem('init', 'しごと机の準備がまだです。');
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

// Finder から開いたしごと机は PATH が短いので、ふだんのターミナルと同じ設定で muse の場所と PATH を調べる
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
    if (x.kind === 'sdkSurfaceUnavailable') return problem('noSdkSurface', 'この Muse Code では、会話の表示（SDK）が使えない設定になっています。上の「端末」に切り替えて使ってください。');
    if (x.kind === 'leaseUnavailable') return problem('busy', 'ほかの Muse Code が使っているため、起動できませんでした。少し待ってから送ってください。');
    if (x.kind === 'configError' || x.kind === 'usageError') return problem('config', `Muse Code の設定のため起動できませんでした${tail ? `（${tail}）` : ''}。「端末」で Muse Code を起動すると、詳しい理由が出ます。`);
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
    throw problem('noSdk', 'Muse Code の部品（@muse-code/sdk）が入っていません。しごと机のフォルダで npm install を実行してから、開き直してください。');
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
    dropLocal();
    emit('muse:ended', { message: exitMessage(x) });
  }, () => {});
  return c;
}

async function ensureSession(): Promise<Loose> {
  const root = path.resolve(expandHome(settings().museDir || '~'));
  if (!fs.existsSync(root)) throw problem('noDir', `Muse Code で開くフォルダが見つかりません：${root}`);
  // 一覧から開き直した会話は、その会話のフォルダのまま続ける
  if (session && (sessionResumed || sessionRoot === root)) return session;
  if (opening) return opening;
  opening = (async () => {
    if (session) await dropSession();
    const c = client || await startHost();
    let s: Loose;
    // 選んだモデルがあれば、それで会話を始める（無ければ Muse Code の既定）
    const want = settings().museModel || '';
    try { s = await c.startSession({ workspaceRoot: root, ...(want ? { modelId: want } : {}) }); } catch (e) {
      throw problem('session', `Muse Code で会話を始められませんでした：${clip(msgOf(e), 200)}`);
    }
    const g = ++gen;
    s.onApproval(approvalHandler(g));
    s.onApprovalError(() => { if (g === gen) emit('muse:problem', { message: '許可の返事を Muse Code に送れませんでした。' }); });
    session = s;
    sessionRoot = root;
    sessionResumed = false;
    if (want) modelApplied = `${s.sessionId}|${want}`;
    pump(s);
    return s;
  })().finally(() => { opening = null; });
  return opening;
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
  const base = { id: it.itemId, status: it.status || '', at: it.recordedAt || '' };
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
function approvalHandler(g: number) {
  // 許可は画面で選んでもらうまで待つ（自動では出さない）
  return (req: Loose) => new Promise<{ choiceId: string }>((resolve) => {
    approvals.set(req.approvalId, { resolve, gen: g });
    emit('muse:approval', approvalView(req));
  });
}

// 時間がたった会話の続きを送ると、Muse Code 側で前の考えた内容（encrypted_content）の期限切れになることがある
const EXPIRED_RE = /encrypted_content[\s\S]*expired|expired[\s\S]*encrypted_content/i;
const EXPIRED_MSG = 'Muse Code 側で、前の続きに使う情報の期限が切れていて送れませんでした（時間がたった会話で起きます）。「新しい会話」で始めてください（この会話は一覧に残っています）。';
function isExpired(err: Loose, reason?: string): boolean { return EXPIRED_RE.test(`${(err && err.message) || ''} ${reason || ''}`); }

export const isModelDenied = (m: unknown): boolean => /does not exist or you (?:lack|do not have) access|lack access to (?:the )?model|model_not_found/i.test(String(m || ''));
function turnErrorMessage(err: Loose, reason?: string): string {
  if (!err) return reason ? `途中で止まりました（${clip(reason, 200)}）。` : '途中で止まりました。';
  if (err.kind === 'authRequired') return 'Muse Code にログインしていません。上の「端末」に切り替えて Muse Code を起動し、ログインしてから送り直してください。';
  if (err.kind === 'stepLimit') return '手順が長くなりすぎたので止まりました。続けるなら「続けて」と送ってください。';
  if (err.quota) return 'Muse Code の利用上限に達しました。時間をおいて送ってください。';
  if (isExpired(err, reason)) return EXPIRED_MSG;
  if (isModelDenied(err.message)) {
    modelApplied = ''; // 次に送るときに選び直す
    const label = (modelRows.find((m) => m.modelId === settings().museModel) || {}).displayLabel || settings().museModel || '今のモデル';
    return `選んだモデル（${clip(label, 40)}）で呼べませんでした。Muse Code の契約でこのモデルが使えないか、接続先の指定が合っていません。下の「モデル」を「既定」に戻すと送れます。（${clip(err.message, 160)}）`;
  }
  return `途中で止まりました：${clip(err.message, 300)}`;
}

// ---------- 会話の流れ ----------
function pump(s: Loose): void {
  const ac = new AbortController();
  eventsAbort = ac;
  (async () => {
    try {
      for await (const ev of s.events({ signal: ac.signal })) {
        if (s !== session) break;
        try { handleEvent(s, ev); } catch { /* 1件の表示に失敗しても続ける */ }
      }
    } catch (e) {
      if (s === session && !ac.signal.aborted) emit('muse:problem', { message: `Muse Code との接続が切れました：${clip(msgOf(e), 200)}` });
    }
  })();
}

function handleEvent(s: Loose, ev: Loose): void {
  const method: string = (ev.frame && ev.frame.method) || '';
  const p = (ev.frame && ev.frame.params) || {};
  if (method.startsWith('item/')) {
    const it = ev.item;
    if (it && it.kind === 'compaction' && it.status !== 'inProgress' && compactWait) {
      const done = compactWait;
      compactWait = null;
      done(it.outcome === 'compacted' || (!it.outcome && it.status === 'completed') ? 'compacted' : String(it.outcome || it.status || 'failed'));
    }
    const v = viewItem(it);
    if (v) {
      emit('muse:item', v);
      if (museLog) history.upsert(museLog, { ...v, at: v.at || new Date().toISOString() });
    }
    return;
  }
  if (method === 'approval/resolved') {
    approvals.delete(p.approvalId);
    emit('muse:approval-closed', { id: p.approvalId, decision: p.decision || '' });
    return;
  }
  if (method === 'userInput/requested') { offerQuestions(s); return; }
  if (method === 'userInput/settled') {
    askedInputs.delete(p.userInputId);
    emit('muse:question-closed', { id: p.userInputId });
  }
}

function offerQuestions(s: Loose): void {
  for (const q of s.fold.pendingUserInputs()) {
    if (askedInputs.has(q.userInputId)) continue;
    askedInputs.add(q.userInputId);
    askedSets.set(String(q.userInputId), (q.questions || []).map((x: Loose) => ({ id: String(x.id), header: String(x.header || ''), question: String(x.question || '') })));
    emit('muse:question', {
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

export async function send({ text, mode = 'new', attachments }: { text?: string; mode?: MuseSendMode; attachments?: MuseAttachment[] } = {}): Promise<Ok & { queued?: boolean }> {
  const body = String(text || '').trim();
  if (!body && !(Array.isArray(attachments) && attachments.length)) return { ok: false, message: '送る内容がありません。' };
  const prep0 = prepareInput(body, attachments, sessionRoot || expandHome(settings().museDir || '~'));
  if ('error' in prep0) return { ok: false, message: prep0.error };
  const how: MuseSendMode = ['new', 'steer', 'queue', 'replace'].includes(mode) ? mode : 'new';
  if (activeTurn && (activeTurn as Recovering).recovering) return { ok: false, message: '送り直しの準備をしているところです。少し待ってから送ってください。' };
  if (activeTurn && how === 'new') return { ok: false, message: 'Muse Code の返事を待っているところです。' };
  if (activeTurn && how === 'steer') {
    // 割り込み：今考えている途中に、この発言を足す（Muse Code は止まらずに、足した内容も入れて考え続ける）
    try { await activeTurn.steer({ input: prep0.input, composerInput: body }); return { ok: true }; } catch (e) {
      return { ok: false, message: `割り込めませんでした（返事がちょうど終わったのかもしれません）：${clip(msgOf(e), 160)}` };
    }
  }
  let s: Loose;
  try { s = await ensureSession(); } catch (e) {
    return { ok: false, message: (e as MuseProblem).userMessage || `Muse Code で会話を始められませんでした：${clip(msgOf(e), 200)}` };
  }
  if (!museLog || !history.get(museLog)) {
    const meta = history.create('muse', { text: museImport ? museImport.title : prep0.display, sessionId: s.sessionId, root: sessionRoot, fromExternal: museImport ? `ms:${s.sessionId}` : '' });
    museLog = meta.id;
    // Muse Code 側で話した会話の続きなら、それまでのやりとりも記録に写す
    if (museImport) { for (const e of museImport.entries) history.upsert(museLog, e); museImport = null; }
    emit('muse:history', { id: meta.id, title: meta.title });
  }
  // 会話を始めたあとの開くフォルダで、ファイルの書き方（@相対パス）を決め直す
  const prep = prepareInput(body, attachments, sessionRoot);
  if ('error' in prep) return { ok: false, message: prep.error };
  return startTurn(s, prep, false, activeTurn ? (how === 'queue' ? 'queue' : how === 'replace' ? 'replace' : undefined) : undefined);
}

// 1回分のやりとりを送る。前の考えた内容の期限切れで止まったら、1回だけ要約してから送り直す
async function startTurn(s: Loose, prep: Prepared, retried: boolean, ifBusy?: 'queue' | 'replace'): Promise<Ok & { queued?: boolean }> {
  const body = prep.display;
  let t: Loose;
  // 選んだモデルに合わせてから送る（一覧から開き直した会話や、会話の途中で選び直したとき）
  try { await ensureModel(s); } catch (e) {
    return { ok: false, message: (e as MuseProblem).userMessage || `Muse Code のモデルを切り替えられませんでした：${clip(msgOf(e), 200)}` };
  }
  const effort = effortFor(settings().museModel || '', settings().museEffort || '');
  // displayText：画面と記録に出す形（画像は枚数・ファイルは名前だけ）。Muse Code には input（本文・ファイルの場所・画像）を渡す
  try { t = await s.sendUserTurn({ input: prep.input, displayText: prep.display, composerInput: body, ...(ifBusy ? { ifBusy } : {}), ...(effort ? { reasoningEffort: effort } : {}) }); } catch (e) {
    return { ok: false, message: `Muse Code に送れませんでした：${clip(msgOf(e), 200)}` };
  }
  if (ifBusy === 'queue' && activeTurn) {
    // 今の返事が終わったら送られる。終わるまでは順番待ち
    queuedTurns.push(t);
    queuedBodies.set(t, prep.text);
    emit('muse:queue', { count: queuedTurns.length });
  } else {
    // replace のときは、前のやりとりは Muse Code が止める（前の終わりの知らせは、もう今のやりとりではないので出さない）
    activeTurn = t;
  }
  t.completed.then((o: Loose) => {
    if (activeTurn !== t) {
      // 順番待ちのまま取り消されたもの
      if (o && o.kind === 'unqueued' && queuedTurns.includes(t)) { queuedTurns = queuedTurns.filter((x) => x !== t); queuedBodies.delete(t); emit('muse:queue', { count: queuedTurns.length }); }
      return;
    }
    if (o && o.kind === 'completed') {
      const p = o.params || {};
      // 選んだモデルが断られたら、1回だけ既定のモデルに戻して送り直す
      if (p.terminal === 'failed' && !retried && s === session && settings().museModel && isModelDenied(`${(p.error && p.error.message) || ''} ${p.reason || ''}`)) {
        const hold: Recovering = { recovering: true };
        activeTurn = hold;
        fallbackModel(s, prep, hold, `${(p.error && p.error.message) || ''} ${p.reason || ''}`);
        return;
      }
      if (p.terminal === 'failed' && !retried && s === session && isExpired(p.error, p.reason)) {
        const hold: Recovering = { recovering: true };
        activeTurn = hold;
        recover(s, prep, hold);
        return;
      }
      if (p.terminal === 'failed') emit('muse:done', { ok: false, message: turnErrorMessage(p.error, p.reason) });
      else if (p.terminal === 'cancelled') emit('muse:done', { ok: false, cancelled: true, message: '止めました。' });
      else emit('muse:done', { ok: true });
    } else if (o && o.kind === 'unqueued') emit('muse:done', { ok: false, cancelled: true, message: '送るのを取り消しました。' });
  }, (e: unknown) => {
    if (activeTurn !== t) return;
    if (!retried && s === session && settings().museModel && isModelDenied(msgOf(e))) {
      const hold: Recovering = { recovering: true };
      activeTurn = hold;
      fallbackModel(s, prep, hold, msgOf(e));
      return;
    }
    // 期限切れが、終わりの知らせではなくエラーとして届いたときも、同じく1回だけ要約して送り直す
    if (!retried && s === session && isExpired({ message: msgOf(e) })) {
      const hold: Recovering = { recovering: true };
      activeTurn = hold;
      recover(s, prep, hold);
      return;
    }
    emit('muse:done', { ok: false, message: isExpired({ message: msgOf(e) }) ? EXPIRED_MSG : `途中で止まりました：${clip(msgOf(e), 200)}` });
  })
    .finally(() => {
      if (activeTurn !== t) return;
      // 順番待ちがあれば、それが次のやりとり（Muse Code が続けて送る）
      const next = queuedTurns.shift();
      if (next && s === session) {
        queuedBodies.delete(next);
        activeTurn = next;
        emit('muse:queue', { count: queuedTurns.length });
        return;
      }
      activeTurn = null;
      emit('muse:idle', {});
    });
  return { ok: true, ...(ifBusy === 'queue' && queuedTurns.includes(t) ? { queued: true } : {}) };
}

// 会話を要約（compaction）してから、同じ内容を送り直す
async function recover(s: Loose, prep: Prepared, hold: Recovering): Promise<void> {
  const end = (message: string) => {
    if (activeTurn !== hold) return;
    activeTurn = null;
    emit('muse:done', { ok: false, message });
    emit('muse:idle', {});
  };
  emit('muse:notice', { message: '前の続きに使う情報の期限が切れていたので（時間がたった会話で起きます）、会話を要約してから送り直します…' });
  let outcome = 'failed';
  try {
    const waiting = new Promise<string>((resolve) => {
      compactWait = resolve;
      setTimeout(() => { if (compactWait === resolve) { compactWait = null; resolve('timedOut'); } }, 3 * 60000);
    });
    const r = await s.compact();
    if (r && r.status === 'noop') { compactWait = null; outcome = 'noop'; } else outcome = await waiting;
  } catch { compactWait = null; outcome = 'failed'; }
  if (activeTurn !== hold || s !== session) return;
  if (outcome !== 'compacted') { end(EXPIRED_MSG); return; }
  const r = await startTurn(s, prep, true);
  if (!r.ok && activeTurn === hold) end(r.message || '送り直せませんでした。');
}

// 選んだモデルが「無いか、使う権限がない」と断られたとき：そのモデルを覚えて、設定を既定のモデルに戻し、同じ内容を送り直す
async function fallbackModel(s: Loose, prep: Prepared, hold: Recovering, why: string): Promise<void> {
  const end = (message: string) => {
    if (activeTurn !== hold) return;
    activeTurn = null;
    emit('muse:done', { ok: false, message });
    emit('muse:idle', {});
  };
  const want = settings().museModel || '';
  const label = (modelRows.find((m) => m.modelId === want) || {}).displayLabel || want;
  deniedModels.add(want);
  lastDenied = { at: new Date().toISOString(), modelId: want, selection: lastSelection, error: clip(why, 300) };
  writeDiag();
  try { store?.save?.({ museModel: '' }); } catch { /* 戻せなくても送り直しは試す */ }
  modelApplied = '';
  emit('muse:modelReset', { model: want });
  emit('muse:notice', { message: `選んだモデル（${clip(label, 40)}）は、この Muse Code では呼べませんでした。既定のモデルに戻して送り直します…` });
  try { await ensureModel(s, true); } catch (e) { end((e as MuseProblem).userMessage || `既定のモデルに戻せませんでした：${clip(msgOf(e), 200)}`); return; }
  if (activeTurn !== hold || s !== session) return;
  const r = await startTurn(s, prep, true);
  if (!r.ok && activeTurn === hold) end(r.message || '送り直せませんでした。');
}

// 順番待ちを全部取り消して、その中身を返す（入力欄に戻すため）
export async function unqueue(): Promise<Ok & { restored?: string }> {
  const list = queuedTurns;
  queuedTurns = [];
  const back: string[] = [];
  for (const t of list) {
    const body = queuedBodies.get(t) || '';
    queuedBodies.delete(t);
    try {
      const r = await t.unqueue();
      if (r && r.ack && r.ack.status === 'accepted' && body) back.push(body);
    } catch { /* もう送られていた */ }
  }
  emit('muse:queue', { count: 0 });
  return { ok: true, restored: back.join('\n\n') };
}

// 止める：今の考えを、優先の窓口（turn/interrupt）で止める。まだ返事が出ていなければ、送った発言も取り下げる（retract）。
// 順番待ちも取り消す。止まった知らせが来ないときは、少し待ってから通常の窓口（turn/cancel）でも止める
export async function stop(): Promise<Ok & { restored?: string }> {
  const queued = queuedTurns.length ? await unqueue() : { ok: true, restored: '' };
  const t = activeTurn;
  if (!t) return { ok: true, restored: queued.restored };
  if ((t as Recovering).recovering) {
    activeTurn = null;
    if (compactWait) { const done = compactWait; compactWait = null; done('cancelled'); }
    emit('muse:done', { ok: false, cancelled: true, message: '止めました。' });
    emit('muse:idle', {});
    return { ok: true, restored: queued.restored };
  }
  try { await t.interrupt({ retract: true }); } catch { try { await t.cancel(); } catch { /* もう終わっている */ } }
  setTimeout(() => { if (activeTurn === t) { try { t.cancel(); } catch { /* もう終わっている */ } } }, 8000);
  return { ok: true, restored: queued.restored };
}

export function answerApproval(id: string, choiceId: string): Ok {
  const a = approvals.get(id);
  if (!a || a.gen !== gen || !session) return { ok: false, message: 'この確認はもう終わっています。' };
  approvals.delete(id);
  a.resolve({ choiceId: String(choiceId) });
  return { ok: true };
}

export async function answerQuestion(id: string, answers: QuestionAnswer[]): Promise<Ok> {
  if (!session) return { ok: false, message: '会話が終わっています。' };
  const clean = (Array.isArray(answers) ? answers : []).map((a): QuestionAnswer => {
    const out: QuestionAnswer = { questionId: String(a && a.questionId) };
    if (a && a.selectedLabel) out.selectedLabel = String(a.selectedLabel);
    if (a && Array.isArray(a.selectedLabels)) out.selectedLabels = a.selectedLabels.map(String);
    if (a && a.freeText) out.freeText = String(a.freeText);
    if (a && a.note) out.note = String(a.note);
    return out;
  });
  try {
    await session.answerUserInput(String(id), clean);
    // 何を選んだか・何と書いたかを、会話の記録に残す（開き直したときも見えるように）
    const lines = answerLines(askedSets.get(String(id)) || [], clean);
    if (museLog && lines.length) history.upsert(museLog, { id: `answer:${id}`, role: 'user', text: answerText(lines), at: new Date().toISOString() });
    askedSets.delete(String(id));
    return { ok: true };
  } catch (e) {
    return { ok: false, message: `答えを送れませんでした：${clip(msgOf(e), 200)}` };
  }
}

function dropLocal(): void {
  if (eventsAbort) { eventsAbort.abort(); eventsAbort = null; }
  session = null;
  sessionRoot = '';
  sessionResumed = false;
  modelApplied = '';
  museLog = null;
  museImport = null;
  activeTurn = null;
  queuedTurns = [];
  queuedBodies.clear();
  if (compactWait) { const done = compactWait; compactWait = null; done('cancelled'); }
  gen += 1;
  approvals.clear();
  askedInputs.clear();
  askedSets.clear();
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
async function dropSession(): Promise<void> {
  const s = session;
  const t = activeTurn;
  dropLocal();
  if (t) { try { await t.interrupt(); } catch { /* もう終わっている */ } }
  if (s) {
    const sid = String(s.sessionId || '');
    markLeaving(sid);
    try { await s.leave(); } catch { leftDone(sid); /* 対応していない版など */ }
  }
}
export async function newChat(): Promise<Ok> { await dropSession(); return { ok: true }; }

// ---------- Muse Code 側の会話（端末などで話したもの）を一覧に出す ----------
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export async function externalSessions(): Promise<ExternalList> {
  let r: Loose;
  try {
    const c = client || await startHost();
    r = await c.listSessions({ limit: 100 });
  } catch (e) {
    return { ok: false, message: (e as MuseProblem)?.userMessage || `Muse Code の会話を読めませんでした：${clip(msgOf(e), 200)}`, items: [] };
  }
  const known = new Set(history.list('muse').map((m) => m.sessionId).filter(Boolean));
  if (session) known.add(session.sessionId);
  const items: ExternalList['items'] = [];
  for (const x of (r && Array.isArray(r.sessions) ? r.sessions : []) as Loose[]) {
    if (!x || !SID_RE.test(String(x.sessionId || '')) || known.has(x.sessionId)) continue;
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
async function resumeInto(sessionId: string, withItems: boolean): Promise<Loose> {
  await dropSession();
  const c = client || await startHost();
  // 手放している途中なら、手放し終わるのを待ってから開く。それでも「手放している途中」と断られたら、少し待って開き直す
  await waitLeft(sessionId);
  const g = ++gen;
  const open = () => c.resumeSession({
    sessionId,
    excludeItems: !withItems,
    ...(withItems ? { history: 'inline' } : {}),
    onApproval: approvalHandler(g),
    onApprovalError: () => { if (g === gen) emit('muse:problem', { message: '許可の返事を Muse Code に送れませんでした。' }); },
  });
  let s: Loose = null;
  for (let i = 0; ; i++) {
    try { s = await open(); break; } catch (e) {
      if (i >= 4 || !isLeaveBusy(msgOf(e)) || g !== gen) throw e;
      await new Promise((r) => setTimeout(r, 600 * (i + 1)));
    }
  }
  if (g !== gen) throw problem('busy', '別の会話を開いている途中でした。もう一度選んでください。');
  session = s;
  sessionResumed = true;
  pump(s);
  offerQuestions(s);
  return s;
}

async function openExternal(sessionId: string): Promise<OpenResult> {
  const title = history.externalTitle(`ms:${sessionId}`) || museInfo.get(sessionId) || '無題の会話';
  let s: Loose;
  try { s = await resumeInto(sessionId, true); } catch (e) {
    const pe = e as MuseProblem;
    return { ok: false, message: `Muse Code の会話を開けませんでした：${clip((pe && (pe.userMessage || pe.message)) || '不明', 150)}` };
  }
  const h = s.opening && s.opening.result && s.opening.result.history;
  const entries: ConvEntry[] = [];
  for (const it of (h && Array.isArray(h.items) ? h.items : []) as Loose[]) {
    const v = viewItem(it);
    if (v) entries.push({ ...v, at: v.at || '' });
  }
  sessionRoot = '';
  museImport = { title, entries };
  const createdAt = String((s.opening && s.opening.result && s.opening.result.session && s.opening.result.session.createdAt) || '');
  const log: ConvLog = { id: `ms:${sessionId}`, kind: 'muse', source: 'muse', title, entries, sessionId, root: '', createdAt, updatedAt: createdAt };
  const note = h && h.mode !== 'inline'
    ? 'Muse Code 側で話した会話です。長い会話なので、前の発言はここには出せません。続きは話せます。'
    : 'Muse Code 側（端末など）で話した会話です。続きを送ると、しごと机の一覧にも残ります。';
  return { ok: true, log, readonly: false, note };
}

// 一覧から選んだ会話を開く。Muse Code の会話（session）を開き直して、続きから話せるようにする
export async function openConversation(id: string): Promise<OpenResult> {
  if (activeTurn) return { ok: false, message: 'Muse Code の返事の途中です。止めてから開いてください。' };
  if (String(id).startsWith('ms:')) {
    const sid = String(id).slice(3);
    if (!SID_RE.test(sid)) return { ok: false, message: 'この会話は見つかりません。' };
    return openExternal(sid);
  }
  const log = history.get(id);
  if (!log || log.kind !== 'muse') return { ok: false, message: 'この会話は見つかりません。' };
  if (!log.sessionId) return { ok: true, log, readonly: true, note: 'この会話は続きから話せません（Muse Code の記録がありません）。' };
  // いま開いている会話をもう一度選んだときは、手放さずにそのまま使う（手放してすぐ開き直すと断られる）
  if (session && session.sessionId === log.sessionId) { museLog = log.id; return { ok: true, log, readonly: false }; }
  try {
    await resumeInto(log.sessionId, false); // 表示はこちらの記録を使う
    sessionRoot = log.root || '';
    museLog = log.id;
    return { ok: true, log, readonly: false };
  } catch (e) {
    const pe = e as MuseProblem;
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
    const c = client || await startHost();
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
export async function models(): Promise<MuseModelList> {
  try {
    const c = client || await startHost();
    const r = await c.listModels(session ? { sessionId: session.sessionId } : {});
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
async function ensureModel(s: Loose, force = false): Promise<void> {
  const want = settings().museModel || '';
  // 考える深さを選んでいるときは、そのモデルで選べるかを確かめるために一覧を読んでおく
  if (client && !want && !force && settings().museEffort && !modelRows.length) {
    try { keepCatalog(await client.listModels({ sessionId: s.sessionId })); } catch { /* 読めなければ深さは付けない */ }
  }
  if (!client || (!want && !force)) return;
  const key = `${s.sessionId}|${want}`;
  if (!force && modelApplied === key) return;
  keepCatalog(await client.listModels({ sessionId: s.sessionId }));
  const target = want ? modelRows.find((m) => m.modelId === want) : modelRows.find((m) => m.isDefault);
  if (!target) {
    if (want) throw problem('model', `選んだモデル（${want}）が、今の Muse Code の一覧にありません。モデルを選び直してください。`);
    return;
  }
  // 同じモデルでも、前に接続先なしで選んでいたことがあるので、毎回選び直す（呼ぶだけで利用枠は使わない）
  lastSelection = selectionOf(target, catalog);
  await s.setModel(lastSelection);
  modelApplied = key;
  writeDiag();
}

// 設定でモデルを選び直したとき：返事を待っていなければ、今の会話にもすぐ合わせる（既定に戻したときは既定のモデルに）
export async function applyModel(): Promise<Ok> {
  modelApplied = '';
  if (!session || activeTurn) return { ok: true };
  try { await ensureModel(session, true); return { ok: true }; } catch (e) {
    return { ok: false, message: (e as MuseProblem).userMessage || `Muse Code のモデルを切り替えられませんでした：${clip(msgOf(e), 200)}` };
  }
}

export async function shutdown(): Promise<void> {
  const c = client;
  client = null;
  dropLocal();
  if (c) { try { await Promise.race([c.close(), new Promise((r) => setTimeout(r, 3000))]); } catch { /* 終了済み */ } }
}

// 試験用
export const _test = { toModel, effortFor: (rows: Loose[], id: string, effort: string) => { modelRows = rows; return effortFor(id, effort); }, isExpired, shapeUsage, firstWord, viewItem, toolLabel, toolDetail, choiceLabel, approvalTitle, approvalDetail, approvalView, turnErrorMessage, startProblem, exitMessage, SDK_VERSION };
