// Claude 欄：右上で選んでいるアカウントの Claude と話す。読む以外の操作は毎回ここで許可を聞く。
import { useEffect, useImperativeHandle, useLayoutEffect, useReducer, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { ConvEntry, ConvLog, LiveList, ModelChoice, Profile, PublicSettings } from '../../../shared/types';
import { AcctChip } from '../lib/account';
import { autosize, desk, toolLabel } from '../lib/format';
import { Markdown } from '../lib/Markdown';
import { HistoryPanel } from './HistoryPanel';
import { FindBar, useFindKey } from './FindBar';
import { ConvTitle } from './ConvTitle';

type Tail = { cls: 'err' | 'status'; text: string };
type Item =
  | { k: 'user'; id: number; text: string }
  | { k: 'bot'; id: number; tools: string[]; text: string; thinking: boolean; tail: Tail[] }
  | { k: 'perm'; id: number; permId: string; tool: string; detail: string; result: string | null }
  | { k: 'note'; id: number; text: string };
interface State { items: Item[]; cur: number | null; seq: number }
type Action =
  | { t: 'reset' }
  | { t: 'replay'; log: ConvLog }
  | { t: 'entries'; entries: ConvEntry[]; note?: string }
  | { t: 'user'; text: string }
  | { t: 'delta'; text: string }
  | { t: 'tool'; name: string }
  | { t: 'perm'; permId: string; tool: string; detail: string }
  | { t: 'permResult'; permId: string; text: string; onlyOpen?: boolean }
  | { t: 'tail'; tail: Tail; endTurn?: boolean }
  | { t: 'settle' }
  | { t: 'idle' }
  | { t: 'note'; text: string };

const PROBLEM: Record<string, string> = {
  authentication_failed: 'このアカウントでログインできていません。設定の「Claudeのアカウント」で、このアカウントの「ログイン」を押してください。',
  oauth_org_not_allowed: 'このアカウントの組織では、ここからClaudeを使えない設定になっています。',
  billing_error: 'プランか支払いの状態のため使えません。claude.aiの設定を確認してください。',
  rate_limit: '利用上限に達しました。時間をおいて送ってください。',
  overloaded: 'Claudeが混み合っています。少し待って送ってください。',
  account_on_hold: 'アカウントが保留中になっています。',
};

// 返事を書いている吹き出しが無ければ作る
function withBot(s: State, fn: (b: Extract<Item, { k: 'bot' }>) => Extract<Item, { k: 'bot' }>): State {
  let { items, cur, seq } = s;
  if (cur == null) {
    cur = ++seq;
    items = [...items, { k: 'bot', id: cur, tools: [], text: '', thinking: true, tail: [] }];
  }
  return { seq, cur, items: items.map((it) => (it.id === cur && it.k === 'bot' ? fn(it) : it)) };
}

function reducer(s: State, a: Action): State {
  switch (a.t) {
    case 'reset': return { items: [], cur: null, seq: s.seq };
    case 'replay':
    case 'entries': {
      let seq = s.seq;
      const items: Item[] = [];
      for (const e of (a.t === 'replay' ? a.log.entries : a.entries)) {
        if (e.role === 'user') items.push({ k: 'user', id: ++seq, text: e.text || '' });
        else if (e.role === 'assistant') items.push({ k: 'bot', id: ++seq, tools: e.tools || [], text: e.text || '', thinking: false, tail: e.error ? [{ cls: 'err', text: e.error }] : [] });
      }
      if (a.t === 'entries' && a.note) items.push({ k: 'note', id: ++seq, text: a.note });
      return { items, cur: null, seq };
    }
    case 'user': {
      const u = s.seq + 1;
      const b = s.seq + 2;
      return { seq: b, cur: b, items: [...s.items, { k: 'user', id: u, text: a.text }, { k: 'bot', id: b, tools: [], text: '', thinking: true, tail: [] }] };
    }
    case 'delta': return withBot(s, (b) => ({ ...b, thinking: false, text: b.text + a.text }));
    case 'tool': return withBot(s, (b) => ({ ...b, tools: [...b.tools, a.name], text: b.text && !b.text.endsWith('\n\n') ? `${b.text}\n\n` : b.text }));
    case 'perm': return { ...s, seq: s.seq + 1, items: [...s.items, { k: 'perm', id: s.seq + 1, permId: a.permId, tool: a.tool, detail: a.detail, result: null }] };
    case 'permResult':
      return { ...s, items: s.items.map((it) => (it.k === 'perm' && it.permId === a.permId && (!a.onlyOpen || it.result == null) ? { ...it, result: a.text } : it)) };
    case 'tail': {
      const n = withBot(s, (b) => ({ ...b, thinking: false, tail: [...b.tail, a.tail] }));
      return a.endTurn ? { ...n, cur: null } : n;
    }
    case 'settle': return withBot(s, (b) => ({ ...b, thinking: false }));
    case 'idle': return { ...s, cur: null, items: s.items.map((it) => (it.id === s.cur && it.k === 'bot' ? { ...it, thinking: false } : it)) };
    case 'note': return { ...s, seq: s.seq + 1, items: [...s.items, { k: 'note', id: s.seq + 1, text: a.text }] };
    default: return s;
  }
}

// 考える深さの呼び名（Claude の深さの名前はそのまま出し、目安を添える）
const EFFORT_LABEL: Record<string, string> = {
  low: 'low（軽め・速い）', medium: 'medium（ふつう）', high: 'high（深め）', xhigh: 'xhigh（かなり深く・利用枠を多く使う）', max: 'max（最大・利用枠を多く使う）',
};

// currentId：いま開いている会話（仕事場を行き来したときに、戻ったら同じ会話を開き直すため）。restore：その会話を開く（開けなければ新しい会話）
export interface ClaudeHandle { reset(): Promise<void>; isBusy(): boolean; currentId(): string; restore(id: string): Promise<void> }

export function ClaudePanel({ ref, active, settings, onShareCtx, onWs, onOpenWeb, onOpenUrl, contextText }: {
  ref?: Ref<ClaudeHandle>;
  active: boolean;
  settings: PublicSettings;
  onShareCtx(on: boolean): void;
  onWs(patch: Partial<Profile>): void;   // 仕事場のモデル・考える深さを変える
  onOpenWeb(): void;                      // claude.ai のチャットの一覧を、claude.ai のタブで開く
  onOpenUrl(url: string): void;           // claude.ai のリンクを、claude.ai のタブで開く（Remote Control の会話）
  contextText(): string;
}) {
  const ws = settings.profiles.find((p) => p.id === settings.activeProfile);
  const model = ws?.model || '';
  // 選べるモデル（そのアカウントの Claude Code が返す一覧）。仕事場を替えたら取り直す
  const [models, setModels] = useState<ModelChoice[]>([]);
  useEffect(() => {
    if (!active || ws?.claude !== 'code') return undefined;
    let alive = true;
    desk().claude.models().then((r) => { if (alive) setModels(r.ok ? r.models : []); }).catch(() => {});
    return () => { alive = false; };
  }, [active, ws?.id, ws?.claude]);
  const nameOf = (v: string) => models.find((m) => m.value === v)?.name || v;
  const def = models.find((m) => m.value === 'default');
  const cur = models.find((m) => m.value === (model || 'default'));
  const efforts = cur ? cur.efforts : [];
  const effort = ws?.effort || '';
  const [st, dispatch] = useReducer(reducer, { items: [], cur: null, seq: 0 });
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [hist, setHist] = useState({ current: '', readonly: false, title: '', sid: '' });   // sid：その会話の Claude Code の id
  const [histOpen, setHistOpen] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);
  const askRef = useRef<HTMLTextAreaElement>(null);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // いちばん下を見ているときだけ、増えた分に合わせて下まで送る（上を読んでいるときに、読み直しで飛ばないように）
  const stick = useRef(true);
  // 会話の中を探す（⌘F・上の「探す」）
  const [findOpen, setFindOpen] = useState(false);
  useFindKey(chatRef, () => setFindOpen(true));
  useEffect(() => { if (!active) setFindOpen(false); }, [active]);

  useLayoutEffect(() => { const c = chatRef.current; if (c && stick.current) c.scrollTop = c.scrollHeight; }, [st.items]);

  useEffect(() => {
    const c = desk().claude;
    const offs = [
      c.onDelta(({ text: t }) => dispatch({ t: 'delta', text: t })),
      c.onTool(({ name }) => dispatch({ t: 'tool', name })),
      c.onPermission(({ id, tool, detail }) => dispatch({ t: 'perm', permId: id, tool, detail })),
      c.onPermissionClosed(({ id }) => dispatch({ t: 'permResult', permId: id, text: '取り消されました。', onlyOpen: true })),
      c.onProblem(({ code, message, stderr }) => {
        if (code === 'cancelled') { dispatch({ t: 'tail', tail: { cls: 'status', text: '止めました。' } }); return; }
        let msg = PROBLEM[code] || message || '途中で止まりました。もう一度送ってください。';
        if (/login|log in|authenticat|API key/i.test(`${message || ''} ${stderr || ''}`) && !PROBLEM[code]) msg = 'このアカウントでログインできていないようです。設定の「Claudeのアカウント」で、このアカウントの「ログイン」を押してください。';
        dispatch({ t: 'tail', tail: { cls: 'err', text: msg } });
      }),
      c.onDone(({ ok, subtype }) => {
        if (!ok && subtype && subtype !== 'success') {
          const msg = subtype === 'error_max_turns' ? '手順が長くなりすぎたので止まりました。続けるなら「続けて」と送ってください。' : '最後まで答えられませんでした。';
          dispatch({ t: 'tail', tail: { cls: 'err', text: msg } });
        } else dispatch({ t: 'settle' });
      }),
      c.onIdle(() => { dispatch({ t: 'idle' }); setBusy(false); askRef.current?.focus(); }),
      c.onHistory(({ id, title }) => setHist((h) => ({ ...h, current: id, title }))),
    ];
    return () => { for (const off of offs) off(); };
  }, []);

  const reset = async () => {
    await desk().claude.newChat();
    dispatch({ t: 'reset' });
    setHist({ current: '', readonly: false, title: '', sid: '' });
    stick.current = true;
  };
  const histRef = useRef(hist);
  histRef.current = hist;

  // ---- Hikidashi の外（Claude のアプリ・ターミナルなど）で動いている会話 ----
  // 一覧を開いているとき・会話を開いているときに、4秒ごとに調べる（ファイルを読むだけ）
  const [live, setLive] = useState<LiveList | null>(null);
  const watching = active && (histOpen || !!hist.sid);
  useEffect(() => {
    if (!watching) return undefined;
    let alive = true;
    const tick = () => { desk().claude.live().then((r) => { if (alive) setLive(r); }).catch(() => {}); };
    tick();
    const t = setInterval(tick, 4000);
    return () => { alive = false; clearInterval(t); };
  }, [watching]);
  const there = !busy && hist.sid ? live?.items.find((x) => x.sessionId === hist.sid) : undefined;
  // 外で動いている・開いているあいだは、ここからは送らない（ここから送ると、外の画面には出ない別の続きになり、話が食い違うため）
  const blocked = !!there;
  const liveMap: Record<string, string> = {};
  for (const x of live?.items || []) {
    if (x.state !== 'idle') liveMap[x.sessionId] = x.state === 'waiting' ? `${x.where}で、許可か返事を待っています` : `${x.where}で動いています`;
  }
  // 外で動いている会話を開いているあいだは、表示を読み直す（外で開いているだけのときと、動き終わったときは1回だけ）
  const noteRef = useRef('');   // 開いたときのお知らせ（読み直したあとも出す）
  const sigRef = useRef('');
  const reloading = useRef(false);
  const sigOf = (es: ConvEntry[]) => { const l = es[es.length - 1]; return `${es.length}:${l ? (l.text || '').length : 0}:${l ? (l.tools || []).length : 0}`; };
  const reload = async () => {
    const id = histRef.current.current;
    if (!id || reloading.current) return;
    reloading.current = true;
    const r = await desk().claude.reload(id).catch(() => null);
    reloading.current = false;
    if (!r || !r.ok || !r.entries || histRef.current.current !== id || busyRef.current) return;
    const sig = sigOf(r.entries);
    if (sig === sigRef.current) return;
    sigRef.current = sig;
    dispatch({ t: 'entries', entries: r.entries, note: noteRef.current });
  };
  const lastState = useRef('');
  useEffect(() => {
    const s = there ? there.state : '';
    if (s === 'busy' || s === 'waiting' || s !== lastState.current) void reload();
    lastState.current = s;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);
  useEffect(() => { lastState.current = ''; }, [hist.current]);
  const liveText = !there ? '' : `${there.state === 'busy'
    ? `この会話は、いま${there.where}で動いています（表示は数秒ごとに新しくなります）。`
    : there.state === 'waiting'
      ? `この会話は、${there.where}で許可か返事を待っています。${there.where}の方で答えてください。`
      : `この会話は、${there.where}で開いています。`}${there.remote
    ? `続きは「claude.ai で続ける」から送ると、${there.where}の会話にそのまま届きます。`
    : `続きは${there.where}の方で送ってください（ここから送ると、${there.where}には出ない別の続きになり、話が食い違うため）。`}`;
  useImperativeHandle(ref, () => ({
    reset,
    isBusy: () => busyRef.current,
    currentId: () => histRef.current.current,
    restore: async (id: string) => { if (await pick(id)) await reset(); },
  }));

  const send = async () => {
    const q = text.trim();
    if (!q || busy || hist.readonly || blocked) return;
    stick.current = true;
    dispatch({ t: 'user', text: q });
    setText('');
    requestAnimationFrame(() => autosize(askRef.current));
    setBusy(true);
    const r = await desk().claude.send({ text: q, context: settings.shareCtx ? contextText() : '' });
    if (!r.ok) { dispatch({ t: 'tail', tail: { cls: 'err', text: r.message || '送れませんでした。' }, endTurn: true }); setBusy(false); }
  };

  // 直前の回答を、別のモデルに見直してもらう（この1回だけそのモデルで答える）
  const review = async (m: string) => {
    if (!m || busy || hist.readonly || blocked) return;
    stick.current = true;
    const label = `「${nameOf(m)}」に見直してもらう`;
    dispatch({ t: 'user', text: label });
    setBusy(true);
    const r = await desk().claude.send({ text: label, model: m, review: true });
    if (!r.ok) { dispatch({ t: 'tail', tail: { cls: 'err', text: r.message || '送れませんでした。' }, endTurn: true }); setBusy(false); }
  };
  const last = st.items[st.items.length - 1];
  const canReview = !busy && !hist.readonly && !blocked && models.length > 1 && !!last && last.k === 'bot' && !!last.text.trim();

  const pick = async (id: string): Promise<string | null> => {
    if (busy) return '返事の途中なので開けません。止めてから選んでください。';
    const r = await desk().claude.open(id);
    if (!r.ok || !r.log) return r.message || 'この会話は開けませんでした。';
    stick.current = true;
    dispatch({ t: 'replay', log: r.log });
    if (r.note) dispatch({ t: 'note', text: r.note });
    noteRef.current = r.note || '';
    sigRef.current = sigOf(r.log.entries);
    setHist({ current: r.log.id, title: r.log.title, readonly: !!r.readonly, sid: r.log.sessionId || '' });
    setHistOpen(false);
    if (!r.readonly) setTimeout(() => askRef.current?.focus(), 0);
    return null;
  };

  const answer = (permId: string, tool: string, allow: boolean) => {
    desk().claude.answer(permId, allow);
    dispatch({ t: 'permResult', permId, text: `${allow ? '許可しました' : '許可しませんでした'}：${toolLabel(tool)}` });
  };

  return (
    <section className={`panel${active ? ' on' : ''}`} id="p-claude" role="tabpanel" aria-labelledby="tab-claude">
      <div className="term-bar">
        <button className="btn small" type="button" aria-expanded={histOpen} aria-controls="claude-hist" onClick={() => setHistOpen((o) => !o)}>会話の一覧</button>
        <ConvTitle domId="claude-title" convId={hist.current} title={hist.title} onRenamed={(title) => setHist((h) => ({ ...h, title }))} />
        <span className="spacer" />
        {findOpen
          ? <FindBar root={chatRef} onClose={() => { setFindOpen(false); askRef.current?.focus(); }} />
          : <button className="btn small" type="button" title="この会話の中を探します（⌘F）" onClick={() => setFindOpen(true)}>探す</button>}
        <AcctChip id="claude-acct" text={(k, p) => `${k}のClaude${p && p.name !== k ? `（${p.name}）` : ''}`} />
      </div>
      <div className="chat" id="chat" ref={chatRef}
        onScroll={(e) => { const c = e.currentTarget; stick.current = c.scrollHeight - c.scrollTop - c.clientHeight < 80; }}>
        {!st.items.length && (
          <div className="empty-chat">
            <p>ここで聞いたことは、右上で選んでいるアカウントのClaudeが答えます。claude.aiでつないだコネクタも使えます。</p>
            <p>ファイルの変更やコマンドの実行など、読む以外のことをするときは、その都度ここで許可を聞きます。</p>
          </div>
        )}
        {st.items.map((it) => {
          if (it.k === 'user') return <div key={it.id} className="msg user">{it.text}</div>;
          if (it.k === 'note') return <div key={it.id} className="hist-note">{it.text}</div>;
          if (it.k === 'perm') {
            return (
              <div key={it.id} className="ask-card" data-id={it.permId}>
                {it.result != null ? <div className="status">{it.result}</div> : (
                  <>
                    <div className="what">{`Claudeが「${toolLabel(it.tool)}」を使おうとしています`}</div>
                    {it.detail && <pre>{it.detail}</pre>}
                    <div className="row">
                      <button className="btn primary" type="button" autoFocus onClick={() => answer(it.permId, it.tool, true)}>許可する</button>
                      <button className="btn" type="button" onClick={() => answer(it.permId, it.tool, false)}>許可しない</button>
                    </div>
                  </>
                )}
              </div>
            );
          }
          return (
            <div key={it.id} className="msg bot">
              {it.tools.length > 0 && <div className="tools">{it.tools.map((n, i) => <span key={i} className="tool-chip">{toolLabel(n)}</span>)}</div>}
              <div><Markdown text={it.text} /></div>
              {it.thinking && <div className="status">考えています…</div>}
              {it.tail.map((x, i) => <div key={i} className={x.cls}>{x.text}</div>)}
              {canReview && it === last && (
                <div className="review">
                  <select aria-label="別のモデルに見直してもらう" value="" onChange={(e) => review(e.target.value)}>
                    <option value="">別のモデルに見直してもらう…</option>
                    {models.filter((m) => m.value !== model && m.value !== 'default').map((m) => <option key={m.value} value={m.value}>{m.name}</option>)}
                  </select>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className={`composer${hist.readonly || blocked ? ' readonly' : ''}`}>
        {liveText && (
          <div className={`live-note${there && there.state !== 'idle' ? ' run' : ''}`} role="status">
            <span>{there && there.state !== 'idle' && <span className="run-dot" aria-hidden="true" />}{liveText}</span>
            {there?.remote && (
              <button className="btn small primary" type="button" title={`この会話を claude.ai のタブで開きます。そこから送ると、${there.where}の会話に届きます（Remote Control）`}
                onClick={() => onOpenUrl(there.remote || '')}>claude.ai で続ける</button>
            )}
          </div>
        )}
        <textarea id="ask" ref={askRef} rows={2} placeholder="Claudeに聞く（Enterで改行、⌘Enterで送る）" value={text} disabled={hist.readonly || blocked}
          onChange={(e) => { setText(e.target.value); autosize(e.target); }}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
        <div className="row">
          <label title="チェックを入れると、左の欄に出ている今日の予定・未読・タスクを、質問と一緒にClaudeに渡します（「今日の予定は？」「何からやる？」などに答えやすくなります）。">
            <input type="checkbox" checked={!!settings.shareCtx} onChange={(e) => onShareCtx(e.target.checked)} /> 左の欄（今日の予定・タスク）も渡す
          </label>
          <label className="model-pick">
            <span>モデル</span>
            <select aria-label="使うモデル" value={model} title={cur?.description || ''} onChange={(e) => onWs({ model: e.target.value, effort: '' })}>
              <option value="">{def ? def.name : '既定'}</option>
              {models.filter((m) => m.value !== 'default').map((m) => <option key={m.value} value={m.value}>{m.name}</option>)}
              {model && !models.some((m) => m.value === model) && <option value={model}>{model}</option>}
            </select>
          </label>
          <label className="model-pick">
            <span>考える深さ</span>
            <select aria-label="考える深さ" value={effort} disabled={!!cur && !efforts.length} onChange={(e) => onWs({ effort: e.target.value })}>
              <option value="">既定</option>
              {efforts.map((x) => <option key={x} value={x}>{EFFORT_LABEL[x] || x}</option>)}
              {effort && !efforts.includes(effort) && <option value={effort}>{EFFORT_LABEL[effort] || effort}</option>}
            </select>
          </label>
          <span className="spacer" />
          <button className="btn" type="button" onClick={reset}>新しい会話</button>
          <button className="btn" type="button" hidden={!busy} onClick={() => desk().claude.stop()}>止める</button>
          <button className="btn primary" id="send" type="button" disabled={busy || hist.readonly || blocked} onClick={send}>送る</button>
        </div>
      </div>
      <HistoryPanel kind="claude" open={histOpen} current={hist.current} onClose={() => setHistOpen(false)} onPick={pick}
        running={busy && hist.current ? [hist.current] : []} live={liveMap} liveGuess={!!live && !live.known}
        onOpenWeb={() => { setHistOpen(false); onOpenWeb(); }}
        onRemoved={(id) => { if (id === hist.current) reset(); }}
        onRenamed={(id, title) => { if (id === hist.current) setHist((h) => ({ ...h, title })); }} />
    </section>
  );
}
