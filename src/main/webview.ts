// claude.ai の画面を開く仕事場の Claude 欄。仕事場ごとに別の保存場所（partition）で claude.ai を開くので、
// 会社と個人など、別のアカウントのログインが混ざらない。claude.ai 以外のページはこの中では開かず、ブラウザで開く。
// 画面は key ごと：仕事場の id（claude.ai のタブ）と、<仕事場の id>~duet（Claude Duet のタブ）。保存場所は仕事場ごとなので、ログインは同じ。
import { BrowserWindow, WebContentsView, session, shell } from 'electron';
import type { Emit, Ok, WebBounds, WebNav } from '../shared/types';

const HOME = 'https://claude.ai/new';
const RECENTS = 'https://claude.ai/recents';
const views = new Map<string, WebContentsView>();
// ログインの小さな窓（Google・Apple）。別の窓にせず、claude.ai の画面の上に重ねる（macOS のフルスクリーンで別の窓を開くと、画面が真っ暗になるため）
const popups = new Map<string, WebContentsView>();
const lastBounds = new Map<string, { x: number; y: number; width: number; height: number }>();
let emit: Emit = () => {};
let getWin: () => BrowserWindow | null = () => null;
let shown: string | null = null;

export function init(send: Emit, win: () => BrowserWindow | null): void { emit = send; getWin = win; }

const safeId = (id: string) => String(id || '').replace(/[^a-z0-9-]/gi, '').slice(0, 40);
// key の形：仕事場の id か、それに ~duet を付けたもの
export const validKey = (key: string): boolean => /^[a-z0-9-]{1,40}(?:~duet)?$/i.test(String(key || ''));
const profileOfKey = (key: string) => String(key || '').split('~')[0];
const partitionOf = (key: string) => `persist:web-${safeId(profileOfKey(key))}`;
export function isClaudeAi(u: string): boolean {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && (x.hostname === 'claude.ai' || x.hostname.endsWith('.claude.ai'));
  } catch { return false; }
}
const isHttps = (u: string) => /^https:\/\//.test(u);
const hostOf = (u: string) => { try { return new URL(u).hostname; } catch { return ''; } };
const isGoogleLogin = (u: string) => hostOf(u) === 'accounts.google.com';
// claude.ai の「Google で続ける」「Apple で続ける」は小さな窓（ポップアップ）で開く。その窓だけは開かせる
const LOGIN_HOSTS = new Set(['accounts.google.com', 'appleid.apple.com']);
const isLoginPopup = (u: string) => /^https:\/\//.test(u) && LOGIN_HOSTS.has(hostOf(u));

function state(id: string, v: WebContentsView): void {
  const wc = v.webContents;
  if (wc.isDestroyed()) return;
  emit('web:state', {
    profileId: id,
    url: wc.getURL(),
    title: wc.getTitle(),
    loading: wc.isLoading(),
    canBack: wc.navigationHistory.canGoBack(),
    canForward: wc.navigationHistory.canGoForward(),
    popup: popups.has(id),
  });
}

// claude.ai 以外へ移ろうとしたら止める。Google のログインはこの中ではできない（Google が埋め込みの画面でのログインを断る）ので案内を出す
function guard(id: string, url: string): boolean {
  if (isClaudeAi(url)) return true;
  if (isGoogleLogin(url)) {
    emit('web:notice', { profileId: id, message: 'Googleのログインの画面に、この画面のまま移ろうとしたので止めました。もう一度「Google で続ける」を押すと小さな窓で開きます。うまくいかないときは「メールで続ける」を使ってください。' });
  } else if (isHttps(url)) {
    shell.openExternal(url);
  }
  return false;
}

