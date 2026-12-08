#!/bin/bash
# Firefox 最小加载 smoke：用 web-ext 把构建产物作为临时扩展安装到 headless Firefox。
# 这是 manifest/打包层之外唯一能证明「Firefox 真的能加载该扩展」的自动检查；
# Chromium 的完整 e2e 仍由 Playwright 覆盖。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SOURCE_DIR="${1:-$REPO_ROOT/dist/firefox-mv3}"
WEB_EXT_VERSION="10.9.0"

if [ ! -f "$SOURCE_DIR/manifest.json" ]; then
  echo "❌ 未找到 Firefox 构建产物: $SOURCE_DIR/manifest.json（先运行 npm run build:firefox）"
  exit 1
fi

find_firefox() {
  if [ -n "${FIREFOX_BIN:-}" ]; then
    printf '%s\n' "$FIREFOX_BIN"
    return 0
  fi
  if command -v firefox > /dev/null 2>&1; then
    command -v firefox
    return 0
  fi
  # CI 通过 playwright install firefox 安装的浏览器
  local candidate
  candidate="$(find "$HOME/.cache/ms-playwright" -path '*/firefox/firefox' -type f 2>/dev/null | sort | head -1)"
  if [ -n "$candidate" ]; then
    printf '%s\n' "$candidate"
    return 0
  fi
  return 1
}

if ! FIREFOX="$(find_firefox)"; then
  echo "❌ 未找到 Firefox 可执行文件；请安装 Firefox 或运行 npx playwright install firefox"
  exit 1
fi

LOG_FILE="$(mktemp)"
PID=""

cleanup() {
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID" 2>/dev/null || true
    wait "$PID" 2>/dev/null || true
  fi
  rm -f "$LOG_FILE"
}
trap cleanup EXIT

echo "Firefox smoke: $FIREFOX"
echo "Extension: $SOURCE_DIR"

npx --yes "web-ext@$WEB_EXT_VERSION" run \
  --source-dir "$SOURCE_DIR" \
  --firefox "$FIREFOX" \
  --no-reload \
  --no-input \
  --start-url about:blank \
  --arg=-headless > "$LOG_FILE" 2>&1 &
PID=$!

for _ in $(seq 1 90); do
  if grep -q "as a temporary add-on" "$LOG_FILE"; then
    echo "✅ Firefox 已把扩展作为临时 add-on 加载"
    # 加载成功后再确认 web-ext 没有报出 manifest/启动错误
    if grep -qiE '^Error|manifest.*(invalid|error)|extension.*failed' "$LOG_FILE"; then
      echo "❌ web-ext 输出包含错误:"
      cat "$LOG_FILE"
      exit 1
    fi
    exit 0
  fi
  if ! kill -0 "$PID" 2>/dev/null; then
    echo "❌ web-ext 在扩展加载前退出:"
    cat "$LOG_FILE"
    exit 1
  fi
  sleep 1
done

echo "❌ 等待 Firefox 加载扩展超时:"
cat "$LOG_FILE"
exit 1
