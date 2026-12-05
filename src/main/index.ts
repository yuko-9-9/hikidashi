// しごと机の起動と、画面とのやりとりの窓口（ipcMain）。
import { app, BrowserWindow, ipcMain, shell, safeStorage, nativeTheme, Menu, nativeImage } from 'electron';
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import path from 'node:path';
import * as store from './store';
import * as data from './data';
import * as claude from './claude';
import * as terms from './terms';
import * as muse from './muse';
import * as history from './history';
import * as appinfo from './appinfo';
import type { DataResult, Emit, InvokeMap, LoadOpts, Ok, SecretName, SendMap, Wrapped } from '../shared/types';

// しごと机は1つだけ開く。デスクトップのアイコンをもう一度押したときは、開いているウインドウを前に出す
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.exit(0);

let win: BrowserWindow | null = null;
const send: Emit = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };
const isHttps = (u: unknown): u is string => typeof u === 'string' && /^https:\/\//.test(u);
// 開発中（npm start）は electron-vite の画面のサーバー、それ以外は組み立て済みの out/renderer
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;

function createWindow(): void {
  const w = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 940,
    minHeight: 620,
    title: 'しごと机',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 24 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#12161B' : '#E6EAEE',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win = w;
  if (devUrl) w.loadURL(devUrl);
  else w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // 画面の中のリンクはブラウザで開き、アプリの中では移動しない
  w.webContents.setWindowOpenHandler(({ url }) => { if (isHttps(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e, url) => {
    const inApp = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!inApp) { e.preventDefault(); if (isHttps(url)) shell.openExternal(url); }
  });
  w.on('closed', () => { if (win === w) win = null; });
}

// 後片付け（終了・開き直しの前）
function cleanup(): void {
  terms.killAll();
  claude.stop();
  claude.stopLeft();
  muse.shutdown();
  history.flush();
}

// 開き直す：このフォルダのいまのコードを組み立て直して（electron-vite build）、起動し直す。
// 組み立てに失敗したときは開き直さず、今の画面のまま理由を出す。
let relaunching = false;
async function relaunch(): Promise<Ok> {
  const missing = appinfo.missingDeps();
  if (missing.length) return { ok: false, message: `部品が足りません（${missing.join('、')}）。ターミナルで npm install を実行してから開き直してください。` };
  // npm start（electron-vite dev --watch）で開いているときは、保存すると electron-vite が組み立て直して開き直す
  if (devUrl) return { ok: false, message: 'npm start で開いているときは、保存すると自動で反映されます（画面はすぐ、裏方は開き直して）。' };
  if (relaunching) return { ok: false, message: 'いま組み立て直しているところです。少し待ってください。' };
  relaunching = true;
  try {
    const b = await appinfo.build();
    if (!b.ok) return { ok: false, message: `組み立て直しに失敗したので、開き直していません：${b.message}` };
    cleanup();
    app.relaunch();
    app.exit(0);
    return { ok: true };
  } finally {
    relaunching = false;
  }
}

function buildMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    { label: 'しごと机', submenu: [
      { role: 'about', label: 'しごと机について' },
      { type: 'separator' },
      { label: '開き直して最新にする', accelerator: 'CmdOrCtrl+Shift+R', click: () => { relaunch().then((r) => { if (!r.ok) send('app:problem', r); }); } },
      { label: '設定…', accelerator: 'CmdOrCtrl+,', click: () => send('menu:settings', {}) },
      { type: 'separator' },
      { role: 'hide', label: 'しごと机を隠す' },
      { role: 'hideOthers', label: 'ほかを隠す' },
      { role: 'unhide', label: 'すべてを表示' },
      { type: 'separator' },
      { role: 'quit', label: 'しごと机を終了' },
    ] },
    // 編集メニューは消さない（消すと ⌘C・⌘V が効かなくなる）
    { label: '編集', submenu: [
      { role: 'undo', label: '取り消す' },
      { role: 'redo', label: 'やり直す' },
      { type: 'separator' },
      { role: 'cut', label: '切り取り' },
      { role: 'copy', label: 'コピー' },
      { role: 'paste', label: '貼り付け' },
      { role: 'selectAll', label: 'すべてを選択' },
    ] },
    { label: '表示', submenu: [
      { role: 'reload', label: '画面だけ読み込み直す' },
      { role: 'toggleDevTools', label: '開発者ツール' },
      { type: 'separator' },
      { role: 'resetZoom', label: '実際のサイズ' },
      { role: 'zoomIn', label: '拡大' },
      { role: 'zoomOut', label: '縮小' },
      { type: 'separator' },
      { role: 'togglefullscreen', label: 'フルスクリーン' },
    ] },
    { role: 'windowMenu', label: 'ウインドウ' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function wrap<T>(fn: () => T | Promise<T>): Promise<Wrapped<T>> {
  try { return { ok: true, value: await fn() }; } catch (e) {
    const err = e as Error & { code?: string };
    return { ok: false, code: err?.code || 'error', message: String(err?.message || e) };
  }
}

// 型つきの窓口：チャンネルの名前と、引数・返り値の形を shared/types.ts の InvokeMap とそろえる
function handle<K extends keyof InvokeMap>(
  channel: K,
  fn: (...args: InvokeMap[K]['args']) => InvokeMap[K]['ret'] | Promise<InvokeMap[K]['ret']>,
): void {
  ipcMain.handle(channel, (_e: IpcMainInvokeEvent, ...args: unknown[]) => fn(...(args as InvokeMap[K]['args'])));
}
function listen<K extends keyof SendMap>(channel: K, fn: (...args: SendMap[K]) => void): void {
  ipcMain.on(channel, (_e, ...args: unknown[]) => fn(...(args as SendMap[K])));
}

function registerIpc(): void {
  handle('settings:get', () => store.publicSettings());
  handle('settings:save', (patch) => store.save(patch));
  handle('secret:set', (name, value) => wrap(() => store.setSecret(name, value)));

  // 左の欄：トークン類があれば直接読み、なければ claude.ai のコネクタ経由（Claude）で読む
  const left = <T>(kind: 'calendar' | 'chatwork' | 'notion', secret: SecretName, direct: () => Promise<T>) =>
    async (opts?: LoadOpts): Promise<DataResult<T>> => {
      if (store.getSecret(secret)) return { ...(await wrap(direct)), via: 'token', at: Date.now() } as DataResult<T>;
      return claude.left(kind, { force: !!(opts && opts.force) }) as Promise<DataResult<T>>;
    };
  handle('data:calendar', left('calendar', 'icalUrl', () => data.calendar(store.getSecret('icalUrl'))));
  handle('data:chatwork', left('chatwork', 'chatworkToken', () => data.chatwork(store.getSecret('chatworkToken'))));
  handle('data:notion', left('notion', 'notionToken', () => {
    const s = store.get();
    return data.notionTasks(store.getSecret('notionToken'), s.notionUserId, s.notionSources, s.notionProps);
  }));
  handle('notion:findUser', (email) => wrap(() => (store.getSecret('notionToken')
    ? data.notionFindUser(store.getSecret('notionToken'), email)
    : claude.notionFindUser(email))));
  handle('notion:describeSource', (input) => wrap(() => (store.getSecret('notionToken')
    ? data.notionDescribeSource(store.getSecret('notionToken'), input)
    : claude.notionDescribeSource(input))));

  handle('open:external', (url) => { if (isHttps(url)) shell.openExternal(url); });

  handle('term:start', (id, opts) => terms.start(id, opts));
  listen('term:write', (id, d) => terms.write(id, d));
  listen('term:resize', (id, c, r) => terms.resize(id, c, r));
  handle('term:kill', (id) => terms.kill(id));

  handle('claude:send', (payload) => claude.send(payload));
  handle('claude:stop', () => claude.stop());
  handle('claude:new', () => claude.newChat());
  handle('claude:permission', (id, allow) => claude.answerPermission(id, allow));
  handle('claude:open', (id) => claude.openConversation(String(id || '')));
  handle('claude:usage', () => claude.usage());
  handle('claude:authStatus', (profileId) => claude.authStatus(String(profileId || '')));

  // 会話の記録（一覧・名前の変更・削除）
  handle('history:list', (kind) => history.list(kind === 'muse' ? 'muse' : 'claude'));
  handle('history:rename', (id, title) => history.rename(String(id || ''), title));
  handle('history:remove', (id) => history.remove(String(id || '')));
  // しごと机の外で話した会話（Claude Code の Codeタブ・ターミナル／Muse Code の端末など）
  handle('history:external', (kind) => (kind === 'muse' ? muse.externalSessions() : claude.codeSessions()));

  // Muse Code の会話（SDK で muse serve を動かす）
  handle('muse:send', (payload) => muse.send(payload));
  handle('muse:stop', () => muse.stop());
  handle('muse:new', () => muse.newChat());
  handle('muse:approval', (id, choiceId) => muse.answerApproval(id, choiceId));
  handle('muse:question', (id, answers) => muse.answerQuestion(id, answers));
  handle('muse:open', (id) => muse.openConversation(String(id || '')));
  handle('muse:usage', (opts) => muse.usage({ refresh: !!(opts && opts.refresh) }));

  // しごと机そのもの（今の版・開き直し）
  handle('app:info', () => appinfo.info());
  handle('app:relaunch', () => relaunch());
}

app.on('second-instance', () => {
  if (!win) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

app.whenReady().then(() => {
  if (!gotLock) return;
  // デスクトップのアイコンから開いたときは PATH が短いので、ふだんのターミナルの PATH にそろえる（端末・Claude のコマンド用）
  if (process.env.SHIGOTO_LAUNCHER === '1') appinfo.loginPath().then((p) => { if (p) process.env.PATH = p; });
  // ターミナルから開いたときも、Dock にしごと机のアイコンを出す（.app から開いたときは .app のアイコン）
  if (process.platform === 'darwin' && app.dock && process.env.SHIGOTO_LAUNCHER !== '1') {
    try { app.dock.setIcon(nativeImage.createFromPath(path.join(appinfo.ROOT, 'build', 'icon.png'))); } catch { /* 無くても動く */ }
  }
  buildMenu();
  store.init(app.getPath('userData'), safeStorage);
  history.init(app.getPath('userData'));
  claude.init(send, store);
  terms.init(send, store);
  muse.init(send, store, { expandHome: claude.expandHome, appVersion: app.getVersion(), dataDir: app.getPath('userData') });
  registerIpc();
  createWindow();
  // デスクトップのアイコンから開いたとき、最新のコードを組み立てられなかったら、そのことを画面に出す
  if (process.env.SHIGOTO_BUILD_FAILED === '1') {
    win?.webContents.once('did-finish-load', () => setTimeout(() => send('app:problem', {
      ok: false, message: '最新のコードを組み立てられなかったので、前に組み立てたもので開いています。ターミナルで npm run build を実行すると理由がわかります。',
    }), 800));
  }
  // コードが変わったら画面に知らせる（「開き直して最新にする」を出す）。npm start のときは electron-vite が反映するので出さない
  if (!devUrl) appinfo.watchCode((change) => send('app:changed', change));
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  cleanup();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => { cleanup(); });
