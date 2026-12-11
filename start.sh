#!/bin/zsh
# 启动文件转换器（后台运行，不占终端），然后打开浏览器
DIR="$(cd "$(dirname "$0")" && pwd)"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
if ! curl -s -m 2 -o /dev/null http://localhost:5178/api/capabilities; then
  cd "$DIR" && nohup node server.js > "$DIR/server.log" 2>&1 &
  for i in {1..40}; do curl -s -m 1 -o /dev/null http://localhost:5178/api/capabilities && break; sleep 0.25; done
fi
open http://localhost:5178
