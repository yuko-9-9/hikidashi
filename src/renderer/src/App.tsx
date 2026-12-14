// Hikidashi の画面全体：上の帯（日付・件数・アカウント）、左の欄、右の Claude／Muse Code／ログイン。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type { AccountKind, Profile, PublicSettings, RailKey, SettingsPatch, ThemeMode } from '../../shared/types';
import { AccountContext, AcctChip, makeAccount } from './lib/account';
import { desk, DOW, hm, KIND_LABEL, nextFrame, ymd } from './lib/format';
import { useLeftData } from './lib/useLeftData';
import { applyColors } from './lib/colors';
import { newWorkspace, toCode } from './lib/workspace';
import type { LeftData } from './lib/useLeftData';
import { Rail } from './components/Rail';
import { ClaudePanel } from './components/ClaudePanel';
import type { ClaudeHandle } from './components/ClaudePanel';
import { MusePanel } from './components/MusePanel';
import { WebClaudePanel } from './components/WebClaudePanel';
import type { MuseHandle } from './components/MusePanel';
import { UsagePopover } from './components/UsagePopover';
import { SettingsDrawer } from './components/SettingsDrawer';
import { MemoModal } from './components/MemoModal';
import { moveTab, orderOf, tabsOf } from './lib/workspace';
import type { TabKey } from './lib/workspace';
import { PeekModal } from './components/PeekModal';
import { ShellPanel } from './components/ShellPanel';
import type { Peek } from './components/PeekModal';
import { XTerm } from './components/XTerm';
import type { TermHandle } from './components/XTerm';

type Tab = TabKey | 'login';
const TAB_LABEL: Record<TabKey, string> = { claude: 'Claude Code', web: 'claude.ai', duet: 'Claude Duet', shell: 'ターミナル', muse: 'Muse Code' };
const PANEL_OF: Record<TabKey, string> = { claude: 'p-claude', web: 'p-claude-web', duet: 'p-duet', shell: 'p-shell', muse: 'p-muse' };
// 仕事場ごとのタブを、この Mac のこの画面に覚えておく（設定ファイルには書かない）
const TABS_KEY = 'shigoto.tabs';
function readTabs(): Record<string, Tab> {
  try {
    const j = JSON.parse(localStorage.getItem(TABS_KEY) || '{}');
    const out: Record<string, Tab> = {};
    if (j && typeof j === 'object') for (const [k, v] of Object.entries(j)) if (v === 'claude' || v === 'web' || v === 'muse' || v === 'duet' || v === 'shell') out[k] = v;
    return out;
  } catch { return {}; }
}
function keepTabs(t: Record<string, Tab>): void { try { localStorage.setItem(TABS_KEY, JSON.stringify(t)); } catch { /* 覚えられなくても動く */ } }
type Res = { text: string; err?: boolean };

