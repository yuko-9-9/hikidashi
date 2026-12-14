// Hikidashi の起動と、画面とのやりとりの窓口（ipcMain）。
import { app, BrowserWindow, ipcMain, shell, safeStorage, nativeTheme, Menu, nativeImage, clipboard, ClipboardItem, dialog, screen } from 'electron';
import type { IpcMainInvokeEvent, MenuItemConstructorOptions } from 'electron';
import path from 'node:path';
import { execFile } from 'node:child_process';
import * as store from './store';
import * as data from './data';
import * as claude from './claude';
import * as calendar from './calendar';
import * as webview from './webview';
import * as notes from './notes';
import * as icons from './icons';
import * as terms from './terms';
import * as outside from './outside';
import * as images from './images';
import * as winplace from './winplace';
import fs from 'node:fs';
import os from 'node:os';

// 「Claude Duet」のタブで最初に開くページ（自分で選んでいないとき）。Claude Duet はパソコンでは claude.ai で開く
const DUET_HOME = 'https://claude.ai/';
import * as muse from './muse';
import * as history from './history';
import * as appinfo from './appinfo';
import type { DataResult, Emit, InvokeMap, LoadOpts, Ok, PeekData, SecretName, SendMap, SlackData, Wrapped } from '../shared/types';

// Hikidashi は1つだけ開く。デスクトップのアイコンをもう一度押したときは、開いているウインドウを前に出す
// 名前を「しごと机」から「Hikidashi」に変えた（2026-12-14）。前の名前で使っていた記録（設定・会話・claude.ai のログインなど）と、
// トークンを守る鍵（Mac のキーチェーンの「しごと机 Safe Storage」）は、アプリの名前で場所が決まる。前の記録があれば、中では前の名前のままにして、
// そのまま引き継ぐ（画面・メニュー・Dock・「このアプリについて」の名前は Hikidashi）。前の記録が無い Mac では、はじめから Hikidashi の名前で置く。
// ※ キーチェーンの名前は、このファイルを読み終えたあとに Electron が決めるので、ここ（いちばん上）で名前を戻しておく
const LEGACY_NAME = 'しごと机';
const legacyDir = path.join(app.getPath('appData'), LEGACY_NAME);
if (fs.existsSync(legacyDir)) {
  app.setName(LEGACY_NAME);
  app.setPath('userData', legacyDir);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.exit(0);

let win: BrowserWindow | null = null;
const send: Emit = (channel, payload) => { if (win && !win.isDestroyed()) win.webContents.send(channel, payload); };
const isHttps = (u: unknown): u is string => typeof u === 'string' && /^https:\/\//.test(u);
// 開発中（npm start）は electron-vite の画面のサーバー、それ以外は組み立て済みの out/renderer
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;

// 窓のあったディスプレイと大きさを残す（閉じる・開き直す・動かしたとき）。次に開くとき、そのディスプレイで開く
function rememberWindow(): void {
  const w = win;
  if (!w || w.isDestroyed()) return;
  try {
    const now = w.getBounds();
    winplace.save({ displayId: screen.getDisplayMatching(now).id, bounds: w.isFullScreen() ? now : w.getNormalBounds() });
  } catch { /* 残せなくても続ける */ }
}

function createWindow(): void {
  winplace.init(app.getPath('userData'));
  const displays = screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea }));
  const spot = winplace.place(winplace.load(), displays, screen.getPrimaryDisplay().id);
  const w = new BrowserWindow({
    // 前に使っていたディスプレイに置いてから、フルスクリーンにする（メインのディスプレイに戻らないように）
    ...spot.bounds,
    minWidth: 940,
    minHeight: 620,
    title: 'Hikidashi',
    titleBarStyle: 'hiddenInset',
    // 起動したとき・開き直したときはフルスクリーンで開く
    fullscreen: true,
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
  // 念のため：フルスクリーンが別のディスプレイで始まっていたら、残したディスプレイに移してから入り直す
  w.once('ready-to-show', () => {
    try {
      if (screen.getDisplayMatching(w.getBounds()).id === spot.displayId) return;
      w.once('leave-full-screen', () => { w.setBounds(spot.bounds); w.setFullScreen(true); });
      if (w.isFullScreen()) w.setFullScreen(false); else { w.setBounds(spot.bounds); w.setFullScreen(true); }
    } catch { /* 移せなくてもそのまま使える */ }
  });
  for (const ev of ['close', 'moved', 'resized', 'enter-full-screen', 'leave-full-screen'] as const) w.on(ev as 'close', rememberWindow);
  if (devUrl) w.loadURL(devUrl);
  else w.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // 画面の中のリンクはブラウザで開き、アプリの中では移動しない
  w.webContents.setWindowOpenHandler(({ url }) => { if (isHttps(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (e, url) => {
    const inApp = devUrl ? url.startsWith(devUrl) : url.startsWith('file://');
    if (!inApp) { e.preventDefault(); if (isHttps(url)) shell.openExternal(url); }
  });
  w.on('closed', () => { if (win === w) win = null; webview.reset(); });
}

// アプリで開く。Googleカレンダーは Google Chrome（無ければふだんのブラウザ）。Slack・Notion はそのアプリ（入っていなければブラウザ）
const hasApp = (scheme: string): boolean => { try { return !!app.getApplicationNameForProtocol(scheme); } catch { return false; } };
function openInChrome(url: string): Promise<void> {
  return new Promise((resolve) => {
    execFile('open', ['-a', 'Google Chrome', url], (err) => { if (err) shell.openExternal(url); resolve(); });
  });
}
async function openApp(target: 'gcal' | 'slack' | 'notion' | 'chatwork', url: string): Promise<Ok> {
  if (target === 'gcal') {
    await openInChrome(/^https:\/\/calendar\.google\.com\//.test(url) ? url : 'https://calendar.google.com/calendar/r/day');
    return { ok: true };
  }
  if (target === 'slack') {
    // Slack のアプリを開く（メッセージを直接開く形は Slack に無いので、メッセージはリンクから開く）
    if (hasApp('slack://')) await shell.openExternal('slack://open');
    else await shell.openExternal('https://app.slack.com/client');
    return { ok: true };
  }
  if (target === 'notion') {
    // Notion のページは notion://www.notion.so/<ページのID> でアプリに開く。ページの指定が無ければアプリだけ開く
    const web = /^https:\/\/([a-z0-9-]+\.)*(notion\.so|notion\.com|notion\.site)\//i.test(url) ? url : '';
    const id = web ? data.normalizeId(web).replace(/-/g, '') : '';
    if (hasApp('notion://')) await shell.openExternal(id ? `notion://www.notion.so/${id}` : 'notion://www.notion.so/');
    else await shell.openExternal(web || 'https://www.notion.so/');
    return { ok: true };
  }
  if (target === 'chatwork') {
    // Chatwork のアプリ（アプリのフォルダにあれば）。無ければブラウザで Chatwork を開く
    for (const where of ['/Applications', path.join(os.homedir(), 'Applications')]) {
      for (const name of ['Chatwork.app', 'ChatWork.app']) {
        const p = path.join(where, name);
        if (fs.existsSync(p) && !(await shell.openPath(p))) return { ok: true };
      }
    }
    await shell.openExternal('https://www.chatwork.com/');
    return { ok: true };
  }
  return { ok: false, message: '開けませんでした。' };
}

// 後片付け（終了・開き直しの前）
function cleanup(): void {
  rememberWindow();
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
    { label: 'Hikidashi', submenu: [
      { role: 'about', label: 'Hikidashi について' },
      { type: 'separator' },
      { label: '開き直して最新にする', accelerator: 'CmdOrCtrl+Shift+R', click: () => { relaunch().then((r) => { if (!r.ok) send('app:problem', r); }); } },
      { label: '設定…', accelerator: 'CmdOrCtrl+,', click: () => send('menu:settings', {}) },
      { type: 'separator' },
      { role: 'hide', label: 'Hikidashi を隠す' },
      { role: 'hideOthers', label: 'ほかを隠す' },
      { role: 'unhide', label: 'すべてを表示' },
      { type: 'separator' },
      { role: 'quit', label: 'Hikidashi を終了' },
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
  handle('settings:save', (patch) => {
    const before = store.get().profiles.map((p) => p.id);
    const after = store.save(patch);
    // 明るい表示・暗い表示：Electron に伝えると、画面も claude.ai の画面も合わせて変わる
    if (patch && 'theme' in patch) nativeTheme.themeSource = after.theme;
    // 外した仕事場の claude.ai のログイン情報も消し、その仕事場のターミナルのシェルも終わらせる
    for (const id of before) if (!after.profiles.some((p) => p.id === id)) { webview.forget(id); terms.kill(`shell:${id}`); }
    return after;
  });
  // トークンを保存する前に、そのサービスを1回読んで確かめる（鍵が違えば保存しない。つながらないだけなら保存する）
  handle('secret:set', async (name, value) => {
    const v = typeof value === 'string' ? value.trim() : '';
    if (v && (name === 'chatworkToken' || name === 'notionToken')) {
      try { await data.checkToken(name, v); } catch (e) {
        const err = e as Error & { code?: string };
        if (err.code === 'auth') {
          const label = name === 'chatworkToken' ? 'Chatwork の API トークン' : 'Notion の連携トークン';
          return { ok: false, code: 'auth', message: `このトークンでは読めなかったので、保存していません（${String(err.message).replace(/^.*（(\d+)）。?$/, '$1')}）。${label}を入れたか（ほかのサービスのトークンでないか）、コピーで欠けていないかを確かめてください。` };
        }
      }
    }
    return wrap(() => store.setSecret(name, v));
  });

  // 予定：全部の取り込み先（iCal のアドレス・各仕事場の Claude 経由）をまとめて出す
  const calDeps: calendar.CalDeps = {
    calendars: () => store.get().calendars,
    url: (id) => store.calendarUrl(id),
    profiles: () => store.get().profiles,
    fetchIcal: (url) => data.calendar(url),
    cached: (pid) => claude.leftCached('calendar', pid) as ReturnType<calendar.CalDeps['cached']>,
    refresh: (pid, force) => claude.left('calendar', { force, profileId: pid }),
    changed: () => send('data:changed', { pane: 'cal' }),
  };
  handle('data:calendar', (opts) => calendar.load(calDeps, opts || {}));
  handle('cal:add', (src) => wrap(() => store.addCalendar(src)));

  // Chatwork・Notion：選んでいる仕事場の鍵（トークン）があれば直接読み、なければその仕事場の Claude（コネクタ経由）で読む。
  // claude.ai の画面を開く仕事場（コネクタが使えない）でトークンも無ければ、設定で入れるよう案内する
  const LABEL = { chatwork: { name: 'Chatwork', key: 'APIトークン' }, notion: { name: 'Notion', key: '連携トークン' } };
  const left = <T>(kind: 'chatwork' | 'notion', secret: SecretName, direct: (token: string) => Promise<T>) =>
    async (opts?: LoadOpts): Promise<DataResult<T>> => {
      const p = store.activeProfile();
      if (!p.left.includes(kind)) return { ok: false, code: 'hidden', message: 'この仕事場では出さない設定です。' };
      const token = store.getSecret(secret, p.id);
      if (token) {
        const r = await wrap(() => direct(token));
        // トークンで読めなかったとき、Claude Code の仕事場なら、トークンを消せば Claude 経由に戻ることを添える
        const fail = r as { ok: boolean; code?: string; message?: string };
        if (!fail.ok && fail.code === 'auth' && p.claude === 'code') fail.message = `${fail.message || ''}設定の「Claudeを通さずに読む（トークン）」で${LABEL[kind].name}のトークンを消すと、この仕事場の Claude 経由で読むのに戻ります。`;
        return { ...r, via: 'token', at: Date.now(), profileId: p.id } as DataResult<T>;
      }
      if (p.claude === 'code') return claude.left(kind, { force: !!(opts && opts.force), profileId: p.id }) as Promise<DataResult<T>>;
      return { ok: false, code: 'not_configured', message: `設定の「この仕事場の左の欄」で${LABEL[kind].name}の${LABEL[kind].key}を入れると、ここに出ます。` };
    };
  handle('data:chatwork', left('chatwork', 'chatworkToken', (token) => data.chatwork(token)));
  handle('data:notion', left('notion', 'notionToken', (token) => {
    const s = store.get();
    return data.notionTasks(token, s.notionUserId, s.notionSources, s.notionProps);
  }));
  // Slack：会社の Claude（コネクタ経由）だけで読む。トークンでは読まない
  handle('data:slack', async (opts) => {
    const p = store.activeProfile();
    if (!p.left.includes('slack')) return { ok: false, code: 'hidden', message: 'この仕事場では出さない設定です。' };
    if (p.claude !== 'code') return { ok: false, code: 'not_configured', message: 'Slackは、Claude Codeの仕事場のClaude（claude.aiのSlackコネクタ）経由で読みます。' };
    return claude.left('slack', { force: !!(opts && opts.force), profileId: p.id }) as Promise<DataResult<SlackData>>;
  });
  const notionVia = <T>(direct: (token: string) => Promise<T>, viaClaude: () => Promise<T>) => wrap(() => {
    const token = store.getSecret('notionToken');
    if (token) return direct(token);
    if (store.activeProfile().claude === 'code') return viaClaude();
    throw new Error('この仕事場は claude.ai の画面を開く設定なので、先に「Notionの連携トークン」を入れてください。');
  });
  handle('notion:findUser', (email) => notionVia((t) => data.notionFindUser(t, email), () => claude.notionFindUser(email)));
  handle('notion:describeSource', (input) => notionVia((t) => data.notionDescribeSource(t, input), () => claude.notionDescribeSource(input)));

  handle('open:external', (url) => { if (isHttps(url)) shell.openExternal(url); });
  handle('icon:get', (key) => icons.get(key));
  // 覗き見：左の欄の項目の中身を読む（読むだけ。Chatwork は既読にしない）
  handle('peek:get', (req) => wrap(async (): Promise<PeekData> => {
    const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
    if (!req || typeof req !== 'object') throw fail('bad_config', '読むものの指定が正しくありません。');
    if (req.kind === 'cw-room') {
      const token = store.getSecret('chatworkToken', store.activeProfile().id);
      if (!token) throw fail('not_configured', 'Chatwork の APIトークンが入っていないので、ここでは中身を読めません。設定の「この仕事場の左の欄」でトークンを入れると読めるようになります。');
      return data.chatworkMessages(token, Number(req.roomId));
    }
    if (req.kind === 'notion') {
      if (!isHttps(req.url)) throw fail('bad_config', 'このタスクにはページのリンクがありません。');
      const pid = typeof req.profileId === 'string' && req.profileId ? req.profileId : store.activeProfile().id;
      const token = store.getSecret('notionToken', pid);
      if (token) return data.notionPage(token, req.url);
      return claude.peekNotion(pid, req.url);
    }
    if (req.kind === 'slack-thread') {
      if (!isHttps(req.url)) throw fail('bad_config', 'このメッセージにはリンクがありません。');
      return claude.peekSlackThread(typeof req.profileId === 'string' ? req.profileId : undefined, req.url);
    }
    throw fail('bad_config', '読むものの指定が正しくありません。');
  }));
  handle('open:app', (target, url) => openApp(target, typeof url === 'string' ? url : ''));

  handle('term:start', (id, opts) => terms.start(id, opts));
  listen('term:write', (id, d) => terms.write(id, d));
  listen('term:resize', (id, c, r) => terms.resize(id, c, r));
  handle('term:kill', (id) => terms.kill(id));
  handle('term:apps', () => { const apps = outside.list(); return { apps, chosen: outside.choose(store.get().termApp, apps) }; });
  // 外のターミナルで開く（フォルダの指定が無ければ設定のフォルダ）。アプリは決まった一覧の中からだけ
  handle('term:outside', (dir) => {
    const s = store.get();
    const target = claude.expandHome(typeof dir === 'string' && dir.trim() ? dir.trim() : s.termDir || '~');
    return outside.open(s.termApp, target, (u) => shell.openExternal(u));
  });

  handle('claude:send', (payload) => claude.send(payload));
  handle('claude:stop', () => claude.stop());
  handle('claude:new', () => claude.newChat());
  handle('claude:permission', (id, allow) => claude.answerPermission(id, allow));
  handle('claude:open', (id) => claude.openConversation(String(id || '')));
  handle('claude:live', () => claude.live());
  handle('claude:reload', (id) => claude.reloadConversation(String(id || '')));
  handle('claude:usage', () => claude.usage());
  handle('claude:models', () => claude.models());
  handle('claude:authStatus', (profileId) => claude.authStatus(String(profileId || '')));

  // 会話の記録（一覧・名前の変更・削除）
  // 会話の一覧は、いまの仕事場の会話だけ（会社の会話を個人の仕事場に出さない）
  handle('history:list', (kind) => history.listFor(kind === 'muse' ? 'muse' : 'claude', store.activeProfile().id));
  handle('history:rename', (id, title) => history.rename(String(id || ''), title));
  handle('history:remove', (id) => history.remove(String(id || '')));
  // Hikidashi の外で話した会話（Claude Code の Codeタブ・ターミナル／Muse Code の端末など）
  handle('history:unhide', (kind) => history.unhideAll(kind === 'muse' ? 'muse' : 'claude'));
  // 一覧から外した外の会話は出さない（数だけ返す）
  handle('history:external', async (kind) => {
    const k = kind === 'muse' ? 'muse' : 'claude';
    const r = await (k === 'muse' ? muse.externalSessions() : claude.codeSessions());
    return { ...r, items: (r.items || []).filter((m) => !history.isHidden(m.id)), hidden: history.hiddenCount(k) };
  });

  // Muse Code の会話（SDK で muse serve を動かす）
  handle('muse:send', (slot, payload) => muse.send(String(slot || ''), payload));
  handle('muse:stop', (slot) => muse.stop(String(slot || '')));
  handle('muse:unqueue', (slot) => muse.unqueue(String(slot || '')));
  handle('muse:close', (slot) => muse.close(String(slot || '')));
  handle('muse:fork', (from, to, opts) => muse.fork(String(from || ''), String(to || ''), { lastTurnId: opts && opts.lastTurnId ? String(opts.lastTurnId) : '' }));
  handle('muse:closeAll', () => muse.closeAll());
  handle('muse:approval', (slot, id, choiceId) => muse.answerApproval(String(slot || ''), id, choiceId));
  handle('muse:question', (slot, id, answers) => muse.answerQuestion(String(slot || ''), id, answers));
  handle('muse:open', (slot, id) => muse.openConversation(String(slot || ''), String(id || '')));
  handle('muse:usage', (opts) => muse.usage({ refresh: !!(opts && opts.refresh) }));
  handle('muse:models', (slot) => muse.models(slot ? String(slot) : undefined));
  handle('muse:applyModel', () => muse.applyModel());

  // Mac の「メモ」
  handle('memo:list', () => notes.list());
  handle('memo:read', (id) => notes.read(String(id || '')));
  handle('memo:create', (text) => notes.create(String(text || '')));
  handle('memo:show', (id) => notes.show(String(id || '')));

  // claude.ai の画面（claude.ai を開く仕事場の Claude 欄）
  // key は仕事場の id（claude.ai のタブ）か <仕事場の id>~duet（Claude Duet のタブ。最初は仕事場の duetUrl か claude.ai のはじめのページ）
  const webKey = (key: string) => {
    const [pid, slot] = String(key || '').split('~');
    const p = store.profile(pid);
    if (!p || (slot && slot !== 'duet')) return null;
    return { key: slot ? `${p.id}~duet` : p.id, home: slot ? p.duetUrl || DUET_HOME : undefined };
  };
  handle('web:show', (key, bounds) => {
    const k = webKey(key);
    return k ? webview.show(k.key, bounds, k.home) : { ok: false, message: 'その仕事場はありません。' };
  });
  handle('web:hide', (key) => (typeof key === 'string' && key ? webview.hide(key) : webview.hide()));
  handle('web:nav', (key, action) => {
    const k = webKey(key);
    return k ? webview.nav(k.key, action, k.home) : { ok: false, message: 'その仕事場はありません。' };
  });
  // 添付した画像のコピー・保存（大きく見る画面から）
  // コピーは PNG だけ（画面の側で PNG に描き直してから送る）
  handle('image:copy', async (dataUrl) => {
    const img = images.parseImage(dataUrl);
    if (!img || img.mime !== 'image/png') return { ok: false, message: 'この画像はコピーできませんでした。' };
    try { await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(img.buf)], { type: 'image/png' }) })]); } catch (e) {
      return { ok: false, message: `コピーできませんでした：${String((e as Error).message || e).slice(0, 160)}` };
    }
    return { ok: true };
  });
  handle('image:save', async (dataUrl) => {
    const img = images.parseImage(dataUrl);
    if (!img) return { ok: false, message: 'この画像は保存できませんでした。' };
    const owner = BrowserWindow.getFocusedWindow() || win;
    const opts = { defaultPath: path.join(app.getPath('downloads'), images.fileNameFor(img.ext)), filters: [{ name: '画像', extensions: [img.ext] }] };
    const r = owner ? await dialog.showSaveDialog(owner, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
    try { await fs.promises.writeFile(r.filePath, img.buf); } catch (e) { return { ok: false, message: `保存できませんでした：${String((e as Error).message || e).slice(0, 160)}` }; }
    return { ok: true, path: r.filePath };
  });
  // claude.ai のタブで、貼り付けた claude.ai のリンクを開く（claude.ai の中だけ）
  handle('web:go', (key, url) => {
    const k = webKey(key);
    const u = store.claudeAiUrl(url);
    if (!k) return { ok: false, message: 'その仕事場はありません。' };
    if (!u) return { ok: false, message: 'claude.ai のリンク（https://claude.ai/…）だけ開けます。' };
    return webview.go(k.key, u);
  });
  // 「Claude Duet」のタブ：いま開いているページを、そのタブで最初に開くページにする（claude.ai の中だけ）
  handle('web:setHome', (key) => {
    const k = webKey(key);
    if (!k || !k.key.endsWith('~duet')) return { ok: false, message: 'その仕事場はありません。' };
    const url = store.claudeAiUrl(webview.currentUrl(k.key));
    if (!url) return { ok: false, message: 'claude.ai のページを開いているときだけ選べます。' };
    const pid = k.key.split('~')[0];
    store.save({ profiles: store.get().profiles.map((p) => (p.id === pid ? { ...p, duetUrl: url } : p)) });
    return { ok: true };
  });

  // Hikidashi そのもの（今の版・開き直し）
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
  // 「Hikidashi について」の名前（中の名前が前の名前のままでも、Hikidashi と出す）
  app.setAboutPanelOptions({ applicationName: 'Hikidashi', applicationVersion: app.getVersion() });
  if (!gotLock) return;
  // デスクトップのアイコンから開いたときは PATH が短いので、ふだんのターミナルの PATH にそろえる（端末・Claude のコマンド用）
  if (process.env.SHIGOTO_LAUNCHER === '1') appinfo.loginPath().then((p) => { if (p) process.env.PATH = p; });
  // ターミナルから開いたときも、Dock に Hikidashi のアイコンを出す（.app から開いたときは .app のアイコン）
  if (process.platform === 'darwin' && app.dock && process.env.SHIGOTO_LAUNCHER !== '1') {
    try { app.dock.setIcon(nativeImage.createFromPath(path.join(appinfo.ROOT, 'build', 'icon.png'))); } catch { /* 無くても動く */ }
  }
  buildMenu();
  store.init(app.getPath('userData'), safeStorage);
  nativeTheme.themeSource = store.get().theme;
  history.init(app.getPath('userData'));
  icons.init(app.getPath('userData'));
  claude.init(send, store);
  terms.init(send, store);
  webview.init(send, () => win);
  muse.init(send, store, { expandHome: claude.expandHome, appVersion: app.getVersion(), dataDir: app.getPath('userData'), diagDir: path.join(appinfo.ROOT, 'out', 'diag') });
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
