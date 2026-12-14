// 設定：はじめにやること（仕事場・予定・この仕事場の左の欄）と、必要なときだけ触るもの。
import { useEffect, useRef, useState } from 'react';
import type { AccountKind, ClaudeAuthStatus, ClaudeMode, ColorKey, ColorPrefs, LeftKind, Profile, PublicSettings, SecretName, SettingsPatch, TermApp, TermAppInfo, ThemeMode } from '../../../shared/types';
import { AcctChip, useAccount } from '../lib/account';
import { applyColors, COLOR_LABEL, DEFAULT_COLORS } from '../lib/colors';
import { desk, KIND_LABEL } from '../lib/format';
import { newWorkspace, toCode, toWeb } from '../lib/workspace';

type Res = { text: string; err?: boolean };
// 設定の上の、項目へ飛ぶボタン
const SET_NAV: [string, string][] = [['ws', '仕事場'], ['cal', '予定'], ['left', '左の欄'], ['ai', 'AI・ターミナル'], ['look', '見た目'], ['app', 'Hikidashi']];
const SECRETS: { name: SecretName; left: LeftKind; label: string }[] = [
  { name: 'chatworkToken', left: 'chatwork', label: 'ChatworkのAPIトークン' },
  { name: 'notionToken', left: 'notion', label: 'Notionの連携トークン' },
];
const LEFT_OPTS: { k: LeftKind; label: string; codeOnly?: boolean }[] = [
  { k: 'chatwork', label: 'Chatwork（未読と自分のタスク）' },
  { k: 'notion', label: 'Notionの担当タスク' },
  { k: 'slack', label: 'Slack（今日の自分あてのメッセージ）', codeOnly: true },
];
const CLAUDE_MODE: Record<ClaudeMode, string> = { code: 'Claude Code', web: 'claude.ai の画面' };

// そのアカウントで、どのアカウントにログインしているか。ほかと同じアカウントなら知らせる
function AuthLine({ id, all, auth }: { id: string; all: Profile[]; auth: Record<string, ClaudeAuthStatus | null> }) {
  const st = auth[id];
  if (st === undefined) return null;
  if (st === null) return <span className="sub2">ログインを確かめています…</span>;
  if (!st.ok) return <span className="sub2 warn">{st.message || 'ログインの状態を読めませんでした。'}</span>;
  if (!st.loggedIn) return <span className="sub2 warn">ログインしていません。「ログイン」から入ってください。</span>;
  const who = [st.email, st.organization, st.plan].filter(Boolean).join(' / ');
  const same = st.email ? all.find((p) => p.id !== id && auth[p.id]?.email === st.email && all.indexOf(p) < all.findIndex((x) => x.id === id)) : undefined;
  return (
    <>
      <span className="sub2">{`ログイン中：${who || 'ログイン済み'}`}</span>
      {same && <span className="sub2 warn">{`「${same.name}」と同じアカウントです。分けたいときは「ログイン」を押し、ブラウザで別のアカウントに切り替えてから「許可」を押してください。`}</span>}
    </>
  );
}

function Result({ r }: { r?: Res }) {
  return <div className={`result${r?.err ? ' err' : ''}`}>{r?.text || ''}</div>;
}

