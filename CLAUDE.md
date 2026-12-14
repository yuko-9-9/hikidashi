# Hikidashi：Claude 向けの作業メモ

このフォルダで作業する Claude（Cowork・Claude Code・アプリ内の Claude 欄）向けの決まりごと。人向けの説明は README.md。

## アプリの概要

- Electron 45.3.0 製の自分用 Mac アプリ。言語は TypeScript、画面は React 19、組み立ては electron-vite 6（Vite 8）。左に今日の予定（Googleカレンダー）・Chatwork の未読と自分のタスク・Notion の担当タスク、右に Claude 欄と Muse Code（会話の一覧と、会話のタブ）を並べる。
- Claude 欄と「Claude経由」のデータ取得は、Claude Agent SDK（0.3.322）を、この Mac でログインした Claude アカウントで動かす。API キーは使わない（第三者の製品で claude.ai ログインを提供するのは不可。自分の Mac で自分のログインの Claude Code を動かすのは可）。
- Claude のアカウントのログインは、ログイン用の端末で `claude auth login --claudeai` を動かす（会話の画面を開かないので「このフォルダを信頼しますか」が出ない）。設定の各アカウントの下に、`claude auth status --json`（会話を始めないので利用枠は使わない）のメール・組織・プランを出し、ほかのアカウントと同じメールならそのことを出す。
- 「仕事場」（`Profile`）ごとに使うものを分け、右上で切り替える。`claude`：`code`（Claude Code のログイン。アプリのチャット欄とコネクタ経由の読み込み）か `web`（claude.ai の画面をそのまま開く。無料のアカウント向け）、`muse`：Muse Code のタブを出すか、`left`：左の欄に出すもの（`chatwork`・`notion`・`slack`。予定はいつも出す）、`calendar`：その仕事場の Claude 経由で Googleカレンダーを読むか、`model`：チャット欄のモデル（空ならアカウントの初期のモデル）。会社（`work`）の仕事場では Muse Code のタブを出さない（設定でも入れられない。会社の情報を Muse Code に渡さないため）。前の版の設定は、種類に合わせた初期の中身にする（`store.ts` の `workspace`）。初めの仕事場（`default`）の名前は「会社」（前の版の「いつものアカウント」は「会社」に替える）。右上の切り替えは、仕事場が4つまでならボタン（会社｜個人）、それより多ければ選ぶ欄。会社か個人の仕事場が無いときは「＋個人」「＋会社」のボタンを出し、押すと初めの形（`src/renderer/src/lib/workspace.ts` の `newWorkspace`）で足して切り替える。Claude の使い方を替えるときの中身も同じファイル（`toCode`・`toWeb`）。会社の仕事場が claude.ai の画面のときは、Claude タブに「Claude Code にする」を出す。
- Claude のアカウントは複数登録でき、アカウントごとに `CLAUDE_CONFIG_DIR` を分けて右上で切り替える。アカウントには種類（`kind`：`work` 会社＝濃いオレンジ `#C2410C`／`personal` 個人＝紫苑色 `#867BA9`）があり、画面は `body[data-acct]` と CSS の `--acct` 系の変数で色を変える。塗りのボタンの白文字は、読みやすい濃さの `--*-strong` を使う。
- 画面の色は設定の「画面の色」で変えられる（`settings.json` の `colors`：`work`・`personal`・`accent`。`#RRGGBB` だけを保存し、ほかは捨てる）。`src/renderer/src/lib/colors.ts` が、選んだ1色から明るい表示・暗い表示の `--work-soft`・`--work-ink`・`--work-strong` などを作り、読みやすさ（コントラスト比）が足りるまで濃さを整えて `<style id="user-colors">`（`:root:root`）で上書きする。明るい表示で変える変数は、暗い表示でも必ず変える。
- 鍵（`settings.json` の `secrets`）は `'<仕事場のid>/chatworkToken'`・`'<仕事場のid>/notionToken'`（仕事場ごと）と `'cal/<id>'`（予定の iCal のアドレス）。前の版の全体共通の鍵は、いつもの仕事場の分と予定の取り込み先に移す。外した仕事場の鍵は消す。
- Notion の設定（担当者・タスクリスト・列の名前）はアカウントごと（`settings.json` の `byProfile`）。`store.get()`・`publicSettings()` が、選んでいるアカウントの分を `notionUserId` などの名前で上に重ねて返すので、読む側はアカウントを意識しなくてよい。左の欄の Claude 経由の結果も、アカウントを含む key ごとに覚える。

## ファイル

