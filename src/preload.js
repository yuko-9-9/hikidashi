'use strict';
// 画面（renderer）から使える機能だけをここで公開する。画面側からは Node.js を直接触れない。
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (cb) => {
  const h = (_e, payload) => cb(payload);
  ipcRenderer.on(channel, h);
  return () => ipcRenderer.removeListener(channel, h);
};

contextBridge.exposeInMainWorld('desk', {
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    save: (patch) => ipcRenderer.invoke('settings:save', patch),
    setSecret: (name, value) => ipcRenderer.invoke('secret:set', name, value),
  },
  data: {
    // opts.force：Claude経由のときも、覚えている結果を使わずに取り直す
    calendar: (opts) => ipcRenderer.invoke('data:calendar', opts),
    chatwork: (opts) => ipcRenderer.invoke('data:chatwork', opts),
    notion: (opts) => ipcRenderer.invoke('data:notion', opts),
  },
  notion: {
    findUser: (email) => ipcRenderer.invoke('notion:findUser', email),
    describeSource: (input) => ipcRenderer.invoke('notion:describeSource', input),
  },
  term: {
    start: (id, opts) => ipcRenderer.invoke('term:start', id, opts),
    write: (id, data) => ipcRenderer.send('term:write', id, data),
    resize: (id, cols, rows) => ipcRenderer.send('term:resize', id, cols, rows),
    kill: (id) => ipcRenderer.invoke('term:kill', id),
    onData: on('term:data'),
    onExit: on('term:exit'),
  },
  claude: {
    send: (payload) => ipcRenderer.invoke('claude:send', payload),
    stop: () => ipcRenderer.invoke('claude:stop'),
    newChat: () => ipcRenderer.invoke('claude:new'),
    answer: (id, allow) => ipcRenderer.invoke('claude:permission', id, allow),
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
    send: (payload) => ipcRenderer.invoke('muse:send', payload),
    stop: () => ipcRenderer.invoke('muse:stop'),
    newChat: () => ipcRenderer.invoke('muse:new'),
    answer: (id, choiceId) => ipcRenderer.invoke('muse:approval', id, choiceId),
    answerQuestion: (id, answers) => ipcRenderer.invoke('muse:question', id, answers),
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
  },
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
});
