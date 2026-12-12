"""Extended Note Block（Fabric 模组）拓展音符盒支持。

模组：atemukesu/ExtendedNoteBlock，mod id ``extendednoteblock``，
发布在 Modrinth，当前支持 Minecraft 1.20.1 与 1.21.1（Fabric）。

它的工作方式与原版音符盒完全不同：

* 方块是 ``extendednoteblock:extended_note_block``（BlockWithEntity），
  方块状态只有 ``powered`` 和 ``pitch``（一个八度内的 12 个音名）；
* 真正的音高、力度、延音等存在**方块实体** NBT 里：
  ``note``（MIDI 0–127）、``velocity``（0–127）、``sustainTime`` 等；
* 音色不看音符盒的 ``instrument`` 属性，而是读**正下方方块**的 ID，
  到 ``InstrumentMap`` 里查 GM 乐器号（0–127，外加 128 军鼓组）。

因此生成这种结构必须写 block entity，而不是普通的 ``note_block[instrument=...]``。
mcschematic 的 ``setBlock`` 支持 ``id[state]{nbt}`` 形式的 block entity 字符串，
``{}`` 里的内容会被原样解析成 NBT 合并进 ``BlockEntities`` 列表。
"""

from __future__ import annotations

# 模组目前发布的目标版本（Modrinth game_versions）。
SUPPORTED_VERSIONS = ("1.20.1", "1.21.1")

BLOCK_ID = "extendednoteblock:extended_note_block"

# NBS key → MIDI 音高的固定偏移。
#
# 原版映射把 NBS key 33 写成音符盒 note=0，而 note=0 发出 F#3（MIDI 54），
# 所以 MIDI = key + 21。原版音域只有 25 个半音（note 0–24，即 key 33–57）；
# 拓展音符盒存的是完整 MIDI（0–127），对应 NBS key 0–106，
# 因此 NBS 支持的全部 key（0–87）都能如实还原，不受八度限制。
NBS_KEY_TO_MIDI = 21

# 一个八度内的 12 个音名，方块状态 pitch 取这些值。
_PITCH_NAMES = ("c", "cs", "d", "ds", "e", "f", "fs", "g", "gs", "a", "as", "b")

