#!/usr/bin/env bash
# Lightweight Linux dependency check; does not install packages automatically.
set -Eeuo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
FAIL=0
check() { if "$@" >/dev/null 2>&1; then printf '  [OK] '; else printf '  [缺失] '; FAIL=1; fi; printf '%s\n' "${*:1}"; }
echo "Photobooth Linux 依赖检查"
php_bin="${PHOTOBOOTH_PHP:-}"
if [ -z "$php_bin" ]; then
  if [ -x "$ROOT/.runtime/php/php" ]; then
    php_bin="$ROOT/.runtime/php/php"
  else
    for candidate in php8.4 php8.3 php8.2 php8.1 php /usr/bin/php8.4 /usr/bin/php8.3 /usr/bin/php8.2 /usr/bin/php /usr/local/bin/php; do
      if command -v "$candidate" >/dev/null 2>&1; then php_bin="$(command -v "$candidate")"; break; fi
      if [ -x "$candidate" ]; then php_bin="$candidate"; break; fi
    done
  fi
fi
python_bin="${PHOTOBOOTH_PYTHON:-}"
if [ -z "$python_bin" ]; then
  if [ -x "$ROOT/.venv-ai/bin/python" ]; then python_bin="$ROOT/.venv-ai/bin/python"; else python_bin="$(command -v python3 || true)"; fi
fi
[ -n "$php_bin" ] && [ -x "$php_bin" ] || { echo "  [缺失] PHP 8.4+"; FAIL=1; }
[ -n "$python_bin" ] && [ -x "$python_bin" ] || { echo "  [缺失] Python 3.10+"; FAIL=1; }
for cmd in git curl; do command -v "$cmd" >/dev/null || { echo "  [缺失] $cmd"; FAIL=1; }; done
[ -f "$ROOT/bin/php_gateway.py" ] || { echo "  [缺失] bin/php_gateway.py"; FAIL=1; }
[ -f "$ROOT/bin/rembg_service.py" ] || { echo "  [缺失] bin/rembg_service.py"; FAIL=1; }
[ -f "$ROOT/config/my.config.inc.php" ] || echo "  [提示] 尚未生成 config/my.config.inc.php"
if [ -n "$php_bin" ] && [ -x "$php_bin" ]; then
  "$php_bin" -r 'exit(version_compare(PHP_VERSION, "8.4.0", ">=") ? 0 : 1);' || { echo "  [缺失] PHP 版本需要 >= 8.4"; FAIL=1; }
  for ext in curl mbstring json gd; do "$php_bin" -m 2>/dev/null | grep -qi "^$ext$" || echo "  [提示] 建议启用 PHP 扩展: $ext"; done
fi
if [ -n "$python_bin" ] && [ -x "$python_bin" ]; then
  "$python_bin" -c 'import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)' || { echo "  [缺失] Python 版本需要 >= 3.10"; FAIL=1; }
else
  echo "  创建环境: python3 -m venv .venv-ai && .venv-ai/bin/pip install -r requirements-ai.txt"
fi
echo "检查结果: $([ "$FAIL" -eq 0 ] && echo 通过 || echo 存在问题)"
exit "$FAIL"
