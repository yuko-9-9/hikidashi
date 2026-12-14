// 裏方（main）と画面（renderer）のあいだでやりとりする形。ここを直すと、両方で型の食い違いがわかる。

// ---------- 設定 ----------
export type AccountKind = 'work' | 'personal';
// 仕事場（＝Claude のアカウントごとのまとまり）。会社の仕事場と個人の仕事場で、使うものを分ける
//   claude：'code' は Claude Code のログイン（このアプリのチャット欄・コネクタ経由の読み込み）、'web' は claude.ai の画面をそのまま開く（無料のアカウント向け）
//   muse：Muse Code のタブを出すか（会社の情報を Muse Code に渡さないため、会社の仕事場では出さない）
//   left：左の欄に出すもの（予定はどの仕事場でも出す）
//   calendar：この仕事場の Claude（claude.ai のコネクタ）経由で Googleカレンダーを読むか。読んだ予定はどの仕事場の予定にも出る
//   model・effort：チャット欄で使うモデルと考える深さ（空ならアカウントの初期のモデル・モデルの既定）
export type ClaudeMode = 'code' | 'web';
// 左の欄の欄（予定・Chatwork・Slack・Notion）
export type RailKey = 'cal' | 'cw' | 'slack' | 'notion';
export type ThemeMode = 'system' | 'light' | 'dark';
export type LeftKind = 'chatwork' | 'notion' | 'slack';
export interface Profile {
  id: string;
  name: string;
  configDir: string;
  kind: AccountKind;
  claude: ClaudeMode;
  muse: boolean;
  left: LeftKind[];
  calendar: boolean;
  model: string;
  effort: string;   // チャット欄の考える深さ（空ならモデルの既定）
  chat: boolean;    // Claude Code の仕事場で「Claude Code」のタブ（Hikidashi のチャット欄）を出すか
  showCal: boolean; // 左の欄に「今日の予定」を出すか
  term: boolean;    // 「ターミナル」のタブ（Hikidashi の中で使うシェル）を出すか
  duet: boolean;    // 「Claude Duet」のタブ（claude.ai の Claude Duet を、claude.ai のタブとは別に開く）を出すか
  duetUrl: string;  // 「Claude Duet」のタブで最初に開くページ（claude.ai の中だけ。空なら claude.ai のはじめのページ）
  tabOrder: string[]; // タブの並び（claude・web・duet・shell・muse。空なら決まった並び。ドラッグで変える）
}
// 予定の取り込み先のうち、Googleカレンダーの「iCal形式の非公開アドレス」で読むもの（URL は鍵として暗号化して別に持つ）
export interface IcalSource { id: string; name: string; kind: AccountKind }
export interface NotionSource { id: string; name: string }
export interface NotionProps { assignee: string; status: string; done: string; due: string }
// 仕事場ごとの鍵（トークン）
export type SecretName = 'chatworkToken' | 'notionToken';
export interface NotionSettings {
  notionUserId: string;
  notionUserName: string;
  notionSources: NotionSource[];
  notionProps: NotionProps;
}
// 画面の色（自分で選んだもの）。空の項目は初期の色。#RRGGBB だけを受け付ける
export type ColorKey = 'work' | 'personal' | 'accent' | 'rail';
export type ColorPrefs = Partial<Record<ColorKey, string>>;
export interface PublicSettings extends NotionSettings {
  claudeDir: string;
  colors: ColorPrefs;
  museDir: string;
  museCmd: string;
  museModel: string;   // Muse Code のモデル（空なら Muse Code の既定）
  museEffort: string;  // Muse Code の考える深さ（空ならモデルの既定）
  shareCtx: boolean;
  profiles: Profile[];
  activeProfile: string;
  secretsSet: Record<SecretName, boolean>; // 選んでいる仕事場の鍵が入っているか
  calendars: IcalSource[];
  railWidth: number;  // 左の欄の幅（px）
  railOpen: boolean;  // 左の欄を開いているか
  railFolded: RailKey[]; // 左の欄で、たたんでいる欄
  theme: ThemeMode;      // 明るい表示・暗い表示（system は Mac の設定に合わせる）
  termDir: string;       // 「ターミナル」のタブと、外のターミナルで最初に開くフォルダ
  termApp: TermApp;      // 外で開くターミナルのアプリ（auto は入っているものから選ぶ）
}
// 外で開くターミナルのアプリ。auto：Warp → Ghostty → iTerm2 → Mac のターミナルの順に、入っているもの
export type TermApp = 'auto' | 'warp' | 'ghostty' | 'iterm' | 'terminal';
export interface TermAppInfo { id: Exclude<TermApp, 'auto'>; name: string; installed: boolean }
export type SettingsPatch = Partial<Pick<PublicSettings,
  'claudeDir' | 'museDir' | 'museCmd' | 'museModel' | 'museEffort' | 'shareCtx' | 'railWidth' | 'railOpen' | 'railFolded' | 'theme' | 'termDir' | 'termApp' | 'colors' | 'profiles' | 'activeProfile' | 'calendars' |
  'notionUserId' | 'notionUserName' | 'notionSources' | 'notionProps'>>;

