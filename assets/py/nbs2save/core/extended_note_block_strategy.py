"""拓展音符盒的 schematic 生成策略。

单独成文件是为了避开导入顺序：``extended_note_block.py`` 是纯数据表，
``schematic.py`` 依赖它才不会形成循环。
"""

from __future__ import annotations

from mcschematic import MCSchematic

from .constants import INSTRUMENT_MAPPING
from .custom_instruments import get_note_block_info
from .extended_note_block import (
    NBS_KEY_TO_MIDI, VANILLA_TO_GM, build_extended_block, GM_TO_BLOCK,
)
from .schematic import SchematicOutputStrategy

# 原版音符盒能表达的 NBS key 范围（33–57 对应 note 0–24）。
VANILLA_MIN_KEY = 33
VANILLA_MAX_KEY = 57

# 原版音符盒音色：0–19 全都在表里。
#
# 但 ID 16–19 的铜号是 1.21 才新增的，目标版本是 1.20.1 时写
# instrument=copper_horn 是无效属性，音符盒会退回默认音色。
# 所以混音判断按目标版本动态决定，见 vanilla_instruments_for()。
ALL_VANILLA_INSTRUMENTS = frozenset(INSTRUMENT_MAPPING.keys())

# 1.20.1 里真正可用的原版音色（不含铜号）
VANILLA_INSTRUMENTS_1_20 = frozenset(range(16))


def vanilla_instruments_for(version):
    """按目标版本返回可用的原版音色集合。

    1.21+ 支持铜号（ID 16–19），1.20.x 不支持。
    """
    text = str(version or "").replace("JE_", "").replace("_", ".")

    # 取出主版本号和第二段，判断是否 >= 1.21
    parts = []
    for piece in text.split("."):
        digits = "".join(ch for ch in piece if ch.isdigit())
        if digits:
            parts.append(int(digits))
    if not parts:
        return VANILLA_INSTRUMENTS_1_20

    major = parts[0]
    minor = parts[1] if len(parts) > 1 else 0
    # 1.21+ 与 26.x 之后的版本线都支持铜号
    if major > 1 or (major == 1 and minor >= 21):
        return ALL_VANILLA_INSTRUMENTS
    return VANILLA_INSTRUMENTS_1_20


