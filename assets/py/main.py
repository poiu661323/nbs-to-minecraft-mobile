#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
NBS2Droid 转换引擎
==================

把 .nbs 文件转换成 Minecraft 存档结构（.schem）或数据包函数（.mcfunction）。

设计要点
--------
1. 所有结果走 stdout，格式为单行 JSON（见 CONTRACT.md 第 3 节）。
2. 日志/进度也走 stdout，每行一个事件，原生侧逐行解析。
3. 不依赖 PyQt6：core.py 里延迟 import 了 gui.utilities_interface 只为一个
   音量换算函数，这里先用一个轻量替身塞进 sys.modules，避免把整个 Qt 拖进来。
4. NBS 文本字段可能是 UTF-8（新版 OBS 导出），pynbs 默认按 cp1252 解码会
   直接抛 UnicodeDecodeError，因此这里替换了解码逻辑。
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import traceback
import time
import types

# ---------------------------------------------------------------- 路径准备
_HERE = os.path.dirname(os.path.abspath(__file__))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

# rootfs 里的 nbs2save 装在 /opt，本地调试时也可能在 /opt/nbs2save_parent。
for _extra in ("/opt", "/opt/nbs2save_parent"):
    if os.path.isdir(_extra) and _extra not in sys.path:
        sys.path.insert(0, _extra)

# 优先使用自带的纯 Python numpy 兼容层（_shim/numpy.py）。
#
# 原因：部分 Android 设备（尤其华为/EMUI 内核）的 seccomp 策略会让 numpy 的原生
# 扩展在初始化时触发被拦截的系统调用，进程直接被 SIGSYS 杀掉（退出码 159），
# 且不留下任何 Python 异常。nbtlib 只把 numpy 当数组容器用（ByteArray/IntArray/
# LongArray），不做数值运算，因此纯 Python 实现完全够用，产物字节级一致。
_SHIM_DIR = os.path.join(_HERE, "_shim")
if os.path.isdir(_SHIM_DIR) and _SHIM_DIR not in sys.path:
    sys.path.insert(0, _SHIM_DIR)


# ---------------------------------------------------------------- NBS 编码兼容
def _patch_pynbs_decoding() -> None:
    """让 pynbs 的字符串读取兼容 UTF-8。

    pynbs 1.1.0 的 Parser.read_string 固定用 cp1252 解码。用 Open Note Block
    Studio 保存的文件里曲名/轨道名常是 UTF-8，cp1252 遇到 0x81/0x8D/0x8F 等
    字节会抛错。这里按 utf-8 → cp1252 → latin-1 的顺序依次尝试。
    """
    import pynbs.file as pynbs_file

    parser_cls = pynbs_file.Parser
    if getattr(parser_cls, "_nbs2droid_patched", False):
        return

    def read_string(self):
        length = self.read_numeric(pynbs_file.INT)
        raw = self.fileobj.read(length)
        for encoding in ("utf-8", "cp1252"):
            try:
                return raw.decode(encoding)
            except UnicodeDecodeError:
                continue
        return raw.decode("latin-1")

    parser_cls.read_string = read_string
    parser_cls._nbs2droid_patched = True


# ---------------------------------------------------------------- 音量换算替身
def _install_volume_shim() -> None:
    """用纯 Python 实现顶替 gui.utilities_interface。

    core.py 在 volume 偏移模式下会 `from ..gui.utilities_interface import
    volume_to_distance`。原模块顶部 import 了 PyQt6，手机上装不了也不需要。
    这里预先注册一个同名模块，把拟合公式搬过来（与原实现数值一致）。
    """
    import math

    a = -2.205685177017e-01
    b = 5.048336923320e+00

    def volume_to_distance(vol_pct: float) -> float:
        if vol_pct >= 100.0:
            return 0.0
        if vol_pct <= 0.0:
            return a + b * 10.0
        return a + b * math.sqrt(100.0 - vol_pct)

    shim = types.ModuleType("nbs2save.gui.utilities_interface")
    shim.volume_to_distance = volume_to_distance
    # core.py 用的是 `from ..gui.utilities_interface import ...`，相对导入会先
    # 解析父包 nbs2save.gui，因此父包也得在 sys.modules 里占好位置。
    if "nbs2save.gui" not in sys.modules:
        parent = types.ModuleType("nbs2save.gui")
        parent.__path__ = []  # 标记为包，允许 `..gui.xxx` 形式
        sys.modules["nbs2save.gui"] = parent
        import nbs2save
        setattr(nbs2save, "gui", parent)
    sys.modules["nbs2save.gui.utilities_interface"] = shim


# ---------------------------------------------------------------- 输出协议
_last_progress = -1
_last_progress_at = 0.0


def emit(payload: dict) -> None:
    """输出一行 JSON 到 stdout 并立即刷新，供原生侧逐行读取。"""
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def emit_log(message: str) -> None:
    emit({"type": "log", "message": message})


