/* ==========================================================================
   defaults.js —— 内置默认数据与纯函数工具
   由 index.html 在 app.js / mock.js 之前加载，挂到 window.NBSDefaults 上。
   这里的乐器默认表与引擎 assets/py/main.py 的 default_instrument_table()
   保持一致；界面在 Native 不可用（浏览器调试）时也用它跑通全流程。
   ========================================================================== */
(function (global) {
  'use strict';

  /* NBS 乐器 ID → 默认音符盒音色 / 底座方块 / 中文标签
     顺序即 ID 0..19，与 constants.INSTRUMENT_MAPPING 对齐。 */
  var INSTRUMENT_DEFAULTS = [
    { sound: 'harp',             block: 'minecraft:dirt',               label: '钢琴' },
    { sound: 'bass',             block: 'minecraft:oak_planks',         label: '贝斯' },
    { sound: 'basedrum',         block: 'minecraft:stone',              label: '底鼓' },
    { sound: 'snare',            block: 'minecraft:sand',               label: '小军鼓' },
    { sound: 'hat',              block: 'minecraft:glass',              label: '铜钹' },
    { sound: 'guitar',           block: 'minecraft:white_wool',         label: '吉他' },
    { sound: 'flute',            block: 'minecraft:clay',               label: '长笛' },
    { sound: 'bell',             block: 'minecraft:gold_block',         label: '钟琴' },
    { sound: 'chime',            block: 'minecraft:packed_ice',         label: '风铃' },
    { sound: 'xylophone',        block: 'minecraft:bone_block',         label: '木琴' },
    { sound: 'iron_xylophone',   block: 'minecraft:iron_block',         label: '铁木琴' },
    { sound: 'cow_bell',         block: 'minecraft:soul_sand',          label: '牛铃' },
    { sound: 'didgeridoo',       block: 'minecraft:pumpkin',            label: '迪吉里杜管' },
    { sound: 'bit',              block: 'minecraft:emerald_block',      label: '比特' },
    { sound: 'banjo',            block: 'minecraft:hay_block',          label: '班卓琴' },
    { sound: 'pling',            block: 'minecraft:glowstone',          label: '电钢琴' },
    { sound: 'copper_horn',      block: 'minecraft:waxed_copper_block',   label: '铜号' },
    { sound: 'copper_horn_exposed',   block: 'minecraft:waxed_exposed_copper',    label: '斑驳铜号' },
    { sound: 'copper_horn_weathered', block: 'minecraft:waxed_weathered_copper',  label: '锈蚀铜号' },
    { sound: 'copper_horn_oxidized',  block: 'minecraft:waxed_oxidized_copper',   label: '氧化铜号' }
  ];

  /* 音符盒可选音色（下拉框顺序：先钢琴类，再鼓，再其他） */
  var SOUNDS = [
    'harp', 'bass', 'basedrum', 'snare', 'hat', 'guitar', 'flute', 'bell',
    'chime', 'xylophone', 'iron_xylophone', 'cow_bell', 'didgeridoo', 'bit',
    'banjo', 'pling', 'copper_horn', 'copper_horn_exposed',
    'copper_horn_weathered', 'copper_horn_oxidized'
  ];

  /* 音色中文名，仅用于界面展示 */
  var SOUND_LABELS = {
    harp: '钢琴', bass: '贝斯', basedrum: '底鼓', snare: '小军鼓', hat: '铜钹',
    guitar: '吉他', flute: '长笛', bell: '钟琴', chime: '风铃', xylophone: '木琴',
    iron_xylophone: '铁木琴', cow_bell: '牛铃', didgeridoo: '迪吉里杜管',
    bit: '比特', banjo: '班卓琴', pling: '电钢琴', copper_horn: '铜号',
    copper_horn_exposed: '斑驳铜号', copper_horn_weathered: '锈蚀铜号',
    copper_horn_oxidized: '氧化铜号'
  };

  /* 常用方块快捷选择。音色由方块决定，所以这些都是红石音乐里的常见搭配。 */
  var BLOCK_PRESETS = [
    { block: 'minecraft:dirt',                 label: '泥土', note: '钢琴 harp' },
    { block: 'minecraft:oak_planks',           label: '橡木木板', note: '贝斯 bass' },
    { block: 'minecraft:stone',                label: '石头', note: '底鼓 basedrum' },
    { block: 'minecraft:sand',                 label: '沙子', note: '小军鼓 snare' },
    { block: 'minecraft:glass',                label: '玻璃', note: '铜钹 hat' },
    { block: 'minecraft:white_wool',           label: '白色羊毛', note: '吉他 guitar' },
    { block: 'minecraft:clay',                 label: '黏土', note: '长笛 flute' },
    { block: 'minecraft:gold_block',           label: '金块', note: '钟琴 bell' },
    { block: 'minecraft:packed_ice',           label: '浮冰', note: '风铃 chime' },
    { block: 'minecraft:bone_block',           label: '骨块', note: '木琴 xylophone' },
    { block: 'minecraft:iron_block',           label: '铁块', note: '铁木琴 / 常用底座' },
    { block: 'minecraft:soul_sand',            label: '灵魂沙', note: '牛铃 cow_bell' },
    { block: 'minecraft:pumpkin',              label: '南瓜', note: '迪吉里杜管' },
    { block: 'minecraft:emerald_block',        label: '绿宝石块', note: '比特 bit' },
    { block: 'minecraft:hay_block',            label: '干草块', note: '班卓琴 banjo' },
    { block: 'minecraft:glowstone',            label: '荧石', note: '电钢琴 pling' },
    { block: 'minecraft:crafting_table',       label: '工作台', note: '自定义音色' },
    { block: 'minecraft:netherrack',           label: '下界岩', note: '常用填充' },
    { block: 'minecraft:smooth_stone',         label: '平滑石头', note: '常用填充' },
    { block: 'minecraft:quartz_block',         label: '石英块', note: '常用填充' }
  ];

  /* 引擎版本枚举的兜底列表（原生 versions() 拿不到时用） */
  var FALLBACK_VERSIONS = [
    'JE_26_3', 'JE_26_2', 'JE_26_1_2', 'JE_1_21_11', 'JE_1_21_10', 'JE_1_21_9',
    'JE_1_21_8', 'JE_1_21_6', 'JE_1_21_5', 'JE_1_21_4', 'JE_1_21_3', 'JE_1_21_2',
    'JE_1_21_1', 'JE_1_21', 'JE_1_20_6', 'JE_1_20_5', 'JE_1_20_4', 'JE_1_20_3',
    'JE_1_20_2', 'JE_1_20_1', 'JE_1_20', 'JE_1_19_4', 'JE_1_19_3', 'JE_1_19_2',
    'JE_1_19_1', 'JE_1_19', 'JE_1_18_2', 'JE_1_18_1', 'JE_1_18', 'JE_1_17_1',
    'JE_1_17', 'JE_1_16_5', 'JE_1_16_4', 'JE_1_16_3', 'JE_1_16_2', 'JE_1_16_1',
    'JE_1_16', 'JE_1_15_2', 'JE_1_15_1', 'JE_1_15', 'JE_1_14_4', 'JE_1_14_3',
    'JE_1_14_2', 'JE_1_14_1', 'JE_1_14', 'JE_1_13_2', 'JE_1_13_1', 'JE_1_13',
    'JE_1_12_2', 'JE_1_12_1', 'JE_1_12', 'JE_1_11_2', 'JE_1_11_1', 'JE_1_11',
    'JE_1_10_2', 'JE_1_10_1', 'JE_1_10', 'JE_1_9_4', 'JE_1_9_3', 'JE_1_9_2',
    'JE_1_9_1', 'JE_1_9', 'JE_1_8_9', 'JE_1_7_10', 'JE_1_6_4', 'JE_1_5_2',
    'JE_1_4_7', 'JE_1_3_2', 'JE_1_2_5', 'JE_1_1', 'JE_1_0'
  ];

  var DEFAULT_VERSION = 'JE_1_20_6';
  var DEFAULT_AUTO_GROUP = { enabled: true, stride: 4, base_coords: [0, 64, 0] };
  var DEFAULT_GROUP_BLOCK = { base: 'minecraft:iron_block', cover: 'minecraft:iron_block' };
  var GENERATION_MODES = [
    { value: 'default',      label: '平铺 default' },
    { value: 'staircase',    label: '阶梯 staircase' },
    { value: 'staircase_up', label: '上阶梯 staircase_up' }
  ];
  var OFFSET_MODES = [
    { value: 'pan',    label: '声像 pan' },
    { value: 'volume', label: '音量 volume' }
  ];

  /* ---------------------------------------------------------------- 工具 */

  /** 补齐 minecraft: 前缀，并去空白 */
  function normalizeBlock(value, fallback) {
    var text = typeof value === 'string' ? value.trim() : '';
    if (!text) { return fallback || ''; }
    return text.indexOf(':') >= 0 ? text : 'minecraft:' + text;
  }

  /** 去掉命名空间，用于展示 */
  function shortBlock(value) {
    var text = typeof value === 'string' ? value : '';
    return text.replace(/^minecraft:/, '');
  }

  /** 从音色反查默认底座方块 */
  function defaultBlockForSound(sound) {
    for (var i = 0; i < INSTRUMENT_DEFAULTS.length; i++) {
      if (INSTRUMENT_DEFAULTS[i].sound === sound) { return INSTRUMENT_DEFAULTS[i].block; }
    }
    return 'minecraft:dirt';
  }

  /** 音色中文名 */
  function soundLabel(sound) {
    return SOUND_LABELS[sound] || sound || '';
  }

  /** 指定 ID 的默认乐器项 */
  function instrumentDefault(id) {
    var idx = parseInt(id, 10);
    if (!isFinite(idx) || idx < 0) { return null; }
    if (idx < INSTRUMENT_DEFAULTS.length) {
      var d = INSTRUMENT_DEFAULTS[idx];
      return { sound: d.sound, block: d.block, label: d.label };
    }
    // 超出原版范围的乐器（自定义音色）回退到钢琴
    return { sound: 'harp', block: 'minecraft:dirt', label: '自定义 ' + idx };
  }

  /** 生成默认 mappings 配置对象（与引擎 default_config 一致） */
  function defaultConfig() {
    var instruments = {};
    for (var i = 0; i < INSTRUMENT_DEFAULTS.length; i++) {
      var d = INSTRUMENT_DEFAULTS[i];
      instruments[String(i)] = { sound: d.sound, block: d.block, label: d.label };
    }
    return {
      version: 1,
      note: '乐器与轨道分组映射；改完重启应用生效',
      instruments: instruments,
      groups: [],
      auto_group: {
        enabled: DEFAULT_AUTO_GROUP.enabled,
        stride: DEFAULT_AUTO_GROUP.stride,
        base_coords: DEFAULT_AUTO_GROUP.base_coords.slice()
      }
    };
  }

  /** 数字格式化：16970 → 16,970；带可选千分位 */
  function fmtInt(n) {
    var v = Number(n);
    if (!isFinite(v)) { return '—'; }
    return Math.round(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /** 字节 → 人类可读 */
  function fmtBytes(bytes) {
    var n = Number(bytes);
    if (!isFinite(n) || n < 0) { return '—'; }
    if (n < 1024) { return n + ' B'; }
    var units = ['KB', 'MB', 'GB'];
    var value = n / 1024;
    var i = 0;
    while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
    return (value >= 100 ? value.toFixed(0) : value.toFixed(1)) + ' ' + units[i];
  }

  /** 秒 → m:ss 或 h:mm:ss */
  function fmtDuration(seconds) {
    var s = Math.max(0, Math.round(Number(seconds) || 0));
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var sec = s % 60;
    var pad = function (v) { return (v < 10 ? '0' : '') + v; };
    return h > 0 ? h + ':' + pad(m) + ':' + pad(sec) : m + ':' + pad(sec);
  }

  /** 安全 JSON.parse：失败返回 null，绝不抛 */
  function parseJson(text) {
    if (text && typeof text === 'object') { return text; }
    if (typeof text !== 'string' || !text) { return null; }
    try {
      return JSON.parse(text);
    } catch (err) {
      return null;
    }
  }

  /** 深拷贝（纯 JSON 数据，够用） */
  function clone(obj) {
    return obj == null ? obj : JSON.parse(JSON.stringify(obj));
  }

  /** 轨道显示名，空轨道名给个占位 */
  function layerLabel(info) {
    if (!info) { return '轨道'; }
    var name = typeof info.name === 'string' ? info.name.trim() : '';
    if (name) { return name; }
    return '轨道 ' + info.id;
  }

  global.NBSDefaults = {
    INSTRUMENT_DEFAULTS: INSTRUMENT_DEFAULTS,
    SOUNDS: SOUNDS,
    SOUND_LABELS: SOUND_LABELS,
    BLOCK_PRESETS: BLOCK_PRESETS,
    FALLBACK_VERSIONS: FALLBACK_VERSIONS,
    DEFAULT_VERSION: DEFAULT_VERSION,
    DEFAULT_AUTO_GROUP: DEFAULT_AUTO_GROUP,
    DEFAULT_GROUP_BLOCK: DEFAULT_GROUP_BLOCK,
    GENERATION_MODES: GENERATION_MODES,
    OFFSET_MODES: OFFSET_MODES,
    normalizeBlock: normalizeBlock,
    shortBlock: shortBlock,
    defaultBlockForSound: defaultBlockForSound,
    soundLabel: soundLabel,
    instrumentDefault: instrumentDefault,
    defaultConfig: defaultConfig,
    fmtInt: fmtInt,
    fmtBytes: fmtBytes,
    fmtDuration: fmtDuration,
    parseJson: parseJson,
    clone: clone,
    layerLabel: layerLabel
  };
})(window);
