/* ==========================================================================
   page-utilities.js —— 实用工具页
   ------------
   对齐桌面版 utilities_interface.py：音量 ↔ 可听距离双向计算器 + 参考表。
   拟合公式见 core.js 的 volumeToDistance / distanceToVolume。
   ========================================================================== */
(function (global) {
  'use strict';

  var C = global.NBSCore;
  var $ = C.$, el = C.el, toInt = C.toInt;

  /* 桌面版参考数据（tools/fit_volume_distance.py 拟合用的原始采样） */
  var REFERENCE = [
    [100, 0], [90, 14], [80, 22], [70, 28], [60, 32],
    [50, 38], [40, 40], [30, 42], [20, 44], [10, 46]
  ];

  var syncing = false;

  function init() {
    var volInput = $('#input-vol');
    var distInput = $('#input-dist');
    if (volInput) {
      volInput.addEventListener('input', function () {
        if (syncing) { return; }
        syncing = true;
        var v = clamp(toInt(volInput.value, 100), 0, 100);
        distInput.value = String(Math.round(C.volumeToDistance(v)));
        syncing = false;
      });
    }
    if (distInput) {
      distInput.addEventListener('input', function () {
        if (syncing) { return; }
        syncing = true;
        var d = clamp(toInt(distInput.value, 0), 0, 64);
        volInput.value = String(Math.round(C.distanceToVolume(d)));
        syncing = false;
      });
    }
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function renderTable() {
    var tbody = $('#vol-tbody');
    if (!tbody) { return; }
    tbody.innerHTML = '';
    REFERENCE.forEach(function (pair) {
      var tr = el('tr');
      tr.appendChild(el('td', 'cell-num', String(pair[0]) + ' %'));
      tr.appendChild(el('td', 'cell-num', String(pair[1]) + ' 格'));
      tbody.appendChild(tr);
    });
    // 补一行当前换算结果，便于对照
    var vol = toInt($('#input-vol').value, 100);
    var dist = Math.round(C.volumeToDistance(vol));
    var tr = el('tr', 'is-current');
    tr.appendChild(el('td', 'cell-num', String(vol) + ' %（当前）'));
    tr.appendChild(el('td', 'cell-num', String(dist) + ' 格'));
    tbody.appendChild(tr);
  }

  C.registerPage('utilities', {
    onReady: renderTable,
    onShow: function () {
      renderTable();
      // 显示当前换算
      var vol = toInt($('#input-vol').value, 100);
      $('#input-dist').value = String(Math.round(C.volumeToDistance(vol)));
    }
  });

  init();

})(window);