| 場所 | 中身 |
|---|---|
| `src/shared/types.ts` | 裏方と画面でやりとりする形（設定・左の欄・会話・使用状況など）と、窓口の一覧（`InvokeMap`・`SendMap`・`EventMap`・`Desk`）。チャンネルを足すときはここから直す |
| `src/main/index.ts` | 起動と、画面とのやりとりの窓口（型つきの `handle`・`listen` で `ipcMain` に登録）。開発中（`npm start`）は `ELECTRON_RENDERER_URL`、それ以外は `out/renderer/index.html` を開く |
| `src/preload/index.ts` | 画面に渡す機能を絞って公開する窓口（`window.desk`）。サンドボックスで動くので electron 以外は読まない |
| `src/main/store.ts` | 設定の保存。トークン類は safeStorage（キーチェーン）で暗号化 |
| `src/main/data.ts` | トークンで各サービスを直接読む部分 |
| `src/main/calendar.ts` | 今日の予定：iCal のアドレスと、各仕事場の Claude 経由の Googleカレンダーをまとめる。Claude経由の分は覚えている結果を先に出し、裏で取り直して `data:changed` で知らせる（自分からの取り直しは5分に1回まで） |
| `src/main/notes.ts` | Mac の「メモ」（Apple のメモ）。`osascript -l JavaScript` の決まった台本で、一覧・中身（`plaintext`）を読み、新しいメモを作り、メモで開く。メモの中身や ID は台本に埋め込まず引数（argv）で渡す。ID は `x-coredata://` の形だけ。「最近削除した項目」のメモは出さない。初めて使うとき macOS が許可を聞く（`.app` の Info.plist に `NSAppleEventsUsageDescription` が要るので `tools/make-app.sh` で足している） |
| `src/main/webview.ts` | claude.ai の画面（`web` の仕事場の Claude のタブと、`code` の仕事場の「claude.ai」のタブ）。`WebContentsView` を仕事場ごとの保存場所（`persist:web-<id>`）で開き、画面から渡された場所に重ねる |
| `src/main/claude.ts` | Claude 欄と、claude.ai のコネクタ経由で左の欄を読む部分 |
| `src/main/terms.ts` | Muse Code へのログイン用（`muse`）・Claude のログイン用の端末と、「ターミナル」のタブのシェル（`shell:<仕事場のid>`。node-pty） |
| `src/main/outside.ts` | 外のターミナル（Warp・Ghostty・iTerm2・Mac のターミナル）でフォルダを開く。Warp は `warp://action/new_window?path=`、ほかは `open -a` |
| `src/main/appinfo.ts` | Hikidashi そのものの情報（今のコミット・足りない部品）、コードの変更の見張り（「開き直して最新にする」のお知らせ）、開き直す前の組み立て（`build`）、デスクトップのアイコンから開いたときの PATH |
| `src/renderer/src/components/FindBar.tsx` | 会話の中を探す欄（⌘F）。会話の中の、画面に出ている文字から探し、CSS の Highlight（`::highlight(find-hit)`・`find-cur`）で色を付ける（画面の中身は書き換えない）。色は文書に1つしか付けられないので、開いている欄は1つだけ。会話が増えたら MutationObserver で数え直す。Muse Code（MuseChat）と Claude 欄で使う。会話の一覧の「名前で絞り込む」は HistoryPanel の中 |
| `src/main/livesessions.ts` | いま動いている Claude Code の会話を調べる係。Claude Code が動いているあいだ書く「設定のフォルダ（`CLAUDE_CONFIG_DIR` か `~/.claude`）/sessions/<プロセスの番号>.json」（`sessionId`・`status`＝busy／shell／waiting／idle・`entrypoint`）を読むだけ。プロセスが終わっているもの・SDK から動かしたもの（entrypoint が `sdk-` で始まる。Hikidashi の Claude 欄など）は数えない。出典：Claude Code 2.1.322 の本体の中の `registerSession`・`updateSessionActivity`（2026-12-13 確認。公開の説明は無い） |
| `src/main/claude-sessions.ts` | Claude Code の会話の記録（Codeタブ・ターミナルで話したもの）を Agent SDK の `listSessions`・`getSessionMessages` で読む係。アカウントの `CLAUDE_CONFIG_DIR` を付けて、毎回べつのプロセス（`ELECTRON_RUN_AS_NODE`）で動かす（SDK が設定の場所を覚えてしまうため）。組み立てると `out/main/claude-sessions.js` になる（組み立て前の試験では tsx で動かす）。読むだけ |
| `src/main/history.ts` | 会話の記録（Claude 欄と Muse Code）。userData/conversations に会話ごとの JSON と index.json。続きに使う session id も持つ |
| `src/main/muse.ts` | Muse Code の会話の表示。`@muse-code/sdk`（1.4.25、ESM なので `import()` で読む）で `muse serve` を動かし、発言・ツール・許可・質問を画面に送る。会話はタブ（slot）ごと |
| `src/renderer/` | 画面（React）。`index.html`、`src/main.tsx`（入口）、`src/App.tsx`（全体）、`src/components/`（左の欄・Claude 欄・Muse Code 欄・会話の一覧・使用状況・設定・端末）、`src/lib/`（日付の整え方・アカウントの札・色・左の欄の読み込み・返事の書式）、`src/style.css`（見た目。クラス名は前の版と同じ） |
| `electron.vite.config.ts` | 組み立ての設定。裏方は `index` と `claude-sessions` の2つを出す。開発中だけ CSP を緩める |
| `tsconfig.*.json` | 型の確かめ。`node`（裏方・窓口）、`web`（画面）、`test`（試験。わざとおかしな値を渡すので null の確かめは緩める） |
| `tools/make-app.sh` | `npm run app`。組み立ててから `node_modules/electron/dist/Electron.app` を写して `~/Applications/Hikidashi.app` を作る（中身は、このフォルダの `out/main/index.js` を読む起動役だけ。`out/` が無いか古いときは先に組み立てる。名前・アイコン・識別子を変えて自分用に署名）。デスクトップに入口を置く |
| `build/icon.png`・`icon.svg` | アプリのアイコン（1024px。元は svg） |
| `test/` | `npm test` の試験（tsx で動かす。ネットにも Claude にもつながない） |
| `out/` | 組み立てたもの（git に入れない） |

