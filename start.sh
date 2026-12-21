#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NO_BROWSER=0
for arg in "$@"; do
  case "$arg" in
    --no-browser) NO_BROWSER=1 ;;
    -h|--help) echo "用法: $0 [--no-browser]"; exit 0 ;;
    *) echo "未知参数: $arg" >&2; exit 2 ;;
  esac
done
bash "$ROOT/scripts/ensure-prerequisites.sh"
"$ROOT/scripts/local-services.sh" start
if [ "$NO_BROWSER" -eq 1 ]; then exit 0; fi
if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
  echo "未检测到图形桌面，跳过浏览器。首页: http://127.0.0.1:8000/"
  exit 0
fi
BROWSER="${PHOTOBOOTH_BROWSER:-}"
if [ -z "$BROWSER" ]; then
  for candidate in chromium chromium-browser google-chrome google-chrome-stable; do
    if command -v "$candidate" >/dev/null; then BROWSER="$(command -v "$candidate")"; break; fi
  done
fi
mkdir -p "$ROOT/tmp/kiosk-profile"
if [ -n "$BROWSER" ] && [ -x "$BROWSER" ]; then
  "$BROWSER" --kiosk --no-first-run --disable-infobars \
    "--user-data-dir=$ROOT/tmp/kiosk-profile" \
    "http://127.0.0.1:8000/" >/dev/null 2>&1 &
  echo $! > "$ROOT/var/run/kiosk-browser.pid"
else
  echo "未找到 Chromium/Chrome；请用浏览器打开 http://127.0.0.1:8000/"
fi
