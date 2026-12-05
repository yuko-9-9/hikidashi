// 設定の読み書き。トークンやURLなどの鍵は Electron の safeStorage（macOS ではキーチェーン）で暗号化して保存する。
import fs from 'node:fs';
import path from 'node:path';
import type { ColorKey, ColorPrefs, NotionProps, NotionSettings, NotionSource, Profile, PublicSettings, SecretName, SettingsPatch } from '../shared/types';

// 保存する形（settings.json）
interface Stored {
  claudeDir: string;
  museDir: string;
  museCmd: string;
  shareCtx: boolean;
  colors: ColorPrefs;
  byProfile: Record<string, Partial<NotionSettings>>;
  profiles: Profile[];
  activeProfile: string;
  secrets: Partial<Record<SecretName, string>>;
}
// get() が返す形（選んでいるアカウントの Notion の設定を上に重ねたもの）
export type Settings = Stored & NotionSettings;
// safeStorage のうち、ここで使うところ（試験では偽物を渡す）
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(s: string): Buffer;
  decryptString(b: Buffer): string;
}

const DEFAULTS: Stored = {
  claudeDir: '~/しごと机',
  museDir: '~',
  museCmd: 'muse',
  shareCtx: true,
  // 画面の色（設定の「画面の色」で選んだもの）。無い項目は初期の色
  colors: {},
  // Notion の設定（担当者・タスクリスト・列の名前）は、Claude のアカウントごとに持つ（byProfile）。
  // 会社と個人でつながっている Notion が違うため。get()・publicSettings() は、選んでいるアカウントの分を上に重ねて返す
  byProfile: {},
  // kind：'work'（会社）か 'personal'（個人）。画面の色分け（会社は濃いオレンジ、個人は紫苑色）に使う
  profiles: [{ id: 'default', name: 'いつものアカウント', configDir: '', kind: 'work' }],
  activeProfile: 'default',
  secrets: {},
};
export const SECRET_NAMES: SecretName[] = ['icalUrl', 'chatworkToken', 'notionToken'];
const NOTION_PROPS: NotionProps = { assignee: '担当者', status: 'ステータス', done: '完了', due: '対応期日' };
const NOTION_KEYS = ['notionUserId', 'notionUserName', 'notionSources', 'notionProps'] as const;

let file = '';
let safe: SafeStorageLike | null = null;
let data: Stored = structuredClone(DEFAULTS);

export function init(dir: string, safeStorage: SafeStorageLike | null): void {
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
    for (const k of NOTION_KEYS) delete (data as unknown as Record<string, unknown>)[k];
    if (!Array.isArray(data.profiles) || !data.profiles.length) data.profiles = structuredClone(DEFAULTS.profiles);
    if (!data.secrets || typeof data.secrets !== 'object') data.secrets = {};
    data.colors = cleanColors(data.colors);
  } catch {
    data = structuredClone(DEFAULTS);
  }
}

function persist() {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
}

const str = (v: unknown, max = 500): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function cleanProfiles(list: unknown): Profile[] | null {
  if (!Array.isArray(list)) return null;
  const out: Profile[] = [];
  for (const p of list.slice(0, 10)) {
    const id = str(p && p.id, 40).replace(/[^a-z0-9-]/gi, '');
    if (!id || out.some((x) => x.id === id)) continue;
    const kind: Profile['kind'] = p.kind === 'work' || p.kind === 'personal' ? p.kind : (id === 'default' ? 'work' : 'personal');
    out.push({ id, name: str(p.name, 40) || id, configDir: id === 'default' ? '' : str(p.configDir, 300), kind });
  }
  if (!out.some((p) => p.id === 'default')) out.unshift(structuredClone(DEFAULTS.profiles[0]));
  return out;
}

function cleanSources(list: unknown): NotionSource[] | null {
  if (!Array.isArray(list)) return null;
  return list.slice(0, 20)
    .map((s: Partial<NotionSource> | null) => ({ id: str(s && s.id, 60), name: str(s && s.name, 120) }))
    .filter((s) => /^[0-9a-f-]{32,36}$/i.test(s.id));
}

// 選んでいるアカウント（または id のアカウント）の Notion の設定
function notionOf(id: string): NotionSettings {
  const b: Partial<NotionSettings> = (data.byProfile && data.byProfile[id]) || {};
  return {
    notionUserId: str(b.notionUserId, 300),
    notionUserName: str(b.notionUserName, 300),
    notionSources: cleanSources(b.notionSources) || [],
    notionProps: { ...NOTION_PROPS, ...(b.notionProps && typeof b.notionProps === 'object' ? b.notionProps : {}) },
  };
}
function notionSlot(): Partial<NotionSettings> {
  if (!data.byProfile || typeof data.byProfile !== 'object') data.byProfile = {};
  if (!data.byProfile[data.activeProfile]) data.byProfile[data.activeProfile] = notionOf(data.activeProfile);
  return data.byProfile[data.activeProfile];
}

export function save(patch: SettingsPatch | null | undefined): PublicSettings {
  if (!patch || typeof patch !== 'object') return publicSettings();
  for (const k of ['claudeDir', 'museDir', 'museCmd'] as const) {
    if (k in patch) data[k] = str(patch[k], 300);
  }
  for (const k of ['notionUserId', 'notionUserName'] as const) {
    if (k in patch) notionSlot()[k] = str(patch[k], 300);
  }
  if ('shareCtx' in patch) data.shareCtx = !!patch.shareCtx;
  if ('colors' in patch) data.colors = cleanColors(patch.colors);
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
  if (patch.activeProfile && data.profiles.some((p) => p.id === patch.activeProfile)) data.activeProfile = patch.activeProfile;
  if (!data.profiles.some((p) => p.id === data.activeProfile)) data.activeProfile = 'default';
  persist();
  return publicSettings();
}

export function get(): Settings { return { ...data, ...notionOf(data.activeProfile) }; }

export function activeProfile(): Profile {
  return data.profiles.find((p) => p.id === data.activeProfile) || data.profiles[0];
}

// 色は #RRGGBB だけ。知らない項目・おかしな値は捨てる（CSS にそのまま入れるため）
const COLOR_KEYS: ColorKey[] = ['work', 'personal', 'accent'];
function cleanColors(input: unknown): ColorPrefs {
  const out: ColorPrefs = {};
  if (!input || typeof input !== 'object') return out;
  for (const k of COLOR_KEYS) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) out[k] = v.toLowerCase();
  }
  return out;
}

export function publicSettings(): PublicSettings {
  const { secrets, byProfile: _byProfile, ...rest } = data;
  const secretsSet = {} as Record<SecretName, boolean>;
  for (const n of SECRET_NAMES) secretsSet[n] = !!(secrets && secrets[n]);
  return { ...structuredClone(rest), ...structuredClone(notionOf(data.activeProfile)), secretsSet };
}

export function setSecret(name: SecretName, value: string): PublicSettings {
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

export function getSecret(name: SecretName): string {
  const v = data.secrets && data.secrets[name];
  if (!v || !safe) return '';
  try { return safe.decryptString(Buffer.from(v, 'base64')); } catch { return ''; }
}

