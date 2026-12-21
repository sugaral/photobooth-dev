#!/usr/bin/env bash
# Pull the Linux release branch and apply the update safely.
set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BRANCH="${1:-261221}"
LOG_DIR="$ROOT/var/log"
BACKUP_DIR="$ROOT/var/backups"
RUN_DIR="$ROOT/var/run"
STATUS_FILE="$RUN_DIR/update-status.json"
LOG_FILE="$LOG_DIR/update.log"
PHP_BIN="${PHOTOBOOTH_PHP:-}"
mkdir -p "$LOG_DIR" "$BACKUP_DIR" "$RUN_DIR"

if [ -z "$PHP_BIN" ] || [ ! -x "$PHP_BIN" ]; then
  if [ -x "$ROOT/.runtime/php/php" ]; then
    PHP_BIN="$ROOT/.runtime/php/php"
  else
    for candidate in php8.4 php8.3 php8.2 php8.1 php /usr/bin/php8.4 /usr/bin/php8.3 /usr/bin/php8.2 /usr/bin/php /usr/local/bin/php; do
      if command -v "$candidate" >/dev/null 2>&1; then PHP_BIN="$(command -v "$candidate")"; break; fi
      if [ -x "$candidate" ]; then PHP_BIN="$candidate"; break; fi
    done
  fi
fi

log() { printf '[%s] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" | tee -a "$LOG_FILE"; }
write_status() {
  local status="$1" message="$2" commit="${3:-}"
  if [ -n "$PHP_BIN" ] && [ -x "$PHP_BIN" ]; then
    "$PHP_BIN" -r '
      $file=$argv[1]; $data=["status"=>$argv[2],"message"=>$argv[3],"branch"=>$argv[4],"commit"=>$argv[5],"updated_at"=>date("c")];
      file_put_contents($file, json_encode($data, JSON_UNESCAPED_UNICODE|JSON_PRETTY_PRINT));
    ' "$STATUS_FILE" "$status" "$message" "$BRANCH" "$commit"
  else
    printf '{"status":"%s","message":"%s","branch":"%s","commit":"%s","updated_at":"%s"}\n' \
      "$status" "$message" "$BRANCH" "$commit" "$(date -Iseconds)" > "$STATUS_FILE"
  fi
}
fail() { log "更新失败：$*"; write_status error "$*"; exit 1; }

[ -f "$ROOT/.git" ] || [ -d "$ROOT/.git" ] || fail "当前目录不是 git 仓库，无法自动更新。"
command -v git >/dev/null || fail "未找到 git。"

CONFIG="$ROOT/config/my.config.inc.php"
CONFIG_BACKUP="$BACKUP_DIR/my.config.$(date +%Y%m%d-%H%M%S).inc.php"
[ -f "$CONFIG" ] && cp -f "$CONFIG" "$CONFIG_BACKUP"

log "开始检查 GitHub 分支 origin/$BRANCH"
git -C "$ROOT" -c http.version=HTTP/1.1 fetch origin "$BRANCH" --prune 2>&1 | tee -a "$LOG_FILE" \
  || fail "无法连接 GitHub，请检查网络或代理后重试。"
REMOTE="$(git -C "$ROOT" rev-parse FETCH_HEAD 2>/dev/null || true)"
LOCAL="$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)"
[ -n "$REMOTE" ] || fail "无法读取远端分支 origin/$BRANCH。"
[ "$REMOTE" = "$LOCAL" ] && { log "已经是最新版本：$LOCAL"; write_status latest "当前已经是最新版本。" "$LOCAL"; exit 0; }

log "发现新版本：$LOCAL -> $REMOTE"
git -C "$ROOT" merge --ff-only FETCH_HEAD 2>&1 | tee -a "$LOG_FILE" \
  || fail "无法快进更新，请先提交或清理本地修改。"
NEW="$(git -C "$ROOT" rev-parse HEAD)"

if command -v composer >/dev/null; then
  log "执行 Composer 依赖更新"
  (cd "$ROOT" && composer install --no-dev --no-interaction --prefer-dist --no-scripts) 2>&1 | tee -a "$LOG_FILE" \
    || fail "Composer 依赖安装失败。"
else
  log "未发现 Composer，跳过 PHP 依赖安装"
fi
if [ ! -f "$CONFIG" ] && [ -f "$CONFIG_BACKUP" ]; then cp -f "$CONFIG_BACKUP" "$CONFIG"; log "已恢复本地配置"; fi
log "更新完成：$NEW"
write_status success "更新成功。" "$NEW"
