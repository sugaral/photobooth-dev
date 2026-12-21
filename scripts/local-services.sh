#!/usr/bin/env bash
# Photobooth Linux service manager: PHP web gateway + AI worker.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_DIR="$ROOT/var/run"
LOG_DIR="$ROOT/var/log"
STATE_FILE="$RUN_DIR/local-services.json"
AI_PID_FILE="$RUN_DIR/ai.pid"
WEB_PID_FILE="$RUN_DIR/web.pid"
BROWSER_PID_FILE="$RUN_DIR/kiosk-browser.pid"
AI_PORT="${PHOTOBOOTH_AI_PORT:-8001}"
WEB_PORT="${PHOTOBOOTH_WEB_PORT:-8000}"
AI_URL="http://127.0.0.1:${AI_PORT}"
WEB_URL="http://127.0.0.1:${WEB_PORT}"
PHP_BIN="${PHOTOBOOTH_PHP:-}"
PYTHON_BIN="${PHOTOBOOTH_PYTHON:-}"

mkdir -p "$RUN_DIR" "$LOG_DIR" "$ROOT/tmp" "$ROOT/data/tmp"

log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*"; }
die() { log "错误: $*" >&2; exit 1; }

find_php() {
  if [ -n "$PHP_BIN" ] && [ -x "$PHP_BIN" ]; then printf '%s\n' "$PHP_BIN"; return; fi
  if [ -x "$ROOT/.runtime/php/php" ]; then printf '%s\n' "$ROOT/.runtime/php/php"; return; fi
  local candidate
  for candidate in php8.4 php8.3 php8.2 php8.1 php /usr/bin/php8.4 /usr/bin/php8.3 /usr/bin/php8.2 /usr/bin/php /usr/local/bin/php; do
    if command -v "$candidate" >/dev/null 2>&1; then command -v "$candidate"; return; fi
    if [ -x "$candidate" ]; then printf '%s\n' "$candidate"; return; fi
  done
  true
}

find_python() {
  if [ -n "$PYTHON_BIN" ] && [ -x "$PYTHON_BIN" ]; then printf '%s\n' "$PYTHON_BIN"; return; fi
  if [ -x "$ROOT/.venv-ai/bin/python" ]; then printf '%s\n' "$ROOT/.venv-ai/bin/python"; return; fi
  for candidate in python3 python3.13 python3.12 python3.11 python3.10 /usr/bin/python3; do
    if command -v "$candidate" >/dev/null 2>&1; then command -v "$candidate"; return; fi
  done
  true
}

PID=""
kill_tree() {
  local pid="$1"
  [ -n "$pid" ] || return 0
  kill -0 "$pid" 2>/dev/null || return 0
  # The service is started with setsid, so the PID is the process-group leader.
  kill -TERM -- "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 0.2
  done
  kill -KILL -- "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
}

read_pid() { [ -f "$1" ] && tr -dc '0-9' < "$1" || true; }

stop_services() {
  touch "$ROOT/admin_exit.flag" 2>/dev/null || true
  local ai web
  local browser
  ai="$(read_pid "$AI_PID_FILE")"
  web="$(read_pid "$WEB_PID_FILE")"
  browser="$(read_pid "$BROWSER_PID_FILE")"
  kill_tree "$browser"
  kill_tree "$web"
  kill_tree "$ai"
  # Fallback for a worker whose parent PID was lost.
  pkill -TERM -f -- "$ROOT/bin/php_gateway.py" 2>/dev/null || true
  pkill -TERM -f -- "$ROOT/bin/rembg_service.py" 2>/dev/null || true
  pkill -TERM -f -- "--user-data-dir=$ROOT/tmp/kiosk-profile" 2>/dev/null || true
  rm -f "$AI_PID_FILE" "$WEB_PID_FILE" "$BROWSER_PID_FILE" "$STATE_FILE" "$RUN_DIR/ai-port.txt" "$RUN_DIR/web-port.txt"
}

healthy() {
  curl -fsS --max-time 2 "$AI_URL/ready" 2>/dev/null | grep -Eq '"status"[[:space:]]*:[[:space:]]*"ok"' || return 1
  [ "$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 "$WEB_URL/" 2>/dev/null || true)" = "200" ]
}