// ---------- 共通の返事 ----------
export interface Ok { ok: boolean; message?: string }
export type Wrapped<T> = { ok: true; value: T } | { ok: false; code: string; message: string };

// ---------- 左の欄 ----------
// desc：予定の説明（HTML のタグは除いた文。覗き見の画面に出す）
export interface CalEvent { title: string; allDay: boolean; start: string; end: string | null; location: string; join: string; src?: string; desc?: string }
// 予定の取り込み先ごとの状態（src は 'ical:<id>' か 'claude:<仕事場のid>'）
export interface CalSourceView {
  src: string;
  name: string;
  kind: AccountKind;
  via: Via;
  state: 'ok' | 'pending' | 'error';
  at?: number;
  message?: string;
  stale?: boolean; // 取り直せなかったので、前に読んだ予定を出している
}
export interface CalData { events: CalEvent[]; sources: CalSourceView[] }
export interface CwRoom { id: number; name: string; unread: number; mention: number; updated: number }
export interface CwTask { id: number; body: string; roomId?: number; roomName: string; messageId: string | number; limit: number }
export interface ChatworkData { rooms: CwRoom[]; tasks: CwTask[]; unreadTotal: number }
export interface NotionTask { title: string; status: string; due: string; url: string }
export interface NotionList { id: string; name: string; items?: NotionTask[]; error?: string }
// Slack：今日の自分あて（メンションと DM・グループDM）と、アクティビティ（自分が入っているスレッドの返信・自分の投稿へのリアクション）
//   channel は DM のとき空。reaction のときは、author にリアクションを付けた人、text に自分の投稿、react に中身
export interface SlackReact { emoji: string; count: number; users: string[] }
export interface SlackMsg { kind: 'mention' | 'dm' | 'thread' | 'reaction'; channel: string; author: string; text: string; at: string; url: string; react?: SlackReact[] }
export interface SlackData { items: SlackMsg[] }
export type Via = 'token' | 'claude' | 'ical';
interface DataMeta { via?: Via; at?: number; profileId?: string }
export type DataResult<T> =
  | ({ ok: true; value: T } & DataMeta)
  | ({ ok: false; code?: string; message: string; transient?: boolean } & DataMeta);
export interface LoadOpts { force?: boolean }

// ---------- 覗き見（左の欄の項目を、アプリを開かずにその場で読む） ----------
//   cw-room：Chatwork のチャットの最近のメッセージ（APIトークンで読む。既読にはしない）
//   notion：Notion のページの中身（連携トークンか、その仕事場の Claude のコネクタで読む）
//   slack-thread：Slack のメッセージのスレッド（その仕事場の Claude のコネクタで読む）
// profileId：その項目を読んだ仕事場（会社の情報は会社の Claude で読むため）
export type PeekReq =
  | { kind: 'cw-room'; roomId: number }
  | { kind: 'notion'; url: string; profileId?: string }
  | { kind: 'slack-thread'; url: string; profileId?: string };
export interface PeekMsg { author: string; at: string; text: string }
// text：本文（Markdown に近い書き方。見出し #・箇条書き -・チェック - [ ]）。messages：メッセージの並び（古い順）
export interface PeekData { text?: string; messages?: PeekMsg[]; via: Via; more?: boolean }

// 左の欄の見出しのアイコン。url は data: の URL（読めなければ空で、why にその理由）
export interface IconResult { url: string; why: string }

