#!/bin/bash
# 页面、图标由 Cargo 构建时嵌入。这里只生成本机 .app，不做安装、签名或公证。
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_TARGET_DIR="$PWD/target"
cargo build --locked --release
app="$CARGO_TARGET_DIR/release/bundle/macos/cutable.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
plutil -lint Info.plist
cp Info.plist "$app/Contents/"
cp target/release/cutable "$app/Contents/MacOS/cutable.new"
mv -f "$app/Contents/MacOS/cutable.new" "$app/Contents/MacOS/cutable"
cp ../logo/cutable-icon/icon.icns "$app/Contents/Resources/"
du -sh "$app"
