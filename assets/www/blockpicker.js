/* ==========================================================================
   blockpicker.js —— 方块选择弹窗
   ------------
   给「轨道分组」页的基础方块 / 覆盖方块用。交互照坐标选择器：
   顶部输入框，输入任意片段即时筛选，下面是带贴图的方块列表。

   排序规则（越大越靠前）：
     · 名称开头匹配 > 名称包含 > 中文名包含
     · 完全匹配置顶
     · 当前已选方块置顶并打勾

   导电性：覆盖方块需要能承载红石线（方块顶面要能充能），
   所以 pickBlock({needConductive:true}) 默认只列导电方块；
   用户强行输入不导电的方块时给出警告但允许（force 放行）。
   ========================================================================== */
(function (global) {
  'use strict';

  var C = global.NBSCore;
  var el = C.el;
  var DB = global.NBS_BLOCKS || [];
  var CURRENT = null;          // 当前弹窗状态

  /** 方块 id 规范化：补 minecraft: 前缀 */
  function normalize(id) {
    var s = String(id || '').trim().toLowerCase();
    if (!s) { return ''; }
    if (s.indexOf(':') < 0) { s = 'minecraft:' + s; }
    return s;
  }

  /** 按 id 取方块记录 */
  var INDEX = null;
  function index() {
    if (INDEX) { return INDEX; }
    INDEX = {};
    DB.forEach(function (b) { INDEX[b.id] = b; });
    return INDEX;
  }

  function byId(id) { return index()[normalize(id)] || null; }

  /** 该方块是否导电（能承载红石线） */
  function isConductive(id) {
    var b = byId(id);
    return b ? !!b.c : true;    // 未知方块按导电处理，交给用户决定
  }

  /* 非完整方块：门/活板门/栅栏/台阶/楼梯/玻璃板这些不能在上面铺红石线，
     红石线会掉落或连不上。数据层已过滤，这里再做一层兜底，
     防止旧数据或后续追加的方块混进来。 */
  var NONFULL_SUFFIX = [
    '_door', '_trapdoor', '_fence', '_fence_gate', '_wall', '_pane', '_stairs',
    '_slab', '_button', '_pressure_plate', '_sign', '_banner', '_bed', '_carpet',
    '_torch', '_lantern', '_candle', '_rail', '_skull', '_head', '_sapling',
    '_flower', '_tulip', '_orchid', '_blossom', '_coral', '_coral_fan', '_fan',
    '_wart', '_roots', '_sprouts', '_grass', '_fern', '_vine', '_kelp',
    '_seagrass', '_cactus', '_bamboo', '_berries', '_crop', '_wheat',
    '_carrots', '_potatoes', '_beetroots', '_stem', '_fungus', '_mushroom',
    '_azalea', '_dripleaf', '_spore_blossom', '_chain', '_cobweb', '_ladder',
    '_scaffolding', '_lever', '_wire', '_repeater', '_comparator', '_observer',
    '_piston', '_dispenser', '_dropper', '_hopper', '_brewing_stand',
    '_cauldron', '_composter', '_anvil', '_chest', '_barrel', '_furnace',
    '_smoker', '_blast_furnace', '_beehive', '_bee_nest', '_campfire',
    '_conduit', '_beacon', '_spawner', '_jukebox', '_note_block',
    '_daylight_detector', '_tripwire', '_tripwire_hook', '_lectern',
    '_grindstone', '_stonecutter', '_loom', '_cartography_table',
    '_fletching_table', '_smithing_table', '_enchanting_table', '_bell',
    '_frame', '_pot', '_cake', '_sea_pickle', '_turtle_egg', '_frogspawn',
    '_sculk', '_pink_petals', '_shelf', '_hanging_sign'
  ];
  var NONFULL_EXACT = {
    'torch': 1, 'soul_torch': 1, 'redstone_torch': 1, 'ladder': 1,
    'scaffolding': 1, 'lever': 1, 'redstone_wire': 1, 'tripwire': 1,
    'repeater': 1, 'comparator': 1, 'cobweb': 1, 'vine': 1, 'chain': 1,
    'lantern': 1, 'soul_lantern': 1, 'sea_pickle': 1, 'cake': 1,
    'conduit': 1, 'dragon_egg': 1, 'iron_bars': 1, 'air': 1
  };

  /** 是否完整立方体方块（能承载红石线） */
  function isFullBlock(id) {
    var b = byId(id);
    var n = b ? b.n : normalize(id).replace('minecraft:', '');
    if (NONFULL_EXACT[n]) { return false; }
    for (var i = 0; i < NONFULL_SUFFIX.length; i++) {
      if (n.length > NONFULL_SUFFIX[i].length
          && n.slice(-NONFULL_SUFFIX[i].length) === NONFULL_SUFFIX[i]) {
        return false;
      }
    }
    return true;
  }

  /** 取贴图 data URI */
  function thumb(id) {
    var b = byId(id);
    return b ? ('data:image/png;base64,' + b.t) : '';
  }

  /** 中文名，取不到就退回方块名 */
  function label(id) {
    var b = byId(id);
    return b ? b.z : (String(id || '').replace('minecraft:', ''));
  }

  /* ----------------------------------------------------------------------
     搜索打分
     ---------------------------------------------------------------------- */
  function score(b, q) {
    if (!q) { return 0; }
    var n = b.n;                        // 英文 id（不含 minecraft:）
    var z = (b.z || '').toLowerCase();  // 中文名
    var s = 0;
    if (n === q) { return 1000; }
    if (n.indexOf(q) === 0) { s += 500; }
    else if (n.indexOf(q) > 0) { s += 300; }
    if (z && z === q) { s += 400; }
    else if (z && z.indexOf(q) === 0) { s += 260; }
    else if (z && z.indexOf(q) > 0) { s += 140; }
    // 短名优先，避免 stone 被 polished_andesite_wall 之类压住
    s += Math.max(0, 60 - n.length);
    return s;
  }

  function search(q, opt) {
    q = String(q || '').trim().toLowerCase();
    var needCond = opt && opt.needConductive;
    var cur = opt && opt.current ? normalize(opt.current) : '';
    var list = DB.filter(function (b) {
      if (!isFullBlock(b.id)) { return false; }   // 兜底：非完整方块不上列表
      if (needCond && !b.c) { return false; }
      if (!q) { return true; }
      // 注意：不能拿 b.id 匹配，否则 "minecraft:" 前缀里的 n/i/c 会污染结果
      return b.n.indexOf(q) >= 0
        || (b.z || '').toLowerCase().indexOf(q) >= 0;
    });
    list.sort(function (a, b) {
      var sa = score(a, q), sb = score(b, q);
      if (sa !== sb) { return sb - sa; }
      return a.n < b.n ? -1 : (a.n > b.n ? 1 : 0);
    });
    if (cur) {
      var i = list.findIndex(function (b) { return b.id === cur; });
      if (i > 0) { list.unshift(list.splice(i, 1)[0]); }
    }
    return list;
  }

  /* ----------------------------------------------------------------------
     弹窗
     ---------------------------------------------------------------------- */

  /**
   * 打开方块选择器。
   * @param {object} opt
   *   current        {string}  当前值
   *   needConductive {boolean} 只列导电方块（覆盖方块用）
   *   title          {string}  弹窗标题
   * @returns {Promise<string|null>} 选中的方块 id
   */
  function pick(opt) {
    opt = opt || {};
    var needCond = !!opt.needConductive;
    var cur = normalize(opt.current || '');
    var settled = false;
    var sel = cur;

    // 先建 Promise，确保 resolve 在任何交互发生前就绪
    var resolveFn = null;
    var promise = new Promise(function (res) { resolveFn = res; });
    function resolve(v) { if (resolveFn) { resolveFn(v); resolveFn = null; } }

    var wrap = el('div', 'bp-wrap');

    // ── 顶部：输入框 + 当前状态
    var bar = el('div', 'bp-bar');
    var input = el('input', 'bp-input');
    input.type = 'text';
    input.placeholder = needCond ? '输入方块名，只能选能导电的方块' : '输入方块名，如 stone / 石头';
    input.value = cur ? cur.replace('minecraft:', '') : '';
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'off');
    input.setAttribute('spellcheck', 'false');
    bar.appendChild(input);

    var status = el('div', 'bp-status');
    bar.appendChild(status);
    wrap.appendChild(bar);

    // ── 当前选中预览
    var curBox = el('div', 'bp-current');
    wrap.appendChild(curBox);

    // ── 结果列表
    var list = el('div', 'bp-list');
    wrap.appendChild(list);

    var footHint = el('p', 'hint', needCond
      ? '覆盖方块上面要铺红石线，所以必须是能承托红信号的导电方块。'
      : '基础方块是垫在覆盖方块下面的基座，任何方块都可以。');
    wrap.appendChild(footHint);

    function renderCurrent() {
      curBox.innerHTML = '';
      if (!sel) {
        curBox.appendChild(el('span', 'bp-cur-none', '尚未选择'));
        return;
      }
      var img = el('img', 'bp-cur-thumb');
      var tb = thumb(sel);
      if (tb) { img.src = tb; }
      img.alt = '';
      curBox.appendChild(img);
      var info = el('div', 'bp-cur-info');
      info.appendChild(el('div', 'bp-cur-name', label(sel)));
      info.appendChild(el('div', 'bp-cur-id', normalize(sel)));
      curBox.appendChild(info);
      if (needCond && !isConductive(sel)) {
        curBox.appendChild(el('span', 'bp-warn', '不导电'));
      }
    }

    function choose(id) {
      sel = id;
      settled = true;
      close();
      resolve(id);
    }

    function renderList() {
      var q = input.value.trim();
      var results = search(q, { needConductive: needCond, current: sel });
      list.innerHTML = '';

      // 用户手输的东西本身也是一个可选项（强制放行）
      var typed = normalize(q);
      if (q && byId(typed)) {
        var exact = results.find(function (b) { return b.id === typed; });
        if (exact) { results = [exact].concat(results.filter(function (b) { return b !== exact; })); }
      }

      if (!results.length) {
        var empty = el('div', 'bp-empty');
        empty.appendChild(el('p', null, '没有匹配的方块'));
        if (q) {
          var force = el('button', 'btn btn-sm bp-force', '仍然使用 “' + q + '”');
          force.type = 'button';
          force.addEventListener('click', function () { choose(typed); });
          empty.appendChild(force);
          empty.appendChild(el('p', 'bp-force-hint',
            '如果这是某个模组或更新版本里的方块，可以强制填入。'));
        }
        list.appendChild(empty);
        return;
      }

      var shown = results.slice(0, 240);
      shown.forEach(function (b) { list.appendChild(makeRow(b)); });
      if (results.length > shown.length) {
        list.appendChild(el('p', 'bp-more',
          '还有 ' + (results.length - shown.length) + ' 个结果，继续输入可缩小范围'));
      }
    }

    function makeRow(b) {
      var row = el('button', 'bp-item' + (b.id === sel ? ' is-sel' : ''));
      row.type = 'button';

      var img = el('img', 'bp-thumb');
      img.src = 'data:image/png;base64,' + b.t;
      img.alt = '';
      img.loading = 'lazy';
      row.appendChild(img);

      var txt = el('div', 'bp-text');
      txt.appendChild(el('div', 'bp-name', b.z || b.n));
      txt.appendChild(el('div', 'bp-id', b.id));
      row.appendChild(txt);

      if (needCond && !b.c) {
        row.appendChild(el('span', 'bp-tag-warn', '不导电'));
      }
      if (b.id === sel) {
        row.appendChild(el('span', 'bp-check', '✓'));
      }

      row.addEventListener('click', function () { choose(b.id); });
      return row;
    }

    // ── 交互
    var timer = null;
    input.addEventListener('input', function () {
      clearTimeout(timer);
      timer = setTimeout(renderList, 70);
    });
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        // 精确命中就直接选，否则选第一个
        var typed = normalize(input.value.trim());
        if (byId(typed)) { choose(typed); return; }
        var first = list.querySelector('.bp-item');
        if (first) { first.click(); }
      }
    });

    renderCurrent();
    renderList();

    var sheet = C.openSheet(opt.title || '选择方块', wrap, function () {
      if (!settled) { resolve(null); }
    });
    function close() { sheet.close(); }

    return promise;
  }

  /* ----------------------------------------------------------------------
     对外接口
     ---------------------------------------------------------------------- */
  global.NBSBlockPicker = {
    pick: pick,
    search: search,
    byId: byId,
    label: label,
    thumb: thumb,
    isConductive: isConductive,
    isFullBlock: isFullBlock,
    normalize: normalize,
    count: function () { return DB.length; }
  };

})(window);
