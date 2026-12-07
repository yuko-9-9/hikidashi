// 設定の読み書き。トークンやURLなどの鍵は Electron の safeStorage（macOS ではキーチェーン）で暗号化して保存する。
import fs from 'node:fs';
import path from 'node:path';
import type { AccountKind, RailKey, TermApp, ThemeMode, ColorKey, ColorPrefs, IcalSource, LeftKind, NotionProps, NotionSettings, NotionSource, Profile, PublicSettings, SecretName, SettingsPatch } from '../shared/types';

// 保存する形（settings.json）
interface Stored {
  claudeDir: string;
  museDir: string;
  museCmd: string;
  museModel: string;
  museEffort: string;
  museAuto: boolean;
  shareCtx: boolean;
  colors: ColorPrefs;
  byProfile: Record<string, Partial<NotionSettings>>;
  profiles: Profile[];
  activeProfile: string;
  calendars: IcalSource[];
  railWidth: number;
  railOpen: boolean;
  railFolded: RailKey[];
  theme: ThemeMode;
  termDir: string;
  termApp: TermApp;
  // 暗号化した鍵。'<仕事場のid>/<名前>'（Chatwork・Notion のトークン）と 'cal/<id>'（予定の iCal のアドレス）
  secrets: Record<string, string>;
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
  // Muse Code のモデルと考える深さ（空なら Muse Code の既定）。Muse Code は個人の仕事場だけで使うので、仕事場ごとには分けない
  museModel: '',
  museEffort: '',
  museAuto: true,
  shareCtx: true,
  // 画面の色（設定の「画面の色」で選んだもの）。無い項目は初期の色
  colors: {},
  // Notion の設定（担当者・タスクリスト・列の名前）は、Claude のアカウントごとに持つ（byProfile）。
  // 会社と個人でつながっている Notion が違うため。get()・publicSettings() は、選んでいるアカウントの分を上に重ねて返す
  byProfile: {},
  // 仕事場（Profile）。kind：'work'（会社）か 'personal'（個人）。画面の色分け（会社は濃いオレンジ、個人は紫苑色）に使う
  profiles: [workspace({ id: 'default', name: '会社', configDir: '', kind: 'work' })],
  activeProfile: 'default',
  calendars: [],
  // 左の欄の幅と、開いているか（どの仕事場でも同じ）
  railWidth: 340,
  railOpen: true,
  railFolded: [],
  // 明るい表示・暗い表示（system は Mac の設定に合わせる）
  theme: 'system',
  // 「ターミナル」のタブと外のターミナルで最初に開くフォルダ・外で開くアプリ
  termDir: '~',
  termApp: 'auto',
  secrets: {},
};
export const SECRET_NAMES: SecretName[] = ['chatworkToken', 'notionToken'];
const LEFT_KINDS: LeftKind[] = ['chatwork', 'notion', 'slack'];
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const MUSE_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

// 仕事場の初期の中身。会社：Claude Code でログインし、コネクタで Chatwork・Notion・Slack・Googleカレンダーを読む。Muse Code は出さない。
// 個人：claude.ai の画面を開き（無料のアカウントでも使える）、Muse Code を出す。Notion は個人の連携トークンで読む
function workspace(p: { id: string; name: string; configDir: string; kind: AccountKind }): Profile {
  const work = p.kind === 'work';
  return { ...p, claude: work ? 'code' : 'web', muse: !work, left: work ? ['chatwork', 'notion', 'slack'] : ['notion'], calendar: work, model: '', effort: '', chat: true, showCal: true, term: true, duet: true, duetUrl: '', tabOrder: [] };
}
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
    if (!data.secrets || typeof data.secrets !== 'object' || Array.isArray(data.secrets)) data.secrets = {};
    data.calendars = cleanCalendars(data.calendars) || [];
    data.railWidth = railWidthOf(data.railWidth);
    data.railOpen = data.railOpen !== false;
    data.railFolded = foldedOf(data.railFolded);
    data.theme = themeOf(data.theme);
    data.termApp = termAppOf(data.termApp);
    data.termDir = str(data.termDir, 300) || '~';
    migrateSecrets();
    data.colors = cleanColors(data.colors);
  } catch {
    data = structuredClone(DEFAULTS);
  }
}