// Claude に添える「今日の情報」。予定は、仕事場と同じ種類（会社なら会社）の取り込み先のものだけ添える
// （会社の Claude に個人の予定を、個人の Claude に会社の予定を渡さないため）
function contextFrom(left: LeftData, kind: AccountKind): string {
  const lines = [`参考：Hikidashi に出ている今日の情報（${new Date().toLocaleString('ja-JP')}時点）`];
  const cal = left.cal.value;
  const same = new Set((cal?.sources || []).filter((x) => x.kind === kind).map((x) => x.src));
  const events = cal ? cal.events.filter((e) => e.src && same.has(e.src)) : null;
  const cw = left.cw.value;
  const notion = left.notion.value;
  if (events) {
    lines.push('予定：');
    if (!events.length) lines.push('- なし');
    for (const ev of events) {
      const s = new Date(ev.start);
      const e = ev.end ? new Date(ev.end) : null;
      lines.push(`- ${ev.allDay ? '終日' : hm(s) + (e ? `〜${hm(e)}` : '')} ${ev.title}`);
    }
  }
  if (cw) {
    lines.push(`Chatworkの未読：${cw.rooms.length ? cw.rooms.map((r) => `${r.name}（${r.unread}件）`).join('、') : 'なし'}`);
    lines.push('Chatworkの自分のタスク：');
    if (!cw.tasks.length) lines.push('- なし');
    for (const t of cw.tasks) lines.push(`- ${t.body.slice(0, 80)}${t.limit ? `（期限 ${new Date(t.limit * 1000).toLocaleDateString('ja-JP')}）` : ''}`);
  }
  const slack = left.slack.value;
  if (slack && left.shown('slack')) {
    lines.push('Slackの今日の自分あて：');
    if (!slack.items.length) lines.push('- なし');
    for (const m of slack.items.slice(0, 10)) lines.push(`- ${m.author}${m.channel ? `（${m.channel}）` : ''}：${m.text.slice(0, 80)}`);
  }
  if (notion) {
    lines.push('Notionの担当タスク：');
    const all = notion.flatMap((s) => s.items || []);
    if (!all.length) lines.push('- なし');
    for (const t of all) lines.push(`- ${t.title}（${t.status || '未設定'}${t.due ? `、期日 ${t.due.slice(0, 10)}` : ''}）`);
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

// 明るい表示・暗い表示の切り替え。「明るい」「暗い」の2つのボタンで、いまの表示の方が押されている
// （Mac の設定に合わせるのは、設定の「見た目」から）
function ThemeSwitch({ mode, onSet }: { mode: ThemeMode; onSet(m: ThemeMode): void }) {
  const mq = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  const [dark, setDark] = useState(() => !!mq?.matches);
  useEffect(() => {
    if (!mq) return undefined;
    const on = () => setDark(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const sys = mode === 'system' ? '（いまは Mac の設定に合わせています）' : '';
  return (
    <span className="theme-seg" role="group" aria-label="画面の明るさ">
      <button type="button" aria-pressed={!dark} title={`明るい表示にします${!dark ? sys : ''}`} onClick={() => onSet('light')}>明るい</button>
      <button type="button" aria-pressed={dark} title={`暗い表示にします${dark ? sys : ''}`} onClick={() => onSet('dark')}>暗い</button>
    </span>
  );
}

// タブの説明（マウスを乗せる・キーボードで選ぶと出る）
const TAB_TIPS: Record<'claude' | 'web' | 'muse' | 'duet' | 'shell', { head: string; points: string[] }> = {
  claude: {
    head: 'Hikidashi のチャット欄（Claude Code）',
    points: [
      '左の欄の今日の予定・未読・タスクを渡して、「今日何からやる？」と聞ける',
      'Mac のファイルを読んだり作ったりできる（その都度、許可を聞きます）',
      'Code タブやターミナルで話した Claude Code の会話の続きができる',
    ],
  },
  web: {
    head: 'claude.ai をそのまま開きます',
    points: [
      'ブラウザやデスクトップアプリで話したチャットの続きと履歴が見られる',
      'プロジェクトやアーティファクトなど、claude.ai の機能がそのまま使える',
      'ログインは仕事場ごとに残り、ほかの仕事場やブラウザとは混ざらない',
    ],
  },
  muse: {
    head: 'Muse Code（Meta）',
    points: [
      '会話（LINE風）をタブでいくつも開いて、同時に進められる',
      '左に会話の一覧。いま返事を書いている会話は、うすいマスタード色',
      'モデルと考える深さを、会話の下で選べる',
      '個人の仕事場だけに出す（会社の情報は渡さない）',
    ],
  },
  duet: {
    head: 'Claude Duet（claude.ai の中の、先回りして動く Claude）',
    points: [
      'claude.ai の Claude Duet を、「claude.ai」のタブとは別に開いておける',
      'ログインは同じ仕事場の「claude.ai」のタブと同じ',
      'Duet の画面で「このページを最初に開く」を押すと、次からそこが開く',
      '使えるのは Pro・Max・Ultra のプランで招待された人（Team・Enterprise はまだ）',
    ],
  },
  shell: {
    head: 'ターミナル（Hikidashi の中のシェル）',
    points: [
      'ふだんのターミナルと同じシェルで、コマンドを打てる',
      '仕事場ごとに別々で、タブを替えても続きのまま',
      '上の「〇〇で開く」で、Warp などの外のターミナルでも同じフォルダを開ける',
    ],
  },
};
function TabTip({ id, tip }: { id: string; tip: { head: string; points: string[] } }) {
  return (
    <div className="tab-tip" id={id} role="tooltip">
      <div className="tab-tip-head">{tip.head}</div>
      <ul>{tip.points.map((p) => <li key={p}>{p}</li>)}</ul>
    </div>
  );
}

function Shell({ settings, apply }: { settings: PublicSettings; apply(s: PublicSettings): void }) {
  const settingsRef = useRef<PublicSettings | null>(settings);
  settingsRef.current = settings;
  const left = useLeftData(settingsRef);
  const account = useMemo(() => makeAccount(settings), [settings]);
  const [now, setNow] = useState(() => new Date());
  // 開いているタブは仕事場ごとに覚える（会社と個人を行き来しても、戻ったら前のタブのまま）。開き直しても残す
  const tabByWs = useRef<Record<string, Tab>>(readTabs());
  const [tab, setTab] = useState<Tab>(() => tabByWs.current[settings.activeProfile] || 'claude');
  // 仕事場ごとの、Claude Code のタブで開いていた会話（戻ったら同じ会話を開き直す）
  const convByWs = useRef<Record<string, string>>({});
  const [peek, setPeek] = useState<Peek | null>(null);
  // タブの並び替え（ドラッグ中のタブと、落とす場所）。並びは仕事場ごとに保存し、選んでいるタブは変えない
  const [dragTab, setDragTab] = useState<TabKey | null>(null);
  const [drop, setDrop] = useState<{ t: TabKey; after: boolean } | null>(null);
  const endDrag = () => { setDragTab(null); setDrop(null); };
  const [loginShown, setLoginShown] = useState(false);
  const [loginFor, setLoginFor] = useState('');   // ログインの端末を開いた仕事場（ほかの仕事場ではタブを出さない）
  const [loginHint, setLoginHint] = useState('');
  const [drawer, setDrawer] = useState(false);
  const [drawerFocus, setDrawerFocus] = useState('');
  const openSettings = (section = '') => { setDrawerFocus(section); setDrawer(true); };
  const [usageOpen, setUsageOpen] = useState(false);
  const [memoOpen, setMemoOpen] = useState(false);
  const [usageEpoch, setUsageEpoch] = useState(0);
  const [who, setWho] = useState('');
  const [update, setUpdate] = useState<{ text: string; canGo: boolean } | null>(null);
  const claudeRef = useRef<ClaudeHandle>(null);
  const museRef = useRef<MuseHandle>(null);
  const loginRef = useRef<TermHandle>(null);

  const save = useCallback(async (patch: SettingsPatch) => desk().settings.save(patch), []);
  const kind = account.kindOf();
  const ws = account.profileOf();
  const web = ws?.claude === 'web';
  const museOn = !!ws?.muse;
    const chatOn = !web && ws?.chat !== false;
  const tabs: Tab[] = ws ? tabsOf(ws) : ['web'];
  const tabsKey = tabs.join(',');
  useEffect(() => { if (tab !== 'login' && !tabs.includes(tab)) setTab(tabs[0]); }, [tabsKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 左の欄：幅（ドラッグで変える）と、開け閉め（⌘\ でも）
  const [railW, setRailW] = useState(settings.railWidth || 340);
  const [railOpen, setRailOpen] = useState(settings.railOpen !== false);
  const [resizing, setResizing] = useState(false);
  const railWRef = useRef(railW);
  railWRef.current = railW;
  const clampW = (n: number) => Math.min(600, Math.max(220, Math.round(n)));
  const saveRail = async (patch: SettingsPatch) => { const s2 = await save(patch); settingsRef.current = s2; apply(s2); };
  const toggleRail = (open = !railOpen) => { setRailOpen(open); saveRail({ railOpen: open }); };
  // 左の欄の欄をたたむ・開く（覚えておく）
  const [folded, setFolded] = useState<RailKey[]>(settings.railFolded || []);
  const foldedRef = useRef(folded);
  foldedRef.current = folded;
  const toggleFold = (k: RailKey) => {
    const cur = foldedRef.current;
    const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
    foldedRef.current = next;
    setFolded(next);
    saveRail({ railFolded: next });
  };
  // タブの説明（マウスを乗せると出る）。claude.ai の画面は上に重なるので、説明を出しているあいだは引っ込める
  const [tip, setTip] = useState<Tab | ''>('');
  const tipTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tipOn = (t: Tab) => { clearTimeout(tipTimer.current); tipTimer.current = setTimeout(() => setTip(t), 450); };
  const tipOff = () => { clearTimeout(tipTimer.current); setTip(''); };
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = railWRef.current;
    setResizing(true);  // ドラッグ中は claude.ai の画面を引っ込める（重なっているとマウスの動きが届かないため）
    const move = (ev: MouseEvent) => { const w = clampW(w0 + ev.clientX - x0); railWRef.current = w; setRailW(w); };
    const up = () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.classList.remove('resizing');
      setResizing(false);
      saveRail({ railWidth: railWRef.current });
    };
    document.body.classList.add('resizing');
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
  };
  const keyResize = (e: React.KeyboardEvent) => {
    const d = e.key === 'ArrowLeft' ? -20 : e.key === 'ArrowRight' ? 20 : 0;
    if (!d) return;
    e.preventDefault();
    const w = clampW(railWRef.current + d);
    setRailW(w);
    saveRail({ railWidth: w });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.metaKey && e.key === '\\') { e.preventDefault(); toggleRail(); } };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  const showCw = !!ws?.left.includes('chatwork');
  const showNotion = !!ws?.left.includes('notion');
  const showSlack = !!ws?.left.includes('slack') && ws?.claude === 'code';

  // 画面の色を、選んでいるアカウントの種類に合わせる。自分で選んだ色があれば当てる
  useEffect(() => { document.body.dataset.acct = kind; }, [kind]);
  const colorKey = JSON.stringify(settings.colors || {});
  useEffect(() => { applyColors(settings.colors || {}); }, [colorKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 起動：左の欄を読み、時計を動かす。日付が変わったら予定を読み直す
  useEffect(() => {
    left.start();
    let today = ymd(new Date());
    const timer = setInterval(() => {
      const d = new Date();
      setNow(d);
      if (ymd(d) !== today) { today = ymd(d); left.loadCalendar(); }
    }, 30000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const a = desk().app;
    const offs = [
      desk().claude.onAccount(({ profileId, email, organization, plan }) => {
        if (profileId !== settingsRef.current?.activeProfile) return;
        setWho([email, organization, plan].filter(Boolean).join(' / '));
      }),
      a.onChanged(({ commit, missing }) => setUpdate(missing && missing.length
        ? { text: `部品が増えました（${missing.join('、')}）。ターミナルで npm install をしてから開き直してください。`, canGo: false }
        : { text: `Hikidashi が更新されました${commit ? `（${commit}）` : ''}。開き直すと反映されます。`, canGo: true })),
      a.onProblem(({ message }) => setUpdate({ text: message || '開き直せませんでした。', canGo: false })),
      a.onSettings(() => openSettings()),
    ];
    return () => { for (const off of offs) off(); };
  }, []);

  // タブを替えたら、その欄の入力か端末にフォーカスを移す
  const selectTab = (t: Tab) => {
    setTab(t);
    if (t !== 'login') { tabByWs.current[settingsRef.current?.activeProfile || ''] = t; keepTabs(tabByWs.current); }
    if (t === 'muse') museRef.current?.focusView();
    if (t === 'login') setTimeout(() => { loginRef.current?.refit(); loginRef.current?.focus(); }, 0);
  };

  // 開き直す：このフォルダのいまのコードを組み立て直して起動し直す
  const relaunch = async (out: (r: Res) => void) => {
    if (claudeRef.current?.isBusy() || museRef.current?.isBusy()) { out({ text: '返事の途中です。止めてから開き直してください。', err: true }); return; }
    out({ text: '組み立て直しています（数十秒かかることがあります）…' });
    const r = await desk().app.relaunch();
    if (!r.ok) out({ text: r.message || '開き直せませんでした。', err: true });
  };

  const changeProfile = async (id: string) => {
    // いまの仕事場のタブと会話を覚えておく
    const from = settingsRef.current?.activeProfile || '';
    if (from) {
      if (tab !== 'login') tabByWs.current[from] = tab;
      convByWs.current[from] = claudeRef.current?.currentId() || '';
      keepTabs(tabByWs.current);
    }
    const s = await save({ activeProfile: id });
    settingsRef.current = s;
    apply(s);
    setWho('');
    const p = s.profiles.find((x) => x.id === s.activeProfile);
    // 行き先の仕事場で前に開いていたタブに戻す（その仕事場に無いタブなら最初のタブ）
    if (p) {
      const list: Tab[] = tabsOf(p);
      const back = tabByWs.current[p.id];
      setTab(back && list.includes(back) ? back : list[0]);
    }
    // Claude Code のタブは、その仕事場で前に開いていた会話に戻す（無ければ新しい会話）。使用状況もそのアカウントで取り直す
    const conv = p ? convByWs.current[p.id] : '';
    if (conv) await claudeRef.current?.restore(conv); else await claudeRef.current?.reset();
    setUsageEpoch((e) => e + 1);
    left.switchAccount(p ? p.name : '');
  };

  // 会社か個人の仕事場を足して、そこに切り替える
  const addWorkspace = async (k: AccountKind) => {
    const p = newWorkspace(k);
    const s = await save({ profiles: [...settings.profiles, p] });
    settingsRef.current = s;
    apply(s);
    await changeProfile(p.id);
  };
  // 仕事場の Claude を Claude Code にする（claude.ai の画面から戻すとき）
  const useCode = async (p: Profile) => {
    applyAndKeep(await save({ profiles: settings.profiles.map((x) => (x.id === p.id ? { ...x, ...toCode(x) } : x)) }));
    left.loadAll();
  };

  const openLogin = async (p: Profile) => {
    if (loginRef.current?.isRunning()) { await loginRef.current.kill(); await new Promise((r) => setTimeout(r, 300)); }
    setLoginShown(true);
    setLoginFor(p.id);
    setLoginHint(`「${p.name}」でログインします。ブラウザが開いたら、出ているアカウントが「${p.name}」で使いたいアカウントか確かめてから「許可」を押します（別のアカウントが出ているときは、ブラウザでそのアカウントに切り替えてから）。端末にログインできた旨が出たら「閉じる」。設定の「Claudeのアカウント」に、ログインしているアカウントが出ます。`);
    setDrawer(false);
    selectTab('login');
    await nextFrame();
    loginRef.current?.clear();
    loginRef.current?.start({ kind: 'login', profileId: p.id });
  };
  const closeLogin = async () => { await loginRef.current?.kill(); setLoginShown(false); selectTab(tabs[0]); };

  const applyAndKeep = (s: PublicSettings) => { settingsRef.current = s; apply(s); };
  const closePeek = useCallback(() => setPeek(null), []);
  const reorderTabs = async (t: TabKey, target: TabKey, after: boolean) => {
    const cur = settingsRef.current;
    const p = cur?.profiles.find((x) => x.id === cur.activeProfile);
    if (!cur || !p) return;
    const next = moveTab(orderOf(p), t, target, after);
    applyAndKeep(await save({ profiles: cur.profiles.map((x) => (x.id === p.id ? { ...x, tabOrder: next } : x)) }));
  };

  const cwVal = showCw ? left.cw.value : null;
  const notionVal = showNotion ? left.notion.value : null;
  const counts = {
    cal: left.cal.value ? left.cal.value.events.length : '–',
    slack: showSlack && left.slack.value ? left.slack.value.items.filter((m) => m.kind === 'mention' || m.kind === 'dm').length : '–',
    cw: cwVal ? cwVal.unreadTotal : '–',
    task: notionVal || cwVal
      ? (notionVal || []).reduce((n, x) => n + (x.items ? x.items.length : 0), 0) + (cwVal ? cwVal.tasks.length : 0)
      : '–',
  };

  return (
    <AccountContext.Provider value={account}>
      <div className="app">
        <header className="top">
          <div className="date">
            <span className="day">{`${now.getMonth() + 1}月${now.getDate()}日`}</span>
            <span className="dow">{`${DOW[now.getDay()]}曜日`}</span>
            <span className="clock">{hm(now)}</span>
          </div>
          <div className="counts" aria-live="polite">
            {ws?.showCal !== false && <span>予定 <b>{counts.cal}</b></span>}
            {showCw && <span>未読 <b>{counts.cw}</b></span>}
            {showSlack && <span>Slack <b>{counts.slack}</b></span>}
            {(showCw || showNotion) && <span>担当タスク <b>{counts.task}</b></span>}
          </div>
          <div className="top-actions">
            {/* 仕事場の切り替え：会社と個人のボタン（多いときは選ぶ欄） */}
            <span className="account-label" id="ws-label">仕事場</span>
            {settings.profiles.length <= 4 ? (
              <span className="ws-switch" role="group" aria-labelledby="ws-label">
                {settings.profiles.map((p) => (
                  <button key={p.id} type="button" className={account.kindOf(p.id)} aria-pressed={p.id === settings.activeProfile}
                    title={`${KIND_LABEL[account.kindOf(p.id)]}の仕事場：${p.claude === 'code' ? 'Claude Code' : 'claude.ai の画面'}${p.muse ? '・Muse Code' : ''}`}
                    onClick={() => { if (p.id !== settings.activeProfile) changeProfile(p.id); }}>{p.name}</button>
                ))}
                {/* 会社か個人の仕事場がまだ無いときは、ここから足せる */}
                {(['work', 'personal'] as AccountKind[]).filter((k) => !settings.profiles.some((p) => account.kindOf(p.id) === k)).map((k) => (
                  <button key={k} type="button" className="add" title={`${KIND_LABEL[k]}の仕事場を足して切り替えます（設定でいつでも変えられます）`}
                    onClick={() => addWorkspace(k)}>{`＋${KIND_LABEL[k]}`}</button>
                ))}
              </span>
            ) : (
              <label className="account">
                <span aria-hidden="true"><AcctChip id="acct-chip" text={(k) => k} /></span>
                <select id="profile" aria-labelledby="ws-label" title={`${KIND_LABEL[kind]}の仕事場`} value={settings.activeProfile} onChange={(e) => changeProfile(e.target.value)}>
                  {settings.profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
            )}
            <span className="account-who">{who}</span>
            <ThemeSwitch mode={settings.theme || 'system'} onSet={async (m) => applyAndKeep(await save({ theme: m }))} />
            <button className="btn" type="button" title="Macの「メモ」アプリのメモを見る・書く" onClick={() => setMemoOpen(true)}>メモ</button>
            <button className="btn" id="usage-btn" type="button" aria-expanded={usageOpen} aria-controls="usage-pop" onClick={() => setUsageOpen((o) => !o)}>使用状況</button>
            <button className="btn" type="button" onClick={() => openSettings()}>設定</button>
          </div>
        </header>
        {update && (
          <div className="update-bar" role="status">
            <span id="update-text">{update.text}</span>
            <button className="btn small primary" type="button" disabled={!update.canGo}
              onClick={() => relaunch((r) => setUpdate({ text: r.text, canGo: !!r.err }))}>開き直して最新にする</button>
            <button className="btn small" type="button" onClick={() => setUpdate(null)}>あとで</button>
          </div>
        )}
        <UsagePopover open={usageOpen} onClose={() => setUsageOpen(false)} epoch={usageEpoch} />

        <div className="body" style={{ gridTemplateColumns: railOpen ? `${railW}px 1fr` : '1fr' }}>
          {railOpen && <Rail left={left} now={now} onSettings={openSettings} onClose={() => toggleRail(false)} folded={folded} onFold={toggleFold} onPeek={setPeek} />}
          {railOpen && (
            <div className="rail-resizer" role="separator" aria-orientation="vertical" aria-label="左の欄の幅" aria-valuenow={railW} aria-valuemin={220} aria-valuemax={600}
              tabIndex={0} title="ドラッグで幅を変えます（ダブルクリックで元の幅）" style={{ left: railW - 3 }}
              onMouseDown={startResize} onKeyDown={keyResize} onDoubleClick={() => { setRailW(340); saveRail({ railWidth: 340 }); }} />
          )}
          <main className="work">
            <div className="tabs" role="tablist">
              {!railOpen && <button className="btn small rail-open" type="button" title="左の欄（今日の情報）を開きます（⌘\）" onClick={() => toggleRail(true)}>今日の情報 ›</button>}
              {tabs.filter((t): t is TabKey => t !== 'login').map((t) => {
                const id = t === 'web' && web ? 'tab-claude' : `tab-${t}`;
                const hint = drop && drop.t === t ? (drop.after ? ' drop-after' : ' drop-before') : '';
                return (
                  <span key={t} className={`tab-wrap${dragTab === t ? ' dragging' : ''}${hint}`}
                    onMouseEnter={() => { if (!dragTab) tipOn(t); }} onMouseLeave={tipOff} onFocus={() => tipOn(t)} onBlur={tipOff}
                    onDragOver={(e) => {
                      if (!dragTab || dragTab === t) return;
                      e.preventDefault();
                      const r = e.currentTarget.getBoundingClientRect();
                      const after = e.clientX > r.left + r.width / 2;
                      if (!drop || drop.t !== t || drop.after !== after) setDrop({ t, after });
                    }}
                    onDrop={(e) => { e.preventDefault(); if (dragTab && drop) reorderTabs(dragTab, drop.t, drop.after); endDrag(); }}>
                    <button className="tab" role="tab" id={id} aria-selected={tab === t} aria-controls={PANEL_OF[t]} aria-describedby={`tip-${t}`} type="button"
                      draggable title="ドラッグで並びを変えられます（⌥← ⌥→ でも）"
                      onDragStart={(e) => { tipOff(); setDragTab(t); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t); }}
                      onDragEnd={endDrag}
                      onKeyDown={(e) => {
                        if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
                        e.preventDefault();
                        const vis = tabs.filter((x): x is TabKey => x !== 'login');
                        const i = vis.indexOf(t);
                        const j = e.key === 'ArrowLeft' ? i - 1 : i + 1;
                        if (j < 0 || j >= vis.length) return;
                        reorderTabs(t, vis[j], e.key === 'ArrowRight');
                        requestAnimationFrame(() => document.getElementById(id)?.focus());
                      }}
                      onClick={() => { tipOff(); selectTab(t); }}>{TAB_LABEL[t]}</button>
                    {tip === t && !dragTab && <TabTip id={`tip-${t}`} tip={TAB_TIPS[t]} />}
                  </span>
                );
              })}
              <button className="tab" role="tab" id="tab-login" aria-selected={tab === 'login'} aria-controls="p-login" type="button" hidden={!loginShown || loginFor !== settings.activeProfile} onClick={() => selectTab('login')}>ログイン</button>
            </div>
            <ClaudePanel ref={claudeRef} active={tab === 'claude' && chatOn} settings={settings} contextText={() => contextFrom(left, kind)}
              onShareCtx={async (on) => applyAndKeep(await save({ shareCtx: on }))}
              onOpenWeb={() => { if (ws) { desk().web.nav(ws.id, 'recents'); selectTab('web'); } }}
              onOpenUrl={(u) => { if (ws) desk().web.go(ws.id, u).then((r) => { if (r.ok) selectTab('web'); }).catch(() => {}); }}
              onWs={async (patch) => applyAndKeep(await save({ profiles: settings.profiles.map((p) => (p.id === settings.activeProfile ? { ...p, ...patch } : p)) }))} />
            {ws && <WebClaudePanel active={tab === 'web'} visible={!drawer && !usageOpen && !resizing && !memoOpen && !tip && !peek} profile={ws} onUseCode={() => useCode(ws)} />}
            {ws && ws.duet !== false && <WebClaudePanel slot="duet" active={tab === 'duet'} visible={!drawer && !usageOpen && !resizing && !memoOpen && !tip && !peek} profile={ws} onUseCode={() => useCode(ws)} onSaved={() => { desk().settings.get().then(applyAndKeep).catch(() => {}); }} />}
            <MusePanel ref={museRef} active={tab === 'muse' && museOn} settings={settings}
              onPrefs={async (p) => {
                applyAndKeep(await save(p));
                // 今の会話にもすぐ合わせる（返事を待っているときは、次に送るときに合わせる）
                const r = await desk().muse.applyModel();
                return r.ok ? null : r.message || 'Muse Code のモデルを切り替えられませんでした。';
              }} />
            <ShellPanel active={tab === 'shell' && ws?.term !== false} settings={settings} onSettings={() => openSettings('ai')} />
            <section className={`panel${tab === 'login' ? ' on' : ''}`} id="p-login" role="tabpanel" aria-labelledby="tab-login">
              <div className="term-bar">
                <span className="where">{loginHint}</span>
                <span className="spacer" />
                <button className="btn" type="button" onClick={closeLogin}>閉じる</button>
              </div>
              <div className="termwrap"><XTerm id="login" ref={loginRef} /></div>
            </section>
          </main>
        </div>
      </div>
      <MemoModal open={memoOpen} onClose={() => setMemoOpen(false)} />
      <PeekModal peek={peek} settings={settings} onClose={closePeek} onSettings={(sec) => { setPeek(null); openSettings(sec); }} />
      <SettingsDrawer open={drawer} focus={drawerFocus} onClose={() => setDrawer(false)} settings={settings} save={save} apply={applyAndKeep}
        viaClaudeNotion={left.viaClaude('notion')} onLogin={openLogin}
        onReloadNotion={() => left.loadNotion()} onLoadAll={() => left.loadAll()} onLoadCalendar={() => left.loadCalendar()} onRelaunch={relaunch} />
    </AccountContext.Provider>
  );
}

export function App() {
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  useEffect(() => { desk().settings.get().then(setSettings); }, []);
  if (!settings) return null;
  return <Shell settings={settings} apply={setSettings} />;
}