def emit_progress(value: int, group_index: int = 0, group_total: int = 1) -> None:
    """输出进度事件，带节流。

    core.process_group 每个 tick 都会回调一次，且百分比是**按组**从 0 走到 100
    的（78 组 × 1195 tick ≈ 十万次回调）。客户端要的是整首歌的进度，所以这里
    换算成全局百分比，并做 200ms 时间节流，把事件量压到几十条。
    """
    global _last_progress, _last_progress_at
    clamped = max(0, min(100, int(value)))
    overall = int((group_index * 100 + clamped) / max(1, group_total))

    now = time.monotonic()
    # 末值（满进度或整组结束）无论节流窗口都放行，避免卡在 99%。
    force = overall >= 100 or clamped >= 100
    if not force and now - _last_progress_at < 0.2:
        return
    _last_progress = overall
    _last_progress_at = now
    emit({"type": "progress", "value": overall})


def emit_error(message: str) -> None:
    emit({"type": "error", "message": message})


# ---------------------------------------------------------------- 默认映射表
def default_instrument_table() -> dict:
    """内置乐器映射：NBS 乐器 ID → 音符盒音色 + 底座方块。

    音色名与方块对照关系沿用项目 constants.py 的默认表，这里额外补上
    中文标签，方便界面直接展示。
    """
    labels = {
        0: "钢琴", 1: "贝斯", 2: "底鼓", 3: "小军鼓", 4: "铜钹",
        5: "吉他", 6: "长笛", 7: "钟琴", 8: "风铃", 9: "木琴",
        10: "铁木琴", 11: "牛铃", 12: "迪吉里杜管", 13: "比特",
        14: "班卓琴", 15: "发光", 16: "铜号", 17: "氧化铜号",
        18: "风化铜号", 19: "铜号锈蚀",
    }
    entries = [
        ("harp", "minecraft:dirt"),
        ("bass", "minecraft:oak_planks"),
        ("basedrum", "minecraft:stone"),
        ("snare", "minecraft:sand"),
        ("hat", "minecraft:glass"),
        ("guitar", "minecraft:white_wool"),
        ("flute", "minecraft:clay"),
        ("bell", "minecraft:gold_block"),
        ("chime", "minecraft:packed_ice"),
        ("xylophone", "minecraft:bone_block"),
        ("iron_xylophone", "minecraft:iron_block"),
        ("cow_bell", "minecraft:soul_sand"),
        ("didgeridoo", "minecraft:pumpkin"),
        ("bit", "minecraft:emerald_block"),
        ("banjo", "minecraft:hay_block"),
        ("pling", "minecraft:glowstone"),
        ("copper_horn", "minecraft:waxed_copper_block"),
        ("copper_horn_exposed", "minecraft:waxed_exposed_copper"),
        ("copper_horn_weathered", "minecraft:waxed_weathered_copper"),
        ("copper_horn_oxidized", "minecraft:waxed_oxidized_copper"),
    ]
    table = {}
    for i, (sound, block) in enumerate(entries):
        table[str(i)] = {"sound": sound, "block": block, "label": labels.get(i, sound)}
    return table


DEFAULT_AUTO_GROUP = {"enabled": True, "stride": 4, "base_coords": [0, 64, 0]}

# 生成模式 / 偏移模式的合法取值（与桌面版 groups_interface.py 的选项顺序一致）
GEN_MODES = ("default", "staircase", "staircase_up")
OFFSET_MODES = ("pan", "volume")

DEFAULT_GROUP_BLOCK = {"base": "minecraft:iron_block", "cover": "minecraft:iron_block"}
DEFAULT_PROJECT_VERSION = "JE_1_20_6"


def default_instrument_config() -> dict:
    """乐器映射配置文件（details 里单独一份，只含乐器）。

    桌面版的乐器表来自「自定义音色」页并随项目保存；安卓版把它拆成独立文件，
    因为音色映射是长期偏好，不该跟着每个项目跑。

    mod_ext 段落记录「拓展音符盒」开关。开启后转换会生成 Extended Note Block
    模组的方块（extendednoteblock:extended_note_block + 方块实体 NBT），
    音色由音符盒正下方的方块决定，可选 128 种 GM 乐器。
    """
    return {
        "version": 2,
        "note": "乐器映射；改完重启应用生效。轨道布局请在「轨道布局」页或用项目文件管理。",
        "mod_ext": {
            "enabled": False,
            # mixed=True：逐音符判断，只有原版表达不了的才用拓展方块
            "mixed": True,
            "version": "",
            "velocity": 100,
            "sustain": 40,
        },
        "instruments": default_instrument_table(),
    }


def default_project() -> dict:
    """新建项目的默认内容，结构与桌面版保存的 JSON 完全一致。

    桌面版格式：{"app_config": {...}, "group_config": {...}}
    """
    return {
        "app_config": {
            "data_version": "JE_1_20_6",
            "input_file": "",
            "type": "schematic",
            "output_file": "output",
            "custom_instruments": [],
        },
        "group_config": {
            "0": {
                "base_coords": ["0", "0", "0"],
                "layers": [0],
                "block": dict(DEFAULT_GROUP_BLOCK),
                "generation_mode": "default",
                "offset_mode": "pan",
            }
        },
    }


