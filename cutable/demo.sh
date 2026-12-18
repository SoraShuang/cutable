#!/bin/bash
# 默认使用假素材。--pick 从首次选目录开始，--headless 只开测试接口。
set -eu
cd "$(dirname "$0")"
exe="$PWD/target/release/bundle/macos/cutable.app/Contents/MacOS/cutable"
if [ ! -x "$exe" ]; then ./build-app.sh; fi
unset DESK_ROOT DESK_DATA DESK_APP_DATA DESK_BIN
tmp=$(node tests/fixture.mjs)
printf '临时样例  %s\n' "$tmp"
export HOME="$tmp" TMPDIR="$tmp" DESK_BIN="$tmp" DESK_APP_DATA="$tmp/support"
export PORT=${PORT:-4682} DESK_GUARD_PORT=${DESK_GUARD_PORT:-4683}
case "${1:-}" in
  --pick)
    mkdir -p "$tmp/root/工作台"
    cp "$tmp/videos.json" "$tmp/root/工作台/"
    printf '请选择  %s/root\n' "$tmp"
    shift ;;
  *) export DESK_ROOT="$tmp/root" DESK_DATA="$tmp/videos.json" ;;
esac
exec "$exe" "$@"
