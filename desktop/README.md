# NBS2Droid 桌面版

把 NBS 乐曲转成 Minecraft 结构文件（`.schem` / `.mcfunction`）。
和手机版**共用同一套界面**（`assets/www`），风格、功能、插件系统完全一致。

```
desktop/
  app.py       GTK 窗口 + WebKit 视图 + 本地桥服务
  bridge.py    原生桥（对应 Android 的 NativeBridge）
  nbs2droid.sh 启动脚本
```

## 为什么长这样

Android 版是「WebView 界面 + 内嵌 Python 引擎」。桌面版沿用这个结构：

```
GTK 窗口
 └ WebKitGTK  ←── 加载 assets/www（和 APK 里是同一份文件）
      │
      └ 同步 XHR ──→ 127.0.0.1 本地 HTTP 服务 ──→ Python 原生桥 ──→ 引擎子进程
```

界面代码里到处是 `Native.inspect(path)` 这种**同步调用**（拿返回值立刻渲染）。
桌面端把它实现成一个只监听回环的 HTTP 服务，页面注入一小段胶水用同步 XHR
去调——这样界面代码一行都不用改，也不会出现「两套界面各自漂移」。

桥服务的 token 每次启动随机生成，页面必须带对才能调 API。

## 安装

系统依赖（GTK + WebKitGTK 的 Python 绑定）：

```bash
sudo apt install python3-gi python3-gi-cairo \
                 gir1.2-gtk-3.0 gir1.2-webkit2-4.1
```

引擎依赖：

```bash
pip install pynbs mcschematic numpy
```

## 运行

```bash
./nbs2droid.sh
```

不开窗、只检查环境和桥方法是否正常：

```bash
./nbs2droid.sh --selftest
```

指定数据目录 / 界面目录：

```bash
./nbs2droid.sh --data-dir ~/my-nbs-data
./nbs2droid.sh --www /path/to/assets/www
```

如果 GTK 装在不常见的解释器里，用环境变量指定：

```bash
NBS2DROID_PYTHON=/usr/bin/python3 ./nbs2droid.sh
```

## 数据目录

默认 `~/.local/share/nbs2droid/`，布局和手机版同构，方便两边同步配置：

```
config/instruments.json     音色映射（长期偏好）
config/output_dir.txt       用户选过的输出目录
project/current.json        当前项目（轨道布局）
plugins/<id>/               插件
logs/last-convert.log       最近一次转换日志
```

导出目录默认 `~/Downloads/DSH-Go/`，也可以在界面上改。

## 和手机版的差异

只有这些，其它都是同一套代码：

| 项目 | 手机版 | 桌面版 |
|---|---|---|
| 数据目录 | App 私有目录 | `~/.local/share/nbs2droid` |
| 引擎 | 内置 musl Python + Alpine rootfs | 系统 Python + pip 装的库 |
| 文件选择 | 系统 SAF 选择器 | GTK 文件对话框 |
| 导出位置 | `/sdcard/Download/DSH-Go` | `~/Downloads/DSH-Go` |
| 窗口 | 横屏锁定 | 可自由缩放 |

## 无头环境

没装显示器时可以用 Xvfb 跑起来（截图、自动化测试都靠它）：

```bash
Xvfb :99 -screen 0 1400x900x24 &
DISPLAY=:99 WEBKIT_DISABLE_COMPOSITING_MODE=1 ./nbs2droid.sh
```

## 插件

插件系统和手机版完全相同：插件页安装 `.zip` 包或 `.js` 脚本，
`api.ui.page()` 注册页面、`api.storage` 存数据、`api.on()` 订阅事件。
示例见 `../assets/www/page-plugins.js` 里内嵌的样例，或
`/sdcard/Download/DSH-Go/插件示例/hello.js`。