// 前の版の鍵（全アカウント共通の icalUrl・chatworkToken・notionToken）を、いつもの仕事場の鍵と、予定の取り込み先に移す
function migrateSecrets(): void {
  const old = data.secrets as Record<string, string>;
  let moved = false;
  for (const n of SECRET_NAMES) {
    if (old[n]) { if (!old[`default/${n}`]) old[`default/${n}`] = old[n]; delete old[n]; moved = true; }
  }
  if (old.icalUrl) {
    const id = newId('c');
    data.calendars.push({ id, name: 'Googleカレンダー', kind: 'personal' });
    old[`cal/${id}`] = old.icalUrl;
    delete old.icalUrl;
    moved = true;
  }
  if (moved) persist();
}

const RAIL_KEYS: RailKey[] = ['cal', 'cw', 'slack', 'notion'];
// claude.ai の中の https のページだけ（それ以外は空）
export function claudeAiUrl(v: unknown): string {
  const s = typeof v === 'string' ? v.trim().slice(0, 500) : '';
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && (u.hostname === 'claude.ai' || u.hostname.endsWith('.claude.ai')) && !u.username && !u.password ? u.toString() : '';
  } catch { return ''; }
}
// タブの並び：決まった名前だけ、重ならないように
const TAB_NAMES = ['claude', 'web', 'duet', 'shell', 'muse'];
export const tabOrderOf = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((x) => TAB_NAMES.includes(x as string)) as string[])] : []);
const themeOf = (v: unknown): ThemeMode => (v === 'light' || v === 'dark' ? v : 'system');
const TERM_APPS: TermApp[] = ['auto', 'warp', 'ghostty', 'iterm', 'terminal'];
export const termAppOf = (v: unknown): TermApp => (TERM_APPS.includes(v as TermApp) ? v as TermApp : 'auto');
const foldedOf = (v: unknown): RailKey[] => (Array.isArray(v) ? RAIL_KEYS.filter((k) => v.includes(k)) : []);
export const railWidthOf = (v: unknown): number => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(600, Math.max(220, n)) : 340; };
const newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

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
    // 前の版の設定（claude などが無い）は、種類に合わせた初期の中身にする
    // 前の版の初めの名前「いつものアカウント」は、何の切り替えかわかりにくいので「会社」にする（自分で付けた名前はそのまま）
    const name = str(p.name, 40);
    const base = workspace({ id, name: (id === 'default' && name === 'いつものアカウント' ? '会社' : name) || id, configDir: id === 'default' ? '' : str(p.configDir, 300), kind });
    out.push({
      ...base,
      claude: p.claude === 'code' || p.claude === 'web' ? p.claude : base.claude,
      muse: typeof p.muse === 'boolean' ? p.muse : base.muse,
      left: Array.isArray(p.left) ? LEFT_KINDS.filter((k) => p.left.includes(k)) : base.left,
      calendar: typeof p.calendar === 'boolean' ? p.calendar : base.calendar,
      model: str(p.model, 80).replace(/[^a-zA-Z0-9._\[\]-]/g, ''),
      effort: CLAUDE_EFFORTS.includes(str(p.effort, 10)) ? str(p.effort, 10) : '',
      chat: typeof p.chat === 'boolean' ? p.chat : true,
      showCal: typeof p.showCal === 'boolean' ? p.showCal : true,
      term: typeof p.term === 'boolean' ? p.term : true,
      duet: typeof p.duet === 'boolean' ? p.duet : true,
      duetUrl: claudeAiUrl(p.duetUrl),
      tabOrder: tabOrderOf(p.tabOrder),
    });
  }
  if (!out.some((p) => p.id === 'default')) out.unshift(structuredClone(DEFAULTS.profiles[0]));
  return out;
}

