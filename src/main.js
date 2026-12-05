'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, nativeTheme } = require('electron');
const path = require('path');
const store = require('./store');
const data = require('./data');
const claude = require('./claude');
const terms = require('./terms');
const muse = require('./muse');
const history = require('./history');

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

  // Muse Code の会話（SDK で muse serve を動かす）
  ipcMain.handle('muse:send', (_e, payload) => muse.send(payload));
  ipcMain.handle('muse:stop', () => muse.stop());
  ipcMain.handle('muse:new', () => muse.newChat());
  ipcMain.handle('muse:approval', (_e, id, choiceId) => muse.answerApproval(id, choiceId));
  ipcMain.handle('muse:question', (_e, id, answers) => muse.answerQuestion(id, answers));
  ipcMain.handle('muse:open', (_e, id) => muse.openConversation(String(id || '')));
  ipcMain.handle('muse:usage', () => muse.usage());
}

app.whenReady().then(() => {
  store.init(app.getPath('userData'), safeStorage);
  history.init(app.getPath('userData'));
  claude.init(send, store);
  terms.init(send, store, claude);
  muse.init(send, store, { expandHome: claude.expandHome, appVersion: app.getVersion() });
  registerIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  terms.killAll();
  claude.stop();
  claude.stopLeft();
  muse.shutdown();
  history.flush();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => { terms.killAll(); claude.stop(); claude.stopLeft(); muse.shutdown(); history.flush(); });