# ---------------------------------------------------------------- 乐器配置装载
def load_instrument_config(path: str | None) -> dict:
    """读乐器映射文件；缺失/损坏一律回退默认表，绝不崩。"""
    cfg = default_instrument_config()
    if not path or not os.path.isfile(path):
        return cfg
    try:
        with open(path, "r", encoding="utf-8") as handle:
            raw = json.load(handle)
    except (OSError, ValueError):
        return cfg
    if not isinstance(raw, dict):
        return cfg

    instruments = raw.get("instruments")
    if not isinstance(instruments, dict):
        return cfg

    merged = default_instrument_table()
    for key, value in instruments.items():
        if not isinstance(value, dict):
            continue
        sound = value.get("sound")
        gm = value.get("gm")
        block = value.get("block")
        # 条目必须至少能表达一种音色：原版模式的 sound，或拓展模式的 gm。
        # 早期这里只认 sound，导致「只配了 gm 的拓展条目」被整条丢弃，
        # 结果是所有音符都回退到 gm=0（大钢琴/泥土底座），音色完全不生效。
        has_sound = isinstance(sound, str) and sound
        has_gm = isinstance(gm, int) and 0 <= gm <= 128
        if not has_sound and not has_gm:
            continue
        entry = {"sound": sound if has_sound else "", "block": "", "label": ""}
        if isinstance(block, str) and block.strip():
            entry["block"] = _normalize_block(block, "")
        label = value.get("label")
        entry["label"] = label if isinstance(label, str) else ""
        # 拓展模组字段：gm 是 GM 乐器号（0–128），只在开了模组模式时用到，
        # 但一律原样保留，免得在两种模式间来回切换把配置丢了。
        if has_gm:
            entry["gm"] = gm
        merged[str(key)] = entry
    cfg["instruments"] = merged
    # 兼容三种历史写法：mod_ext（引擎）、modExt（旧界面）、notebetter（早期方案）
    raw_mod = raw.get("mod_ext") or raw.get("modExt") or raw.get("notebetter")
    if isinstance(raw_mod, dict):
        cfg["mod_ext"]["enabled"] = bool(raw_mod.get("enabled"))
        version = raw_mod.get("version")
        if isinstance(version, str):
            cfg["mod_ext"]["version"] = version
        velocity = raw_mod.get("velocity")
        if isinstance(velocity, int) and 1 <= velocity <= 127:
            cfg["mod_ext"]["velocity"] = velocity
        if "mixed" in raw_mod:
            cfg["mod_ext"]["mixed"] = bool(raw_mod.get("mixed"))
        sustain = raw_mod.get("sustain")
        if isinstance(sustain, int) and 1 <= sustain <= 72000:
            cfg["mod_ext"]["sustain"] = sustain
    return cfg


# ---------------------------------------------------------------- 项目文件
def _as_str_coords(raw) -> list:
    """坐标统一成字符串三元组，与桌面版保存格式一致。"""
    if isinstance(raw, (list, tuple)) and len(raw) == 3:
        try:
            return [str(int(raw[0])), str(int(raw[1])), str(int(raw[2]))]
        except (TypeError, ValueError):
            pass
    return ["0", "0", "0"]


def _as_layer_list(raw) -> list:
    """轨道 ID 列表；接受 [0,1] 或 "0,1,3" 两种写法（桌面版导出可能两种都有）。"""
    if isinstance(raw, str):
        text = raw.replace("，", ",")
        parts = [p.strip() for p in text.split(",") if p.strip()]
        result = []
        for part in parts:
            try:
                value = int(part)
            except ValueError:
                continue
            if value >= 0:
                result.append(value)
        return result
    if isinstance(raw, (list, tuple)):
        result = []
        for item in raw:
            try:
                value = int(item)
            except (TypeError, ValueError):
                continue
            if value >= 0:
                result.append(value)
        return result
    return []


def normalize_group(raw: dict, index: int) -> dict:
    """把任意来源的分组配置规整成引擎能用的结构。

    兼容桌面版的字段名与类型（坐标是字符串、layers 是 int 列表、
    block 是 {"base","cover"}），也容忍安卓版界面临时写出的数字坐标。
    """
    if not isinstance(raw, dict):
        raw = {}
    block = raw.get("block") if isinstance(raw.get("block"), dict) else {}
    gen = raw.get("generation_mode")
    if gen not in GEN_MODES:
        gen = "default"
    offset = raw.get("offset_mode")
    if offset not in OFFSET_MODES:
        offset = "pan"
    return {
        "id": index,
        "label": raw.get("label") if isinstance(raw.get("label"), str) else f"分组 {index + 1}",
        "base_coords": _as_str_coords(raw.get("base_coords")),
        "layers": _as_layer_list(raw.get("layers")),
        "block": {
            "base": _normalize_block(block.get("base"), DEFAULT_GROUP_BLOCK["base"]),
            "cover": _normalize_block(block.get("cover"), DEFAULT_GROUP_BLOCK["cover"]),
        },
        "generation_mode": gen,
        "offset_mode": offset,
    }


