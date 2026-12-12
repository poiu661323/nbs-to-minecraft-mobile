/* ==========================================================================
   mock.js —— 浏览器调试用的模拟原生桥
   ------------
   只有在 window.Native 不存在时才安装（真机上原生桥优先）。
   用途：直接双击 index.html 也能完整点一遍界面，不需要打包 APK。

   覆盖 core.js / page-*.js 实际调用的全部方法：
   snapshot / pickNbs / inspect / convert / progress / cancelConvert
   readProject / saveProject / pickProject / newProject / defaultProject
   readInstruments / saveInstruments / resetInstruments
   pickOutputDir / getOutputDir / openPath / versions
   ========================================================================== */
(function (global) {
  'use strict';

  if (global.Native) { return; }          // 真机有原生桥，不覆盖

  var D = global.NBSDefaults;

  var MOCK_NBS_PATH = '/mock/filesDir/in/NBS/反乌托邦 【完美还原】_NBS.nbs';

  /* 一份贴近真实的结构，字段与 main.py inspect 输出一致 */
  var MOCK_INSPECT = {
    ok: true,
    name: '反乌托邦 【完美还原】_NBS',
    author: '',
    description: '',
    tempo: 8.0,
    length: 1195,
    duration_seconds: 149.4,
    notes: 16970,
    layers: 78,
    layer_info: [
      { id: 0, name: 'MIDI Out #1 · 右手', notes: 511, instruments: [0, 5] },
      { id: 1, name: 'MIDI Out #1 · 右手 2', notes: 402, instruments: [5] },
      { id: 2, name: 'MIDI Out #1 · 右手 3', notes: 388, instruments: [5] },
      { id: 3, name: 'MIDI Out #1 · 右手 4', notes: 341, instruments: [1] },
      { id: 4, name: 'MIDI Out #1 · 右手 5', notes: 326, instruments: [1] },
      { id: 5, name: 'MIDI Out #1 · 右手 6', notes: 298, instruments: [13] },
      { id: 6, name: 'MIDI Out #1 · 右手 7', notes: 275, instruments: [13] },
      { id: 7, name: 'MIDI Out #1 · 右手 8', notes: 254, instruments: [3] },
      { id: 8, name: 'MIDI Out #1 · 右手 9', notes: 231, instruments: [3] },
      { id: 9, name: 'MIDI Out #1', notes: 210, instruments: [6] }
    ],
    instruments: [
      { id: 5, name: 'guitar', count: 5468 },
      { id: 0, name: 'harp', count: 4273 },
      { id: 13, name: 'bit', count: 3768 },
      { id: 1, name: 'bass', count: 1126 },
      { id: 3, name: 'snare', count: 1021 },
      { id: 6, name: 'flute', count: 1018 },
      { id: 2, name: 'basedrum', count: 276 },
      { id: 8, name: 'chime', count: 20 }
    ],
    key_range: [33, 57],
    pan_range: [0, 0],
    has_custom_instruments: false
  };

  /* mock 插件：浏览器里也能看到完整的插件页效果 */
  var MOCK_PLUGINS = [
    {
      id: 'hello-demo', name: 'Hello 示例', version: '1.0.0',
      author: '内置示例', description: '演示插件 API 的最小例子，可在插件页看代码。',
      entry: 'plugin.js', enabled: true,
      __code: 'module.exports = {\n'
        + '  onLoad(api) {\n'
        + '    api.log("Hello 示例插件已加载");\n'
        + '    api.ui.page({\n'
        + '      key: "panel", title: "Hello 面板", icon: "★",\n'
        + '      desc: "插件自己画的页面。",\n'
        + '      render(root, api) {\n'
        + '        root.appendChild(api.el("p", "caption", "这个页面来自插件。"));\n'
        + '      }\n'
        + '    });\n'
        + '  }\n'
        + '};\n'
    }
  ];
  var MOCK_PLUGIN_DATA = {};

  function mockPlugins() { return MOCK_PLUGINS.slice(); }

  var state = {
    projectJson: null,
    instrumentsJson: null,
    outDir: '/sdcard/Download/DSH-Go',
    converting: false,
    progress: 0,
    pendingLogs: [],
    result: null,
    error: null
  };

  /* 恢复上次会话，没有就用默认 */
  function loadFromStorage(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      if (!raw) { return fallback; }
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : fallback;
    } catch (e) {
      return fallback;
    }
  }

  state.projectJson = loadFromStorage('nbs2droid.project', null)
    || defaultProjectShape();
  state.instrumentsJson = loadFromStorage('nbs2droid.instruments', null)
    || D.defaultConfig();

  function defaultProjectShape() {
    return {
      app_config: {
        data_version: D.DEFAULT_VERSION,
        input_file: '',
        type: 'schematic',
        output_file: 'output',
        custom_instruments: []
      },
      group_config: {
        0: {
          base_coords: ['0', '0', '0'],
          layers: [0],
          block: { base: 'minecraft:iron_block', cover: 'minecraft:iron_block' },
          generation_mode: 'default',
          offset_mode: 'pan'
        }
      }
    };
  }

  function persist() {
    try {
      global.localStorage.setItem('nbs2droid.project', JSON.stringify(state.projectJson));
      global.localStorage.setItem('nbs2droid.instruments', JSON.stringify(state.instrumentsJson));
    } catch (e) { /* 隐私模式下存不了，忽略 */ }
  }

  function reply(obj) {
    return JSON.stringify(obj);
  }

  /* ---------------------------------------------------------- 转换模拟 */

  var SIM_TICK_MS = 90;
  var simTimer = null;

  function pushLog(line) {
    state.pendingLogs.push(line);
  }

  function startSimulation(opts) {
    state.converting = true;
    state.progress = 0;
    state.pendingLogs = [];
    state.result = null;
    state.error = null;

    var project = D.parseJson(opts.projectJson) || state.projectJson;
    var groups = (project.group_config && Object.keys(project.group_config).length) || 1;

    var script = [
      { at: 0, msg: '开始转换：' + (opts.nbs || '').split('/').pop() },
      { at: 4, msg: '轨道组数量：' + groups + '，输出格式：' + (opts.mode || 'schematic') },
      { at: 10, msg: '' },
      { at: 14, msg: '>> 处理轨道组 0:' },
      { at: 18, msg: '├─ 包含轨道: [0]' },
      { at: 22, msg: '├─ 基准坐标: (0, 0, 0)' },
      { at: 26, msg: '└─ 生成模式: default' },
      { at: 30, msg: '   ├─ 发现音符数量: 511' },
      { at: 36, msg: '   └─ 组内最大tick: 1194' },
      { at: 46, msg: '正在生成方块…' },
      { at: 62, msg: '   └─ 方块统计: 374173' },
      { at: 78, msg: '正在写入结构文件…' },
      { at: 92, msg: '转换完成' }
    ];
    var step = 0;

    if (simTimer) { clearInterval(simTimer); }
    simTimer = setInterval(function () {
      state.progress = Math.min(100, state.progress + 3 + Math.floor(Math.random() * 4));

      while (step < script.length && script[step].at <= state.progress) {
        if (script[step].msg) { pushLog(script[step].msg); }
        step++;
      }

      if (state.progress >= 100) {
        clearInterval(simTimer);
        simTimer = null;
        state.converting = false;
        var name = (opts.outName && opts.outName.trim()) || 'output';
        var ext = opts.mode === 'mcfunction' ? '.mcfunction' : '.schem';
        state.result = {
          file: state.outDir + '/' + name + ext,
          size: opts.mode === 'mcfunction' ? 18432000 : 20835,
          blocks: 374173
        };
        pushLog('导出完成: ' + state.result.file);
        persist();
      }
    }, SIM_TICK_MS);
  }

  /* ---------------------------------------------------------- 原生桥实现 */

  global.Native = {

    snapshot: function () {
      return reply({
        version: '1.0.0-mock',
        runtimeReady: true,
        pythonReady: true,
        projectPath: '/mock/filesDir/project/current.json',
        instrumentsPath: '/mock/filesDir/config/instruments.json',
        configPath: '/mock/filesDir/config/instruments.json',
        runtimeDir: '/mock/filesDir/runtime',
        outDir: state.outDir,
        exportDir: state.outDir,
        versions: D.FALLBACK_VERSIONS,
        defaultVersion: D.DEFAULT_VERSION,
        instruments: state.instrumentsJson
      });
    },

    versions: function () {
      return reply(D.FALLBACK_VERSIONS);
    },

    extendedPresets: function () {
      // 浏览器调试模式下给一份够用的 GM 表，真实数据由引擎 presets 子命令提供。
      var families = [
        [0, 'minecraft:dirt', '大钢琴'], [4, 'minecraft:clay', '电钢琴 1'],
        [8, 'minecraft:light_blue_concrete', '钢片琴'],
        [10, 'minecraft:amethyst_block', '八音盒'],
        [13, 'minecraft:bone_block', '木琴'], [14, 'minecraft:gold_block', '管钟'],
        [19, 'minecraft:quartz_block', '教堂管风琴'],
        [24, 'minecraft:oak_log', '尼龙吉他'], [30, 'minecraft:obsidian', '失真吉他'],
        [33, 'minecraft:spruce_planks', '指弹电贝斯'],
        [40, 'minecraft:cherry_planks', '小提琴'],
        [42, 'minecraft:crimson_planks', '大提琴'],
        [46, 'minecraft:smooth_sandstone', '竖琴'],
        [56, 'minecraft:waxed_cut_copper', '小号'],
        [73, 'minecraft:bamboo_planks', '长笛'],
        [128, 'minecraft:sandstone', '标准鼓组']
      ];
      return reply({
        ok: true,
        supportedVersions: ['1.20.1', '1.21.1'],
        presets: families.map(function (row) {
          return { gm: row[0], block: row[1], name: row[2] };
        })
      });
    },

    exportPack: function (optsJson) {
      return reply({
        ok: true,
        name: 'nbs2droid-instruments.json',
        file: '/mock/Download/DSH-Go/nbs2droid-instruments.json'
      });
    },

    pickNbs: function () {
      return reply({ ok: true, path: MOCK_NBS_PATH, name: '反乌托邦 【完美还原】_NBS.nbs' });
    },

    inspect: function (nbsPath) {
      if (!nbsPath) { return reply({ ok: false, error: '没有传入 NBS 路径' }); }
      if (String(nbsPath).indexOf('empty') >= 0) {
        return reply({ ok: false, error: '这个 NBS 里没有任何音符（mock 触发）' });
      }
      return reply(D.clone(MOCK_INSPECT));
    },

    convert: function (optsJson) {
      var opts = D.parseJson(optsJson) || {};
      if (state.converting) { return reply({ ok: false, error: '已有转换任务在进行' }); }
      startSimulation(opts);
      return reply({ ok: true, started: true });
    },

    cancelConvert: function () {
      if (simTimer) { clearInterval(simTimer); simTimer = null; }
      state.converting = false;
      return reply({ ok: true });
    },

    progress: function () {
      var logs = state.pendingLogs;
      state.pendingLogs = [];
      var payload = {
        running: state.converting,
        value: state.progress,
        message: logs.length ? logs[logs.length - 1] : (state.converting ? '转换中…' : ''),
        logs: logs
      };
      if (state.result) {
        payload.file = state.result.file;
        payload.size = state.result.size;
        payload.blocks = state.result.blocks;
      }
      if (state.error) { payload.error = state.error; }
      return reply(payload);
    },

    /* ── 项目 ── */

    readProject: function () {
      return reply({ ok: true, project: state.projectJson, path: '/mock/filesDir/project/current.json' });
    },

    saveProject: function (json) {
      var parsed = D.parseJson(json);
      if (!parsed || typeof parsed !== 'object') {
        return reply({ ok: false, error: '项目不是合法 JSON' });
      }
      state.projectJson = parsed;
      persist();
      return reply({ ok: true, path: '/mock/filesDir/project/current.json' });
    },

    pickProject: function () {
      // 浏览器里没有文件选择：造一份"桌面版导出的项目"，用来验证兼容性
      var imported = {
        app_config: {
          data_version: D.DEFAULT_VERSION,
          input_file: '',
          type: 'schematic',
          output_file: '导入的项目',
          custom_instruments: []
        },
        group_config: {
          0: {
            base_coords: ['0', '64', '0'],
            layers: [0, 1, 2],
            block: { base: 'minecraft:iron_block', cover: 'minecraft:iron_block' },
            generation_mode: 'default',
            offset_mode: 'pan'
          },
          1: {
            base_coords: ['10', '64', '40'],
            layers: [3, 4],
            block: { base: 'minecraft:gold_block', cover: 'minecraft:glass' },
            generation_mode: 'staircase',
            offset_mode: 'pan'
          }
        }
      };
      state.projectJson = imported;
      persist();
      return reply({ ok: true, name: 'demo-project.json', project: imported, path: '/mock/demo-project.json' });
    },

    newProject: function () {
      state.projectJson = defaultProjectShape();
      persist();
      return reply({ ok: true, project: state.projectJson });
    },

    defaultProject: function () {
      return reply({ ok: true, project: defaultProjectShape() });
    },

    /* ── 乐器 ── */

    readInstruments: function () {
      return reply({ ok: true, instruments: state.instrumentsJson });
    },

    saveInstruments: function (json) {
      var parsed = D.parseJson(json);
      if (!parsed || typeof parsed !== 'object') {
        return reply({ ok: false, error: '乐器配置不是合法 JSON' });
      }
      state.instrumentsJson = parsed;
      persist();
      return reply({ ok: true });
    },

    resetInstruments: function () {
      state.instrumentsJson = D.defaultConfig();
      persist();
      return reply({ ok: true, instruments: state.instrumentsJson });
    },

    /* ── 插件（浏览器调试模式：内存里存一份，方便调插件界面） ── */

    pickPlugin: function () {
      return reply({ ok: false, error: 'mock 环境不能真的装插件（真机走系统文件选择器）' });
    },

    listPlugins: function () {
      return reply({ ok: true, dir: '/mock/filesDir/plugins', plugins: mockPlugins() });
    },

    readPlugin: function (id) {
      var item = null;
      mockPlugins().forEach(function (p) { if (p.id === id) { item = p; } });
      if (!item) { return reply({ ok: false, error: '插件不存在: ' + id }); }
      return reply({ ok: true, meta: item, code: item.__code || '' });
    },

    writePlugin: function (id, code) {
      var list = mockPlugins();
      var found = false;
      list.forEach(function (p) { if (p.id === id) { p.__code = code; found = true; } });
      if (!found) { return reply({ ok: false, error: '插件不存在: ' + id }); }
      return reply({ ok: true, id: id });
    },

    setPluginEnabled: function (id, enabled) {
      var list = mockPlugins();
      list.forEach(function (p) { if (p.id === id) { p.enabled = !!enabled; } });
      return reply({ ok: true, id: id, enabled: !!enabled });
    },

    deletePlugin: function (id) {
      MOCK_PLUGINS = MOCK_PLUGINS.filter(function (p) { return p.id !== id; });
      return reply({ ok: true, id: id });
    },

    readPluginData: function (id) {
      return reply({ ok: true, data: MOCK_PLUGIN_DATA[id] || {} });
    },

    writePluginData: function (id, json) {
      var parsed = D.parseJson(json);
      MOCK_PLUGIN_DATA[id] = parsed && typeof parsed === 'object' ? parsed : {};
      return reply({ ok: true });
    },

    pluginsDir: function () {
      return reply({ ok: true, dir: '/mock/filesDir/plugins' });
    },

    /* ── 目录 ── */

    pickOutputDir: function () {
      var dir = '/sdcard/Download/' + (state.outDir.indexOf('作品') >= 0 ? '作品2' : '作品');
      state.outDir = dir;
      return reply({ ok: true, path: dir, display: 'Download/' + dir.split('/').pop() });
    },

    getOutputDir: function () {
      return reply({ ok: true, path: state.outDir });
    },

    openPath: function (path) {
      return reply({ ok: true, path: path });
    },

    /* ── 采样 / 音效包（手机版不实现，返回明确错误） ── */

    playSample: function () {
      return reply({ ok: false, error: 'mock 环境不支持试听' });
    },

    stopSample: function () {
      return reply({ ok: true });
    },

    exportPackLegacy: function () {
      return reply({ ok: false, error: 'mock 环境不支持导出音色配置' });
    },

    /* 调试辅助（真机桥没有，用来判断是否 mock 模式） */
    __mockReset: function () {
      state.projectJson = defaultProjectShape();
      state.instrumentsJson = D.defaultConfig();
      persist();
      return reply({ ok: true });
    }
  };

  if (global.console && global.console.info) {
    global.console.info('[NBS2Droid] 未检测到 window.Native，已启用 mock 原生桥（浏览器调试模式）。');
  }
})(window);
