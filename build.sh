#!/bin/bash
# NBS2Droid 打包脚本
# 用法: ./build.sh
# 全程不用 Gradle / Android Studio，只依赖本机已有的 SDK 命令行工具。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

# 签名密钥：不要写死在脚本里，从 keystore.properties 读（该文件已被 .gitignore 排除）。
# 没有配置时自动生成一个本地调试密钥，保证随手克隆也能构建出可安装的 APK。
KEYSTORE="${KEYSTORE:-}"
KS_PASS="${KS_PASS:-android}"
KEY_ALIAS="${KEY_ALIAS:-nbs2droid}"
KEY_PASS="${KEY_PASS:-}"
if [ -f keystore.properties ]; then
  # shellcheck disable=SC1091
  . ./keystore.properties
  KEYSTORE="${KEYSTORE:-${ks_file:-}}"
  KS_PASS="${KS_PASS:-${ks_pass:-android}}"
  KEY_ALIAS="${KEY_ALIAS:-${ks_alias:-nbs2droid}}"
  KEY_PASS="${KEY_PASS:-${key_pass:-$KS_PASS}}"
fi
if [ -z "$KEYSTORE" ] || [ ! -f "$KEYSTORE" ]; then
  KEYSTORE="local-debug.keystore"
  if [ ! -f "$KEYSTORE" ]; then
    echo "==> 未找到签名密钥，生成一个本地调试密钥: $KEYSTORE"
    keytool -genkeypair -v -keystore "$KEYSTORE" -storetype PKCS12 \
      -alias "$KEY_ALIAS" -keyalg RSA -keysize 2048 -validity 10000 \
      -storepass "$KS_PASS" -keypass "$KS_PASS" \
      -dname "CN=NBS2Droid Local Debug" >/dev/null 2>&1 || true
  fi
fi
KEY_PASS="${KEY_PASS:-$KS_PASS}"

AJ="${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}"
BUILD_TOOLS="${BUILD_TOOLS:-/usr/lib/android-sdk/build-tools/debian}"
OUT="out"
APP_NAME="NBS2Droid"

echo "==> 清理"
rm -rf gen classes dexout base.apk stage.apk aligned.apk res.zip "$OUT"
mkdir -p gen classes dexout "$OUT"

echo "==> 清理 assets 里的宿主机字节码"
# __pycache__ 由本机 Python 生成，携带绝对路径且与 rootfs 内的 Python 版本无关，
# 打进 APK 既增大体积又可能在设备上报 magic number 不符，必须剔除。
find assets -name '__pycache__' -type d -prune -exec rm -rf {} + 2>/dev/null || true
find assets -name '*.pyc' -delete 2>/dev/null || true

echo "==> 检查输入"
[ -f "$AJ" ] || { echo "缺少 android.jar: $AJ"; exit 1; }
[ -f assets/rootfs.tar.gz ] || { echo "缺少 assets/rootfs.tar.gz"; exit 1; }
[ -d assets/www ] || { echo "缺少 assets/www"; exit 1; }
[ -d assets/py ] || { echo "缺少 assets/py"; exit 1; }

echo "==> aapt2 compile"
"$BUILD_TOOLS/aapt2" compile --dir res -o res.zip

echo "==> aapt2 link"
"$BUILD_TOOLS/aapt2" link \
  -o base.apk \
  -I "$AJ" \
  --manifest AndroidManifest.xml \
  -A assets \
  --java gen \
  res.zip

echo "==> javac"
find src gen -name '*.java' > .sources.txt
javac --release 8 -cp "$AJ" -d classes @.sources.txt
rm -f .sources.txt

echo "==> dx"
"$BUILD_TOOLS/dx" --dex --output=dexout/classes.dex classes

echo "==> 组装"
cp base.apk stage.apk
(cd dexout && zip -q "../stage.apk" classes.dex)

echo "==> zipalign"
zipalign -f 4 stage.apk aligned.apk

echo "==> 签名"
apksigner sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KS_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --out "$OUT/$APP_NAME.apk" \
  aligned.apk

echo "==> 校验"
apksigner verify --print-certs "$OUT/$APP_NAME.apk" | head -5

SIZE=$(du -h "$OUT/$APP_NAME.apk" | cut -f1)
echo
echo "完成: $OUT/$APP_NAME.apk ($SIZE)"