// ---------- Mac の「メモ」 ----------
export interface MemoItem { id: string; name: string; mod: string; folder: string }
export interface MemoList { ok: boolean; message?: string; items: MemoItem[] }
export interface MemoNote extends MemoItem { text: string }

// ---------- 端末 ----------
// shell:<仕事場のid>：「ターミナル」のタブのシェル（仕事場ごとに別々）
export type TermId = 'muse' | 'login' | `shell:${string}`;
export interface TermStartOpts { kind: 'muse' | 'login' | 'shell'; cols?: number; rows?: number; profileId?: string }

// ---------- Claude 欄 ----------
// model：この1回だけ使うモデル（見直しを頼むとき）。review：直前の回答の見直しを頼む（text は画面に出す文）
export interface ClaudeSendPayload { text: string; context?: string; model?: string; review?: boolean }
// チャット欄で選べるモデル（そのアカウントの Claude Code が返す一覧）
// name：画面に出す名前（「Opus 5.5」など）。efforts：選べる考える深さ
export interface ModelChoice { value: string; name: string; description: string; efforts: string[] }
export interface ModelList { ok: boolean; message?: string; models: ModelChoice[] }
export interface ClaudeAccountInfo { profileId: string; email: string; organization: string; plan: string }
// アカウントごとのログインの状態（`claude auth status --json`。会話は始めないので利用枠は使わない）
export interface ClaudeAuthStatus { ok: boolean; loggedIn: boolean; email: string; organization: string; plan: string; method: string; message?: string }

// ---------- claude.ai の画面（claude.ai を開く仕事場） ----------
export interface WebBounds { x: number; y: number; width: number; height: number }
// recents：claude.ai のチャットの一覧（履歴）を開く
export type WebNav = 'back' | 'forward' | 'reload' | 'home' | 'recents' | 'closePopup';
export interface WebState { profileId: string; url: string; title: string; loading: boolean; canBack: boolean; canForward: boolean; popup: boolean }

// ---------- 使用状況 ----------
export interface UsageRow { label: string; percent: number | null; resetsAt: number | null; status?: string; at?: number }
export interface UsageExtra { percent: number | null; used?: number | null; limit?: number | null; currency: string }
export interface UsageResult {
  ok: boolean;
  info?: boolean;            // 失敗ではなく「まだ無い」などのお知らせ
  message?: string;
  at: number;
  profileId?: string;
  plan?: string;
  available?: boolean;
  rows?: UsageRow[];
  extra?: UsageExtra | null;
  observedAt?: number | null;
  note?: string;             // 取り方の説明（「前回の情報です」など）
  last?: UsageRow | null;    // 取れなかったとき、最後の返事で届いていた情報
}

// ---------- 会話の記録 ----------
export type ConvKind = 'claude' | 'muse';
export type ConvSource = 'claude-code' | 'muse';
export interface ConvMeta {
  id: string;
  kind: ConvKind;
  title: string;
  titleSet?: boolean;
  createdAt: string;
  updatedAt: string;
  sessionId: string;
  profileId?: string;
  root: string;
  source?: ConvSource;       // Hikidashi の外で話した会話（Claude Code・Muse Code の端末など）
}
export type EntryRole = 'user' | 'assistant' | 'muse' | 'tool' | 'notice';
export interface ConvEntry {
  id?: string;
  role: EntryRole;
  text?: string;
  label?: string;
  detail?: string;
  status?: string;
  at?: string;
  error?: string;
  reason?: string;
  sub?: boolean;
  retracted?: boolean;
  steered?: boolean;   // 考えている途中に割り込んで足した発言
  cutOff?: boolean;
  tools?: string[];
  turn?: string;       // Muse Code のやりとりの id（分岐するときの区切り）
}
export interface ConvLog extends ConvMeta { entries: ConvEntry[] }
export interface OpenResult { ok: boolean; message?: string; log?: ConvLog; readonly?: boolean; note?: string }
// hidden：一覧から外した外の会話の数（「戻す」で一覧に戻せる）
export interface ExternalList { ok: boolean; message?: string; items: ConvMeta[]; hidden?: number }
// Hikidashi の外（Claude のアプリ・ターミナルなど）で、いま動いている Claude Code の会話。
// state：busy＝返事を書いている／waiting＝許可か返事を待っている／idle＝開いているが止まっている。where：どこで動いているか（呼び名）
// remote：Remote Control でつながっていれば、その会話を claude.ai で開くリンク（https://claude.ai/code/session_…）。そこから送ると、その会話にそのまま届く
export interface LiveSession { sessionId: string; state: 'busy' | 'waiting' | 'idle'; where: string; remote?: string }
// known：調べられたか（false なら、動いているかは分からない）
export interface LiveList { ok: boolean; known: boolean; items: LiveSession[] }
export interface ReloadResult { ok: boolean; message?: string; entries?: ConvEntry[] }
export interface RenameResult { ok: boolean; title?: string; message?: string }

