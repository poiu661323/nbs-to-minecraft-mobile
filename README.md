# NBS2Droid

把 `.nbs`（Minecraft Note Block Studio 乐曲文件）转换成 Minecraft 红石音乐结构。

**两个版本，同一套界面和同一个转换引擎：**

| 版本 | 平台 | 形态 |
|---|---|---|
| 安卓版 | Android 7.0+ / arm64 | 独立 APK，装完即用 |
| 桌面版 | Windows / Linux / macOS | Python 程序，原生窗口或浏览器 |

## 下载

不想自己构建的话，直接去 [Releases](https://github.com/poiu661323/nbs-to-minecraft-mobile/releases/latest) 下载：

- `NBS2Droid.apk` —— 安卓版
- `NBS2Droid-Desktop-*.zip` —— 桌面版（Windows 双击 `启动.bat`，Linux/macOS 跑 `./start.sh`）

无需 Termux、无需手动装 Python、无需 WorldEdit 环境。

## 这是什么

输入一个 `.nbs`，输出：

- **`.schem`**——WorldEdit / MCEdit / Litematica 兼容的结构文件，导入世界即可看到红石音乐；
- **`.mcfunction`**——原版数据包函数，放进存档的 `datapacks` 里用 `/function` 执行。

支持 **Extended Note Block（拓展音符盒）** 模组的 128 种 GM 音色，
比原版音符盒的 16 种音色丰富得多，且能突破原版 25 个半音的音域限制。

转换全程在本地完成，不联网、不上传。

## 桌面版

```bash
# Windows：双击 启动.bat
# Linux / macOS：
./start.sh
```

启动脚本会自动检查 Python（3.10+）、补齐缺失的 pip 依赖，然后按环境
自动选择界面外壳：有 GTK/WebKit 绑定就开原生窗口，没有就用系统浏览器——
两种模式功能完全一致。

适合跑长曲子、批量转换，或者不想在手机上折腾的场景。

## 安卓版怎么用

1. 装 APK，首次启动会解压内置运行时（约 70 MB，占一次时间，之后秒开）。
2. 点「选择 .nbs」，挑你的乐曲。
3. 看曲目信息：轨数、音符数、乐器分布。可以只勾选要转的轨道。
4. 选 Minecraft 版本和输出格式，点「开始转换」。
5. 转完的文件在 `Download/NBS2Droid/` 里。

### 导入游戏

- `.schem`：用 WorldEdit 的 `//paste`，或者放进世界目录用结构方块加载。
- `.mcfunction`：新建数据包，把文件放进 `data/<命名空间>/functions/`，游戏里 `/function <命名空间>:<文件名>`。

## 映射配置（可改，不用重装）

应用里自带一个映射配置，统一管理两类映射：

**乐器映射**——NBS 的每种乐器用哪种音符盒音色、底下垫什么方块。
游戏里音符盒的音色由**下方方块**决定，所以改底座方块就是改音色。

**轨道分组**——哪些轨道排在一起、从哪个坐标开始、用什么生成模式。

改完配置**重启应用生效**，不需要重新打包 APK。

配置存在应用私有目录的 `config/mappings.json`，格式见下。

```json
{
  "version": 1,
  "instruments": {
    "0": {"sound": "harp", "block": "minecraft:dirt", "label": "钢琴"},
    "5": {"sound": "guitar", "block": "minecraft:white_wool", "label": "吉他"}
  },
  "groups": [
    {
      "id": 0,
      "label": "主旋律",
      "layers": [0, 1, 2],
      "base_coords": [0, 64, 0],
      "block": {"base": "minecraft:iron_block", "cover": "minecraft:iron_block"},
      "generation_mode": "default",
      "offset_mode": "pan"
    }
  ],
  "auto_group": {"enabled": true, "stride": 4, "base_coords": [0, 64, 0]}
}
```

- `groups` 为空时，按 `auto_group` 自动把每条轨道各成一组横向排开。
- `generation_mode`：`default` 水平布局 / `staircase` 阶梯向下 / `staircase_up` 阶梯向上。
- `offset_mode`：`pan` 按声像偏移 / `volume` 按音量换算距离。

## 技术实现

```
WebView 界面 (HTML/CSS/JS)
    ↕  JavascriptInterface
Android 原生壳 (Java)
    ↕  ProcessBuilder
Alpine rootfs (musl) → python3.12 + numpy + pynbs + mcschematic
```

- **不用 proot**：rootfs 带的 `ld-musl-aarch64.so.1` 是静态 PIE，可直接被 exec，
  由它加载 rootfs 里的 python。省一层 proot，体积和风险都更小。
- **targetSdk 停在 28**：Android 10+ 禁止从应用数据目录执行文件，而这里要 exec
  解压出来的解释器。targetSdk 28 保留了这个能力。
- **转换核心**来自 [sensen1234/NBS-to-minecraftsave](https://github.com/sensen1234/NBS-to-minecraftsave)，
  去掉了 PyQt6 依赖，只保留纯转换逻辑；原项目是 Apache-2.0。

## 自己构建

```bash
./build.sh
```

只需要 `aapt2` / `javac` / `dx` / `zipalign` / `apksigner` 和 `android.jar`，
不需要 Gradle、不需要 Android Studio、不需要联网。产出 `out/NBS2Droid.apk`。

生成 rootfs（只在要改 Python 依赖时才需要重做）：

```bash
# 下载 Alpine minirootfs，用 apk.static 装 python3 + py3-numpy，
# 再把 pynbs / mcschematic / nbtlib / immutable_views 拷进 site-packages。
# 详见 CONTRACT.md。
```

## 插件系统

应用内置插件机制，加功能不用重新打包 APK。

插件是一个目录，装上即可运行：

```
plugins/<id>/
  plugin.json   元信息 {id,name,version,entry,enabled}
  plugin.js     入口脚本
  data.json     插件私有数据（可选）
```

安装方式：插件页点「安装插件」，选一个 `.zip` 包或单个 `.js` 文件。

插件能做的事，全部通过这些 API：

| API | 作用 |
|---|---|
| `api.ui.page({...})` | 注册独立页面，导航栏出现新按钮 |
| `api.ui.card({...})` | 往导出页插一张卡片 |
| `api.storage.get/set` | 插件私有数据持久化 |
| `api.on('convert:done' / 'app:ready')` | 订阅应用事件 |
| `api.app.*` | 受控读写项目与音色配置 |
| `api.toast/log/el/$` | 提示、日志、DOM 工具 |

插件脚本在 `new Function` 的白名单参数下执行，拿不到 `window` / `document` /
`Native`，因此没有额外系统权限，也改不了转换引擎。写坏了不影响应用本体，
在插件页停用或删除即可恢复。

## 目录

| 路径 | 内容 |
|---|---|
| `assets/www/` | 界面（HTML/CSS/JS），安卓版与桌面版共用 |
| `assets/py/` | Python 转换引擎（`main.py` + 打包的 nbs2save） |
| `assets/rootfs.tar.gz` | Alpine 运行时，约 13 MB 压缩 |
| `src/com/nbs2droid/` | Java 原生壳 |
| `desktop/` | 桌面版（GTK/浏览器外壳 + 原生桥） |
| `CONTRACT.md` | 三方接口契约，改接口先改它 |
| `build.sh` | 一键打包 APK |

## 已知限制

- 只支持 arm64 设备（rootfs 是 aarch64）。
- `.mcfunction` 输出体积大（整首曲子约 18 MB），优先用 `.schem`。
- 首次启动解压需要几秒到十几秒，取决于手机存储速度。
- 自定义音色（NoteBetter）在手机上不提供，需要桌面版原项目。
- 桌面版需要 Python 3.10+；只想要原生窗口才需要额外装 GTK/WebKit。


## 签名密钥

`build.sh` 从 `keystore.properties`（已在 `.gitignore` 里排除）读取密钥配置，
格式见 `keystore.properties.example`。没有配置时会自动生成一个本地调试密钥，
保证克隆下来就能构建出可安装的 APK。

**不要把 `*.keystore` 或 `keystore.properties` 提交上来**——那是签名私钥，
泄露后别人可以用你的名义签名 APK。

## 致谢与许可

转换核心来自 [sensen1234/NBS-to-minecraftsave](https://github.com/sensen1234/NBS-to-minecraftsave)
（Apache-2.0），本项目去掉了 PyQt6 依赖、补上安卓运行时与桌面端外壳。

音乐音色依赖 [Extended Note Block](https://github.com/atemukesu/ExtendedNoteBlock) 模组。

本项目采用 MIT 许可证，见 [LICENSE](LICENSE)。
