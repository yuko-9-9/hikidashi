#!/bin/bash
# Hikidashi を、ダブルクリックで開ける Mac のアプリ（Hikidashi.app）にする。
# できるアプリは、このフォルダのコードを組み立てたもの（out/）を読む。コードを直したあとは、開き直すと組み立て直して反映される。
# 作り直しが要るのは、このフォルダを移したとき・Electron の版を上げたとき・アイコンを変えたときだけ。
# 使い方：このフォルダで  npm run app
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APPS="$HOME/Applications"
APP="$APPS/Hikidashi.app"
SRC="$ROOT/node_modules/electron/dist/Electron.app"
ICON="$ROOT/build/icon.png"
LINK="$HOME/Desktop/Hikidashi"
# 前の名前（しごと机）で作ったアプリと、デスクトップの入口（2026-12-14 に名前を Hikidashi に変えた。見つかれば片づける）
OLD_APP="$APPS/しごと机.app"
OLD_LINK="$HOME/Desktop/しごと机"
PB=/usr/libexec/PlistBuddy
LSREG=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

if [ "$(uname)" != "Darwin" ]; then echo "Mac のターミナルで実行してください。"; exit 1; fi
if [ ! -d "$SRC" ]; then echo "Electron が見つかりません。先にこのフォルダで npm install を実行してください。"; exit 1; fi
if [ ! -f "$ICON" ]; then echo "アイコン（build/icon.png）が見つかりません。"; exit 1; fi
if [ ! -f "$ROOT/node_modules/electron-vite/bin/electron-vite.js" ]; then echo "組み立ての部品が見つかりません。先にこのフォルダで npm install を実行してください。"; exit 1; fi
if [ -d "$OLD_APP" ] && pgrep -f "$OLD_APP/Contents/MacOS/" >/dev/null 2>&1; then
  echo "前の名前のアプリ（しごと机.app）が開いています。終了（⌘Q）してから、もう一度実行してください。"; exit 1
fi
if pgrep -f "$APP/Contents/MacOS/" >/dev/null 2>&1; then
  echo "Hikidashi.app が開いています。終了（⌘Q）してから、もう一度実行してください。"; exit 1
fi

echo "Hikidashi を組み立てています…"
(cd "$ROOT" && npm run build --silent)
echo "Hikidashi.app を作っています…"
mkdir -p "$APPS"
rm -rf "$APP"
ditto "$SRC" "$APP"

# 中身：このフォルダの out/main/index.js（組み立てたもの）を読むだけの起動役を入れる
RES="$APP/Contents/Resources"
rm -f "$RES/default_app.asar"
mkdir -p "$RES/app"
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT/package.json")"
node -e 'process.stdout.write(JSON.stringify({ root: process.argv[1] }))' "$ROOT" > "$RES/app/root.json"

cat > "$RES/app/package.json" <<EOF
{
  "name": "hikidashi",
  "productName": "Hikidashi",
  "version": "$VERSION",
  "private": true,
  "main": "index.js"
}
EOF

cat > "$RES/app/index.js" <<'EOF'
'use strict';
// Hikidashi の起動役（tools/make-app.sh が作ったもの）。コードは root.json のフォルダのものをそのまま使う。
// 組み立てたもの（out/）が無いか、src・package.json より古いときは、先に組み立て直してから開く。
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { root } = require('./root.json');
const main = path.join(root, 'out', 'main', 'index.js');
const cli = path.join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');

function newest(p) {
  let t = 0;
  try {
    const st = fs.statSync(p);
    if (!st.isDirectory()) return st.mtimeMs;
    for (const name of fs.readdirSync(p)) if (!name.startsWith('.')) t = Math.max(t, newest(path.join(p, name)));
  } catch { /* 無いものは数えない */ }
  return t;
}
function stale() {
  if (!fs.existsSync(main)) return true;
  const built = fs.statSync(main).mtimeMs;
  return newest(path.join(root, 'src')) > built || newest(path.join(root, 'package.json')) > built;
}
function fail(message) {
  const { app, dialog } = require('electron');
  app.whenReady().then(() => { dialog.showErrorBox('Hikidashi', message); app.quit(); });
}