// ---------- Muse Code ----------
export type MuseRole = 'user' | 'muse' | 'tool' | 'notice';
export type MuseSendMode = 'new' | 'steer' | 'queue' | 'replace';
// Muse Code への添付：画像（中身を base64 で）か、Mac のファイル（場所だけを渡し、Muse Code が自分で読む）
export type MuseAttachment =
  | { kind: 'image'; name: string; mediaType: string; base64: string; width?: number; height?: number }
  | { kind: 'file'; name: string; path: string };
export interface MuseItemView {
  id: string;
  role: MuseRole;
  status: string;
  at: string;
  text?: string;
  retracted?: boolean;
  steered?: boolean;   // 考えている途中に割り込んで足した発言
  turn?: string;       // そのやりとりの id（分岐するときの区切り）
  sub?: boolean;
  cutOff?: boolean;
  label?: string;
  detail?: string;
  reason?: string;
}
// Muse Code で選べるモデル（`model/list`）。efforts：そのモデルで選べる考える深さ（わからないときは空）
// denied：この Hikidashi で呼んでみて断られたモデル（開き直すまで覚えておく）
export interface MuseModel { id: string; label: string; description: string; isDefault: boolean; isActive: boolean; efforts: { tier: string; description: string }[]; defaultEffort: string; denied?: boolean }
export interface MuseModelList { ok: boolean; message?: string; models: MuseModel[] }
export interface ApprovalChoiceView { id: string; label: string; raw: string; approve: boolean; preview: string }
export interface ApprovalView {
  id: string;
  itemId: string;
  title: string;
  detail: string;
  reason: string;
  protectedWrite: boolean;
  choices: ApprovalChoiceView[];
}
export interface QuestionOption { label: string; description: string }
export interface QuestionView { id: string; header: string; question: string; mode: 'single' | 'multiple'; options: QuestionOption[] }
export interface QuestionSet { id: string; questions: QuestionView[] }
export interface QuestionAnswer { questionId: string; selectedLabel?: string; selectedLabels?: string[]; freeText?: string; note?: string }

// ---------- Hikidashi そのもの ----------
export interface AppInfo { version: string; commit: string; root: string; launcher: boolean; missing: string[] }
export interface CodeChange { commit: string; missing: string[] }

