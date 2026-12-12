/* ==========================================================================
   preview-audio.js —— 音色试听引擎
   ------------
   两条通路：

   1. 原版音色（NBS ID 0–19）→ 播放 Minecraft 真实采样。
      采样以 base64 内嵌在 sounds/sounds_base64.js，file:// 下也能用，
      不需要联网也不需要解压资源。音高通过 playbackRate 等比变换，
      公式取自原版音符盒：rate = 0.5 * 2^((key-33)/12)，key 33 即采样原音。

   2. 拓展音符盒（GM 0–128）→ Web Audio 现场合成。
      没有 GM 音源库，所以按乐器家族合成波形/包络/谐波近似，
      音高用 MIDI 精确计算。听感能区分不同家族，但不是真实采样。

   两条通路统一成 play({type, ...})，界面不用关心底层差异。
   ========================================================================== */
(function (global) {
  'use strict';

  var ctx = null;
  var buffers = {};        // 采样名 → AudioBuffer
  var active = [];         // 正在发声的节点，用于停止
  var supported = true;

  /* NBS 乐器 ID → 采样文件名（与 Minecraft 原版资源一致） */
  var SAMPLE_BY_ID = {
    0: 'harp', 1: 'dbass', 2: 'bdrum', 3: 'sdrum', 4: 'click',
    5: 'guitar', 6: 'flute', 7: 'bell', 8: 'icechime', 9: 'xylobone',
    10: 'iron_xylophone', 11: 'cow_bell', 12: 'didgeridoo', 13: 'bit',
    14: 'banjo', 15: 'pling', 16: 'copper', 17: 'copper_exposed',
    18: 'copper_weathered', 19: 'copper_oxidized'
  };

  /* 各采样的默认增益，响度拉平，避免鼓声盖过一切 */
  var SAMPLE_GAIN = {
    harp: 0.70, dbass: 0.85, bdrum: 0.80, sdrum: 0.80, click: 0.70,
    guitar: 0.75, flute: 0.70, bell: 0.65, icechime: 0.65, xylobone: 0.70,
    iron_xylophone: 0.70, cow_bell: 0.70, didgeridoo: 0.85, bit: 0.70,
    banjo: 0.70, pling: 0.70, copper: 0.75, copper_exposed: 0.75,
    copper_weathered: 0.75, copper_oxidized: 0.75
  };

  function ensureCtx() {
    if (ctx) {
      if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
      return ctx;
    }
    var Ctor = global.AudioContext || global.webkitAudioContext;
    if (!Ctor) { supported = false; return null; }
    try {
      ctx = new Ctor();
    } catch (err) {
      supported = false;
      return null;
    }
    return ctx;
  }

  function base64ToBuffer(b64) {
    var bin = global.atob(b64);
    var len = bin.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i++) { bytes[i] = bin.charCodeAt(i); }
    return bytes.buffer;
  }

  /** 预解码某个采样，成功后缓存 */
  function loadSample(name, cb) {
    if (buffers[name]) { if (cb) { cb(buffers[name]); } return; }
    var store = global.SOUNDS_BASE64;
    if (!store || !store[name]) { if (cb) { cb(null); } return; }
    var c = ensureCtx();
    if (!c) { if (cb) { cb(null); } return; }
    try {
      var raw = base64ToBuffer(store[name]);
      // 老 WebView 只有回调式 decodeAudioData，补一层 Promise 包装
      var done = function (buf) {
        buffers[name] = buf;
        if (cb) { cb(buf); }
      };
      var failed = function () { if (cb) { cb(null); } };
      var ret = c.decodeAudioData(raw, done, failed);
      if (ret && ret.then) { ret.then(done).catch(failed); }
    } catch (err) {
      if (cb) { cb(null); }
    }
  }

  /** 预解码全部原版采样（进页面时调一次，之后点击零延迟） */
  function preloadAll() {
    Object.keys(SAMPLE_BY_ID).forEach(function (id) {
      loadSample(SAMPLE_BY_ID[id]);
    });
  }

  /** 预热一组 GM 音色采样（页面上常见的那些先解码好） */
  function preloadGm(list) {
    (list || []).forEach(function (gm) { loadGmSample(gm); });
  }

  function stopAll() {
    active.forEach(function (node) {
      try { node.stop ? node.stop(0) : node.disconnect(); } catch (e) {}
      try { node.disconnect(); } catch (e) {}
    });
    active = [];
  }

  var lastNode = null;
  function track(node) {
    active.push(node);
    lastNode = node;
  }

  /* ----------------------------------------------------------------------
     1. 原版真实采样
     ---------------------------------------------------------------------- */

  /**
   * 播放一个原版音色。
   * @param {number} nbsId    NBS 乐器 ID
   * @param {number} key      NBS key（33 = 采样原音，越高越快）
   * @param {number} velocity 0–100
   * @returns {boolean} 是否已开始播放（采样可能还在解码）
   */
  function playSample(nbsId, key, velocity) {
    var name = SAMPLE_BY_ID[nbsId] || 'harp';
    var gain = (SAMPLE_GAIN[name] || 0.7) * Math.max(0.1, Math.min(1, (velocity || 100) / 100));
    var c = ensureCtx();
    if (!c) { return false; }

    var fire = function (buf) {
      if (!buf) { return; }
      stopAll();
      var src = c.createBufferSource();
      src.buffer = buf;
      // 原版音符盒的速率公式：key 33 为原音，每 12 个 key 翻一倍
      src.playbackRate.value = 0.5 * Math.pow(2, ((key || 33) - 33) / 12);
      var g = c.createGain();
      g.gain.value = gain;
      src.connect(g);
      g.connect(c.destination);
      try { src.start(0); } catch (e) {}
      track(src);
      track(g);
    };

    if (buffers[name]) { fire(buffers[name]); return true; }
    loadSample(name, fire);
    return true;
  }

  /* ----------------------------------------------------------------------
     2. 拓展音符盒：合成近似
     ---------------------------------------------------------------------- */

  /** GM 家族（每 8 个一号）→ 合成参数 */
  var VOICE = {
    0:  { wave: 'triangle', a: 0.005, d: 0.9,  s: 0.25, r: 0.5,  harm: 3, bright: 0.50 }, // 钢琴
    1:  { wave: 'sine',     a: 0.002, d: 1.1,  s: 0.15, r: 0.7,  harm: 4, bright: 0.80 }, // 音槌
    2:  { wave: 'sawtooth', a: 0.06,  d: 0.3,  s: 0.85, r: 0.35, harm: 2, bright: 0.30 }, // 风琴
    3:  { wave: 'triangle', a: 0.004, d: 0.5,  s: 0.12, r: 0.35, harm: 5, bright: 0.70 }, // 吉他
    4:  { wave: 'sawtooth', a: 0.01,  d: 0.35, s: 0.50, r: 0.25, harm: 2, bright: 0.20 }, // 贝斯
    5:  { wave: 'sawtooth', a: 0.14,  d: 0.25, s: 0.80, r: 0.5,  harm: 3, bright: 0.45 }, // 弦乐
    6:  { wave: 'sine',     a: 0.20,  d: 0.2,  s: 0.85, r: 0.6,  harm: 2, bright: 0.25 }, // 合奏
    7:  { wave: 'square',   a: 0.05,  d: 0.2,  s: 0.75, r: 0.3,  harm: 4, bright: 0.60 }, // 铜管
    8:  { wave: 'sawtooth', a: 0.08,  d: 0.2,  s: 0.80, r: 0.3,  harm: 3, bright: 0.40 }, // 簧管
    9:  { wave: 'sine',     a: 0.09,  d: 0.3,  s: 0.75, r: 0.4,  harm: 2, bright: 0.35 }, // 吹管
    10: { wave: 'square',   a: 0.02,  d: 0.3,  s: 0.70, r: 0.3,  harm: 5, bright: 0.75 }, // 主音
    11: { wave: 'sine',     a: 0.30,  d: 0.2,  s: 0.90, r: 0.8,  harm: 2, bright: 0.20 }, // 铺底
    12: { wave: 'triangle', a: 0.15,  d: 0.4,  s: 0.60, r: 0.9,  harm: 3, bright: 0.50 }, // 效果
    13: { wave: 'triangle', a: 0.006, d: 0.6,  s: 0.20, r: 0.4,  harm: 4, bright: 0.65 }, // 民族
    14: { wave: 'square',   a: 0.001, d: 0.16, s: 0.02, r: 0.12, harm: 3, bright: 0.85, noise: 0.35 }, // 打击
    15: { wave: 'sawtooth', a: 0.01,  d: 0.3,  s: 0.30, r: 0.4,  harm: 2, bright: 0.50 }, // 音效
    16: { wave: 'square',   a: 0.001, d: 0.12, s: 0.01, r: 0.10, harm: 2, bright: 0.90, noise: 0.60 }  // 鼓组
  };

  function midiToHz(midi) {
    return 440 * Math.pow(2, ((midi || 72) - 69) / 12);
  }

  /* --------------------------------------------------------------------
     GM 真实采样（来自 ExtendedNoteBlock 模组自带音源包）
     ----------------------------------------------------
     128 个音色各有一份 44.1kHz 基准采样（origin 音高 MIDI 60），
     已量化压缩为 22.05kHz / 8 秒 / Vorbis q1，体积从 21.7MB 降到 2.9MB。
     音高用 playbackRate = 2^((midi-60)/12) 等比变换，与模组行为一致。
     -------------------------------------------------------------------- */
  // 采样基准音高：取自模组音源包文件名 <音色>.<音高>.ogg。
  // 0–127 号音色各只有一份 @60 采样，所以基准统一是 60。
  // 模组自身也是用 最近采样音高 做 2^((目标-基准)/12) 变换
  // （见 ClientSoundManager.playSound 的 Math.pow 调用），与此一致。
  var GM_BASE_MIDI = 60;
  var gmBuffers = {};         // gm 号 → AudioBuffer
  var gmLoading = {};         // gm 号 → 是否正在解码

  function gmStore() { return global.GM_SAMPLES_B64 || null; }

  function hasGmSample(gm) {
    var s = gmStore();
    return !!(s && s[String(gm)]);
  }

  /** 预解码一个 GM 音色采样 */
  function loadGmSample(gm, cb) {
    var key = String(gm);
    if (gmBuffers[key]) { if (cb) { cb(gmBuffers[key]); } return; }
    var store = gmStore();
    if (!store || !store[key]) { if (cb) { cb(null); } return; }
    var c = ensureCtx();
    if (!c) { if (cb) { cb(null); } return; }
    if (gmLoading[key]) { if (cb) { cb(null); } return; }
    gmLoading[key] = true;
    try {
      var raw = base64ToBuffer(store[key]);
      var done = function (buf) {
        gmLoading[key] = false;
        gmBuffers[key] = buf;
        if (cb) { cb(buf); }
      };
      var failed = function () { gmLoading[key] = false; if (cb) { cb(null); } };
      var ret = c.decodeAudioData(raw, done, failed);
      if (ret && ret.then) { ret.then(done).catch(failed); }
    } catch (err) {
      gmLoading[key] = false;
      if (cb) { cb(null); }
    }
  }

  /** 用真实采样播放一个 GM 音色 */
  function playGmSample(gm, midi, velocity) {
    var c = ensureCtx();
    if (!c) { return false; }
    var key = String(gm);
    var vel = Math.max(0.1, Math.min(1, (velocity || 100) / 127));
    var gain = 0.85 * vel;      // GM 采样本身已做响度归一，统一增益即可

    var fire = function (buf) {
      if (!buf) { return; }
      stopAll();
      var src = c.createBufferSource();
      src.buffer = buf;
      // 音高：以 MIDI 60 为基准等比变换
      src.playbackRate.value = Math.pow(2, ((midi == null ? GM_BASE_MIDI : midi) - GM_BASE_MIDI) / 12);
      var g = c.createGain();
      g.gain.value = gain;
      // 8 秒采样，淡出避免尾巴被硬切
      var dur = buf.duration / src.playbackRate.value;
      var fade = Math.min(0.35, dur * 0.25);
      g.gain.setValueAtTime(gain, c.currentTime);
      g.gain.setValueAtTime(gain, c.currentTime + Math.max(0, dur - fade));
      g.gain.linearRampToValueAtTime(0.0001, c.currentTime + dur);
      src.connect(g);
      g.connect(c.destination);
      try { src.start(0); } catch (e) {}
      track(src);
      track(g);
    };

    if (gmBuffers[key]) { fire(gmBuffers[key]); return true; }
    loadGmSample(gm, fire);
    return true;
  }

  function playSynth(gm, midi, velocity) {
    // 有真实采样就直接用，音色差异能真实体现（这是主通路）
    if (hasGmSample(gm)) { return playGmSample(gm, midi, velocity); }

    var c = ensureCtx();
    if (!c) { return false; }
    stopAll();

    var fam = Math.floor((gm == null ? 0 : gm) / 8);
    var v = VOICE[fam] || VOICE[0];
    var hz = midiToHz(midi);
    var now = c.currentTime;
    var dur = 1.3;
    var vel = Math.max(0.1, Math.min(1, (velocity || 100) / 127));
    var peak = 0.42 * vel;

    var master = c.createGain();
    master.gain.setValueAtTime(0.0001, now);
    master.gain.exponentialRampToValueAtTime(peak, now + Math.max(0.004, v.a));
    master.gain.exponentialRampToValueAtTime(
      Math.max(0.0001, peak * v.s), now + v.a + v.d);
    master.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    master.connect(c.destination);

    var osc = c.createOscillator();
    osc.type = v.wave;
    osc.frequency.setValueAtTime(hz, now);
    osc.connect(master);
    osc.start(now);
    osc.stop(now + dur + 0.05);
    track(osc);

    for (var i = 2; i <= Math.min(v.harm, 5); i++) {
      var h = c.createOscillator();
      h.type = v.wave === 'sine' ? 'sine' : 'triangle';
      h.frequency.setValueAtTime(hz * i, now);
      var hg = c.createGain();
      hg.gain.value = v.bright / (i * i);
      h.connect(hg);
      hg.connect(master);
      h.start(now);
      h.stop(now + dur + 0.05);
      track(h);
    }

    if (v.noise) {
      var n = Math.floor(c.sampleRate * 0.18);
      var buf = c.createBuffer(1, n, c.sampleRate);
      var data = buf.getChannelData(0);
      for (var k = 0; k < n; k++) {
        data[k] = (Math.random() * 2 - 1) * (1 - k / n);
      }
      var ns = c.createBufferSource();
      ns.buffer = buf;
      var ng = c.createGain();
      ng.gain.value = v.noise * 0.5;
      ns.connect(ng);
      ng.connect(master);
      ns.start(now);
      track(ns);
    }

    track(master);
    return true;
  }

  /* ----------------------------------------------------------------------
     对外接口
     ---------------------------------------------------------------------- */

  /**
   * 试听一行音色。
   * @param {object} opts
   *   ext     {boolean} 是否拓展模式
   *   nbsId   {number}  原版模式：NBS 乐器 ID
   *   gm      {number}  拓展模式：GM 乐器号
   *   key     {number}  原版模式：NBS key（默认 45，接近采样原音区）
   *   midi    {number}  拓展模式：MIDI 音高（默认 72 = C5）
   *   velocity{number}
   */
  function preview(opts) {
    opts = opts || {};
    if (opts.ext) {
      return playSynth(opts.gm, opts.midi == null ? 72 : opts.midi, opts.velocity || 100);
    }
    return playSample(opts.nbsId, opts.key == null ? 45 : opts.key, opts.velocity || 100);
  }

  /** 播放一串音符（整段预览，用于试听整个曲子的音色走向） */
  var seqTimers = [];
  function previewSequence(notesJson) {
    var c = ensureCtx();
    if (!c) { return false; }
    stopAll();
    seqTimers.forEach(clearTimeout);
    seqTimers = [];
    var t = 0;
    var gap = 140;
    notesJson.forEach(function (n) {
      seqTimers.push(setTimeout(function () {
        if (n.ext) { playSynth(n.gm, n.midi, n.velocity); }
        else { playSample(n.nbsId, n.key, n.velocity); }
      }, t));
      t += gap;
    });
    return true;
  }

  function stopSequence() {
    seqTimers.forEach(clearTimeout);
    seqTimers = [];
    stopAll();
  }

  /* ======================================================================
     整曲试听
     ----------------------------------------------------------------------
     逐音色试听是"打断式"的（每次 stopAll），整曲必须相反：按时间轴
     并发调度，后面的音不能掐掉前面的音。所以这里单独维护一套节点集合，
     不复用 playSynth/playSample 里的 stopAll()。

     时间轴换算：NBS 的 tick 是"每 tick 的毫秒数"（header.tempo，
     例如 1.34 表示 1 tick = 1.34ms？实际单位是 ms/tick 的反比）。
     引擎给出的 duration_seconds / total_ticks 就是可靠的平均 tick 时长，
     直接用它，避免各版本 NBS 的 tempo 语义差异。
     ====================================================================== */

  var songTimers = [];
  var songNodes = [];
  var songPlaying = false;

  function songStop() {
    songPlaying = false;
    songTimers.forEach(clearTimeout);
    songTimers = [];
    songNodes.forEach(function (n) {
      try { n.stop ? n.stop(0) : n.disconnect(); } catch (e) {}
      try { n.disconnect(); } catch (e) {}
    });
    songNodes = [];
  }

  function songTrack(node) {
    songNodes.push(node);
    return node;
  }

  /** 让一个 GM/原版音在指定时刻发声，不打断已排定的音 */
  function songFire(note, when) {
    var c = ensureCtx();
    if (!c) { return; }
    var delay = Math.max(0, (when - c.currentTime) * 1000);

    songTimers.push(setTimeout(function () {
      if (!songPlaying) { return; }
      var t0 = c.currentTime + 0.01;
      var vel = Math.max(0.05, Math.min(1, (note.velocity || 100) / 127));

      if (note.ext) {
        var gmKey = String(note.gm);
        var buf = gmBuffers[gmKey];
        if (buf) {
          var src = c.createBufferSource();
          src.buffer = buf;
          src.playbackRate.value = Math.pow(2, (note.midi - GM_BASE_MIDI) / 12);
          var g = c.createGain();
          var dur = Math.min(buf.duration / src.playbackRate.value, note.sustain || 1.2);
          g.gain.setValueAtTime(0.55 * vel, t0);
          g.gain.setValueAtTime(0.55 * vel, t0 + Math.max(0, dur - 0.12));
          g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
          src.connect(g); g.connect(c.destination);
          try { src.start(t0); } catch (e) {}
          songTrack(src); songTrack(g);
          return;
        }
        // 采样没就绪就退回原版采样，保证整曲不哑
      }

      var name = SAMPLE_BY_ID[note.nbsId] || 'harp';
      var sbuf = buffers[name];
      if (!sbuf) { return; }
      var rate = 0.5 * Math.pow(2, (note.key - 33) / 12);
      var s2 = c.createBufferSource();
      s2.buffer = sbuf;
      s2.playbackRate.value = rate;
      var g2 = c.createGain();
      var dur2 = Math.min(sbuf.duration / rate, note.sustain || 1.0);
      g2.gain.setValueAtTime(0.5 * vel, t0);
      g2.gain.setValueAtTime(0.5 * vel, t0 + Math.max(0, dur2 - 0.12));
      g2.gain.linearRampToValueAtTime(0.0001, t0 + dur2);
      s2.connect(g2); g2.connect(c.destination);
      try { s2.start(t0); } catch (e) {}
      songTrack(s2); songTrack(g2);
    }, delay));
  }

  /**
   * 播放整首歌。
   * @param {Array} notes   [{tick,key,instrument,velocity,ext,gm,midi,sustain}]
   * @param {number} msPerTick
   * @returns {boolean}
   */
  function playSong(notes, msPerTick) {
    var c = ensureCtx();
    if (!c || !notes || !notes.length) { return false; }
    songStop();
    songPlaying = true;

    var mpt = Math.max(0.5, Number(msPerTick) || 150);
    var t0 = c.currentTime + 0.15;

    notes.forEach(function (note) {
      var when = t0 + (note.tick * mpt) / 1000;
      songFire(note, when);
    });

    // 全部排完后在所有结束时刻停一次
    var last = 0;
    notes.forEach(function (n) { if (n.tick > last) { last = n.tick; } });
    var endMs = (last * mpt) + 2500;
    songTimers.push(setTimeout(function () { songStop(); }, endMs));
    return true;
  }

  global.NBSPreview = {
    supported: function () { return supported; },
    preload: preloadAll,
    sample: playSample,
    synth: playSynth,
    preview: preview,
    sequence: previewSequence,
    song: playSong,
    songStop: songStop,
    stop: function () { stopSequence(); songStop(); },
    stopAll: stopAll,
    preloadGm: preloadGm,
    hasGmSample: hasGmSample,
    gmReady: function (gm) { return !!gmBuffers[String(gm)]; },
    sampleNames: SAMPLE_BY_ID,
    hasSample: function (name) {
      return !!(global.SOUNDS_BASE64 && global.SOUNDS_BASE64[name]);
    }
  };
})(window);
