/* ==========================================================================
   page-instruments.js —— 音色映射页
   ------------
   流程：载入 NBS → 自动扫描实际用到的音色 → 每个音色决定用原版还是拓展。

   关键点：
   · 列表按曲子里真实出现的音色生成，不是固定的 16 个。
   · 原版音色点播放听的是游戏真实采样（sounds_base64.js 内嵌）。
   · 拓展音色点播放听的是按 GM 家族合成的近似音。
   · 每行都能单独切换生成方式，改完立即保存。
   ========================================================================== */
(function (global) {
  'use strict';

  var C = global.NBSCore;
  var D = global.NBSDefaults;
  var Gm = global.NBSGmPresets;
  var PA = global.NBSPreview;
  var $ = C.$, $all = C.$all, el = C.el, show = C.show, toInt = C.toInt;

  /* 原版音符盒能表达的 NBS key 范围（33–57 → note 0–24） */
  var VANILLA_MIN_KEY = 33;
  var VANILLA_MAX_KEY = 57;
  /* 原版音符盒音色：16 种基础 + 4 种铜号（1.21+ 才有） */
  var VANILLA_BASE_COUNT = 16;
  var VANILLA_FULL_COUNT = 20;

  /** 目标版本是否支持铜号（1.21+） */
  function supportsCopperHorn() {
    var v = String(C.state.chosenVersion || '').replace('JE_', '').replace(/_/g, '.');
    var parts = v.split('.').map(function (x) {
      var d = String(x).replace(/\D/g, '');
      return d ? parseInt(d, 10) : 0;
    });
    var major = parts[0] || 1;
    var minor = parts[1] || 0;
    return major > 1 || (major === 1 && minor >= 21);
  }

  /** 当前版本可用的原版音色数量 */
  function vanillaCount() {
    return supportsCopperHorn() ? VANILLA_FULL_COUNT : VANILLA_BASE_COUNT;
  }

  var rows = [];            // 当前列表
  var songLoaded = false;
  var playingKey = null;    // 正在播放的行

  /* ======================================================================
     配置读写
     ====================================================================== */

  function config() {
    if (!C.instruments.data) { C.instruments.load(); }
    var data = C.instruments.data;
    if (!data.mod_ext) {
      data.mod_ext = data.modExt || {
        enabled: true, mixed: true, version: '1.20.1', velocity: 100, sustain: 40
      };
      delete data.modExt;
    }
    if (!data.instruments) { data.instruments = {}; }
    return data;
  }

  function modExt() { return config().mod_ext; }

  function table() { return config().instruments; }

  function save() {
    C.state.dirty = true;
    try { C.instruments.save(); } catch (err) { /* 自动保存失败不打断编辑 */ }
  }

  function entryOf(id) {
    var t = table();
    var key = String(id);
    return t[key] || (t[key] = {});
  }

  /* ======================================================================
     扫描曲目
     ====================================================================== */

  function scan() {
    var song = C.state.song;
    rows = [];
    songLoaded = !!(song && Array.isArray(song.instruments) && song.instruments.length);
    if (!songLoaded) { return; }

    var t = table();
    song.instruments.forEach(function (item) {
      var id = item.id;
      var saved = t[String(id)] || {};

      // 原版有没有这个音色：0–15 是基础音色，16–19 铜号要 1.21+
      var soundInVanilla = id < vanillaCount();
      // 有没有音符落在原版音域外（key 33–57 之外）
      var outOfRange = (item.key_min != null) &&
        (item.key_min < VANILLA_MIN_KEY || item.key_max > VANILLA_MAX_KEY);

      // 这一行必须用拓展吗？（音色缺失或音高越界）
      var must = !soundInVanilla || outOfRange;

      // 用户显式设置过就尊重用户，否则默认走 must
      var ext;
      if (saved.ext === true || saved.ext === false) {
        ext = saved.ext;
      } else {
        ext = must;
      }

      rows.push({
        id: id,
        name: item.name || ('音色 ' + id),
        count: item.count || 0,
        keyMin: item.key_min,
        keyMax: item.key_max,
        inRange: item.in_range || 0,
        soundInVanilla: soundInVanilla,
        outOfRange: outOfRange,
        must: must,
        ext: ext,
        sound: saved.sound || (D.SOUNDS[id] || 'harp'),
        gm: typeof saved.gm === 'number' ? saved.gm : defaultGm(id)
      });
    });
  }

  /** 原版音色 → 语义最接近的 GM 号（与引擎 VANILLA_TO_GM 保持一致） */
  var GM_FOR_VANILLA = {
    0: 0, 1: 32, 2: 128, 3: 128, 4: 128, 5: 25, 6: 73, 7: 14,
    8: 9, 9: 13, 10: 11, 11: 113, 12: 77, 13: 80, 14: 105, 15: 4,
    16: 56, 17: 56, 18: 56, 19: 56
  };

  function defaultGm(id) {
    if (GM_FOR_VANILLA[id] != null) { return GM_FOR_VANILLA[id]; }
    return 0;   // 真正的自定义音色，默认大钢琴
  }

  /* ======================================================================
     渲染
     ====================================================================== */

  /** 页面打开时若曲目还没读，自己读一次（用户常直接从首页跳过来） */
  function ensureSong(cb) {
    if (C.state.song || !C.state.nbsPath || !C.bridge.has('inspect')) {
      if (cb) { cb(); }
      return;
    }
    try {
      var res = C.bridge.invoke('inspect', [C.state.nbsPath]);
      C.bridge.ensureOk(res, '读取曲目失败');
      C.state.song = res;
    } catch (err) {
      // 读不到就保持空状态，不打断页面
    }
    if (cb) { cb(); }
  }

  function render() {
    scan();
    show($('#instr-empty'), !songLoaded);
    show($('#instr-summary'), songLoaded);
    show($('#listen-bar'), songLoaded);
    show($('#ext-body'), songLoaded && rows.some(function (r) { return r.ext; }));

    if (!songLoaded) {
      $('#instr-list').innerHTML = '';
      return;
    }

    var song = C.state.song;
    $('#instr-song-name').textContent = song.name || '未命名';
    var meta = [];
    if (song.author) { meta.push(song.author); }
    if (song.notes) { meta.push(song.notes + ' 个音符'); }
    if (song.layers) { meta.push(song.layers + ' 条轨道'); }
    if (song.key_range) {
      meta.push('音高 key ' + song.key_range[0] + '–' + song.key_range[1]);
    }
    $('#instr-song-meta').textContent = meta.join(' · ');

    var extCount = rows.filter(function (r) { return r.ext; }).length;
    $('#stat-total').textContent = rows.length;
    $('#stat-vanilla').textContent = rows.length - extCount;
    $('#stat-ext').textContent = extCount;

    var list = $('#instr-list');
    list.innerHTML = '';
    rows.forEach(function (row) { list.appendChild(buildRow(row)); });

    syncExtInputs();
  }

  /** 一行音色卡片 */
  function buildRow(row) {
    var card = el('div', 'instr-row' + (row.ext ? ' is-ext' : ''));

    // ── 左：ID + 名称 + 曲中用量
    var left = el('div', 'row-main');
    var head = el('div', 'row-head');
    head.appendChild(el('span', 'row-id', 'ID ' + row.id));
    head.appendChild(el('span', 'row-name', row.name));
    if (row.must) {
      var reason;
      if (!row.soundInVanilla && row.outOfRange) {
        reason = '音色与音高都要拓展';
      } else if (!row.soundInVanilla) {
        reason = '原版无此音色';
      } else {
        reason = '音高超出原版';
      }
      head.appendChild(el('span', 'row-badge', reason));
    }
    left.appendChild(head);

    var meta = el('div', 'row-meta');
    var bits = [row.count + ' 个音符'];
    if (row.keyMin != null) {
      bits.push(row.keyMin === row.keyMax
        ? ('key ' + row.keyMin)
        : ('key ' + row.keyMin + '–' + row.keyMax));
    }
    if (row.outOfRange) { bits.push('超出原版音域'); }
    meta.textContent = bits.join(' · ');
    left.appendChild(meta);

    // ── 中：生成方式切换
    var mid = el('div', 'row-mode');
    var toggle = el('button', 'mode-toggle' + (row.ext ? ' is-ext' : ''));
    toggle.type = 'button';
    toggle.appendChild(el('span', 'mode-dot'));
    toggle.appendChild(el('span', 'mode-text', row.ext ? '拓展音符盒' : '原版音符盒'));
    toggle.title = row.ext
      ? '当前用模组方块（音色完整）。点一下改用原版。'
      : '当前用原版音符盒（不用装模组）。点一下改用拓展。';
    toggle.addEventListener('click', function () {
      row.ext = !row.ext;
      writeRow(row);
      render();
    });
    mid.appendChild(toggle);
    var hintText;
    if (row.ext) {
      if (row.must) {
        hintText = row.outOfRange && !row.soundInVanilla ? '音色音高都需拓展'
          : (row.outOfRange ? '音高需拓展' : '音色需拓展');
      } else {
        hintText = '可选';
      }
    } else {
      hintText = row.must ? '会丢音色或音高' : '兼容原版';
    }
    var hint = el('div', 'row-mode-hint', hintText);
    mid.appendChild(hint);

    // ── 右：音色选择 + 播放
    var right = el('div', 'row-pick');

    if (row.ext) {
      // 拓展模式：129 种 GM 音色，按家族分组
      var gmSel = el('select', 'mini-select gm-select');
      var families = {};
      Gm.list.forEach(function (p) {
        var fam = Gm.familyOf(p.gm);
        if (!families[fam]) { families[fam] = []; }
        families[fam].push(p);
      });
      Object.keys(families).forEach(function (fam) {
        var g = el('optgroup');
        g.label = fam;
        families[fam].forEach(function (p) {
          var o = el('option', null, p.name);
          o.value = String(p.gm);
          g.appendChild(o);
        });
        gmSel.appendChild(g);
      });
      gmSel.value = String(row.gm);
      gmSel.addEventListener('change', function () {
        row.gm = toInt(this.value, 0);
        writeRow(row);
      });
      right.appendChild(gmSel);
    } else {
      // 原版模式：按目标版本给出 16 或 20 种音色
      var sSel = el('select', 'mini-select sound-select');
      D.SOUNDS.slice(0, vanillaCount()).forEach(function (sound) {
        var o = el('option', null, D.soundLabel(sound));
        o.value = sound;
        sSel.appendChild(o);
      });
      sSel.value = row.sound;
      sSel.addEventListener('change', function () {
        row.sound = this.value;
        writeRow(row);
      });
      right.appendChild(sSel);
    }

    // 两个试听按钮：先听 NBS 里的原音，再听实际会生成的声音
    var btns = el('div', 'listen-pair');
    btns.appendChild(makeListenBtn(row, 'nbs'));
    btns.appendChild(makeListenBtn(row, 'real'));
    right.appendChild(btns);

    card.appendChild(left);
    card.appendChild(mid);
    card.appendChild(right);
    return card;
  }

  /** 把一行写回配置 */
  function writeRow(row) {
    var e = entryOf(row.id);
    e.label = row.name;
    e.ext = row.ext;
    if (row.ext) {
      e.gm = row.gm;
      var p = Gm.byGm(row.gm);
      if (p) { e.block = p.block; }
    } else {
      e.sound = row.sound;
      e.block = e.block || 'minecraft:dirt';
      delete e.gm;
    }
    modExt().enabled = rows.some(function (r) { return r.ext; });
    save();
  }

  /* ======================================================================
     试听
     ====================================================================== */

  /** 该音色在曲子里的代表音高（取范围中点，听感最中性） */
  function repKey(row) {
    if (row.keyMin != null && row.keyMax != null) {
      return Math.round((row.keyMin + row.keyMax) / 2);
    }
    return 45;
  }

  /** NBS key → MIDI（与原版对应关系一致：key 33 即 F#3 = MIDI 54，故 +21） */
  function keyToMidi(key) {
    return Math.max(0, Math.min(127, key + 21));
  }

  /** 播放按钮：meta = 'nbs'（NBS 中的原音）| 'real'（实际生成的声音） */
  function makeListenBtn(row, meta) {
    var isNbs = meta === 'nbs';
    var active = playingKey === row.id + ':' + meta;
    var b = el('button', 'listen-btn' + (isNbs ? ' lb-nbs' : ' lb-real'),
      (active ? '■ ' : '▶ ') + (isNbs ? 'NBS' : '实际'));
    b.type = 'button';
    b.title = isNbs
      ? '试听 NBS 文件里这个音色原本的声音（key ' + repKey(row) + '）'
      : (row.ext
          ? '试听拓展音符盒实际发声（GM ' + row.gm + '）'
          : '试听原版音符盒实际发声');
    b.setAttribute('data-row', row.id);
    b.setAttribute('data-meta', meta);
    b.addEventListener('click', function () {
      if (playingKey === row.id + ':' + meta) { stopPlay(); return; }
      playRow(row, meta);
    });
    return b;
  }

  /**
   * 试听一行音色。
   * meta='nbs'   → 这个音色在 NBS 里原本是什么声音（不受转换影响）
   * meta='real'  → 转换后实际会发出什么声音（拓展合成 / 原版采样并夹到音域内）
   */
  function playRow(row, meta) {
    if (!PA) { C.toastErr('当前环境不支持播放'); return; }
    var key = repKey(row);
    var ok;
    var what;

    if (meta === 'nbs') {
      // NBS 原音：原版采样，音高用曲子里的真实 key（不做音域夹取）
      var sampleId = row.id < 20 ? row.id : 0;
      ok = PA.preview({ ext: false, nbsId: sampleId, key: key, velocity: 100 });
      what = 'NBS 原音 ' + D.soundLabel(D.SOUNDS[sampleId] || 'harp');
      if (row.id >= 20) { what += '（自定义音色按钢琴试听）'; }
    } else if (row.ext) {
      ok = PA.preview({ ext: true, gm: row.gm, midi: keyToMidi(key), velocity: 100 });
      what = '拓展音色 ' + ((Gm.byGm(row.gm) || {}).name || ('GM ' + row.gm));
    } else {
      // 原版：key 超出 33–57 会被原版音符盒压到边界，如实演示
      var clamped = Math.max(VANILLA_MIN_KEY, Math.min(VANILLA_MAX_KEY, key));
      ok = PA.preview({ ext: false, nbsId: row.id, key: clamped, velocity: 100 });
      what = '原版音色 ' + D.soundLabel(row.sound);
      if (clamped !== key) { what += '（音高被压到 key ' + clamped + '）'; }
    }

    if (!ok) { C.toastErr('当前环境不支持播放'); return; }
    playingKey = row.id + ':' + meta;
    setStopEnabled(true);
    refreshPlayIcons();   // 立即置为播放态，不等自动复位
    C.toast('试听 ' + row.id + ' · ' + what);
    clearTimeout(playRow._t);
    playRow._t = setTimeout(function () { playingKey = null; refreshPlayIcons(); }, 1500);
  }

  function stopPlay() {
    if (PA) { PA.stop(); }
    playingKey = null;
    playingSong = false;
    clearTimeout(songTimer);
    refreshPlayIcons();
    resetSongBtn();
    setStopEnabled(false);
  }

  function refreshPlayIcons() {
    $all('#instr-list .listen-btn').forEach(function (btn) {
      var key = btn.getAttribute('data-row') + ':' + btn.getAttribute('data-meta');
      var on = playingKey === key;
      var label = btn.getAttribute('data-meta') === 'nbs' ? 'NBS' : '实际';
      btn.textContent = (on ? '■ ' : '▶ ') + label;
      if (on) { btn.classList.add('is-on'); } else { btn.classList.remove('is-on'); }
    });
  }

  function setStopEnabled(on) {
    var b = $('#btn-stop');
    if (b) { b.disabled = !on; }
  }

  /**
   * 顺序试听所有音色：每种都先放 NBS 原音、再放实际生成的声音，
   * 这样一耳朵就能听出转换后哪些音色变了。
   */
  function playAll() {
    if (!rows.length || !PA) { return; }
    var seq = [];
    rows.forEach(function (row) {
      var key = repKey(row);
      var sampleId = row.id < 20 ? row.id : 0;
      // ① NBS 里的原音
      seq.push({ ext: false, nbsId: sampleId, key: key, velocity: 100 });
      // ② 实际生成的声音
      if (row.ext) {
        seq.push({ ext: true, gm: row.gm, midi: keyToMidi(key), velocity: 100 });
      } else {
        var clamped = Math.max(VANILLA_MIN_KEY, Math.min(VANILLA_MAX_KEY, key));
        seq.push({ ext: false, nbsId: row.id, key: clamped, velocity: 100 });
      }
    });
    PA.sequence(seq);
    setStopEnabled(true);
    var total = seq.length * 140 + 1300;
    clearTimeout(playAll._t);
    playAll._t = setTimeout(function () { setStopEnabled(false); }, total);
    C.toast('顺序试听 ' + rows.length + ' 种音色（原音 → 实际）');
  }

  /* ======================================================================
     整首试听
     ----------------------------------------------------------------------
     把 NBS 里每个音符按它的 tick 排在真实时间轴上并发播放，
     能听出转换后的整体效果（音色是否对、音高是否正确、节奏对不对）。
     tick → 毫秒用引擎给的 duration_seconds / total_ticks 换算，
     不自己解析 NBS tempo，避免各版本语义差异。
     ====================================================================== */

  var playingSong = false;
  var songState = { notes: null, msPerTick: 0, path: null };

  /** 从引擎取整首音符（按当前 NBS 路径，结果缓存） */
  function loadSongNotes(cb) {
    var path = C.state.nbsPath;
    if (!path) { C.toastErr('请先在「导出」页选择 NBS 文件'); return; }

    if (songState.notes && songState.path === path) { cb(songState); return; }

    if (!C.bridge.has('inspect')) { C.toastErr('当前环境不支持读取音符'); return; }
    C.toast('正在读取音符…');
    try {
      var res = C.bridge.invoke('inspectWithNotes', [path]);
      C.bridge.ensureOk(res, '读取失败');
      if (!res.note_list || !res.note_list.length) {
        C.toastErr('这个 NBS 里没有音符');
        return;
      }
      var total = res.total_ticks || 1;
      var dur = res.duration_seconds || 0;
      // 平均每 tick 毫秒；引擎算不出时长时按 50ms 兜底
      var msPerTick = dur > 0 ? (dur * 1000 / total) : 50;
      songState = { notes: res.note_list, msPerTick: msPerTick, path: path, song: res };
      cb(songState);
    } catch (err) {
      C.reportError('读取音符失败', err);
    }
  }

  /** 把一个音符翻译成试听引擎认识的形式 */
  function noteForPreview(n) {
    var row = rows.find(function (r) { return r.id === n.i; });
    var ext = row ? !!row.ext : (n.i >= 20);
    var gm = row && row.ext ? row.gm : 0;
    var midi = keyToMidi(n.k);
    // 延音：按每 tick 时长给一个合理的发声长度，避免过短听不出音高
    var sustain = Math.max(0.35, Math.min(2.5, songState.msPerTick * 8 / 1000));
    return {
      tick: n.t,
      key: n.k,
      nbsId: n.i,
      velocity: n.v || 100,
      ext: ext,
      gm: gm,
      midi: midi,
      sustain: sustain
    };
  }

  var songTimer = null;

  function onPlaySong() {
    if (!PA || !PA.song) { C.toastErr('当前环境不支持整曲播放'); return; }
    if (playingSong) { stopPlay(); return; }

    loadSongNotes(function (st) {
      var notes = st.notes.map(noteForPreview);
      var ok = PA.song(notes, st.msPerTick);
      if (!ok) { C.toastErr('当前环境不支持播放'); return; }
      playingSong = true;
      setStopEnabled(true);
      refreshPlayIcons();
      var btn = $('#btn-play-song');
      if (btn) { btn.textContent = '■ 停止整曲'; btn.classList.add('is-on'); }
      var secs = (st.notes[st.notes.length - 1].t * st.msPerTick / 1000) || 0;
      C.toast('整首试听 ' + notes.length + ' 个音符，约 ' + Math.round(secs) + ' 秒');
      clearTimeout(songTimer);
      songTimer = setTimeout(function () {
        playingSong = false;
        setStopEnabled(false);
        resetSongBtn();
      }, secs * 1000 + 1500);
    });
  }

  function resetSongBtn() {
    var btn = $('#btn-play-song');
    if (btn) { btn.textContent = '🎵 整首试听'; btn.classList.remove('is-on'); }
  }

  /* ======================================================================
     按钮
     ====================================================================== */

  /** 预解码曲目用到的 GM 采样，点播放时不用等解码 */
  function preloadUsedGm() {
    if (!PA || !PA.preloadGm) { return; }
    var list = rows.filter(function (r) { return r.ext; })
                   .map(function (r) { return r.gm; });
    if (list.length) { PA.preloadGm(list); }
  }

  function onScan() {
    var path = C.state.nbsPath;
    if (!path) {
      C.toastErr('请先在「导出」页选择 NBS 文件');
      return;
    }
    try {
      var res = C.bridge.invoke('inspect', [path]);
      C.bridge.ensureOk(res, '扫描失败');
      C.state.song = res;
      render();
      C.toast('扫到 ' + rows.length + ' 种音色');
    } catch (err) {
      C.reportError('扫描失败', err);
    }
  }

  /** 智能分配：原版能表达的走原版，其余走拓展，并按语义挑 GM */
  function onAutoAssign() {
    if (!songLoaded) { C.toastErr('请先载入歌曲'); return; }
    rows.forEach(function (row) {
      row.ext = row.must;
      row.gm = defaultGm(row.id);
      writeRow(row);
    });
    render();
    var n = rows.filter(function (r) { return r.ext; }).length;
    C.toast(n
      ? '已分配：' + n + ' 种需要拓展，其余用原版'
      : '全部音色原版都能表达，不需要模组');
  }

  function onExport() {
    if (!C.bridge.has('exportPack')) {
      C.toastErr('当前环境不支持导出');
      return;
    }
    try {
      config();
      var payload = rows.map(function (r) {
        return {
          nbs_id: r.id,
          name: r.name,
          notes: r.count,
          mode: r.ext ? 'extended' : 'vanilla',
          sound: r.ext ? Gm.byGm(r.gm) && Gm.byGm(r.gm).name : D.soundLabel(r.sound),
          gm: r.ext ? r.gm : null,
          block: entryOf(r.id).block || null
        };
      });
      var res = C.bridge.invoke('exportPack', [JSON.stringify({
        instrumentsJson: JSON.stringify(config()),
        version: C.state.chosenVersion,
        mapping: payload
      })]);
      C.bridge.ensureOk(res, '导出失败');
      C.toastOk('已导出：' + (res.name || res.file || ''));
    } catch (err) {
      C.reportError('导出失败', err);
    }
  }

  /* ======================================================================
     拓展参数
     ====================================================================== */

  function syncExtInputs() {
    var mod = modExt();
    var sel = $('#sel-ext-version');
    if (sel) {
      var versions = ['1.20.1', '1.21.1'];
      var current = mod.version || versions[0];
      sel.innerHTML = '';
      versions.forEach(function (v) {
        var o = el('option', null, v);
        o.value = v;
        sel.appendChild(o);
      });
      sel.value = versions.indexOf(current) >= 0 ? current : versions[0];
      mod.version = sel.value;
    }
    var vel = $('#input-ext-velocity');
    if (vel) { vel.value = String(mod.velocity || 100); }
    var sus = $('#input-ext-sustain');
    if (sus) { sus.value = String(mod.sustain || 40); }
  }

  function init() {
    bind('#btn-scan-instr', onScan);
    bind('#btn-auto-assign', onAutoAssign);
    bind('#btn-export-pack', onExport);
    bind('#btn-goto-home', function () { C.switchPage('home'); });
    bind('#btn-play-all', playAll);
    bind('#btn-play-song', onPlaySong);
    bind('#btn-stop', stopPlay);

    var sel = $('#sel-ext-version');
    if (sel) {
      sel.addEventListener('change', function () {
        modExt().version = this.value;
        save();
      });
    }
    var vel = $('#input-ext-velocity');
    if (vel) {
      vel.addEventListener('change', function () {
        modExt().velocity = clampInt(this.value, 1, 127, 100);
        this.value = String(modExt().velocity);
        save();
      });
    }
    var sus = $('#input-ext-sustain');
    if (sus) {
      sus.addEventListener('change', function () {
        modExt().sustain = clampInt(this.value, 1, 72000, 40);
        this.value = String(modExt().sustain);
        save();
      });
    }
  }

  function bind(sel, fn) {
    var n = $(sel);
    if (n) { n.addEventListener('click', fn); }
  }

  function clampInt(v, min, max, fallback) {
    var n = toInt(v, NaN);
    if (!isFinite(n)) { return fallback; }
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  /* ======================================================================
     注册
     ====================================================================== */

  C.registerPage('instruments', {
    onReady: function () {
      if (PA) { PA.preload(); }   // 预解码原版采样，点击零延迟
      ensureSong(function () {
        render();
        preloadUsedGm();
      });
    },
    onShow: function () {
      if (PA) { PA.preload(); }
      ensureSong(function () {
        render();
        preloadUsedGm();
      });
    }
  });

  init();

})(window);
