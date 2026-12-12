/* ==========================================================================
   page-groups.js —— 轨道布局页
   ------------
   对齐桌面版 groups_interface.py 的表格模型（11 列）：
     ID | 起点X | 起点Y | 起点Z | 位置 | NBS轨道ID | 基础方块 | 覆盖方块
     | 生成模式 | 偏移模式 | 操作
   交互与桌面版一致：
   · 添加组 / 复制组 / 删除组 / 创作检查
   · 单元格直接编辑，失焦即写回项目
   · 生成模式与偏移模式用下拉框
   · 「定位」打开坐标规划面板
   · 删除时保留至少一组（桌面版同款约束）
   ========================================================================== */
(function (global) {
  'use strict';

  var C = global.NBSCore;
  var D = global.NBSDefaults;
  var $ = C.$, $all = C.$all, el = C.el, show = C.show, toInt = C.toInt;

  var GEN_MODES = [
    { value: 'default', label: '水平布局' },
    { value: 'staircase', label: '阶梯向下' },
    { value: 'staircase_up', label: '阶梯向上' }
  ];
  var OFFSET_MODES = [
    { value: 'pan', label: '按声像偏移' },
    { value: 'volume', label: '按音量偏移' }
  ];

  var selectedId = null;   // 当前选中行（组 ID）

  /* ======================================================================
     初始化
     ====================================================================== */

  function init() {
    $('#btn-add-group').addEventListener('click', onAddGroup);
    $('#btn-dup-group').addEventListener('click', onDuplicateGroup);
    $('#btn-remove-group').addEventListener('click', onRemoveGroup);
    $('#btn-check-project').addEventListener('click', onCheckProject);
  }

  function onReady() { render(); }

  /* 组数据访问 */

  function groups() {
    var p = C.project.data;
    if (!p) { p = C.project.load(); }
    return p.group_config || {};
  }

  function groupIds() {
    return Object.keys(groups()).map(function (k) { return parseInt(k, 10); })
      .filter(function (n) { return isFinite(n); })
      .sort(function (a, b) { return a - b; });
  }

  function nextGroupId() {
    var ids = groupIds();
    return ids.length ? Math.max.apply(null, ids) + 1 : 0;
  }

  /* ======================================================================
     渲染
     ====================================================================== */

  function render() {
    var tbody = $('#groups-tbody');
    if (!tbody) { return; }
    var ids = groupIds();
    tbody.innerHTML = '';

    show($('#groups-table-wrap'), ids.length > 0);
    show($('#groups-empty'), ids.length === 0);

    var summary = $('#groups-summary');
    if (summary) {
      summary.textContent = ids.length
        ? ids.length + ' 个轨道组 · NBS 轨道从 0 编号，多个 ID 用英文逗号分隔'
        : '轨道 ID 从 0 开始；多个 ID 用英文逗号分隔。';
    }

    ids.forEach(function (gid) {
      tbody.appendChild(buildRow(gid, groups()[String(gid)]));
    });
    updateButtons();
  }

  function buildRow(gid, group) {
    var tr = el('tr');
    tr.setAttribute('data-gid', String(gid));
    if (selectedId === gid) { tr.classList.add('is-selected'); }

    // 0: ID（只读）
    var tdId = el('td', 'cell-id', String(gid));
    tdId.addEventListener('click', function () { selectRow(tr, gid); });
    tr.appendChild(tdId);

    // 1-3: 坐标
    var coords = group.base_coords || ['0', '0', '0'];
    [0, 1, 2].forEach(function (index) {
      var td = el('td', 'cell-num');
      var input = el('input', 'cell-input');
      input.type = 'text';
      input.inputMode = 'numeric';
      input.value = coords[index];
      input.addEventListener('change', function () {
        group.base_coords[index] = String(toInt(input.value, 0));
        input.value = group.base_coords[index];
        markDirty();
      });
      input.addEventListener('focus', function () { selectRow(tr, gid); });
      td.appendChild(input);
      tr.appendChild(td);
    });

    // 4: 定位按钮
    var tdPick = el('td', 'cell-pick');
    var pickBtn = el('button', 'btn btn-xs', '定位');
    pickBtn.type = 'button';
    pickBtn.addEventListener('click', function () {
      selectRow(tr, gid);
      openCoordinatePicker(gid, group);
    });
    tdPick.appendChild(pickBtn);
    tr.appendChild(tdPick);

    // 5: NBS 轨道 ID
    var tdLayers = el('td', 'cell-layers');
    var layerInput = el('input', 'cell-input');
    layerInput.type = 'text';
    layerInput.inputMode = 'numeric';
    layerInput.value = (group.layers || []).join(',');
    layerInput.placeholder = '0,1,3';
    layerInput.addEventListener('change', function () {
      group.layers = C.normalizeLayers(layerInput.value);
      layerInput.value = group.layers.join(',');
      markDirty();
    });
    layerInput.addEventListener('focus', function () { selectRow(tr, gid); });
    tdLayers.appendChild(layerInput);
    tr.appendChild(tdLayers);

    // 6-7: 方块（基础 / 覆盖）
    //   覆盖方块上面要铺红石线，必须是导电方块，所以只列导电的；
    //   但用户手输不导电方块时警告后放行（模组方块、新版方块等情况）。
    [['base', '基础方块', false], ['cover', '覆盖方块', true]].forEach(function (trio) {
      var key = trio[0], title = trio[1], needCond = trio[2];
      var td = el('td', 'cell-block');
      // 注意：<td> 不能直接 display:flex —— 那会让它脱离表格布局，
      // 导致表头和数据列错位。这里套一层 div 承载 flex 布局。
      var inner = el('div', 'cell-block-inner');
      var input = el('input', 'cell-input cell-input-block');
      input.type = 'text';
      input.value = (group.block && group.block[key]) || '';
      input.placeholder = needCond ? 'minecraft:iron_block' : 'minecraft:stone';
      input.readOnly = true;                 // 只读：点击弹窗选，避免手滑输错
      input.addEventListener('focus', function () {
        selectRow(tr, gid);
        input.blur();
        openPicker();
      });

      var swatch = el('button', 'block-swatch');
      swatch.type = 'button';
      swatch.title = '点击选择' + title;
      applySwatch(swatch, input.value);

      function openPicker() {
        var P = global.NBSBlockPicker;
        if (!P) { C.toastErr('方块库未加载'); return; }
        P.pick({
          current: input.value,
          needConductive: needCond,
          title: '选择' + title + '（组 ' + gid + '）'
        }).then(function (picked) {
          if (!picked) { return; }
          input.value = picked;
          if (!group.block) { group.block = {}; }
          group.block[key] = picked;
          applySwatch(swatch, picked);
          markDirty();
          if (needCond && !P.isConductive(picked)) {
            C.toastErr('该方块不导电，红石线可能无法传输');
          }
        });
      }

      swatch.addEventListener('click', function (ev) {
        ev.preventDefault();
        selectRow(tr, gid);
        openPicker();
      });

      inner.appendChild(swatch);
      inner.appendChild(input);
      td.appendChild(inner);
      tr.appendChild(td);
    });

    // 8: 生成模式
    tr.appendChild(buildSelectCell(group, 'generation_mode', GEN_MODES, tr, gid));

    // 9: 偏移模式
    tr.appendChild(buildSelectCell(group, 'offset_mode', OFFSET_MODES, tr, gid));

    // 10: 行操作
    var tdOps = el('td', 'cell-ops');
    var dupBtn = el('button', 'btn btn-xs btn-ghost', '复制');
    dupBtn.type = 'button';
    dupBtn.addEventListener('click', function () {
      selectedId = gid;
      onDuplicateGroup();
    });
    tdOps.appendChild(dupBtn);
    tr.appendChild(tdOps);

    return tr;
  }

  function buildSelectCell(group, key, options, tr, gid) {
    var td = el('td', 'cell-select');
    var sel = el('select', 'cell-select-input');
    options.forEach(function (opt) {
      var o = el('option', null, opt.label);
      o.value = opt.value;
      sel.appendChild(o);
    });
    sel.value = group[key] || options[0].value;
    sel.addEventListener('change', function () {
      group[key] = sel.value;
      markDirty();
      if (key === 'generation_mode' && sel.value !== 'default'
          && (global.NBSCore.state.mode === 'mcfunction')) {
        C.toast('阶梯布局只在 Schematic 格式下生效');
      }
    });
    sel.addEventListener('focus', function () { selectRow(tr, gid); });
    td.appendChild(sel);
    return td;
  }

  /* ======================================================================
     选中与脏标记
     ====================================================================== */

  function selectRow(tr, gid) {
    selectedId = gid;
    $all('#groups-tbody tr').forEach(function (row) {
      row.classList.toggle('is-selected', row === tr);
    });
    updateButtons();
  }

  function updateButtons() {
    var hasSelection = selectedId != null && groups()[String(selectedId)] != null;
    var count = groupIds().length;
    var dup = $('#btn-dup-group');
    var del = $('#btn-remove-group');
    if (dup) { dup.disabled = !hasSelection; }
    // 桌面版同款约束：只剩一组时不允许删除
    if (del) { del.disabled = !hasSelection || count <= 1; }
  }

  function markDirty() {
    C.state.dirty = true;
    // 立即写回项目对象（内存），真正的保存由「保存项目」触发
    try { C.project.save(); } catch (err) { /* 静默：自动保存失败不打断编辑 */ }
  }

  /* ======================================================================
     组操作
     ====================================================================== */

  function onAddGroup() {
    var gc = groups();
    var gid = nextGroupId();
    // 新组一律从原点开始（0,0,0），与桌面版新建组的默认值一致。
    // 之前这里写成 Z 逐次 +24，连续添加几组后坐标就跑到 24/48/72，
    // 用户看到的「默认都是 z24」就是这么来的。
    gc[String(gid)] = {
      base_coords: ['0', '0', '0'],
      layers: [0],
      block: { base: 'minecraft:iron_block', cover: 'minecraft:iron_block' },
      generation_mode: 'default',
      offset_mode: 'pan'
    };
    selectedId = gid;
    render();
    markDirty();
    scrollToGroup(gid);
    C.toast('已添加组 ' + gid);
  }

  function onDuplicateGroup() {
    var gc = groups();
    if (selectedId == null || !gc[String(selectedId)]) {
      C.toastErr('请先选择要复制的组');
      return;
    }
    var source = gc[String(selectedId)];
    var gid = nextGroupId();
    var copy = JSON.parse(JSON.stringify(source));
    var z = toInt(copy.base_coords[2], 0);
    // 桌面版策略：Z +24，越界则 -24
    copy.base_coords[2] = String(z <= 29999976 ? z + 24 : z - 24);
    gc[String(gid)] = copy;
    selectedId = gid;
    render();
    markDirty();
    scrollToGroup(gid);
    C.toast('已复制为组 ' + gid);
  }

  function onRemoveGroup() {
    var gc = groups();
    var ids = groupIds();
    if (selectedId == null || !gc[String(selectedId)]) {
      C.toastErr('请先选择要删除的组');
      return;
    }
    if (ids.length <= 1) {
      C.toastErr('至少需要保留一个轨道组');
      return;
    }
    C.confirmModal({
      title: '删除轨道组',
      message: '确定删除组 ' + selectedId + ' 吗？该操作会立即写入项目。',
      okText: '删除',
      danger: true
    }).then(function (go) {
      if (!go) { return; }
      delete gc[String(selectedId)];
      selectedId = null;
      render();
      markDirty();
      C.toastOk('已删除组');
    });
  }

  function scrollToGroup(gid) {
    var tr = $('#groups-tbody tr[data-gid="' + gid + '"]');
    if (tr && tr.scrollIntoView) {
      tr.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }

  /* ======================================================================
     创作检查（对齐桌面版 check_project）
     ====================================================================== */

  function onCheckProject() {
    var p = C.project.data;
    var errors = C.validateProject(p);
    var notes = [];

    // 额外提示：轨道 ID 是否存在于当前曲目
    var usedSet = {};
    C.usedLayers().forEach(function (id) { usedSet[id] = true; });
    var gc = groups();
    var missingLayers = [];
    Object.keys(gc).forEach(function (key) {
      (gc[key].layers || []).forEach(function (layer) {
        if (C.state.song && !usedSet[layer]) { missingLayers.push(key + ':' + layer); }
      });
    });
    if (missingLayers.length) {
      notes.push('以下轨道 ID 在当前曲目里不存在：' + missingLayers.slice(0, 8).join(', ')
        + (missingLayers.length > 8 ? ' 等 ' + missingLayers.length + ' 项' : ''));
    }

    // 阶梯布局与输出格式的兼容提示
    Object.keys(gc).forEach(function (key) {
      var mode = gc[key].generation_mode;
      if ((mode === 'staircase' || mode === 'staircase_up')
          && C.state.mode === 'mcfunction') {
        notes.push('组 ' + key + ' 用了阶梯布局，但当前输出格式是命令函数，阶梯不会生效。');
      }
    });

    // 坐标重叠检查（同坐标不同组会互相覆盖）
    var coordMap = {};
    Object.keys(gc).forEach(function (key) {
      var sig = (gc[key].base_coords || []).join(',');
      if (coordMap[sig] != null) {
        notes.push('组 ' + key + ' 与组 ' + coordMap[sig] + ' 起点坐标相同，可能互相覆盖。');
      } else {
        coordMap[sig] = key;
      }
    });

    var lines = [];
    if (errors.length) { lines = lines.concat(errors); }
    if (notes.length) { lines = lines.concat(notes); }

    if (!lines.length) {
      C.confirmModal({
        title: '创作检查通过',
        message: '共 ' + Object.keys(gc).length + ' 个轨道组，坐标与轨道设置没有发现明显问题。',
        okText: '好的',
        cancelText: '关闭'
      });
      return;
    }
    C.confirmModal({
      title: '创作检查发现 ' + lines.length + ' 个问题',
      message: lines.join('\n'),
      okText: '我知道了',
      cancelText: '关闭'
    });
  }

  /* ======================================================================
     坐标规划面板（对应桌面版的 coordinate_picker）
     ====================================================================== */


  /** 把方块贴图应用到色块按钮上（没有贴图时退回 CSS 色板） */
  function applySwatch(btn, blockId) {
    var P = global.NBSBlockPicker;
    btn.setAttribute('data-block', blockId || '');
    var url = P ? P.thumb(blockId) : '';
    if (url) {
      btn.style.backgroundImage = 'url(' + url + ')';
      btn.style.backgroundSize = 'cover';
      btn.style.imageRendering = 'pixelated';
      btn.classList.add('has-thumb');
    } else {
      btn.style.backgroundImage = '';
      btn.classList.remove('has-thumb');
    }
    var P2 = global.NBSBlockPicker;
    btn.title = (P2 ? P2.label(blockId) : blockId) + ' · 点击更换';
  }

  function openCoordinatePicker(gid, group) {
    var wrap = el('div', 'coord-picker');

    wrap.appendChild(el('p', 'hint',
      '设置组 ' + gid + ' 在世界里的起点。X 向东为正，Y 向上为正，Z 向南为正。'
      + '图上会标出所有已确定的轨道组，双指缩放、单指拖动点可直接改坐标。'));

    // 坐标输入
    var coordBox = el('div', 'coord-inputs');
    var inputs = {};
    [['x', 'X', 0], ['y', 'Y', 1], ['z', 'Z', 2]].forEach(function (def) {
      var field = el('div', 'coord-field');
      field.appendChild(el('label', 'coord-label', def[1]));
      var input = el('input', 'input coord-input');
      input.type = 'text';
      input.inputMode = 'numeric';
      input.value = String(toInt(group.base_coords[def[2]], 0));
      input.addEventListener('input', updatePreview);
      inputs[def[0]] = input;
      field.appendChild(input);
      coordBox.appendChild(field);
    });
    wrap.appendChild(coordBox);

    // 快捷调整
    var nudge = el('div', 'coord-nudge');
    [['X −16', 'x', -16], ['X +16', 'x', 16],
     ['Y −8', 'y', -8], ['Y +8', 'y', 8],
     ['Z −16', 'z', -16], ['Z +16', 'z', 16]].forEach(function (def) {
      var btn = el('button', 'btn btn-sm btn-ghost', def[0]);
      btn.type = 'button';
      btn.addEventListener('click', function () {
        var current = toInt(inputs[def[1]].value, 0);
        inputs[def[1]].value = String(current + def[2]);
        updatePreview();
      });
      nudge.appendChild(btn);
    });
    wrap.appendChild(nudge);

    // 预览
    var preview = el('div', 'coord-preview');
    wrap.appendChild(preview);

    var viewAxis = 'xy';   // xy：俯视（X-Z 的 X 与 Y？）—— xy 表示水平 X、竖直 Y，符合桌面版南视图

    // 平面图容器
    var mapBox = el('div', 'coord-map-box');
    var map = NBSCoordMap.create({
      points: collectPoints,
      activeId: function () { return gid; },
      axis: function () { return viewAxis; },
      onMove: function (id, x, y, z) {
        var gc = groups();
        var target = gc[String(id)];
        if (!target) { return; }
        target.base_coords = [String(x), String(y), String(z)];
        if (id === gid) {
          inputs.x.value = String(x);
          inputs.y.value = String(y);
          inputs.z.value = String(z);
        }
        markDirty();
        updatePreview();
      },
      onSelect: function (id) {
        // 点中别的组：切换规划目标（桌面版同款行为）
        if (id === gid) { return; }
        var target = groups()[String(id)];
        if (!target) { return; }
        sheet.close();
        openCoordinatePicker(id, target);
      },
      onCommit: function () {
        markDirty();
        render();
      }
    });
    mapBox.appendChild(map.canvas);
    preview.appendChild(mapBox);

    // 图例 / 视角切换 / 工具按钮
    var tools = el('div', 'coord-tools');
    var axisBtn = el('button', 'btn btn-sm btn-ghost', '视角 X-Y');
    axisBtn.type = 'button';
    axisBtn.addEventListener('click', function () {
      viewAxis = viewAxis === 'xy' ? 'zy' : 'xy';
      axisBtn.textContent = viewAxis === 'xy' ? '视角 X-Y' : '视角 Z-Y';
      map.draw();
    });
    var fitBtn = el('button', 'btn btn-sm btn-ghost', '全览');
    fitBtn.type = 'button';
    fitBtn.addEventListener('click', function () { map.fitAll(); });
    var centerBtn = el('button', 'btn btn-sm btn-ghost', '居中');
    centerBtn.type = 'button';
    centerBtn.addEventListener('click', function () { map.centerOnActive(); });
    var zoomOutBtn = el('button', 'btn btn-sm btn-ghost', '−');
    zoomOutBtn.type = 'button';
    zoomOutBtn.addEventListener('click', function () { map.zoomBy(1 / 1.3); });
    var zoomInBtn = el('button', 'btn btn-sm btn-ghost', '+');
    zoomInBtn.type = 'button';
    zoomInBtn.addEventListener('click', function () { map.zoomBy(1.3); });
    [axisBtn, fitBtn, centerBtn, zoomOutBtn, zoomInBtn].forEach(function (b) {
      tools.appendChild(b);
    });
    preview.appendChild(tools);

    // 图例：色点 + 组号
    var legend = el('div', 'coord-legend');
    preview.appendChild(legend);

    // 数据源：所有已确定的轨道组；当前组用输入框里的实时值
    function collectPoints() {
      var gc = groups();
      var list = [];
      Object.keys(gc).forEach(function (key) {
        var n = parseInt(key, 10);
        if (!isFinite(n)) { return; }
        var coords = (gc[key] && gc[key].base_coords) || ['0', '0', '0'];
        var point = {
          id: n,
          x: toInt(coords[0], 0),
          y: toInt(coords[1], 0),
          z: toInt(coords[2], 0)
        };
        if (n === gid) {
          point.x = toInt(inputs.x.value, 0);
          point.y = toInt(inputs.y.value, 0);
          point.z = toInt(inputs.z.value, 0);
        }
        list.push(point);
      });
      return list;
    }

    function updateLegend() {
      var gc = groups();
      var ids = Object.keys(gc).map(function (k) { return parseInt(k, 10); })
        .filter(function (n) { return isFinite(n); })
        .sort(function (a, b) { return a - b; });
      legend.innerHTML = '';
      ids.forEach(function (id) {
        var chip = el('span', 'coord-legend-item' + (id === gid ? ' is-active' : ''), 'ID:' + id);
        var dot = el('i', 'coord-legend-dot');
        dot.style.background = id === gid ? 'var(--accent)' : NBSCoordMap.colorById(id);
        chip.insertBefore(dot, chip.firstChild);
        legend.appendChild(chip);
      });
    }

    function updateInfo() {
      var x = toInt(inputs.x.value, 0);
      var y = toInt(inputs.y.value, 0);
      var z = toInt(inputs.z.value, 0);
      preview.querySelectorAll('.coord-preview-row').forEach(function (node) {
        node.parentNode.removeChild(node);
      });
      var rows = [
        ['起点', '(' + x + ', ' + y + ', ' + z + ')'],
        ['覆盖轨道', (group.layers || []).join(', ') || '未设置'],
        ['生成模式', labelOf(GEN_MODES, group.generation_mode)],
        ['偏移模式', labelOf(OFFSET_MODES, group.offset_mode)]
      ];
      var infoBox = preview.querySelector('.coord-info');
      infoBox.innerHTML = '';
      rows.forEach(function (pair) {
        var row = el('div', 'coord-preview-row');
        row.appendChild(el('span', 'cp-key', pair[0]));
        row.appendChild(el('span', 'cp-val', pair[1]));
        infoBox.appendChild(row);
      });
    }

    function updatePreview() {
      updateInfo();
      map.draw();
    }

    // 组装顺序：标题 → 信息 → 图 → 工具 → 图例 → 动作
    var infoBox = el('div', 'coord-info');
    preview.insertBefore(infoBox, preview.firstChild);

    var onResize = function () { map.resize(); };
    global.addEventListener('resize', onResize);
    var sheet = C.openSheet('规划组 ' + gid + ' 的位置', wrap, function () {
      global.removeEventListener('resize', onResize);
    });

    updateLegend();
    updatePreview();
    // 面板有入场动画，等布局完成再测量尺寸、适配视野
    requestAnimationFrame(function () {
      map.resize();
      map.fitAll();
    });

    // 应用 / 取消
    var actions = el('div', 'coord-actions');
    var cancelBtn = el('button', 'btn btn-ghost', '取消');
    cancelBtn.type = 'button';
    var applyBtn = el('button', 'btn btn-primary', '应用坐标');
    applyBtn.type = 'button';
    actions.appendChild(cancelBtn);
    actions.appendChild(applyBtn);
    wrap.appendChild(actions);

    cancelBtn.addEventListener('click', function () { sheet.close(); });
    applyBtn.addEventListener('click', function () {
      group.base_coords = [
        String(toInt(inputs.x.value, 0)),
        String(toInt(inputs.y.value, 0)),
        String(toInt(inputs.z.value, 0))
      ];
      sheet.close();
      render();
      markDirty();
      C.toastOk('组 ' + gid + ' 坐标已更新为 (' + group.base_coords.join(', ') + ')');
    });
  }

  function labelOf(options, value) {
    for (var i = 0; i < options.length; i++) {
      if (options[i].value === value) { return options[i].label; }
    }
    return value || '未设置';
  }

  /* ======================================================================
     注册
     ====================================================================== */

  C.registerPage('groups', {
    onReady: onReady,
    onShow: function () {
      // 从曲目页可能新建了分组，回来要重画
      render();
    }
  });

  init();

})(window);
