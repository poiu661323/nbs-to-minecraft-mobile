/* ==========================================================================
   core.js —— 全页面共享的底座
   ------------
   提供：导航切换、应用状态、原生桥封装、通用 DOM 工具、toast / 弹窗、日志。
   所有 page-*.js 通过 window.NBSCore 使用这里的设施。

   依赖：defaults.js（window.NBSDefaults）、mock.js（浏览器调试时的模拟桥）
   ========================================================================== */
(function (global, document) {
  'use strict';

  var D = global.NBSDefaults;
  var doc = document;

  /* ======================================================================
     1. DOM 小工具
     ====================================================================== */

  function $(sel, root) { return (root || doc).querySelector(sel); }
  function $all(sel, root) {
    return Array.prototype.slice.call((root || doc).querySelectorAll(sel));
  }

  function el(tag, cls, text) {
    var node = doc.createElement(tag);
    if (cls) { node.className = cls; }
    if (text != null) { node.textContent = String(text); }
    return node;
  }

  function esc(text) {
    return String(text == null ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toInt(value, fallback) {
    var n = parseInt(String(value).trim(), 10);
    return isFinite(n) ? n : fallback;
  }

  function show(node, visible) {
    if (!node) { return; }
    node.hidden = !visible;
  }

  function debounce(fn, ms) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, ms);
    };
  }

  /* ======================================================================
     2. Toast / 弹窗
     ====================================================================== */

  var toastTimers = [];

  function toast(message, kind) {
    var wrap = $('#toast-wrap');
    if (!wrap) { return; }
    var node = el('div', 'toast' + (kind ? ' is-' + kind : ''), message);
    wrap.appendChild(node);
    // 进场
    requestAnimationFrame(function () { node.classList.add('is-in'); });
    var timer = setTimeout(function () {
      node.classList.remove('is-in');
      setTimeout(function () {
        if (node.parentNode) { node.parentNode.removeChild(node); }
      }, 220);
    }, kind === 'bad' ? 4200 : 2400);
    toastTimers.push(timer);
  }

  function toastOk(msg) { toast(msg, 'ok'); }
  function toastErr(msg) { toast(msg, 'bad'); }

  /** 确认弹窗，返回 Promise<boolean> */
  function confirmModal(opts) {
    var options = opts || {};
    return new Promise(function (resolve) {
      var root = $('#modal-root');
      if (!root) { resolve(global.confirm ? global.confirm(options.message || '确定?') : false); return; }
      $('#modal-title').textContent = options.title || '确认';
      $('#modal-msg').textContent = options.message || '';
      var okBtn = $('#modal-ok');
      var cancelBtn = $('#modal-cancel');
      okBtn.textContent = options.okText || '确定';
      cancelBtn.textContent = options.cancelText || '取消';
      okBtn.classList.toggle('btn-danger', !!options.danger);
      root.hidden = false;

      function cleanup(result) {
        root.hidden = true;
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        $('#modal-mask').removeEventListener('click', onCancel);
        document.removeEventListener('keydown', onKey);
        resolve(result);
      }
      function onOk() { cleanup(true); }
      function onCancel() { cleanup(false); }
      function onKey(e) {
        if (e.key === 'Escape') { onCancel(); }
        if (e.key === 'Enter') { onOk(); }
      }
      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      $('#modal-mask').addEventListener('click', onCancel);
      document.addEventListener('keydown', onKey);
      okBtn.focus();
    });
  }

  /* 底部抽屉（用于方块快捷选择等） */
  var activeSheet = null;

  function openSheet(title, contentNode, onClose) {
    closeSheet();
    var wrap = el('div', 'sheet');
    var mask = el('div', 'sheet-mask');
    var panel = el('div', 'sheet-panel');
    var head = el('div', 'sheet-head');
    var h = el('h3', 'sheet-title', title);
    var closeBtn = el('button', 'sheet-close', '✕');
    closeBtn.type = 'button';
    head.appendChild(h);
    head.appendChild(closeBtn);
    var body = el('div', 'sheet-body');
    if (contentNode) { body.appendChild(contentNode); }
    panel.appendChild(head);
    panel.appendChild(body);
    wrap.appendChild(mask);
    wrap.appendChild(panel);
    doc.body.appendChild(wrap);
    requestAnimationFrame(function () { wrap.classList.add('is-in'); });

    activeSheet = { wrap: wrap, onClose: onClose, resolve: null };

    function doClose() {
      var current = activeSheet;
      activeSheet = null;
      if (!current) { return; }
      current.wrap.classList.remove('is-in');
      setTimeout(function () {
        if (current.wrap.parentNode) { current.wrap.parentNode.removeChild(current.wrap); }
      }, 200);
      if (typeof current.onClose === 'function') { current.onClose(); }
    }
    mask.addEventListener('click', doClose);
    closeBtn.addEventListener('click', doClose);

    return {
      close: doClose,
      setContent: function (node) {
        body.innerHTML = '';
        body.appendChild(node);
      }
    };
  }

  function closeSheet() {
    if (!activeSheet) { return; }
    var current = activeSheet;
    activeSheet = null;
    current.wrap.classList.remove('is-in');
    setTimeout(function () {
      if (current.wrap.parentNode) { current.wrap.parentNode.removeChild(current.wrap); }
    }, 200);
    if (typeof current.onClose === 'function') { current.onClose(); }
  }

  /** 方块快捷选择面板；返回 Promise<string|null> */
  function pickBlockSheet(currentBlock) {
    return new Promise(function (resolve) {
      var grid = el('div', 'block-grid');
      var current = D.normalizeBlock(currentBlock, '');
      var settled = false;

      D.BLOCK_PRESETS.forEach(function (preset) {
        var btn = el('button', 'block-opt');
        btn.type = 'button';
        if (preset.block === current) { btn.classList.add('is-on'); }
        btn.appendChild(el('span', 'bo-name', preset.label));
        btn.appendChild(el('span', 'bo-id', preset.note));
        btn.addEventListener('click', function () {
          settled = true;
          resolve(preset.block);
          closeSheet();
        });
        grid.appendChild(btn);
      });

      var wrap = el('div');
      wrap.appendChild(grid);
      wrap.appendChild(el('p', 'hint',
        '音色由音符盒正下方的方块决定。上面是与默认音色一一对应的常用方块；也可以直接在输入框里手写任意方块 ID。'));

      openSheet('选择底座方块（' + (D.shortBlock(current) || '未设置') + '）', wrap, function () {
        if (!settled) { resolve(null); }
      });
    });
  }

  /* ======================================================================
     3. 原生桥封装
     ====================================================================== */

  var bridge = (function () {
    function native() {
      return global.Native && typeof global.Native === 'object' ? global.Native : null;
    }
    function has(name) {
      var api = native();
      return !!(api && typeof api[name] === 'function');
    }
    function isMock() {
      var api = native();
      return !!(api && typeof api.__mockReset === 'function');
    }

    /** 调原生方法并解析 JSON；容错处理逐行 JSON。 */
    function invoke(name, args) {
      var api = native();
      if (!api || typeof api[name] !== 'function') {
        throw new Error('原生桥缺少方法 ' + name + '()');
      }
      var raw;
      try {
        raw = api[name].apply(api, args || []);
      } catch (err) {
        throw new Error('调用 ' + name + '() 失败：' + (err && err.message ? err.message : err));
      }
      return parseLoose(raw, name);
    }

    function parseLoose(raw, name) {
      if (raw == null) { throw new Error(name + '() 没有返回内容'); }
      if (typeof raw === 'object') { return raw; }
      var text = String(raw).replace(/^\uFEFF/, '').trim();
      if (!text) { throw new Error(name + '() 返回了空字符串'); }
      var parsed = D.parseJson(text);
      if (parsed != null) { return pickPayload(parsed); }

      var lines = text.split(/\r?\n/);
      var last = null;
      for (var i = 0; i < lines.length; i++) {
        var line = lines[i].trim();
        if (!line) { continue; }
        var item = D.parseJson(line);
        if (item != null) { last = item; }
      }
      if (last == null) {
        throw new Error(name + '() 返回的不是合法 JSON：' + text.slice(0, 120));
      }
      return pickPayload(last);
    }

    function pickPayload(value) {
      if (Array.isArray(value)) {
        var allObjects = value.length > 0;
        for (var i = 0; i < value.length; i++) {
          var item = value[i];
          if (!item || typeof item !== 'object' || Array.isArray(item)) { allObjects = false; break; }
        }
        if (allObjects) { return pickPayload(value[value.length - 1]); }
        return value;
      }
      return value && typeof value === 'object' ? value : {};
    }

    function ensureOk(result, fallbackMessage) {
      if (!result) { throw new Error(fallbackMessage || '操作失败'); }
      if (result.ok === false || result.type === 'error' || result.error) {
        throw new Error(String(result.error || result.message || fallbackMessage || '操作失败'));
      }
      return result;
    }

    return {
      available: function () { return !!native(); },
      isMock: isMock,
      has: has,
      invoke: invoke,
      ensureOk: ensureOk,
      native: native
    };
  })();

  /* ======================================================================
     4. 应用状态
     ====================================================================== */

  var state = {
    ready: false,
    runtimeReady: null,
    mock: false,
    version: '',
    configPath: '',
    outDir: '',
    versions: [],
    cfg: null,
    song: null,
    nbsPath: '',
    nbsName: '',
    selectedLayers: {},
    mode: 'schematic',
    chosenVersion: (D && D.DEFAULT_VERSION) || 'JE_1_20_6',
    outName: '',
    converting: false,
    pollTimer: null,
    pollEpoch: 0,
    convertStartedAt: 0,
    lastResult: null,
    dirty: false,
    logs: [],
    page: 'home'
  };

  var POLL_INTERVAL = 300;
  var CONVERT_TIMEOUT = 20 * 60 * 1000;

  /* 配置归一化：任何缺字段都补默认，坏类型直接丢弃 */
  function normalizeConfig(raw) {
    var base = D.defaultConfig();
    if (!raw || typeof raw !== 'object') { return base; }

    var cfg = {
      version: 1,
      note: base.note,
      instruments: {},
      groups: [],
      auto_group: D.clone(base.auto_group)
    };

    // 乐器表：以默认为底，用户覆盖
    var defaults = base.instruments || {};
    var keys = Object.keys(defaults);
    keys.forEach(function (key) { cfg.instruments[key] = D.clone(defaults[key]); });

    if (raw.instruments && typeof raw.instruments === 'object') {
      Object.keys(raw.instruments).forEach(function (key) {
        var entry = raw.instruments[key];
        if (!entry || typeof entry !== 'object') { return; }
        var sound = typeof entry.sound === 'string' && entry.sound ? entry.sound : null;
        if (!sound) { return; }
        var prev = cfg.instruments[key] || {};
        cfg.instruments[key] = {
          sound: sound,
          block: D.normalizeBlock(entry.block, prev.block || ''),
          label: typeof entry.label === 'string' ? entry.label : (prev.label || '')
        };
      });
    }

    if (Array.isArray(raw.groups)) {
      cfg.groups = raw.groups.filter(function (g) {
        return g && typeof g === 'object';
      }).map(function (g, index) { return normalizeGroup(g, index); });
    }

    if (raw.auto_group && typeof raw.auto_group === 'object') {
      var auto = raw.auto_group;
      if (typeof auto.enabled === 'boolean') { cfg.auto_group.enabled = auto.enabled; }
      if (isFinite(toInt(auto.stride, NaN)) && toInt(auto.stride, 0) > 0) {
        cfg.auto_group.stride = toInt(auto.stride, 4);
      }
      if (Array.isArray(auto.base_coords) && auto.base_coords.length === 3) {
        cfg.auto_group.base_coords = auto.base_coords.map(function (c) { return toInt(c, 0); });
      }
    }
    return cfg;
  }

  function normalizeGroup(raw, index) {
    var coords = Array.isArray(raw.base_coords) ? raw.base_coords : [0, 64, 0];
    var block = (raw.block && typeof raw.block === 'object') ? raw.block : {};
    var layers = Array.isArray(raw.layers) ? raw.layers : [];
    return {
      id: isFinite(toInt(raw.id, NaN)) ? toInt(raw.id, index) : index,
      label: typeof raw.label === 'string' ? raw.label : ('分组 ' + (index + 1)),
      layers: layers.map(function (l) { return toInt(l, -1); }).filter(function (l) { return l >= 0; }),
      base_coords: [
        toInt(coords[0], 0), toInt(coords[1], 64), toInt(coords[2], 0)
      ],
      block: {
        base: D.normalizeBlock(block.base, 'minecraft:iron_block'),
        cover: D.normalizeBlock(block.cover, 'minecraft:iron_block')
      },
      generation_mode: ['default', 'staircase', 'staircase_up'].indexOf(raw.generation_mode) >= 0
        ? raw.generation_mode : 'default',
      offset_mode: ['pan', 'volume'].indexOf(raw.offset_mode) >= 0 ? raw.offset_mode : 'pan'
    };
  }

  /* ======================================================================
     5. 导航
     ====================================================================== */

  var pageHooks = {};   // { pageKey: { onShow: fn } }

  function registerPage(key, hooks) {
    pageHooks[key] = hooks || {};
    // 页面脚本是在 core.js 之后加载的，此时 core 可能已经完成初始化。
    // 若已经 ready，立刻补跑一次 onReady，否则该页面永远收不到首次渲染通知。
    if (state.ready) {
      var registered = pageHooks[key];
      if (typeof registered.onReady === 'function') {
        try { registered.onReady(); } catch (err) { reportError('页面 ' + key + ' 初始化失败', err); }
      }
    }
  }

  function switchPage(key) {
    var target = $('#page-' + key);
    if (!target) { return; }
    cancelConvertPollingSafe(key);

    $all('.page').forEach(function (p) { p.classList.remove('is-active'); });
    target.classList.add('is-active');

    $all('.nav-item[data-page]').forEach(function (btn) {
      var on = btn.getAttribute('data-page') === key;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    state.page = key;
    // 记住当前页，重进不闪
    try { global.localStorage.setItem('nbs2droid.page', key); } catch (e) {}

    var hooks = pageHooks[key];
    if (hooks && typeof hooks.onShow === 'function') {
      try { hooks.onShow(); } catch (err) { reportError('页面 ' + key + ' 渲染失败', err); }
    }
  }

  function cancelConvertPollingSafe(key) {
    // 切页不停轮询，但离开 home 时不需要额外动作；保留钩子便于以后扩展。
    return key;
  }

  /* ======================================================================
     6. 状态条 / 横幅 / 错误报告
     ====================================================================== */

  function setStatus(kind, text) {
    var dot = $('#status-dot');
    var label = $('#status-text');
    if (dot) { dot.className = 'dot' + (kind ? ' is-' + kind : ''); }
    if (label) { label.textContent = text; }
  }

  function setBanner(text) {
    var banner = $('#bridge-banner');
    if (!banner) { return; }
    if (!text) { banner.hidden = true; return; }
    $('#bridge-banner-text').textContent = text;
    banner.hidden = false;
  }

  function reportError(context, err) {
    var msg = err && err.message ? err.message : String(err);
    if (global.console) { global.console.error('[' + context + ']', err); }
    toastErr(context + '：' + msg);
  }

  /* ======================================================================
     7. 日志缓冲（全页面共享）
     ====================================================================== */

  function pushLog(line) {
    if (line == null || line === '') { return; }
    state.logs.push(String(line));
    if (state.logs.length > 4000) { state.logs.splice(0, state.logs.length - 4000); }
    var full = $('#log-full');
    if (full && state.page === 'log') {
      full.textContent = state.logs.join('\n');
      full.scrollTop = full.scrollHeight;
    }
  }

  function clearLogs() {
    state.logs = [];
    var full = $('#log-full');
    if (full) { full.textContent = ''; }
  }

  /* ======================================================================
     8. 主题
     ====================================================================== */

  var THEMES = [
    { key: 'dark', label: '深色' },
    { key: 'light', label: '浅色' }
  ];

  function currentTheme() {
    try { return global.localStorage.getItem('nbs2droid.theme') || 'dark'; } catch (e) { return 'dark'; }
  }

  function applyTheme(key) {
    doc.documentElement.setAttribute('data-theme', key === 'light' ? 'light' : 'dark');
    var label = $('#theme-label');
    if (label) { label.textContent = key === 'light' ? '浅色' : '外观'; }
    try { global.localStorage.setItem('nbs2droid.theme', key); } catch (e) {}
  }

  function cycleTheme() {
    var next = currentTheme() === 'light' ? 'dark' : 'light';
    applyTheme(next);
    toast(next === 'light' ? '已切换到浅色' : '已切换到深色');
  }

  /* ======================================================================
     9. 曲目信息辅助
     ====================================================================== */

  function layerInfoById(id) {
    var song = state.song;
    if (!song || !Array.isArray(song.layer_info)) { return null; }
    for (var i = 0; i < song.layer_info.length; i++) {
      if (song.layer_info[i].id === id) { return song.layer_info[i]; }
    }
    return null;
  }

  function usedLayers() {
    var song = state.song;
    if (!song || !Array.isArray(song.layer_info)) { return []; }
    return song.layer_info.map(function (info) { return info.id; });
  }

  function instrumentUsage() {
    var usage = {};
    var song = state.song;
    if (!song || !Array.isArray(song.instruments)) { return usage; }
    song.instruments.forEach(function (item) {
      usage[String(item.id)] = item.count || 0;
    });
    return usage;
  }

  /* ======================================================================
     10. 参考数据（实用工具用，来自原版拟合）
     ====================================================================== */

  var VOL_DIST = { a: -0.2205685177017, b: 5.048336923320 };

  function volumeToDistance(vol) {
    var v = Math.max(0, Math.min(100, Number(vol) || 0));
    if (v >= 100) { return 0; }
    if (v <= 0) { return VOL_DIST.a + VOL_DIST.b * 10; }
    return VOL_DIST.a + VOL_DIST.b * Math.sqrt(100 - v);
  }

  function distanceToVolume(dist) {
    var d = Math.max(0, Number(dist) || 0);
    if (d <= 0) { return 100; }
    var maxDist = VOL_DIST.a + VOL_DIST.b * 10;
    if (d >= maxDist) { return 0; }
    return 100 - Math.pow((d - VOL_DIST.a) / VOL_DIST.b, 2);
  }

  /* ======================================================================
     11. 应用启动
     ====================================================================== */

  function boot() {
    applyTheme(currentTheme());
    state.cfg = normalizeConfig(null);

    // 导航绑定
    $all('.nav-item[data-page]').forEach(function (btn) {
      btn.addEventListener('click', function () { switchPage(btn.getAttribute('data-page')); });
    });
    var themeBtn = $('#btn-theme');
    if (themeBtn) { themeBtn.addEventListener('click', cycleTheme); }

    var retry = $('#bridge-retry');
    if (retry) {
      retry.addEventListener('click', function () {
        setBanner('');
        try { initBridge(); } catch (err) { reportError('重新初始化失败', err); }
      });
    }

    initBridge();
    switchPage(state.page || 'home');
  }

  function initBridge() {
    if (!bridge.available()) {
      state.mock = true;
      state.runtimeReady = true;
      state.cfg = normalizeConfig(null);
      setStatus('bad', '模拟模式');
      setBanner('没有检测到原生桥（window.Native），界面以模拟数据运行，不会真正读写文件。');
      loadVersions(null);
      notifyReady();
      return;
    }

    var snapshot = null;
    if (bridge.has('snapshot')) {
      try { snapshot = bridge.invoke('snapshot'); } catch (err) {
        if (global.console) { global.console.warn('[init] snapshot() 失败：', err); }
      }
    }

    var runtimeReady = snapshot && typeof snapshot.runtimeReady === 'boolean'
      ? snapshot.runtimeReady : null;
    state.mock = bridge.isMock();
    state.version = (snapshot && snapshot.version) || '';
    state.configPath = (snapshot && snapshot.instrumentsPath)
      || (snapshot && snapshot.configPath) || '';
    // 输出目录：优先用原生层当前设置（可能是用户选的 SAF 目录）
    if (snapshot && snapshot.exportDir) { state.outDir = snapshot.exportDir; }
    else if (snapshot && snapshot.outDir) { state.outDir = snapshot.outDir; }
    state.runtimeReady = runtimeReady;

    loadVersions(snapshot);

    if (runtimeReady === false) {
      setStatus('bad', '运行时未就绪');
      setBanner('内置运行时尚未安装完成，部分功能不可用。请返回主界面查看安装进度。');
    } else {
      setStatus('ok', state.mock ? '模拟模式' : '就绪');
      setBanner('');
    }
    notifyReady();
  }

  function loadVersions(snapshot) {
    var list = null;
    if (snapshot && Array.isArray(snapshot.versions)) {
      list = snapshot.versions;
    } else if (bridge.has('versions')) {
      try {
        var res = bridge.invoke('versions');
        if (res && Array.isArray(res.versions)) { list = res.versions; }
      } catch (err) { list = null; }
    }
    if (!list || !list.length) { list = (D && D.VERSIONS) ? D.VERSIONS.slice() : []; }
    state.versions = list;
    if (list.indexOf(state.chosenVersion) < 0 && list.length) {
      state.chosenVersion = list[0];
    }
  }

  function notifyReady() {
    // 项目与乐器数据必须先就位：所有页面渲染都依赖它们。
    // 原生桥没接上时（纯浏览器调试）project/instruments 内部会回退到默认值。
    try { project.load(); } catch (err) { reportError('加载项目失败', err); project.data = defaultProject(); }
    try { instruments.load(); } catch (err) { reportError('加载乐器配置失败', err); }

    state.ready = true;
    var hooks = pageHooks[state.page];
    if (hooks && typeof hooks.onReady === 'function') {
      try { hooks.onReady(); } catch (err) { reportError('页面初始化失败', err); }
    }
  }

  /* 允许页面在 ready 之后补注册 */
  function whenReady(fn) {
    if (state.ready) { try { fn(); } catch (err) { reportError('初始化失败', err); } return; }
    var timer = setInterval(function () {
      if (state.ready) { clearInterval(timer); try { fn(); } catch (err) { reportError('初始化失败', err); } }
    }, 60);
  }

  /* ======================================================================
     11. 项目模型（对齐桌面版 project.json）
     ====================================================================== */

  /** 生成默认项目：结构必须和桌面版保存的 JSON 完全一致 */
  function defaultProject() {
    return {
      app_config: {
        data_version: state.chosenVersion || (D && D.DEFAULT_VERSION) || 'JE_1_20_6',
        input_file: '',
        type: 'schematic',
        output_file: 'output',
        custom_instruments: []
      },
      group_config: {
        0: freshGroup(0, [0])
      }
    };
  }

  function freshGroup(id, layers, coords) {
    return {
      base_coords: coords || ['0', '0', '0'],
      layers: Array.isArray(layers) && layers.length ? layers.slice() : [0],
      block: { base: 'minecraft:iron_block', cover: 'minecraft:iron_block' },
      generation_mode: 'default',
      offset_mode: 'pan'
    };
  }

  /** 把任意来源的项目 JSON 规整成标准结构（与 main.py normalize_project 对齐） */
  function normalizeProject(raw) {
    var project = defaultProject();
    if (!raw || typeof raw !== 'object') { return project; }

    var app = (raw.app_config && typeof raw.app_config === 'object') ? raw.app_config : {};
    ['data_version', 'input_file', 'type', 'output_file'].forEach(function (key) {
      if (typeof app[key] === 'string') { project.app_config[key] = app[key]; }
    });
    if (Array.isArray(app.custom_instruments)) {
      project.app_config.custom_instruments = app.custom_instruments;
    }

    var groupsSrc = raw.group_config;
    // 兼容安卓早期格式 {groups: [...]}
    if (groupsSrc == null && Array.isArray(raw.groups)) {
      groupsSrc = {};
      raw.groups.forEach(function (item, i) {
        if (item && typeof item === 'object') {
          groupsSrc[String(item.id != null ? item.id : i)] = item;
        }
      });
    }

    var out = {};
    var seen = {};
    var entries = [];
    if (groupsSrc && typeof groupsSrc === 'object' && !Array.isArray(groupsSrc)) {
      Object.keys(groupsSrc).forEach(function (key) { entries.push([key, groupsSrc[key]]); });
    } else if (Array.isArray(groupsSrc)) {
      groupsSrc.forEach(function (item, i) { entries.push([i, item]); });
    }
    entries.forEach(function (pair, index) {
      var key = pair[0], value = pair[1];
      if (!value || typeof value !== 'object') { return; }
      var gid = toInt(key, index);
      if (seen[gid]) { return; }
      seen[gid] = true;
      out[gid] = normalizeGroupPayload(value);
    });
    if (!Object.keys(out).length) { out = { 0: freshGroup(0, [0]) }; }
    project.group_config = out;
    return project;
  }

  function normalizeGroupPayload(raw) {
    var coords = raw.base_coords;
    var xy = ['0', '0', '0'];
    if (Array.isArray(coords) && coords.length === 3) {
      xy = coords.map(function (c) { return String(toInt(c, 0)); });
    }
    var block = (raw.block && typeof raw.block === 'object') ? raw.block : {};
    return {
      base_coords: xy,
      layers: normalizeLayers(raw.layers),
      block: {
        base: D.normalizeBlock(block.base, 'minecraft:iron_block'),
        cover: D.normalizeBlock(block.cover, 'minecraft:iron_block')
      },
      generation_mode: ['default', 'staircase', 'staircase_up'].indexOf(raw.generation_mode) >= 0
        ? raw.generation_mode : 'default',
      offset_mode: ['pan', 'volume'].indexOf(raw.offset_mode) >= 0 ? raw.offset_mode : 'pan'
    };
  }

  /** 轨道 ID 接受 [0,1] 或 "0,1,3" 两种写法 */
  function normalizeLayers(raw) {
    var out = [];
    if (typeof raw === 'string') {
      raw.replace(/，/g, ',').split(',').forEach(function (part) {
        var v = toInt(part.trim(), -1);
        if (v >= 0) { out.push(v); }
      });
    } else if (Array.isArray(raw)) {
      raw.forEach(function (item) {
        var v = toInt(item, -1);
        if (v >= 0) { out.push(v); }
      });
    }
    out = out.filter(function (v, i) { return out.indexOf(v) === i; });
    return out.length ? out : [0];
  }

  /** 校验项目并返回错误信息数组（空数组表示合法） */
  function validateProject(project) {
    var errors = [];
    var groups = project.group_config || {};
    var ids = Object.keys(groups);
    if (!ids.length) { errors.push('项目里没有任何轨道组。'); return errors; }
    ids.forEach(function (key) {
      var group = groups[key];
      if (!group) { return; }
      var layers = group.layers || [];
      if (!layers.length) { errors.push('组 ' + key + ' 没有选择任何 NBS 轨道。'); }
      layers.forEach(function (layer) {
        if (layer < 0) { errors.push('组 ' + key + ' 的轨道 ID 必须是非负整数。'); }
      });
    });
    // 位置冲突预检：同坐标 + 同轨道
    var seen = {};
    ids.forEach(function (key) {
      var group = groups[key];
      if (!group) { return; }
      var c = group.base_coords || ['0', '0', '0'];
      var sig = c.join(',');
      var key2 = sig + '|' + (group.layers || []).join(',');
      if (seen[key2] != null) {
        errors.push('组 ' + key + ' 与组 ' + seen[key2] + ' 坐标与轨道完全相同，转换会冲突。');
      } else {
        seen[key2] = key;
      }
    });
    return errors;
  }

  /* ======================================================================
     12. 项目读写（走原生桥）
     ====================================================================== */

  var project = {
    data: null,

    load: function () {
      if (bridge.has('readProject')) {
        try {
          var res = bridge.invoke('readProject');
          var raw = (res && res.project) ? res.project : res;
          this.data = normalizeProject(raw);
        } catch (err) {
          this.data = defaultProject();
        }
      } else {
        this.data = defaultProject();
      }
      return this.data;
    },

    save: function () {
      var json = JSON.stringify(this.data);
      if (bridge.has('saveProject')) {
        var res = bridge.invoke('saveProject', [json]);
        bridge.ensureOk(res, '保存项目失败');
      }
      try { global.localStorage.setItem('nbs2droid.project', json); } catch (e) {}
      return this.data;
    },

    /** 打开项目文件：返回 Promise<{ok, canceled?, message?}> */
    open: function () {
      if (!bridge.has('pickProject')) {
        return Promise.resolve({ ok: false, message: '当前环境不支持选择项目文件' });
      }
      return new Promise(function (resolve) {
        try {
          var res = bridge.invoke('pickProject');
          if (res && res.canceled) { resolve({ ok: false, canceled: true }); return; }
          bridge.ensureOk(res, '打开项目失败');
          var raw = (res && res.project) ? res.project : res;
          project.data = normalizeProject(raw);
          resolve({ ok: true, name: res.name || '' });
        } catch (err) {
          resolve({ ok: false, message: err && err.message ? err.message : String(err) });
        }
      });
    },

    reset: function () {
      this.data = defaultProject();
      return this.data;
    }
  };

  /* ======================================================================
     13. 乐器配置
     ====================================================================== */

  var instruments = {
    data: null,

    load: function () {
      var raw = null;
      if (bridge.has('readInstruments')) {
        try {
          var res = bridge.invoke('readInstruments');
          raw = (res && res.instruments) ? res.instruments : res;
        } catch (err) { raw = null; }
      }
      this.data = normalizeInstruments(raw);
      return this.data;
    },

    save: function () {
      var json = JSON.stringify(this.data);
      if (bridge.has('saveInstruments')) {
        var res = bridge.invoke('saveInstruments', [json]);
        bridge.ensureOk(res, '保存乐器配置失败');
      }
      try { global.localStorage.setItem('nbs2droid.instruments', json); } catch (e) {}
      return this.data;
    }
  };

  function normalizeInstruments(raw) {
    var base = (D && D.defaultConfig) ? D.defaultConfig() : { instruments: {} };
    var merged = {};
    var defaults = base.instruments || {};
    Object.keys(defaults).forEach(function (key) { merged[key] = D.clone(defaults[key]); });
    if (raw && typeof raw === 'object') {
      var src = raw.instruments && typeof raw.instruments === 'object' ? raw.instruments : raw;
      Object.keys(src).forEach(function (key) {
        var entry = src[key];
        if (!entry || typeof entry !== 'object') { return; }
        if (typeof entry.sound !== 'string' || !entry.sound) { return; }
        var prev = merged[key] || {};
        var item = {
          sound: entry.sound,
          block: D.normalizeBlock(entry.block, prev.block || ''),
          label: typeof entry.label === 'string' ? entry.label : (prev.label || '')
        };
        // 拓展音符盒使用的 GM 乐器号；只在模组模式下生效，但始终保留。
        if (typeof entry.gm === 'number' && entry.gm >= 0 && entry.gm <= 128) {
          item.gm = entry.gm;
        }
        merged[key] = item;
      });
    }
    var ext = normalizeModExt(raw);
    return {
      version: 2,
      // 落盘统一用引擎认的 snake_case；界面内部读 modExt 也可以
      mod_ext: ext,
      instruments: merged
    };
  }

  /** 拓展音符盒（Extended Note Block）开关与参数 */
  function normalizeModExt(raw) {
    var src = (raw && (raw.mod_ext || raw.modExt || raw.notebetter)) || {};
    return {
      enabled: !!src.enabled,
      version: typeof src.version === 'string' ? src.version : '',
      velocity: clampInt(src.velocity, 1, 127, 100),
      sustain: clampInt(src.sustain, 1, 72000, 40)
    };
  }

  function clampInt(value, min, max, fallback) {
    var n = toInt(value, NaN);
    if (!isFinite(n)) { return fallback; }
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  /* ======================================================================
     导出
     ====================================================================== */

  global.NBSCore = {
    // DOM
    $: $, $all: $all, el: el, esc: esc, toInt: toInt, show: show, debounce: debounce,
    // 反馈
    toast: toast, toastOk: toastOk, toastErr: toastErr,
    confirmModal: confirmModal, openSheet: openSheet, closeSheet: closeSheet,
    pickBlockSheet: pickBlockSheet,
    // 桥
    bridge: bridge,
    // 状态
    state: state,
    normalizeConfig: normalizeConfig, normalizeGroup: normalizeGroup,
    POLL_INTERVAL: POLL_INTERVAL, CONVERT_TIMEOUT: CONVERT_TIMEOUT,
    // 导航
    registerPage: registerPage, switchPage: switchPage, whenReady: whenReady,
    // 状态条
    setStatus: setStatus, setBanner: setBanner, reportError: reportError,
    // 日志
    pushLog: pushLog, clearLogs: clearLogs,
    // 曲目
    layerInfoById: layerInfoById, usedLayers: usedLayers, instrumentUsage: instrumentUsage,
    // 换算
    volumeToDistance: volumeToDistance, distanceToVolume: distanceToVolume,
    // 项目 / 乐器
    project: project, instruments: instruments,
    defaultProject: defaultProject, normalizeProject: normalizeProject,
    normalizeGroupPayload: normalizeGroupPayload, normalizeLayers: normalizeLayers,
    validateProject: validateProject, normalizeInstruments: normalizeInstruments,
    freshGroup: freshGroup,
    // 启动
    boot: boot
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

})(window, document);
