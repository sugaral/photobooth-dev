#!/usr/bin/env bash
# Photobooth Linux one-shot deployer.
# Usage: sudo bash deploy.sh [--dir /opt/photobooth] [--skip-models] [--skip-packages] [--no-start]
set -Eeuo pipefail

REPO_URL="${PHOTOBOOTH_REPO_URL:-https://github.com/sugaral/photobooth-dev.git}"
BRANCH="${PHOTOBOOTH_BRANCH:-261221}"
APP_DIR="${PHOTOBOOTH_DIR:-/opt/photobooth}"
SKIP_PACKAGES=0
SKIP_MODELS=0
NO_START=0
CPU_MODE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --dir) APP_DIR="$2"; shift 2 ;;
    --branch) BRANCH="$2"; shift 2 ;;
    --repo) REPO_URL="$2"; shift 2 ;;
    --skip-packages) SKIP_PACKAGES=1; shift ;;
    --skip-models) SKIP_MODELS=1; shift ;;
    --no-start) NO_START=1; shift ;;
    --cpu) CPU_MODE=1; shift ;;
    -h|--help)
      echo "用法: sudo bash $0 [--dir /opt/photobooth] [--branch 261221] [--skip-packages] [--skip-models] [--no-start] [--cpu]"
      exit 0 ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

log() { printf '\n[%s] %s\n' "$(date '+%H:%M:%S')" "$*"; }
die() { log "错误: $*" >&2; exit 1; }
find_php() {
  local candidate
  for candidate in php8.4 php8.3 php8.2 php8.1 php /usr/bin/php8.4 /usr/bin/php8.3 /usr/bin/php8.2 /usr/bin/php /usr/local/bin/php; do
    if command -v "$candidate" >/dev/null 2>&1; then command -v "$candidate"; return 0; fi
    if [ -x "$candidate" ]; then printf '%s\n' "$candidate"; return 0; fi
  done
  return 1
}
find_python() {
  local candidate
  for candidate in python3.13 python3.12 python3.11 python3.10 python3 /usr/bin/python3; do
    if command -v "$candidate" >/dev/null 2>&1; then command -v "$candidate"; return 0; fi
    if [ -x "$candidate" ]; then printf '%s\n' "$candidate"; return 0; fi
  done
  return 1
}
as_root() { if [ "$(id -u)" -eq 0 ]; then "$@"; elif command -v sudo >/dev/null; then sudo "$@"; else die "需要 root 权限，请用 sudo 运行。"; fi; }

[ "$(uname -s)" = "Linux" ] || die "此脚本只支持 Linux。"

# Determine whether this script is already inside the project.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ -f "$SCRIPT_DIR/start.sh" ] && [ -d "$SCRIPT_DIR/bin" ]; then
  SOURCE_DIR="$SCRIPT_DIR"
else
  SOURCE_DIR=""
fi
if [ -n "$SOURCE_DIR" ] && [ "$APP_DIR" = "/opt/photobooth" ]; then
  APP_DIR="$SOURCE_DIR"
fi