function create(id: string, first = HOME): WebContentsView {
  const ses = session.fromPartition(partitionOf(id));
  // Hikidashi（Electron）の名前を外して、ふつうの Chrome と同じ名乗りにする
  ses.setUserAgent(ses.getUserAgent().replace(/\s(?:Electron|shigoto[^\s/]*|hikidashi[^\s/]*|しごと机)\/\S+/gi, ''));
  // 通知・マイク・カメラ・位置などは使わせない（クリップボードへの書き込みだけ許す）
  ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'clipboard-sanitized-write');
  const v = new WebContentsView({ webPreferences: { session: ses, contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const wc = v.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (isLoginPopup(url)) {
      // ログインの窓：claude.ai の画面の上に重ねて開く。同じ保存場所で、終わると claude.ai に結果が戻る（Node は使わせない）
      return { action: 'allow', createWindow: (options) => openPopup(id, v, options) };
    }
    if (isClaudeAi(url)) wc.loadURL(url);
    else guard(id, url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => { if (!guard(id, url)) e.preventDefault(); });
  wc.on('will-redirect', (e) => { if (e.isMainFrame && !guard(id, e.url)) e.preventDefault(); });
  for (const ev of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated'] as const) {
    wc.on(ev as 'did-stop-loading', () => state(id, v));
  }
  // claude.ai の画面が落ちたら（真っ白・真っ黒のまま止まらないよう）知らせて読み直す
  wc.on('render-process-gone', (_e, d) => {
    if (d.reason === 'clean-exit') return;
    emit('web:notice', { profileId: id, message: 'claude.ai の画面が止まったので、読み直しました。' });
    setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 500);
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (isMain && code !== -3) emit('web:notice', { profileId: id, message: `claude.ai を開けませんでした（${desc || code}）。ネットワークを確かめて「再読み込み」を押してください。` });
    void url;
  });
  v.setVisible(false);
  views.set(id, v);
  wc.loadURL(first);
  return v;
}

function openPopup(id: string, parent: WebContentsView, options: Electron.BrowserWindowConstructorOptions): Electron.WebContents {
  closePopup(id);
  const pv = new WebContentsView({ webPreferences: { ...(options.webPreferences || {}), contextIsolation: true, nodeIntegration: false, sandbox: true }, webContents: (options as { webContents?: Electron.WebContents }).webContents });
  const pwc = pv.webContents;
  // ログインの窓の中：さらに窓は開かせない。https 以外へは移らせない
  pwc.setWindowOpenHandler(() => ({ action: 'deny' }));
  pwc.on('will-navigate', (e, url) => { if (!/^https:\/\//.test(url)) e.preventDefault(); });
  const done = () => {
    if (popups.get(id) !== pv) return;
    popups.delete(id);
    try { getWin()?.contentView.removeChildView(pv); } catch { /* 閉じたあと */ }
    state(id, parent);
  };
  // ページが window.close() を呼んだとき（ログインが終わったとき）。型の定義には無いが届く（Electron 45 で確かめた）
  (pwc as unknown as NodeJS.EventEmitter).on('close', done);
  pwc.on('destroyed', done);
  popups.set(id, pv);
  const w = getWin();
  if (w) w.contentView.addChildView(pv);
  pv.setBounds(popupBounds(lastBounds.get(id)));
  pv.setVisible(shown === id);
  state(id, parent);
  return pwc;
}

// ログインの窓の場所：claude.ai の画面の真ん中に、幅520・高さ720まで
function popupBounds(b?: { x: number; y: number; width: number; height: number }) {
  if (!b) return { x: 0, y: 0, width: 520, height: 720 };
  const width = Math.min(520, b.width);
  const height = Math.min(720, b.height);
  return { x: b.x + Math.round((b.width - width) / 2), y: b.y + Math.round((b.height - height) / 2), width, height };
}

function closePopup(id: string): void {
  const pv = popups.get(id);
  if (!pv) return;
  popups.delete(id);
  try { getWin()?.contentView.removeChildView(pv); } catch { /* 閉じたあと */ }
  try { pv.webContents.close(); } catch { /* 閉じたあと */ }
}

const clean = (b: WebBounds) => ({
  x: Math.max(0, Math.round(Number(b?.x) || 0)),
  y: Math.max(0, Math.round(Number(b?.y) || 0)),
  width: Math.max(0, Math.round(Number(b?.width) || 0)),
  height: Math.max(0, Math.round(Number(b?.height) || 0)),
});

// id の仕事場の claude.ai を、画面の bounds の場所に出す（ほかの仕事場の分は隠す）
export function show(id: string, bounds: WebBounds, first = HOME): Ok {
  const w = getWin();
  if (!w || !validKey(id)) return { ok: false, message: '画面がありません。' };
  let v = views.get(id);
  if (!v) v = create(id, first);
  if (!w.contentView.children.includes(v)) w.contentView.addChildView(v);
  for (const [other, ov] of views) if (other !== id) ov.setVisible(false);
  for (const [other, pv] of popups) if (other !== id) pv.setVisible(false);
  const b = clean(bounds);
  lastBounds.set(id, b);
  v.setBounds(b);
  v.setVisible(true);
  const pv = popups.get(id);
  if (pv) {
    // ログインの窓は、claude.ai の画面より上に置き直す
    try { w.contentView.addChildView(pv); } catch { /* 閉じたあと */ }
    pv.setBounds(popupBounds(b));
    pv.setVisible(true);
  }
  shown = id;
  state(id, v);
  return { ok: true };
}

// key を渡したときはその画面だけ、無ければ全部を引っ込める（タブが2つある仕事場で、隠したタブが出ている方まで隠さないように）
export function hide(key?: string): Ok {
  if (key) {
    views.get(key)?.setVisible(false);
    popups.get(key)?.setVisible(false);
    if (shown === key) shown = null;
    return { ok: true };
  }
  for (const v of views.values()) v.setVisible(false);
  for (const v of popups.values()) v.setVisible(false);
  shown = null;
  return { ok: true };
}

// いま開いているページ（「このページを最初に開く」のため）
export function currentUrl(key: string): string {
  const v = views.get(key);
  return v && !v.webContents.isDestroyed() ? v.webContents.getURL() : '';
}

export function nav(id: string, action: WebNav, home = HOME): Ok {
  if (!validKey(id)) return { ok: false, message: 'その仕事場はありません。' };
  // チャットの一覧（履歴）を開くときは、まだ開いていなければそこから開く
  if (!views.has(id) && action === 'recents') { create(id, RECENTS); return { ok: true }; }
  const v = views.get(id);
  if (!v) return { ok: false, message: 'まだ開いていません。' };
  const wc = v.webContents;
  if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
  else if (action === 'reload') wc.reload();
  else if (action === 'home') wc.loadURL(home);
  else if (action === 'recents') wc.loadURL(RECENTS);
  else if (action === 'closePopup') { closePopup(id); state(id, v); }
  return { ok: true };
}

// claude.ai のリンクを、そのタブで開く（claude.ai の中だけ。まだ開いていなければ、そのリンクから開く）
export function go(id: string, url: string): Ok {
  if (!validKey(id)) return { ok: false, message: 'その仕事場はありません。' };
  if (!isClaudeAi(url)) return { ok: false, message: 'claude.ai のリンク（https://claude.ai/…）だけ開けます。' };
  const v = views.get(id);
  if (!v) { create(id, url); return { ok: true }; }
  v.webContents.loadURL(url);
  return { ok: true };
}

// 外した仕事場：開いている画面を閉じ、その仕事場の claude.ai のログイン情報（保存場所）も消す
export async function forget(id: string): Promise<void> {
  for (const key of [id, `${id}~duet`]) {
    closePopup(key);
    const v = views.get(key);
    if (v) {
      views.delete(key);
      if (shown === key) shown = null;
      try { getWin()?.contentView.removeChildView(v); } catch { /* 閉じたあと */ }
      try { v.webContents.close(); } catch { /* 閉じたあと */ }
    }
  }
  try { await session.fromPartition(partitionOf(id)).clearStorageData(); } catch { /* 消せなくても動く */ }
}

// 窓を閉じたら作り直す（views は窓といっしょに消える）
export function reset(): void {
  for (const id of [...popups.keys()]) closePopup(id);
  for (const v of views.values()) { try { v.webContents.close(); } catch { /* 閉じたあと */ } }
  views.clear();
  shown = null;
}
