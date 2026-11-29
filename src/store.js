'use strict';
// 設定の読み書き。トークンやURLなどの鍵は Electron の safeStorage（macOS ではキーチェーン）で暗号化して保存する。
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  claudeDir: '~/しごと机',
  museDir: '~',
  museCmd: 'muse',
  shareCtx: true,
  notionUserId: '',
  notionUserName: '',
  notionSources: [],
  notionProps: { assignee: '担当者', status: 'ステータス', done: '完了', due: '対応期日' },
  profiles: [{ id: 'default', name: 'いつものアカウント', configDir: '' }],
  activeProfile: 'default',
  secrets: {},
};
const SECRET_NAMES = ['icalUrl', 'chatworkToken', 'notionToken'];

let file = '';
let safe = null;
let data = structuredClone(DEFAULTS);

function init(dir, safeStorage) {
  file = path.join(dir, 'settings.json');
  safe = safeStorage;
  try {
    const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
    data = { ...structuredClone(DEFAULTS), ...loaded };
    data.notionProps = { ...DEFAULTS.notionProps, ...(loaded.notionProps || {}) };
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
    out.push({ id, name: str(p.name, 40) || id, configDir: id === 'default' ? '' : str(p.configDir, 300) });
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

function save(patch) {
  if (!patch || typeof patch !== 'object') return publicSettings();
  for (const k of ['claudeDir', 'museDir', 'museCmd', 'notionUserId', 'notionUserName']) {
    if (k in patch) data[k] = str(patch[k], 300);
  }
  if ('shareCtx' in patch) data.shareCtx = !!patch.shareCtx;
  if ('notionProps' in patch && patch.notionProps && typeof patch.notionProps === 'object') {
    const p = patch.notionProps;
    data.notionProps = {
      assignee: str(p.assignee, 60) || DEFAULTS.notionProps.assignee,
      status: str(p.status, 60) || DEFAULTS.notionProps.status,
      done: str(p.done, 60) || DEFAULTS.notionProps.done,
      due: str(p.due, 60) || DEFAULTS.notionProps.due,
    };
  }
  if ('notionSources' in patch) { const s = cleanSources(patch.notionSources); if (s) data.notionSources = s; }
  if ('profiles' in patch) { const p = cleanProfiles(patch.profiles); if (p) data.profiles = p; }
  if ('activeProfile' in patch && data.profiles.some((p) => p.id === patch.activeProfile)) data.activeProfile = patch.activeProfile;
  if (!data.profiles.some((p) => p.id === data.activeProfile)) data.activeProfile = 'default';
  persist();
  return publicSettings();
}

function get() { return data; }

function activeProfile() {
  return data.profiles.find((p) => p.id === data.activeProfile) || data.profiles[0];
}

function publicSettings() {
  const { secrets, ...rest } = data;
  const secretsSet = {};
  for (const n of SECRET_NAMES) secretsSet[n] = !!(secrets && secrets[n]);
  return { ...structuredClone(rest), secretsSet };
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
