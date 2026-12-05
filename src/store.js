'use strict';
// 設定の読み書き。トークンやURLなどの鍵は Electron の safeStorage（macOS ではキーチェーン）で暗号化して保存する。
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  claudeDir: '~/しごと机',
  museDir: '~',
  museCmd: 'muse',
  shareCtx: true,
  // Notion の設定（担当者・タスクリスト・列の名前）は、Claude のアカウントごとに持つ（byProfile）。
  // 会社と個人でつながっている Notion が違うため。get()・publicSettings() は、選んでいるアカウントの分を上に重ねて返す
  byProfile: {},
  // kind：'work'（会社）か 'personal'（個人）。画面の色分け（会社は濃いオレンジ、個人は紫苑色）に使う
  profiles: [{ id: 'default', name: 'いつものアカウント', configDir: '', kind: 'work' }],
  activeProfile: 'default',
  secrets: {},
};
const SECRET_NAMES = ['icalUrl', 'chatworkToken', 'notionToken'];
const NOTION_PROPS = { assignee: '担当者', status: 'ステータス', done: '完了', due: '対応期日' };
const NOTION_KEYS = ['notionUserId', 'notionUserName', 'notionSources', 'notionProps'];

let file = '';
let safe = null;
let data = structuredClone(DEFAULTS);

function init(dir, safeStorage) {
  file = path.join(dir, 'settings.json');
  safe = safeStorage;
  try {
    const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
    data = { ...structuredClone(DEFAULTS), ...loaded };
    data.profiles = cleanProfiles(data.profiles) || structuredClone(DEFAULTS.profiles);
    if (!loaded.byProfile || typeof loaded.byProfile !== 'object' || Array.isArray(loaded.byProfile)) {
      // 前の版の設定：Notion の設定は全アカウント共通だったので、いつものアカウントの分にする
      data.byProfile = { default: { notionUserId: loaded.notionUserId || '', notionUserName: loaded.notionUserName || '', notionSources: Array.isArray(loaded.notionSources) ? loaded.notionSources : [], notionProps: { ...NOTION_PROPS, ...(loaded.notionProps || {}) } } };
    }
    for (const k of NOTION_KEYS) delete data[k];
    if (!Array.isArray(data.profiles) || !data.profiles.length) data.profiles = structuredClone(DEFAULTS.profiles);
    if (!data.secrets || typeof data.secrets !== 'object') data.secrets = {};
  } catch {
    data = structuredClone(DEFAULTS);
  }
}

function persist() {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

const str = (v, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function cleanProfiles(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const p of list.slice(0, 10)) {
    const id = str(p && p.id, 40).replace(/[^a-z0-9-]/gi, '');
    if (!id || out.some((x) => x.id === id)) continue;
    const kind = p.kind === 'work' || p.kind === 'personal' ? p.kind : (id === 'default' ? 'work' : 'personal');
    out.push({ id, name: str(p.name, 40) || id, configDir: id === 'default' ? '' : str(p.configDir, 300), kind });
  }
  if (!out.some((p) => p.id === 'default')) out.unshift(structuredClone(DEFAULTS.profiles[0]));
  return out;
}

function cleanSources(list) {
  if (!Array.isArray(list)) return null;
  return list.slice(0, 20)
    .map((s) => ({ id: str(s && s.id, 60), name: str(s && s.name, 120) }))
    .filter((s) => /^[0-9a-f-]{32,36}$/i.test(s.id));
}

// 選んでいるアカウント（または id のアカウント）の Notion の設定
function notionOf(id) {
  const b = (data.byProfile && data.byProfile[id]) || {};
  return {
    notionUserId: str(b.notionUserId, 300),
    notionUserName: str(b.notionUserName, 300),
    notionSources: cleanSources(b.notionSources) || [],
    notionProps: { ...NOTION_PROPS, ...(b.notionProps && typeof b.notionProps === 'object' ? b.notionProps : {}) },
  };
}
function notionSlot() {
  if (!data.byProfile || typeof data.byProfile !== 'object') data.byProfile = {};
  if (!data.byProfile[data.activeProfile]) data.byProfile[data.activeProfile] = notionOf(data.activeProfile);
  return data.byProfile[data.activeProfile];
}

function save(patch) {
  if (!patch || typeof patch !== 'object') return publicSettings();
  for (const k of ['claudeDir', 'museDir', 'museCmd']) {
    if (k in patch) data[k] = str(patch[k], 300);
  }
  for (const k of ['notionUserId', 'notionUserName']) {
    if (k in patch) notionSlot()[k] = str(patch[k], 300);
  }
  if ('shareCtx' in patch) data.shareCtx = !!patch.shareCtx;
  if ('notionProps' in patch && patch.notionProps && typeof patch.notionProps === 'object') {
    const p = patch.notionProps;
    notionSlot().notionProps = {
      assignee: str(p.assignee, 60) || NOTION_PROPS.assignee,
      status: str(p.status, 60) || NOTION_PROPS.status,
      done: str(p.done, 60) || NOTION_PROPS.done,
      due: str(p.due, 60) || NOTION_PROPS.due,
    };
  }
  if ('notionSources' in patch) { const s = cleanSources(patch.notionSources); if (s) notionSlot().notionSources = s; }
  if ('profiles' in patch) {
    const p = cleanProfiles(patch.profiles);
    if (p) {
      data.profiles = p;
      for (const id of Object.keys(data.byProfile || {})) if (!p.some((x) => x.id === id)) delete data.byProfile[id];
    }
  }
  if ('activeProfile' in patch && data.profiles.some((p) => p.id === patch.activeProfile)) data.activeProfile = patch.activeProfile;
  if (!data.profiles.some((p) => p.id === data.activeProfile)) data.activeProfile = 'default';
  persist();
  return publicSettings();
}

function get() { return { ...data, ...notionOf(data.activeProfile) }; }

function activeProfile() {
  return data.profiles.find((p) => p.id === data.activeProfile) || data.profiles[0];
}

function publicSettings() {
  const { secrets, byProfile, ...rest } = data;
  const secretsSet = {};
  for (const n of SECRET_NAMES) secretsSet[n] = !!(secrets && secrets[n]);
  return { ...structuredClone(rest), ...structuredClone(notionOf(data.activeProfile)), secretsSet };
}

function setSecret(name, value) {
  if (!SECRET_NAMES.includes(name)) throw new Error('この項目は保存できません');
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v) {
    delete data.secrets[name];
  } else {
    if (!safe || !safe.isEncryptionAvailable()) throw new Error('このMacでは暗号化して保存できないため、保存しませんでした');
    data.secrets[name] = safe.encryptString(v).toString('base64');
  }
  persist();
  return publicSettings();
}

function getSecret(name) {
  const v = data.secrets && data.secrets[name];
  if (!v || !safe) return '';
  try { return safe.decryptString(Buffer.from(v, 'base64')); } catch { return ''; }
}

module.exports = { init, save, get, activeProfile, publicSettings, setSecret, getSecret, SECRET_NAMES };