// 画面の色：選ぶとすぐ画面に当て、少し待ってから保存する（色を選んでいる間に何度も保存しないため）
function ColorSettings({ colors, theme, save, apply }: { colors: ColorPrefs; theme: ThemeMode; save(patch: SettingsPatch): Promise<PublicSettings>; apply(s: PublicSettings): void }) {
  const [draft, setDraft] = useState<ColorPrefs>(colors);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { setDraft(colors); }, [JSON.stringify(colors)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (next: ColorPrefs) => {
    setDraft(next);
    applyColors(next);
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => apply(await save({ colors: next })), 400);
  };
  const without = (k: ColorKey) => { const n = { ...draft }; delete n[k]; return n; };
  return (
    <>
      <div className="field">
        <span className="lbl">明るさ</span>
        <span className="seg" role="group" aria-label="明るい表示・暗い表示">
          {([['system', 'Macに合わせる'], ['light', '明るい'], ['dark', '暗い']] as const).map(([m, l]) => (
            <button key={m} type="button" aria-pressed={(theme || 'system') === m} onClick={async () => apply(await save({ theme: m }))}>{l}</button>
          ))}
        </span>
      </div>
      <p className="help">色を選ぶとすぐ変わります。文字やボタンは、読みやすい濃さに自動で整えます。</p>
      {(Object.keys(DEFAULT_COLORS) as ColorKey[]).map((k) => (
        <div className="field color-field" key={k}>
          <label className="lbl" htmlFor={`color-${k}`}>{COLOR_LABEL[k]}</label>
          <input type="color" id={`color-${k}`} value={draft[k] || DEFAULT_COLORS[k]} onChange={(e) => change({ ...draft, [k]: e.target.value })} />
          <code className="color-hex">{(draft[k] || DEFAULT_COLORS[k]).toUpperCase()}</code>
          {draft[k] ? <button className="btn small" type="button" onClick={() => change(without(k))}>初期の色に戻す</button> : <span className="color-default">初期の色</span>}
        </div>
      ))}
      <div className="field"><button className="btn" type="button" disabled={!Object.keys(draft).length} onClick={() => change({})}>すべて初期の色に戻す</button></div>
    </>
  );
}