# 1. OS packages
if [ "$SKIP_PACKAGES" -eq 0 ]; then
  if [ -r /etc/os-release ]; then . /etc/os-release; fi
  OS_ID="${ID:-}"; OS_LIKE="${ID_LIKE:-}"
  log "安装系统依赖 ($OS_ID)"
  case "$OS_ID $OS_LIKE" in
    *debian*|*ubuntu*)
      as_root apt-get update
      as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y \
        php-cli php-curl php-mbstring php-xml php-zip php-gd php-sqlite3 \
        python3 python3-venv python3-pip git curl ca-certificates unzip \
        libgl1 libglib2.0-0 libsm6 libxext6 gphoto2
      # Prefer PHP 8.4; add Ondrej PPA when the distribution does not ship it.
      if ! php -r 'exit(version_compare(PHP_VERSION,"8.4.0",">=")?0:1);' 2>/dev/null; then
        as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y software-properties-common || true
        as_root add-apt-repository -y ppa:ondrej/php || true
        as_root apt-get update || true
        as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y php8.4-cli php8.4-curl php8.4-mbstring php8.4-xml php8.4-zip php8.4-gd php8.4-sqlite3 || true
      fi
      if command -v npm >/dev/null 2>&1 || apt-cache show nodejs >/dev/null 2>&1; then
        as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y nodejs npm || true
      fi
      # Chromium is optional on Debian/Ubuntu (some images use snap); failure is non-fatal.
      as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y chromium || true
      ;;
    *fedora*|*rhel*|*centos*|*rocky*|*almalinux*)
      RHEL_MAJOR="${VERSION_ID%%.*}"
      [ -n "$RHEL_MAJOR" ] || RHEL_MAJOR="9"
      as_root dnf install -y epel-release || true
      as_root dnf config-manager --set-enabled crb || true
      as_root dnf install -y "https://rpms.remirepo.net/enterprise/remi-release-${RHEL_MAJOR}.rpm" || true
      as_root dnf -y module reset php || true
      as_root dnf -y module enable php:remi-8.4 || true
      as_root dnf -y module switch-to php:remi-8.4/common || true
      as_root dnf install -y php84-php-cli php84-php-curl php84-php-mbstring php84-php-xml php84-php-zip php84-php-gd php84-php-pdo php84-php-sqlite3 || true
      as_root dnf install -y \
        php php-cli php-curl php-mbstring php-xml php-zip php-gd php-pdo php-sqlite3 \
        python3.11 python3.11-pip python3.11-devel \
        git curl ca-certificates unzip mesa-libGL libXext libSM gphoto2 || true
      if ! command -v python3.11 >/dev/null 2>&1; then
        as_root dnf install -y python3.12 python3.12-pip python3.12-devel || true
      fi
      as_root dnf install -y nodejs npm || true
      as_root dnf install -y chromium || true
      ;;
    *arch*)
      as_root pacman -Sy --noconfirm --needed php php-gd php-sqlite python python-pip git curl unzip mesa libxext libsm gphoto2 nodejs npm || true
      ;;
    *alpine*)
      as_root apk add --no-cache php83 php83-curl php83-mbstring php83-xml php83-zip php83-gd php83-pdo_sqlite \
        python3 py3-pip git curl ca-certificates unzip mesa libxext libsm gphoto2 nodejs npm || true
      ;;
    *)
      log "未识别的发行版，跳过系统包安装。请自行安装 PHP 8.4+、Python 3.10+、git、curl。"
      ;;
  esac
else
  log "跳过系统依赖安装"
fi

# 2. Fetch the project
if [ -n "$SOURCE_DIR" ] && [ "$APP_DIR" = "$SOURCE_DIR" ]; then
  log "使用当前项目目录: $APP_DIR"
elif [ -d "$APP_DIR/.git" ]; then
  log "更新已有项目: $APP_DIR"
  if [ -n "$(git -C "$APP_DIR" status --porcelain 2>/dev/null)" ]; then
    die "$APP_DIR 有未提交修改，拒绝覆盖。请先处理后再部署。"
  fi
  git -C "$APP_DIR" fetch origin "$BRANCH" --prune
  git -C "$APP_DIR" checkout "$BRANCH"
  git -C "$APP_DIR" merge --ff-only FETCH_HEAD
