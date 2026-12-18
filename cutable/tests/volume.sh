#!/bin/bash
# 专门用一个空的、不会自动打开访达的临时 APFS 卷测试跨卷复制。
set -eu
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
tmp=$(mktemp -d /private/tmp/cutable-volume.XXXXXX)
mkdir "$tmp/mount"
hdiutil create -quiet -size 128m -type SPARSE -fs APFS -volname CuTableTest "$tmp/copy"
hdiutil attach -nobrowse -noautoopen -mountpoint "$tmp/mount" "$tmp/copy.sparseimage"
cleanup() {
  if hdiutil detach "$tmp/mount"; then
    rm "$tmp/copy.sparseimage"
    rmdir "$tmp/mount" "$tmp"
  else
    echo "测试卷未卸载，保留 $tmp" >&2
  fi
}
trap cleanup EXIT
CUTABLE_TEST_VOLUME="$tmp/mount" cargo test --locked --release mounted_volume -- --ignored --nocapture
