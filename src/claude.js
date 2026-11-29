'use strict';
// Claude 欄。Claude Agent SDK を、このMacでログイン済みの Claude アカウントで動かす。
// API キーは使わない（環境変数にあっても外す）。アカウントごとに CLAUDE_CONFIG_DIR を分けて切り替える。
const fs = require('fs');
const os = require('os');
const path = require('path');

let emit = () => {};
let store = null;
let sdk = null;
let current = null;            // { abort, profileId }
const sessions = new Map();    // profileId -> session_id（会話の続き）
const pending = new Map();     // 許可待ち id -> 回答関数

// Claude が確認なしで使ってよいもの（読むだけ・調べるだけ）。それ以外は画面で許可を聞く。
const AUTO_ALLOW = ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'TodoWrite'];
const APPEND = [
  'このセッションは、ユーザーの Mac のデスクトップアプリ「しごと机」のチャット欄から使われています。',
  '日本語で、丁寧だけど堅苦しくない口調で、要点から短めに答えてください。',
  'ファイルの変更やコマンドの実行は、頼まれたときか、答えに本当に必要なときだけにしてください。',
].join('\n');

function init(send, settingsStore) { emit = send; store = settingsStore; }

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

// SDK に同梱されている Claude Code 本体の場所。.app にしたときは asar の外（unpacked）を指す。
function binPath() {
  const pkg = `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}`;
  try {
    const dir = path.dirname(require.resolve(`${pkg}/package.json`));
    const p = path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    return fs.existsSync(p) ? p : '';
  } catch {
    return '';
  }
}

async function loadSdk() {
  if (!sdk) sdk = await import('@anthropic-ai/claude-agent-sdk');
  return sdk;
}

function envFor(profile) {
  const env = { ...process.env };
  // アカウントのログインで動かすため、API キーやトークンの環境変数は渡さない
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'ELECTRON_RUN_AS_NODE']) delete env[k];
  if (profile && profile.configDir) env.CLAUDE_CONFIG_DIR = expandHome(profile.configDir);
  else delete env.CLAUDE_CONFIG_DIR;
  return env;
}

function summarize(tool, input) {
  const i = input || {};
  if (tool === 'Bash') return String(i.command || '');
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(tool)) return String(i.file_path || i.notebook_path || '');
  let s = '';
  try { s = JSON.stringify(i); } catch { s = ''; }
  return s.length > 400 ? s.slice(0, 400) + '…' : s;
}

function askPermission(toolName, input, opts) {
  return new Promise((resolve) => {
    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const answer = (allow) => {
      if (!pending.has(id)) return;
      pending.delete(id);
      emit('claude:permission-closed', { id });
      resolve(allow
        ? { behavior: 'allow', updatedInput: input }
        : { behavior: 'deny', message: 'ユーザーがこの操作を許可しませんでした。' });
    };
    pending.set(id, answer);
    if (opts && opts.signal) opts.signal.addEventListener('abort', () => answer(false), { once: true });
    emit('claude:permission', { id, tool: toolName, detail: summarize(toolName, input) });
  });
}

function answerPermission(id, allow) {
  const fn = pending.get(id);
  if (fn) fn(!!allow);
  return { ok: !!fn };
}

function send({ text, context } = {}) {
  const q = String(text || '').trim();
  if (!q) return { ok: false, message: '空の質問は送れません。' };
  if (current) return { ok: false, message: 'まだ返事の途中です。止めてから送ってください。' };

  const settings = store.get();
  const profile = store.activeProfile();
  const cwd = expandHome(settings.claudeDir || '~/しごと机');
  try { fs.mkdirSync(cwd, { recursive: true }); } catch (e) { return { ok: false, message: `作業フォルダを作れませんでした：${e.message}` }; }

  const abort = new AbortController();
  current = { abort, profileId: profile.id };
  const prompt = context ? `${context}\n\n---\n${q}` : q;
  let stderrTail = '';
  const options = {
    cwd,
    env: envFor(profile),
    abortController: abort,
    includePartialMessages: true,
    resume: sessions.get(profile.id) || undefined,
    systemPrompt: { type: 'preset', preset: 'claude_code', append: APPEND },
    allowedTools: AUTO_ALLOW,
    canUseTool: (toolName, input, opts) => askPermission(toolName, input, opts),
    stderr: (d) => { stderrTail = (stderrTail + d).slice(-4000); },
  };
  const bin = binPath();
  if (bin) options.pathToClaudeCodeExecutable = bin;

  (async () => {
    let streamed = false;
    try {
      const { query } = await loadSdk();
      const qy = query({ prompt, options });
      qy.accountInfo().then((info) => {
        emit('claude:account', {
          profileId: profile.id,
          email: (info && info.email) || '',
          organization: (info && info.organization) || '',
          plan: (info && info.subscriptionType) || '',
        });
      }).catch(() => {});
      for await (const m of qy) {
        if (m.type === 'system' && m.subtype === 'init' && m.session_id) {
          sessions.set(profile.id, m.session_id);
        } else if (m.type === 'stream_event') {
          if (m.parent_tool_use_id) continue;
          streamed = true;
          const ev = m.event || {};
          if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') emit('claude:delta', { text: ev.delta.text });
          else if (ev.type === 'content_block_start' && ev.content_block && ev.content_block.type === 'tool_use') emit('claude:tool', { name: ev.content_block.name });
        } else if (m.type === 'assistant') {
          if (m.parent_tool_use_id) continue;
          if (m.error) emit('claude:problem', { code: m.error });
          if (!streamed && m.message && Array.isArray(m.message.content)) {
            // 途中経過が来ない場合は、まとまった返事をそのまま渡す
            for (const b of m.message.content) {
              if (b.type === 'text' && b.text) emit('claude:delta', { text: b.text });
              if (b.type === 'tool_use') emit('claude:tool', { name: b.name });
            }
          }
        } else if (m.type === 'result') {
          if (m.session_id) sessions.set(profile.id, m.session_id);
          emit('claude:done', {
            ok: !m.is_error && m.subtype === 'success',
            subtype: m.subtype,
            errors: Array.isArray(m.errors) ? m.errors.slice(0, 3) : [],
          });
        }
      }
    } catch (e) {
      emit('claude:problem', {
        code: abort.signal.aborted ? 'cancelled' : 'exception',
        message: String((e && e.message) || e).slice(0, 500),
        stderr: stderrTail.slice(-800),
      });
    } finally {
      for (const fn of pending.values()) fn(false);
      current = null;
      emit('claude:idle', {});
    }
  })();
  return { ok: true };
}

function stop() {
  if (current) current.abort.abort();
  for (const fn of pending.values()) fn(false);
  return { ok: true };
}

function newChat() {
  stop();
  sessions.delete(store.activeProfile().id);
  return { ok: true };
}

module.exports = { init, send, stop, newChat, answerPermission, binPath, expandHome, envFor };
