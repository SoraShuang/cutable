#!/bin/sh
# 平时用不到。想升级 CodeMirror，或者 editor.js 要多用它一个功能时：改 entry.js 或下面的版本号，再跑 sh vendor/build.sh（要联网和 npm）
set -e
here=$(cd "$(dirname "$0")" && pwd); dir=$(mktemp -d); cp "$here/entry.js" "$dir"; cd "$dir"
echo '{"private":true,"type":"module"}' > package.json
npm install --silent --save-exact @codemirror/commands@6.11.2 @codemirror/language@6.13.1 @codemirror/state@6.7.6 @codemirror/streamparser@6.0.0 @codemirror/view@6.44.3 @lezer/common@1.5.7 @lezer/highlight@1.2.5 @lezer/lr@1.4.14 @marijn/find-cluster-break@1.0.4 crelt@1.0.7 style-mod@4.1.5 w3c-keyname@2.2.8 esbuild@0.28.2
npx esbuild entry.js --bundle --minify --format=esm --target=chrome120 --legal-comments=none --outfile="$here/codemirror.js"
