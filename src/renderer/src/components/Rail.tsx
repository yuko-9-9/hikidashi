// 左の欄：今日の予定（全部の取り込み先をまとめたもの）と、選んでいる仕事場の Chatwork・Notion の担当タスク。
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { CalData, ChatworkData, NotionList, RailKey, SlackData, SlackMsg } from '../../../shared/types';
import { AcctChip, useAccount } from '../lib/account';
import { desk, emojiOf, hm, isHttps, KIND_LABEL, ymd } from '../lib/format';
import { PLAIN_LOADING } from '../lib/useLeftData';
import type { LeftData, PaneState } from '../lib/useLeftData';
import type { Peek } from './PeekModal';

type OnPeek = (p: Peek) => void;

function LinkBtn({ label, url, cls = 'item' }: { label: string; url: string; cls?: string }) {
  const ok = isHttps(url);
  return <button type="button" className={cls} disabled={!ok} onClick={ok ? () => desk().openExternal(url) : undefined}>{label}</button>;
}

function Stamp<T>({ pane }: { pane: PaneState<T> }) {
  if (pane.loading) return <span className="stamp">Claudeで読み込み中…</span>;
  if (!pane.stamp) return <span className="stamp" />;
  const st = pane.stamp;
  return (
    <span className="stamp" title={pane.failMsg || ''}>
      {`${hm(new Date(st.at))} 更新`}
      {st.via === 'claude' && <AcctChip profileId={st.profileId} text={(k) => `${k}のClaude経由`} />}
      {pane.failMsg != null && '・更新できませんでした'}
    </span>
  );
}

// 欄の目印。アイコンはそのサービスのサイトのアイコン（読めないときだけ、代わりの絵）。色はそのサービスの色に合わせる
type SecKey = RailKey;
const GLYPH: Record<SecKey, ReactNode> = {
  cal: <svg viewBox="0 0 16 16" width="13" height="13"><rect x="2" y="3.2" width="12" height="10.8" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M2 6.8h12M5.2 1.8v2.6M10.8 1.8v2.6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>,
  cw: <svg viewBox="0 0 16 16" width="13" height="13"><path d="M2.5 4.2A1.7 1.7 0 0 1 4.2 2.5h7.6a1.7 1.7 0 0 1 1.7 1.7v5.1a1.7 1.7 0 0 1-1.7 1.7H7.4L4.6 13.5v-2.5h-.4a1.7 1.7 0 0 1-1.7-1.7Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>,
  slack: <svg viewBox="0 0 16 16" width="13" height="13"><circle cx="8" cy="8" r="2.4" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M10.4 8v1.1a1.9 1.9 0 0 0 3.6.8A6 6 0 1 0 11 13.2" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>,
  notion: <svg viewBox="0 0 16 16" width="13" height="13"><rect x="2.5" y="2.5" width="11" height="11" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="m5.4 8.2 1.8 1.8 3.6-3.8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>,
};
const iconCache: Partial<Record<SecKey, string>> = {};
// アイコンを読めなかったときは代わりの絵を出し、マウスを乗せると理由が見える
export function SecIcon({ sec }: { sec: SecKey }) {
  const [src, setSrc] = useState(iconCache[sec] || '');
  const [why, setWhy] = useState('');
  useEffect(() => {
    if (iconCache[sec]) return;
    let alive = true;
    desk().icon(sec)
      .then((r) => {
        if (!alive) return;
        if (r && r.url) { iconCache[sec] = r.url; setSrc(r.url); } else setWhy((r && r.why) || '理由はわかりません');
      })
      .catch((e) => { if (alive) setWhy(`Hikidashi の裏方に聞けませんでした（${String((e as Error)?.message || e).slice(0, 80)}）`); });
    return () => { alive = false; };
  }, [sec]);
  return src
    ? <span className="sec-icon img" aria-hidden="true"><img src={src} alt="" width={18} height={18} onError={() => { delete iconCache[sec]; setSrc(''); setWhy('画像を表示できませんでした'); }} /></span>
    : <span className="sec-icon" aria-hidden="true" title={why ? `アイコンを読めませんでした：${why}` : undefined}>{GLYPH[sec]}</span>;
}

