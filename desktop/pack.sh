#!/bin/bash
# ==========================================================================
#  打包桌面版发布包
#
#  产物: ../out/NBS2Droid-Desktop-<日期>.zip
#  可选: 拷一份到 /sdcard/Download/DSH-Go/
#
#  用法:
#    ./pack.sh              打包
#    ./pack.sh --deploy     打包并复制到下载目录
# ==========================================================================
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
OUT_DIR="$ROOT/out"
STAGE="$OUT_DIR/desktop-stage"
NAME="NBS2Droid Desktop"
DEPLOY_DIR="/sdcard/Download/DSH-Go"

echo "==> 清理"
rm -rf "$STAGE"
mkdir -p "$STAGE/$NAME"

echo "==> 复制应用文件"
cp "$HERE/app.py" "$HERE/bridge.py" "$HERE/README.md" "$STAGE/$NAME/"
cp "$HERE/start.sh" "$HERE/启动.bat" "$HERE/检查环境.bat" "$STAGE/$NAME/"

echo "==> 复制界面与引擎（与手机版共用）"
mkdir -p "$STAGE/$NAME/assets"
cp -r "$ROOT/assets/www" "$STAGE/$NAME/assets/www"
cp -r "$ROOT/assets/py" "$STAGE/$NAME/assets/py"

echo "==> 清理不该发布的东西"
find "$STAGE" -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true
find "$STAGE" -name '*.pyc' -delete 2>/dev/null || true
# 界面里的采样音频是手机版内嵌用的，桌面版直接读文件系统，不需要其中的大体积 base64
# （保留 gm-samples.js：整首试听要用）

echo "==> 设置权限"
chmod +x "$STAGE/$NAME/start.sh"

# Windows 批处理转成 CRLF：用 LF 的 .bat 在部分环境下会把行尾吃掉
python3 - "$STAGE/$NAME" <<'PY'
import os, sys
root = sys.argv[1]
for name in ("启动.bat", "检查环境.bat"):
    path = os.path.join(root, name)
    with open(path, "r", encoding="utf-8", newline="") as f:
        text = f.read()
    text = text.replace("\r\n", "\n").replace("\n", "\r\n")
    with open(path, "wb") as f:
        f.write(text.encode("utf-8"))
    print(f"    {name} -> CRLF")
PY

echo "==> 生成说明文件"
cat > "$STAGE/$NAME/快速开始.txt" <<'TXT'
NBS2Droid 桌面版
=================

把 NBS 乐曲转成 Minecraft 结构文件（.schem / .mcfunction）。
和手机版同一套界面、同一套插件系统。

------------------------------------------------------------------
Windows
------------------------------------------------------------------
双击  启动.bat

第一次运行会自动安装缺少的 Python 依赖（需要联网）。
如果提示找不到 Python，脚本会帮你打开下载页，装的时候记得
勾选「Add Python to PATH」。

出问题时先双击  检查环境.bat  ，把输出发出来。

------------------------------------------------------------------
Linux
------------------------------------------------------------------
chmod +x start.sh
./start.sh

需要 Python 3.10+。缺少依赖时脚本会自动装。
想要原生窗口（而不是浏览器）还需要：
  sudo apt install python3-gi python3-gi-cairo \
                   gir1.2-gtk-3.0 gir1.2-webkit2-4.1

------------------------------------------------------------------
macOS
------------------------------------------------------------------
chmod +x start.sh
./start.sh

需要 Python 3.10+（brew install python@3.12）。
默认用浏览器模式；想用原生窗口需要 GTK：
  brew install gtk+3 webkitgtk

------------------------------------------------------------------
两种界面外壳
------------------------------------------------------------------
原生窗口 : 有 GTK/WebKit 绑定时自动使用，像个普通桌面程序
浏览器   : 没有 GTK 时自动退回，功能完全一致

也可以手动指定：
  python app.py --mode browser
  python app.py --mode gtk

------------------------------------------------------------------
数据放在哪
------------------------------------------------------------------
Windows : C:\Users\<你>\AppData\Local\nbs2droid
Linux   : ~/.local/share/nbs2droid
macOS   : ~/Library/Application Support/nbs2droid

导出目录默认在  下载/DSH-Go/  ，界面上可以改。

------------------------------------------------------------------
插件
------------------------------------------------------------------
界面左侧「插件」页可以安装 .zip 包或 .js 脚本，加功能不用重装。
TXT

echo "==> 压缩"
DATE="$(date +%Y%m%d)"
ZIP="$OUT_DIR/NBS2Droid-Desktop-$DATE.zip"
rm -f "$ZIP"
(cd "$STAGE" && zip -qr "$ZIP" "$NAME")
rm -rf "$STAGE"

SIZE=$(du -h "$ZIP" | cut -f1)
echo
echo "完成: $ZIP ($SIZE)"

if [ "${1:-}" = "--deploy" ]; then
    cp "$ZIP" "$DEPLOY_DIR/"
    echo "已复制到: $DEPLOY_DIR/$(basename "$ZIP")"
fi
