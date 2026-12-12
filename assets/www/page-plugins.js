/* ==========================================================================
   page-plugins.js —— 插件页
   ------------
   列表 / 安装 / 启用停用 / 删除 / 简易脚本编辑 / 插件 API 速查。

   与插件运行时的分工：
     plugins.js   负责加载执行、事件总线、api 对象、界面注入
     本文件       负责用户看得见的管理界面
   ========================================================================== */
(function (global) {
  'use strict';

  var C = global.NBSCore;
  var $ = C.$, $all = C.$all, el = C.el;

  /** 当前打开的插件（简易编辑器用） */
  var editingId = null;

  function init() {
    var installBtn = $('#btn-plugin-install');
    if (installBtn) { installBtn.addEventListener('click', onInstall); }
    var reloadBtn = $('#btn-plugin-reload');
    if (reloadBtn) { reloadBtn.addEventListener('click', onReload); }
    var dirBtn = $('#btn-plugin-dir');
    if (dirBtn) { dirBtn.addEventListener('click', onShowDir); }
    var saveBtn = $('#btn-plugin-save');
    if (saveBtn) { saveBtn.addEventListener('click', onSaveScript); }
    var closeBtn = $('#btn-plugin-close-editor');
    if (closeBtn) { closeBtn.addEventListener('click', closeEditor); }
  }

  /* ======================================================================
     列表渲染
     ====================================================================== */

  function render() {
    var tbody = $('#plugin-tbody');
    if (!tbody) { return; }
    var items = C.plugins ? C.plugins.list() : [];
    tbody.innerHTML = '';

    if (!items.length) {
      var tr = el('tr');
      var td = el('td', 'plugin-empty');
      td.colSpan = 5;
      td.textContent = '还没有安装任何插件。点右上角「安装插件」选一个 .zip 包或 .js 脚本。';
      tr.appendChild(td);
      tbody.appendChild(tr);
      renderOverview(items);
      return;
    }

    items.forEach(function (item) {
      var tr = el('tr');
      tr.setAttribute('data-plugin-id', item.id);

      // 名称 + 版本
      var nameCell = el('td');
      var nameBox = el('div', 'plugin-name-box');
      nameBox.appendChild(el('span', 'plugin-name', item.name));
      if (item.version) {
        nameBox.appendChild(el('span', 'plugin-version', 'v' + item.version));
      }
      nameCell.appendChild(nameBox);
      if (item.description) {
        nameCell.appendChild(el('div', 'plugin-desc', item.description));
      }
      if (item.error) {
        nameCell.appendChild(el('div', 'plugin-error', '⚠ ' + item.error));
      }
      tr.appendChild(nameCell);

      // 作者
      tr.appendChild(el('td', 'cell-num', item.author || '—'));

      // 状态
      var statusCell = el('td');
      var badge = el('span', 'plugin-badge', item.active ? '运行中' : (item.enabled ? '已启用' : '已停用'));
      badge.classList.add(item.active ? 'is-on' : (item.enabled ? 'is-idle' : 'is-off'));
      statusCell.appendChild(badge);
      tr.appendChild(statusCell);

      // 启用开关
      var toggleCell = el('td');
      var toggle = el('input');
      toggle.type = 'checkbox';
      toggle.className = 'switch';
      toggle.checked = item.enabled;
      toggle.addEventListener('change', function () {
        onToggle(item.id, toggle.checked);
      });
      toggleCell.appendChild(toggle);
      tr.appendChild(toggleCell);

      // 操作
      var opsCell = el('td', 'cell-ops');
      var editBtn = el('button', 'btn btn-xs btn-ghost', '代码');
      editBtn.type = 'button';
      editBtn.addEventListener('click', function () { openEditor(item.id); });
      opsCell.appendChild(editBtn);

      var dataBtn = el('button', 'btn btn-xs btn-ghost', '数据');
      dataBtn.type = 'button';
      dataBtn.addEventListener('click', function () { showData(item.id); });
      opsCell.appendChild(dataBtn);

      var delBtn = el('button', 'btn btn-xs btn-ghost plugin-del', '删除');
      delBtn.type = 'button';
      delBtn.addEventListener('click', function () { onDelete(item.id, item.name, item.active); });
      opsCell.appendChild(delBtn);

      tr.appendChild(opsCell);
      tbody.appendChild(tr);
    });

    renderOverview(items);
  }

  function renderOverview(items) {
    var active = items.filter(function (i) { return i.active; }).length;
    var enabled = items.filter(function (i) { return i.enabled; }).length;
    var failed = items.filter(function (i) { return !!i.error; }).length;

    setText('#plugin-count', String(items.length));
    setText('#plugin-active', String(active));
    setText('#plugin-error-count', String(failed));

    var note = $('#plugin-summary');
    if (note) {
      if (!items.length) {
        note.textContent = '';
      } else {
        note.textContent = '共 ' + items.length + ' 个，启用 ' + enabled
          + '，运行中 ' + active + (failed ? '，加载失败 ' + failed : '');
      }
    }
    // 加载失败的插件单独提示，用户才知道要去看代码
    var warn = $('#plugin-warn');
    if (warn) {
      var failedItems = items.filter(function (i) { return !!i.error; });
      if (failedItems.length) {
        warn.hidden = false;
        warn.textContent = '有 ' + failedItems.length + ' 个插件加载失败，展开对应行的红色提示查看原因。';
      } else {
        warn.hidden = true;
      }
    }
  }

  function setText(selector, text) {
    var node = $(selector);
    if (node) { node.textContent = text; }
  }

  /* ======================================================================
     安装 / 重载 / 目录
     ====================================================================== */

  function onInstall() {
    if (!C.bridge.has('pickPlugin')) {
      C.toastErr('当前环境不支持安装插件（浏览器调试模式）');
      return;
    }
    var res;
    try {
      res = C.bridge.invoke('pickPlugin');
    } catch (err) {
      C.reportError('安装插件失败', err);
      return;
    }
    if (res && res.canceled) { return; }
    try {
      C.bridge.ensureOk(res, '安装插件失败');
    } catch (err) {
      C.toastErr(err.message);
      return;
    }
    C.toastOk('已安装 ' + (res.name || res.id));
    refreshAfterChange();
  }

  function onReload() {
    if (!C.plugins) { return; }
    var res = C.plugins.reload();
    render();
    if (res.loaded && res.loaded.length) {
      C.toastOk('已重新加载 ' + res.loaded.length + ' 个插件');
    } else {
      C.toast('没有启用中的插件');
    }
  }

  function onShowDir() {
    if (!C.bridge.has('pluginsDir')) {
      C.toast('浏览器调试模式没有插件目录');
      return;
    }
    try {
      var res = C.bridge.invoke('pluginsDir');
      C.bridge.ensureOk(res, '读取插件目录失败');
      // 路径给用户看，方便自己往里丢文件
      C.confirmModal({
        title: '插件目录',
        message: res.dir + '\n\n把插件文件夹放进这个目录，然后点「重新加载」即可。',
        okText: '知道了',
        cancelText: '关闭'
      });
    } catch (err) {
      C.reportError('读取插件目录失败', err);
    }
  }

  function refreshAfterChange() {
    if (!C.plugins) { return; }
    C.plugins.reload();
    render();
  }

  /* ======================================================================
     启用 / 停用 / 删除
     ====================================================================== */

  function onToggle(id, enabled) {
    var res;
    try {
      res = C.bridge.invoke('setPluginEnabled', [id, !!enabled]);
      C.bridge.ensureOk(res, '切换插件状态失败');
    } catch (err) {
      C.toastErr(err.message);
      render();
      return;
    }
    C.toast(enabled ? '已启用 ' + id : '已停用 ' + id);
    refreshAfterChange();
  }

  function onDelete(id, name, active) {
    C.confirmModal({
      title: '删除插件',
      message: '确定删除插件「' + (name || id) + '」？\n它的脚本和保存的数据都会被移除，找不回来。',
      okText: '删除',
      danger: true
    }).then(function (ok) {
      if (!ok) { return; }
      try {
        if (active && C.plugins) { C.plugins.unload(id); }
        var res = C.bridge.invoke('deletePlugin', [id]);
        C.bridge.ensureOk(res, '删除插件失败');
        C.toastOk('已删除 ' + (name || id));
      } catch (err) {
        C.toastErr(err.message);
      }
      if (editingId === id) { closeEditor(); }
      refreshAfterChange();
    });
  }

  /* ======================================================================
     简易脚本编辑器
     ====================================================================== */

  function openEditor(id) {
    var payload;
    try {
      payload = C.bridge.invoke('readPlugin', [id]);
      C.bridge.ensureOk(payload, '读取插件失败');
    } catch (err) {
      C.toastErr(err.message);
      return;
    }
    editingId = id;
    var meta = payload.meta || {};
    setText('#plugin-editor-title', (meta.name || id) + ' · plugin.js');
    var area = $('#plugin-editor-code');
    if (area) { area.value = payload.code || ''; }
    var panel = $('#plugin-editor');
    if (panel) { panel.hidden = false; }
  }

  function onSaveScript() {
    if (!editingId) { return; }
    var area = $('#plugin-editor-code');
    if (!area) { return; }
    try {
      var res = C.bridge.invoke('writePlugin', [editingId, area.value]);
      C.bridge.ensureOk(res, '保存插件失败');
      C.toastOk('已保存，点「重新加载」让它生效');
      refreshAfterChange();
    } catch (err) {
      C.toastErr(err.message);
    }
  }

  function closeEditor() {
    editingId = null;
    var panel = $('#plugin-editor');
    if (panel) { panel.hidden = true; }
  }

  /* ======================================================================
     数据查看
     ====================================================================== */

  function showData(id) {
    var res = C.plugins ? C.plugins.readData(id) : { data: {} };
    var text;
    try {
      text = JSON.stringify((res && res.data) || {}, null, 2);
    } catch (err) {
      text = '{}';
    }
    C.confirmModal({
      title: '插件数据 · ' + id,
      message: text.length > 800 ? text.slice(0, 800) + '\n…（已截断）' : text,
      okText: '知道了',
      cancelText: '关闭'
    });
  }

  /* ======================================================================
     页面注册
     ====================================================================== */

  /* ======================================================================
     示例代码
     ====================================================================== */

  var SAMPLE = [
    '// 存成 hello.js，用「安装插件」选进来即可运行。',
    '// 插件拿到的 api 见页面下方说明；这里演示三种常见玩法。',
    '',
    'module.exports = {',
    '',
    '  // 应用启动后调用一次。api 是本插件专属的接口对象。',
    '  onLoad(api) {',
    '    api.log("hello 插件已加载");',
    '    api.toast("hello 插件已加载");',
    '',
    '    // 1) 注册一个独立页面：左侧导航会多出一个按钮',
    '    api.ui.page({',
    '      key: "panel",',
    '      title: "示例面板",',
    '      icon: "★",',
    '      desc: "这个页面完全由插件绘制。",',
    '      render(root, api) {',
    '        var p = api.el("p", "caption", "插件自己画的界面。");',
    '        root.appendChild(p);',
    '',
    '        var btn = api.el("button", "btn btn-sm", "点我记一次");',
    '        btn.type = "button";',
    '        btn.addEventListener("click", function () {',
    '          // 2) 插件私有持久数据：重装应用以外的升级都不会丢',
    '          var data = api.storage.get();',
    '          data.clicks = (data.clicks || 0) + 1;',
    '          api.storage.set(data);',
    '          api.toast("累计点了 " + data.clicks + " 次");',
    '        });',
    '        root.appendChild(btn);',
    '      }',
    '    });',
    '',
    '    // 3) 订阅应用事件：导出完成时弹个提示',
    '    api.on("convert:done", function (payload) {',
    '      api.toast("导出完成，插件收到通知了");',
    '    });',
    '  },',
    '',
    '  // 插件被停用 / 删除时调用，清理自己的定时器和监听。',
    '  onUnload(api) {',
    '    api.log("hello 插件已卸载");',
    '  }',
    '};'
  ].join('\n');

  function renderSample() {
    var box = $('#plugin-sample');
    if (box) { box.textContent = SAMPLE; }
  }

  C.registerPage('plugins', {
    onReady: function () { render(); renderSample(); },
    onShow: function () { render(); renderSample(); }
  });

  init();

})(window);
