'use strict';
// Muse Code を「会話」の形で使う。Muse Code の SDK（@muse-code/sdk）で `muse serve` を起動し、
// 発言・ツールの実行・許可の確認・質問を画面に送る。端末で使う Muse Code（terms.js）とは別に動く。
// ファイルの変更やコマンドの実行などの許可は、こちらで勝手に出さず、毎回画面で聞く。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const history = require('./history');

// package.json の @muse-code/sdk と揃える。SDK は Muse Code 本体と同じ版どうしで使う前提
const SDK_VERSION = '1.4.25';
const CLIENT_NAME = 'shigoto_tsukue';

let emit = () => {};
let store = null;
let expandHome = (p) => p;
let appVersion = '0.0.0';

let sdkLoad = null;
let client = null;      // muse serve につないだ MuseClient
let session = null;     // 今の会話
let sessionRoot = '';
let eventsAbort = null;
let opening = null;     // 起動中の Promise（二重に起動しないため）
let activeTurn = null;
let gen = 0;            // 会話を開き直すたびに増やす（古い会話の許可の確認に答えないため）
let sessionResumed = false;
let museLog = null;     // 今の会話の記録の id（history.js）
let lastUsage = null;   // 最後に届いた使用状況
let museImport = null;  // Muse Code 側の会話を開いたとき、続きを送ったら記録に写す中身 { title, entries }
const museInfo = new Map(); // sessionId -> title（一覧に出した Muse Code 側の会話）
const approvals = new Map(); // approvalId -> { resolve, gen }
const askedInputs = new Set();

function init(send, settingsStore, helpers = {}) {
  emit = send;
  store = settingsStore;
  if (helpers.expandHome) expandHome = helpers.expandHome;
  if (helpers.appVersion) appVersion = helpers.appVersion;
}

function problem(code, message) { const e = new Error(message); e.code = code; e.userMessage = message; return e; }
const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? `${t.slice(0, n)}…` : t; };
const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const minor = (v) => String(v || '').split('.').slice(0, 2).join('.');

// 「起動コマンド」の最初の語（muse や /path/to/muse）を取り出す
function firstWord(cmd) {
  const m = String(cmd || '').trim().match(/^(?:'([^']*)'|"([^"]*)"|(\S+))/);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
}

