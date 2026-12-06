// 覗き見：左の欄の項目（予定・Chatwork・Notion・Slack）を、アプリを開かずにその場で読む画面。
// 読むだけ。書き込みや返信はアプリで（下の「〜で開く」）。外から来た文字は React の {} で入れる（HTML としては扱わない）。
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { CalEvent, CalSourceView, CwRoom, CwTask, NotionTask, PeekData, PeekReq, PublicSettings, RailKey, SlackMsg } from '../../../shared/types';
import { desk, emojiOf, hm, isHttps, KIND_LABEL } from '../lib/format';
import { SecIcon } from './Rail';

export type Peek =
  | { type: 'event'; ev: CalEvent; from?: CalSourceView }
  | { type: 'cw-room'; room: CwRoom }
  | { type: 'cw-task'; task: CwTask }
  | { type: 'notion'; task: NotionTask; list: string; profileId?: string }
  | { type: 'slack'; msg: SlackMsg; profileId?: string };

const SEC: Record<Peek['type'], RailKey> = { event: 'cal', 'cw-room': 'cw', 'cw-task': 'cw', notion: 'notion', slack: 'slack' };
const KIND: Record<Peek['type'], string> = { event: '今日の予定', 'cw-room': 'Chatwork のチャット', 'cw-task': 'Chatwork のタスク', notion: 'Notion のタスク', slack: 'Slack' };
const SLACK_KIND: Record<SlackMsg['kind'], string> = { mention: 'メンション', dm: 'DM', thread: 'スレッドの返信', reaction: '自分の投稿へのリアクション' };
const cwUrl = (roomId?: number, messageId?: string | number) => (roomId ? `https://www.chatwork.com/#!rid${encodeURIComponent(roomId)}${messageId ? `-${encodeURIComponent(messageId)}` : ''}` : '');
const md = (d: Date) => `${d.getMonth() + 1}/${d.getDate()}`;
const whenOf = (iso: string) => {
  if (!iso) return '';
  const d = new Date(iso);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? hm(d) : `${md(d)} ${hm(d)}`;
};

// 読んだものは10分覚えておく（開き直すたびに Claude を動かさない）
const KEEP = 10 * 60000;
const memo = new Map<string, { at: number; data: PeekData }>();

type Load = { state: 'idle' } | { state: 'loading'; slow: boolean } | { state: 'ok'; data: PeekData } | { state: 'err'; message: string; code?: string };
function useLoad(req: PeekReq | null, auto: boolean, slow: boolean) {
  const key = req ? JSON.stringify(req) : '';
  const [load, setLoad] = useState<Load>({ state: 'idle' });
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, [key]);
  const go = async () => {
    if (!req) return;
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < KEEP) { setLoad({ state: 'ok', data: hit.data }); return; }
    setLoad({ state: 'loading', slow });
    const r = await desk().peek(req).catch((e) => ({ ok: false as const, code: 'error', message: String((e as Error)?.message || e) }));
    if (!alive.current) return;
    if (r.ok) { memo.set(key, { at: Date.now(), data: r.value }); setLoad({ state: 'ok', data: r.value }); } else setLoad({ state: 'err', message: r.message, code: r.code });
  };
  useEffect(() => {
    setLoad({ state: 'idle' });
    const hit = memo.get(key);
    if (hit && Date.now() - hit.at < KEEP) setLoad({ state: 'ok', data: hit.data });
    else if (auto && req) go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { load, go };
}

// Markdown に近い書き方の本文（見出し・箇条書き・チェック・引用）を、見た目だけ整えて出す
function DocText({ text }: { text: string }) {
  if (!text.trim()) return <p className="note">本文はありません。</p>;
  const out: ReactNode[] = [];
  let code: string[] | null = null;
  text.split('\n').forEach((line, i) => {
    if (line.trim() === '```') {
      if (code) { out.push(<pre key={`c${i}`} className="peek-code">{code.join('\n')}</pre>); code = null; } else code = [];
      return;
    }
    if (code) { code.push(line); return; }
    let m: RegExpExecArray | null;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) out.push(<div key={i} className={`peek-h h${m[1].length}`}>{m[2]}</div>);
    else if ((m = /^\s*[-*]\s+\[( |x|X)\]\s*(.*)$/.exec(line))) out.push(<div key={i} className="peek-li todo"><span aria-hidden="true">{m[1] === ' ' ? '☐' : '☑'}</span>{m[2]}</div>);
    else if ((m = /^\s*[-*•・]\s+(.*)$/.exec(line))) out.push(<div key={i} className="peek-li"><span aria-hidden="true">•</span>{m[1]}</div>);
    else if ((m = /^\s*(\d+)\.\s+(.*)$/.exec(line))) out.push(<div key={i} className="peek-li"><span aria-hidden="true">{`${m[1]}.`}</span>{m[2]}</div>);
    else if ((m = /^>\s?(.*)$/.exec(line))) out.push(<div key={i} className="peek-quote">{m[1]}</div>);
    else if (/^-{3,}$/.test(line.trim())) out.push(<hr key={i} />);
    else if (!line.trim()) out.push(<div key={i} className="peek-gap" />);
    else out.push(<p key={i} className="peek-p">{line}</p>);
  });
  if (code) out.push(<pre key="c-end" className="peek-code">{(code as string[]).join('\n')}</pre>);
  return <div className="peek-doc">{out}</div>;
}