function cleanCalendars(list: unknown): IcalSource[] | null {
  if (!Array.isArray(list)) return null;
  const out: IcalSource[] = [];
  for (const c of list.slice(0, 20)) {
    const id = str(c && c.id, 40).replace(/[^a-z0-9]/gi, '');
    if (!id || out.some((x) => x.id === id)) continue;
    out.push({ id, name: str(c.name, 40) || '予定', kind: c.kind === 'work' ? 'work' : 'personal' });
  }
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
  if ('termDir' in patch) data.termDir = str(patch.termDir, 300) || '~';
  if ('termApp' in patch) data.termApp = termAppOf(patch.termApp);
  for (const k of ['notionUserId', 'notionUserName'] as const) {
    if (k in patch) notionSlot()[k] = str(patch[k], 300);
  }
  if ('shareCtx' in patch) data.shareCtx = !!patch.shareCtx;
  if ('railWidth' in patch) data.railWidth = railWidthOf(patch.railWidth);
  if ('railOpen' in patch) data.railOpen = patch.railOpen !== false;
  if ('railFolded' in patch) data.railFolded = foldedOf(patch.railFolded);
  if ('theme' in patch) data.theme = themeOf(patch.theme);
  if ('museModel' in patch) { const v = str(patch.museModel, 100); data.museModel = /^[A-Za-z0-9._:/-]+$/.test(v) ? v : ''; }
  if ('museAuto' in patch) data.museAuto = patch.museAuto !== false;
  if ('museEffort' in patch) { const v = str(patch.museEffort, 20); data.museEffort = MUSE_EFFORTS.includes(v) ? v : ''; }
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
      // 外した仕事場の鍵も消す
      for (const key of Object.keys(data.secrets)) {
        const owner = key.split('/')[0];
        if (owner !== 'cal' && !p.some((x) => x.id === owner)) delete data.secrets[key];
      }
    }
  }
  if ('calendars' in patch) {
    // 名前と種類の変更・外すだけ（足すときは URL が要るので addCalendar から）
    const next = (cleanCalendars(patch.calendars) || []).filter((c) => data.calendars.some((x) => x.id === c.id));
    for (const c of data.calendars) if (!next.some((x) => x.id === c.id)) delete data.secrets[`cal/${c.id}`];
    data.calendars = next;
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
export function profile(id: string): Profile | null {
  return data.profiles.find((p) => p.id === id) || null;
}
// id の仕事場の Notion の設定（選んでいない仕事場の分も読める）
export function notionFor(id: string): NotionSettings { return notionOf(id); }

// 色は #RRGGBB だけ。知らない項目・おかしな値は捨てる（CSS にそのまま入れるため）
const COLOR_KEYS: ColorKey[] = ['work', 'personal', 'accent', 'rail'];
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
  for (const n of SECRET_NAMES) secretsSet[n] = !!(secrets && secrets[`${data.activeProfile}/${n}`]);
  return { ...structuredClone(rest), ...structuredClone(notionOf(data.activeProfile)), secretsSet };
}

function encrypt(v: string): string {
  if (!safe || !safe.isEncryptionAvailable()) throw new Error('このMacでは暗号化して保存できないため、保存しませんでした');
  return safe.encryptString(v).toString('base64');
}
function decrypt(key: string): string {
  const v = data.secrets[key];
  if (!v || !safe) return '';
  try { return safe.decryptString(Buffer.from(v, 'base64')); } catch { return ''; }
}

// 選んでいる仕事場（または profileId の仕事場）の鍵を入れる。空なら消す
export function setSecret(name: SecretName, value: string, profileId = data.activeProfile): PublicSettings {
  if (!SECRET_NAMES.includes(name)) throw new Error('この項目は保存できません');
  if (!data.profiles.some((p) => p.id === profileId)) throw new Error('その仕事場はありません');
  const v = typeof value === 'string' ? value.trim() : '';
  const key = `${profileId}/${name}`;
  if (!v) delete data.secrets[key];
  else data.secrets[key] = encrypt(v);
  persist();
  return publicSettings();
}

export function getSecret(name: SecretName, profileId = data.activeProfile): string {
  return SECRET_NAMES.includes(name) ? decrypt(`${profileId}/${name}`) : '';
}

// 予定の取り込み先（iCal形式の非公開アドレス）を足す。アドレスは鍵として暗号化して持つ
export function addCalendar(src: { name: string; kind: AccountKind; url: string }): PublicSettings {
  const url = typeof src?.url === 'string' ? src.url.trim() : '';
  if (!/^https:\/\/\S+$/.test(url)) throw new Error('https:// で始まるアドレスを入れてください。');
  if (data.calendars.length >= 20) throw new Error('予定の取り込み先は20件までです。');
  const id = newId('c');
  const secret = encrypt(url);
  data.calendars.push({ id, name: str(src.name, 40) || '予定', kind: src.kind === 'work' ? 'work' : 'personal' });
  data.secrets[`cal/${id}`] = secret;
  persist();
  return publicSettings();
}

export function calendarUrl(id: string): string { return decrypt(`cal/${id}`); }