# GM 乐器号 → (底座方块, 音色名)，顺序与模组 InstrumentMap 一致。
GM_INSTRUMENTS = (
    (0, "minecraft:dirt", "Acoustic Grand Piano"),
    (1, "minecraft:coarse_dirt", "Bright Acoustic Piano"),
    (2, "minecraft:podzol", "Electric Grand Piano"),
    (3, "minecraft:rooted_dirt", "Honky-tonk Piano"),
    (4, "minecraft:clay", "Electric Piano 1"),
    (5, "minecraft:terracotta", "Electric Piano 2"),
    (6, "minecraft:moss_block", "Harpsichord"),
    (7, "minecraft:red_nether_bricks", "Clavinet"),
    (8, "minecraft:light_blue_concrete", "Celesta"),
    (9, "minecraft:polished_diorite", "Glockenspiel"),
    (10, "minecraft:amethyst_block", "Music Box"),
    (11, "minecraft:iron_block", "Vibraphone"),
    (12, "minecraft:oak_planks", "Marimba"),
    (13, "minecraft:bone_block", "Xylophone"),
    (14, "minecraft:gold_block", "Tubular Bells"),
    (15, "minecraft:hay_block", "Dulcimer"),
    (16, "minecraft:beehive", "Drawbar Organ"),
    (17, "minecraft:dried_kelp_block", "Percussive Organ"),
    (18, "minecraft:netherrack", "Rock Organ"),
    (19, "minecraft:quartz_block", "Church Organ"),
    (20, "minecraft:mushroom_stem", "Reed Organ"),
    (21, "minecraft:bookshelf", "Accordion"),
    (22, "minecraft:bricks", "Harmonica"),
    (23, "minecraft:mud_bricks", "Tango Accordion"),
    (24, "minecraft:oak_log", "Acoustic Guitar (nylon)"),
    (25, "minecraft:white_wool", "Acoustic Guitar (steel)"),
    (26, "minecraft:shroomlight", "Electric Guitar (jazz)"),
    (27, "minecraft:sea_lantern", "Electric Guitar (clean)"),
    (28, "minecraft:soul_sand", "Electric Guitar (muted)"),
    (29, "minecraft:blackstone", "Overdriven Guitar"),
    (30, "minecraft:obsidian", "Distortion Guitar"),
    (31, "minecraft:glass", "Guitar Harmonics"),
    (32, "minecraft:oak_wood", "Acoustic Bass"),
    (33, "minecraft:spruce_planks", "Electric Bass (finger)"),
    (34, "minecraft:birch_planks", "Electric Bass (pick)"),
    (35, "minecraft:jungle_planks", "Fretless Bass"),
    (36, "minecraft:acacia_planks", "Slap Bass 1"),
    (37, "minecraft:dark_oak_planks", "Slap Bass 2"),
    (38, "minecraft:purpur_block", "Synth Bass 1"),
    (39, "minecraft:purpur_pillar", "Synth Bass 2"),
    (40, "minecraft:cherry_planks", "Violin"),
    (41, "minecraft:mangrove_planks", "Viola"),
    (42, "minecraft:crimson_planks", "Cello"),
    (43, "minecraft:warped_planks", "Contrabass"),
    (44, "minecraft:chiseled_stone_bricks", "Tremolo Strings"),
    (45, "minecraft:melon", "Pizzicato Strings"),
    (46, "minecraft:smooth_sandstone", "Orchestral Harp"),
    (47, "minecraft:stone", "Timpani"),
    (48, "minecraft:calcite", "String Ensemble 1"),
    (49, "minecraft:light_gray_wool", "String Ensemble 2"),
    (50, "minecraft:end_stone", "Synth Strings 1"),
    (51, "minecraft:end_stone_bricks", "Synth Strings 2"),
    (52, "minecraft:soul_soil", "Choir Aahs"),
    (53, "minecraft:cyan_wool", "Voice Oohs"),
    (54, "minecraft:sculk", "Synth Voice"),
    (55, "minecraft:ancient_debris", "Orchestra Hit"),
    (56, "minecraft:waxed_cut_copper", "Trumpet"),
    (57, "minecraft:waxed_exposed_cut_copper", "Trombone"),
    (58, "minecraft:waxed_copper_block", "Tuba"),
    (59, "minecraft:waxed_weathered_cut_copper", "Muted Trumpet"),
    (60, "minecraft:copper_ore", "French Horn"),
    (61, "minecraft:waxed_oxidized_copper", "Brass Section"),
    (62, "minecraft:diamond_block", "Synth Brass 1"),
    (63, "minecraft:diamond_ore", "Synth Brass 2"),
    (64, "minecraft:yellow_terracotta", "Soprano Sax"),
    (65, "minecraft:orange_terracotta", "Alto Sax"),
    (66, "minecraft:red_terracotta", "Tenor Sax"),
    (67, "minecraft:brown_terracotta", "Baritone Sax"),
    (68, "minecraft:white_concrete", "Oboe"),
    (69, "minecraft:light_gray_concrete", "English Horn"),
    (70, "minecraft:gray_concrete", "Bassoon"),
    (71, "minecraft:black_concrete", "Clarinet"),
    (72, "minecraft:stripped_spruce_log", "Piccolo"),
    (73, "minecraft:bamboo_planks", "Flute"),
    (74, "minecraft:bamboo_block", "Recorder"),
    (75, "minecraft:stripped_bamboo_block", "Pan Flute"),
    (76, "minecraft:tinted_glass", "Blown Bottle"),
    (77, "minecraft:cherry_log", "Shakuhachi"),
    (78, "minecraft:iron_bars", "Whistle"),
    (79, "minecraft:packed_mud", "Ocarina"),
    (80, "minecraft:emerald_block", "Lead 1 (square)"),
    (81, "minecraft:emerald_ore", "Lead 2 (sawtooth)"),
    (82, "minecraft:lapis_block", "Lead 3 (calliope)"),
    (83, "minecraft:lapis_ore", "Lead 4 (chiff)"),
    (84, "minecraft:purple_glazed_terracotta", "Lead 5 (charang)"),
    (85, "minecraft:magenta_glazed_terracotta", "Lead 6 (voice)"),
    (86, "minecraft:cyan_glazed_terracotta", "Lead 7 (fifths)"),
    (87, "minecraft:blue_glazed_terracotta", "Lead 8 (bass + lead)"),
    (88, "minecraft:ochre_froglight", "Pad 1 (new age)"),
    (89, "minecraft:glowstone", "Pad 2 (warm)"),
    (90, "minecraft:verdant_froglight", "Pad 3 (polysynth)"),
    (91, "minecraft:crying_obsidian", "Pad 4 (choir)"),
    (92, "minecraft:white_stained_glass", "Pad 5 (bowed)"),
    (93, "minecraft:netherite_block", "Pad 6 (metallic)"),
    (94, "minecraft:beacon", "Pad 7 (halo)"),
    (95, "minecraft:pink_wool", "Pad 8 (sweep)"),
    (96, "minecraft:dripstone_block", "FX 1 (rain)"),
    (97, "minecraft:dead_tube_coral_block", "FX 2 (soundtrack)"),
    (98, "minecraft:magenta_concrete", "FX 3 (crystal)"),
    (99, "minecraft:soul_lantern", "FX 4 (atmosphere)"),
    (100, "minecraft:shulker_box", "FX 5 (brightness)"),
    (101, "minecraft:deepslate_emerald_ore", "FX 6 (goblins)"),
    (102, "minecraft:reinforced_deepslate", "FX 7 (echoes)"),
    (103, "minecraft:polished_blackstone", "FX 8 (sci-fi)"),
    (104, "minecraft:barrel", "Sitar"),
    (105, "minecraft:orange_concrete", "Banjo"),
    (106, "minecraft:red_sandstone", "Shamisen"),
    (107, "minecraft:chiseled_quartz_block", "Koto"),
    (108, "minecraft:bamboo_mosaic", "Kalimba"),
    (109, "minecraft:crimson_stem", "Bag Pipe"),
    (110, "minecraft:acacia_log", "Fiddle"),
    (111, "minecraft:warped_stem", "Shanai"),
    (112, "minecraft:prismarine_bricks", "Tinkle Bell"),
    (113, "minecraft:lodestone", "Agogo"),
    (114, "minecraft:raw_iron_block", "Steel Drums"),
    (115, "minecraft:crafting_table", "Woodblock"),
    (116, "minecraft:crimson_hyphae", "Taiko Drum"),
    (117, "minecraft:warped_hyphae", "Melodic Tom"),
    (118, "minecraft:honeycomb_block", "Synth Drum"),
    (119, "minecraft:bell", "Reverse Cymbal"),
    (120, "minecraft:polished_andesite", "Guitar Fret Noise"),
    (121, "minecraft:lime_wool", "Breath Noise"),
    (122, "minecraft:dark_prismarine", "Seashore"),
    (123, "minecraft:birch_log", "Bird Tweet"),
    (124, "minecraft:polished_blackstone_bricks", "Telephone Ring"),
    (125, "minecraft:iron_trapdoor", "Helicopter"),
    (126, "minecraft:gilded_blackstone", "Applause"),
    (127, "minecraft:tuff", "Gunshot"),
    (128, "minecraft:sandstone", "Standard Drum Kit"),
)