interface Badge { text: string; strong?: boolean; title?: string }
function Section<T>({ sec, title, badges, pane, children, open, folded, onFold }: {
  sec: SecKey; title: string; badges?: Badge[]; pane: PaneState<T>; children: ReactNode;
  open?: { label: string; title: string; go(): void }; folded: boolean; onFold(): void;
}) {
  const { kindOf } = useAccount();
  // どのアカウントの Claude で読んだかは、札（「会社のClaude経由」など）で見せる
  const acct = pane.stamp?.via === 'claude' ? kindOf(pane.stamp.profileId) : undefined;
  const bodyId = `sec-body-${sec}`;
  return (
    <section className={`sec${folded ? ' folded' : ''}`} data-sec={sec} data-acct={acct}>
      <div className="sec-head">
        <button type="button" className="sec-toggle" aria-expanded={!folded} aria-controls={bodyId} title={folded ? '開く' : 'たたむ'} onClick={onFold}>
          <svg className="sec-chev" viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <SecIcon sec={sec} />
          <span className="sec-titles">
            <span className="sec-title">
              <h2>{title}</h2>
              {(badges || []).map((b, i) => <span key={i} className={`sec-count${b.strong ? ' strong' : ''}`} title={b.title}>{b.text}</span>)}
            </span>
            {!folded && <Stamp pane={pane} />}
          </span>
        </button>
        {open && <button type="button" className="sec-open" title={open.title} onClick={open.go}>{open.label}</button>}
      </div>
      {!folded && <div className="sec-body" id={bodyId}>{children}</div>}
    </section>
  );
}

// 中身が無いとき：理由か案内を出す。設定で直せるものには「設定を開く」を付ける
function Placeholder<T>({ pane, onSettings, label }: { pane: PaneState<T>; onSettings: () => void; label: string }) {
  const e = pane.error;
  if (!e) return pane.note ? <p className="note">{pane.note}</p> : null;
  const setup = e.code === 'not_configured' || e.code === 'setup';
  const fixable = setup || e.code === 'not_logged_in' || e.code === 'no_connector' || e.code === 'auth';
  return (
    <>
      <p className={setup ? 'note' : 'note err'}>{e.message}</p>
      {fixable && <button className="btn small" type="button" onClick={onSettings}>{`${label}の設定へ`}</button>}
    </>
  );
}

// 取り込み先ごとの状態（読み込み中・読めなかった・前に読んだものを出している）。うまく読めているものは出さない
function CalSources({ data }: { data: CalData }) {
  const lines = data.sources.filter((s) => s.state !== 'ok' || s.stale || s.message);
  if (!lines.length) return null;
  return (
    <ul className="cal-src">
      {lines.map((s) => (
        <li key={s.src} className={s.state === 'error' ? 'err' : undefined} data-acct={s.kind}>
          <span className="dot" aria-hidden="true" />
          <span>{`${s.name}：${s.stale ? `取り直せなかったので、${s.at ? hm(new Date(s.at)) : '前'}に読んだ予定を出しています（${s.message || ''}）` : s.message || ''}`}</span>
        </li>
      ))}
    </ul>
  );
}

