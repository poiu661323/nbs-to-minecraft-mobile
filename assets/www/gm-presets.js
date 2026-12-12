/* ==========================================================================
   gm-presets.js —— 拓展音符盒（Extended Note Block）完整 GM 音色表
   ------------
   共 129 项：GM 0–127 的 128 种标准乐器，外加 128 号「标准鼓组」。

   这张表直接内嵌在界面里，不依赖引擎或原生桥是否就绪，
   所以音色页任何时候都能列出全部音色并逐个试听。

   数据来源：nbs2save/core/extended_note_block.py 的 GM_INSTRUMENTS，
   底座方块必须与模组 InstrumentMap 完全一致，否则音色会错。
   ========================================================================== */
(function (global) {
  'use strict';

  var GM_PRESETS = [
    { gm: 0, block: "minecraft:dirt", name: "大钢琴" },
    { gm: 1, block: "minecraft:coarse_dirt", name: "明亮钢琴" },
    { gm: 2, block: "minecraft:podzol", name: "电钢琴" },
    { gm: 3, block: "minecraft:rooted_dirt", name: "酒吧钢琴" },
    { gm: 4, block: "minecraft:clay", name: "电钢琴 1" },
    { gm: 5, block: "minecraft:terracotta", name: "电钢琴 2" },
    { gm: 6, block: "minecraft:moss_block", name: "大键琴" },
    { gm: 7, block: "minecraft:red_nether_bricks", name: "击弦古钢琴" },
    { gm: 8, block: "minecraft:light_blue_concrete", name: "钢片琴" },
    { gm: 9, block: "minecraft:polished_diorite", name: "钟琴" },
    { gm: 10, block: "minecraft:amethyst_block", name: "八音盒" },
    { gm: 11, block: "minecraft:iron_block", name: "颤音琴" },
    { gm: 12, block: "minecraft:oak_planks", name: "马林巴" },
    { gm: 13, block: "minecraft:bone_block", name: "木琴" },
    { gm: 14, block: "minecraft:gold_block", name: "管钟" },
    { gm: 15, block: "minecraft:hay_block", name: "扬琴" },
    { gm: 16, block: "minecraft:beehive", name: "拉杆风琴" },
    { gm: 17, block: "minecraft:dried_kelp_block", name: "打击风琴" },
    { gm: 18, block: "minecraft:netherrack", name: "摇滚风琴" },
    { gm: 19, block: "minecraft:quartz_block", name: "教堂管风琴" },
    { gm: 20, block: "minecraft:mushroom_stem", name: "簧风琴" },
    { gm: 21, block: "minecraft:bookshelf", name: "手风琴" },
    { gm: 22, block: "minecraft:bricks", name: "口琴" },
    { gm: 23, block: "minecraft:mud_bricks", name: "探戈手风琴" },
    { gm: 24, block: "minecraft:oak_log", name: "尼龙吉他" },
    { gm: 25, block: "minecraft:white_wool", name: "钢弦吉他" },
    { gm: 26, block: "minecraft:shroomlight", name: "爵士电吉他" },
    { gm: 27, block: "minecraft:sea_lantern", name: "清音电吉他" },
    { gm: 28, block: "minecraft:soul_sand", name: "闷音电吉他" },
    { gm: 29, block: "minecraft:blackstone", name: "过载吉他" },
    { gm: 30, block: "minecraft:obsidian", name: "失真吉他" },
    { gm: 31, block: "minecraft:glass", name: "吉他泛音" },
    { gm: 32, block: "minecraft:oak_wood", name: "原声贝斯" },
    { gm: 33, block: "minecraft:spruce_planks", name: "指弹电贝斯" },
    { gm: 34, block: "minecraft:birch_planks", name: "拨片电贝斯" },
    { gm: 35, block: "minecraft:jungle_planks", name: "无品贝斯" },
    { gm: 36, block: "minecraft:acacia_planks", name: "击弦贝斯 1" },
    { gm: 37, block: "minecraft:dark_oak_planks", name: "击弦贝斯 2" },
    { gm: 38, block: "minecraft:purpur_block", name: "合成贝斯 1" },
    { gm: 39, block: "minecraft:purpur_pillar", name: "合成贝斯 2" },
    { gm: 40, block: "minecraft:cherry_planks", name: "小提琴" },
    { gm: 41, block: "minecraft:mangrove_planks", name: "中提琴" },
    { gm: 42, block: "minecraft:crimson_planks", name: "大提琴" },
    { gm: 43, block: "minecraft:warped_planks", name: "低音提琴" },
    { gm: 44, block: "minecraft:chiseled_stone_bricks", name: "颤弓弦乐" },
    { gm: 45, block: "minecraft:melon", name: "拨弦弦乐" },
    { gm: 46, block: "minecraft:smooth_sandstone", name: "竖琴" },
    { gm: 47, block: "minecraft:stone", name: "定音鼓" },
    { gm: 48, block: "minecraft:calcite", name: "弦乐合奏 1" },
    { gm: 49, block: "minecraft:light_gray_wool", name: "弦乐合奏 2" },
    { gm: 50, block: "minecraft:end_stone", name: "合成弦乐 1" },
    { gm: 51, block: "minecraft:end_stone_bricks", name: "合成弦乐 2" },
    { gm: 52, block: "minecraft:soul_soil", name: "人声合唱" },
    { gm: 53, block: "minecraft:cyan_wool", name: "人声啊" },
    { gm: 54, block: "minecraft:sculk", name: "合成人声" },
    { gm: 55, block: "minecraft:ancient_debris", name: "管弦乐重击" },
    { gm: 56, block: "minecraft:waxed_cut_copper", name: "小号" },
    { gm: 57, block: "minecraft:waxed_exposed_cut_copper", name: "长号" },
    { gm: 58, block: "minecraft:waxed_copper_block", name: "大号" },
    { gm: 59, block: "minecraft:waxed_weathered_cut_copper", name: "弱音小号" },
    { gm: 60, block: "minecraft:copper_ore", name: "圆号" },
    { gm: 61, block: "minecraft:waxed_oxidized_copper", name: "铜管合奏" },
    { gm: 62, block: "minecraft:diamond_block", name: "合成铜管 1" },
    { gm: 63, block: "minecraft:diamond_ore", name: "合成铜管 2" },
    { gm: 64, block: "minecraft:yellow_terracotta", name: "高音萨克斯" },
    { gm: 65, block: "minecraft:orange_terracotta", name: "中音萨克斯" },
    { gm: 66, block: "minecraft:red_terracotta", name: "次中音萨克斯" },
    { gm: 67, block: "minecraft:brown_terracotta", name: "低音萨克斯" },
    { gm: 68, block: "minecraft:white_concrete", name: "双簧管" },
    { gm: 69, block: "minecraft:light_gray_concrete", name: "英国管" },
    { gm: 70, block: "minecraft:gray_concrete", name: "巴松管" },
    { gm: 71, block: "minecraft:black_concrete", name: "单簧管" },
    { gm: 72, block: "minecraft:stripped_spruce_log", name: "短笛" },
    { gm: 73, block: "minecraft:bamboo_planks", name: "长笛" },
    { gm: 74, block: "minecraft:bamboo_block", name: "竖笛" },
    { gm: 75, block: "minecraft:stripped_bamboo_block", name: "排笛" },
    { gm: 76, block: "minecraft:tinted_glass", name: "吹瓶" },
    { gm: 77, block: "minecraft:cherry_log", name: "尺八" },
    { gm: 78, block: "minecraft:iron_bars", name: "哨子" },
    { gm: 79, block: "minecraft:packed_mud", name: "陶笛" },
    { gm: 80, block: "minecraft:emerald_block", name: "方波主音" },
    { gm: 81, block: "minecraft:emerald_ore", name: "锯齿主音" },
    { gm: 82, block: "minecraft:lapis_block", name: "汽笛风琴主音" },
    { gm: 83, block: "minecraft:lapis_ore", name: "气声主音" },
    { gm: 84, block: "minecraft:purple_glazed_terracotta", name: "查朗主音" },
    { gm: 85, block: "minecraft:magenta_glazed_terracotta", name: "人声主音" },
    { gm: 86, block: "minecraft:cyan_glazed_terracotta", name: "五度主音" },
    { gm: 87, block: "minecraft:blue_glazed_terracotta", name: "贝斯主音" },
    { gm: 88, block: "minecraft:ochre_froglight", name: "新世纪铺底" },
    { gm: 89, block: "minecraft:glowstone", name: "温暖铺底" },
    { gm: 90, block: "minecraft:verdant_froglight", name: "复音合成铺底" },
    { gm: 91, block: "minecraft:crying_obsidian", name: "合唱铺底" },
    { gm: 92, block: "minecraft:white_stained_glass", name: "弓弦铺底" },
    { gm: 93, block: "minecraft:netherite_block", name: "金属铺底" },
    { gm: 94, block: "minecraft:beacon", name: "光晕铺底" },
    { gm: 95, block: "minecraft:pink_wool", name: "扫描铺底" },
    { gm: 96, block: "minecraft:dripstone_block", name: "雨声" },
    { gm: 97, block: "minecraft:dead_tube_coral_block", name: "配乐" },
    { gm: 98, block: "minecraft:magenta_concrete", name: "水晶" },
    { gm: 99, block: "minecraft:soul_lantern", name: "大气" },
    { gm: 100, block: "minecraft:shulker_box", name: "明亮" },
    { gm: 101, block: "minecraft:deepslate_emerald_ore", name: "妖精" },
    { gm: 102, block: "minecraft:reinforced_deepslate", name: "回声" },
    { gm: 103, block: "minecraft:polished_blackstone", name: "科幻" },
    { gm: 104, block: "minecraft:barrel", name: "西塔琴" },
    { gm: 105, block: "minecraft:orange_concrete", name: "班卓琴" },
    { gm: 106, block: "minecraft:red_sandstone", name: "三味线" },
    { gm: 107, block: "minecraft:chiseled_quartz_block", name: "古筝" },
    { gm: 108, block: "minecraft:bamboo_mosaic", name: "卡林巴" },
    { gm: 109, block: "minecraft:crimson_stem", name: "风笛" },
    { gm: 110, block: "minecraft:acacia_log", name: "提琴" },
    { gm: 111, block: "minecraft:warped_stem", name: "唢呐" },
    { gm: 112, block: "minecraft:prismarine_bricks", name: "铃铛" },
    { gm: 113, block: "minecraft:lodestone", name: "阿哥哥铃" },
    { gm: 114, block: "minecraft:raw_iron_block", name: "钢鼓" },
    { gm: 115, block: "minecraft:crafting_table", name: "木鱼" },
    { gm: 116, block: "minecraft:crimson_hyphae", name: "太鼓" },
    { gm: 117, block: "minecraft:warped_hyphae", name: "旋律鼓" },
    { gm: 118, block: "minecraft:honeycomb_block", name: "合成鼓" },
    { gm: 119, block: "minecraft:bell", name: "反向镲" },
    { gm: 120, block: "minecraft:polished_andesite", name: "吉他品丝噪音" },
    { gm: 121, block: "minecraft:lime_wool", name: "呼吸声" },
    { gm: 122, block: "minecraft:dark_prismarine", name: "海浪" },
    { gm: 123, block: "minecraft:birch_log", name: "鸟鸣" },
    { gm: 124, block: "minecraft:polished_blackstone_bricks", name: "电话铃" },
    { gm: 125, block: "minecraft:iron_trapdoor", name: "直升机" },
    { gm: 126, block: "minecraft:gilded_blackstone", name: "掌声" },
    { gm: 127, block: "minecraft:tuff", name: "枪声" },
    { gm: 128, block: "minecraft:sandstone", name: "标准鼓组" },
  ];

  /** GM 家族：0 钢琴、1 音槌… 用来给下拉分组和上色 */
  var GM_FAMILIES = [
    { from: 0, name: '钢琴' },
    { from: 8, name: '音槌' },
    { from: 16, name: '风琴' },
    { from: 24, name: '吉他' },
    { from: 32, name: '贝斯' },
    { from: 40, name: '弦乐' },
    { from: 48, name: '合奏' },
    { from: 56, name: '铜管' },
    { from: 64, name: '簧管' },
    { from: 72, name: '吹管' },
    { from: 80, name: '主音' },
    { from: 88, name: '铺底' },
    { from: 96, name: '效果' },
    { from: 104, name: '民族' },
    { from: 112, name: '打击' },
    { from: 120, name: '音效' },
    { from: 128, name: '鼓组' }
  ];

  function familyOf(gm) {
    var name = '音效';
    for (var i = 0; i < GM_FAMILIES.length; i++) {
      if (gm >= GM_FAMILIES[i].from) { name = GM_FAMILIES[i].name; }
    }
    return name;
  }

  function byGm(gm) {
    for (var i = 0; i < GM_PRESETS.length; i++) {
      if (GM_PRESETS[i].gm === gm) { return GM_PRESETS[i]; }
    }
    return null;
  }

  function byBlock(block) {
    for (var i = 0; i < GM_PRESETS.length; i++) {
      if (GM_PRESETS[i].block === block) { return GM_PRESETS[i]; }
    }
    return null;
  }

  global.NBSGmPresets = {
    list: GM_PRESETS,
    families: GM_FAMILIES,
    familyOf: familyOf,
    byGm: byGm,
    byBlock: byBlock
  };
})(window);
