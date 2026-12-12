/* ==========================================================================
   page-home.js —— 创作项目页
   ------------
   对齐桌面版 home_interface.py：
   · 歌曲概览：曲名 / 四个指标（音符数、使用轨道数、超出音域数、自定义音符数）
   · 输出参数：Minecraft 目标版本、输出格式（WorldEdit .schem / 命令函数 .mcfunction）
   · 操作：打开项目、保存项目、开始导出
   · 进度条 + 日志 + 状态栏
   ========================================================================== */
(function (global) {
  'use strict';

  var C = global.NBSCore;
  var D = global.NBSDefaults;
  var $ = C.$, $all = C.$all, el = C.el, show = C.show;
  var S = C.state;

  /* 音符盒有效音高范围：F#3(54) ~ F#5(78)，共 25 个半音 */
  var NOTE_MIN = 33;   // NBS key 0 对应 F#3，但歌曲常用区间从 33 起
  var NOTE_MAX = 57;

  var pollTimer = null;
  var convertStartedAt = 0;

  /* ======================================================================
     初始化
     ====================================================================== */

  function init() {
    $('#btn-pick').addEventListener('click', onPickNbs);
    $('#btn-start').addEventListener('click', onStartConvert);
    $('#btn-load-config').addEventListener('click', onOpenProject);
    $('#btn-save-config').addEventListener('click', onSaveProject);
    $('#btn-pick-dir').addEventListener('click', onPickOutputDir);
    $('#btn-open-result').addEventListener('click', onOpenResult);

    $('#sel-version').addEventListener('change', function () {
      S.chosenVersion = this.value;
      if (C.project.data) { C.project.data.app_config.data_version = this.value; }
    });
    $('#sel-type').addEventListener('change', function () {
      S.mode = this.value;
      if (C.project.data) { C.project.data.app_config.type = this.value; }
    });
    $('#input-outname').addEventListener('input', function () {
      S.outName = this.value.trim();
      if (C.project.data) { C.project.data.app_config.output_file = this.value.trim(); }
    });
  }

  function onReady() {
    loadVersionsIntoSelect();
    syncFromProject();
    showOutputDir();
    if (S.nbsPath) { inspectNbs(S.nbsPath); }
  }

  function loadVersionsIntoSelect() {
    var sel = $('#sel-version');
    if (!sel) { return; }
    sel.innerHTML = '';
    var list = S.versions && S.versions.length ? S.versions : (D.FALLBACK_VERSIONS || []);
    list.forEach(function (name) {
      var opt = el('option', null, prettyVersion(name));
      opt.value = name;
      sel.appendChild(opt);
    });
    if (list.indexOf(S.chosenVersion) >= 0) { sel.value = S.chosenVersion; }
    else if (list.length) { sel.value = list[0]; S.chosenVersion = list[0]; }
  }

  function prettyVersion(name) {
    // JE_1_20_6 → 1.20.6；BE_* 保持原样
    var m = /^JE_(.+)$/.exec(String(name));
    if (!m) { return String(name); }
    return m[1].replace(/_/g, '.');
  }

  /** 从项目数据同步到界面控件 */
  function syncFromProject() {
    var p = C.project.data;
    if (!p) { return; }
    var app = p.app_config || {};
    if (app.data_version) {
      S.chosenVersion = app.data_version;
      var sel = $('#sel-version');
      if (sel && Array.prototype.indexOf.call(sel.options, undefined) !== -1) { /* noop */ }
      if (sel) {
        for (var i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value === app.data_version) { sel.selectedIndex = i; break; }
        }
      }
    }
    if (app.type && (app.type === 'schematic' || app.type === 'mcfunction')) {
      S.mode = app.type;
      $('#sel-type').value = app.type;
    }
    if (typeof app.output_file === 'string') {
      S.outName = app.output_file;
      $('#input-outname').value = app.output_file;
    }
  }

  function showOutputDir() {
    var input = $('#input-outdir');
    if (!input) { return; }
    input.value = S.outDir || '应用默认目录（Download/DSH-Go）';
  }

  /* ======================================================================
     选择 NBS / 曲目分析
     ====================================================================== */

  function onPickNbs() {
    if (!C.bridge.has('pickNbs')) {
      C.toastErr('当前环境无法选择文件');
      return;
    }
    try {
      var res = C.bridge.invoke('pickNbs');
      if (res && res.canceled) { return; }
      C.bridge.ensureOk(res, '选择文件失败');
      S.nbsPath = res.path || '';
      S.nbsName = res.name || '';
      if (C.project.data) {
        C.project.data.app_config.input_file = S.nbsPath;
      }
      inspectNbs(S.nbsPath);
    } catch (err) {
      C.reportError('选择文件失败', err);
    }
  }

  function inspectNbs(path) {
    show($('#inspect-loading'), true);
    $('#song-title').textContent = '正在读取文件…';
    $('#song-meta').textContent = baseName(path);
    try {
      var res = C.bridge.invoke('inspect', [path]);
      C.bridge.ensureOk(res, '读取曲目信息失败');
      applySong(res);
    } catch (err) {
      $('#song-title').textContent = '读取失败';
      $('#song-meta').textContent = err && err.message ? err.message : String(err);
      show($('#home-metrics'), false);
      C.reportError('读取曲目信息失败', err);
    } finally {
      show($('#inspect-loading'), false);
    }
  }

  /** 当前是否允许使用拓展音符盒 */
  function hasModEnabled() {
    var data = C.instruments.data;
    var mod = (data && (data.mod_ext || data.modExt)) || null;
    return !!(mod && mod.enabled);
  }

  function baseName(path) {
    var text = String(path || '');
    var parts = text.split(/[\\/]/);
    return parts[parts.length - 1] || text;
  }

  /** 把 inspect 结果填进概览卡片（对齐桌面版四项指标） */
  function applySong(song) {
    S.song = song;
    S.selectedLayers = {};
    C.usedLayers().forEach(function (id) { S.selectedLayers[id] = true; });

    $('#song-title').textContent = song.name || '未命名';
    var meta = [];
    if (song.author) { meta.push('作者：' + song.author); }
    if (song.tempo) {
      // tempo 是 tick/秒，BPM 需按每 4 tick 一拍换算成每分钟
      var bpm = Math.round(song.tempo * 60 / 4);
      meta.push('约 ' + bpm + ' BPM');
    }
    if (song.duration_seconds) { meta.push(formatDuration(song.duration_seconds)); }
    if (song.layers) { meta.push(song.layers + ' 条轨道'); }
    $('#song-meta').textContent = meta.length ? meta.join(' · ') : '已载入';

    // 四个指标：音符数 / 轨道数 / 超原版音域的音符数 / 需要拓展音色的音色数
    var outOfRangeNotes = 0;
    var extSounds = 0;
    var totalNotes = 0;
    if (Array.isArray(song.instruments)) {
      song.instruments.forEach(function (item) {
        totalNotes += item.count || 0;
        // 原版音域是 NBS key 33–57，范围外的音符原版发不出正确音高
        if (item.key_min < NOTE_MIN || item.key_max > NOTE_MAX) {
          outOfRangeNotes += (item.count || 0) - (item.in_range || 0);
        }
        // 原版 16 音色之外，或者有音符越界，这一种音色就需要拓展
        if (item.vanilla === false || item.needs_ext) { extSounds++; }
      });
    } else if (Array.isArray(song.key_range)) {
      if (song.key_range[0] < NOTE_MIN || song.key_range[1] > NOTE_MAX) {
        outOfRangeNotes = 1;
      }
    }

    setMetric('#m-notes', song.notes);
    setMetric('#m-layers', song.layers);
    setMetric('#m-range', outOfRangeNotes);
    setMetric('#m-custom', extSounds);
    show($('#home-metrics'), true);

    // 状态文字
    var findings = [];
    if (extSounds > 0) {
      findings.push(extSounds + ' 种音色原版表达不了（音色缺失或音高越界），'
        + '导出时会自动改用拓展音符盒。');
    }
    if (extSounds > 0 && !hasModEnabled()) {
      findings.push('去「音色映射」页可以确认或调整。');
    }
    if (song.notes > 20000) {
      findings.push('音符较多（' + song.notes + ' 个），生成可能稍慢。');
    }
    $('#analysis-status').textContent = findings.length
      ? findings.join(' ')
      : '全部音色和音高都能用原版音符盒表达，不需要模组。';

    // 首次载入曲目时，若项目还是空的，按实际轨道生成分组
    maybeSeedProject(song);
  }

  function setMetric(sel, value) {
    var node = $(sel);
    if (!node) { return; }
    node.textContent = (value == null) ? '—' : fmtInt(value);
  }

  function fmtInt(v) {
    var n = Number(v);
    if (!isFinite(n)) { return '—'; }
    return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function formatDuration(seconds) {
    var total = Math.round(Number(seconds) || 0);
    var m = Math.floor(total / 60);
    var s = total % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }

  /**
   * 曲目载入后，如果项目里只有默认那一个空组（layers=[0] 且组数=1），
   * 就按每条实际轨道生成分组，省得用户从零手动添加。
   * 这只是「新建项目」时的便利，不覆盖用户已有布局。
   */
  function maybeSeedProject(song) {
    var p = C.project.data;
    if (!p) { return; }
    var groups = p.group_config || {};
    var keys = Object.keys(groups);
    var isPristine = keys.length === 1 && keys[0] === '0'
      && groups['0'] && (groups['0'].layers || []).join(',') === '0'
      && groups['0'].base_coords.join(',') === '0,0,0';
    if (!isPristine) { return; }

    var layers = C.usedLayers();
    if (layers.length <= 1) { return; }

    var next = {};
    layers.forEach(function (layerId, index) {
      var info = C.layerInfoById(layerId);
      next[index] = {
        base_coords: ['0', '0', String(index * 4)],
        layers: [layerId],
        block: { base: 'minecraft:iron_block', cover: 'minecraft:iron_block' },
        generation_mode: 'default',
        offset_mode: 'pan'
      };
    });
    p.group_config = next;
    C.toastOk('已按 ' + layers.length + ' 条轨道生成初始布局，可在「轨道分组」页调整');
  }

  /* ======================================================================
     项目读写
     ====================================================================== */

  function onOpenProject() {
    C.project.open().then(function (res) {
      if (!res.ok) {
        if (!res.canceled) { C.toastErr(res.message || '打开项目失败'); }
        return;
      }
      syncFromProject();
      C.toastOk('项目已加载' + (res.name ? '：' + res.name : ''));
      var groups = C.project.data.group_config || {};
      C.toast('共 ' + Object.keys(groups).length + ' 个轨道组');
    });
  }

  function onSaveProject() {
    collectSettings();
    var errors = C.validateProject(C.project.data);
    if (errors.length) {
      C.confirmModal({
        title: '设置有误',
        message: errors.join('\n'),
        okText: '仍然保存',
        cancelText: '返回修改'
      }).then(function (go) {
        if (go) { doSave(); }
      });
      return;
    }
    doSave();
  }

  function doSave() {
    try {
      C.project.save();
      C.toastOk('项目已保存');
    } catch (err) {
      C.reportError('保存项目失败', err);
    }
  }

  /** 把界面控件值写回项目对象 */
  function collectSettings() {
    var p = C.project.data;
    if (!p) { return; }
    p.app_config.data_version = $('#sel-version').value || S.chosenVersion;
    p.app_config.type = $('#sel-type').value || S.mode;
    p.app_config.output_file = ($('#input-outname').value || '').trim();
    p.app_config.input_file = S.nbsPath || p.app_config.input_file || '';
  }

  function onPickOutputDir() {
    if (!C.bridge.has('pickOutputDir')) {
      C.toastErr('当前环境不支持选择输出目录');
      return;
    }
    try {
      var res = C.bridge.invoke('pickOutputDir');
      if (res && res.canceled) { return; }
      C.bridge.ensureOk(res, '选择目录失败');
      S.outDir = res.path || '';
      showOutputDir();
      C.toastOk('输出目录已设为 ' + (res.display || res.path));
    } catch (err) {
      C.reportError('选择输出目录失败', err);
    }
  }

  /* ======================================================================
     转换
     ====================================================================== */

  function onStartConvert() {
    if (S.converting) {
      C.toast('正在转换中，请稍候');
      return;
    }
    if (!S.nbsPath) {
      C.toastErr('请先选择一个 .nbs 文件');
      return;
    }
    collectSettings();

    var errors = C.validateProject(C.project.data);
    if (errors.length) {
      C.confirmModal({
        title: '设置有误',
        message: errors.join('\n'),
        okText: '仍然导出',
        cancelText: '返回修改'
      }).then(function (go) {
        if (go) { startConvert(); }
      });
      return;
    }
    startConvert();
  }

  function startConvert() {
    var p = C.project.data;
    var opts = {
      nbs: S.nbsPath,
      projectJson: JSON.stringify(p),
      instrumentsJson: JSON.stringify(C.instruments.data || {}),
      outName: ($('#input-outname').value || '').trim(),
      mode: $('#sel-type').value || 'schematic',
      version: $('#sel-version').value || S.chosenVersion
    };

    C.clearLogs();
    show($('#progress-card'), true);
    show($('#result-card'), false);
    show($('#progress-actions'), false);
    setProgress(0, '准备中…');
    S.converting = true;
    convertStartedAt = new Date().getTime();
    $('#btn-start').disabled = true;
    $('#btn-start').textContent = '转换中…';

    try {
      var res = C.bridge.invoke('convert', [JSON.stringify(opts)]);
      C.bridge.ensureOk(res, '启动转换失败');
      startPolling();
    } catch (err) {
      finishConvert(false, err && err.message ? err.message : String(err));
    }
  }

  function startPolling() {
    stopPolling();
    var epoch = (S.pollEpoch || 0) + 1;
    S.pollEpoch = epoch;

    pollTimer = setInterval(function () {
      if (S.pollEpoch !== epoch) { stopPolling(); return; }
      pollOnce();
    }, C.POLL_INTERVAL);
    S.pollTimer = pollTimer;
  }

  function stopPolling() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    S.pollTimer = null;
  }

  function pollOnce() {
    var st;
    try {
      st = C.bridge.invoke('progress');
    } catch (err) {
      finishConvert(false, '读取进度失败：' + (err && err.message ? err.message : err));
      return;
    }
    if (!st) { return; }

    if (Array.isArray(st.logs) && st.logs.length) {
      st.logs.forEach(function (line) { C.pushLog(line); });
      appendHomeLog(st.logs);
    }
    if (typeof st.value === 'number') {
      setProgress(st.value, st.message || '');
    } else if (st.message) {
      $('#progress-msg').textContent = st.message;
    }

    if (st.running) {
      // 超时保护
      if (new Date().getTime() - convertStartedAt > C.CONVERT_TIMEOUT) {
        finishConvert(false, '转换超时，已中止');
        if (C.bridge.has('cancelConvert')) {
          try { C.bridge.invoke('cancelConvert'); } catch (e) {}
        }
      }
      return;
    }

    // 已结束
    if (st.error) {
      finishConvert(false, st.error);
    } else if (st.file || st.type === 'done') {
      finishConvert(true, null, st);
    } else if (st.value >= 100) {
      finishConvert(true, null, st);
    } else {
      finishConvert(false, st.message || '转换结束但未产出文件');
    }
  }

  function setProgress(value, message) {
    var pct = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    var fill = $('#progress-fill');
    if (fill) { fill.style.width = pct + '%'; }
    var label = $('#progress-pct');
    if (label) { label.textContent = pct + '%'; }
    if (message) { $('#progress-msg').textContent = message; }
  }

  function appendHomeLog(lines) {
    var box = $('#home-log');
    if (!box) { return; }
    lines.forEach(function (line) {
      if (!line) { return; }
      var row = el('div', 'log-line', line);
      box.appendChild(row);
    });
    box.scrollTop = box.scrollHeight;
  }

  function finishConvert(ok, error, st) {
    stopPolling();
    S.converting = false;
    $('#btn-start').disabled = false;
    $('#btn-start').textContent = '开始导出';

    if (!ok) {
      setProgress(0, '失败');
      $('#progress-msg').textContent = error || '转换失败';
      C.toastErr(error || '转换失败');
      C.pushLog('[ERROR] ' + (error || '转换失败'));
      return;
    }

    setProgress(100, '完成');
    $('#progress-msg').textContent = '导出完成';
    C.toastOk('导出完成');

    var result = st || {};
    S.lastResult = result;
    C.state.lastResult = result;
    renderResult(result);
    show($('#progress-actions'), true);
    show($('#result-card'), true);
    // 通知插件：导出完成，插件可据此做后处理、通知或统计
    if (C.plugins) {
      C.plugins.emit('convert:done', {
        file: result.file || '', size: result.size || 0,
        blocks: result.blocks || 0, mode: result.mode || '', nbs: S.nbsPath || ''
      });
    }
  }

  function renderResult(st) {
    var grid = $('#result-grid');
    if (!grid) { return; }
    grid.innerHTML = '';
    var rows = [];
    if (st.file) { rows.push(['文件', st.file]); }
    if (st.size != null) { rows.push(['大小', fmtBytes(st.size)]); }
    if (st.blocks != null) { rows.push(['方块数', fmtInt(st.blocks)]); }
    rows.push(['格式', $('#sel-type').value === 'mcfunction' ? '.mcfunction' : '.schem']);
    rows.push(['版本', prettyVersion($('#sel-version').value)]);

    rows.forEach(function (pair) {
      var item = el('div', 'result-item');
      item.appendChild(el('span', 'result-label', pair[0]));
      item.appendChild(el('span', 'result-value', pair[1]));
      grid.appendChild(item);
    });
  }

  function fmtBytes(n) {
    var v = Number(n) || 0;
    if (v < 1024) { return v + ' B'; }
    if (v < 1024 * 1024) { return (v / 1024).toFixed(1) + ' KB'; }
    return (v / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function onOpenResult() {
    if (!S.lastResult || !S.lastResult.file) { return; }
    if (C.bridge.has('openPath')) {
      try { C.bridge.invoke('openPath', [S.lastResult.file]); } catch (e) {}
    }
    C.toast('文件位置：' + S.lastResult.file);
  }

  /* ======================================================================
     注册
     ====================================================================== */

  C.registerPage('home', {
    onReady: onReady,
    onShow: function () {
      showOutputDir();
      if (S.nbsPath && !S.song) { inspectNbs(S.nbsPath); }
    }
  });

  init();

})(window);