def normalize_project(raw) -> dict:
    """接受三种输入，统一成标准项目结构：

    1. 桌面版项目文件 {"app_config": {...}, "group_config": {...}}
    2. 只含 group_config 的片段
    3. 安卓版早期格式 {"groups": [...]}（保持向后兼容）
    """
    project = default_project()
    if not isinstance(raw, dict):
        return project

    app = raw.get("app_config") if isinstance(raw.get("app_config"), dict) else {}
    for key in ("data_version", "input_file", "type", "output_file"):
        value = app.get(key)
        if isinstance(value, str):
            project["app_config"][key] = value
    custom = app.get("custom_instruments")
    if isinstance(custom, list):
        project["app_config"]["custom_instruments"] = custom
    # data_version 可能是枚举名字符串（桌面版）或旧版的数字，统一成字符串名
    dv = project["app_config"].get("data_version")
    if dv is not None and not isinstance(dv, str):
        project["app_config"]["data_version"] = DEFAULT_PROJECT_VERSION

    group_src = raw.get("group_config")
    if group_src is None and isinstance(raw.get("groups"), list):
        # 安卓早期格式：groups 是列表，每项自带 id
        group_src = {}
        for i, item in enumerate(raw["groups"]):
            if isinstance(item, dict):
                gid = item.get("id", i)
                group_src[str(gid)] = item

    groups = {}
    if isinstance(group_src, dict):
        for i, (key, value) in enumerate(group_src.items()):
            try:
                gid = int(key)
            except (TypeError, ValueError):
                gid = i
            groups[gid] = value
    elif isinstance(group_src, list):
        for i, value in enumerate(group_src):
            groups[i] = value

    if not groups:
        groups = {0: default_project()["group_config"]["0"]}

    project["group_config"] = groups
    return project


def load_project(path: str | None) -> dict:
    if not path or not os.path.isfile(path):
        return default_project()
    try:
        with open(path, "r", encoding="utf-8") as handle:
            raw = json.load(handle)
    except (OSError, ValueError):
        return default_project()
    return normalize_project(raw)


def sanitize_project(project: dict) -> dict:
    """把项目对象规整成可直接落盘的干净结构。"""
    clean = default_project()
    app = project.get("app_config") if isinstance(project, dict) else {}
    if isinstance(app, dict):
        for key in ("data_version", "input_file", "type", "output_file"):
            value = app.get(key)
            if isinstance(value, str):
                clean["app_config"][key] = value
        custom = app.get("custom_instruments")
        if isinstance(custom, list):
            clean["app_config"]["custom_instruments"] = custom

    groups_src = project.get("group_config") if isinstance(project, dict) else None
    groups = {}
    if isinstance(groups_src, dict):
        for index, (key, value) in enumerate(groups_src.items()):
            try:
                gid = int(key)
            except (TypeError, ValueError):
                gid = index
            groups[gid] = normalize_group(value, gid)
    if not groups:
        groups = {0: normalize_group(default_project()["group_config"]["0"], 0)}
    # 坐标转回字符串，与桌面版落盘格式一致
    clean["group_config"] = {str(gid): g for gid, g in sorted(groups.items())}
    return clean


# ---------------------------------------------------------------- NBS 读取
def read_nbs(path: str):
    if not os.path.isfile(path):
        raise FileNotFoundError(f"找不到文件: {path}")
    _patch_pynbs_decoding()
    import pynbs

    try:
        return pynbs.read(path)
    except Exception as exc:  # 文件损坏/版本不认识等
        raise ValueError(f"读取 NBS 失败: {exc}") from exc


def _layer_name(nbs, layer_id: int) -> str:
    for layer in nbs.layers:
        if layer.id == layer_id:
            return layer.name or f"轨道 {layer_id}"
    return f"轨道 {layer_id}"


def _instrument_names() -> dict:
    return {int(k): v for k, v in {
        0: "harp", 1: "bass", 2: "basedrum", 3: "snare", 4: "hat",
        5: "guitar", 6: "flute", 7: "bell", 8: "chime", 9: "xylophone",
        10: "iron_xylophone", 11: "cow_bell", 12: "didgeridoo",
        13: "bit", 14: "banjo", 15: "pling", 16: "copper_horn",
        17: "copper_horn_exposed", 18: "copper_horn_weathered",
        19: "copper_horn_oxidized",
    }.items()}


# ---------------------------------------------------------------- 分组构造
def build_groups(nbs, project: dict) -> dict:
    """把项目里的 group_config 转成 nbs2save 期望的 GROUP_CONFIG。

    与桌面版行为对齐：以用户配置为准，**不做自动摊开**。桌面版新建项目时
    group_config 里只有一个 {0: layers=[0]}，用户自己在表格里加组；
    安卓版沿用同样逻辑，避免悄悄替用户改布局。
    仅当配置里的轨道全部不在本曲中时，才按单轨兜底，防止生成空结构。
    """
    layers_used = sorted({note.layer for note in nbs.notes})
    if not layers_used:
        raise ValueError("这个 NBS 里没有任何音符")
    valid = set(layers_used)

    raw_groups = (project or {}).get("group_config") or {}
    items = []
    if isinstance(raw_groups, dict):
        items = list(raw_groups.items())
    elif isinstance(raw_groups, list):
        items = list(enumerate(raw_groups))

    groups = {}
    for order, (key, raw) in enumerate(items):
        try:
            gid = int(key)
        except (TypeError, ValueError):
            gid = order
        group = normalize_group(raw, gid)
        keep = [layer for layer in group["layers"] if layer in valid]
        if not keep:
            continue
        coords = group["base_coords"]
        groups[gid] = {
            "base_coords": (coords[0], coords[1], coords[2]),
            "layers": keep,
            "block": {"base": group["block"]["base"], "cover": group["block"]["cover"]},
            "generation_mode": group["generation_mode"],
            "offset_mode": group["offset_mode"],
        }

    if not groups:
        # 兜底：配置里的轨道在这首歌里一个都没有，按每条轨道单组拆开，
        # 否则生成出来是空的。用 Z 轴拉开距离避免位置冲突。
        for i, layer in enumerate(layers_used):
            groups[i] = {
                "base_coords": ("0", "0", str(i * 4)),
                "layers": [layer],
                "block": dict(DEFAULT_GROUP_BLOCK),
                "generation_mode": "default",
                "offset_mode": "pan",
            }
    return groups