// ---------- 画面 → 裏方（返事を待つもの） ----------
export interface InvokeMap {
  'settings:get': { args: []; ret: PublicSettings };
  'settings:save': { args: [patch: SettingsPatch]; ret: PublicSettings };
  'secret:set': { args: [name: SecretName, value: string]; ret: Wrapped<PublicSettings> };
  'data:calendar': { args: [opts?: LoadOpts]; ret: DataResult<CalData> };
  'cal:add': { args: [src: { name: string; kind: AccountKind; url: string }]; ret: Wrapped<PublicSettings> };
  'data:chatwork': { args: [opts?: LoadOpts]; ret: DataResult<ChatworkData> };
  'data:notion': { args: [opts?: LoadOpts]; ret: DataResult<NotionList[]> };
  'data:slack': { args: [opts?: LoadOpts]; ret: DataResult<SlackData> };
  'notion:findUser': { args: [email: string]; ret: Wrapped<{ id: string; name: string }> };
  'notion:describeSource': { args: [input: string]; ret: Wrapped<NotionSource> };
  'open:external': { args: [url: string]; ret: void };
  // 左の欄の見出しのアイコン（Mac のそのアプリのアイコンか、サイトのアイコン）
  'icon:get': { args: [key: RailKey]; ret: IconResult };
  // 覗き見：左の欄の項目の中身を読む（読むだけ）
  'peek:get': { args: [req: PeekReq]; ret: Wrapped<PeekData> };
  // アプリで開く：gcal は Google Chrome で Googleカレンダー、slack・notion はそのアプリ（無ければブラウザ）
  'open:app': { args: [target: 'gcal' | 'slack' | 'notion' | 'chatwork', url?: string]; ret: Ok };
  'term:start': { args: [id: TermId, opts: TermStartOpts]; ret: Ok & { already?: boolean } };
  'term:kill': { args: [id: TermId]; ret: Ok };
  // 外のターミナル：入っているアプリの一覧と、いま使うアプリ（chosen。無ければ空）・そのアプリでフォルダを開く
  'term:apps': { args: []; ret: { apps: TermAppInfo[]; chosen: TermAppInfo | null } };
  'term:outside': { args: [dir?: string]; ret: Ok };
  'claude:send': { args: [payload: ClaudeSendPayload]; ret: Ok };
  'claude:stop': { args: []; ret: Ok };
  'claude:new': { args: []; ret: Ok };
  'claude:permission': { args: [id: string, allow: boolean]; ret: Ok };
  'claude:open': { args: [id: string]; ret: OpenResult };
  'claude:live': { args: []; ret: LiveList };
  'claude:reload': { args: [id: string]; ret: ReloadResult };
  'claude:usage': { args: []; ret: UsageResult };
  'claude:models': { args: []; ret: ModelList };
  'claude:authStatus': { args: [profileId: string]; ret: ClaudeAuthStatus };
  'history:list': { args: [kind: ConvKind]; ret: ConvMeta[] };
  'history:rename': { args: [id: string, title: string]; ret: RenameResult };
  // Hikidashi の外の会話（cc:・ms:）は、一覧から外すだけ（元の記録は残る）
  'history:remove': { args: [id: string]; ret: Ok };
  'history:unhide': { args: [kind: ConvKind]; ret: Ok & { count: number } };
  'history:external': { args: [kind: ConvKind]; ret: ExternalList };
  // mode：new（ふつうに送る）・steer（考えている途中に割り込んで足す）・queue（今の返事が終わったら送る）・replace（今の考えを止めて、これで考え直す）
  // Muse Code の会話はタブ（slot）ごと。slot は画面が決める id（英数字と - _、40文字まで）
  'muse:send': { args: [slot: string, payload: { text: string; mode?: MuseSendMode; attachments?: MuseAttachment[] }]; ret: Ok & { queued?: boolean } };
  // 止める：今の考えを止め、あとで送る予定のものも取り消す。restored は入力欄に戻す文
  'muse:stop': { args: [slot: string]; ret: Ok & { restored?: string } };
  'muse:unqueue': { args: [slot: string]; ret: Ok & { restored?: string } };
  'muse:close': { args: [slot: string]; ret: Ok };
  'muse:closeAll': { args: []; ret: Ok };
  'muse:approval': { args: [slot: string, id: string, choiceId: string]; ret: Ok };
  'muse:question': { args: [slot: string, id: string, answers: QuestionAnswer[]]; ret: Ok };
  'muse:open': { args: [slot: string, id: string]; ret: OpenResult };
  // 会話を分岐して、別のタブ（to）で開く。lastTurnId：そのやりとりまでを写す（無ければ、終わっているやりとりを全部）
  'muse:fork': { args: [from: string, to: string, opts: { lastTurnId?: string }]; ret: OpenResult };
  'muse:usage': { args: [opts?: { refresh?: boolean }]; ret: UsageResult };
  'muse:models': { args: [slot?: string]; ret: MuseModelList };
  'muse:applyModel': { args: []; ret: Ok };
  // key：仕事場の id（claude.ai のタブ）か、<仕事場の id>~duet（Claude Duet のタブ。ログインは同じ仕事場の claude.ai と同じ）
  'web:show': { args: [key: string, bounds: WebBounds]; ret: Ok };
  'web:hide': { args: [key?: string]; ret: Ok };
  'web:nav': { args: [key: string, action: WebNav]; ret: Ok };
  'web:setHome': { args: [key: string]; ret: Ok };
  // 貼り付けた claude.ai のリンクを、そのタブで開く（claude.ai の中だけ）
  'web:go': { args: [key: string, url: string]; ret: Ok };
  // 画像（data: の形）をクリップボードにコピーする・ファイルに保存する（保存先は Mac の保存の画面で選ぶ）
  'image:copy': { args: [dataUrl: string]; ret: Ok };
  'image:save': { args: [dataUrl: string]; ret: Ok & { path?: string; cancelled?: boolean } };
  'memo:list': { args: []; ret: MemoList };
  'memo:read': { args: [id: string]; ret: Wrapped<MemoNote> };
  'memo:create': { args: [text: string]; ret: Wrapped<{ id: string }> };
  'memo:show': { args: [id: string]; ret: Ok };
  'app:info': { args: []; ret: AppInfo };
  'app:relaunch': { args: []; ret: Ok };
}

