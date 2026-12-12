/* ==========================================================================
   coordmap.js —— 坐标规划图（对齐桌面版 coordinate_picker.py 的 GridScene）
   ------------
   桌面版用 QGraphicsView + 网格场景画所有轨道组的 (X, -Y) / (Z, -Y) 平面位置，
   组按 ID 取不同颜色。这里用 Canvas 2D 复刻，并补上桌面版没有的能力：
   · 双指捏合 / 滚轮缩放，单指拖动平移
   · 一次画出全部已确定的轨道组，颜色按 ID 用黄金角分散
   · 点选某个点切换当前规划组
   ========================================================================== */
(function (global) {
  'use strict';

  // 与桌面版 get_color_by_id 相同的黄金角取色
  function colorById(id) {
    var hue = (id * 137.508) % 360;
    return 'hsl(' + hue.toFixed(1) + ', 62%, 58%)';
  }

  function cssVar(name, fallback) {
    try {
      var v = getComputedStyle(document.documentElement).getPropertyValue(name);
      v = (v || '').trim();
      return v || fallback;
    } catch (e) { return fallback; }
  }

  /**
   * 创建坐标画布。
   * @param {Object} opts
   *   opts.points     () => [{id, x, y, z}]
   *   opts.activeId   () => number
   *   opts.axis       'xy' | 'zy'（水平轴 / 竖直轴）
   *   opts.onSelect   (id) => void
   *   opts.onMove     (id, x, y, z) => void  点被拖动后回调
   */
  function create(opts) {
    opts = opts || {};
    var canvas = document.createElement('canvas');
    canvas.className = 'coord-canvas';

    var ctx = canvas.getContext('2d');
    var state = {
      scale: 1.2,        // 每格(1 坐标单位)多少 CSS 像素，world → screen
      panX: 0,
      panY: 0,
      dpr: 1,
      w: 0,
      h: 0,
      fit: false
    };

    var drag = null;      // 平移到手势
    var pinch = null;     // 缩放手势
    var grabbed = null;   // 正在拖动的组

    function axisOf(p) {
      var axis = opts.axis ? opts.axis() : 'xy';
      if (axis === 'zy') { return { h: p.z, v: p.y }; }
      return { h: p.x, v: p.y };
    }

    // world(h, v, 已翻转 v) → screen
    function toScreen(h, v) {
      return {
        x: state.w / 2 + (h - state.panX) * state.scale,
        y: state.h / 2 + (v - state.panY) * state.scale
      };
    }

    function toWorld(sx, sy) {
      return {
        h: (sx - state.w / 2) / state.scale + state.panX,
        v: (sy - state.h / 2) / state.scale + state.panY
      };
    }

    function points() {
      var list = (opts.points && opts.points()) || [];
      return list.filter(function (p) {
        return p && isFinite(p.x) && isFinite(p.y) && isFinite(p.z);
      });
    }

    /* ---------------- 尺寸 ---------------- */

    function resize() {
      var rect = canvas.getBoundingClientRect();
      var w = Math.max(1, Math.round(rect.width));
      var h = Math.max(1, Math.round(rect.height));
      var dpr = global.devicePixelRatio || 1;
      if (w === state.w && h === state.h && dpr === state.dpr) { return; }
      state.w = w; state.h = h; state.dpr = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    }

    /* ---------------- 视野 ---------------- */

    // 把所有点放进视野；单个点时保持当前缩放只居中
    function fitAll() {
      var list = points();
      if (!list.length) {
        state.scale = 1.2; state.panX = 0; state.panY = 0;
        state.fit = true; draw(); return;
      }
      var minH = Infinity, maxH = -Infinity, minV = Infinity, maxV = -Infinity;
      list.forEach(function (p) {
        var a = axisOf(p);
        var v = -a.v;              // 与桌面版一致：竖直轴取 -Y，向上为正
        if (a.h < minH) { minH = a.h; }
        if (a.h > maxH) { maxH = a.h; }
        if (v < minV) { minV = v; }
        if (v > maxV) { maxV = v; }
      });
      var spanH = Math.max(1, maxH - minH);
      var spanV = Math.max(1, maxV - minV);
      var pad = 44;                                  // 给点位标签留边
      var sx = (state.w - pad * 2) / spanH;
      var sy = (state.h - pad * 2) / spanV;
      var scale = Math.min(sx, sy);
      // 极端分散时限制一下，避免单点被放到几十像素的格子
      state.scale = Math.max(0.02, Math.min(scale, 40));
      state.panX = (minH + maxH) / 2;
      state.panY = (minV + maxV) / 2;
      state.fit = true;
      draw();
    }

    // 以屏幕某点为锚缩放
    function zoomAt(sx, sy, factor) {
      var before = toWorld(sx, sy);
      state.scale = Math.max(0.02, Math.min(80, state.scale * factor));
      var after = toWorld(sx, sy);
      state.panX += before.h - after.h;
      state.panY += before.v - after.v;
      state.fit = false;
      draw();
    }

    function zoomBy(factor) {
      zoomAt(state.w / 2, state.h / 2, factor);
    }

    function centerOnActive() {
      var list = points();
      var activeId = opts.activeId ? opts.activeId() : null;
      var target = null;
      for (var i = 0; i < list.length; i++) {
        if (list[i].id === activeId) { target = list[i]; break; }
      }
      if (!target) { return; }
      var a = axisOf(target);
      state.panX = a.h;
      state.panY = -a.v;
      state.fit = false;
      draw();
    }

    /* ---------------- 绘制 ---------------- */

    function niceStep(scale) {
      // 目标：主网格线间距落在 46~120px
      var target = 70 / scale;
      var pow = Math.pow(10, Math.floor(Math.log(target) / Math.LN10));
      var candidates = [pow, pow * 2, pow * 5, pow * 10];
      for (var i = 0; i < candidates.length; i++) {
        if (candidates[i] * scale >= 46) { return candidates[i]; }
      }
      return candidates[candidates.length - 1];
    }

    function drawGrid() {
      var bg = cssVar('--bg', '#111418');
      var lineSoft = cssVar('--line-soft', '#232b35');
      var line = cssVar('--line', '#2a3340');
      var textFaint = cssVar('--text-faint', '#6c7a8a');

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, state.w, state.h);

      var major = niceStep(state.scale);
      var minor = major / 5;

      function drawLines(step, color, width) {
        if (step * state.scale < 4) { return; }
        ctx.beginPath();
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        var topLeft = toWorld(0, 0);
        var bottomRight = toWorld(state.w, state.h);
        var h0 = Math.floor(topLeft.h / step) * step;
        var v0 = Math.floor(topLeft.v / step) * step;
        for (var h = h0; h <= bottomRight.h; h += step) {
          var p = toScreen(h, 0);
          var px = Math.round(p.x) + 0.5;
          ctx.moveTo(px, 0);
          ctx.lineTo(px, state.h);
        }
        for (var v = v0; v <= bottomRight.v; v += step) {
          var q = toScreen(0, v);
          var py = Math.round(q.y) + 0.5;
          ctx.moveTo(0, py);
          ctx.lineTo(state.w, py);
        }
        ctx.stroke();
      }

      drawLines(minor, lineSoft, 1);
      drawLines(major, line, 1);

      // 轴线（水平 = 0，竖直 = 0）
      var origin = toScreen(0, 0);
      var axisH = cssVar('--accent', '#3ddc97');
      ctx.strokeStyle = axisH;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(0, Math.round(origin.y) + 0.5);
      ctx.lineTo(state.w, Math.round(origin.y) + 0.5);
      ctx.moveTo(Math.round(origin.x) + 0.5, 0);
      ctx.lineTo(Math.round(origin.x) + 0.5, state.h);
      ctx.stroke();
      ctx.globalAlpha = 1;

      // 刻度数字
      ctx.fillStyle = textFaint;
      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      var tl = toWorld(0, 0);
      var br = toWorld(state.w, state.h);
      for (var hh = Math.floor(tl.h / major) * major; hh <= br.h; hh += major) {
        if (hh === 0) { continue; }
        var sp = toScreen(hh, 0);
        ctx.fillText(String(Math.round(hh)), sp.x, Math.min(state.h - 14, Math.max(2, origin.y + 3)));
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      for (var vv = Math.floor(tl.v / major) * major; vv <= br.v; vv += major) {
        if (vv === 0) { continue; }
        var sq = toScreen(0, vv);
        ctx.fillText(String(Math.round(vv)), Math.min(state.w - 34, Math.max(3, origin.x + 4)), sq.y);
      }
    }

    function drawPoints() {
      var list = points();
      var activeId = opts.activeId ? opts.activeId() : null;
      var text = cssVar('--text', '#e8edf3');
      var axis = opts.axis ? opts.axis() : 'xy';

      // 先画非当前组，当前组最后画（在最上层）
      list.sort(function (a, b) {
        if (a.id === activeId) { return 1; }
        if (b.id === activeId) { return -1; }
        return a.id - b.id;
      });

      list.forEach(function (p) {
        var a = axisOf(p);
        var s = toScreen(a.h, -a.v);
        var isActive = p.id === activeId;
        var r = isActive ? 7 : 5;
        var color = isActive ? cssVar('--accent', '#3ddc97') : colorById(p.id);

        // 光晕
        ctx.beginPath();
        ctx.fillStyle = color;
        ctx.globalAlpha = isActive ? 0.26 : 0.16;
        ctx.arc(s.x, s.y, r + 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;

        // 点
        ctx.beginPath();
        ctx.fillStyle = color;
        ctx.arc(s.x, s.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = isActive ? 2 : 1;
        ctx.strokeStyle = isActive ? '#ffffff' : 'rgba(0,0,0,.45)';
        ctx.stroke();

        // 当前组画十字准星（桌面版 CrosshairItem）
        if (isActive) {
          ctx.save();
          ctx.strokeStyle = color;
          ctx.globalAlpha = 0.75;
          ctx.setLineDash([3, 3]);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(s.x - 18, s.y); ctx.lineTo(s.x + 18, s.y);
          ctx.moveTo(s.x, s.y - 18); ctx.lineTo(s.x, s.y + 18);
          ctx.stroke();
          ctx.restore();
        }

        // 标签
        var label = 'ID:' + p.id + ' (' + p.x + ', ' + p.y + ', ' + p.z + ')';
        ctx.font = (isActive ? 'bold ' : '') + '10px ui-monospace, Menlo, monospace';
        var tw = ctx.measureText(label).width;
        var lx = s.x + r + 6;
        var ly = s.y - 9;
        if (lx + tw + 6 > state.w) { lx = s.x - r - 6 - tw; }
        if (ly < 12) { ly = s.y + r + 2; }
        ctx.fillStyle = 'rgba(0,0,0,.55)';
        ctx.fillRect(lx - 3, ly - 1, tw + 6, 14);
        ctx.fillStyle = isActive ? text : text;
        ctx.globalAlpha = isActive ? 1 : 0.82;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillText(label, lx, ly);
        ctx.globalAlpha = 1;
      });
    }

    function drawAxisLabels() {
      var faint = cssVar('--text-faint', '#6c7a8a');
      var axis = opts.axis ? opts.axis() : 'xy';
      var labels = axis === 'zy'
        ? { h: 'Z (→南)', v: 'Y (↑上)' }
        : { h: 'X (→东)', v: 'Y (↑上)' };
      ctx.font = 'bold 10px -apple-system, "Noto Sans SC", sans-serif';
      ctx.fillStyle = faint;
      ctx.textAlign = 'right';
      ctx.textBaseline = 'top';
      ctx.fillText(labels.h, state.w - 6, 4);
      ctx.textAlign = 'left';
      ctx.fillText(labels.v, 6, 4);
      // 缩放比例
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.font = '10px ui-monospace, Menlo, monospace';
      ctx.fillText(Math.round(state.scale * 100) / 100 + ' px/格', 6, state.h - 4);
      if (!state.fit) {
        ctx.textAlign = 'right';
        ctx.fillText('自由视野', state.w - 6, state.h - 4);
      }
    }

    function draw() {
      if (!state.w) { return; }
      ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);
      drawGrid();
      drawPoints();
      drawAxisLabels();
    }

    /* ---------------- 命中 ---------------- */

    function hitTest(sx, sy) {
      var list = points();
      var best = null, bestD = 22 * 22;   // 手指命中半径 22px
      list.forEach(function (p) {
        var a = axisOf(p);
        var s = toScreen(a.h, -a.v);
        var d = (s.x - sx) * (s.x - sx) + (s.y - sy) * (s.y - sy);
        if (d < bestD) { bestD = d; best = p; }
      });
      return best;
    }

    function localPos(ev) {
      var rect = canvas.getBoundingClientRect();
      return { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    }

    /* ---------------- 拖动 ---------------- */

    // 记录抓起瞬间的世界坐标。之后每一帧都用「起点 + 总位移」计算，
    // 不能拿已经改过的坐标再加位移，否则点的位移会逐帧累加、直接飞出画布。
    function makeGrab(point, screenPos) {
      var a = axisOf(point);
      return {
        point: point,
        originH: a.h,
        originV: -a.v,   // 屏幕纵轴向下为正，与 toScreen 一致
        start: { x: screenPos.x, y: screenPos.y },
        moved: false
      };
    }

    function applyGrab(screenPos, threshold) {
      var g = grabbed;
      if (!g) { return; }
      var dx = screenPos.x - g.start.x;
      var dy = screenPos.y - g.start.y;
      if (!g.moved && (Math.abs(dx) > threshold || Math.abs(dy) > threshold)) {
        g.moved = true;
      }
      if (!g.moved) { return; }
      var axis = opts.axis ? opts.axis() : 'xy';
      var nh = Math.round(g.originH + dx / state.scale);
      var nv = Math.round(g.originV + dy / state.scale);
      var worldY = -nv;
      var p = g.point;
      if (axis === 'zy') { p.z = nh; p.y = worldY; } else { p.x = nh; p.y = worldY; }
      state.fit = false;
      if (opts.onMove) { opts.onMove(p.id, p.x, p.y, p.z); }
      draw();
    }

    /* ---------------- 手势 ---------------- */

    function touchDistance(t1, t2) {
      var dx = t1.clientX - t2.clientX;
      var dy = t1.clientY - t2.clientY;
      return Math.sqrt(dx * dx + dy * dy);
    }

    function touchCenter(t1, t2) {
      var rect = canvas.getBoundingClientRect();
      return {
        x: (t1.clientX + t2.clientX) / 2 - rect.left,
        y: (t1.clientY + t2.clientY) / 2 - rect.top
      };
    }

    canvas.addEventListener('touchstart', function (ev) {
      if (ev.touches.length === 2) {
        pinch = {
          dist: touchDistance(ev.touches[0], ev.touches[1]),
          center: touchCenter(ev.touches[0], ev.touches[1])
        };
        drag = null;
        grabbed = null;
        ev.preventDefault();
        return;
      }
      if (ev.touches.length !== 1) { return; }
      var pos = localPos(ev.touches[0]);
      var hit = hitTest(pos.x, pos.y);
      if (hit) {
        grabbed = makeGrab(hit, pos);
        ev.preventDefault();
        return;
      }
      drag = { last: pos, moved: false };
    }, { passive: false });

    canvas.addEventListener('touchmove', function (ev) {
      if (pinch && ev.touches.length === 2) {
        var dist = touchDistance(ev.touches[0], ev.touches[1]);
        var center = touchCenter(ev.touches[0], ev.touches[1]);
        if (pinch.dist > 0) {
          // 边捏合边跟随中心点平移
          state.panX += (pinch.center.x - center.x) / state.scale;
          state.panY += (pinch.center.y - center.y) / state.scale;
          zoomAt(center.x, center.y, dist / pinch.dist);
        }
        pinch.dist = dist;
        pinch.center = center;
        ev.preventDefault();
        return;
      }
      if (grabbed && ev.touches.length === 1) {
        applyGrab(localPos(ev.touches[0]), 3);
        ev.preventDefault();
        return;
      }
      if (drag && ev.touches.length === 1) {
        var lp = localPos(ev.touches[0]);
        state.panX -= (lp.x - drag.last.x) / state.scale;
        state.panY -= (lp.y - drag.last.y) / state.scale;
        if (Math.abs(lp.x - drag.last.x) > 2 || Math.abs(lp.y - drag.last.y) > 2) {
          drag.moved = true;
          state.fit = false;
        }
        drag.last = lp;
        draw();
        ev.preventDefault();
      }
    }, { passive: false });

    function endTouch(ev) {
      if (ev.touches.length === 0) {
        pinch = null;
        drag = null;
        var tapped = grabbed;
        grabbed = null;
        if (tapped) { finishGrab(tapped); }
      } else if (ev.touches.length === 1) {
        pinch = null;
        grabbed = null;
        var pos = localPos(ev.touches[0]);
        drag = { last: pos, moved: false };
      }
    }
    canvas.addEventListener('touchend', endTouch);
    canvas.addEventListener('touchcancel', endTouch);

    // 鼠标：滚轮缩放 + 拖动平移（桌面 / 调试用）
    canvas.addEventListener('wheel', function (ev) {
      ev.preventDefault();
      var pos = localPos(ev);
      zoomAt(pos.x, pos.y, ev.deltaY < 0 ? 1.12 : 1 / 1.12);
    }, { passive: false });

    canvas.addEventListener('mousedown', function (ev) {
      var pos = localPos(ev);
      var hit = hitTest(pos.x, pos.y);
      if (hit) {
        grabbed = makeGrab(hit, pos);
        return;
      }
      drag = { last: pos, moved: false };
    });
    global.addEventListener('mousemove', function (ev) {
      if (grabbed) {
        applyGrab(localPos(ev), 2);
        return;
      }
      if (drag) {
        var lp = localPos(ev);
        state.panX -= (lp.x - drag.last.x) / state.scale;
        state.panY -= (lp.y - drag.last.y) / state.scale;
        drag.last = lp;
        state.fit = false;
        draw();
      }
    });
    global.addEventListener('mouseup', function () {
      draggedEnd();
    });
    // 抬起手指：拖动过就提交坐标，只是点一下就通知选中
    function finishGrab(g) {
      if (!g) { return; }
      if (g.moved) {
        if (opts.onCommit) { opts.onCommit(g.point.id); }
      } else if (opts.onSelect) {
        opts.onSelect(g.point.id);
      }
    }

    function draggedEnd() {
      var g = grabbed;
      grabbed = null;
      drag = null;
      finishGrab(g);
    }

    return {
      canvas: canvas,
      draw: draw,
      resize: resize,
      fitAll: fitAll,
      zoomBy: zoomBy,
      zoomAt: zoomAt,
      centerOnActive: centerOnActive,
      reset: function () { state.scale = 1.2; state.panX = 0; state.panY = 0; state.fit = true; draw(); },
      colorById: colorById
    };
  }

  global.NBSCoordMap = { create: create, colorById: colorById };

})(window);