# GM 乐器号的音色中文名（界面展示用；未列出的沿用英文名）。
GM_NAMES_ZH = {
    0: "大钢琴", 1: "明亮钢琴", 2: "电钢琴", 3: "酒吧钢琴",
    4: "电钢琴 1", 5: "电钢琴 2", 6: "大键琴", 7: "击弦古钢琴",
    8: "钢片琴", 9: "钟琴", 10: "八音盒", 11: "颤音琴",
    12: "马林巴", 13: "木琴", 14: "管钟", 15: "扬琴",
    16: "拉杆风琴", 17: "打击风琴", 18: "摇滚风琴", 19: "教堂管风琴",
    20: "簧风琴", 21: "手风琴", 22: "口琴", 23: "探戈手风琴",
    24: "尼龙吉他", 25: "钢弦吉他", 26: "爵士电吉他", 27: "清音电吉他",
    28: "闷音电吉他", 29: "过载吉他", 30: "失真吉他", 31: "吉他泛音",
    32: "原声贝斯", 33: "指弹电贝斯", 34: "拨片电贝斯", 35: "无品贝斯",
    36: "击弦贝斯 1", 37: "击弦贝斯 2", 38: "合成贝斯 1", 39: "合成贝斯 2",
    40: "小提琴", 41: "中提琴", 42: "大提琴", 43: "低音提琴",
    44: "颤弓弦乐", 45: "拨弦弦乐", 46: "竖琴", 47: "定音鼓",
    48: "弦乐合奏 1", 49: "弦乐合奏 2", 50: "合成弦乐 1", 51: "合成弦乐 2",
    52: "人声合唱", 53: "人声啊", 54: "合成人声", 55: "管弦乐重击",
    56: "小号", 57: "长号", 58: "大号", 59: "弱音小号",
    60: "圆号", 61: "铜管合奏", 62: "合成铜管 1", 63: "合成铜管 2",
    64: "高音萨克斯", 65: "中音萨克斯", 66: "次中音萨克斯", 67: "低音萨克斯",
    68: "双簧管", 69: "英国管", 70: "巴松管", 71: "单簧管",
    72: "短笛", 73: "长笛", 74: "竖笛", 75: "排笛",
    76: "吹瓶", 77: "尺八", 78: "哨子", 79: "陶笛",
    80: "方波主音", 81: "锯齿主音", 82: "汽笛风琴主音", 83: "气声主音",
    84: "查朗主音", 85: "人声主音", 86: "五度主音", 87: "贝斯主音",
    88: "新世纪铺底", 89: "温暖铺底", 90: "复音合成铺底", 91: "合唱铺底",
    92: "弓弦铺底", 93: "金属铺底", 94: "光晕铺底", 95: "扫描铺底",
    96: "雨声", 97: "配乐", 98: "水晶", 99: "大气",
    100: "明亮", 101: "妖精", 102: "回声", 103: "科幻",
    104: "西塔琴", 105: "班卓琴", 106: "三味线", 107: "古筝",
    108: "卡林巴", 109: "风笛", 110: "提琴", 111: "唢呐",
    112: "铃铛", 113: "阿哥哥铃", 114: "钢鼓", 115: "木鱼",
    116: "太鼓", 117: "旋律鼓", 118: "合成鼓", 119: "反向镲",
    120: "吉他品丝噪音", 121: "呼吸声", 122: "海浪", 123: "鸟鸣",
    124: "电话铃", 125: "直升机", 126: "掌声", 127: "枪声",
    128: "标准鼓组",
}

