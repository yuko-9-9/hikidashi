'use strict';
const { app, BrowserWindow, ipcMain, shell, safeStorage, nativeTheme } = require('electron');
const path = require('path');
const store = require('./store');
const data = require('./data');
const claude = require('./claude');
const terms = require('./terms');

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
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#131714' : '#E7EBE4',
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

  ipcMain.handle('data:calendar', () => wrap(() => data.calendar(store.getSecret('icalUrl'))));
  ipcMain.handle('data:chatwork', () => wrap(() => data.chatwork(store.getSecret('chatworkToken'))));
  ipcMain.handle('data:notion', () => wrap(() => {
    const s = store.get();
    return data.notionTasks(store.getSecret('notionToken'), s.notionUserId, s.notionSources, s.notionProps);
  }));
  ipcMain.handle('notion:findUser', (_e, email) => wrap(() => data.notionFindUser(store.getSecret('notionToken'), email)));
  ipcMain.handle('notion:describeSource', (_e, input) => wrap(() => data.notionDescribeSource(store.getSecret('notionToken'), input)));

  ipcMain.handle('open:external', (_e, url) => { if (isHttps(url)) shell.openExternal(url); });

  ipcMain.handle('term:start', (_e, id, opts) => terms.start(id, opts));
  ipcMain.on('term:write', (_e, id, d) => terms.write(id, d));
  ipcMain.on('term:resize', (_e, id, c, r) => terms.resize(id, c, r));
  ipcMain.handle('term:kill', (_e, id) => terms.kill(id));

  ipcMain.handle('claude:send', (_e, payload) => claude.send(payload));
  ipcMain.handle('claude:stop', () => claude.stop());
  ipcMain.handle('claude:new', () => claude.newChat());
  ipcMain.handle('claude:permission', (_e, id, allow) => claude.answerPermission(id, allow));
}

app.whenReady().then(() => {
  store.init(app.getPath('userData'), safeStorage);
  claude.init(send, store);
  terms.init(send, store, claude);
  registerIpc();
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => {
  terms.killAll();
  claude.stop();
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', () => { terms.killAll(); claude.stop(); });