function Messages({ data, label }: { data: PeekData; label: string }) {
  const msgs = data.messages || [];
  if (!msgs.length) return <p className="note">{`${label}はありません。`}</p>;
  return (
    <>
      {data.more && <p className="note">{`新しい${msgs.length}件だけを出しています。前のものはアプリで見てください。`}</p>}
      <ol className="peek-msgs">
        {msgs.map((m, i) => (
          <li key={i}>
            <div className="peek-msg-head"><b>{m.author}</b>{m.at && <span>{whenOf(m.at)}</span>}</div>
            <div className="peek-msg-text">{m.text || '（本文なし）'}</div>
          </li>
        ))}
      </ol>
    </>
  );
}

// 読み込みの状態と、読んだ中身。slow（Claude 経由）なら、押すまで読まない
function Loaded({ load, go, idle, render, onSettings }: {
  load: Load; go(): void; idle?: ReactNode; render(d: PeekData): ReactNode; onSettings?: () => void;
}) {
  if (load.state === 'idle') return <>{idle}</>;
  if (load.state === 'loading') return <p className="note peek-wait">{load.slow ? 'Claude 経由で読んでいます（1分ほどかかります。閉じても大丈夫です）…' : '読んでいます…'}</p>;
  if (load.state === 'err') {
    return (
      <div className="peek-err">
        <p className="note err">{load.message}</p>
        <span className="peek-err-btns">
          {load.code === 'not_configured' && onSettings && <button type="button" className="btn small" onClick={onSettings}>設定を開く</button>}
          {load.code !== 'not_configured' && load.code !== 'bad_config' && <button type="button" className="btn small" onClick={go}>もう一度読む</button>}
        </span>
      </div>
    );
  }
  return <>{render(load.data)}</>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="peek-row"><span className="peek-label">{label}</span><span className="peek-val">{children}</span></div>;
}