function Calendar({ data, now, onPeek }: { data: CalData; now: Date; onPeek: OnPeek }) {
  const { events } = data;
  // 取り込み先が2つ以上なら、予定ごとにどこの予定かを点の色（会社・個人）と名前で見せる
  const many = data.sources.length > 1;
  const srcOf = new Map(data.sources.map((s) => [s.src, s]));
  if (!events.length) return <><p className="note">今日の予定はありません。</p><CalSources data={data} /></>;
  const items: ReactNode[] = [];
  let lineDrawn = false;
  events.forEach((raw, i) => {
    const start = new Date(raw.start);
    const end = raw.end ? new Date(raw.end) : null;
    if (!raw.allDay && !lineDrawn && start > now) {
      items.push(<li key="now"><div className="nowline">{`いま ${hm(now)}`}</div></li>);
      lineDrawn = true;
    }
    const cls: string[] = [];
    if (!raw.allDay && end && end <= now) cls.push('past');
    if (!raw.allDay && end && start <= now && now < end) { cls.push('now'); lineDrawn = true; }
    const meta: ReactNode[] = [];
    if (!raw.allDay && end) meta.push(<span key="e">{`〜${hm(end)}`}</span>);
    if (raw.location) meta.push(<span key="l">{raw.location}</span>);
    const from = raw.src ? srcOf.get(raw.src) : undefined;
    if (many && from) meta.push(<span key="s" className="cal-from">{from.name}</span>);
    if (isHttps(raw.join)) meta.push(<LinkBtn key="j" label="会議に入る" url={raw.join} cls="linkish" />);
    items.push(
      <li key={i} className={cls.join(' ') || undefined} data-acct={many && from ? from.kind : undefined}
        title={many && from ? `${KIND_LABEL[from.kind]}：${from.name}` : undefined}>
        <div className="t">{raw.allDay ? '終日' : hm(start)}</div>
        <div className="ev">
          <button type="button" className="title item" title="中身を見る" onClick={() => onPeek({ type: 'event', ev: raw, from })}>{raw.title}</button>
          {meta.length > 0 && <div className="meta">{meta}</div>}
        </div>
      </li>,
    );
  });
  return <><ul className="tl">{items}</ul><CalSources data={data} /></>;
}