## 守ること

- 左の欄の Chatwork・Notion は、選んでいる仕事場のトークンがあれば `src/main/data.ts` で直接、なければその仕事場の Claude（`code` のときだけ）で claude.ai のコネクタ経由で読む。予定は、全部の取り込み先をまとめてどの仕事場でも出す（`src/main/calendar.ts`）。Slack はコネクタ経由だけ。
- 会話の一覧（`history:list`）は、いまの仕事場の会話だけ（`history.listFor`）。Claude の会話は話した仕事場（`profileId`。記録の無い古い会話は `default`＝会社）、Muse Code の会話は `profileId` があればその仕事場（古い会話はどこにでも出す）。ほかの仕事場の会話は `claude:open`・`muse:open` でも開かない（中身も出さない）。外の Claude Code の会話は、その仕事場の設定のフォルダから読む（`codeInfo` も仕事場ごと）。「ログイン」のタブは、ログインを始めた仕事場でだけ出す
- Claude 欄に添える「今日の情報」の予定は、仕事場と同じ種類（会社／個人）の取り込み先の分だけ（会社の Claude に個人の予定を、個人の Claude に会社の予定を渡さない）。
- コネクタ経由で Claude に使わせるのは読み取りツールだけ（`list_events`・`list_rooms`・`list_my_tasks`・`notion-query-data-sources`・`slack_search_public_and_private`・`slack_get_reactions`、設定画面では `notion-search`・`notion-fetch`、覗き見では `slack_read_thread`・`notion-fetch`）。入力はアプリが決めたものに差し替える（`leftCanonical`）。書き込みのツールと Bash などの組み込みツールは断る。この方針は変えない。
- Slack の入力は4つだけ：今日（`on:<Macの日付>`）の、`keywords` が `<@自分のID>` の1つだけのもの（形を正規表現で確かめる）と、`channel_types: im,mpim` のもの、アクティビティの `is:thread with:<@自分のID> on:<今日>`（スレッドの返信）と `from:<@自分のID> has:reaction after:<2日前>`（昨日・今日の自分の投稿で、リアクションが付いたもの。5件まで）。どの入力でも自分の ID は同じものだけ（違う ID が混ざったら断る）。`slack_get_reactions` は、形の合う `channel_id`・`message_ts` だけ、1回の読み込みで10回まで。自分の ID はツールの説明にあるものを Claude が入れ、答えの `me` が探すときに使った ID と違えば使わない。自分で付けたリアクションは数えない。自分が書いたものは出さない。リンクは `https://<ワークスペース>.slack.com/archives/…` だけ開く。
- claude.ai の画面の中では claude.ai（`https://claude.ai`・`*.claude.ai`）だけを開き、ほかのリンクはブラウザで開く。「Google で続ける」「Apple で続ける」の小さな窓（`accounts.google.com`・`appleid.apple.com` を開く `window.open`）だけは開かせる。別の窓（`BrowserWindow`）にはせず、`setWindowOpenHandler` の `createWindow` で `WebContentsView` を作って claude.ai の画面の上に重ねる（macOS のフルスクリーンで子の窓を開くと画面が真っ暗になったため。`window.opener` はつながったまま。ページの `window.close()` で `close`・`destroyed` が届くので外す）。その中からは、さらに窓を開かせない・https 以外へ移らせない。やめるときは上の帯の「ログインの画面を閉じる」。Google が埋め込みの画面でのログインを断ったときのために、メールのログイン（別のブラウザでリンクを開くと出る確認コードを入れる）も案内する。通知・マイク・カメラなどの許可は出さない（クリップボードへの書き込みだけ）。設定や使用状況を開いているあいだは引っ込める（画面の上に重なるため）。外した仕事場の保存場所は消す。
- タブ：Claude Code の仕事場は「Claude Code」（Hikidashi のチャット欄。仕事場の `chat` が false なら出さない）と「claude.ai」、claude.ai の画面の仕事場は「claude.ai」。`muse` の仕事場は「Muse Code」も（`tabsOf`）。開いているタブは仕事場ごとに覚え（画面の localStorage の `shigoto.tabs`）、仕事場を替えたら、行き先で前に開いていたタブに戻す（その仕事場に無いタブなら最初のタブ）。「Claude Code」のタブの会話も仕事場ごとに覚え、戻ったら `claude:open` で開き直す（開けなければ新しい会話）。
- 左の欄は欄ごとにカード（`.sec`）にし、そのサービスの色（`data-sec`：予定＝Googleカレンダーの青 `#1a73e8`・Chatwork＝赤 `#e5413c`・Slack＝茄子紺 `#4a154b`・Notion＝墨 `#37352f`。暗い表示の色も別に持つ）で、見出しの帯・件数の札を塗り分ける。どのアカウントで読んだかは「会社のClaude経由」の札だけで見せる。
- 見出しのアイコンは `src/main/icons.ts`：Mac に入っているそのアプリ（Slack・Notion・Chatwork）のアイコンを、`app.getApplicationInfoForProtocol`（`slack://` などを受け持つアプリ）→ `/Applications`・`~/Applications` の `app.getFileIcon` → `nativeImage.createThumbnailFromPath` の順に読み、無ければそのサービスのサイトのアイコン（ファビコン。Electron の `net.fetch`、Google → DuckDuckGo のファビコンの取り出し口。PNG 以外は `nativeImage` で PNG に）を読みに行って userData/icons に30日覚える。ロゴを自分で描かない。どれもだめなときは代わりの絵を出し、`icon:get` が返す理由（`why`）をマウスを乗せると出す（読めなかったら10分は試し直さない）。
- 見出しを押すと欄をたためる（`railFolded`。たたんでも件数・「To」「@」の札は見出しに出る）。出す欄は仕事場ごと（`left` と `showCal`）。左の欄の上の「表示」で設定のその場所を開く。
- 明るい表示・暗い表示は、右上の「明るい｜暗い」（いまの表示の方が押されている。太陽の絵は歯車に見えるので、絵ではなく文字にした）と、設定の「見た目」の「明るさ」（Macに合わせる・明るい・暗い。`settings.json` の `theme`）。Electron の `nativeTheme.themeSource` に渡すので、画面の `prefers-color-scheme` も claude.ai の画面も合わせて変わる。
- 設定は「仕事場」「予定」「左の欄」「Claude Code・Muse Code」「見た目」「Hikidashi について」の6つに分け、上のボタンでその項目へ飛ぶ。詳しい説明は、たたんだ「〜には」「〜の違い」に入れる。
- タブにマウスを乗せると説明が出る（`TAB_TIPS`）。claude.ai の画面は上に重なるので、説明を出しているあいだは引っ込める。
- 左の欄の背景は、設定の「画面の色」の「左の欄の色味」（`colors.rail`、初期 `#6a87a8`）を背景に混ぜて薄く色を付ける（`colors.ts` の `railVars`）。左の欄の中の薄い文字（`--muted`）は、読みやすさが足りるまで濃くした `--rail-muted` にする。
- 左の欄の見出しの「カレンダー ↗」は Google Chrome で Googleカレンダー（`open -a "Google Chrome"`、無ければふだんのブラウザ）、「Slack ↗」は Slack のアプリ（`slack://open`）、「Notion ↗」と Notion のタスクは Notion のアプリ（`notion://www.notion.so/<ページのID>`）で開く（`open:app`）。アプリが入っていなければブラウザ。Slack のメッセージを直接開く形は Slack に無いので、メッセージはリンク（ブラウザ → Slack のアプリ）で開く。
- 覗き見（`PeekModal.tsx`・`peek:get`）：左の欄の項目を押すと、アプリを開かずに中身を出す（読むだけ）。予定は説明（iCal の `DESCRIPTION`・コネクタの `description` の HTML を除いた文）まで。Chatwork はその仕事場の API トークンで `GET /rooms/{id}/messages?force=1`（既読にはしない）の新しい30件。Notion は、その項目を読んだ仕事場の連携トークンがあれば `GET /blocks/{id}/children`（いちばん上の段だけ）、無ければその仕事場の Claude で `notion-fetch`（同じページの ID のときだけ許可）。Slack はリンクからチャンネルとスレッドの親の時刻を取り出し、その仕事場の Claude で `slack_read_thread`。Claude 経由のもの（1分ほど）は押してから読む。読んだものは画面で10分覚える。書き込みはアプリで（下の「〜で開く」）。
- タブの並び：仕事場の `tabOrder`（`lib/workspace.ts` の `orderOf`・`tabsOf`・`moveTab`）。決まった並びは claude・web・duet・shell・muse（Muse Code はターミナルの右）。並びに無いタブは決まった並びで1つ前のタブの右に入れる。ドラッグ（HTML の drag and drop）か ⌥←→ で変え、その仕事場だけ保存する。選んでいるタブ（`shigoto.tabs`）は並びと別に覚えているので、並びを変えても変わらない。
- 「Claude Duet」のタブ：`WebClaudePanel` の `slot="duet"`。claude.ai の画面を key ごとに持つ（仕事場の id＝「claude.ai」のタブ、`<仕事場の id>~duet`＝Duet のタブ）。保存場所（partition）は仕事場ごとなのでログインは共通。最初のページは仕事場の `duetUrl`（claude.ai の https だけ。`web:setHome` で、いま開いているページを入れる）か `https://claude.ai/`。隠すときは `web:hide(key)` でその画面だけ（タブが2つあっても、出ている方まで隠さない）。タブは仕事場の `duet`（初期はオン）で出す。
- 「ターミナル」のタブ（`ShellPanel.tsx`）：仕事場ごとのログインシェル（`shell:<仕事場のid>`）を、設定の `termDir`（初期は `~`）で開く。何も打ち込まない。タブを替えても残し、仕事場を外したら終わらせる。上の「〇〇で開く」は設定の `termApp`（`auto` は Warp → Ghostty → iTerm2 → Mac のターミナルの順に入っているもの）で同じフォルダを開く。アプリは決まった一覧からだけ選ぶ。タブは仕事場の `term`（初期はオン）で出す。
- Muse Code 欄（`MusePanel.tsx`）：左に会話の一覧（`HistoryPanel` の `docked`）、右に会話のタブ（中身は `MuseChat.tsx`。タブ1つに Muse Code の会話1つ）。タブは6つまで（`MAX_TABS`）、閉じたタブ以外は見えなくても動き続ける（全部描いておき `hidden` で隠す）。一覧から選ぶと、そのタブで開いていればそこへ移り、空いているタブがあればそこで、無ければ新しいタブで開く。返事の途中（`busy`。許可・質問の答え待ちも）のタブは閉じない。一覧では、返事の途中のタブの会話（`running`）をうすいマスタード色（`--run-soft`）にする。前の「会話／端末」の切り替えと `museAuto` はやめ、ログインだけ「ログインする」で欄の上に端末（`XTerm` の `muse`）を出す。
- Muse Code の会話のタブ（`muse.ts` の `Slot`）：画面がタブの id（英数字と - _、40文字まで）を決め、`muse:send`・`stop`・`unqueue`・`approval`・`question`・`open`・`close` は最初の引数で渡す。初めての id なら入れ物を作る（8つまで。使っていないものは片づける）。会話（session）・返事（`activeTurn`）・順番待ち・許可・質問・要約待ち・記録の id・モデルを合わせ済みかは、タブごとに持つ。`muse serve`（`client`）・使用状況・モデルの一覧・手放している途中の会話（`leaving`）は全部のタブで共有（`host()` で、同時に送っても起動は1回）。タブあての知らせ（`MuseSlotEvent`）には `slot` を付け、画面は自分の `slot` のものだけ受け取る（`muse:host`・`muse:ended`・`muse:modelReset` は全部あて）。同じ会話を2つのタブで開かない（`openElsewhere`）。分岐は `muse:fork`（`muse.fork`）：元のタブの会話を SDK の `session.fork`（`cutPoint.lastTurnId` まで。無ければ終わっているやりとり全部）で写し、新しいタブの slot で `resumeInto` して開き、すぐ Hikidashi の記録（「〇〇（分岐）」）にする。区切りに使うやりとりの id は、表示の行と記録の `turn` に持つ（前からある記録には無いので、その会話では「分岐」ボタン（全部）だけ使える）。タブは Muse Code の会話の id（`sessionId`）も持ち、一覧の外の会話（`ms:<id>`）とは id でも結び付ける（`sameConv`）。一覧で消した会話をタブで開いていたら、そのタブも閉じる。タブはいつも1つは残し、選んでいたタブを閉じたら同じ位置のタブにする。外の会話の一覧（`externalSessions`）は、サブエージェントや空の会話で埋まらないよう、出せる会話が集まるまで `listSessions` のページをめくる（150件・6ページまで）。タブで開いているだけの外の会話も一覧から消さない（続きを送って Hikidashi の記録になったら、記録の方だけ出す）。読めなかったときは前に読んだ一覧のまま。画面を読み込み直したら `muse:closeAll` で前のタブの会話を手放す。モデルが断られて既定に戻したときや、設定で選び直したときは、ほかのタブも `modelApplied = '!'` で次に送るときに選び直す。
- 左の欄は、ドラッグで幅を変えられ（220〜600px、`settings.json` の `railWidth`）、「‹」・⌘\ で閉じる（`railOpen`）。ドラッグ中は claude.ai の画面を引っ込める（重なっているとマウスの動きが届かないため）。
- Claude Code の仕事場にも「claude.ai」のタブを出す（claude.ai のチャットの履歴・続きを見るため）。会話の一覧のいちばん上の「claude.aiのチャット」は、そのタブで `https://claude.ai/recents` を開く（`web:nav` の `recents`）。claude.ai のチャットを自動で読んで一覧に混ぜることはしない（Anthropic の利用規約で、API キー以外の自動のアクセスは禁止）。
- チャット欄のモデルと考える深さは、そのアカウントの Claude Code の `supportedModels()`（会話は始めない）の一覧から選ぶ（仕事場の `model`・`effort`）。名前は説明の先頭（「Opus 5.5 · …」）、既定は「既定（Opus 5.5）」（`toChoice`）。深さは `supportedEffortLevels` にあるものだけ送る（`effortFor`）。「別のモデルに見直してもらう」は、その1回だけ別のモデルで、直前の回答の見直しを頼む（ファイルの変更やコマンドの実行はしないよう頼む）。
- Notion のコネクタは会社の共有アカウントでつながっているので「me」では絞れない。担当者は設定のユーザーIDで絞る。
- Chatwork は claude.ai のコネクタが無い（Claude デスクトップアプリの拡張機能の Chatwork は Claude Code からは見えない）ので、Claude Code の仕事場でも API トークンの欄を隠さずに出す。
- 左の欄の読み込みの結果は、読んでいるあいだに仕事場を替えたら出さない（`useLeftData` の `stale`。読んだ仕事場が今の仕事場と違う結果も出さない。予定はどの仕事場の分もまとめて出すので、仕事場は見ない）。会社の Claude で読んだ Notion などが、個人の仕事場に出るのを防ぐ。
- 使用状況の Muse Code の分は、Muse Code のタブを出す仕事場（個人）でだけ出す。claude.ai の画面の仕事場の Claude の使用状況は取れない（Claude Code のログインが無い。無料のプランは claude.ai でも数字が出ない）。
- コネクタ経由は利用枠を使うので、自動更新は30分ごと、モデルは haiku（決まった形の返事がなければ既定のモデルで1回だけ取り直す）、3分で打ち切る。
- トークンや URL を平文でファイルやログに書き出さない。
- 画面に出すリンクは `https://` のものだけ。外から来た文字列は React の `{文字列}` で入れ、`dangerouslySetInnerHTML` は使わない（返事の書式は `src/renderer/src/lib/Markdown.tsx` で要素として組み立てる）。
- Claude 欄では、読む以外の操作（ファイルの変更・コマンドの実行）は毎回許可を聞く。
- Hikidashi の外で動いている Claude Code の会話（`claude:live`）：Claude 欄は、一覧を開いているとき・会話を開いているときに4秒ごとに調べ、一覧で動いている会話をうすいマスタード色にする（どこで動いているかも出す。調べられないとき＝sessions が無いときは、1〜2分以内に書き込みがあった外の会話を「動いているかも」にする）。開いている会話が外で動いている・開いている（busy・waiting・idle のどれでも）あいだは送れなくする（`send` でも断る。Hikidashi から送ると SDK の別のプロセスで続きを話すので、外の画面には出ず、外で続けると記録が枝分かれするため。2026-12-13 に実際に起きた）。`claude:reload` で Claude Code の記録から読み直す（busy・waiting のあいだは4秒ごと、idle になったとき・終わったときは1回）。Hikidashi の記録の会話（`cc:` でないもの）は、記録も読み直した中身に入れ替える（`history.replaceEntries`）。sessions のファイルに `bridgeSessionId`（Remote Control）があれば、`https://claude.ai/code/session_…` を作って「claude.ai で続ける」を出し、claude.ai のタブで開く（`web:go`）。
- 会話の一覧の外の会話：Claude は `cc:<sessionId>`、Muse Code は `ms:<sessionId>`。開くだけでは記録に写さず、続きを送ったときに写す。元の記録（Claude Code・Muse Code 側）は書き換えない。外の会話の「削除」は一覧から外すだけ（userData/conversations/hidden.json。`history.remove` が cc:・ms: なら `hide`。`history:external` で外した会話を除き、数を `hidden` で返す。「戻す」は `history:unhide` で種類ごとに全部戻す。Muse Code の SDK に会話を消す窓口は無く、Claude Code の記録も消さない）。一覧の「選んで削除」でまとめて消せる（返事の途中の会話は選べない）。外の会話の名前を変えたときは、userData/conversations/titles.json にだけ持ち（`history.rename`・`externalTitle`）、Muse Code の `session/rename` は使わない。続きを送って記録に写すとき、その名前を引き継ぐ。Muse Code 側の会話の名前は `firstUserPrompt`（最初の発言）を、自動の名前（`generatedName`・`name`）より先に使う。
- Muse Code で、時間がたった会話の続きが `encrypted_content … expired` で止まったら、1回だけ `session.compact()` で要約し、終わったら同じ内容を送り直す（`src/main/muse.ts` の `recover`）。要約できなければ「新しい会話」を案内する。
- Muse Code の送り方（`muse.send` の `mode`）：`new`（ふつう）・`steer`（考えている途中に `turn.steer` で足す）・`queue`（`sendUserTurn` の `ifBusy: "queue"`。返事が終わったら Muse Code が続けて送る。`queuedTurns` で順番を持ち、`turn.unqueue` で取り消して中身を入力欄に戻す）・`replace`（`ifBusy: "replace"`。今の考えを止めて直した内容で考え直す）。止めるのは `turn.interrupt({ retract: true })`（返事が出る前なら発言も取り下げ。8秒で止まらなければ `turn.cancel`）。
- Muse Code のモデルを選ぶとき（`selectionOf`）：一覧の行に接続先（`providerId`・`profileId`）が無ければ、一覧全体（`model/list` の答えの `providerId`・`profileId`）のものを使う。`profileId` を null で送ると「プロファイルなし」になり、`model ... does not exist or you lack access` と断られる。同じモデルでも毎回 `setModel` で選び直す。
- Muse Code の会話を手放す（`session/leave`）のは受け付けだけで、手放し終わるのは `session/leaveCompleted` の知らせのとき。手放し終わる前に同じ会話を開き直すと `a session/leave is in progress` と断られるので、`resumeInto` は知らせを待ってから開き（15秒まで）、それでも断られたら少し待って4回まで開き直す。いま開いている会話をもう一度選んだときは手放さない。
- Muse Code の質問（`request_user_input`）に答えたら、`answerLines`・`answerText`（`src/shared/muse-text.ts`）で「何を選んだか・何と書いたか」を作り、画面のカードに出し、会話の記録にも `answer:<質問のid>` の自分の発言（「〔質問への答え〕」）として残す。
- Muse Code の添付（`prepareInput`）：画像は PNG・JPEG・GIF・WebP を base64 の `image` の部分で（画面で長い辺2000px・JPEG に縮める。6枚まで）、ファイルは場所を本文に書く（開くフォルダの中は `@相対パス`、外は場所そのまま。10個まで。在るものだけ）。画面と記録に出す形は `displayText`（`src/shared/muse-text.ts`。画像は枚数、ファイルは名前だけ）。
- Muse Code の会話でも、許可の確認（`onApproval`）は自動で答えず、画面のボタンで選んでもらう。選択肢は Muse Code が出したもの（`availableChoices`）だけを使う。
- 使用状況：Claude は Agent SDK の `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`（実験的。名前や形が変わったら `src/main/claude.ts` の `usage` を直す）を、何も送らない入力（空の async generator）で起動して呼ぶ。モデルは呼ばない。Muse Code は `client.readUsage()` と `usage/changed` の通知（Muse Code がモデルを呼んだときに届く）。最後に届いたものを userData/muse-usage.json に覚える。「最新にする」のときだけ、届いた情報が2分より古ければ `model/complete`（`maxTokens: 1`）を1回送ってから読む（利用枠をほんの少し使うので、自動ではしない）。
- Muse Code のモデルと考える深さは、設定の `museModel`・`museEffort`（全体で1つ。Muse Code は個人の仕事場だけで使うため）。一覧は `client.listModels()`（`model/list`。モデルは呼ばない）。新しい会話は `startSession` の `modelId` で始め、開き直した会話や選び直したときは `session.setModel()` で合わせる（`ensureModel`。選んでいない＝既定のときは、会話のモデルをそのままにする。既定に選び直したときだけ既定のモデルに戻す）。深さは送るたびに `reasoningEffort` を付ける（そのモデルの `variants` にある深さだけ。わからないモデルには付けない）。
- `@muse-code/sdk` は Muse Code 本体と同じ版どうしで使う前提。上げるときは package.json と `src/main/muse.ts` の `SDK_VERSION` を一緒に直す。
- 画面の文言は日本語で、丁寧だけど堅苦しくない口調。エラーは、何が起きたかと直し方を書く。
- `node_modules/electron/dist` の Electron 本体は手で入れたもの。消さない。

