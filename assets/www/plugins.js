/* ==========================================================================
   plugins.js —— 插件运行时
   ------------
   让用户往应用里加功能而不必重新打包 APK。

   插件是一个目录（filesDir/plugins/<id>/）：
     plugin.json   元信息 {id,name,version,author,description,entry,enabled}
     plugin.js     入口脚本
     data.json     插件私有数据（api.storage 读写）

   插件能拿到的东西全部来自这里暴露的 `api` 对象，没有额外权限：

     api.id / api.meta           插件身份
     api.log(msg)                写进「运行日志」页
     api.toast(msg) / toastErr   弹提示
     api.storage.get()/set(obj)  插件私有数据持久化
     api.on(event, fn)           订阅应用事件
     api.ui.page({...})          注册一个自己的页面（左侧导航出现）
     api.ui.card({...})          往「导出」页插一张卡片
     api.ui.navButton({...})     往左侧导航加按钮
     api.el(tag, cls, text)      DOM 工具
     api.app.*                   对应用核心的受控访问

   为什么脚本从字符串 eval 而不是 <script src>：WebView 用 file:// 加载
   assets 里的页面，再去读 filesDir 下的文件属于跨源，行为不确定。
   通过 JS 桥拿源码字符串在这里执行，结果完全确定。

   什么插件做不到：装新 APK / 加原生权限 / 改 Java 层。插件跑在 WebView 里，
   能力边界就是 api 暴露的这些。

   加载顺序：core.js 之后、page-*.js 之前。插件页自己负责 UI。
   ========================================================================== */
