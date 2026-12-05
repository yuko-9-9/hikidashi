// 設定：はじめにやること（Claude のアカウント・Notion の担当タスク）と、必要なときだけ触るもの。
import { useEffect, useRef, useState } from 'react';
import type { AccountKind, ClaudeAuthStatus, ColorKey, ColorPrefs, Profile, PublicSettings, SecretName, SettingsPatch } from '../../../shared/types';
import { AcctChip, useAccount } from '../lib/account';
import { applyColors, COLOR_LABEL, DEFAULT_COLORS } from '../lib/colors';
import { desk, KIND_LABEL } from '../lib/format';

type Res = { text: string; err?: boolean };
const SECRETS: { name: SecretName; label: string; ph: string }[] = [
  { name: 'icalUrl', label: '予定（.ics のURL）', ph: 'https://…/basic.ics' },
  { name: 'chatworkToken', label: 'ChatworkのAPIトークン', ph: '' },
  { name: 'notionToken', label: 'Notionの連携トークン', ph: '' },
];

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
function ColorSettings({ colors, save, apply }: { colors: ColorPrefs; save(patch: SettingsPatch): Promise<PublicSettings>; apply(s: PublicSettings): void }) {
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
    <details className="more">
      <summary>画面の色</summary>
      <p className="help">会社・個人のアカウントの色と、ボタンや線の基調の色を変えられます。文字やボタンに使うところは、読みやすい濃さに自動で整えます。暗い表示（ダークモード）にも合わせます。</p>
      {(Object.keys(DEFAULT_COLORS) as ColorKey[]).map((k) => (
        <div className="field color-field" key={k}>
          <label className="lbl" htmlFor={`color-${k}`}>{COLOR_LABEL[k]}</label>
          <input type="color" id={`color-${k}`} value={draft[k] || DEFAULT_COLORS[k]} onChange={(e) => change({ ...draft, [k]: e.target.value })} />
          <code className="color-hex">{(draft[k] || DEFAULT_COLORS[k]).toUpperCase()}</code>
          {draft[k] ? <button className="btn small" type="button" onClick={() => change(without(k))}>初期の色に戻す</button> : <span className="color-default">初期の色</span>}
        </div>
      ))}
      <div className="field"><button className="btn" type="button" disabled={!Object.keys(draft).length} onClick={() => change({})}>すべて初期の色に戻す</button></div>
    </details>
  );
}

