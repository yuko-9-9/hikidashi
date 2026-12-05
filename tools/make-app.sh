#!/bin/bash
# しごと机を、ダブルクリックで開ける Mac のアプリ（しごと机.app）にする。
# できるアプリは、このフォルダのコードをそのまま読むので、コードを直したあとは開き直すだけで反映される。
# 作り直しが要るのは、このフォルダを移したとき・Electron の版を上げたとき・アイコンを変えたときだけ。
# 使い方：このフォルダで  npm run app
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APPS="$HOME/Applications"
APP="$APPS/しごと机.app"
SRC="$ROOT/node_modules/electron/dist/Electron.app"
ICON="$ROOT/build/icon.png"
LINK="$HOME/Desktop/しごと机"
PB=/usr/libexec/PlistBuddy
LSREG=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

if [ "$(uname)" != "Darwin" ]; then echo "Mac のターミナルで実行してください。"; exit 1; fi
if [ ! -d "$SRC" ]; then echo "Electron が見つかりません。先にこのフォルダで npm install を実行してください。"; exit 1; fi
if [ ! -f "$ICON" ]; then echo "アイコン（build/icon.png）が見つかりません。"; exit 1; fi
if pgrep -f "$APP/Contents/MacOS/" >/dev/null 2>&1; then
  echo "しごと机.app が開いています。終了（⌘Q）してから、もう一度実行してください。"; exit 1
fi

echo "しごと机.app を作っています…"
mkdir -p "$APPS"
rm -rf "$APP"
ditto "$SRC" "$APP"

# 中身：このフォルダの src/main.js を読むだけの起動役を入れる
RES="$APP/Contents/Resources"
rm -f "$RES/default_app.asar"
mkdir -p "$RES/app"
ROOT_JSON="$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$ROOT")"
VERSION="$(node -p 'require(process.argv[1]).version' "$ROOT/package.json")"

cat > "$RES/app/package.json" <<EOF
{
  "name": "shigoto-tsukue",
  "productName": "しごと机",
  "version": "$VERSION",
  "private": true,
  "main": "index.js"
}
EOF

cat > "$RES/app/index.js" <<EOF
'use strict';
// しごと机の起動役（tools/make-app.sh が作ったもの）。コードは次のフォルダのものをそのまま使う。
const fs = require('fs');
const path = require('path');
const root = $ROOT_JSON;
const main = path.join(root, 'src', 'main.js');
if (fs.existsSync(main)) {
  process.env.SHIGOTO_LAUNCHER = '1';
  require(main);
} else {
  const { app, dialog } = require('electron');
  app.whenReady().then(() => {
    dialog.showErrorBox('しごと机', 'しごと机のフォルダが見つかりません：' + root + '\\nフォルダを移したときは、移した先で npm run app をもう一度実行してください。');
    app.quit();
  });
}
EOF

# 名前・アイコン・識別子（Dock やメニューに「しごと机」と出す）
PLIST="$APP/Contents/Info.plist"
setp() { "$PB" -c "Set :$1 $2" "$PLIST" 2>/dev/null || "$PB" -c "Add :$1 string $2" "$PLIST"; }
setp CFBundleName "しごと机"
setp CFBundleDisplayName "しごと机"
setp CFBundleIdentifier "jp.local.shigoto-tsukue"
setp CFBundleIconFile "shigoto.icns"
setp CFBundleShortVersionString "$VERSION"

TMP="$(mktemp -d)"
ICONSET="$TMP/shigoto.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$ICON" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s * 2)) $((s * 2)) "$ICON" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$RES/shigoto.icns"
rm -rf "$TMP"

# 中身を変えたので、この Mac 用に署名し直す（Apple の署名ではないが、自分の Mac で開くにはこれで足りる）
xattr -cr "$APP" 2>/dev/null || true
codesign --force --deep --sign - "$APP"

# Finder・Dock に新しいアイコンを覚えさせる
if [ -x "$LSREG" ]; then "$LSREG" -f "$APP" >/dev/null 2>&1 || true; fi
touch "$APP"

# デスクトップにアイコン（しごと机.app への入口）を置く
if [ -e "$LINK" ] && [ ! -L "$LINK" ]; then
  echo "デスクトップに「しごと机」という名前のものがすでにあるので、アイコンは置きませんでした。"
else
  ln -sfn "$APP" "$LINK"
fi

echo ""
echo "できました：$APP"
echo "・デスクトップの「しごと机」をダブルクリックすると開きます（Dock に入れるときは、開いている間に Dock のアイコンを右クリック→オプション→Dock に追加）"
echo "・終了は ⌘Q。コードが変わったときは、画面の「開き直して最新にする」かメニューの同じ項目で反映されます"
echo "・初めて開いたとき、キーチェーンの確認が出たら、Mac のパスワードを入れて「常に許可」を押してください"