def _normalize_block(value, fallback: str) -> str:
    if not isinstance(value, str) or not value.strip():
        return fallback
    text = value.strip()
    return text if ":" in text else "minecraft:" + text


# ---------------------------------------------------------------- 乐器映射注入
def apply_instrument_overrides(cfg: dict, version_name: str = "") -> None:
    """把配置里的乐器映射写进 nbs2save 的常量表。

    nbs2save 的 get_note_block_info 从 constants.INSTRUMENT_MAPPING /
    INSTRUMENT_BLOCK_MAPPING 读默认值，这两个是模块级 dict，直接原地改即可。

    开了拓展音符盒模式后不再走这条链路：音色由音符盒正下方的方块决定，
    见 extended_note_block.py 与 ExtendedNoteBlockStrategy。
    """
    from nbs2save.core import constants

    if (cfg.get("mod_ext") or {}).get("enabled"):
        return
    instruments = cfg.get("instruments") or {}
    for key, entry in instruments.items():
        try:
            ident = int(key)
        except (TypeError, ValueError):
            continue
        sound = entry.get("sound")
        block = entry.get("block")
        if isinstance(sound, str) and sound:
            constants.INSTRUMENT_MAPPING[ident] = sound
        if isinstance(block, str) and block:
            constants.INSTRUMENT_BLOCK_MAPPING[ident] = block


def build_mod_extender(cfg: dict, version_name: str = "") -> object:
    """构造拓展音符盒的生成策略；未开启时返回 None。"""
    mod = cfg.get("mod_ext") or {}
    if not mod.get("enabled"):
        return None
    from nbs2save.core.extended_note_block import BLOCK_TO_GM
    from nbs2save.core.extended_note_block_strategy import ExtendedNoteBlockStrategy

    # NBS 乐器 ID → GM 乐器号。用户在音色页给每个 NBS ID 指定一个 GM 音色，
    # 没指定的沿用默认映射（0–15 对应原版那批，正好落在 GM 前段）。
    mapping = {}
    for key, entry in (cfg.get("instruments") or {}).items():
        try:
            ident = int(key)
        except (TypeError, ValueError):
            continue
        gm = entry.get("gm")
        if not isinstance(gm, int) or not 0 <= gm <= 128:
            block = entry.get("block")
            gm = BLOCK_TO_GM.get(block)
        if isinstance(gm, int):
            mapping[ident] = gm
    # 混合模式：只在原版表达不了时才用拓展方块。开关叫 mixed，
    # 老项目没有这个键则按全拓展处理，保持向后兼容。
    auto = bool(mod.get("mixed", True))
    force = []
    for key, entry in (cfg.get("instruments") or {}).items():
        try:
            ident = int(key)
        except (TypeError, ValueError):
            continue
        if entry.get("ext"):
            force.append(ident)
    return ExtendedNoteBlockStrategy(
        instrument_map=mapping,
        velocity=int(mod.get("velocity") or 100),
        sustain=int(mod.get("sustain") or 40),
        auto=auto,
        force_ext_ids=force,
        target_version=version_name,
    )


# ---------------------------------------------------------------- 子命令
# 原版音符盒自带的音色 ID；之外的音色只有拓展音符盒才有。
INSTRUMENT_MAPPING_KEYS = tuple(range(20))