## Obsidian のノート

- Hikidashi のまとめは、Mac の `書類/Obsidian Vault/Hikidashi/`（`/Users/yukonarumi/Documents/Obsidian Vault/Hikidashi/`）にある。入口は「Hikidashi」、続きをやるときは「Hikidashi 引き継ぎ（新しいチャット用）」を最初に読む。
- 機能を足したり決まりを変えたりしたら、その会話のうちに「Hikidashi 仕様と経緯」（機能ごとの作り・経緯）、「Hikidashi 決めたこと」、「Hikidashi これから」、入口の「Hikidashi」の今の状態を直す。そのフォルダの許可はチャットごとにもらう。
- 画面の画像は `Hikidashi/画像/` に置き、ノートからは `![[画像の名前.png]]` で入れる。

## 起動・更新のしくみ

- `Hikidashi.app`（`npm run app`）は、このフォルダの `out/`（組み立てたもの）を読む。コードを直したら、画面の「開き直して最新にする」で、`electron-vite build` で組み立て直してから `app.relaunch()` する（組み立てに失敗したら開き直さない）。アイコンから開いたときも、`src/` か `package.json` が `out/main/index.js` より新しければ先に組み立てる。作り直しは不要。
- `src/` と `package.json` を見張っていて、変わると画面の上にお知らせが出る。Cowork からファイルを書き換えたときも出る。部品が足りないとき（package.json にあって node_modules に無い。devDependencies も見る）は、開き直さずに `npm install` を案内する。
- `npm start` は `electron-vite dev --watch`。画面はすぐ（HMR）、裏方は保存すると組み立て直して開き直す。このときは更新のお知らせを出さない。
- 起動したとき・開き直したときはフルスクリーンで開く（`BrowserWindow` の `fullscreen: true`）。前に使っていたディスプレイで開く：閉じる・開き直す・動かしたときに、窓のあったディスプレイと大きさを userData の `window.json` に残し（`src/main/winplace.ts`）、次はそのディスプレイに置いてからフルスクリーンにする。そのディスプレイが無ければ、位置の重なるディスプレイ、それも無ければメインのディスプレイ。フルスクリーンが別のディスプレイで始まったら、残したディスプレイに移して入り直す。フルスクリーンでは子の窓（`BrowserWindow` の `parent`）を開かない（真っ暗になる）。
- Hikidashi は1つだけ開く（`requestSingleInstanceLock`）。`.app` と `npm start` は同じ設定・記録（前の名前のときからの `~/Library/Application Support/しごと机`。名前を変えた 2026-12-14 より前の記録があれば、`src/main/index.ts` のいちばん上で中の名前を「しごと机」に戻し、その場所とキーチェーンの鍵「しごと机 Safe Storage」をそのまま使う。前の記録が無い Mac では `Hikidashi`。`.app` の識別子 `jp.local.shigoto-tsukue`・端末の Claude Code のフォルダ `~/.claude-shigoto-<id>`（前からある仕事場）・Claude の作業フォルダ `~/しごと机` も前のまま）を使う。
- メニューは `src/main/index.ts` の `buildMenu`。編集メニュー（コピー・貼り付け）を消さない（消すと ⌘C・⌘V が効かなくなる）。