// ---------- 画面 → 裏方（返事を待たないもの） ----------
export interface SendMap {
  'term:write': [id: TermId, data: string];
  'term:resize': [id: TermId, cols: number, rows: number];
}

// ---------- 裏方 → 画面（お知らせ） ----------
export interface EventMap {
  'term:data': { id: TermId; data: string };
  'term:exit': { id: TermId; exitCode: number };
  'claude:history': { id: string; title: string };
  'claude:delta': { text: string };
  'claude:tool': { name: string };
  'claude:done': { ok: boolean; subtype?: string; errors?: string[] };
  'claude:problem': { code: string; message?: string; stderr?: string };
  'claude:idle': Record<string, never>;
  'claude:account': ClaudeAccountInfo;
  'claude:permission': { id: string; tool: string; detail: string };
  'claude:permission-closed': { id: string };
  // Muse Code の会話の知らせ。slot：どのタブの会話か（muse:host・muse:ended・muse:modelReset は全部のタブあて）
  'muse:history': Slotted<{ id: string; title: string; sessionId?: string }>;
  'muse:item': Slotted<MuseItemView>;
  'muse:approval': Slotted<ApprovalView>;
  'muse:approval-closed': Slotted<{ id: string; decision: string }>;
  'muse:question': Slotted<QuestionSet>;
  'muse:question-closed': Slotted<{ id: string }>;
  // code：'auth' は Muse Code にログインしていない（画面に「ログインする」を出す）
  'muse:done': Slotted<{ ok: boolean; cancelled?: boolean; message?: string; code?: string }>;
  'muse:idle': { slot: string };
  // あとで送る予定のメッセージの数（今の返事が終わると、順に送られる）
  'muse:queue': Slotted<{ count: number }>;
  'muse:host': { version: string; sdk: string; mismatch: boolean };
  'muse:ended': { message: string };
  'muse:problem': Slotted<{ message: string }>;
  'muse:notice': Slotted<{ message: string }>;
  // 選んだモデルが断られたので、既定のモデルに戻した（画面は設定を読み直す）
  'muse:modelReset': { model: string };
  'app:changed': CodeChange;
  'app:problem': Ok;
  'menu:settings': Record<string, never>;
  'data:changed': { pane: 'cal' };
  'web:state': WebState;
  'web:notice': { profileId: string; message: string };
}
export type EventName = keyof EventMap;
type Slotted<T> = T & { slot: string };
// タブ（slot）あての Muse Code の知らせ
export type MuseSlotEvent = 'muse:history' | 'muse:item' | 'muse:approval' | 'muse:approval-closed' | 'muse:question' | 'muse:question-closed' | 'muse:done' | 'muse:idle' | 'muse:queue' | 'muse:problem' | 'muse:notice';
export type Emit = <K extends EventName>(channel: K, payload: EventMap[K]) => void;

// ---------- 画面から使える窓口（window.desk） ----------
type Invoker<K extends keyof InvokeMap> = (...args: InvokeMap[K]['args']) => Promise<InvokeMap[K]['ret']>;
type Listener<K extends EventName> = (cb: (payload: EventMap[K]) => void) => () => void;