function Chatwork({ cw, onPeek }: { cw: ChatworkData; onPeek: OnPeek }) {
  const now = Date.now() / 1000;
  return (
    <>
      <div className="sub">未読のあるチャット</div>
      {!cw.rooms.length ? <p className="note">未読はありません。</p> : (
        <ul className="list">
          {cw.rooms.map((r) => (
            <li key={r.id}>
              <div className="main"><button type="button" className="item" title="最近のメッセージを見る" onClick={() => onPeek({ type: 'cw-room', room: r })}>{r.name || '（名前なし）'}</button></div>
              {r.mention > 0 && <span className="pill mention">{`To ${r.mention}`}</span>}
              <span className="pill">{`未読 ${r.unread}`}</span>
            </li>
          ))}
        </ul>
      )}
      <div className="sub">自分のタスク</div>
      {!cw.tasks.length ? <p className="note">未完了のタスクはありません。</p> : (
        <ul className="list">
          {cw.tasks.map((t) => {
            const body = t.body || '（本文なし）';
            const d = t.limit ? new Date(t.limit * 1000) : null;
            return (
              <li key={t.id}>
                <div className="main">
                  <button type="button" className="item" title="タスクの内容を見る" onClick={() => onPeek({ type: 'cw-task', task: t })}>{body.length > 70 ? `${body.slice(0, 70)}…` : body}</button>
                  {t.roomName && <div className="meta">{t.roomName}</div>}
                </div>
                {d && <span className={`due${t.limit < now ? ' over' : ''}`}>{`${d.getMonth() + 1}/${d.getDate()}`}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

function Notion({ lists, profileId, onPeek }: { lists: NotionList[]; profileId?: string; onPeek: OnPeek }) {
  const todayStr = ymd(new Date());
  return (
    <>
      {lists.map((src) => (
        <div key={src.id}>
          {lists.length > 1 && <div className="sub">{src.name || 'タスクリスト'}</div>}
          {src.error ? <p className="note err">{src.error}</p>
            : !src.items?.length ? <p className="note">担当の未完了タスクはありません。</p>
              : (
                <ul className="list">
                  {src.items.map((t, i) => {
                    const ds = t.due ? t.due.slice(0, 10) : '';
                    const [, m, d] = ds.split('-');
                    return (
                      <li key={i}>
                        <div className="main">
                          <button type="button" className="item" title="ページの中身を見る" onClick={() => onPeek({ type: 'notion', task: t, list: lists.length > 1 ? src.name : '', profileId })}>{t.title}</button>
                          <div className="meta">{t.status || 'ステータス未設定'}</div>
                        </div>
                        {ds && <span className={`due${ds < todayStr ? ' over' : ''}`}>{`${Number(m)}/${Number(d)}`}</span>}
                      </li>
                    );
                  })}
                </ul>
              )}
        </div>
      ))}
    </>
  );
}

// Slack：今日の自分あて（メンション・DM）と、アクティビティ（スレッドの返信・自分の投稿へのリアクション）。押すと覗き見
function SlackList({ items, profileId, onPeek, empty }: { items: SlackMsg[]; profileId?: string; onPeek: OnPeek; empty: string }) {
  if (!items.length) return <p className="note">{empty}</p>;
  return (
    <ul className="list slack-list">
      {items.map((m, i) => {
        const when = m.at ? hm(new Date(m.at)) : '';
        const where = m.kind === 'dm' ? (m.channel ? `グループDM ${m.channel}` : 'DM') : m.channel;
        const body = m.text.replace(/\s+/g, ' ') || '（本文なし）';
        const react = m.kind === 'reaction' ? (m.react || []) : [];
        return (
          <li key={i}>
            <div className="main">
              <button type="button" className="item" title="中身を見る" onClick={() => onPeek({ type: 'slack', msg: m, profileId })}>{body.length > 60 ? `${body.slice(0, 60)}…` : body}</button>
              {react.length > 0 && <div className="reacts">{react.map((r) => <span key={r.emoji} className="react">{`${emojiOf(r.emoji)}${r.count > 1 ? ` ${r.count}` : ''}`}</span>)}</div>}
              <div className="meta">{[m.author, where].filter(Boolean).join('・')}</div>
            </div>
            {m.kind === 'mention' && <span className="pill mention">@</span>}
            {m.kind === 'dm' && <span className="pill">DM</span>}
            {when && m.kind !== 'reaction' && <span className="due">{when}</span>}
          </li>
        );
      })}
    </ul>
  );
}
function Slack({ data, profileId, onPeek }: { data: SlackData; profileId?: string; onPeek: OnPeek }) {
  const mine = data.items.filter((m) => m.kind === 'mention' || m.kind === 'dm');
  const threads = data.items.filter((m) => m.kind === 'thread');
  const reacts = data.items.filter((m) => m.kind === 'reaction');
  return (
    <>
      <div className="sub">今日の自分あて（メンション・DM）</div>
      <SlackList items={mine} profileId={profileId} onPeek={onPeek} empty="今日の自分あてのメッセージはありません。" />
      <div className="sub">スレッドの返信（今日）</div>
      <SlackList items={threads} profileId={profileId} onPeek={onPeek} empty="今日、自分が入っているスレッドへの返信はありません。" />
      <div className="sub">自分の投稿へのリアクション（昨日・今日）</div>
      <SlackList items={reacts} profileId={profileId} onPeek={onPeek} empty="リアクションはありません。" />
    </>
  );
}

export function Rail({ left, now, onSettings, onClose, folded, onFold, onPeek }: {
  left: LeftData; now: Date; onSettings: (section?: string) => void; onClose(): void;
  folded: RailKey[]; onFold(key: RailKey): void; onPeek: OnPeek;
}) {
  const { cal, cw, notion } = left;
  const { profileOf } = useAccount();
  const ws = profileOf();
  const shows = (k: 'chatwork' | 'notion' | 'slack') => !!ws?.left.includes(k);
  const showCal = ws?.showCal !== false;
  const { slack } = left;
  const fold = (k: RailKey) => ({ folded: folded.includes(k), onFold: () => onFold(k) });
  const mentions = cw.value ? cw.value.rooms.reduce((n, r) => n + r.mention, 0) : 0;
  const slackItems = slack.value ? slack.value.items : [];
  const slackMentions = slackItems.filter((m) => m.kind === 'mention').length;
  const slackMine = slackItems.filter((m) => m.kind === 'mention' || m.kind === 'dm').length;
  const slackThreads = slackItems.filter((m) => m.kind === 'thread').length;
  const slackReacts = slackItems.filter((m) => m.kind === 'reaction').length;
  const notionCount = notion.value ? notion.value.reduce((n, x) => n + (x.items ? x.items.length : 0), 0) : 0;
  const now0 = now.getTime();
  const nextEv = cal.value ? cal.value.events.find((e) => !e.allDay && new Date(e.start).getTime() > now0) : undefined;
  return (
    <aside className="rail" aria-label="今日の情報">
      <div className="rail-head">
        <span className="rail-title">今日の情報</span>
        <button className="btn small" id="reload" type="button" onClick={() => left.loadAll({ force: true })}
          title="左の欄を今すぐ取り直します。Claude経由の欄は1〜2分かかります（ふだんは自動で取り直しています）">更新</button>
        <button className="btn small" type="button" title="左の欄に出すもの（予定・Chatwork・Slack・Notion）を選びます" aria-label="左の欄に出すものを選ぶ" onClick={() => onSettings('left')}>表示</button>
        <button className="btn small" type="button" title="左の欄を閉じます（⌘\\）。開くときは右の上の「今日の情報 ›」" aria-label="左の欄を閉じる" onClick={onClose}>‹</button>
      </div>
      {showCal && <Section sec="cal" title="今日の予定" {...fold('cal')} pane={cal}
        badges={cal.value ? [{ text: `${cal.value.events.length}件` }, ...(nextEv ? [{ text: `次 ${hm(new Date(nextEv.start))}`, title: `次の予定：${nextEv.title}` }] : [])] : undefined}
        open={{ label: 'カレンダー ↗', title: 'Google Chrome で Googleカレンダーを開きます', go: () => desk().openApp('gcal') }}>
        {cal.value ? <Calendar data={cal.value} now={now} onPeek={onPeek} /> : <Placeholder pane={cal} label="予定" onSettings={() => onSettings('cal')} />}
      </Section>}
      {shows('chatwork') && <Section sec="cw" title="Chatwork" {...fold('cw')} pane={cw}
        open={{ label: 'Chatwork ↗', title: 'Chatwork のアプリを開きます（アプリが無ければブラウザで開きます。下の部屋は、押すとその場で中身が見られます）', go: () => desk().openApp('chatwork') }}
        badges={cw.value ? [{ text: `未読 ${cw.value.unreadTotal}` }, ...(mentions ? [{ text: `To ${mentions}`, strong: true, title: '自分あて（To）の未読' }] : []), ...(cw.value.tasks.length ? [{ text: `タスク ${cw.value.tasks.length}` }] : [])] : undefined}>
        {cw.value ? <Chatwork cw={cw.value} onPeek={onPeek} /> : (
          <>
            <div className="sub">未読のあるチャット</div>
            <Placeholder pane={cw} label="Chatwork" onSettings={() => onSettings('left')} />
            <div className="sub">自分のタスク</div>
            {!cw.error && cw.note === PLAIN_LOADING && <p className="note">{PLAIN_LOADING}</p>}
          </>
        )}
      </Section>}
      {shows('slack') && <Section sec="slack" title="Slack" {...fold('slack')} pane={slack}
        badges={slack.value ? [
          { text: `${slackMine}件`, title: '今日の自分あて（メンション・DM）' },
          ...(slackMentions ? [{ text: `@ ${slackMentions}`, strong: true, title: '今日のメンション' }] : []),
          ...(slackThreads ? [{ text: `返信 ${slackThreads}`, title: '今日の、自分が入っているスレッドへの返信' }] : []),
          ...(slackReacts ? [{ text: `反応 ${slackReacts}`, title: '昨日・今日の自分の投稿へのリアクション' }] : []),
        ] : undefined}
        open={{ label: 'Slack ↗', title: 'Slack のアプリを開きます（下のメッセージは、押すとその場で中身が見られます）', go: () => desk().openApp('slack') }}>
        {slack.value ? <Slack data={slack.value} profileId={slack.stamp?.profileId} onPeek={onPeek} /> : (
          <>
            <div className="sub">今日の自分あて（メンション・DM）</div>
            <Placeholder pane={slack} label="Slack" onSettings={() => onSettings('left')} />
          </>
        )}
      </Section>}
      {shows('notion') && <Section sec="notion" title="Notion" {...fold('notion')} pane={notion}
        badges={notion.value ? [{ text: `${notionCount}件` }] : undefined}
        open={{ label: 'Notion ↗', title: 'Notion のアプリを開きます（下のタスクは、押すとその場でページの中身が見られます）', go: () => desk().openApp('notion') }}>
        <div className="sub">自分が担当の未完了タスク</div>
        {notion.value ? <Notion lists={notion.value} profileId={notion.stamp?.profileId} onPeek={onPeek} /> : <Placeholder pane={notion} label="Notion" onSettings={() => onSettings('left')} />}
      </Section>}
    </aside>
  );
}