## 確かめ方

- `npm run typecheck`（型）・`npm test`（試験）・`npm run build`（組み立て）。まとめて `npm run check`。
- 起動の確認は `npm start`（Mac のターミナル、または Codeタブ）。

## Cowork で作業するときの注意

- Cowork のコマンドは、Mac とは別の Linux の仮想マシンの中で動く（このフォルダは `$HOME/mnt/hikidashi` に見える。2026-12-14 にフォルダの名前を shigoto-tsukue から hikidashi に変えた）。
- `npm install`・`npm ci`・`npm rebuild`・`npm run rebuild-pty` を Cowork から実行しない。node_modules には Mac 用の Electron・node-pty・Agent SDK の本体が入っていて、仮想マシンから入れ直すと Linux 用に置き換わり、アプリが起動しなくなる。部品の追加や更新は、Mac のターミナルか Codeタブで行う。
- Cowork から部品を足すときは、package.json と package-lock.json だけを直し、node_modules への導入はユーザーが Mac で `npm install` する。仮想マシンの npm は古く、`npm install --package-lock-only` を使うと lock の `libc` 欄が消えるので、lock は足す部分だけを手で書き足す。
- `npm start` は Cowork からはできない。型・試験・組み立てまで確かめ（Mac の node_modules は仮想マシンでは動かないので、作業用のコピーで確かめる）、起動しての確認はユーザーに頼むか Codeタブで行う。
- git は使える。ただし、その会話でこのフォルダの削除の許可を取ってから使う（git は作業中の一時ファイルを消すため、許可がないと `.git` に `.lock` ファイルが残り、以後の git が止まる）。
- コミットメッセージは日本語で、何を変えたかがわかる1行にする。
