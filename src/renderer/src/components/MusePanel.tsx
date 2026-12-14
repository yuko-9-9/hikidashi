// Muse Code 欄：左に会話の一覧、右に会話のタブ。タブごとに別の会話を同時に進められる（中身は MuseChat）。
// 返事の途中のタブは閉じない。一覧では、いま返事を書いている会話をうすいマスタード色にする。
// Muse Code へのログインだけは、Muse Code を端末で開いてしてもらう（「ログインする」で、この欄の上に端末を出す）。
import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, Ref } from 'react';
import type { PublicSettings, SettingsPatch } from '../../../shared/types';
import { desk } from '../lib/format';
import { HistoryPanel } from './HistoryPanel';
import { MuseChat, MuseModelPick } from './MuseChat';
import type { ChatHandle, ChatState, ForkRequest } from './MuseChat';
import { XTerm } from './XTerm';
import type { TermHandle } from './XTerm';

export interface MuseHandle { focusView(): void; isBusy(): boolean }

// タブは6つまで（Muse Code の利用枠と、見失わないため）
export const MAX_TABS = 6;
interface TabInfo extends ChatState { id: string; initial?: { open?: string; text?: string; title?: string; draft?: string; fork?: { from: string; lastTurnId?: string; draft?: string } } }
let tabSeq = 0;
const newTabId = () => `m${Date.now().toString(36)}${(tabSeq += 1)}`;
const blankTab = (id: string, initial?: TabInfo['initial']): TabInfo => ({ id, title: '', logId: '', sessionId: '', busy: false, waiting: false, readonly: false, empty: !initial, initial });
// 一覧の会話と、タブの会話が同じか（Hikidashi の記録の id、または Muse Code の会話の id で見る）
const sameConv = (t: TabInfo, id: string, sessionId = '') => {
  const sid = sessionId || (id.startsWith('ms:') ? id.slice(3) : '');
  return (!!id && t.logId === id) || (!!sid && t.sessionId === sid);
};
const tabTitle = (t: TabInfo) => t.title || t.initial?.title || (t.initial?.text ? t.initial.text.slice(0, 30) : '新しい会話');
const FULL = `タブは${MAX_TABS}つまでです。使っていないタブを×で閉じてから開いてください。`;

function savedListOpen(): boolean {
  try { return localStorage.getItem('museList') !== '0'; } catch { return true; }
}

// 新しい会話：最初に送る内容を書くと、新しいタブで会話を始めてそのまま送る（claude.ai の「新しいチャット」のように）
function NewChatModal({ open, error, settings, onPrefs, onClose, onStart }: {
  open: boolean; error: string; settings: PublicSettings; onPrefs(p: SettingsPatch): Promise<string | null>; onClose(): void; onStart(text: string): void;
}) {
  const [t, setT] = useState('');
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    setT('');
    setTimeout(() => ref.current?.focus(), 0);
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  const go = () => { const q = t.trim(); if (q) onStart(q); };
  return (
    <div className="memo-bg" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="newchat" role="dialog" aria-modal="true" aria-labelledby="newchat-title">
        <h3 id="newchat-title">新しい会話</h3>
        <p className="help">最初に送る内容を書くと、新しいタブで会話を始めて Muse Code に送ります。ほかのタブの会話は、そのまま進みます。</p>
        <textarea ref={ref} rows={5} value={t} placeholder="何をしますか？（⌘Enterで始める）"
          onChange={(e) => setT(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); go(); } }} />
        <div className="row">
          <MuseModelPick settings={settings} onPrefs={onPrefs} disabled={false} />
          <span className="spacer" />
          <button className="btn" type="button" onClick={onClose}>やめる</button>
          <button className="btn primary" type="button" disabled={!t.trim()} onClick={go}>始める</button>
        </div>
        {error && <div className="err" role="alert">{error}</div>}
      </div>
    </div>
  );
}