if (!fs.existsSync(path.join(root, 'package.json'))) {
  fail(`Hikidashi のフォルダが見つかりません：${root}\nフォルダを移したときは、移した先で npm run app をもう一度実行してください。`);
} else {
  let built = true;
  if (stale()) {
    try {
      execFileSync(process.execPath, [cli, 'build'], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'ignore', timeout: 5 * 60000 });
    } catch { built = false; }
  }
  if (!fs.existsSync(main)) {
    fail(`Hikidashi を組み立てられませんでした。ターミナルで ${root} に移って npm install と npm run build を実行してから、もう一度開いてください。`);
  } else {
    process.env.SHIGOTO_LAUNCHER = '1';
    process.env.SHIGOTO_ROOT = root;
    if (!built) process.env.SHIGOTO_BUILD_FAILED = '1'; // 前に組み立てたもので開く（画面にお知らせを出す）
    require(main);
  }
}
EOF

# 名前・アイコン・識別子（Dock やメニューに「Hikidashi」と出す）
PLIST="$APP/Contents/Info.plist"
setp() { "$PB" -c "Set :$1 $2" "$PLIST" 2>/dev/null || "$PB" -c "Add :$1 string $2" "$PLIST"; }
setp CFBundleName "Hikidashi"
setp CFBundleDisplayName "Hikidashi"
# 識別子は前の名前のときのまま（変えると、Mac の「メモ」を読む許可を聞き直されるため）
setp CFBundleIdentifier "jp.local.shigoto-tsukue"
setp CFBundleIconFile "hikidashi.icns"
setp CFBundleShortVersionString "$VERSION"
# Mac の「メモ」を osascript で読むときに、macOS が許可を聞くための説明（無いと聞かずに断られる）
setp NSAppleEventsUsageDescription "Hikidashi が「メモ」の一覧と中身を読み、新しいメモを作るために使います。"

TMP="$(mktemp -d)"
ICONSET="$TMP/hikidashi.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$ICON" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$ICON" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$RES/hikidashi.icns"
rm -rf "$TMP"

# 中身を変えたので、この Mac 用に署名し直す（Apple の署名ではないが、自分の Mac で開くにはこれで足りる）
xattr -cr "$APP" 2>/dev/null || true
codesign --force --deep --sign - "$APP"

# Finder・Dock に新しいアイコンを覚えさせる
if [ -x "$LSREG" ]; then "$LSREG" -f "$APP" >/dev/null 2>&1 || true; fi
touch "$APP"

# 前の名前のアプリと入口を片づける（記録・設定・ログインは、Hikidashi がそのまま引き継ぐ）
if [ -d "$OLD_APP" ] && [ -f "$OLD_APP/Contents/Resources/app/root.json" ]; then
  if [ -x "$LSREG" ]; then "$LSREG" -u "$OLD_APP" >/dev/null 2>&1 || true; fi
  rm -rf "$OLD_APP"
  echo "前の名前のアプリ（しごと机.app）を片づけました。Dock に入れていたときは、Dock の古いアイコンを外して、Hikidashi を入れ直してください。"
fi
if [ -L "$OLD_LINK" ]; then rm -f "$OLD_LINK"; fi

# デスクトップにアイコン（Hikidashi.app への入口）を置く
if [ -e "$LINK" ] && [ ! -L "$LINK" ]; then
  echo "デスクトップに「Hikidashi」という名前のものがすでにあるので、アイコンは置きませんでした。"
else
  ln -sfn "$APP" "$LINK"
fi

echo ""
echo "できました：$APP"
echo "・デスクトップの「Hikidashi」をダブルクリックすると開きます（Dock に入れるときは、開いている間に Dock のアイコンを右クリック→オプション→Dock に追加）"
echo "・終了は ⌘Q。コードが変わったときは、画面の「開き直して最新にする」かメニューの同じ項目で反映されます"
echo "・初めて開いたとき、キーチェーンの確認が出たら、Mac のパスワードを入れて「常に許可」を押してください"