export function PeekModal({ peek, settings, onClose, onSettings }: {
  peek: Peek | null; settings: PublicSettings; onClose(): void; onSettings(section?: string): void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!peek) return undefined;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [peek, onClose]);

  // 読みに行くもの（種類ごとに1つ）
  const active = settings.activeProfile;
  const roomId = peek?.type === 'cw-room' ? peek.room.id : peek?.type === 'cw-task' ? peek.task.roomId : undefined;
  const cwReq: PeekReq | null = roomId ? { kind: 'cw-room', roomId } : null;
  const notionReq: PeekReq | null = peek?.type === 'notion' && isHttps(peek.task.url) ? { kind: 'notion', url: peek.task.url, profileId: peek.profileId } : null;
  // 連携トークンがある（＝すぐ読める）ときは開いたらすぐ読む。無ければ Claude 経由なので、押してから
  const notionByToken = !!settings.secretsSet?.notionToken && (peek?.type !== 'notion' || !peek.profileId || peek.profileId === active);
  const slackReq: PeekReq | null = peek?.type === 'slack' && isHttps(peek.msg.url) ? { kind: 'slack-thread', url: peek.msg.url, profileId: peek.profileId } : null;
  const cw = useLoad(cwReq, peek?.type === 'cw-room', false);
  const notion = useLoad(notionReq, notionByToken, !notionByToken);
  const slack = useLoad(slackReq, false, true);

  if (!peek) return null;
  const sec = SEC[peek.type];
  let title = '';
  let meta: string[] = [];
  let body: ReactNode = null;
  let open: { label: string; go(): void } | null = null;
  let copyText = '';

  if (peek.type === 'event') {
    const { ev, from } = peek;
    const s = new Date(ev.start);
    const e = ev.end ? new Date(ev.end) : null;
    title = ev.title;
    meta = [ev.allDay ? '終日' : `${hm(s)}${e ? `〜${hm(e)}` : ''}`];
    body = (
      <>
        <div className="peek-rows">
          {ev.location && <Row label="場所">{ev.location}</Row>}
          {from && <Row label="カレンダー">{`${from.name}（${KIND_LABEL[from.kind]}）`}</Row>}
          {isHttps(ev.join) && <Row label="会議"><button type="button" className="btn small primary" onClick={() => desk().openExternal(ev.join)}>会議に入る</button></Row>}
        </div>
        <div className="peek-sub">説明</div>
        {ev.desc ? <div className="peek-text">{ev.desc}</div> : <p className="note">説明はありません（Claude 経由で読んだ予定は、説明が短く切れていることがあります）。</p>}
      </>
    );
    copyText = [ev.title, meta[0], ev.location, ev.desc].filter(Boolean).join('\n');
    open = { label: 'Googleカレンダーで開く', go: () => desk().openApp('gcal', `https://calendar.google.com/calendar/r/day/${s.getFullYear()}/${s.getMonth() + 1}/${s.getDate()}`) };
  } else if (peek.type === 'cw-room') {
    const { room } = peek;
    title = room.name || '（名前なし）';
    meta = [`未読 ${room.unread}`, ...(room.mention ? [`To ${room.mention}`] : [])];
    body = (
      <>
        <div className="peek-sub">最近のメッセージ（読んでも既読にはなりません）</div>
        <Loaded load={cw.load} go={cw.go} render={(d) => <Messages data={d} label="メッセージ" />} onSettings={() => onSettings('left')} />
      </>
    );
    open = { label: 'Chatworkで開く', go: () => desk().openExternal(cwUrl(room.id)) };
  } else if (peek.type === 'cw-task') {
    const { task } = peek;
    title = task.body.length > 60 ? `${task.body.slice(0, 60)}…` : task.body || '（本文なし）';
    const lim = task.limit ? new Date(task.limit * 1000) : null;
    meta = [task.roomName, lim ? `期限 ${md(lim)}${lim.getTime() < Date.now() ? '（過ぎています）' : ''}` : '期限なし'].filter(Boolean);
    body = (
      <>
        <div className="peek-sub">タスクの内容</div>
        <div className="peek-text">{task.body || '（本文なし）'}</div>
        {task.roomId && (
          <>
            <div className="peek-sub">{`「${task.roomName || 'このチャット'}」の最近のメッセージ`}</div>
            <Loaded load={cw.load} go={cw.go} onSettings={() => onSettings('left')}
              idle={<button type="button" className="btn small" onClick={cw.go}>このチャットを読む</button>}
              render={(d) => <Messages data={d} label="メッセージ" />} />
          </>
        )}
      </>
    );
    copyText = task.body;
    const url = cwUrl(task.roomId, task.messageId);
    if (url) open = { label: 'Chatworkで開く', go: () => desk().openExternal(url) };
  } else if (peek.type === 'notion') {
    const { task, list } = peek;
    title = task.title;
    meta = [task.status || 'ステータス未設定', ...(task.due ? [`期日 ${task.due.slice(0, 10)}`] : []), ...(list ? [list] : [])];
    body = (
      <>
        <div className="peek-sub">ページの中身</div>
        {!notionReq ? <p className="note">このタスクにはページのリンクがありません。</p> : (
          <Loaded load={notion.load} go={notion.go} onSettings={() => onSettings('left')}
            idle={(
              <div className="peek-ask">
                <p className="note">連携トークンが無いので、この仕事場の Claude（Notion のコネクタ）経由で読みます。1分ほどかかります。</p>
                <button type="button" className="btn small" onClick={notion.go}>中身を読む</button>
              </div>
            )}
            render={(d) => (
              <>
                <DocText text={d.text || ''} />
                {d.more && <p className="note">長いページや、たたんだ中身は途中までです。続きは Notion で見てください。</p>}
              </>
            )} />
        )}
      </>
    );
    if (notion.load.state === 'ok') copyText = notion.load.data.text || '';
    if (isHttps(task.url)) open = { label: 'Notionで開く', go: () => desk().openApp('notion', task.url) };
  } else {
    const { msg } = peek;
    const where = msg.kind === 'dm' ? (msg.channel ? `グループDM ${msg.channel}` : 'DM') : msg.channel;
    title = msg.kind === 'reaction' ? '自分の投稿へのリアクション' : `${msg.author}${where ? `（${where}）` : ''}`;
    meta = msg.kind === 'reaction' ? [where, msg.at ? `投稿 ${whenOf(msg.at)}` : ''].filter(Boolean) : [SLACK_KIND[msg.kind], ...(msg.at ? [whenOf(msg.at)] : [])];
    body = (
      <>
        {msg.kind === 'reaction' && msg.react && (
          <ul className="peek-reacts">
            {msg.react.map((r) => (
              <li key={r.emoji}>
                <span className={`peek-emoji${emojiOf(r.emoji).startsWith(':') ? ' custom' : ''}`}>{emojiOf(r.emoji)}</span>
                <span className="peek-react-n">{r.count}</span>
                <span className="peek-react-who">{r.users.join('、')}{r.count > r.users.length ? ` ほか${r.count - r.users.length}人` : ''}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="peek-sub">{msg.kind === 'reaction' ? '自分の投稿' : 'メッセージ'}</div>
        <div className="peek-text">{msg.text || '（本文なし）'}</div>
        {slackReq && (
          <>
            <div className="peek-sub">スレッド</div>
            <Loaded load={slack.load} go={slack.go}
              idle={(
                <div className="peek-ask">
                  <p className="note">この仕事場の Claude（Slack のコネクタ）経由で、スレッドの返信まで読みます。1分ほどかかります。</p>
                  <button type="button" className="btn small" onClick={slack.go}>スレッドを読む</button>
                </div>
              )}
              render={(d) => <Messages data={d} label="スレッドのメッセージ" />} />
          </>
        )}
      </>
    );
    copyText = msg.text;
    if (isHttps(msg.url)) open = { label: 'Slackで開く', go: () => desk().openExternal(msg.url) };
  }

  return (
    <div className="memo-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="peek" data-sec={sec} role="dialog" aria-modal="true" aria-labelledby="peek-title">
        <div className="peek-head">
          <SecIcon sec={sec} />
          <div className="peek-titles">
            <div className="peek-kind">{KIND[peek.type]}</div>
            <div className="peek-title" id="peek-title">{title}</div>
            {meta.length > 0 && <div className="peek-meta">{meta.map((m) => <span key={m}>{m}</span>)}</div>}
          </div>
        </div>
        <div className="peek-body">{body}</div>
        <div className="peek-foot">
          {copyText && <button type="button" className="btn small" onClick={() => navigator.clipboard?.writeText(copyText).catch(() => {})}>写す</button>}
          <span className="spacer" />
          {open && <button type="button" className="btn small primary" onClick={open.go}>{open.label}</button>}
          <button type="button" className="btn small" ref={closeRef} onClick={onClose}>閉じる</button>
        </div>
      </div>
    </div>
  );
}
