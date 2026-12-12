// 画面（renderer）から使える機能だけをここで公開する。画面側からは Node.js を直接触れない。
// サンドボックスで動くので、electron 以外は読み込まない（型は組み立てのときに消える）。
import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { Desk, EventMap, EventName, InvokeMap, SendMap } from '../shared/types';

function invoke<K extends keyof InvokeMap>(channel: K) {
  return (...args: InvokeMap[K]['args']): Promise<InvokeMap[K]['ret']> => ipcRenderer.invoke(channel, ...args);
}
function sendTo<K extends keyof SendMap>(channel: K) {
  return (...args: SendMap[K]): void => ipcRenderer.send(channel, ...args);
}
function on<K extends EventName>(channel: K) {
  return (cb: (payload: EventMap[K]) => void): (() => void) => {
    const h = (_e: Electron.IpcRendererEvent, payload: EventMap[K]) => cb(payload);
    ipcRenderer.on(channel, h);
    return () => { ipcRenderer.removeListener(channel, h); };
  };
}

const desk: Desk = {
  settings: { get: invoke('settings:get'), save: invoke('settings:save'), setSecret: invoke('secret:set'), addCalendar: invoke('cal:add') },
  data: {
    // opts.force：Claude経由のときも、覚えている結果を使わずに取り直す
    calendar: invoke('data:calendar'),
    chatwork: invoke('data:chatwork'),
    notion: invoke('data:notion'),
    slack: invoke('data:slack'),
    // Claude経由の予定を読み終えたら知らせる（読み直すと出る）
    onChanged: on('data:changed'),
  },
  notion: { findUser: invoke('notion:findUser'), describeSource: invoke('notion:describeSource') },
  term: {
    start: invoke('term:start'),
    write: sendTo('term:write'),
    resize: sendTo('term:resize'),
    kill: invoke('term:kill'),
    apps: invoke('term:apps'),
    outside: invoke('term:outside'),
    onData: on('term:data'),
    onExit: on('term:exit'),
  },
  claude: {
    send: invoke('claude:send'),
    stop: invoke('claude:stop'),
    newChat: invoke('claude:new'),
    answer: invoke('claude:permission'),
    open: invoke('claude:open'),
    live: invoke('claude:live'),
    reload: invoke('claude:reload'),
    usage: invoke('claude:usage'),
    models: invoke('claude:models'),
    authStatus: invoke('claude:authStatus'),
    onHistory: on('claude:history'),
    onDelta: on('claude:delta'),
    onTool: on('claude:tool'),
    onDone: on('claude:done'),
    onProblem: on('claude:problem'),
    onIdle: on('claude:idle'),
    onAccount: on('claude:account'),
    onPermission: on('claude:permission'),
    onPermissionClosed: on('claude:permission-closed'),
  },
  muse: {
    send: invoke('muse:send'),
    stop: invoke('muse:stop'),
    unqueue: invoke('muse:unqueue'),
    onQueue: on('muse:queue'),
    close: invoke('muse:close'),
    fork: invoke('muse:fork'),
    closeAll: invoke('muse:closeAll'),
    answer: invoke('muse:approval'),
    answerQuestion: invoke('muse:question'),
    open: invoke('muse:open'),
    usage: invoke('muse:usage'),
    models: invoke('muse:models'),
    applyModel: invoke('muse:applyModel'),
    onHistory: on('muse:history'),
    onItem: on('muse:item'),
    onApproval: on('muse:approval'),
    onApprovalClosed: on('muse:approval-closed'),
    onQuestion: on('muse:question'),
    onQuestionClosed: on('muse:question-closed'),
    onDone: on('muse:done'),
    onIdle: on('muse:idle'),
    onHost: on('muse:host'),
    onEnded: on('muse:ended'),
    onProblem: on('muse:problem'),
    onNotice: on('muse:notice'),
    onModelReset: on('muse:modelReset'),
  },
  // Mac の「メモ」（一覧・中身・新しいメモ・メモで開く）
  memo: { list: invoke('memo:list'), read: invoke('memo:read'), create: invoke('memo:create'), show: invoke('memo:show') },
  // claude.ai の画面（画面の中の場所を渡すと、そこに claude.ai を出す）
  web: { show: invoke('web:show'), hide: invoke('web:hide'), nav: invoke('web:nav'), setHome: invoke('web:setHome'), go: invoke('web:go'), onState: on('web:state'), onNotice: on('web:notice') },
  history: {
    list: invoke('history:list'),
    rename: invoke('history:rename'),
    remove: invoke('history:remove'),
    unhide: invoke('history:unhide'),
    external: invoke('history:external'),
  },
  app: {
    info: invoke('app:info'),
    relaunch: invoke('app:relaunch'),
    onChanged: on('app:changed'),
    onProblem: on('app:problem'),
    onSettings: on('menu:settings'),
  },
  openExternal: invoke('open:external'),
  openApp: invoke('open:app'),
  icon: invoke('icon:get'),
  pathOf: (file: File) => { try { return webUtils.getPathForFile(file) || ''; } catch { return ''; } },
  peek: invoke('peek:get'),
  image: { copy: invoke('image:copy'), save: invoke('image:save') },
};

contextBridge.exposeInMainWorld('desk', desk);