def cmd_inspect(args) -> int:
    try:
        nbs = read_nbs(args.nbs)
    except Exception as exc:
        emit_error(str(exc))
        return 1

    notes = list(nbs.notes)
    if not notes:
        emit_error("这个 NBS 里没有任何音符")
        return 1

    per_layer: dict[int, list] = {}
    for note in notes:
        per_layer.setdefault(note.layer, []).append(note)

    layer_info = []
    for layer_id in sorted(per_layer):
        layer_notes = per_layer[layer_id]
        layer_info.append({
            "id": layer_id,
            "name": _layer_name(nbs, layer_id),
            "notes": len(layer_notes),
            "instruments": sorted({n.instrument for n in layer_notes}),
        })

    instrument_counts: dict[int, int] = {}
    for note in notes:
        instrument_counts[note.instrument] = instrument_counts.get(note.instrument, 0) + 1
    names = _instrument_names()
    # 每个音色的音高范围：界面据此判断哪些音只有拓展音符盒才能如实还原。
    # 原版音符盒只能发 NBS key 33–57（note 0–24），超出就被压成最低音。
    key_stats: dict[int, list] = {}
    vanilla_ids = set(INSTRUMENT_MAPPING_KEYS)
    for note in notes:
        stat = key_stats.setdefault(note.instrument, [note.key, note.key])
        stat[0] = min(stat[0], note.key)
        stat[1] = max(stat[1], note.key)

    instruments = []
    for ident, count in sorted(instrument_counts.items(), key=lambda kv: -kv[1]):
        low, high = key_stats.get(ident, [0, 0])
        instruments.append({
            "id": ident,
            "name": names.get(ident, f"自定义{ident}"),
            "count": count,
            "key_min": int(low),
            "key_max": int(high),
            # 原版 16 音色之外：只有模组才有这种音色
            "vanilla": ident in vanilla_ids,
            # 有音符落在原版音域（33–57）之外：只有模组才能保住音高
            "needs_ext": ident not in vanilla_ids or low < 33 or high > 57,
            # 原版音域内音符数量，帮助用户判断值不值得开混合模式
            "in_range": sum(1 for n in notes
                            if n.instrument == ident and 33 <= n.key <= 57),
        })

    tempo = float(nbs.header.tempo or 0)
    header = nbs.header
    payload = {
        "ok": True,
        "name": header.song_name or "未命名",
        "author": header.song_author or "",
        "description": header.description or "",
        "tempo": tempo,
        "length": int(header.song_length or 0),
        "duration_seconds": round((header.song_length or 0) / tempo, 1) if tempo else 0,
        "notes": len(notes),
        "layers": len(per_layer),
        "layer_info": layer_info,
        "instruments": instruments,
        "key_range": [min(n.key for n in notes), max(n.key for n in notes)],
        "pan_range": [min(n.panning for n in notes), max(n.panning for n in notes)],
        "has_custom_instruments": len(getattr(nbs, "instruments", []) or []) > 0,
    }

    # 整首试听需要每个音符的 tick/key/instrument/velocity。
    # 默认不输出，避免 inspect 结果无谓变大。
    if getattr(args, "with_notes", False):
        total_ticks = int(header.song_length or 0) or 1
        payload["note_list"] = [
            {
                "t": int(n.tick),
                "k": int(n.key),
                "i": int(n.instrument),
                "l": int(n.layer),
                "v": int(getattr(n, "velocity", 0) or 0),
            }
            for n in notes
        ]
        payload["total_ticks"] = total_ticks

    emit(payload)
    return 0


