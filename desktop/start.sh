#!/bin/bash
# ==========================================================================
#  NBS2Droid 桌面版 —— Linux / macOS 启动脚本
#
#  做三件事：
#    1. 找到能用的 Python 3.10+
#    2. 自动补齐缺失的 pip 依赖
#    3. 按合适的外壳启动（有 GTK 绑定就开原生窗口，否则用浏览器）
#
#  用法:
#    ./start.sh              正常启动
#    ./start.sh --check      只检查环境，不启动
#    ./start.sh --selftest   自检原生桥与引擎
# ==========================================================================
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE"

echo
echo "=========================================="
echo "  NBS2Droid 桌面版"
echo "=========================================="
echo

# --------------------------------------------------------------------------
# 1. 找 Python
# --------------------------------------------------------------------------
# 优先挑「版本够 + GTK 绑定可用」的解释器：两边都满足才能开原生窗口。
# 有些机器上 /usr/bin/python3 有 gi、/usr/local/bin/python3 有 pip 包，
# app.py 的 dep_search_paths() 会把依赖路径互相补上，所以先满足 GTK 更重要。
probe_ok() {
    "$1" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' 2>/dev/null
}
probe_gtk() {
    "$1" -c "
import gi
gi.require_version('Gtk','3.0')
gi.require_version('WebKit2','4.1')
from gi.repository import Gtk, WebKit2
" >/dev/null 2>&1
}

PYTHON=""
GTK_PYTHON=""
for candidate in "${NBS2DROID_PYTHON:-}" python3 /usr/bin/python3 python; do
    [ -z "$candidate" ] && continue
    command -v "$candidate" >/dev/null 2>&1 || continue
    probe_ok "$candidate" || continue
    [ -z "$PYTHON" ] && PYTHON="$candidate"
    if [ -z "$GTK_PYTHON" ] && probe_gtk "$candidate"; then
        GTK_PYTHON="$candidate"
    fi
done

# 有 GTK 可用的就换过去（原生窗口体验更好）
if [ -n "$GTK_PYTHON" ]; then
    PYTHON="$GTK_PYTHON"
fi

if [ -z "$PYTHON" ]; then
    echo "  没有找到 Python 3.10+ 。"
    echo
    echo "  Ubuntu/Debian: sudo apt install python3 python3-pip"
    echo "  macOS:         brew install python@3.12"
    echo
    exit 1
fi
echo "[1/3] Python: $PYTHON ($("$PYTHON" --version 2>&1))"

# --------------------------------------------------------------------------
# 2. 补齐依赖
# --------------------------------------------------------------------------
echo "[2/3] 检查运行依赖..."

# 依赖可能装在「非当前解释器默认位置」（比如系统 python 没有自己的 pip，
# 但 pip 包装在 /opt/python 下）。app.py 的 dep_search_paths() 运行时会把这些
# 目录补进 sys.path，所以这里的检查也必须用同样的路径，否则会误报缺失。
PY_VER="$("$PYTHON" -c 'import sys; print(f"python{sys.version_info.major}.{sys.version_info.minor}")')"
EXTRA_PATHS=""
for dir in \
    "/opt/python/lib/$PY_VER/site-packages" \
    "/usr/local/lib/$PY_VER/dist-packages" \
    "/usr/local/lib/$PY_VER/site-packages" \
    "/usr/lib/$PY_VER/dist-packages" \
    "/usr/lib/$PY_VER/site-packages" \
    "$HOME/.local/lib/$PY_VER/site-packages"; do
    [ -d "$dir" ] || continue
    case ":$EXTRA_PATHS:" in
        *":$dir:"*) continue ;;
    esac
    EXTRA_PATHS="${EXTRA_PATHS:+$EXTRA_PATHS:}$dir"
done
if [ -n "$EXTRA_PATHS" ]; then
    export PYTHONPATH="${EXTRA_PATHS}${PYTHONPATH:+:$PYTHONPATH}"
fi

NEED=""
for module in pynbs mcschematic numpy; do
    if ! "$PYTHON" -c "import $module" >/dev/null 2>&1; then
        NEED="$NEED $module"
    fi
done

if [ -n "$NEED" ]; then
    echo "  缺少:$NEED"
    if "$PYTHON" -m pip --version >/dev/null 2>&1; then
        echo "  正在安装…"
        if ! "$PYTHON" -m pip install $NEED --disable-pip-version-check; then
            echo
            echo "  自动安装失败，可以手动装（或用国内镜像）："
            echo "    $PYTHON -m pip install$NEED -i https://pypi.tuna.tsinghua.edu.cn/simple"
            echo
            exit 1
        fi
        echo "  依赖安装完成。"
    else
        echo
        echo "  这个 Python 没有 pip，无法自动安装。两种解决办法："
        echo
        echo "  A) 给系统 python 装上 pip（推荐 Debian/Ubuntu）："
        echo "       sudo apt install python3-pip python3-venv"
        echo "     然后重新运行本脚本。"
        echo
        echo "  B) 用另一个已装好依赖的解释器："
        echo "       NBS2DROID_PYTHON=/path/to/python3 ./start.sh"
        echo
        exit 1
    fi
else
    echo "  依赖齐全。"
fi

# --------------------------------------------------------------------------
# 3. 探测 GUI 后端（仅提示，不强制）
# --------------------------------------------------------------------------
if [ "${1:-}" != "--check" ] && [ "${1:-}" != "--selftest" ]; then
    if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
        echo
        echo "  提示: 没有检测到图形环境，将使用浏览器模式。"
        echo "        若在无头服务器上，可用 --check 检查环境。"
    fi
    if ! "$PYTHON" -c "
import gi
gi.require_version('Gtk','3.0')
gi.require_version('WebKit2','4.1')
from gi.repository import Gtk, WebKit2
" >/dev/null 2>&1; then
        echo "  提示: 未装 GTK/WebKit 绑定，将使用浏览器模式（功能完全一致）。"
        echo "        想要原生窗口: sudo apt install python3-gi python3-gi-cairo gir1.2-gtk-3.0 gir1.2-webkit2-4.1"
    fi
fi

# --------------------------------------------------------------------------
# 启动
# --------------------------------------------------------------------------
echo "[3/3] 启动应用…"
echo
exec "$PYTHON" app.py "$@"