elif [ -e "$APP_DIR" ] && [ -n "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]; then
  die "$APP_DIR 已存在且不是空目录，也不是当前项目。"
else
  log "从 GitHub 克隆 $BRANCH"
  mkdir -p "$(dirname "$APP_DIR")"
  git clone --branch "$BRANCH" "$REPO_URL" "$APP_DIR"
fi

cd "$APP_DIR"
chmod +x start.sh stop.sh restart.sh scripts/*.sh 2>/dev/null || true
mkdir -p var/log var/run var/backups data/tmp data/images data/thumbs models tmp config private

# 3. PHP dependencies
PHP_BIN="$(find_php || true)"
if [ -z "$PHP_BIN" ] && [ "$SKIP_PACKAGES" -eq 0 ]; then
  log "仍未找到 PHP，尝试用当前系统的包管理器补装"
  if command -v apt-get >/dev/null 2>&1; then
    as_root env DEBIAN_FRONTEND=noninteractive apt-get update || true
    as_root env DEBIAN_FRONTEND=noninteractive apt-get install -y php-cli php-curl php-mbstring php-xml php-zip php-gd php-sqlite3 || true
  elif command -v dnf >/dev/null 2>&1; then
    as_root dnf install -y php-cli php-curl php-mbstring php-xml php-zip php-gd php-pdo php-sqlite3 || true
  elif command -v yum >/dev/null 2>&1; then
    as_root yum install -y php-cli php-curl php-mbstring php-xml php-zip php-gd php-pdo php-sqlite3 || true
  elif command -v apk >/dev/null 2>&1; then
    as_root apk add --no-cache php83 php83-curl php83-mbstring php83-xml php83-zip php83-gd php83-pdo_sqlite || true
  fi
  PHP_BIN="$(find_php || true)"
fi
if [ -z "$PHP_BIN" ]; then
  die "未找到 PHP。请安装 PHP 8.4+（Debian/Ubuntu: apt install php-cli php-curl php-mbstring php-xml php-zip php-gd php-sqlite3；RHEL: dnf install php-cli php-curl php-mbstring php-xml php-zip php-gd php-pdo；或去掉 --skip-packages 后重试）。"
fi
log "使用 PHP: $PHP_BIN ($($PHP_BIN -r 'echo PHP_VERSION;'))"
if [ -f bin/composer ]; then
  log "安装 PHP Composer 依赖"
  if ! COMPOSER_HOME="$APP_DIR/var/composer" "$PHP_BIN" bin/composer install --no-dev --no-interaction --prefer-dist --no-scripts; then
    log "标准依赖安装失败，尝试忽略 PHP 版本约束（请确认业务代码兼容当前 PHP）"
    COMPOSER_HOME="$APP_DIR/var/composer" "$PHP_BIN" bin/composer install --no-dev --no-interaction --prefer-dist --no-scripts --ignore-platform-req=php || die "Composer 依赖安装失败。"
  fi
elif command -v composer >/dev/null; then
  log "安装 PHP Composer 依赖"
  composer install --no-dev --no-interaction --prefer-dist --no-scripts || die "Composer 依赖安装失败。"
else
  die "未找到 Composer（bin/composer 或 composer）。"
fi

# 4. Frontend runtime files
if [ -f package-lock.json ] && command -v npm >/dev/null; then
  log "安装前端运行依赖 node_modules"
  npm ci --omit=dev --no-audit --no-fund
else
  log "未找到 npm，跳过 node_modules。若页面缺少图标/JS，请安装 nodejs npm 后执行 npm ci。"
fi

# 5. Python AI environment
PYTHON_BIN="${PHOTOBOOTH_PYTHON:-$APP_DIR/.venv-ai/bin/python}"
if [ "$CPU_MODE" -eq 0 ] && ! command -v nvidia-smi >/dev/null 2>&1; then
  log "未检测到 NVIDIA 驱动，自动使用 CPU 依赖"
  CPU_MODE=1
fi
if [ -x "$PYTHON_BIN" ] && ! "$PYTHON_BIN" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)' >/dev/null 2>&1; then
  log "现有 .venv-ai 的 Python 低于 3.10，准备重建"
  mv "$APP_DIR/.venv-ai" "$APP_DIR/.venv-ai.bak.$(date +%s)"
fi
if [ ! -x "$PYTHON_BIN" ]; then
  PYTHON_BASE="$(find_python || true)"
  [ -n "$PYTHON_BASE" ] || die "未找到 Python 3.10+。请安装 python3.11 后重试。"
  "$PYTHON_BASE" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)'     || die "$PYTHON_BASE 版本低于 Python 3.10。"
  log "使用 $PYTHON_BASE 创建 Python 虚拟环境 .venv-ai"
  "$PYTHON_BASE" -m venv "$APP_DIR/.venv-ai"
  PYTHON_BIN="$APP_DIR/.venv-ai/bin/python"
fi
log "安装 AI Python 依赖"
"$PYTHON_BIN" -m pip install --upgrade pip
if [ "$CPU_MODE" -eq 1 ]; then
  "$PYTHON_BIN" -m pip install numpy Pillow scipy onnx onnxruntime opencv-contrib-python mediapipe
else
  "$PYTHON_BIN" -m pip install -r requirements-ai.txt
fi

# 6. AI model weights
if [ "$SKIP_MODELS" -eq 0 ]; then
  export PHOTOBOOTH_MODELS_DIR="$APP_DIR/models"
  export PHOTOBOOTH_FACE_MODELS_DIR="$APP_DIR/models/faceswap"
  mkdir -p "$PHOTOBOOTH_MODELS_DIR" "$PHOTOBOOTH_FACE_MODELS_DIR"
  log "下载抠图模型"
  "$PYTHON_BIN" bin/download_models.py all || log "警告: 抠图模型下载未完成，可稍后重试。"
  log "下载人脸检测/换脸模型"
  "$PYTHON_BIN" bin/download_face_models.py || log "警告: 人脸模型下载未完成，可稍后重试。"
  log "下载 SOTA 美颜/换脸模型"
  "$PYTHON_BIN" bin/download_sota_models.py || log "警告: SOTA 模型下载未完成，可稍后重试。"
  if [ ! -f "$PHOTOBOOTH_MODELS_DIR/face_landmarker.task" ]; then
    curl -fL --retry 3 --connect-timeout 20 \
      "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task" \
      -o "$PHOTOBOOTH_MODELS_DIR/face_landmarker.task" || log "警告: face_landmarker.task 下载失败。"
  fi
else
  log "跳过 AI 模型下载"
fi

# 7. Start
if [ "$NO_START" -eq 0 ]; then
  log "启动 Photobooth"
  ./start.sh --no-browser
else
  log "部署完成；已跳过启动。运行: cd $APP_DIR && ./start.sh"
fi
log "部署完成: $APP_DIR"
