/* ==========================================================================
   page-docs.js —— 使用文档 / 运行日志 / 关于
   ------------
   对齐桌面版 wiki_interface.py（使用文档）、log_interface.py（运行日志）、
   about_interface.py（关于）。
   ========================================================================== */
(function (global) {
  'use strict';

  var C = global.NBSCore;
  var D = global.NBSDefaults;
  var $ = C.$, el = C.el;

  /* ======================================================================
     使用文档内容
     ====================================================================== */

  var WIKI_SECTIONS = [
    {
      title: '快速上手',
      items: [
        '在「导出」页点「选择 .nbs」，挑一个 Minecraft Note Block Studio 导出的乐曲。',
        '载入后自动分析：音符数、轨道数、音域范围、哪些音色原版表达不了。',
        '到「轨道分组」页规划每条轨道放到世界的哪个位置。',
        '到「音色映射」页确认音色；原版表达不了的会自动改用拓展音符盒。',
        '回到「导出」页，选好目标版本和导出格式，点「开始生成结构」。',
        '文件保存在下载目录，导入游戏即可听到。'
      ]
    },
    {
      title: '轨道分组怎么填',
      items: [
        '每个「组」代表世界里的一个位置，组里的轨道会按音符顺序铺在它周围。',
        'NBS 轨道 ID 从 0 开始；一条组可以放多条轨道，用英文逗号分隔，例如 0,1,3。',
        '起点 X/Y/Z 是这组内容的起始坐标。X 向东为正，Y 向上为正，Z 向南为正。',
        '不同组之间要留够间距，否则方块会互相覆盖。导出前会自动检查坐标冲突。',
        '「定位」按钮可以在地图上精细调坐标，还能切换 X-Y / Z-Y 视角。'
      ]
    },
    {
      title: '三种生成模式',
      items: [
        '水平布局：所有音符铺在同一个 Y 高度，最省空间，也最容易看懂。',
        '阶梯向下：越往后越往下降，适合做斜坡式红石音乐。',
        '阶梯向上：越往后越往上升。',
        '注意：阶梯布局只在 WorldEdit · .schem 格式下生效，命令函数格式会退回水平布局。'
      ]
    },
    {
      title: '两种偏移模式',
      items: [
        '按声像偏移：用音符的左右声像值决定 Z 轴位置，适合双声道编曲。',
        '按音量偏移：用音量换算成可听距离，让响的音靠近、轻的音远离。',
        '重要：如果曲子里所有音符的声像都是 0，用「按声像偏移」时它们会挤在同一位置导致冲突。这类曲子请改用音量模式，或让每组只放一条轨道。'
      ]
    },
    {
      title: '插件怎么用',
      items: [
        '「插件」页可以安装第三方插件给应用加功能，不用重装 APK。',
        '插件是一个 .zip 包（里面有 plugin.json 和 plugin.js），或单个 .js 脚本。',
        '点「安装插件」选文件，装完立刻生效；不想用了在列表里关掉开关或者删掉。',
        '插件能注册自己的页面、往导出页插卡片、读写自己的数据、订阅导出完成等事件。',
        '插件跑在应用界面里，只能调用插件 API 提供的那些能力，拿不到额外的系统权限，也改不了转换引擎本身。',
        '插件写坏了不影响应用本体：加载失败会在列表里标红，停用或删掉就恢复。'
      ]
    },
    {
      title: '导入原始曲目',
      items: [
        '在 NBS（Note Block Studio）里可以直接导入 .schem 结构来查看和编辑。',
        '用 WorldEdit 的话，把 .schem 放进世界的 schematics 目录，然后 //paste。',
        '导出的结构基于音符盒，音符盒靠下方垫的方块决定音色。'
      ]
    },
    {
      title: '导出命令函数',
      items: [
        '选「命令函数（不推荐）」会生成 .mcfunction 文件。',
        '在存档的 datapacks 里建一个数据包，把文件放进 data/<命名空间>/functions/。',
        '游戏里用 /function <命名空间>:<文件名> 执行。',
        '缺点：文件很大（整首曲子可能十几 MB），而且红石音乐演奏依赖游戏刻，容易卡。'
      ]
    },
    {
      title: '音色映射',
      items: [
        '载入歌曲后，音色页会按实际用到的音色列出每一行，不用手动新增。',
        '每行的生成方式按钮可以在原版和拓展之间切换，改完自动保存。',
        '点行尾 ▶ 试听：原版音色播放的是游戏原声采样，与实际游戏完全一致；拓展音色是按乐器家族合成的近似音。',
        '「顺序试听全部」会把列表里的音色挨个放一遍，快速过一遍整首曲子的音色。',
        '「一键智能分配」按规则重排：原版能表达的留原版，其余走拓展，并按语义自动挑最合适的 GM 乐器。'
      ]
    },
    {
      title: '拓展音符盒与混音',
      items: [
        '原版音符盒只有 16 种音色，音域也仅 25 个半音（NBS key 33–57），超出的音高会被压成最低音。',
        '拓展音符盒是 Fabric 模组 Extended Note Block，提供 129 种 GM 音色，音高是完整 MIDI，NBS 全部音域都能如实还原。',
        '本作默认混用：原版能表达的用原版，玩家不装模组也能听；原版表达不了的才写成模组方块。',
        '音色页里带橙色竖线的行表示会用拓展方块。全曲都不需要拓展时，不用担心玩家没装模组。',
        '打开拓展方块需要客户端安装该模组，且目标版本必须是 1.20.1 或 1.21.1，导出格式必须是 .schem。'
      ]
    },
    {
      title: '项目文件',
      items: [
        '「保存当前项目」把轨道分组和导出参数存成一个 JSON 文件。',
        '「载入已保存项目」可以读回来继续改。',
        '这个 JSON 和桌面版 NBS-to-Minecraft 的存档格式完全通用，可以互相导入。'
      ]
    }
  ];

  /* ======================================================================
     关于内容
     ====================================================================== */

  var ABOUT_HTML = [
    { type: 'p', text: '把 Minecraft Note Block Studio 的 .nbs 乐曲转换成红石音乐存档结构。' },
    { type: 'h', text: '转换内核' },
    { type: 'p', text: '基于开源项目 NBS-to-Minecraftsave（sensen1234），去掉了 PyQt6 界面依赖，只保留纯转换逻辑，运行在内置的 Alpine 运行时里。' },
    { type: 'h', text: '为什么需要内置运行时' },
    { type: 'p', text: '转换依赖 Python 的 numpy 做坐标运算，Android 上没有预装 Python。应用内置了一个精简的 Alpine rootfs（约 70 MB），装完即可离线使用，不需要 Termux，也不需要联网。' },
    { type: 'h', text: '界面' },
    { type: 'p', text: '桌面版用 PyQt6 编写，无法在 Android 上运行，因此按桌面版的操作逻辑和页面结构重新实现了一套。项目文件格式保持与桌面版完全兼容。' },
    { type: 'h', text: '数据不会离开手机' },
    { type: 'p', text: '整个转换过程在本机完成，不联网、不上传任何文件。' },
    { type: 'h', text: '许可' },
    { type: 'p', text: '转换内核遵循 Apache-2.0 许可。' }
  ];

  /* ======================================================================
     渲染
     ====================================================================== */

  function renderWiki() {
    var root = $('#wiki-content');
    if (!root) { return; }
    root.innerHTML = '';
    WIKI_SECTIONS.forEach(function (section) {
      var card = el('section', 'doc-card');
      card.appendChild(el('h2', 'doc-title', section.title));
      var list = el('ul', 'doc-list');
      section.items.forEach(function (text) {
        var li = el('li', 'doc-item');
        li.appendChild(el('span', 'doc-dot'));
        li.appendChild(el('span', null, text));
        list.appendChild(li);
      });
      card.appendChild(list);
      root.appendChild(card);
    });
  }

  function renderAbout() {
    var root = $('#about-content');
    if (!root) { return; }
    root.innerHTML = '';
    var card = el('section', 'doc-card');
    ABOUT_HTML.forEach(function (block) {
      if (block.type === 'h') {
        card.appendChild(el('h2', 'doc-title', block.text));
      } else {
        card.appendChild(el('p', 'doc-text', block.text));
      }
    });

    // 版本信息
    var meta = el('div', 'about-meta');
    var rows = [
      ['应用版本', C.state.version || '1.0.0'],
      ['目标版本', C.state.chosenVersion || '—'],
      ['运行时', C.state.runtimeReady ? '已就绪' : '未就绪'],
      ['内置 Python', '3.12 (Alpine/musl)']
    ];
    rows.forEach(function (pair) {
      var row = el('div', 'about-row');
      row.appendChild(el('span', 'about-key', pair[0]));
      row.appendChild(el('span', 'about-val', pair[1]));
      meta.appendChild(row);
    });
    card.appendChild(meta);
    root.appendChild(card);
  }

  /* ======================================================================
     日志页
     ====================================================================== */

  /** 刷新日志文件路径提示（每次进日志页调一次） */
  function refreshLogPath() {
    var node = $('#log-file-path');
    if (!node) { return; }
    if (!C.bridge.has('convertLogPath')) { node.hidden = true; return; }
    try {
      var res = C.bridge.invoke('convertLogPath');
      if (!res || !res.ok || !res.path) { node.hidden = true; return; }
      var text = '日志文件：' + res.path;
      if (!res.exists) {
        text += '（本次尚未产生，转换一次后会生成）';
      } else if (res.size) {
        text += '（' + C.fmtBytes(res.size) + '）';
      }
      node.textContent = text;
      node.hidden = false;
    } catch (err) {
      node.hidden = true;
    }
  }

  function initLogPage() {
    var clearBtn = $('#btn-clear-log');
    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        C.clearLogs();
        C.toast('日志已清空');
      });
    }
    var copyBtn = $('#btn-copy-log');
    if (copyBtn) {
      copyBtn.addEventListener('click', function () {
        var text = C.state.logs.join('\n');
        if (!text) { C.toast('当前没有日志'); return; }
        copyText(text);
      });
    }
    var saveBtn = $('#btn-save-log');
    if (saveBtn) {
      saveBtn.addEventListener('click', function () {
        if (!C.bridge.has('exportConvertLog')) {
          C.toastErr('当前环境不支持保存日志');
          return;
        }
        try {
          var res = C.bridge.invoke('exportConvertLog');
          C.bridge.ensureOk(res, '保存日志失败');
          C.toastOk('日志已保存：' + (res.file || ''));
        } catch (err) {
          C.reportError('保存日志失败', err);
        }
      });
    }
  }

  function copyText(text) {
    // 优先用剪贴板 API，其次退化到隐藏 textarea
    if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
      global.navigator.clipboard.writeText(text).then(function () {
        C.toastOk('已复制到剪贴板');
      }).catch(function () { fallbackCopy(text); });
      return;
    }
    fallbackCopy(text);
  }

  function fallbackCopy(text) {
    var area = el('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(area);
    C.toast(ok ? '已复制到剪贴板' : '复制失败，请手动选择日志');
  }

  function refreshLog() {
    var box = $('#log-full');
    if (!box) { return; }
    box.textContent = C.state.logs.join('\n');
    box.scrollTop = box.scrollHeight;
  }

  /* ======================================================================
     注册
     ====================================================================== */

  C.registerPage('wiki', {
    onReady: renderWiki,
    onShow: renderWiki
  });

  C.registerPage('about', {
    onReady: renderAbout,
    onShow: renderAbout
  });

  C.registerPage('log', {
    onReady: function () { refreshLog(); refreshLogPath(); },
    onShow: function () { refreshLog(); refreshLogPath(); }
  });

  initLogPage();
  renderWiki();
  renderAbout();

})(window);