export function SettingsDrawer({ open, onClose, settings, save, apply, viaClaudeNotion, onLogin, onReloadNotion, onLoadAll, onRelaunch }: {
  open: boolean;
  onClose(): void;
  settings: PublicSettings;
  save(patch: SettingsPatch): Promise<PublicSettings>;
  apply(s: PublicSettings): void;
  viaClaudeNotion: boolean;
  onLogin(p: Profile): void;
  onReloadNotion(): void;
  onLoadAll(): void;
  onRelaunch(out: (r: Res) => void): void;
}) {
  const { kindOf } = useAccount();
  const [f, setF] = useState({ claudeDir: '', notionUser: '', email: '', src: '', assignee: '', status: '', done: '', due: '', museDir: '', museCmd: '', profileName: '' });
  const [secret, setSecret] = useState<Record<SecretName, string>>({ icalUrl: '', chatworkToken: '', notionToken: '' });
  const [res, setRes] = useState<Record<string, Res>>({});
  const [about, setAbout] = useState('');
  const [auth, setAuth] = useState<Record<string, ClaudeAuthStatus | null>>({});
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const out = (k: string) => (r: Res) => setRes((x) => ({ ...x, [k]: r }));

  // 開いたとき（と、開いたままアカウントを替えたとき）に、今の設定を入れ直す
  useEffect(() => {
    if (!open) return undefined;
    setF((x) => ({
      ...x,
      claudeDir: settings.claudeDir, notionUser: settings.notionUserId,
      assignee: settings.notionProps.assignee, status: settings.notionProps.status, done: settings.notionProps.done, due: settings.notionProps.due,
      museDir: settings.museDir, museCmd: settings.museCmd,
    }));
    let alive = true;
    // アカウントごとに、どのアカウントでログインしているかを確かめる（会話は始めないので利用枠は使わない）
    setAuth(Object.fromEntries(settings.profiles.map((p) => [p.id, null])));
    for (const p of settings.profiles) {
      desk().claude.authStatus(p.id).then((st) => { if (alive) setAuth((a) => ({ ...a, [p.id]: st })); }).catch(() => {});
    }
    desk().app.info().then((i) => {
      if (!alive) return;
      const how = i.launcher ? 'デスクトップのアイコン（しごと机.app）から開いています' : 'ターミナル（npm start）から開いています';
      setAbout(`版 ${i.version}${i.commit ? `（${i.commit}）` : ''}・${how}・フォルダ ${i.root}`);
    }).catch(() => {});
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => { alive = false; document.removeEventListener('keydown', onKey); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, settings.activeProfile]);

  const setKind = async (p: Profile, k: AccountKind) => {
    apply(await save({ profiles: settings.profiles.map((x) => (x.id === p.id ? { ...x, kind: k } : x)) }));
  };
  const addProfile = async () => {
    const name = f.profileName.trim();
    if (!name) return;
    const id = `p${Date.now().toString(36)}`;
    apply(await save({ profiles: [...settings.profiles, { id, name, configDir: `~/.claude-shigoto-${id}`, kind: 'personal' }] }));
    setF((x) => ({ ...x, profileName: '' }));
  };
  const saveSecret = async (name: SecretName) => {
    const r = await desk().settings.setSecret(name, secret[name]);
    if (!r.ok) { out(name)({ text: r.message, err: true }); return; }
    apply(r.value);
    setSecret((x) => ({ ...x, [name]: '' }));
    out(name)({ text: r.value.secretsSet[name] ? '保存しました。' : '消しました。' });
    onLoadAll();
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

  return (
    <>
      <div className={`drawer-bg${open ? ' open' : ''}`} onClick={onClose} />
      <aside className={`drawer${open ? ' open' : ''}`} aria-label="設定" aria-hidden={!open}>
        <button className="btn drawer-close" type="button" onClick={onClose}>閉じる</button>
        <h2>設定</h2>
        <p className="help lead">ふだんは触らなくて大丈夫です。最初に「はじめにやること」の2つを済ませれば使えます。</p>

        <section className="set-group">
          <h3 className="set-title"><span className="step">はじめにやること</span></h3>

          <h4>① Claudeのアカウント</h4>
          <p className="help">しごと机のClaudeが使うアカウントです。「会社」「個人」を選ぶと、画面の色で見分けられます（会社は濃いオレンジ、個人は紫苑色）。使うアカウントは、右上で切り替えます。</p>
          <p className="help">「ログイン」を押すと、右に端末が開き、ブラウザで claude.ai の許可の画面が出ます。出ているアカウントが、そのアカウントで使いたいものか確かめてから「許可」を押します。ログインしているアカウントは、下の各アカウントに出ます。</p>
          <ul className="list-plain">
            {settings.profiles.map((p) => (
              <li key={p.id}>
                <span className="name">{p.name}<span className="sub2">{p.configDir ? `ログイン情報：${p.configDir}` : 'ログイン情報：ふだんのClaude Codeと共通'}</span><AuthLine id={p.id} all={settings.profiles} auth={auth} /></span>
                <span className="kind-pick" role="group" aria-label={`${p.name}の種類`}>
                  {(['work', 'personal'] as AccountKind[]).map((k) => (
                    <button key={k} className={k} type="button" aria-pressed={kindOf(p.id) === k} onClick={() => setKind(p, k)}>{KIND_LABEL[k]}</button>
                  ))}
                </span>
                <button className="btn small" type="button" onClick={() => onLogin(p)}>ログイン</button>
                {p.id !== 'default' && (
                  <button className="btn small" type="button" onClick={async () => apply(await save({ profiles: settings.profiles.filter((x) => x.id !== p.id) }))}>外す</button>
                )}
              </li>
            ))}
          </ul>
          <div className="field">
            <input type="text" placeholder="足すアカウントの名前（例：個人用）" autoComplete="off" value={f.profileName} onChange={set('profileName')}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) addProfile(); }} />
            <button className="btn" type="button" onClick={addProfile}>アカウントを追加</button>
          </div>

          <h4>② Notionの担当タスク <AcctChip text={(k, p) => `${k}${p ? `：${p.name}` : ''}`} /></h4>
          <p className="help">左の欄の「Notionの担当タスク」に出すものを決めます。右上で選んでいるアカウントごとに保存します（会社と個人で、見えるNotionが違うため）。</p>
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
          <p className="help">タスクを出すNotionのデータベース（タスクリスト）のURLを貼って「追加」します。完了以外で、自分が担当のものが出ます。</p>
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
        </section>

        <section className="set-group">
          <h3 className="set-title"><span className="step">必要なときだけ</span></h3>

          <details className="more">
            <summary>左の欄をClaudeを通さずに読む（トークン）</summary>
            <p className="help">左の欄は、ふだんは右上のアカウントのClaudeが、claude.aiでつないだコネクタ経由で読みます（30分ごと。プランの利用枠を使います）。下にトークンやURLを入れた欄だけは、Claudeを通さずにそのサービスから直接読みます（速く、利用枠も使いません）。トークンは全アカウント共通です。</p>
            {SECRETS.map(({ name, label, ph }) => (
              <div key={name}>
                <div className="field">
                  <label className="lbl" htmlFor={`sec-${name}`}>{label}</label>
                  <input type="password" id={`sec-${name}`} autoComplete="off" value={secret[name]}
                    placeholder={settings.secretsSet[name] ? '設定済み（変えるときだけ入れて保存）' : ph}
                    onChange={(e) => setSecret((x) => ({ ...x, [name]: e.target.value }))} />
                  <button className="btn" type="button" onClick={() => saveSecret(name)}>保存</button>
                </div>
                <Result r={res[name]} />
              </div>
            ))}
            <p className="help">予定のURLは、Googleカレンダーの各カレンダーの設定にある「iCal形式の非公開アドレス」です。Notionの連携トークンを使うときは、Notion側でタスクリストに連携を追加しておきます。空にして保存すると、Claude経由に戻ります。</p>
          </details>

          <details className="more">
            <summary>Notionのタスクリストの列の名前</summary>
            <p className="help">タスクリストの列の名前が違うときだけ直します（初期値：担当者・ステータス・完了・対応期日）。</p>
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

          <ColorSettings colors={settings.colors || {}} save={save} apply={apply} />

          <details className="more">
            <summary>作業フォルダ（Claude・Muse Code）</summary>
            <p className="help">ClaudeとMuse Codeが、ファイルを読んだり作ったりする場所です。</p>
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
          </details>
        </section>

        <section className="set-group">
          <h3 className="set-title"><span className="step">しごと机</span></h3>
          <p className="help">{about}</p>
          <div className="field"><button className="btn" type="button" onClick={() => onRelaunch(out('app'))}>開き直して最新にする</button></div>
          <Result r={res.app} />
          <p className="help">デスクトップのアイコンは、ターミナルでしごと机のフォルダに移って <code>npm run app</code> を一度だけ実行すると作れます。コードを直したあとは作り直さず、開き直すだけで反映されます（開き直すときに、画面と裏方を組み立て直します）。</p>
        </section>
      </aside>
    </>
  );
}
