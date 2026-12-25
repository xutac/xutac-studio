#!/bin/bash
# 开机自启（可选，仅 macOS）：npm run autostart -- on | off | restart | status
set -e
LABEL="com.xutac-studio.workbench"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/xutac-studio.log"
REPO="$(cd "$(dirname "$0")/.." && pwd)"
DOMAIN="gui/$(id -u)"

write_plist() { # $1 = 写到哪里
  local node ff
  node="$(command -v node)" || { echo "找不到 node"; exit 1; }
  ff="$(command -v ffmpeg)" || { echo "找不到 ffmpeg"; exit 1; }
  rm -f "$1"
  plutil -create xml1 "$1"
  plutil -insert Label -string "$LABEL" "$1"
  plutil -insert ProgramArguments -array "$1"
  plutil -insert ProgramArguments.0 -string "$node" "$1"
  plutil -insert ProgramArguments.1 -string "$REPO/node_modules/tsx/dist/cli.mjs" "$1"
  plutil -insert ProgramArguments.2 -string "$REPO/server/main.ts" "$1"
  plutil -insert WorkingDirectory -string "$REPO" "$1"
  plutil -insert EnvironmentVariables -dictionary "$1"
  plutil -insert EnvironmentVariables.PATH -string "$(dirname "$node"):$(dirname "$ff"):/usr/bin:/bin:/usr/sbin:/sbin" "$1"
  [ -n "$PORT" ] && plutil -insert EnvironmentVariables.PORT -string "$PORT" "$1"
  [ -n "$JIANJI_WORKSPACE" ] && plutil -insert EnvironmentVariables.JIANJI_WORKSPACE -string "$JIANJI_WORKSPACE" "$1"
  plutil -insert RunAtLoad -bool true "$1"
  plutil -insert KeepAlive -bool true "$1"
  plutil -insert ThrottleInterval -integer 10 "$1"
  plutil -insert StandardOutPath -string "$LOG" "$1"
  plutil -insert StandardErrorPath -string "$LOG" "$1"
}

old() { # 读上次设置里的环境变量，没有就输出空
  local v
  if v="$(plutil -extract "EnvironmentVariables.$1" raw "$PLIST" 2>/dev/null)"; then echo "$v"; fi
}

case "$1" in
  on)
    # 没指定端口和数据目录时，沿用上次的设置
    if [ -f "$PLIST" ]; then
      PORT="${PORT:-$(old PORT)}"
      JIANJI_WORKSPACE="${JIANJI_WORKSPACE:-$(old JIANJI_WORKSPACE)}"
    fi
    [ -f "$REPO/node_modules/tsx/dist/cli.mjs" ] || { echo "请先运行 npm ci"; exit 1; }
    mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    write_plist "$PLIST"
    # 旧的还没完全退出时会失败，等一下再试
    for i in 1 2 3 4 5; do
      launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null && break
      [ "$i" = 5 ] && { echo "没能开启，可以先用 npm run dev 手动启动"; exit 1; }
      sleep 1
    done
    URL="http://127.0.0.1:${PORT:-5173}"
    for _ in $(seq 20); do
      sleep 1
      if launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -q 'state = running' && curl -sf -o /dev/null "$URL/api/library"; then
        echo "已开启，以后登录后自动启动。打开 $URL ，日志 $LOG"
        exit 0
      fi
    done
    echo "已设置，但 20 秒内没能打开 $URL 。看日志最后几行：$LOG"
    exit 1
    ;;
  off)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "已关闭开机自启"
    ;;
  restart) launchctl kickstart -k "$DOMAIN/$LABEL" && echo "已重启" ;;
  status) launchctl print "$DOMAIN/$LABEL" 2>/dev/null | awk '/^\t(state|pid) =/ { print; ok = 1 } END { if (!ok) print "没有开启" }' ;;
  print) write_plist "$2" ;; # 只生成文件看看，不加载
  *) echo "用法：npm run autostart -- on | off | restart | status"; exit 1 ;;
esac
