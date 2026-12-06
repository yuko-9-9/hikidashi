// しごと机の画面全体：上の帯（日付・件数・アカウント）、左の欄、右の Claude／Muse Code／ログイン。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type { AccountKind, Profile, PublicSettings, SettingsPatch } from '../../shared/types';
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
import { XTerm } from './components/XTerm';
import type { TermHandle } from './components/XTerm';

type Tab = 'claude' | 'web' | 'muse' | 'login';
type Res = { text: string; err?: boolean };

// Claude に添える「今日の情報」。予定は、仕事場と同じ種類（会社なら会社）の取り込み先のものだけ添える
// （会社の Claude に個人の予定を、個人の Claude に会社の予定を渡さないため）
function contextFrom(left: LeftData, kind: AccountKind): string {
  const lines = [`参考：しごと机に出ている今日の情報（${new Date().toLocaleString('ja-JP')}時点）`];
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

function Shell({ settings, apply }: { settings: PublicSettings; apply(s: PublicSettings): void }) {
  const settingsRef = useRef<PublicSettings | null>(settings);
  settingsRef.current = settings;
  const left = useLeftData(settingsRef);
  const account = useMemo(() => makeAccount(settings), [settings]);
  const [now, setNow] = useState(() => new Date());
  const [tab, setTab] = useState<Tab>('claude');
  const [loginShown, setLoginShown] = useState(false);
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
  // その仕事場で出すタブ：Claude Code の仕事場は「Claude Code」（出す設定のとき）と「claude.ai」、claude.ai の画面の仕事場は「claude.ai」。個人は「Muse Code」も
  const chatOn = !web && ws?.chat !== false;
  const tabs: Tab[] = [...(chatOn ? ['claude' as Tab] : []), 'web', ...(museOn ? ['muse' as Tab] : [])];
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
        : { text: `しごと机が更新されました${commit ? `（${commit}）` : ''}。開き直すと反映されます。`, canGo: true })),
      a.onProblem(({ message }) => setUpdate({ text: message || '開き直せませんでした。', canGo: false })),
      a.onSettings(() => openSettings()),
    ];
    return () => { for (const off of offs) off(); };
  }, []);

  // タブを替えたら、その欄の入力か端末にフォーカスを移す
  const selectTab = (t: Tab) => {
    setTab(t);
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
    const s = await save({ activeProfile: id });
    settingsRef.current = s;
    apply(s);
    setWho('');
    // アカウントを替えたら、Claude 欄は新しい会話から。使用状況もそのアカウントで取り直す
    await claudeRef.current?.reset();
    setUsageEpoch((e) => e + 1);
    const p = s.profiles.find((x) => x.id === s.activeProfile);
    left.switchAccount(p ? p.name : '');
    // その仕事場に無いタブを開いていたら、最初のタブにする（上の tabs の効果で）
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
    setLoginHint(`「${p.name}」でログインします。ブラウザが開いたら、出ているアカウントが「${p.name}」で使いたいアカウントか確かめてから「許可」を押します（別のアカウントが出ているときは、ブラウザでそのアカウントに切り替えてから）。端末にログインできた旨が出たら「閉じる」。設定の「Claudeのアカウント」に、ログインしているアカウントが出ます。`);
    setDrawer(false);
    selectTab('login');
    await nextFrame();
    loginRef.current?.clear();
    loginRef.current?.start({ kind: 'login', profileId: p.id });
  };
  const closeLogin = async () => { await loginRef.current?.kill(); setLoginShown(false); selectTab(tabs[0]); };

  const applyAndKeep = (s: PublicSettings) => { settingsRef.current = s; apply(s); };

  const cwVal = showCw ? left.cw.value : null;
  const notionVal = showNotion ? left.notion.value : null;
  const counts = {
    cal: left.cal.value ? left.cal.value.events.length : '–',
    slack: showSlack && left.slack.value ? left.slack.value.items.length : '–',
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
            <span>予定 <b>{counts.cal}</b></span>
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
          {railOpen && <Rail left={left} now={now} onSettings={openSettings} onClose={() => toggleRail(false)} />}
          {railOpen && (
            <div className="rail-resizer" role="separator" aria-orientation="vertical" aria-label="左の欄の幅" aria-valuenow={railW} aria-valuemin={220} aria-valuemax={600}
              tabIndex={0} title="ドラッグで幅を変えます（ダブルクリックで元の幅）" style={{ left: railW - 3 }}
              onMouseDown={startResize} onKeyDown={keyResize} onDoubleClick={() => { setRailW(340); saveRail({ railWidth: 340 }); }} />
          )}
          <main className="work">
            <div className="tabs" role="tablist">
              {!railOpen && <button className="btn small rail-open" type="button" title="左の欄（今日の情報）を開きます（⌘\）" onClick={() => toggleRail(true)}>今日の情報 ›</button>}
              {chatOn && <button className="tab" role="tab" id="tab-claude" aria-selected={tab === 'claude'} aria-controls="p-claude" type="button"
                title="しごと机のチャット欄（Claude Code）。左の欄の内容を渡したり、Mac のファイルを扱ったりできます" onClick={() => selectTab('claude')}>Claude Code</button>}
              <button className="tab" role="tab" id={web ? 'tab-claude' : 'tab-web'} aria-selected={tab === 'web'} aria-controls="p-claude-web" type="button"
                title="claude.ai の画面（ブラウザやデスクトップアプリで話したチャットの続き・履歴）" onClick={() => selectTab('web')}>claude.ai</button>
              <button className="tab" role="tab" id="tab-muse" aria-selected={tab === 'muse'} aria-controls="p-muse" type="button" hidden={!museOn} onClick={() => selectTab('muse')}>Muse Code</button>
              <button className="tab" role="tab" id="tab-login" aria-selected={tab === 'login'} aria-controls="p-login" type="button" hidden={!loginShown} onClick={() => selectTab('login')}>ログイン</button>
            </div>
            <ClaudePanel ref={claudeRef} active={tab === 'claude' && chatOn} settings={settings} contextText={() => contextFrom(left, kind)}
              onShareCtx={async (on) => applyAndKeep(await save({ shareCtx: on }))}
              onOpenWeb={() => { if (ws) { desk().web.nav(ws.id, 'recents'); selectTab('web'); } }}
              onWs={async (patch) => applyAndKeep(await save({ profiles: settings.profiles.map((p) => (p.id === settings.activeProfile ? { ...p, ...patch } : p)) }))} />
            {ws && <WebClaudePanel active={tab === 'web'} visible={!drawer && !usageOpen && !resizing && !memoOpen} profile={ws} onUseCode={() => useCode(ws)} />}
            <MusePanel ref={museRef} active={tab === 'muse' && museOn} museOn={museOn} settings={settings} onShowMe={() => { if (museOn) selectTab('muse'); }}
              onPrefs={async (p) => {
                applyAndKeep(await save(p));
                // 今の会話にもすぐ合わせる（返事を待っているときは、次に送るときに合わせる）
                const r = await desk().muse.applyModel();
                return r.ok ? null : r.message || 'Muse Code のモデルを切り替えられませんでした。';
              }} />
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