start_services() {
  local php python
  php="$(find_php)"
  python="$(find_python)"
  [ -n "$php" ] && [ -x "$php" ] || die "未找到 PHP。请安装 PHP 8.0+，或设置 PHOTOBOOTH_PHP=/path/to/php"
  [ -n "$python" ] && [ -x "$python" ] || die "未找到 Python。请创建 .venv-ai，或设置 PHOTOBOOTH_PYTHON=/path/to/python"
  [ -f "$ROOT/bin/php_gateway.py" ] || die "缺少 bin/php_gateway.py"
  [ -f "$ROOT/bin/rembg_service.py" ] || die "缺少 bin/rembg_service.py"
  command -v curl >/dev/null || die "需要 curl 用于健康检查"

  rm -f "$ROOT/admin_exit.flag"
  if healthy; then
    log "Photobooth 服务已经正常运行，无需重复启动。"
    log "首页: $WEB_URL/  后台: $WEB_URL/admin/  AI: $AI_URL/ready"
    return 0
  fi
  stop_services
  rm -f "$ROOT/admin_exit.flag"
  for name in ai.stdout.log ai.stderr.log web.stdout.log web.stderr.log gateway.log; do
    if [ -f "$LOG_DIR/$name" ]; then mv -f "$LOG_DIR/$name" "$LOG_DIR/$name.previous"; fi
  done

  export PHOTOBOOTH_AI_PORT="$AI_PORT"
  export PHOTOBOOTH_AI_URL="$AI_URL"
  export PHOTOBOOTH_WEB_PORT="$WEB_PORT"
  export PHOTOBOOTH_MODELS_DIR="$ROOT/models"
  export PHOTOBOOTH_FACE_MODELS_DIR="$ROOT/models/faceswap"
  export PYTHONUNBUFFERED=1
  export PYTHONUTF8=1

  local runner=(env)
  command -v setsid >/dev/null && runner=(setsid env)
  log "启动 AI 引擎 (端口 $AI_PORT)..."
  "${runner[@]}" "$python" -u "$ROOT/bin/rembg_service.py" --port "$AI_PORT" \
    >"$LOG_DIR/ai.stdout.log" 2>"$LOG_DIR/ai.stderr.log" &
  local ai_pid=$!
  printf '%s\n' "$ai_pid" > "$AI_PID_FILE"

  log "启动 Web 网关 (端口 $WEB_PORT)..."
  "${runner[@]}" "$python" -u "$ROOT/bin/php_gateway.py" \
    --host 0.0.0.0 --port "$WEB_PORT" --workers 4 \
    --php "$php" --root "$ROOT" --router scripts/local-router.php \
    >"$LOG_DIR/web.stdout.log" 2>"$LOG_DIR/web.stderr.log" &
  local web_pid=$!
  printf '%s\n' "$web_pid" > "$WEB_PID_FILE"

  local ready=0
  for _ in $(seq 1 480); do
    if ! kill -0 "$ai_pid" 2>/dev/null; then
      log "AI 服务提前退出，日志：$LOG_DIR/ai.stderr.log"
      tail -n 30 "$LOG_DIR/ai.stderr.log" 2>/dev/null || true
      stop_services
      return 1
    fi
    if ! kill -0 "$web_pid" 2>/dev/null; then
      log "Web 服务提前退出，日志：$LOG_DIR/web.stderr.log"
      tail -n 30 "$LOG_DIR/web.stderr.log" 2>/dev/null || true
      stop_services
      return 1
    fi
    if healthy; then ready=1; break; fi
    sleep 0.5
  done
  if [ "$ready" -ne 1 ]; then
    log "服务启动超时，请查看 $LOG_DIR"
    tail -n 20 "$LOG_DIR/ai.stderr.log" "$LOG_DIR/web.stderr.log" 2>/dev/null || true
    stop_services
    return 1
  fi

  printf '%s\n' "$AI_PORT" > "$RUN_DIR/ai-port.txt"
  printf '%s\n' "$WEB_PORT" > "$RUN_DIR/web-port.txt"
  printf '{"AI":{"pid":%s},"Web":{"pid":%s}}\n' "$ai_pid" "$web_pid" > "$STATE_FILE"
  log "Photobooth 启动成功"
  log "首页: $WEB_URL/  后台: $WEB_URL/admin/  AI: $AI_URL/ready"
  log "停止: $ROOT/stop.sh   重启: $ROOT/restart.sh"
  log "若需手机访问，请在防火墙放行 TCP $WEB_PORT。"
}

status_services() {
  if healthy; then
    log "AI: 健康  $AI_URL/ready"
    log "Web: 正常  $WEB_URL/"
  else
    log "服务未就绪（可使用 $ROOT/start.sh）"
    return 1
  fi
}

case "${1:-start}" in
  start) start_services ;;
  stop) stop_services; log "已停止 Photobooth 服务。" ;;
  restart) stop_services; start_services ;;
  status) status_services ;;
  *) die "用法: $0 {start|stop|restart|status}" ;;
esac
