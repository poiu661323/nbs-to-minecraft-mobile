# NBS2Droid 接口契约

三方（Java 原生壳 / Python 转换引擎 / WebView 界面）之间的约定。任何人改接口先改本文件。

## 1. 运行时目录（Android 侧）

| 路径 | 说明 |
|---|---|
| `filesDir/runtime/rootfs/` | Alpine rootfs，首次启动从 assets 解压 |
| `filesDir/py/` | Python 转换脚本（assets 解压，随版本更新覆盖） |
| `filesDir/config/mappings.json` | **用户映射配置，永不覆盖** |
| `filesDir/out/` | 输出目录 |
| `nativeLibDir/libmloader.so` | musl 动态加载器（可执行） |

## 2. 调用方式

```
<nativeLibDir>/libmloader.so
  --library-path <rootfs>/usr/lib:<rootfs>/lib
  <rootfs>/usr/bin/python3.12
  <filesDir>/py/main.py
  <子命令及参数>
```

环境变量：`PROOT_TMP_DIR` 不需要（不走 proot）、`PYTHONHOME` 不设（由 sys.executable 推导）。

## 3. 子命令

### 3.1 `inspect` 读取 NBS 信息
```
main.py inspect --nbs <path>
```
stdout 输出**单行 JSON**：
```json
{
  "ok": true,
  "name": "反乌托邦 【完美还原】_NBS",
  "author": "",
  "tempo": 8.0,
  "length": 1195,
  "notes": 16970,
  "layers": 81,
  "layer_info": [{"id": 0, "name": "MIDI Out #1 · 右手", "notes": 511,
                  "instruments": [0, 1, 5]}],
  "instruments": [{"id": 5, "name": "guitar", "count": 5468}],
  "key_range": [33, 57],
  "pan_range": [0, 0],
  "has_custom_instruments": false
}
```
失败时：`{"ok": false, "error": "<信息>"}`

### 3.2 `convert` 转换
```
main.py convert --nbs <path> --config <mappings.json> --out <basepath>
                --mode schematic|mcfunction --version <Version枚举名>
```
`--version` 取 `JE_1_20_6` 这类枚举名（见 `nbs2save.core.constants.MINECRAFT_VERSIONS`）。

stdout 输出**逐行 JSON**（每行一个事件）：
```json
{"type":"log","message":"处理轨道组 0"}
{"type":"progress","value":42}
{"type":"done","file":"<绝对路径>","size":123456,"blocks":374173}
{"type":"error","message":"位置冲突! ..."}
```

退出码：0 成功，非 0 失败。

### 3.3 `defaultconfig` 生成默认映射配置
```
main.py defaultconfig --out <mappings.json>
```
输出默认配置并打印 `{"ok":true,"file":"..."}`。

## 4. 映射配置格式 `mappings.json`

一个文件装两类映射。

```json
{
  "version": 1,
  "note": "乐器与轨道分组映射；改完重启应用生效",
  "instruments": {
    "0": {"sound": "harp",  "block": "minecraft:dirt",     "label": "钢琴"},
    "1": {"sound": "bass",  "block": "minecraft:oak_planks","label": "贝斯"}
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
  "auto_group": {
    "enabled": true,
    "stride": 4,
    "base_coords": [0, 64, 0]
  }
}
```

字段说明：

- `instruments`：键是 NBS 乐器 ID（字符串数字），`sound` 是音符盒 instrument 值，
  `block` 是音符盒正下方方块（`minecraft:` 前缀可省略），`label` 只在界面显示。
  **未列出的乐器**回退到内置默认表。
- `groups`：手动分组。`layers` 是 NBS 轨道 ID 列表。坐标可为负数。
- `auto_group`：当 `groups` 为空时，按 `stride` 自动把每条轨排成一行，
  每组占一个独立坐标，避免不同轨抢同一位置。
- `generation_mode`：`default` | `staircase` | `staircase_up`
- `offset_mode`：`pan` | `volume`

## 5. UI 快照格式（WebView 内 JS 用）

界面初始化时通过原生桥拿到：
```json
{
  "version": "1.0.0",
  "runtimeReady": true,
  "configPath": "/data/.../mappings.json",
  "mappings": { ... }   // 就是上面的 mappings.json 内容
}
```

## 6. 原生桥（JS 调用 `window.Native.*`）

| 方法 | 参数 | 返回 |
|---|---|---|
| `pickNbs()` | — | JSON 字符串 `{"ok":true,"path":"...","name":"..."}` |
| `inspect(nbsPath)` | 路径 | inspect 的 JSON |
| `convert(optsJson)` | `{nbs, outName, mode, version}` | `{ok, file}` 或 `{ok:false,error}` |
| `saveMappings(json)` | 配置 JSON 文本 | `{ok:true}` |
| `readMappings()` | — | 配置 JSON |
| `versions()` | — | `["JE_1_20_6", ...]` |
| `progress()` | — | 轮询进度 `{running,value,message}` |