export function MusePanel({ ref, active, settings, onPrefs }: {
  ref?: Ref<MuseHandle>;
  active: boolean;
  settings: PublicSettings;
  onPrefs(p: SettingsPatch): Promise<string | null>;
}) {
  const [tabs, setTabs] = useState<TabInfo[]>(() => [blankTab(newTabId())]);
  const [cur, setCur] = useState('');
  // 選んでいたタブが閉じたら、同じ位置のタブ（無ければ最後のタブ）にする
  const curIndex = useRef(0);
  const curTab = tabs.find((t) => t.id === cur) || tabs[Math.min(curIndex.current, tabs.length - 1)] || tabs[0];
  const curId = curTab ? curTab.id : '';
  curIndex.current = Math.max(0, tabs.findIndex((t) => t.id === curId));
  const [conn, setConn] = useState({ connected: false, version: '' });
  const [listOpen, setListOpenState] = useState(savedListOpen);
  const [newOpen, setNewOpen] = useState(false);
  const [newErr, setNewErr] = useState('');
  const [note, setNote] = useState('');
  const [stamp, setStamp] = useState(0);
  const [login, setLogin] = useState({ open: false, text: '' });
  const chats = useRef(new Map<string, ChatHandle>());
  const waiters = useRef(new Map<string, (msg: string | null) => void>());
  const opening = useRef(new Set<string>());   // 一覧から開いている途中の会話（二重に開かないため）
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const curRef = useRef(curId);
  curRef.current = curId;
  const termRef = useRef<TermHandle>(null);
  const stripRef = useRef<HTMLDivElement>(null);

  const focusChat = (id = curRef.current) => setTimeout(() => chats.current.get(id)?.focus(), 0);
  const activate = (id: string) => { setCur(id); curRef.current = id; focusChat(id); };
  useImperativeHandle(ref, () => ({ focusView: () => focusChat(), isBusy: () => tabsRef.current.some((t) => t.busy) }));

  // 前の画面（読み込み直す前）のタブの会話が残っていたら手放す
  useEffect(() => { desk().muse.closeAll(); }, []);
  useEffect(() => {
    const m = desk().muse;
    const offs = [
      m.onHost(({ version }) => setConn({ connected: true, version: version || '' })),
      m.onEnded(() => setConn({ connected: false, version: '' })),
      // 選んだモデルが断られて既定に戻ったら、画面の設定もそろえる
      m.onModelReset(() => { onPrefs({ museModel: '' }); }),
    ];
    return () => { for (const off of offs) off(); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 一覧を読み直す：会話ができた・名前が変わった・返事が終わったとき
  const listKey = tabs.filter((t) => t.logId).map((t) => `${t.logId}:${t.title}:${t.busy ? 1 : 0}`).join('|');
  useEffect(() => { setStamp((n) => n + 1); }, [listKey]);
  // 断られたことのお知らせは、少したったら消す
  useEffect(() => {
    if (!note) return undefined;
    const t = setTimeout(() => setNote(''), 6000);
    return () => clearTimeout(t);
  }, [note]);

  const setListOpen = (v: boolean) => {
    setListOpenState(v);
    try { localStorage.setItem('museList', v ? '1' : '0'); } catch { /* 覚えられなくても切り替えはする */ }
  };
  const onState = (slot: string, st: ChatState) => setTabs((ts) => ts.map((t) => (t.id === slot ? { ...t, ...st } : t)));
  const onInitialDone = (slot: string, msg: string | null) => {
    const w = waiters.current.get(slot);
    waiters.current.delete(slot);
    if (w) w(msg);
  };
  // 空いているタブ（何も話していない・返事を待っていない）。今のタブを先に使う
  const emptyTab = () => {
    const ts = tabsRef.current;
    return ts.find((t) => t.id === curRef.current && t.empty && !t.busy) || ts.find((t) => t.empty && !t.busy);
  };

  // 一覧から選んだとき：そのタブで開いていればそこへ。空いているタブがあればそこで、無ければ新しいタブで開く
  const pick = async (id: string, title = ''): Promise<string | null> => {
    const there = tabsRef.current.find((t) => sameConv(t, id));
    if (there) { activate(there.id); return null; }
    if (opening.current.has(id)) return null;
    const target = emptyTab();
    opening.current.add(id);
    try {
      if (target) {
        activate(target.id);
        const h = chats.current.get(target.id);
        return h ? await h.open(id, title) : 'この会話は開けませんでした。';
      }
      if (tabsRef.current.length >= MAX_TABS) return FULL;
      const back = curRef.current;
      const nid = newTabId();
      const done = new Promise<string | null>((resolve) => waiters.current.set(nid, resolve));
      setTabs((ts) => [...ts, blankTab(nid, { open: id, title })]);
      activate(nid);
      const msg = await done;
      if (msg) {
        // 開けなかったタブは片づけて、前のタブに戻る
        await desk().muse.close(nid);
        dropTab(nid);
        activate(back);
      }
      return msg;
    } finally { opening.current.delete(id); }
  };

  // 新しい会話の画面から：空いているタブで、無ければ新しいタブで始めて送る
  const startNew = async (text: string) => {
    const target = emptyTab();
    if (target) {
      setNewOpen(false);
      activate(target.id);
      await chats.current.get(target.id)?.startNew(text);
      return;
    }
    if (tabsRef.current.length >= MAX_TABS) { setNewErr(FULL); return; }
    setNewOpen(false);
    const nid = newTabId();
    setTabs((ts) => [...ts, blankTab(nid, { text })]);
    activate(nid);
  };
  const openNew = () => { setNewErr(''); setNewOpen(true); };

  // 分岐：新しいタブを作って、元のタブの会話を分岐して開く（最初の発言から書き直すときは、新しい会話の入力欄に入れるだけ）
  const forkTab = async (from: string, title: string, req: ForkRequest) => {
    if (tabsRef.current.length >= MAX_TABS) { setNote(FULL); return; }
    const back = curRef.current;
    const nid = newTabId();
    if (req.fresh) {
      setTabs((ts) => [...ts, blankTab(nid, { draft: req.draft || '', title: '新しい会話' })]);
      activate(nid);
      return;
    }
    const done = new Promise<string | null>((resolve) => waiters.current.set(nid, resolve));
    setTabs((ts) => [...ts, blankTab(nid, { title: `${title}（分岐）`, fork: { from, lastTurnId: req.lastTurnId, draft: req.draft } })]);
    activate(nid);
    const msg = await done;
    if (msg) {
      await desk().muse.close(nid);
      dropTab(nid);
      activate(back);
      setNote(msg);
    }
  };

  // タブを画面から除く（いつもタブが1つは残るように。選んでいたタブなら、同じ位置のタブに移る）
  const dropTab = (id: string) => {
    setTabs((ts) => { const r = ts.filter((x) => x.id !== id); return r.length ? r : [blankTab(newTabId())]; });
  };
  // タブを閉じる。返事の途中（許可や質問の答えを待っているときも）は閉じない
  const closeTab = async (id: string) => {
    const t = tabsRef.current.find((x) => x.id === id);
    if (!t) return;
    if (t.busy || chats.current.get(id)?.isBusy()) {
      activate(id);
      setNote(`「${tabTitle(t)}」は返事の途中なので閉じられません。止めてから閉じてください。`);
      return;
    }
    const r = await desk().muse.close(id);
    if (!r.ok) { setNote(r.message || 'タブを閉じられませんでした。'); return; }
    const wasCur = curRef.current === id;
    dropTab(id);
    if (wasCur) setTimeout(() => focusChat(), 0);
    setNote('');
  };

  // タブの上で ← → を押すと隣のタブへ
  const onTabKey = (e: ReactKeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const ts = tabsRef.current;
    const next = ts[(i + (e.key === 'ArrowLeft' ? -1 : 1) + ts.length) % ts.length];
    setCur(next.id);
    curRef.current = next.id;
    setTimeout(() => stripRef.current?.querySelector<HTMLButtonElement>(`#muse-tab-${next.id}`)?.focus(), 0);
  };

  // ログイン：Muse Code を端末で開く（ログインの画面は Muse Code が出す）
  const openLogin = async () => {
    setLogin({ open: true, text: '起動中…' });
    await new Promise((r) => setTimeout(r, 0));
    termRef.current?.refit();
    const ok = await termRef.current?.start({ kind: 'muse' });
    setLogin({ open: true, text: ok ? '動いています' : '開けませんでした' });
    termRef.current?.focus();
  };
  const closeLogin = async () => {
    await termRef.current?.kill();
    setLogin({ open: false, text: '' });
    focusChat();
  };

  // 一覧で印を付ける会話（Hikidashi の記録の id と、外の会話の id「ms:<id>」の両方で）
  const idsOf = (t: TabInfo) => [t.logId, t.sessionId ? `ms:${t.sessionId}` : ''].filter(Boolean);
  const running = tabs.filter((t) => t.busy).flatMap(idsOf);
  const openIds = tabs.flatMap(idsOf);
  return (
    <section className={`panel${active ? ' on' : ''}${listOpen ? ' list-open' : ''}`} id="p-muse" role="tabpanel" aria-labelledby="tab-muse">
      <div className="muse-side" hidden={!listOpen}>
        <HistoryPanel kind="muse" docked open={false} active={active} stamp={stamp} current={tabs.find((t) => t.id === curId)?.logId || ''}
          openIds={openIds} running={running} onNew={openNew} onFold={() => setListOpen(false)}
          onClose={() => setListOpen(false)} onPick={pick}
          onRemoved={(id, sid) => {
            // 一覧から消した会話をタブで開いていたら、そのタブも閉じる（返事の途中のタブは、一覧で消せないようにしている）
            for (const t of tabsRef.current.filter((x) => sameConv(x, id, sid))) if (!t.busy) closeTab(t.id);
          }}
          onRenamed={() => setStamp((n) => n + 1)} />
      </div>
      <div className="muse-main">
        <div className="muse-tabs" ref={stripRef}>
          {!listOpen && <button className="btn small" type="button" title="会話の一覧を出します" onClick={() => setListOpen(true)}>一覧</button>}
          <div className="mtab-list" role="tablist" aria-label="Muse Codeの会話のタブ">
            {tabs.map((t, i) => {
              const title = tabTitle(t);
              const state = t.busy ? (t.waiting ? '許可・答えを待っています' : '返事を書いています') : '';
              return (
                <div key={t.id} className={`mtab${t.id === curId ? ' on' : ''}${t.busy ? ' busy' : ''}${t.waiting ? ' wait' : ''}`}>
                  <button className="mtab-btn" type="button" role="tab" id={`muse-tab-${t.id}`} aria-selected={t.id === curId} aria-controls={`muse-pane-${t.id}`}
                    tabIndex={t.id === curId ? 0 : -1} title={state ? `${title}（${state}）` : title}
                    onClick={() => activate(t.id)} onKeyDown={(e) => onTabKey(e, i)}>
                    {t.busy && <span className="mtab-dot" role="img" aria-label={state} />}
                    <span className="mtab-title">{title}</span>
                  </button>
                  <button className="mtab-x" type="button" aria-label={`「${title}」のタブを閉じる`} aria-disabled={t.busy}
                    title={t.busy ? '返事の途中なので閉じられません（止めてから閉じます）' : 'タブを閉じる（会話は一覧に残ります）'}
                    onClick={() => closeTab(t.id)}>×</button>
                </div>
              );
            })}
          </div>
          <button className="mtab-new" type="button" aria-label="新しい会話" title={tabs.length >= MAX_TABS ? FULL : '新しい会話をタブで始めます'} onClick={openNew}>＋</button>
          {note && <span className="mtab-note" role="status">{note}</span>}
        </div>
        {tabs.map((t) => (
          <MuseChat key={t.id} slot={t.id} visible={t.id === curId && !login.open} conn={conn} settings={settings} onPrefs={onPrefs}
            ref={(h) => { if (h) chats.current.set(t.id, h); else chats.current.delete(t.id); }}
            onState={onState} onLogin={openLogin} onFork={forkTab} initial={t.initial} onInitialDone={onInitialDone} />
        ))}
        <div className="muse-login" hidden={!login.open}>
          <div className="term-bar">
            <b>Muse Code にログイン</b>
            <span className="where">Muse Code を端末で開きました。案内に沿ってログインし、終わったら「閉じる」を押してください（Muse Code の端末を終了します）。</span>
            <span className="state">{login.text}</span>
            <button className="btn" type="button" onClick={closeLogin}>閉じる</button>
          </div>
          <div className="termwrap"><XTerm id="muse" ref={termRef} onExit={() => setLogin((l) => ({ ...l, text: '終了しました' }))} /></div>
        </div>
      </div>
      <NewChatModal open={newOpen} error={newErr} settings={settings} onPrefs={onPrefs} onClose={() => setNewOpen(false)} onStart={startNew} />
    </section>
  );
}
