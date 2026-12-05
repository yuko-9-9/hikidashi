# しごと机：Claude 向けの作業メモ

このフォルダで作業する Claude（Cowork・Claude Code・アプリ内の Claude 欄）向けの決まりごと。人向けの説明は README.md。

## アプリの概要

- Electron 45.3.0 製の自分用 Mac アプリ。左に今日の予定（Googleカレンダー）・Chatwork の未読と自分のタスク・Notion の担当タスク、右に Claude 欄と Muse Code（会話の表示と端末）を並べる。
- Claude 欄と「Claude経由」のデータ取得は、Claude Agent SDK（0.3.322）を、この Mac でログインした Claude アカウントで動かす。API キーは使わない（第三者の製品で claude.ai ログインを提供するのは不可。自分の Mac で自分のログインの Claude Code を動かすのは可）。
- Claude のアカウントは複数登録でき、アカウントごとに `CLAUDE_CONFIG_DIR` を分けて右上で切り替える。アカウントには種類（`kind`：`work` 会社＝濃いオレンジ `#C2410C`／`personal` 個人＝紫苑色 `#867BA9`）があり、画面は `body[data-acct]` と CSS の `--acct` 系の変数で色を変える。塗りのボタンの白文字は、読みやすい濃さの `--*-strong` を使う。
- Notion の設定（担当者・タスクリスト・列の名前）はアカウントごと（`settings.json` の `byProfile`）。`store.get()`・`publicSettings()` が、選んでいるアカウントの分を `notionUserId` などの名前で上に重ねて返すので、読む側はアカウントを意識しなくてよい。左の欄の Claude 経由の結果も、アカウントを含む key ごとに覚える。

## ファイル

| 場所 | 中身 |
|---|---|
| `src/main.js` | 起動と、画面とのやりとりの窓口（ipcMain） |
| `src/preload.js` | 画面に渡す機能を絞って公開する窓口（`window.desk`） |
| `src/store.js` | 設定の保存。トークン類は safeStorage（キーチェーン）で暗号化 |
| `src/data.js` | トークンで各サービスを直接読む部分 |
| `src/claude.js` | Claude 欄と、claude.ai のコネクタ経由で左の欄を読む部分 |
| `src/terms.js` | Muse Code とログイン用の端末（node-pty） |
| `src/appinfo.js` | しごと机そのものの情報（今のコミット・足りない部品）、コードの変更の見張り（「開き直して最新にする」のお知らせ）、デスクトップのアイコンから開いたときの PATH |
| `tools/make-app.sh` | `npm run app`。`node_modules/electron/dist/Electron.app` を写して `~/Applications/しごと机.app` を作る（中身はこのフォルダの `src/main.js` を読む起動役だけ。名前・アイコン・識別子を変えて自分用に署名）。デスクトップに入口を置く |
| `build/icon.png`・`icon.svg` | アプリのアイコン（1024px。元は svg） |
| `src/claude-sessions.mjs` | Claude Code の会話の記録（Codeタブ・ターミナルで話したもの）を Agent SDK の `listSessions`・`getSessionMessages` で読む係。アカウントの `CLAUDE_CONFIG_DIR` を付けて、毎回べつのプロセス（`ELECTRON_RUN_AS_NODE`）で動かす（SDK が設定の場所を覚えてしまうため）。読むだけ |
| `src/history.js` | 会話の記録（Claude 欄と Muse Code）。userData/conversations に会話ごとの JSON と index.json。続きに使う session id も持つ |
| `src/muse.js` | Muse Code の会話の表示。`@muse-code/sdk`（1.4.25、ESM なので `import()` で読む）で `muse serve` を動かし、発言・ツール・許可・質問を画面に送る |
| `renderer/` | 画面（index.html・style.css・app.js） |
| `test/` | `npm test` の試験（ネットにも Claude にもつながない） |

## 守ること