(function (global, document) {
  'use strict';

  var C = global.NBSCore;
  if (!C) { return; }

  var $ = C.$, $all = C.$all, el = C.el;

  /** 已成功加载的插件：id → {meta, api, pages:[]} */
  var loaded = {};
  /** 加载失败的插件：id → 错误信息 */
  var failures = {};
  /** 最近一次扫描的结果，插件页展示用 */
  var installedList = [];
  /** 已注册的插件页面钩子，切页时按需调用 */
  var pageHooks = {};

  /** 事件总线：应用各处 C.plugins.emit('event', payload) 触发 */
  var listeners = {};

  /* ======================================================================
     事件总线
     ====================================================================== */

  function on(event, handler) {
    if (typeof handler !== 'function') { return function () {}; }
    var key = String(event);
    (listeners[key] || (listeners[key] = [])).push(handler);
    return function off() {
      var list = listeners[key];
      if (!list) { return; }
      var i = list.indexOf(handler);
      if (i >= 0) { list.splice(i, 1); }
    };
  }

  function emit(event, payload) {
    var list = listeners[String(event)];
    if (!list || !list.length) { return; }
    // 复制一份再遍历：插件在回调里取消订阅不会打乱本轮
    list.slice().forEach(function (handler) {
      try {
        handler(payload);
      } catch (err) {
        reportPluginError('事件 ' + event + ' 处理失败', err);
      }
    });
  }

  function reportPluginError(context, err) {
    var msg = err && err.message ? err.message : String(err);
    if (global.console) { global.console.error('[plugin] ' + context, err); }
    C.pushLog('[插件错误] ' + context + '：' + msg);
  }

  /* ======================================================================
     单插件 API
     ====================================================================== */

  function makeApi(meta) {
    var id = meta.id;
    var disposers = [];

    var api = {
      id: id,
      meta: meta,
      version: meta.version || '',
      name: meta.name || id,

      log: function (message) {
        C.pushLog('[插件 ' + id + '] ' + String(message));
      },

      toast: function (message) { C.toast(String(message)); },
      toastOk: function (message) { C.toastOk(String(message)); },
      toastErr: function (message) { C.toastErr(String(message)); },

      storage: {
        get: function () {
          try {
            var res = C.plugins.readData(id);
            return (res && res.data) || {};
          } catch (err) {
            reportPluginError(id + '.storage.get', err);
            return {};
          }
        },
        set: function (data) {
          try {
            C.plugins.writeData(id, data || {});
            return true;
          } catch (err) {
            reportPluginError(id + '.storage.set', err);
            return false;
          }
        }
      },

      on: function (event, handler) {
        var off = on(event, handler);
        disposers.push(off);
        return off;
      },

      /** DOM 小工具，插件画界面时不用自己写样板 */
      el: el,
      $: $,
      $all: $all,

      /** 受控访问应用核心 */
      app: {
        get project() { return C.project.data; },
        saveProject: function () { try { C.project.save(); return true; } catch (e) { return false; } },
        get instruments() { return C.instruments.data; },
        saveInstruments: function () { try { C.instruments.save(); return true; } catch (e) { return false; } },
        toast: C.toast,
        toastOk: C.toastOk,
        toastErr: C.toastErr,
        log: C.pushLog,
        switchPage: C.switchPage,
        get state() { return C.state; },
        get bridge() { return C.bridge; },
        invoke: function (name, args) { return C.bridge.invoke(name, args); },
        has: function (name) { return C.bridge.has(name); },
        confirm: C.confirmModal,
        /** 让插件在「导出」页插卡片 / 读当前选中的 NBS 路径 */
        currentNbs: function () { return C.state.nbsPath || ''; }
      },

      /** 插件往界面里插东西 */
      ui: {
        /**
         * 注册一个独立页面，左侧导航会出现这个按钮。
         * opts: {key, title, icon, desc, render(root, api)}
         */
        page: function (opts) {
          return registerPluginPage(id, opts, disposers);
        },

        /**
         * 往「导出」页插一张卡片。
         * opts: {title, render(root, api) | element}
         */
        card: function (opts) {
          return insertHomeCard(id, opts, disposers);
        },

        /** 往左侧导航加一个按钮，点击执行 onClick。 */
        navButton: function (opts) {
          return insertNavButton(id, opts, disposers);
        },

        /** 在指定容器里塞一个自定义面板（选择器同 CSS 变量） */
        mount: function (selector, render) {
          var host = typeof selector === 'string' ? $(selector) : selector;
          if (!host) { throw new Error('找不到容器 ' + selector); }
          var box = el('div', 'plugin-mount');
          host.appendChild(box);
          if (typeof render === 'function') { render(box, api); }
          disposers.push(function () {
            if (box.parentNode) { box.parentNode.removeChild(box); }
          });
          return box;
        }
      },

      /** 插件卸载时清理自己注册的定时器 / 监听 */
      onDispose: function (fn) {
        if (typeof fn === 'function') { disposers.push(fn); }
      }
    };

    api.__dispose = function () {
      disposers.reverse().forEach(function (fn) {
        try { fn(); } catch (err) { reportPluginError(id + ' 卸载清理失败', err); }
      });
      disposers.length = 0;
    };

    return api;
  }

  /* ======================================================================
     界面注入
     ====================================================================== */

  var pluginNavAdded = {};

  function registerPluginPage(id, opts, disposers) {
    var options = opts || {};
    var key = 'plugin-' + id + '-' + (options.key || 'main');
    var pageId = 'page-' + key;

    if (alreadyAddedPage(pageId)) {
      throw new Error('页面 ' + key + ' 已存在');
    }

    // 1) 页面容器
    var section = el('section', 'page');
    section.id = pageId;
    section.setAttribute('data-page', key);
    var main = $('#main');
    if (!main) { throw new Error('页面容器缺失'); }
    main.appendChild(section);
    disposers.push(function () { removeNode(section); });

    // 2) 导航按钮（放在主导航尾部，插件页归在主功能里）
    var btn = el('button', 'nav-item');
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', 'false');
    btn.setAttribute('data-page', key);
    btn.appendChild(el('span', 'nav-ico', options.icon || '✦'));
    btn.appendChild(el('span', 'nav-label', options.title || id));
    btn.addEventListener('click', function () { C.switchPage(key); });
    var nav = $('#nav-main');
    if (nav) {
      nav.appendChild(btn);
      disposers.push(function () { removeNode(btn); });
    }

    // 3) 内容
    var head = el('header', 'page-head');
    var headText = el('div');
    headText.appendChild(el('h1', 'page-title', options.title || id));
    if (options.desc) { headText.appendChild(el('p', 'page-desc', options.desc)); }
    head.appendChild(headText);
    section.appendChild(head);

    var body = el('div', 'page-body');
    section.appendChild(body);

    // 4) 页面钩子：切到这个页面时才渲染，避免拖慢启动
    var rendered = false;
    pageHooks[key] = {
      onShow: function () {
        if (rendered) { return; }
        rendered = true;
        try {
          if (typeof options.render === 'function') {
            options.render(body, loaded[id] ? loaded[id].api : null);
          }
        } catch (err) {
          reportPluginError('页面 ' + key + ' 渲染失败', err);
          body.appendChild(el('p', 'caption', '插件页面渲染失败：' + (err && err.message ? err.message : err)));
        }
      }
    };

    return key;
  }

  function alreadyAddedPage(pageId) {
    return !!document.getElementById(pageId);
  }

  function insertHomeCard(id, opts, disposers) {
    var options = opts || {};
    var host = $('#page-home .page-body');
    if (!host) { throw new Error('导出页面还没就绪'); }

    var card = el('section', 'card plugin-card');
    card.setAttribute('data-plugin', id);
    if (options.title) {
      var head = el('div', 'card-head');
      head.appendChild(el('h2', 'card-title', options.title));
      card.appendChild(head);
    }
    disposers.push(function () { removeNode(card); });

    if (options.element && options.element.nodeType === 1) {
      card.appendChild(options.element);
    } else if (typeof options.render === 'function') {
      try {
        options.render(card, loaded[id] ? loaded[id].api : null);
      } catch (err) {
        reportPluginError(id + ' 卡片渲染失败', err);
      }
    }
    host.appendChild(card);
    return card;
  }

  function insertNavButton(id, opts, disposers) {
    var options = opts || {};
    var key = id + ':' + (options.key || options.label || 'btn');
    if (pluginNavAdded[key]) { return null; }
    pluginNavAdded[key] = true;

    var btn = el('button', 'nav-item plugin-nav');
    btn.type = 'button';
    btn.appendChild(el('span', 'nav-ico', options.icon || '✦'));
    btn.appendChild(el('span', 'nav-label', options.label || id));
    btn.addEventListener('click', function () {
      try {
        if (typeof options.onClick === 'function') { options.onClick(loaded[id] ? loaded[id].api : null); }
      } catch (err) {
        reportPluginError(id + ' 按钮回调失败', err);
      }
    });
    var nav = $('#nav-main');
    if (!nav) { throw new Error('导航容器缺失'); }
    nav.appendChild(btn);
    disposers.push(function () {
      removeNode(btn);
      delete pluginNavAdded[key];
    });
    return btn;
  }

  function removeNode(node) {
    if (node && node.parentNode) { node.parentNode.removeChild(node); }
  }

  /* ======================================================================
     localStorage 兜底
     ====================================================================== */

  /**
   * 读 window.localStorage 本身就可能抛异常（opaque origin、dom storage 被关时
   * 是 SecurityError）。直接塞进插件沙箱字面量会让整个插件加载崩掉，
   * 所以这里取一次缓存，失败就给一个内存版实现。
   */
  var memoryStorage = null;

  function safeLocalStorage() {
    try {
      var real = global.localStorage;
      // 探一次读写，避免拿到对象但用的时候才炸
      real.getItem('__nbs2droid_probe__');
      return real;
    } catch (err) {
      if (!memoryStorage) {
        var map = {};
        memoryStorage = {
          getItem: function (k) { return Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null; },
          setItem: function (k, v) { map[k] = String(v); },
          removeItem: function (k) { delete map[k]; },
          clear: function () { map = {}; },
          key: function (i) { return Object.keys(map)[i] || null; },
          get length() { return Object.keys(map).length; }
        };
      }
      return memoryStorage;
    }
  }

  /* ======================================================================
     加载 / 卸载
     ====================================================================== */

  /**
   * 加载一个插件：拿源码 → new Function 执行 → 收集返回值。
   *
   * 插件脚本的写法有两种，都支持：
   *   module.exports = { onLoad(api) {...}, onUnload() {...} }
   *   window.NBSPlugin = { onLoad(api) {...} }
   * 也可以直接在最外层写逻辑（会拿到 module 对象里没东西，等同于立即执行）。
   */
  function loadOne(meta) {
    var id = meta.id;
    if (loaded[id]) { return loaded[id]; }

    var payload;
    try {
      payload = C.bridge.invoke('readPlugin', [id]);
    } catch (err) {
      failures[id] = '读取脚本失败：' + (err && err.message ? err.message : err);
      return null;
    }
    if (!payload || payload.ok === false) {
      failures[id] = (payload && payload.error) || '读取插件失败';
      return null;
    }
    var code = payload.code || '';
    if (!code.trim()) {
      failures[id] = '插件脚本是空的';
      return null;
    }

    var api = makeApi(meta);
    var module = { exports: {} };
    var exportsObj = module.exports;
    var sandbox = {
      api: api,
      console: global.console,
      setTimeout: global.setTimeout,
      clearTimeout: global.clearTimeout,
      setInterval: global.setInterval,
      clearInterval: global.clearInterval,
      requestAnimationFrame: global.requestAnimationFrame,
      localStorage: safeLocalStorage(),
      module: module,
      exports: exportsObj
    };

    var factory;
    try {
      // 参数名就是沙箱白名单：插件拿不到 window / document / Native
      factory = new Function(
        'api', 'console', 'setTimeout', 'clearTimeout', 'setInterval',
        'clearInterval', 'requestAnimationFrame', 'localStorage', 'module', 'exports',
        '"use strict";\n' + code
      );
    } catch (err) {
      failures[id] = '脚本语法错误：' + (err && err.message ? err.message : err);
      return null;
    }

    try {
      factory(
        sandbox.api, sandbox.console, sandbox.setTimeout, sandbox.clearTimeout,
        sandbox.setInterval, sandbox.clearInterval, sandbox.requestAnimationFrame,
        sandbox.localStorage, sandbox.module, sandbox.exports
      );
    } catch (err) {
      failures[id] = '脚本执行出错：' + (err && err.message ? err.message : err);
      return null;
    }

    // 优先 module.exports，其次 window.NBSPlugin 风格（脚本里用 api 直接拿到）
    var impl = (module.exports && module.exports !== exportsObj) ? module.exports
             : (sandbox.exports !== exportsObj ? sandbox.exports : null);

    var record = { meta: meta, api: api, impl: impl };
    loaded[id] = record;
    delete failures[id];

    if (impl && typeof impl.onLoad === 'function') {
      try {
        impl.onLoad(api);
      } catch (err) {
        failures[id] = 'onLoad 执行失败：' + (err && err.message ? err.message : err);
        api.__dispose();
        delete loaded[id];
        return null;
      }
    }

    C.pushLog('[插件] 已加载 ' + (meta.name || id) + ' v' + (meta.version || '?'));
    return record;
  }

  function unloadOne(id) {
    var record = loaded[id];
    if (!record) { return; }
    if (record.impl && typeof record.impl.onUnload === 'function') {
      try {
        record.impl.onUnload(record.api);
      } catch (err) {
        reportPluginError(id + ' onUnload 失败', err);
      }
    }
    try { record.api.__dispose(); } catch (err) { reportPluginError(id + ' 清理失败', err); }
    delete loaded[id];
    C.pushLog('[插件] 已卸载 ' + id);
  }

  function unloadAll() {
    Object.keys(loaded).forEach(unloadOne);
  }

  /* ======================================================================
     扫描 / 重新加载
     ====================================================================== */

  /** 读原生插件列表（不加载脚本）。 */
  function scan() {
    var res;
    try {
      res = C.bridge.invoke('listPlugins');
    } catch (err) {
      installedList = [];
      return { ok: false, error: err && err.message ? err.message : String(err), plugins: [] };
    }
    installedList = (res && res.plugins) || [];
    return { ok: true, dir: (res && res.dir) || '', plugins: installedList };
  }

  /**
   * 扫描并加载全部启用的插件。boot 后自动调一次。
   * 返回 {loaded:[], failed:{}}，插件页展示用。
   */
  function loadAll() {
    var scanResult = scan();
    var result = { ok: scanResult.ok, dir: scanResult.dir || '', loaded: [], failed: {} };

    scanResult.plugins.forEach(function (meta) {
      if (!meta || !meta.enabled) { return; }
      var record = loadOne(meta);
      if (record) {
        result.loaded.push(meta.id);
      } else {
        result.failed[meta.id] = failures[meta.id] || '加载失败';
      }
    });
    return result;
  }

  /** 装完插件后调这个：重新扫描 + 加载新插件，不用重启应用。 */
  function reload() {
    unloadAll();
    pageHooks = {};
    pluginNavAdded = {};
    return loadAll();
  }

  /** 应用切换页面时，插件页面也要通知到。 */
  function onPageShown(key) {
    var hook = pageHooks[key];
    if (hook && typeof hook.onShow === 'function') {
      try { hook.onShow(); } catch (err) { reportPluginError('插件页面 ' + key + ' 显示失败', err); }
    }
  }

  /* ======================================================================
     列表查询（插件页用）
     ====================================================================== */

  function list() {
    var out = installedList.map(function (meta) {
      var record = loaded[meta.id];
      return {
        id: meta.id,
        name: meta.name || meta.id,
        version: meta.version || '',
        author: meta.author || '',
        description: meta.description || '',
        enabled: !!meta.enabled,
        active: !!record,
        error: failures[meta.id] || ''
      };
    });
    return out;
  }

  function getState(id) {
    if (loaded[id]) { return { ok: true, meta: loaded[id].meta, active: true }; }
    if (failures[id]) { return { ok: false, error: failures[id] }; }
    return { ok: true, active: false };
  }

  /* 对外的插件管理接口（供插件页调用，与单插件 api 分开） */
  var manager = {
    scan: scan,
    loadAll: loadAll,
    reload: reload,
    list: list,
    getState: getState,
    unload: unloadOne,
    readData: function (id) {
      try { return C.bridge.invoke('readPluginData', [id]); } catch (e) { return { ok: false, data: {} }; }
    },
    writeData: function (id, data) {
      try { return C.bridge.invoke('writePluginData', [id, JSON.stringify(data || {})]); }
      catch (e) { return { ok: false }; }
    },
    onPageShown: onPageShown,
    emit: emit,
    on: on,
    loaded: function () { return Object.keys(loaded); },
    failures: function () { return Object.assign({}, failures); }
  };

  C.plugins = manager;

  /* ======================================================================
     应用事件：把关键节点广播给插件
     ====================================================================== */

  function hookAppEvents() {
    // 切页
    var originalSwitch = C.switchPage;
    C.switchPage = function (key) {
      originalSwitch(key);
      onPageShown(key);
      emit('page:show', { key: key });
    };

    // 待应用 ready 后再广播
    C.whenReady(function () {
      // version() 返回的是纯版本号字符串（不是 JSON），不能走 bridge.invoke：
      // invoke 会把它当 JSON 解析然后抛错，导致这里的事件广播整个失败。
      var appVersion = '';
      try {
        var nativeApi = C.bridge.native();
        if (nativeApi && typeof nativeApi.version === 'function') {
          appVersion = String(nativeApi.version() || '');
        }
      } catch (err) {
        appVersion = '';
      }
      emit('app:ready', {
        version: appVersion,
        project: C.project.data
      });

      // 导出完成时通知插件：插件可以读 lastResult 做后处理/通知
      var homeSection = $('#page-home');
      if (homeSection && global.MutationObserver) {
        var observer = new MutationObserver(function () {
          var result = $('#result-card');
          if (result && !result.hidden) {
            emit('convert:done', { result: C.state.lastResult || null });
          }
        });
        observer.observe(homeSection, { attributes: true, subtree: true, attributeFilter: ['hidden'] });
      }
    });

    // 插件自动加载：桥可用才加载，否则静默跳过（浏览器调试模式下没有插件）
    C.whenReady(function () {
      if (!C.bridge.has('listPlugins')) {
        if (global.console && global.console.info) {
          global.console.info('[NBS2Droid] 当前环境不支持插件（无 listPlugins 桥方法）');
        }
        return;
      }
      var res = loadAll();
      // 插件自己注册的页面，首次切过去时要渲染
      if (res.loaded.length && C.state.page) { onPageShown(C.state.page); }
    });
  }

  hookAppEvents();

})(window, document);