def cmd_convert(args) -> int:
    # 每一步都往 stderr 打标记：Android 上进程被信号杀掉时 stdout 可能来不及
    # 刷新，但 stderr 立即写入的痕迹能帮助定位到底死在哪一步。
    def stage(name: str) -> None:
        sys.stderr.write(f"[stage] {name}\n")
        sys.stderr.flush()

    stage("start")
    try:
        nbs = read_nbs(args.nbs)
    except Exception as exc:
        emit_error(str(exc))
        return 1
    stage("nbs-read")

    project = load_project(args.project)
    instr_cfg = load_instrument_config(args.instruments)
    try:
        groups = build_groups(nbs, project)
    except Exception as exc:
        emit_error(str(exc))
        return 1
    stage(f"groups-built:{len(groups)}")

    # 导入放在读文件之后：numpy 等模块首次加载要半秒，别让用户以为没反应。
    _install_volume_shim()
    stage("shim-ready")

    wanted_version = args.version or project.get("app_config", {}).get("data_version") or ""
    apply_instrument_overrides(instr_cfg, wanted_version)
    stage("instrument-overrides")

    # 拓展音符盒模式：模组只发布在特定版本上，版本不对生成的结构进游戏
    # 只会是一堆普通方块，等于白转，所以这里直接拦下来。
    mod_cfg = instr_cfg.get("mod_ext") or {}
    mod_enabled = bool(mod_cfg.get("enabled"))
    if mod_enabled:
        from nbs2save.core.extended_note_block import (
            SUPPORTED_VERSIONS, normalize_version, version_supported,
        )
        plain = normalize_version(wanted_version)
        if not version_supported(plain):
            emit_error(
                f"拓展音符盒模组只支持 Minecraft {' / '.join(SUPPORTED_VERSIONS)}，"
                f"当前选择的是 {plain or '未知版本'}。"
                "请在创作页换成受支持的版本，或在音色页关闭拓展音符盒。")
            return 1
        if (args.mode or project.get("app_config", {}).get("type")) == "mcfunction":
            emit_error("拓展音符盒需要写成方块实体，只能导出 Schematic（.schem）。")
            return 1

    # 关键诊断点：numpy 是在这条 import 链里被加载的。
    # Android 上若在此之后进程被 SIGSYS 杀掉，说明是原生扩展初始化触雷。
    from nbs2save.core.constants import MINECRAFT_VERSIONS, schematic_version_from_name
    stage("import-constants")
    from nbs2save.core.core import GroupProcessor
    stage("import-core")
    from nbs2save.core.mcfunction import McFunctionOutputStrategy
    from nbs2save.core.schematic import SchematicOutputStrategy
    from nbs2save.core.extended_note_block_strategy import ExtendedNoteBlockStrategy
    stage("import-schematic")

    version = schematic_version_from_name(wanted_version) if wanted_version else None
    if version is None:
        version = MINECRAFT_VERSIONS[0]

    output_base = args.out
    os.makedirs(os.path.dirname(os.path.abspath(output_base)) or ".", exist_ok=True)

    mode = args.mode or project.get("app_config", {}).get("type") or "schematic"
    generate_config = {
        "data_version": version,
        "input_file": args.nbs,
        "type": mode,
        "output_file": output_base,
        "custom_instruments": [],
    }
    mod_strategy = build_mod_extender(instr_cfg, args.version or "")

    state = {"group": 0, "total": max(1, len(groups))}

    def log_callback(message: str) -> None:
        emit_log(str(message))

    def progress_callback(value: int) -> None:
        emit_progress(value, state["group"], state["total"])

    class _Processor(GroupProcessor):
        def __init__(self):
            super().__init__(list(nbs.notes), int(nbs.header.song_length or 0),
                             generate_config, groups)
            self.set_log_callback(log_callback)
            self.set_progress_callback(progress_callback)

        def _process_groups(self):
            # 记录当前处理到第几组，供 progress_callback 换算全局百分比。
            for index, (group_id, config) in enumerate(self.group_config.items()):
                state["group"] = index
                self.log(f"\n>> 处理轨道组 {group_id}:")
                self.log(f"├─ 包含轨道: {config['layers']}")
                self.log(f"├─ 基准坐标: {config['base_coords']}")
                self.log(f"├─ 方块配置: {config['block']}")
                self.log(f"└─ 生成模式: {config.get('generation_mode', 'default')}")
                self.base_x, self.base_y, self.base_z = map(int, config["base_coords"])
                self.base_block = config["block"]["base"]
                self.cover_block = config["block"]["cover"]
                self.generation_mode = config.get("generation_mode", "default")
                self.offset_mode = config.get("offset_mode", "pan")
                self.layers = set(config["layers"])
                from collections import defaultdict
                self.tick_status = defaultdict(lambda: {"left": False, "right": False})
                self._warned_zero_panning = False
                group_strategy = self._pick_strategy_for_group(self.generation_mode)
                if group_strategy is not self.output_strategy:
                    self._switch_strategy(group_strategy)
                self.load_notes(self.all_notes)
                if self.notes:
                    self.log(f"   ├─ 发现音符数量: {len(self.notes)}")
                    self.log(f"   └─ 组内最大tick: {self.group_max_tick}")
                else:
                    self.log("   └─ 警告: 未找到该组的音符")
                self.process_group()
            state["group"] = len(self.group_config)

        def _pick_strategy_for_group(self, generation_mode):
            # 拓展音符盒模式始终用同一个策略；阶梯布局的差异由基类按
            # generation_mode 处理，不能在这里被换回普通音符盒策略。
            if mod_strategy is not None:
                return mod_strategy
            # 阶梯模式只在 schematic 下有实现；选了 mcfunction 就退回水平布局。
            if mode == "mcfunction":
                return McFunctionOutputStrategy()
            return super()._pick_strategy_for_group(generation_mode)

    stage("before-process")
    try:
        processor = _Processor()
        if mod_strategy is not None:
            processor.set_output_strategy(mod_strategy)
        else:
            processor.set_output_strategy(
                McFunctionOutputStrategy() if mode == "mcfunction" else SchematicOutputStrategy()
            )
        emit_log(f"开始转换：{os.path.basename(args.nbs)}")
        emit_log(f"轨道组数量：{len(groups)}，输出格式：{mode}")
        processor.process()
        stage("after-process")
    except Exception as exc:
        emit({"type": "error", "message": f"{exc}"})
        emit_log(traceback.format_exc())
        return 1

    # 找实际产物：schem 由 mcschematic 落盘时要带 .schem 后缀。
    produced = None
    for candidate in (output_base + ".schem", output_base + ".mcfunction", output_base):
        if os.path.isfile(candidate):
            produced = candidate
            break
    if produced is None:
        emit_error("转换完成但没找到输出文件")
        return 1

    stage("before-count")
    import nbtlib  # 只为了统计方块数，失败也不影响结果
    blocks = 0
    try:
        if produced.endswith(".schem"):
            parsed = nbtlib.load(produced)
            blocks = sum(1 for b in parsed["BlockData"] if int(b) != 0)
        else:
            with open(produced, "r", encoding="utf-8") as handle:
                blocks = sum(1 for line in handle if line.strip())
    except Exception:
        pass

    stage("done")
    emit({
        "type": "done",
        "file": produced,
        "size": os.path.getsize(produced),
        "blocks": blocks,
    })
    return 0


def cmd_defaultconfig(args) -> int:
    """写出乐器映射默认文件。"""
    target = args.out
    os.makedirs(os.path.dirname(os.path.abspath(target)) or ".", exist_ok=True)
    with open(target, "w", encoding="utf-8") as handle:
        json.dump(default_instrument_config(), handle, ensure_ascii=False, indent=2)
    emit({"ok": True, "file": target})
    return 0


