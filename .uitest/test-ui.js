/* jsdom 冒烟测试：加载 index.html，驱动点击流程，抓 JS 错误/未处理 Promise */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const WWW = '/root/workspace/nbs2droid/assets/www';
const html = fs.readFileSync(path.join(WWW, 'index.html'), 'utf8');

const errors = [];
const logs = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push('jsdomError: ' + (e.stack || e.message)));
vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));
vc.on('warn', (...a) => logs.push('warn: ' + a.join(' ')));
vc.on('info', (...a) => logs.push('info: ' + a.join(' ')));

const dom = new JSDOM(html, {
  url: 'http://localhost/index.html',
  runScripts: 'dangerously',
  resources: undefined,
  pretendToBeVisual: true,
  virtualConsole: vc,
});

const { window } = dom;

// jsdom 不实现 scrollIntoView / matchMedia
window.HTMLElement.prototype.scrollIntoView = function () {};
window.Promise = window.Promise;

function loadScript(file) {
  const code = fs.readFileSync(path.join(WWW, file), 'utf8');
  const s = window.document.createElement('script');
  s.textContent = code;
  window.document.body.appendChild(s);
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // index.html 里的 <script src> 不会被加载（resources undefined），手动按顺序注入
  loadScript('defaults.js');
  loadScript('mock.js');
  loadScript('app.js');

  await wait(150);

  const $ = (s) => window.document.querySelector(s);
  const $$ = (s) => Array.from(window.document.querySelectorAll(s));
  const ok = [];
  const fail = [];
  function check(name, cond, extra) {
    (cond ? ok : fail).push(name + (cond || !extra ? '' : ' :: ' + extra));
  }

  // 1. 初始化
  check('status chip 有文本', ($('#status-text') || {}).textContent.trim().length > 0, $('#status-text').textContent);
  check('mock banner 可见', !$('#bridge-banner').hidden);
  check('版本下拉已填', $('#version-select').options.length > 20, String($('#version-select').options.length));
  check('默认选中 JE_1_20_6', $('#version-select').value === 'JE_1_20_6', $('#version-select').value);

  // 2. 乐器映射渲染
  const instrRows = $$('#instr-list .instr-row');
  check('乐器行渲染 20 条', instrRows.length >= 20, String(instrRows.length));
  check('乐器下拉有 harp', Array.from(instrRows[0].querySelectorAll('select option')).some(o => o.value === 'harp'));

  // 3. 默认分组空状态
  check('空分组提示可见', !$('#group-empty').hidden);

  // 4. 点选择文件
  $('#btn-pick').click();
  await wait(200);
  check('文件名已显示', !$('#file-line').hidden, 'hidden=' + $('#file-line').hidden);
  check('曲目卡片可见', !$('#info-card').hidden);
  check('曲名正确', $('#song-title').textContent.includes('反乌托邦'), $('#song-title').textContent);
  const chips = $$('#info-chips .chip');
  check('信息 chips 6 个', chips.length === 6, String(chips.length));
  const bars = $$('#instrument-dist .bar-row');
  check('乐器条形图渲染', bars.length === 9, String(bars.length));

  const layerItems = $$('#layer-list .layer-item');
  check('轨道列表 8 条', layerItems.length === 8, String(layerItems.length));
  check('轨道默认全选', $$('#layer-list input:checked').length === 8, String($$('#layer-list input:checked').length));
  check('转换按钮可用', !$('#btn-convert').disabled);
  check('输出名自动填充', $('#out-name').value.length > 0, $('#out-name').value);

  // 5. 取消勾选一条轨道
  const firstCheck = $('#layer-list .layer-item input');
  firstCheck.checked = false;
  firstCheck.dispatchEvent(new window.Event('change', { bubbles: true }));
  await wait(20);
  check('取消勾选后计数 7/8', $('#layers-count').textContent.startsWith('7/'), $('#layers-count').textContent);

  // 6. 切换 tab
  $$('.tab')[1].click();
  await wait(20);
  check('映射页可见', !$('#page-mapping').hidden);
  check('转换页隐藏', $('#page-convert').hidden);

  // 7. 自动分组
  $('#btn-auto-group').click();
  await wait(50);
  const groupCards = $$('#group-list .group-card');
  check('自动分组生成 8 组', groupCards.length === 8, String(groupCards.length));
  check('空提示隐藏', $('#group-empty').hidden);
  check('分组脏标记', $('#cfg-dirty').textContent.includes('未保存'), $('#cfg-dirty').textContent);

  // 8. 添加/复制组
  $('#btn-add-group').click();
  await wait(20);
  check('添加组后 9 组', $$('#group-list .group-card').length === 9, String($$('#group-list .group-card').length));
  $$('#group-list .group-card')[0].querySelector('[data-act="copy-group"]').click();
  await wait(20);
  check('复制组后 10 组', $$('#group-list .group-card').length === 10, String($$('#group-list .group-card').length));

  // 9. 改底座方块快捷选择
  const pickBtn = $$('#instr-list .instr-row')[0].querySelector('[data-act="pick-block"]');
  pickBtn.click();
  await wait(20);
  check('方块面板打开', !$('#sheet').hidden);
  const blockOpts = $$('#sheet .block-opt');
  check('方块预设 ≥ 15', blockOpts.length >= 15, String(blockOpts.length));
  blockOpts[10].click();
  await wait(20);
  check('方块面板关闭', $('#sheet').hidden);
  check('方块已改成 iron_block',
    $$('#instr-list .instr-row')[0].querySelector('[data-role="block"]').value.includes('iron_block'),
    $$('#instr-list .instr-row')[0].querySelector('[data-role="block"]').value);

  // 10. 保存配置
  $('#btn-save-cfg').click();
  await wait(100);
  check('保存后标记已保存', $('#cfg-dirty').textContent.includes('已保存'), $('#cfg-dirty').textContent);
  check('toast 出现', $$('#toast-wrap .toast').length > 0);

  // 11. 回到转换页开始转换
  $$('.tab')[0].click();
  await wait(20);
  // 先把自动分组覆盖确认处理掉：mock 里 groups 已存在，但 startConvert 不会再问
  $('#btn-convert').click();
  await wait(300);
  check('进度卡可见', !$('#progress-card').hidden);
  const pct1 = parseInt($('#progress-pct').textContent, 10);
  await wait(1200);
  const pct2 = parseInt($('#progress-pct').textContent, 10);
  check('进度在推进', pct2 > pct1, pct1 + '% -> ' + pct2 + '%');
  check('日志有内容', $('#log').textContent.length > 0, $('#log').textContent.slice(0, 80));

  // 等转换完成（22 * 150ms ≈ 3.3s）
  await wait(3600);
  check('结果卡可见', !$('#result-card').hidden);
  check('进度 100%', $('#progress-pct').textContent === '100%', $('#progress-pct').textContent);
  check('转换按钮恢复可用', !$('#btn-convert').disabled);
  const resultText = $('#result-grid').textContent;
  check('结果含文件名', resultText.includes('.schem'), resultText.slice(0, 100));
  check('结果含方块数', /方块数/.test(resultText));
  check('轮询已停', window.__lastPollCheck === undefined);

  // 12. 关于页
  $$('.tab')[2].click();
  await wait(20);
  check('关于页可见', !$('#page-about').hidden);
  check('关于页含仓库链接', $('#page-about').innerHTML.includes('sensen1234'));

  // 13. 切模式
  $$('.tab')[0].click();
  $$('#mode-seg .seg')[1].click();
  await wait(20);
  check('模式切换 mcfunction', $$('#mode-seg .seg')[1].classList.contains('is-active'));

  // 14. 恢复默认（确认框）
  $$('.tab')[1].click();
  $('#btn-reset-cfg').click();
  await wait(30);
  check('确认框打开', !$('#modal').hidden);
  $('#modal-ok').click();
  await wait(50);
  check('恢复默认后分组清空', $$('#group-list .group-card').length === 0, String($$('#group-list .group-card').length));

  // 15. 坐标负数
  const autoX = $('#auto-coords [data-role="auto-x"]');
  autoX.value = '-128';
  autoX.dispatchEvent(new window.Event('input', { bubbles: true }));
  await wait(10);
  $$('#auto-coords [data-act="auto-sign"]')[0].click();
  await wait(10);
  check('± 切换负数→正数', $('#auto-coords [data-role="auto-x"]').value === '128', $('#auto-coords [data-role="auto-x"]').value);

  // 报告
  console.log('\n=== PASS (' + ok.length + ') ===');
  ok.forEach(n => console.log('  ✓ ' + n));
  if (fail.length) {
    console.log('\n=== FAIL (' + fail.length + ') ===');
    fail.forEach(n => console.log('  ✗ ' + n));
  }
  // 过滤 mock 的 console.info 噪音
  const realErrors = errors.filter(e => !/Not implemented/.test(e));
  if (realErrors.length) {
    console.log('\n=== JS ERRORS (' + realErrors.length + ') ===');
    realErrors.slice(0, 20).forEach(e => console.log('  ! ' + e.slice(0, 600)));
  } else {
    console.log('\n无 JS 错误');
  }
  const infoLines = logs.filter(l => l.startsWith('info:'));
  console.log('\nconsole.info: ' + infoLines.length + ' 条（含 mock 提示）');
  dom.window.close();
  process.exit(fail.length || realErrors.length ? 1 : 0);
})().catch(e => {
  console.error('harness 崩了:', e);
  process.exit(2);
});