- 左の欄は、トークン類（.ics のURL・Chatwork の API トークン・Notion の連携トークン）があれば `src/data.js` で直接、なければ `src/claude.js` で claude.ai のコネクタ経由で読む。
- コネクタ経由で Claude に使わせるのは読み取りツールだけ（`list_events`・`list_rooms`・`list_my_tasks`・`notion-query-data-sources`、設定画面では `notion-search`・`notion-fetch`）。入力はアプリが決めたものに差し替える（`leftCanonical`）。書き込みのツールと Bash などの組み込みツールは断る。この方針は変えない。
- Notion のコネクタは会社の共有アカウントでつながっているので「me」では絞れない。担当者は設定のユーザーIDで絞る。
- コネクタ経由は利用枠を使うので、自動更新は30分ごと、モデルは haiku（決まった形の返事がなければ既定のモデルで1回だけ取り直す）、3分で打ち切る。
- トークンや URL を平文でファイルやログに書き出さない。
- 画面に出すリンクは `https://` のものだけ。外から来た文字列は `textContent` で入れ、`innerHTML` には入れない。
- Claude 欄では、読む以外の操作（ファイルの変更・コマンドの実行）は毎回許可を聞く。
- 会話の一覧の外の会話：Claude は `cc:<sessionId>`、Muse Code は `ms:<sessionId>`。開くだけでは記録に写さず、続きを送ったときに写す。元の記録（Claude Code・Muse Code 側）は書き換えない。
- Muse Code の会話でも、許可の確認（`onApproval`）は自動で答えず、画面のボタンで選んでもらう。選択肢は Muse Code が出したもの（`availableChoices`）だけを使う。
- 使用状況：Claude は Agent SDK の `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`（実験的。名前や形が変わったら `src/claude.js` の `usage` を直す）を、何も送らない入力（空の async generator）で起動して呼ぶ。モデルは呼ばない。Muse Code は `client.readUsage()` と `usage/changed` の通知。
- `@muse-code/sdk` は Muse Code 本体と同じ版どうしで使う前提。上げるときは package.json と `src/muse.js` の `SDK_VERSION` を一緒に直す。
- 画面の文言は日本語で、丁寧だけど堅苦しくない口調。エラーは、何が起きたかと直し方を書く。
- `node_modules/electron/dist` の Electron 本体は手で入れたもの。消さない。

## Obsidian のノート

- しごと机のまとめは、Mac の `書類/Obsidian Vault/しごと机/`（`/Users/yukonarumi/Documents/Obsidian Vault/しごと机/`）にある。入口は「しごと机」、続きをやるときは「しごと机 引き継ぎ（新しいチャット用）」を最初に読む。
- 機能を足したり決まりを変えたりしたら、その会話のうちに「しごと机 仕様と経緯」（機能ごとの作り・経緯）、「しごと机 決めたこと」、「しごと机 これから」、入口の「しごと机」の今の状態を直す。そのフォルダの許可はチャットごとにもらう。
- 画面の画像は `しごと机/画像/` に置き、ノートからは `![[画像の名前.png]]` で入れる。

## 起動・更新のしくみ

- `しごと机.app`（`npm run app`）は、このフォルダのコードをそのまま読む。コードを直したら、画面の「開き直して最新にする」（`app.relaunch()`）で反映される。作り直しは不要。
- `src/` と `renderer/` と `package.json` を見張っていて、変わると画面の上にお知らせが出る。Cowork からファイルを書き換えたときも出る。部品が足りないとき（package.json にあって node_modules に無い）は、開き直さずに `npm install` を案内する。
- しごと机は1つだけ開く（`requestSingleInstanceLock`）。`.app` と `npm start` は同じ設定・記録（`~/Library/Application Support/しごと机`）を使う。
- メニューは `src/main.js` の `buildMenu`。編集メニュー（コピー・貼り付け）を消さない（消すと ⌘C・⌘V が効かなくなる）。

## 確かめ方

- `npm test` と、変更したファイルの `node --check`。
- 起動の確認は `npm start`（Mac のターミナル、または Codeタブ）。

## Cowork で作業するときの注意

- Cowork のコマンドは、Mac とは別の Linux の仮想マシンの中で動く（このフォルダは `$HOME/mnt/shigoto-tsukue` に見える）。
- `npm install`・`npm ci`・`npm rebuild`・`npm run rebuild-pty` を Cowork から実行しない。node_modules には Mac 用の Electron・node-pty・Agent SDK の本体が入っていて、仮想マシンから入れ直すと Linux 用に置き換わり、アプリが起動しなくなる。部品の追加や更新は、Mac のターミナルか Codeタブで行う。
- Cowork から部品を足すときは、package.json と package-lock.json だけを直し、node_modules への導入はユーザーが Mac で `npm install` する。仮想マシンの npm は古く、`npm install --package-lock-only` を使うと lock の `libc` 欄が消えるので、lock は足す部分だけを手で書き足す。
- `npm start` は Cowork からはできない。`npm test` と `node --check` まで確かめ、起動しての確認はユーザーに頼むか Codeタブで行う。
- git は使える。ただし、その会話でこのフォルダの削除の許可を取ってから使う（git は作業中の一時ファイルを消すため、許可がないと `.git` に `.lock` ファイルが残り、以後の git が止まる）。
- コミットメッセージは日本語で、何を変えたかがわかる1行にする。