export function SettingsDrawer({ open, focus, onClose, settings, save, apply, viaClaudeNotion, onLogin, onReloadNotion, onLoadAll, onLoadCalendar, onRelaunch }: {
  open: boolean;
  focus?: string;   // 開いたときに見せるところ（'ws'・'cal'・'left'）
  onClose(): void;
  settings: PublicSettings;
  save(patch: SettingsPatch): Promise<PublicSettings>;
  apply(s: PublicSettings): void;
  viaClaudeNotion: boolean;
  onLogin(p: Profile): void;
  onReloadNotion(): void;
  onLoadAll(): void;
  onLoadCalendar(): void;
  onRelaunch(out: (r: Res) => void): void;
}) {
  const { kindOf, profileOf } = useAccount();
  const ws = profileOf();
  const [f, setF] = useState({ claudeDir: '', notionUser: '', email: '', src: '', assignee: '', status: '', done: '', due: '', museDir: '', museCmd: '', termDir: '', profileName: '', calName: '', calUrl: '' });
  const [calKind, setCalKind] = useState<AccountKind>('personal');
  const [secret, setSecret] = useState<Record<SecretName, string>>({ chatworkToken: '', notionToken: '' });
  const [res, setRes] = useState<Record<string, Res>>({});
  const [about, setAbout] = useState('');
  const [auth, setAuth] = useState<Record<string, ClaudeAuthStatus | null>>({});
  const [termApps, setTermApps] = useState<TermAppInfo[]>([]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const out = (k: string) => (r: Res) => setRes((x) => ({ ...x, [k]: r }));

  // 開いたとき（と、開いたまま仕事場を替えたとき）に、今の設定を入れ直す
  useEffect(() => {
    if (!open) return undefined;
    setF((x) => ({
      ...x,
      claudeDir: settings.claudeDir, notionUser: settings.notionUserId,
      assignee: settings.notionProps.assignee, status: settings.notionProps.status, done: settings.notionProps.done, due: settings.notionProps.due,
      museDir: settings.museDir, museCmd: settings.museCmd, termDir: settings.termDir || '~',
    }));
    desk().term.apps().then((r) => setTermApps(r.apps)).catch(() => setTermApps([]));
    setSecret({ chatworkToken: '', notionToken: '' });
    let alive = true;
    // Claude Code でログインする仕事場ごとに、どのアカウントでログインしているかを確かめる（会話は始めないので利用枠は使わない）
    const code = settings.profiles.filter((p) => p.claude === 'code');
    setAuth(Object.fromEntries(code.map((p) => [p.id, null])));
    for (const p of code) {
      desk().claude.authStatus(p.id).then((st) => { if (alive) setAuth((a) => ({ ...a, [p.id]: st })); }).catch(() => {});
    }
    desk().app.info().then((i) => {
      if (!alive) return;
      const how = i.launcher ? 'デスクトップのアイコン（Hikidashi.app）から開いています' : 'ターミナル（npm start）から開いています';
      setAbout(`版 ${i.version}${i.commit ? `（${i.commit}）` : ''}・${how}・フォルダ ${i.root}`);
    }).catch(() => {});
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { alive = false; document.removeEventListener('keydown', onKey); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settings.activeProfile]);

  // 「〇〇の設定へ」から開いたときは、そのところまで送る
  const drawerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open || !focus) return;
    const t = setTimeout(() => {
      const el = drawerRef.current?.querySelector<HTMLElement>(`#set-${focus}`);
      if (el && drawerRef.current) drawerRef.current.scrollTop = el.offsetTop - 16;
    }, 50);
    return () => clearTimeout(t);
  }, [open, focus]);

  const jump = (id: string) => {
    const el = drawerRef.current?.querySelector<HTMLElement>(`#set-${id}`);
    if (el && drawerRef.current) drawerRef.current.scrollTo({ top: el.offsetTop - 12, behavior: 'smooth' });
  };

  const updProfile = async (p: Profile, patch: Partial<Profile>, after?: () => void) => {
    apply(await save({ profiles: settings.profiles.map((x) => (x.id === p.id ? { ...x, ...patch } : x)) }));
    if (after) after();
  };
  // 会社にしたら Muse Code は出さない（会社の情報を Muse Code に渡さないため）
  const setKind = (p: Profile, k: AccountKind) => updProfile(p, k === 'work' ? { kind: k, muse: false } : { kind: k });
  const setMode = (p: Profile, m: ClaudeMode) => { if (p.claude !== m) updProfile(p, m === 'web' ? toWeb(p) : toCode(p), onLoadAll); };
  const toggleLeft = (k: LeftKind, on: boolean) => {
    if (!ws) return;
    const next = on ? [...ws.left, k] : ws.left.filter((x) => x !== k);
    updProfile(ws, { left: LEFT_OPTS.map((o) => o.k).filter((x) => next.includes(x)) }, onLoadAll);
  };
  const addProfile = async () => {
    const name = f.profileName.trim();
    if (!name) return;
    apply(await save({ profiles: [...settings.profiles, newWorkspace('personal', name)] }));
    setF((x) => ({ ...x, profileName: '' }));
  };
  const saveSecret = async (name: SecretName, clear = false) => {
    if (!clear && !secret[name].trim()) return;
    if (!clear) out(name)({ text: '読めるか確かめています…' });
    const r = await desk().settings.setSecret(name, clear ? '' : secret[name]);
    if (!r.ok) { out(name)({ text: r.message, err: true }); return; }
    apply(r.value);
    setSecret((x) => ({ ...x, [name]: '' }));
    out(name)({ text: r.value.secretsSet[name] ? '読めることを確かめて、保存しました。' : (code ? '消しました。この仕事場の Claude 経由で読むのに戻ります。' : '消しました。') });
    onLoadAll();
  };
  const addCalendar = async () => {
    const url = f.calUrl.trim();
    if (!url) return;
    const r = await desk().settings.addCalendar({ name: f.calName.trim() || 'Googleカレンダー', kind: calKind, url });
    if (!r.ok) { out('cal')({ text: r.message, err: true }); return; }
    apply(r.value);
    setF((x) => ({ ...x, calName: '', calUrl: '' }));
    out('cal')({ text: '足しました。左の欄の予定に出ます。' });
    onLoadCalendar();
  };
  const addSource = async () => {
    const v = f.src.trim();
    if (!v) return;
    out('src')({ text: viaClaudeNotion ? 'Claude経由で確認しています（1分ほどかかることがあります）…' : '確認しています…' });
    const r = await desk().notion.describeSource(v);
    if (!r.ok) { out('src')({ text: r.message, err: true }); return; }
    if (!settings.notionSources.some((s) => s.id === r.value.id)) apply(await save({ notionSources: [...settings.notionSources, r.value] }));
    setF((x) => ({ ...x, src: '' }));
    out('src')({ text: `「${r.value.name}」を追加しました。` });
    onReloadNotion();
  };
  const findUser = async () => {
    const email = f.email.trim();
    if (!email) return;
    out('user')({ text: viaClaudeNotion ? 'Claude経由で探しています（1分ほどかかることがあります）…' : '探しています…' });
    const r = await desk().notion.findUser(email);
    if (!r.ok) { out('user')({ text: r.message, err: true }); return; }
    apply(await save({ notionUserId: r.value.id, notionUserName: r.value.name }));
    setF((x) => ({ ...x, notionUser: r.value.id }));
    out('user')({ text: `担当者を「${r.value.name || email}」にしました。` });
    onReloadNotion();
  };
  const saveUserId = async () => {
    const v = f.notionUser.trim();
    if (v === settings.notionUserId) return;
    apply(await save({ notionUserId: v, notionUserName: '' }));
    onReloadNotion();
  };

  const code = ws?.claude === 'code';
  const codeProfiles = settings.profiles.filter((p) => p.claude === 'code');
  const leftOn = (k: LeftKind) => !!ws?.left.includes(k);
  const tokenField = ({ name, label }: { name: SecretName; label: string }) => (
    <div key={name}>
      <div className="field">
        <label className="lbl" htmlFor={`sec-${name}`}>{label}</label>
        <input type="password" id={`sec-${name}`} autoComplete="off" value={secret[name]}
          placeholder={settings.secretsSet[name] ? '設定済み（変えるときだけ入れて保存）' : ''}
          onChange={(e) => setSecret((x) => ({ ...x, [name]: e.target.value }))} />
        <button className="btn" type="button" disabled={!secret[name].trim()} onClick={() => saveSecret(name)}>保存</button>
        {settings.secretsSet[name] && <button className="btn" type="button" title={code ? '保存してあるトークンを消して、この仕事場の Claude 経由で読むのに戻します' : '保存してあるトークンを消します'} onClick={() => saveSecret(name, true)}>消す</button>}
      </div>
      <Result r={res[name]} />
    </div>
  );
  const tokenFields = SECRETS.filter((x) => leftOn(x.left)).map(tokenField);
  // Chatwork は claude.ai のコネクタが無いので、Claude Code の仕事場でもトークンの欄を隠さずに出す
  const cwOpen = code && leftOn('chatwork');
  const hiddenTokens = SECRETS.filter((x) => leftOn(x.left) && !(cwOpen && x.name === 'chatworkToken')).map(tokenField);

  return (
    <>
      <div className={`drawer-bg${open ? ' open' : ''}`} onClick={onClose} />
      <aside ref={drawerRef} className={`drawer${open ? ' open' : ''}`} aria-label="設定" aria-hidden={!open}>
        <button className="btn drawer-close" type="button" onClick={onClose}>閉じる</button>
        <h2>設定</h2>
        <p className="help lead">変えた内容は、その場で保存されます。</p>
        <nav className="set-nav" aria-label="設定の項目">
          {SET_NAV.map(([id, label]) => <button key={id} type="button" onClick={() => jump(id)}>{label}</button>)}
        </nav>

        <section className="set-sec" id="set-ws">
          <h3>仕事場</h3>
          <p className="help">会社と個人で、使うClaude・左の欄・Muse Codeを分けます。切り替えは右上の「会社｜個人」。名前は押すと変えられます。</p>
          <ul className="list-plain ws-list">
            {settings.profiles.map((p) => (
              <li key={p.id} className="ws-item" data-acct={kindOf(p.id)}>
                <div className="ws-row">
                  <span className="name">
                    <input className="ws-name" type="text" aria-label="仕事場の名前" defaultValue={p.name} key={p.name} maxLength={40}
                      onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== p.name) updProfile(p, { name: v }); else e.target.value = p.name; }}
                      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) (e.target as HTMLInputElement).blur(); }} />
                    {p.id === settings.activeProfile && <span className="ws-now">使用中</span>}
                  </span>
                  <span className="kind-pick" role="group" aria-label={`${p.name}の種類`}>
                    {(['work', 'personal'] as AccountKind[]).map((k) => (
                      <button key={k} className={k} type="button" aria-pressed={kindOf(p.id) === k} onClick={() => setKind(p, k)}>{KIND_LABEL[k]}</button>
                    ))}
                  </span>
                  {p.id !== 'default' && (
                    <button className="btn small" type="button" onClick={async () => apply(await save({ profiles: settings.profiles.filter((x) => x.id !== p.id) }))}>外す</button>
                  )}
                </div>
                <div className="ws-row">
                  <span className="ws-lbl">Claude</span>
                  <span className="seg" role="group" aria-label={`${p.name}のClaude`}>
                    {(['code', 'web'] as ClaudeMode[]).map((m) => (
                      <button key={m} type="button" aria-pressed={p.claude === m} onClick={() => setMode(p, m)}>{CLAUDE_MODE[m]}</button>
                    ))}
                  </span>
                  {p.claude === 'code' && <button className="btn small" type="button" onClick={() => onLogin(p)}>ログイン</button>}
                </div>
                {p.claude === 'code' && (
                  <div className="ws-sub">
                    <span className="sub2">{p.configDir ? `ログイン情報：${p.configDir}` : 'ログイン情報：ふだんのClaude Codeと共通'}</span>
                    <AuthLine id={p.id} all={codeProfiles} auth={auth} />
                  </div>
                )}
                {p.claude === 'code' && (
                  <label className="ws-check">
                    <input type="checkbox" checked={p.chat !== false} onChange={(e) => updProfile(p, { chat: e.target.checked })} />
                    「Claude Code」のタブ（Hikidashi のチャット欄）を出す（外しても、左の欄はClaude Codeのコネクタで読みます）
                  </label>
                )}
                <p className="help">
                  タブの並びは、タブをドラッグする（または選んで ⌥← ⌥→）と、この仕事場だけ変わります。
                  {p.tabOrder && p.tabOrder.length > 0 && <> <button className="btn small" type="button" onClick={() => updProfile(p, { tabOrder: [] })}>タブの並びを元に戻す</button></>}
                </p>
                <label className="ws-check">
                  <input type="checkbox" checked={p.duet !== false} onChange={(e) => updProfile(p, { duet: e.target.checked })} />
                  「Claude Duet」のタブを出す（Pro・Max・Ultra のプランで招待されたアカウントだけ使えます）
                </label>
                <label className="ws-check">
                  <input type="checkbox" checked={p.term !== false} onChange={(e) => updProfile(p, { term: e.target.checked })} />
                  「ターミナル」のタブ（Hikidashi の中で使うシェル）を出す
                </label>
                <label className="ws-check">
                  <input type="checkbox" checked={p.muse} disabled={p.kind === 'work'} onChange={(e) => updProfile(p, { muse: e.target.checked })} />
                  {p.kind === 'work' ? 'Muse Codeのタブは出しません（会社の情報をMuse Codeに渡さないため）' : 'Muse Codeのタブを出す'}
                </label>
              </li>
            ))}
          </ul>
          <div className="field">
            <input type="text" placeholder="足す仕事場の名前（例：副業）" autoComplete="off" value={f.profileName} onChange={set('profileName')}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) addProfile(); }} />
            <button className="btn" type="button" onClick={addProfile}>仕事場を追加</button>
          </div>
          <details className="more">
            <summary>「Claude Code」と「claude.ai の画面」の違い</summary>
            <p className="help">「Claude Code」は、Hikidashi のチャット欄で話します。claude.aiでつないだコネクタ（Notion・Slack・Googleカレンダーなど）を使って左の欄を読めて、Macのファイルも扱えます。有料のプランが要ります。</p>
            <p className="help">「claude.ai の画面」は、claude.aiをそのまま開きます。無料のアカウントでも使えます。左の欄は、トークン（Chatwork・Notion）を入れたものだけ出せます。</p>
          </details>
        </section>

        <section className="set-sec" id="set-cal">
          <h3>予定（Googleカレンダー）</h3>
          <p className="help">ここに足したカレンダーを、どの仕事場でも「今日の予定」にまとめて出します。</p>
          {codeProfiles.length > 0 && (
            <ul className="list-plain">
              {codeProfiles.map((p) => (
                <li key={p.id} data-acct={kindOf(p.id)}>
                  <label className="ws-check">
                    <input type="checkbox" checked={p.calendar} onChange={(e) => updProfile(p, { calendar: e.target.checked }, onLoadCalendar)} />
                    {`「${p.name}」のClaude経由で、つないでいるGoogleカレンダーを読む（30分ごと）`}
                  </label>
                </li>
              ))}
            </ul>
          )}
          <ul className="list-plain">
            {settings.calendars.map((c) => (
              <li key={c.id} data-acct={c.kind}>
                <span className="name">{c.name}<span className="sub2">iCal形式の非公開アドレス（保存済み・暗号化）</span></span>
                <span className="kind-pick" role="group" aria-label={`${c.name}の種類`}>
                  {(['work', 'personal'] as AccountKind[]).map((k) => (
                    <button key={k} className={k} type="button" aria-pressed={c.kind === k}
                      onClick={async () => { apply(await save({ calendars: settings.calendars.map((x) => (x.id === c.id ? { ...x, kind: k } : x)) })); onLoadCalendar(); }}>{KIND_LABEL[k]}</button>
                  ))}
                </span>
                <button className="btn small" type="button" onClick={async () => { apply(await save({ calendars: settings.calendars.filter((x) => x.id !== c.id) })); onLoadCalendar(); }}>外す</button>
              </li>
            ))}
          </ul>
          <div className="field">
            <input type="text" placeholder="名前（例：個人のGoogle）" autoComplete="off" value={f.calName} onChange={set('calName')} />
            <span className="kind-pick" role="group" aria-label="足すカレンダーの種類">
              {(['work', 'personal'] as AccountKind[]).map((k) => (
                <button key={k} className={k} type="button" aria-pressed={calKind === k} onClick={() => setCalKind(k)}>{KIND_LABEL[k]}</button>
              ))}
            </span>
          </div>
          <div className="field">
            <input type="password" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" autoComplete="off" value={f.calUrl} onChange={set('calUrl')} />
            <button className="btn" type="button" onClick={addCalendar}>カレンダーを足す</button>
          </div>
          <Result r={res.cal} />
          <details className="more">
            <summary>ほかのGoogleアカウントのカレンダーを足すには</summary>
            <p className="help">パソコンのブラウザでGoogleカレンダーを開き、右上の歯車 →「設定」→ 左の「マイカレンダーの設定」でカレンダーを選ぶ →「カレンダーの統合」の「iCal形式の非公開アドレス」をコピーして、上に貼ります。読むだけで、Claudeの利用枠も使いません。</p>
            <p className="help">このアドレスを知っている人は予定を読めるので、ほかの人に見せないでください（漏れたときは同じ場所の「リセット」で変えられます）。会社のアカウントでは、管理者の設定で出ないことがあります。</p>
          </details>
        </section>

        <section className="set-sec" id="set-left">
          <h3>左の欄 <AcctChip text={(k, p) => `${k}${p && p.name !== k ? `：${p.name}` : ''}`} /></h3>
          <p className="help">右上で選んでいる仕事場で出す欄です。出した欄は、見出しを押すとたためます。</p>
          <div className="ws-checks">
            <label className="ws-check">
              <input type="checkbox" checked={ws?.showCal !== false} onChange={(e) => { if (ws) updProfile(ws, { showCal: e.target.checked }, onLoadAll); }} />
              今日の予定
            </label>
            {LEFT_OPTS.map((o) => (
              <label key={o.k} className="ws-check">
                <input type="checkbox" checked={leftOn(o.k)} disabled={o.codeOnly && !code} onChange={(e) => toggleLeft(o.k, e.target.checked)} />
                {o.label}{o.codeOnly && !code ? '（Claude Codeの仕事場だけ）' : ''}
              </label>
            ))}
          </div>
          {!code && tokenFields.length > 0 && (
            <>
              <p className="help">この仕事場は claude.ai の画面を開くので、コネクタ経由では読めません。下にトークンを入れると、そのサービスから直接読みます。</p>
              {tokenFields}
            </>
          )}
          {cwOpen && (
            <>
              <p className="help">Chatworkは、claude.aiのコネクタが無いので、APIトークンで直接読みます（Claudeを通さず、利用枠も使いません）。トークンは、Chatworkの右上の名前 →「サービス連携」→「APIトークン」で見られます。ClaudeデスクトップアプリのChatworkの拡張機能を使っているなら、それと同じトークンでかまいません（拡張機能もAPIトークンで動いているので、新しく申請しなくて済みます）。</p>
              {tokenField(SECRETS[0])}
            </>
          )}
          {code && hiddenTokens.length > 0 && (
            <details className="more">
              <summary>Claudeを通さずに読む（トークン）</summary>
              <p className="help">ふだんはこの仕事場のClaudeが、claude.aiでつないだコネクタ経由で読みます（30分ごと。プランの利用枠を使います）。トークンを入れた欄だけは、Claudeを通さずにそのサービスから直接読みます（速く、利用枠も使いません）。保存するときに、そのトークンで読めるかを1回確かめます。「消す」で、Claude経由に戻ります。</p>
              {hiddenTokens}
            </details>
          )}

          {leftOn('notion') && (
            <>
              <h4 className="h5">Notion：自分が担当のタスク</h4>
              <div className="field">
                <label className="lbl" htmlFor="notion-user">自分（担当者）のID</label>
                <input type="text" id="notion-user" autoComplete="off" value={f.notionUser} onChange={set('notionUser')} onBlur={saveUserId}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) saveUserId(); }} />
              </div>
              <div className="field">
                <input type="text" placeholder="IDがわからなければ、Notionのメールで探す" autoComplete="off" value={f.email} onChange={set('email')} />
                <button className="btn" type="button" onClick={findUser}>探す</button>
              </div>
              <Result r={res.user} />
              <p className="help">タスクを出すNotionのデータベース（タスクリスト）のURLを貼って「追加」します。完了以外で、自分が担当のものが出ます。トークンで読むときは、Notion側でタスクリストに連携を追加しておきます。</p>
              <ul className="list-plain">
                {!settings.notionSources.length ? <li>まだありません。</li> : settings.notionSources.map((s) => (
                  <li key={s.id}>
                    <span className="name">{s.name || s.id}</span>
                    <button className="btn small" type="button" onClick={async () => { apply(await save({ notionSources: settings.notionSources.filter((x) => x.id !== s.id) })); onReloadNotion(); }}>外す</button>
                  </li>
                ))}
              </ul>
              <div className="field">
                <input type="text" placeholder="https://www.notion.so/…" autoComplete="off" value={f.src} onChange={set('src')} />
                <button className="btn" type="button" onClick={addSource}>追加</button>
              </div>
              <Result r={res.src} />
            </>
          )}
          {leftOn('notion') && (
            <details className="more">
              <summary>Notionのタスクリストの列の名前</summary>
              <p className="help">列の名前が違うときだけ直します（初期値：担当者・ステータス・完了・対応期日）。</p>
              <div className="field"><label className="lbl" htmlFor="np-assignee">担当者の列</label><input type="text" id="np-assignee" value={f.assignee} onChange={set('assignee')} /></div>
              <div className="field"><label className="lbl" htmlFor="np-status">ステータスの列</label><input type="text" id="np-status" value={f.status} onChange={set('status')} /></div>
              <div className="field"><label className="lbl" htmlFor="np-done">完了を表す値</label><input type="text" id="np-done" value={f.done} onChange={set('done')} /></div>
              <div className="field"><label className="lbl" htmlFor="np-due">期日の列</label><input type="text" id="np-due" value={f.due} onChange={set('due')} /></div>
              <div className="field">
                <button className="btn" type="button" onClick={async () => {
                  apply(await save({ notionProps: { assignee: f.assignee, status: f.status, done: f.done, due: f.due } }));
                  onReloadNotion();
                }}>列の名前を保存</button>
              </div>
            </details>
          )}

        </section>

        <section className="set-sec" id="set-ai">
          <h3>Claude Code・Muse Code・ターミナル</h3>
          <p className="help">ClaudeとMuse Codeが、ファイルを読んだり作ったりする場所と、Muse Codeの起動のしかたです。</p>
            <div className="field">
              <label className="lbl" htmlFor="claude-dir">Claudeの作業フォルダ</label>
              <input type="text" id="claude-dir" autoComplete="off" value={f.claudeDir} onChange={set('claudeDir')}
                onBlur={async () => { if (f.claudeDir !== settings.claudeDir) apply(await save({ claudeDir: f.claudeDir })); }} />
            </div>
            <div className="field"><label className="lbl" htmlFor="muse-dir">Muse Codeのフォルダ</label><input type="text" id="muse-dir" autoComplete="off" value={f.museDir} onChange={set('museDir')} /></div>
            <div className="field"><label className="lbl" htmlFor="muse-cmd">Muse Codeの起動コマンド</label><input type="text" id="muse-cmd" autoComplete="off" value={f.museCmd} onChange={set('museCmd')} /></div>
            <div className="field">
              <button className="btn" type="button" onClick={async () => {
                apply(await save({ museDir: f.museDir, museCmd: f.museCmd }));
                out('muse')({ text: '保存しました。次に起動するときから使います。' });
              }}>Muse Codeの設定を保存</button>
            </div>
            <Result r={res.muse} />
            <h4 className="set-h4">ターミナル</h4>
            <p className="help">「ターミナル」のタブ（Hikidashi の中のシェル）と、タブの上の「〇〇で開く」で使います。</p>
            <div className="field">
              <label className="lbl" htmlFor="term-dir">最初に開くフォルダ</label>
              <input type="text" id="term-dir" autoComplete="off" value={f.termDir} onChange={set('termDir')}
                onBlur={async () => { if (f.termDir !== settings.termDir) apply(await save({ termDir: f.termDir })); }} />
            </div>
            <div className="field">
              <label className="lbl" htmlFor="term-app">外で開くターミナル</label>
              <select id="term-app" value={settings.termApp || 'auto'} onChange={async (e) => apply(await save({ termApp: e.target.value as TermApp }))}>
                <option value="auto">自動（入っているもの）</option>
                {termApps.map((a) => <option key={a.id} value={a.id} disabled={!a.installed}>{a.installed ? a.name : `${a.name}（入っていません）`}</option>)}
              </select>
            </div>
            <p className="help">「自動」は Warp → Ghostty → iTerm2 → Mac標準のターミナルの順に、入っているものを使います。フォルダを変えたら、ターミナルのタブの「開き直す」で、そのフォルダで開き直します。</p>
        </section>

        <section className="set-sec" id="set-look">
          <h3>見た目</h3>
          <ColorSettings colors={settings.colors || {}} theme={settings.theme || 'system'} save={save} apply={apply} />
        </section>

        <section className="set-sec" id="set-app">
          <h3>Hikidashi について</h3>
          <p className="help">{about}</p>
          <div className="field"><button className="btn" type="button" onClick={() => onRelaunch(out('app'))}>開き直して最新にする</button></div>
          <Result r={res.app} />
          <p className="help">デスクトップのアイコンは、ターミナルで Hikidashi のフォルダに移って <code>npm run app</code> を実行すると作れます（作り直すのは、メモの許可などアイコンに足すものがあるときだけ。ふだんは開き直すだけで最新になります）。</p>
        </section>
      </aside>
    </>
  );
}