// Finder から開いたしごと机は PATH が短いので、ふだんのターミナルと同じ設定で muse の場所と PATH を調べる
function lookupInLoginShell(name) {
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

function loadSdk() {
  if (!sdkLoad) sdkLoad = import('@muse-code/sdk').catch((e) => { sdkLoad = null; throw e; });
  return sdkLoad;
}

function stderrLine(tail) {
  const lines = (tail || []).join('\n').split('\n').map((s) => s.trim()).filter(Boolean);
  return lines.length ? clip(lines[lines.length - 1], 200) : '';
}

// 起動に失敗したときの理由を、画面に出す日本語にする
function startProblem(e) {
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

function exitMessage(x) {
  if (!x || x.kind === 'cleanShutdown') return 'Muse Code を終了しました。次に送るとき、もう一度起動します。';
  const tail = stderrLine(x.stderrTail);
  return `Muse Code が止まりました${tail ? `（${tail}）` : ''}。次に送るとき、もう一度起動します。`;
}

async function startHost() {
  let mod;
  try { mod = await loadSdk(); } catch {
    throw problem('noSdk', 'Muse Code の部品（@muse-code/sdk）が入っていません。しごと机のフォルダで npm install を実行してから、開き直してください。');
  }
  const settings = store.get();
  const name = firstWord(settings.museCmd || 'muse') || 'muse';
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  let bin = '';
  if (name.includes('/')) bin = expandHome(name);
  else {
    const found = await lookupInLoginShell(name);
    if (found.path) env.PATH = found.path;
    bin = found.bin;
  }
  if (!bin || !fs.existsSync(bin)) throw problem('noMuse', `「${name}」が見つかりません。Muse Code が入っているか、設定の「起動コマンド」を確かめてください。`);
  let c;
  try {
    c = await mod.MuseClient.spawn({ museBin: bin, args: ['serve'], cwd: os.homedir(), env, clientInfo: { name: CLIENT_NAME, version: appVersion } });
  } catch (e) { throw startProblem(e); }
  client = c;
  try { c.onNotification((n) => { if (n && n.method === 'usage/changed' && n.params) lastUsage = n.params; }); } catch { /* 古い版 */ }
  const info = c.initializeResult && c.initializeResult.serverInfo;
  const ver = (info && info.version) || '';
  emit('muse:host', { version: ver, sdk: SDK_VERSION, mismatch: !!ver && minor(ver) !== minor(SDK_VERSION) });
  c.exit.then((x) => {
    if (client !== c) return;
    client = null;
    dropLocal();
    emit('muse:ended', { message: exitMessage(x) });
  }, () => {});
  return c;
}

async function ensureSession() {
  const settings = store.get();
  const root = path.resolve(expandHome(settings.museDir || '~'));
  if (!fs.existsSync(root)) throw problem('noDir', `Muse Code で開くフォルダが見つかりません：${root}`);
  // 一覧から開き直した会話は、その会話のフォルダのまま続ける
  if (session && (sessionResumed || sessionRoot === root)) return session;
  if (opening) return opening;
  opening = (async () => {
    if (session) await dropSession();
    const c = client || await startHost();
    let s;
    try { s = await c.startSession({ workspaceRoot: root }); } catch (e) {
      throw problem('session', `Muse Code で会話を始められませんでした：${clip(e && e.message, 200)}`);
    }
    const g = ++gen;
    s.onApproval(approvalHandler(g));
    s.onApprovalError(() => { if (g === gen) emit('muse:problem', { message: '許可の返事を Muse Code に送れませんでした。' }); });
    session = s;
    sessionRoot = root;
    sessionResumed = false;
    pump(s);
    return s;
  })().finally(() => { opening = null; });
  return opening;
}

// ---------- 画面に送る形 ----------
function toolLabel(it) {
  const d = it.displayLabel;
  if (d) return (it.status === 'inProgress' ? d.active : it.status === 'completed' ? d.done : d.neutral) || it.tool || 'ツール';
  if (it.bashTitle) return it.bashTitle;
  return it.tool || 'ツール';
}
function toolDetail(it) {
  let a = null;
  try { a = it.args ? JSON.parse(it.args) : null; } catch { a = null; }
  if (a && typeof a === 'object') {
    for (const k of ['command', 'cmd', 'path', 'file_path', 'filePath', 'pattern', 'query', 'url']) {
      if (typeof a[k] === 'string' && a[k]) return clip(a[k].replace(/\s+/g, ' '), 160);
      if (Array.isArray(a[k]) && a[k].length) return clip(a[k].join(' '), 160);
    }
  }
  return it.statusLine ? clip(it.statusLine, 160) : '';
}
function viewItem(it) {
  if (!it || !it.itemId) return null;
  const base = { id: it.itemId, status: it.status || '', at: it.recordedAt || '' };
  switch (it.kind) {
    case 'userMessage':
      return { ...base, role: 'user', text: it.displayText || it.text || '', retracted: !!it.retracted };
    case 'agentMessage':
      return { ...base, role: 'muse', text: it.text || '', sub: it.messagePhase === 'commentary', cutOff: !!it.cutOff };
    case 'toolCall':
      return { ...base, role: 'tool', label: toolLabel(it), detail: toolDetail(it), reason: it.failureReason ? clip(it.failureReason, 200) : '' };
    case 'userShell':
      return { ...base, role: 'tool', label: 'シェル', detail: clip(it.commandText, 160), reason: '' };
    case 'subagent':
      return { ...base, role: 'tool', label: `サブエージェント${it.role ? `（${it.role}）` : ''}`, detail: clip(it.objective, 160), reason: it.failureReason ? clip(it.failureReason, 200) : '' };
    case 'compaction':
      return it.status === 'inProgress' ? null : { ...base, role: 'notice', text: '会話が長くなったので、前半を要約しました。' };
    case 'systemNotice': {
      const t = it.text || it.fallbackText;
      return t ? { ...base, role: 'notice', text: clip(t, 300) } : null;
    }
    default:
      return null; // 考えている途中の中身（reasoning）や内部の記録は出さない
  }
}

function choiceLabel(c) {
  const d = String(c.decision || '');
  if (d === 'approved') return c.scope === 'session' ? 'この会話の間は許可' : c.scope === 'localPersistent' ? '今後も許可（保存）' : '今回だけ許可';
  if (d === 'approvedForSession') return 'この会話の間は許可';
  if (d === 'approvedPolicyAmendment') return '今後も許可（保存）';
  if (d === 'denied') return '許可しない';
  if (d === 'deniedPolicyAmendment') return '今後も許可しない（保存）';
  if (d === 'abort') return '止める';
  return c.label || c.choiceId || '選ぶ';
}
function approvalTitle(req) {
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
function approvalDetail(req) {
  const s = req.subject || {};
  if (s.kind === 'shell' && s.command) return clip(s.command, 2000);
  if (s.kind === 'fileAccess' && s.path) return clip(s.path, 500);
  if (s.kind === 'network' && s.host) return `${s.protocol ? `${s.protocol}://` : ''}${s.host}${s.port ? `:${s.port}` : ''}`;
  if (s.kind === 'unixSocket' && s.path) return clip(s.path, 500);
  if (s.kind === 'process' && s.target) return clip(s.target, 500);
  return clip(req.rawArgs, 1200);
}
function approvalView(req) {
  return {
    id: req.approvalId,
    itemId: req.itemId || '',
    title: approvalTitle(req),
    detail: approvalDetail(req),
    reason: req.reviewerReason || '',
    protectedWrite: !!req.protectedWrite,
    choices: (req.availableChoices || []).map((c) => ({
      id: c.choiceId, label: choiceLabel(c), raw: c.label || '', approve: /^approved/.test(String(c.decision || '')), preview: c.rulePreview || '',
    })),
  };
}
function approvalHandler(g) {
  // 許可は画面で選んでもらうまで待つ（自動では出さない）
  return (req) => new Promise((resolve) => {
    approvals.set(req.approvalId, { resolve, gen: g });
    emit('muse:approval', approvalView(req));
  });
}

function turnErrorMessage(err, reason) {
  if (!err) return reason ? `途中で止まりました（${clip(reason, 200)}）。` : '途中で止まりました。';
  if (err.kind === 'authRequired') return 'Muse Code にログインしていません。上の「端末」に切り替えて Muse Code を起動し、ログインしてから送り直してください。';
  if (err.kind === 'stepLimit') return '手順が長くなりすぎたので止まりました。続けるなら「続けて」と送ってください。';
  if (err.quota) return 'Muse Code の利用上限に達しました。時間をおいて送ってください。';
  return `途中で止まりました：${clip(err.message, 300)}`;
}

// ---------- 会話の流れ ----------
function pump(s) {
  const ac = new AbortController();
  eventsAbort = ac;
  (async () => {
    try {
      for await (const ev of s.events({ signal: ac.signal })) {
        if (s !== session) break;
        try { handleEvent(s, ev); } catch { /* 1件の表示に失敗しても続ける */ }
      }
    } catch (e) {
      if (s === session && !ac.signal.aborted) emit('muse:problem', { message: `Muse Code との接続が切れました：${clip(e && e.message, 200)}` });
    }
  })();
}

function handleEvent(s, ev) {
  const method = (ev.frame && ev.frame.method) || '';
  const p = (ev.frame && ev.frame.params) || {};
  if (method.startsWith('item/')) {
    const v = viewItem(ev.item);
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

function offerQuestions(s) {
  for (const q of s.fold.pendingUserInputs()) {
    if (askedInputs.has(q.userInputId)) continue;
    askedInputs.add(q.userInputId);
    emit('muse:question', {
      id: q.userInputId,
      questions: (q.questions || []).map((x) => ({
        id: x.id,
        header: x.header || '',
        question: x.question || '',
        mode: (x.selection && x.selection.mode) === 'multiple' ? 'multiple' : 'single',
        options: (x.options || []).map((o) => ({ label: o.label, description: o.description || '' })),
      })),
    });
  }
}

async function send({ text } = {}) {
  const body = String(text || '').trim();
  if (!body) return { ok: false, message: '送る内容がありません。' };
  if (activeTurn) return { ok: false, message: 'Muse Code の返事を待っているところです。' };
  let s;
  try { s = await ensureSession(); } catch (e) {
    return { ok: false, message: e.userMessage || `Muse Code で会話を始められませんでした：${clip(e && e.message, 200)}` };
  }
  if (!museLog || !history.get(museLog)) {
    const meta = history.create('muse', { text: museImport ? museImport.title : body, sessionId: s.sessionId, root: sessionRoot });
    museLog = meta.id;
    // Muse Code 側で話した会話の続きなら、それまでのやりとりも記録に写す
    if (museImport) { for (const e of museImport.entries) history.upsert(museLog, e); museImport = null; }
    emit('muse:history', { id: meta.id, title: meta.title });
  }
  let t;
  try { t = await s.sendUserTurn({ input: [{ type: 'text', text: body }] }); } catch (e) {
    return { ok: false, message: `Muse Code に送れませんでした：${clip(e && e.message, 200)}` };
  }
  activeTurn = t;
  t.completed.then((o) => {
    if (activeTurn !== t) return;
    if (o && o.kind === 'completed') {
      const p = o.params || {};
      if (p.terminal === 'failed') emit('muse:done', { ok: false, message: turnErrorMessage(p.error, p.reason) });
      else if (p.terminal === 'cancelled') emit('muse:done', { ok: false, cancelled: true, message: '止めました。' });
      else emit('muse:done', { ok: true });
    } else if (o && o.kind === 'unqueued') emit('muse:done', { ok: false, cancelled: true, message: '送るのを取り消しました。' });
  }, (e) => { if (activeTurn === t) emit('muse:done', { ok: false, message: `途中で止まりました：${clip(e && e.message, 200)}` }); })
    .finally(() => { if (activeTurn === t) { activeTurn = null; emit('muse:idle', {}); } });
  return { ok: true };
}

async function stop() {
  const t = activeTurn;
  if (!t) return { ok: true };
  try { await t.interrupt(); } catch { try { await t.cancel(); } catch { /* もう終わっている */ } }
  return { ok: true };
}

function answerApproval(id, choiceId) {
  const a = approvals.get(id);
  if (!a || a.gen !== gen || !session) return { ok: false, message: 'この確認はもう終わっています。' };
  approvals.delete(id);
  a.resolve({ choiceId: String(choiceId) });
  return { ok: true };
}

async function answerQuestion(id, answers) {
  if (!session) return { ok: false, message: '会話が終わっています。' };
  const clean = (Array.isArray(answers) ? answers : []).map((a) => {
    const out = { questionId: String(a && a.questionId) };
    if (a && a.selectedLabel) out.selectedLabel = String(a.selectedLabel);
    if (a && Array.isArray(a.selectedLabels)) out.selectedLabels = a.selectedLabels.map(String);
    if (a && a.freeText) out.freeText = String(a.freeText);
    if (a && a.note) out.note = String(a.note);
    return out;
  });
  try { await session.answerUserInput(String(id), clean); return { ok: true }; } catch (e) {
    return { ok: false, message: `答えを送れませんでした：${clip(e && e.message, 200)}` };
  }
}

function dropLocal() {
  if (eventsAbort) { eventsAbort.abort(); eventsAbort = null; }
  session = null;
  sessionRoot = '';
  sessionResumed = false;
  museLog = null;
  museImport = null;
  activeTurn = null;
  gen += 1;
  approvals.clear();
  askedInputs.clear();
}
async function dropSession() {
  const s = session;
  const t = activeTurn;
  dropLocal();
  if (t) { try { await t.interrupt(); } catch { /* もう終わっている */ } }
  if (s) { try { await s.leave(); } catch { /* 対応していない版など */ } }
}
async function newChat() { await dropSession(); return { ok: true }; }

// ---------- Muse Code 側の会話（端末などで話したもの）を一覧に出す ----------
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function externalSessions() {
  let r;
  try {
    const c = client || await startHost();
    r = await c.listSessions({ limit: 100 });
  } catch (e) {
    return { ok: false, message: (e && e.userMessage) || `Muse Code の会話を読めませんでした：${clip(e && e.message, 200)}`, items: [] };
  }
  const known = new Set(history.list('muse').map((m) => m.sessionId).filter(Boolean));
  if (session) known.add(session.sessionId);
  const items = [];
  for (const x of (r && Array.isArray(r.sessions) ? r.sessions : [])) {
    if (!x || !SID_RE.test(String(x.sessionId || '')) || known.has(x.sessionId)) continue;
    if (x.kind && x.kind !== 'root') continue; // サブエージェントの会話は出さない
    if (!x.turnCount && !x.firstUserPrompt) continue; // 何も話していない会話は出さない
    const title = history.titleFrom(x.name || x.generatedName || x.title || x.firstUserPrompt);
    museInfo.set(x.sessionId, title);
    items.push({ id: `ms:${x.sessionId}`, kind: 'muse', source: 'muse', title, updatedAt: x.lastActivityAt || x.updatedAt || x.createdAt || new Date().toISOString(), sessionId: x.sessionId, root: '' });
  }
  return { ok: true, items };
}

// Muse Code の会話を開き直す（excludeItems=false なら、Muse Code 側の発言も受け取る）
async function resumeInto(sessionId, withItems) {
  await dropSession();
  const c = client || await startHost();
  const g = ++gen;
  const s = await c.resumeSession({
    sessionId,
    excludeItems: !withItems,
    ...(withItems ? { history: 'inline' } : {}),
    onApproval: approvalHandler(g),
    onApprovalError: () => { if (g === gen) emit('muse:problem', { message: '許可の返事を Muse Code に送れませんでした。' }); },
  });
  if (g !== gen) throw problem('busy', '別の会話を開いている途中でした。もう一度選んでください。');
  session = s;
  sessionResumed = true;
  pump(s);
  offerQuestions(s);
  return s;
}

async function openExternal(sessionId) {
  const title = museInfo.get(sessionId) || '無題の会話';
  let s;
  try { s = await resumeInto(sessionId, true); } catch (e) {
    return { ok: false, message: `Muse Code の会話を開けませんでした：${clip((e && (e.userMessage || e.message)) || '不明', 150)}` };
  }
  const h = s.opening && s.opening.result && s.opening.result.history;
  const entries = [];
  for (const it of (h && Array.isArray(h.items) ? h.items : [])) {
    const v = viewItem(it);
    if (v) entries.push({ ...v, at: v.at || '' });
  }
  sessionRoot = '';
  museImport = { title, entries };
  const log = { id: `ms:${sessionId}`, kind: 'muse', source: 'muse', title, entries, sessionId, root: '', createdAt: (s.opening && s.opening.result && s.opening.result.session && s.opening.result.session.createdAt) || '' };
  const note = h && h.mode !== 'inline'
    ? 'Muse Code 側で話した会話です。長い会話なので、前の発言はここには出せません。続きは話せます。'
    : 'Muse Code 側（端末など）で話した会話です。続きを送ると、しごと机の一覧にも残ります。';
  return { ok: true, log, readonly: false, note };
}

// 一覧から選んだ会話を開く。Muse Code の会話（session）を開き直して、続きから話せるようにする
async function openConversation(id) {
  if (activeTurn) return { ok: false, message: 'Muse Code の返事の途中です。止めてから開いてください。' };
  if (String(id).startsWith('ms:')) {
    const sid = String(id).slice(3);
    if (!SID_RE.test(sid)) return { ok: false, message: 'この会話は見つかりません。' };
    return openExternal(sid);
  }
  const log = history.get(id);
  if (!log || log.kind !== 'muse') return { ok: false, message: 'この会話は見つかりません。' };
  if (!log.sessionId) return { ok: true, log, readonly: true, note: 'この会話は続きから話せません（Muse Code の記録がありません）。' };
  try {
    await resumeInto(log.sessionId, false); // 表示はこちらの記録を使う
    sessionRoot = log.root || '';
    museLog = log.id;
    return { ok: true, log, readonly: false };
  } catch (e) {
    return { ok: true, log, readonly: true, note: `Muse Code で続きを開けませんでした（${clip((e && (e.userMessage || e.message)) || '不明', 150)}）。記録の表示だけしています。` };
  }
}

// 使用状況：Muse Code に最後に届いた利用枠（今の枠と1週間の枠）
function shapeUsage(u) {
  const w = (u && u.window) || {};
  const wk = (u && u.weekly) || {};
  const mins = Number(w.windowDurationMins) || 0;
  const label = mins ? (mins % 60 === 0 ? `${mins / 60}時間ごとの枠` : `${mins}分ごとの枠`) : '今の枠';
  const rows = [];
  if (w.usedPercent != null || w.resetsAtMs) rows.push({ label, percent: w.usedPercent == null ? null : Number(w.usedPercent), resetsAt: w.resetsAtMs || null });
  if (wk.usedPercent != null || wk.resetsAtMs) rows.push({ label: '1週間の枠', percent: wk.usedPercent == null ? null : Number(wk.usedPercent), resetsAt: wk.resetsAtMs || null });
  return { plan: (u && u.tier) || '', observedAt: (u && u.observedAtMs) || null, rows };
}
async function usage() {
  try {
    const c = client || await startHost();
    const r = await c.readUsage();
    if (r && r.usage) lastUsage = r.usage;
  } catch (e) {
    if (!lastUsage) return { ok: false, at: Date.now(), message: (e && e.userMessage) || `使用状況を取れませんでした：${clip(e && e.message, 200)}` };
  }
  if (!lastUsage) return { ok: false, info: true, at: Date.now(), message: 'まだ使用状況が届いていません。Muse Code に一度送ると、そのときの状況が出ます。' };
  return { ok: true, at: Date.now(), ...shapeUsage(lastUsage) };
}
async function shutdown() {
  const c = client;
  client = null;
  dropLocal();
  if (c) { try { await Promise.race([c.close(), new Promise((r) => setTimeout(r, 3000))]); } catch { /* 終了済み */ } }
}

module.exports = {
  init, send, stop, newChat, openConversation, externalSessions, usage, answerApproval, answerQuestion, shutdown,
  _test: { shapeUsage, firstWord, viewItem, toolLabel, toolDetail, choiceLabel, approvalTitle, approvalDetail, approvalView, turnErrorMessage, startProblem, exitMessage, SDK_VERSION },
};
