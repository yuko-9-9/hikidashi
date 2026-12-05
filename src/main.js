'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, nativeTheme, Menu, nativeImage } = require('electron');
const path = require('path');
const store = require('./store');
const data = require('./data');
const claude = require('./claude');
const terms = require('./terms');
const muse = require('./muse');
const history = require('./history');
const appinfo = require('./appinfo');

// しごと机は1つだけ開く。デスクトップのアイコンをもう一度押したときは、開いているウインドウを前に出す
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.exit(0);

let win = null;
const send = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };
const isHttps = (u) => typeof u === 'string' && /^https:\/\//.test(u);

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 940,
    minHeight: 620,
    title: 'しごと机',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 18, y: 24 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#12161B' : '#E6EAEE',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // 画面の中のリンクはブラウザで開き、アプリの中では移動しない
  win.webContents.setWindowOpenHandler(({ url }) => { if (isHttps(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('file://')) { e.preventDefault(); if (isHttps(url)) shell.openExternal(url); }
  });
  win.on('closed', () => { win = null; });
}

// 後片付け（終了・開き直しの前）
function cleanup() {
  terms.killAll();
  claude.stop();
  claude.stopLeft();
  muse.shutdown();
  history.flush();
}
// 開き直す：このフォルダのいまのコードで起動し直す（デスクトップのアイコンから開いたときも同じ）
function relaunch() {
  const missing = appinfo.missingDeps();
  if (missing.length) return { ok: false, message: `部品が足りません（${missing.join('、')}）。ターミナルで npm install を実行してから開き直してください。` };
  cleanup();
  app.relaunch();
  app.exit(0);
  return { ok: true };
}

function buildMenu() {
  const template = [
    { label: 'しごと机', submenu: [
      { role: 'about', label: 'しごと机について' },
      { type: 'separator' },
      { label: '開き直して最新にする', accelerator: 'CmdOrCtrl+Shift+R', click: () => { const r = relaunch(); if (!r.ok) send('app:problem', r); } },
      { label: '設定…', accelerator: 'CmdOrCtrl+,', click: () => send('menu:settings', {}) },
      { type: 'separator' },
      { role: 'hide', label: 'しごと机を隠す' },
      { role: 'hideOthers', label: 'ほかを隠す' },
      { role: 'unhide', label: 'すべてを表示' },
      { type: 'separator' },
      { role: 'quit', label: 'しごと机を終了' },
    ] },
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

async function wrap(fn) {
  try { return { ok: true, value: await fn() }; } catch (e) { return { ok: false, code: e.code || 'error', message: String((e && e.message) || e) }; }
}

function registerIpc() {
  ipcMain.handle('settings:get', () => store.publicSettings());
  ipcMain.handle('settings:save', (_e, patch) => store.save(patch));
  ipcMain.handle('secret:set', (_e, name, value) => wrap(() => store.setSecret(name, value)));

  // 左の欄：トークン類があれば直接読み、なければ claude.ai のコネクタ経由（Claude）で読む
  const left = (kind, secret, direct) => async (_e, opts) => {
    if (store.getSecret(secret)) return { ...(await wrap(direct)), via: 'token', at: Date.now() };
    return claude.left(kind, { force: !!(opts && opts.force) });
  };
  ipcMain.handle('data:calendar', left('calendar', 'icalUrl', () => data.calendar(store.getSecret('icalUrl'))));
  ipcMain.handle('data:chatwork', left('chatwork', 'chatworkToken', () => data.chatwork(store.getSecret('chatworkToken'))));
  ipcMain.handle('data:notion', left('notion', 'notionToken', () => {
    const s = store.get();
    return data.notionTasks(store.getSecret('notionToken'), s.notionUserId, s.notionSources, s.notionProps);
  }));
  ipcMain.handle('notion:findUser', (_e, email) => wrap(() => (store.getSecret('notionToken')
    ? data.notionFindUser(store.getSecret('notionToken'), email)
    : claude.notionFindUser(email))));
  ipcMain.handle('notion:describeSource', (_e, input) => wrap(() => (store.getSecret('notionToken')
    ? data.notionDescribeSource(store.getSecret('notionToken'), input)
    : claude.notionDescribeSource(input))));

  ipcMain.handle('open:external', (_e, url) => { if (isHttps(url)) shell.openExternal(url); });

  ipcMain.handle('term:start', (_e, id, opts) => terms.start(id, opts));
  ipcMain.on('term:write', (_e, id, d) => terms.write(id, d));
  ipcMain.on('term:resize', (_e, id, c, r) => terms.resize(id, c, r));
  ipcMain.handle('term:kill', (_e, id) => terms.kill(id));

  ipcMain.handle('claude:send', (_e, payload) => claude.send(payload));
  ipcMain.handle('claude:stop', () => claude.stop());
  ipcMain.handle('claude:new', () => claude.newChat());
  ipcMain.handle('claude:permission', (_e, id, allow) => claude.answerPermission(id, allow));
  ipcMain.handle('claude:open', (_e, id) => claude.openConversation(String(id || '')));
  ipcMain.handle('claude:usage', () => claude.usage());

  // 会話の記録（一覧・名前の変更・削除）
  ipcMain.handle('history:list', (_e, kind) => history.list(kind === 'muse' ? 'muse' : 'claude'));
  ipcMain.handle('history:rename', (_e, id, title) => history.rename(String(id || ''), title));
  ipcMain.handle('history:remove', (_e, id) => history.remove(String(id || '')));
  // しごと机の外で話した会話（Claude Code の Codeタブ・ターミナル／Muse Code の端末など）
  ipcMain.handle('history:external', (_e, kind) => (kind === 'muse' ? muse.externalSessions() : claude.codeSessions()));

  // Muse Code の会話（SDK で muse serve を動かす）
  ipcMain.handle('muse:send', (_e, payload) => muse.send(payload));
  ipcMain.handle('muse:stop', () => muse.stop());
  ipcMain.handle('muse:new', () => muse.newChat());
  ipcMain.handle('muse:approval', (_e, id, choiceId) => muse.answerApproval(id, choiceId));
  ipcMain.handle('muse:question', (_e, id, answers) => muse.answerQuestion(id, answers));
  ipcMain.handle('muse:open', (_e, id) => muse.openConversation(String(id || '')));
  ipcMain.handle('muse:usage', () => muse.usage());

  // しごと机そのもの（今の版・開き直し）
  ipcMain.handle('app:info', () => appinfo.info());
  ipcMain.handle('app:relaunch', () => relaunch());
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
    try { app.dock.setIcon(nativeImage.createFromPath(path.join(__dirname, '..', 'build', 'icon.png'))); } catch { /* 無くても動く */ }
  }
  buildMenu();
  store.init(app.getPath('userData'), safeStorage);
  history.init(app.getPath('userData'));
  claude.init(send, store);
  terms.init(send, store, claude);
  muse.init(send, store, { expandHome: claude.expandHome, appVersion: app.getVersion() });
  registerIpc();
  createWindow();
  // コードが変わったら画面に知らせる（「開き直して最新にする」を出す）
  appinfo.watchCode((change) => send('app:changed', change));
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  cleanup();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => { cleanup(); });