def cmd_defaultproject(args) -> int:
    target = args.out
    os.makedirs(os.path.dirname(os.path.abspath(target)) or ".", exist_ok=True)
    with open(target, "w", encoding="utf-8") as handle:
        json.dump(default_project(), handle, ensure_ascii=False, indent=2)
    emit({"ok": True, "file": target})
    return 0


def cmd_normalizeproject(args) -> int:
    """读取任意来源的项目文件，规整后另存。用于兼容桌面版导出的配置。"""
    project = load_project(args.src)
    clean = sanitize_project(project)
    target = args.out
    os.makedirs(os.path.dirname(os.path.abspath(target)) or ".", exist_ok=True)
    with open(target, "w", encoding="utf-8") as handle:
        json.dump(clean, handle, ensure_ascii=False, indent=2)
    emit({"ok": True, "file": target, "groups": len(clean["group_config"])})
    return 0


def cmd_versions(args) -> int:
    from nbs2save.core.constants import MINECRAFT_VERSIONS

    emit({"ok": True, "versions": [v.name for v in MINECRAFT_VERSIONS]})
    return 0


def cmd_presets(args) -> int:
    """拓展音符盒（Extended Note Block）的 GM 乐器表；界面据此一键填充。"""
    from nbs2save.core.extended_note_block import SUPPORTED_VERSIONS, all_presets

    emit({
        "ok": True,
        "supportedVersions": list(SUPPORTED_VERSIONS),
        "presets": all_presets(),
    })
    return 0


def cmd_exportinstruments(args) -> int:
    """导出音色清单。

    拓展音符盒模式：写一份可直接查阅的 GM 映射表（JSON）。
    普通模式：写乐器映射清单，便于备份或分享给桌面版。
    """
    from nbs2save.core.extended_note_block import GM_INSTRUMENTS

    cfg = load_instrument_config(args.instruments)
    mod = cfg.get("mod_ext") or {}
    target = args.out
    os.makedirs(os.path.dirname(os.path.abspath(target)) or ".", exist_ok=True)

    if mod.get("enabled"):
        by_gm = {gm: (block, name) for gm, block, name in GM_INSTRUMENTS}
        rows = []
        for key, entry in (cfg.get("instruments") or {}).items():
            try:
                ident = int(key)
            except (TypeError, ValueError):
                continue
            gm = entry.get("gm")
            if not isinstance(gm, int):
                continue
            block, name = by_gm.get(gm, (entry.get("block", ""), ""))
            rows.append({
                "nbs_id": ident,
                "gm": gm,
                "name": entry.get("label") or name,
                "block": block,
            })
        payload = {
            "format": "nbs2droid.extendednoteblock",
            "minecraft": mod.get("version", ""),
            "velocity": mod.get("velocity", 100),
            "sustain": mod.get("sustain", 40),
            "instruments": rows,
        }
    else:
        payload = {"format": "nbs2droid.instruments", "instruments": cfg.get("instruments") or {}}

    with open(target, "w", encoding="utf-8") as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    emit({"ok": True, "file": target, "count": len(payload.get("instruments") or [])})
    return 0


# ---------------------------------------------------------------- 入口
def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="nbs2droid", add_help=True)
    sub = parser.add_subparsers(dest="command", required=True)

    inspect_p = sub.add_parser("inspect")
    inspect_p.add_argument("--nbs", required=True)
    inspect_p.add_argument("--with-notes", action="store_true",
                           help="附带全部音符（供界面整首试听）")
    inspect_p.set_defaults(func=cmd_inspect)

    convert_p = sub.add_parser("convert")
    convert_p.add_argument("--nbs", required=True)
    convert_p.add_argument("--project", default="", help="项目文件（含轨道布局）")
    convert_p.add_argument("--instruments", default="", help="乐器映射文件")
    convert_p.add_argument("--out", required=True)
    convert_p.add_argument("--mode", default="", choices=["", "schematic", "mcfunction"])
    convert_p.add_argument("--version", default="")
    convert_p.set_defaults(func=cmd_convert)

    default_p = sub.add_parser("defaultconfig")
    default_p.add_argument("--out", required=True)
    default_p.set_defaults(func=cmd_defaultconfig)

    pj = sub.add_parser("defaultproject")
    pj.add_argument("--out", required=True)
    pj.set_defaults(func=cmd_defaultproject)

    norm = sub.add_parser("normalizeproject")
    norm.add_argument("--in", dest="src", required=True)
    norm.add_argument("--out", required=True)
    norm.set_defaults(func=cmd_normalizeproject)

    versions_p = sub.add_parser("versions")
    versions_p.set_defaults(func=cmd_versions)

    presets_p = sub.add_parser("presets")
    presets_p.add_argument("--version", default="")
    presets_p.set_defaults(func=cmd_presets)

    exp_p = sub.add_parser("exportinstruments")
    exp_p.add_argument("--instruments", default="")
    exp_p.add_argument("--out", required=True)
    exp_p.set_defaults(func=cmd_exportinstruments)

    return parser


def main(argv=None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return args.func(args)
    except Exception as exc:
        emit_error(f"{type(exc).__name__}: {exc}")
        emit_log(traceback.format_exc())
        return 1


if __name__ == "__main__":
    sys.exit(main())