class ExtendedNoteBlockStrategy(SchematicOutputStrategy):
    """把音符盒写成拓展音符盒（含方块实体 NBT）。

    只覆盖 ``write_note``：时钟、走线、声像平台和普通版完全一致，
    布局、坐标和阶梯模式因此可以原样复用。
    """

    def __init__(self, instrument_map=None, velocity=100, sustain=40,
                 auto=False, force_ext_ids=None, target_version=""):
        super().__init__()
        self.instrument_map = dict(instrument_map or {})
        self.velocity = int(velocity)
        self.sustain = int(sustain)
        # auto=True：混合模式，逐音符判断用原版还是拓展音符盒
        self.auto = bool(auto)
        # 用户明确指定要用拓展音色的 NBS ID
        self.force_ext_ids = set(force_ext_ids or ())
        # 目标游戏版本决定哪些原版音色真的可用（铜号要 1.21+）
        self.vanilla_instruments = vanilla_instruments_for(target_version)
        self.ext_count = 0

    def write_note(self, processor, note):
        """写一个音符。

        混合模式（auto=True）下按音符逐个决定用哪种方块：

        * 音色在原版 16 种之内、且音高在原版能表达的 25 个半音内
          → 写普通音符盒，玩家不装模组也听得到；
        * 音色只有拓展音符盒才有（自定义音色、GM 乐器）
          → 写拓展音符盒；
        * 音高超出原版音域（NBS key 不在 33–57）
          → 写拓展音符盒，保住音高不被压扁。

        关闭混合模式时（旧行为）所有音符都写拓展音符盒。
        """
        tick_x, y, z_pos = processor.get_note_position(note)
        use_ext, gm = self.decide(note)

        if not use_ext:
            # 原版音符盒：沿用 nbs2save 原有的音色/下压块/音高映射
            instrument, base_block, note_pitch = get_note_block_info(note, processor.config)
            self.schem.setBlock(
                (tick_x, y, z_pos),
                f"minecraft:note_block[note={note_pitch},instrument={instrument}]",
            )
            self.schem.setBlock((tick_x, y - 1, z_pos), base_block)
            if self.is_sand_block(base_block):
                self.schem.setBlock((tick_x, y - 2, z_pos), "minecraft:barrier")
            return

        base_block = GM_TO_BLOCK.get(gm, GM_TO_BLOCK[0])

        # NBS key → MIDI：key 33 → note 0 → F#3 → MIDI 54，故 MIDI = key + 21。
        # 拓展音符盒存完整 MIDI（0–127），NBS 的 key 0–87 全部能如实还原。
        midi_note = max(0, min(127, int(note.key) + NBS_KEY_TO_MIDI))
        velocity = int(getattr(note, "velocity", 0) or 0)
        if velocity <= 0 or velocity > 127:
            velocity = self.velocity

        sustain = self._sustain_for(processor, note)
        fade_out = min(10, max(0, sustain // 3))

        self.schem.setBlock(
            (tick_x, y, z_pos),
            build_extended_block(gm, midi_note, velocity, sustain,
                                 fade_in=0, fade_out=fade_out),
        )
        self.schem.setBlock((tick_x, y - 1, z_pos), base_block)
        if self.is_sand_block(base_block):
            self.schem.setBlock((tick_x, y - 2, z_pos), "minecraft:barrier")
        self.ext_count += 1

    # 红石链固定 10 NBS tick/秒；拓展音符盒的 sustainTime 单位是 20tps 的游戏刻。
    NBS_TICKS_PER_SECOND = 10.0
    GAME_TICKS_PER_SECOND = 20.0

    def build_gap_table(self, processor):
        """按 layer 记录「本音符到同层下一个音符的间隔」（NBS tick）。

        拓展音符盒的 sustainTime 是音量持续多久，不是采样长度。
        所有音符都写同一个大值（默认 2 秒）会让密集段落互相糊住，
        听感发闷、音头糊成一片。用同层相邻音符的间隔当延音时长，
        才是真正的连奏/断奏：短音符短延音，长音符才拖满。
        """
        table = {}
        by_layer = {}
        # 必须用 all_notes（整首歌），不能用 processor.notes：
        # processor.notes 只是当前组的音符，而同一个策略实例会被 6 个组复用，
        # 缓存第一组算出来的表，后面 5 组就全查不到、统统回退到最长延音。
        for other in processor.all_notes:
            by_layer.setdefault(other.layer, []).append(other.tick)
        for layer, ticks in by_layer.items():
            ticks = sorted(set(ticks))
            for i, tick in enumerate(ticks):
                # 同 tick 有多个音符时，间隔取 0（很短），统一给最小延音
                nxt = ticks[i + 1] if i + 1 < len(ticks) else None
                table[(layer, tick)] = (nxt - tick) if nxt is not None else self.MAX_GAP_TICKS
        return table

    MAX_GAP_TICKS = 60          # 尾音上限：6 秒（10 tick/秒 × 6）
    MIN_SUSTAIN = 3             # 最短延音，避免完全听不见
    MAX_SUSTAIN = 240           # 12 秒，够长音拖住

    def _sustain_for(self, processor, note):
        table = getattr(self, "_gap_table", None)
        if table is None:
            table = self.build_gap_table(processor)
            self._gap_table = table
        gap = table.get((note.layer, note.tick), self.MAX_GAP_TICKS)
        seconds = gap / self.NBS_TICKS_PER_SECOND
        sustain = int(round(seconds * self.GAME_TICKS_PER_SECOND))
        # 插槽里的音符本身也是一段乐音，给一点最小值，音尾自然衰减
        if sustain < self.MIN_SUSTAIN:
            sustain = self.MIN_SUSTAIN
        return min(self.MAX_SUSTAIN, sustain)

    def decide(self, note):
        """决定这个音符用原版还是拓展方块，返回 (use_ext, gm)。"""
        gm = self.instrument_map.get(note.instrument)
        if gm is None:
            # 没配置时的兜底：原版音色按语义选最接近的 GM 乐器，
            # 不能直接拿 NBS ID 当 GM 号（两者编号体系完全不同）。
            gm = VANILLA_TO_GM.get(note.instrument)
        if gm is None:
            # 真正的自定义音色（NBS ID > 19 且用户没配 GM）：
            # 用 GM 1 号明亮钢琴兜底，比随便取一个编号可靠。
            gm = 0

        if not self.auto:
            return True, gm

        # 原版模式自己能表达音高（key 33–57 → note 0–24）才可能用原版
        key_in_vanilla_range = VANILLA_MIN_KEY <= int(note.key) <= VANILLA_MAX_KEY
        # 音色必须在目标版本的原版音色表里
        instrument_known = note.instrument in self.vanilla_instruments
        if key_in_vanilla_range and instrument_known:
            return False, gm
        return True, gm

    def finalize(self, processor):
        super().finalize(processor)
        if self.auto:
            processor.log(f"   └─ 拓展音符盒: {self.ext_count} 个（其余为原版音符盒）")