export interface Desk {
  settings: { get: Invoker<'settings:get'>; save: Invoker<'settings:save'>; setSecret: Invoker<'secret:set'>; addCalendar: Invoker<'cal:add'> };
  data: { calendar: Invoker<'data:calendar'>; chatwork: Invoker<'data:chatwork'>; notion: Invoker<'data:notion'>; slack: Invoker<'data:slack'>; onChanged: Listener<'data:changed'> };
  notion: { findUser: Invoker<'notion:findUser'>; describeSource: Invoker<'notion:describeSource'> };
  term: {
    start: Invoker<'term:start'>;
    write: (...args: SendMap['term:write']) => void;
    resize: (...args: SendMap['term:resize']) => void;
    kill: Invoker<'term:kill'>;
    apps: Invoker<'term:apps'>;
    outside: Invoker<'term:outside'>;
    onData: Listener<'term:data'>;
    onExit: Listener<'term:exit'>;
  };
  claude: {
    send: Invoker<'claude:send'>;
    stop: Invoker<'claude:stop'>;
    newChat: Invoker<'claude:new'>;
    answer: Invoker<'claude:permission'>;
    open: Invoker<'claude:open'>;
    live: Invoker<'claude:live'>;
    reload: Invoker<'claude:reload'>;
    usage: Invoker<'claude:usage'>;
    models: Invoker<'claude:models'>;
    authStatus: Invoker<'claude:authStatus'>;
    onHistory: Listener<'claude:history'>;
    onDelta: Listener<'claude:delta'>;
    onTool: Listener<'claude:tool'>;
    onDone: Listener<'claude:done'>;
    onProblem: Listener<'claude:problem'>;
    onIdle: Listener<'claude:idle'>;
    onAccount: Listener<'claude:account'>;
    onPermission: Listener<'claude:permission'>;
    onPermissionClosed: Listener<'claude:permission-closed'>;
  };
  muse: {
    send: Invoker<'muse:send'>;
    stop: Invoker<'muse:stop'>;
    unqueue: Invoker<'muse:unqueue'>;
    onQueue: Listener<'muse:queue'>;
    close: Invoker<'muse:close'>;
    fork: Invoker<'muse:fork'>;
    closeAll: Invoker<'muse:closeAll'>;
    answer: Invoker<'muse:approval'>;
    answerQuestion: Invoker<'muse:question'>;
    open: Invoker<'muse:open'>;
    usage: Invoker<'muse:usage'>;
    models: Invoker<'muse:models'>;
    applyModel: Invoker<'muse:applyModel'>;
    onHistory: Listener<'muse:history'>;
    onItem: Listener<'muse:item'>;
    onApproval: Listener<'muse:approval'>;
    onApprovalClosed: Listener<'muse:approval-closed'>;
    onQuestion: Listener<'muse:question'>;
    onQuestionClosed: Listener<'muse:question-closed'>;
    onDone: Listener<'muse:done'>;
    onIdle: Listener<'muse:idle'>;
    onHost: Listener<'muse:host'>;
    onEnded: Listener<'muse:ended'>;
    onProblem: Listener<'muse:problem'>;
    onNotice: Listener<'muse:notice'>;
    onModelReset: Listener<'muse:modelReset'>;
  };
  memo: { list: Invoker<'memo:list'>; read: Invoker<'memo:read'>; create: Invoker<'memo:create'>; show: Invoker<'memo:show'> };
  web: { show: Invoker<'web:show'>; hide: Invoker<'web:hide'>; nav: Invoker<'web:nav'>; setHome: Invoker<'web:setHome'>; go: Invoker<'web:go'>; onState: Listener<'web:state'>; onNotice: Listener<'web:notice'> };
  history: { list: Invoker<'history:list'>; rename: Invoker<'history:rename'>; remove: Invoker<'history:remove'>; unhide: Invoker<'history:unhide'>; external: Invoker<'history:external'> };
  app: { info: Invoker<'app:info'>; relaunch: Invoker<'app:relaunch'>; onChanged: Listener<'app:changed'>; onProblem: Listener<'app:problem'>; onSettings: Listener<'menu:settings'> };
  openExternal: Invoker<'open:external'>;
  openApp: Invoker<'open:app'>;
  icon: Invoker<'icon:get'>;
  // 画面に落としたファイルの、Mac の中の場所（添付のため）
  pathOf(file: File): string;
  peek: Invoker<'peek:get'>;
  image: { copy: Invoker<'image:copy'>; save: Invoker<'image:save'> };
}