# 原版 NBS 音色 → 语义最接近的 GM 乐器号。
#
# 不能直接拿 NBS ID 当 GM 号用：GM 前 8 个全是钢琴家族（0–7 大钢琴/明亮钢琴/
# 电钢琴/酒吧钢琴…），而 NBS 前 8 个是钢琴/贝斯/底鼓/小军鼓/铜钹/吉他/长笛/
# 钟琴。直接错位会让底鼓变成电钢琴、小军鼓变成酒吧钢琴。
#
# 这张表按"这个音色听起来像什么"来对应，是混音模式下的默认值；
# 用户在音色页改过就以用户的为准。
VANILLA_TO_GM = {
    0: 0,      # harp 钢琴 → 大钢琴
    1: 32,     # bass 贝斯 → 原声贝斯
    2: 128,    # basedrum 底鼓 → 标准鼓组
    3: 128,    # snare 小军鼓 → 标准鼓组
    4: 128,    # hat 铜钹 → 标准鼓组
    5: 25,     # guitar 吉他 → 钢弦吉他
    6: 73,     # flute 长笛 → 长笛
    7: 14,     # bell 钟琴 → 管钟
    8: 9,      # chime 风铃 → 钟琴
    9: 13,     # xylophone 木琴 → 木琴
    10: 11,    # iron_xylophone 铁木琴 → 颤音琴
    11: 113,   # cow_bell 牛铃 → 阿哥哥铃
    12: 77,    # didgeridoo 迪吉里杜管 → 尺八
    13: 80,    # bit 比特 → 方波主音
    14: 105,   # banjo 班卓琴 → 班卓琴
    15: 4,     # pling 电钢琴 → 电钢琴 1
    16: 56,    # copper_horn → 小号
    17: 56,    # copper_horn_exposed → 小号
    18: 56,    # copper_horn_weathered → 小号
    19: 56,    # copper_horn_oxidized → 小号
}

# 底座方块 → GM 号
BLOCK_TO_GM = {block: gm for gm, block, _name in GM_INSTRUMENTS}
GM_TO_BLOCK = {gm: block for gm, block, _name in GM_INSTRUMENTS}
GM_TO_NAME = {gm: name for gm, _block, name in GM_INSTRUMENTS}


def normalize_version(text: str) -> str:
    """把 JE_1_20_1 / 1.20.1 / Version.JE_1_20_1 统一成 1.20.1。"""
    value = str(text or "").strip()
    value = value.removeprefix("Version.").removeprefix("JE_").replace("_", ".")
    return value


def version_supported(minecraft_version: str) -> bool:
    return normalize_version(minecraft_version) in SUPPORTED_VERSIONS


def all_presets() -> list:
    """给界面用的完整 GM 乐器表。"""
    result = []
    for gm, block, name in GM_INSTRUMENTS:
        result.append({
            "gm": gm,
            "block": block,
            "name": GM_NAMES_ZH.get(gm, name),
            "name_en": name,
        })
    return result


def midi_pitch_name(midi_note: int) -> str:
    """MIDI 音高 → 方块状态 pitch 属性（模组只存八度内音名）。"""
    return _PITCH_NAMES[int(midi_note) % 12]


def build_extended_block(gm: int, midi_note: int, velocity: int = 100,
                         sustain: int = 40, fade_in: int = 0,
                         fade_out: int = 0) -> str:
    """拼出一整个拓展音符盒的 block entity 字符串。

    格式遵循 mcschematic 的 ``id[state]{NBT}`` 约定：
    方括号里是方块状态，花括号里是方块实体 NBT，会被 ``parse_nbt`` 解析。
    """
    state = f"{BLOCK_ID}[powered=false,pitch={midi_pitch_name(midi_note)}]"
    nbt = (f'{{note:{int(midi_note)},velocity:{int(velocity)},'
           f'sustainTime:{int(sustain)},delayedPlayingTime:0,'
           f'fadeInTime:{int(fade_in)},fadeOutTime:{int(fade_out)}}}')
    return state + nbt
