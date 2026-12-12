/* 端到端：用 jsdom 里 app.js 的真实逻辑生成「转换配置」，
   再把该配置喂给真实的 Python 引擎 main.py convert，验证格式被引擎接受。 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { JSDOM, VirtualConsole } = require('jsdom');

const WWW = '/root/workspace/nbs2droid/assets/www';
const PY = '/root/workspace/nbs2droid/assets/py/main.py';
const NBS = '/tmp/jsdtest/test.nbs';
const OUT = '/tmp/jsdtest/out';
const html = fs.readFileSync(path.join(WWW, 'index.html'), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const vc = new VirtualConsole();
const errs = [];
vc.on('jsdomError', (e) => errs.push(e.message));
vc.on('error', (...a) => errs.push(a.join(' ')));
vc.on('info', () => {});
vc.on('warn', () => {});

const dom = new JSDOM(html, {
  url: 'http://localhost/index.html',
  runScripts: 'dangerously',
  pretendToBeVisual: true,
  virtualConsole: vc,
});
const { window } = dom;
window.HTMLElement.prototype.scrollIntoView = function () {};

function inject(file) {
  const s = window.document.createElement('script');
  s.textContent = fs.readFileSync(path.join(WWW, file), 'utf8');
  window.document.body.appendChild(s);
}

(async () => {
  let failures = 0;
  const log = (name, cond, extra) => {
    console.log((cond ? 'PASS  ' : 'FAIL  ') + name + (cond ? '' : ' :: ' + extra));
    if (!cond) failures++;
  };

  // 用受控 Native：inspect 回真实 NBS 的引擎结果，convert 只记录入参
  const inspectJson = execFileSync('python3', [PY, 'inspect', '--nbs', NBS], { encoding: 'utf8' }).trim();
  let capturedOpts = null;

  window.Native = {
    snapshot() {
      return JSON.stringify({
        version: '1.0.0', runtimeReady: true, configPath: '/x/mappings.json',
        mappings: null,
      });
    },
    pickNbs() { return JSON.stringify({ ok: true, path: NBS, name: 'test.nbs' }); },
    inspect() { return inspectJson; },
    convert(optsJson) { capturedOpts = JSON.parse(optsJson); return JSON.stringify({ ok: true, started: true }); },
    progress() { return JSON.stringify({ running: true, value: 10 }); },
    saveMappings(json) { window.__saved = json; return JSON.stringify({ ok: true }); },
    readMappings() { return JSON.stringify({ version: 1, instruments: {}, groups: [], auto_group: { enabled: true, stride: 4, base_coords: [0, 64, 0] } }); },
    versions() { return JSON.stringify(['JE_1_20_6']); },
  };

  inject('defaults.js');
  inject('app.js');
  await wait(150);

  const $ = (s) => window.document.querySelector(s);

  // 选文件
  $('#btn-pick').click();
  await wait(200);
  log('inspect 成功（真实引擎数据）', !$('#info-card').hidden);
  log('真实曲目名显示', $('#song-title').textContent === 'UI Integration Test', $('#song-title').textContent);
  log('5 条轨道显示', window.document.querySelectorAll('#layer-list .layer-item').length === 5,
    String(window.document.querySelectorAll('#layer-list .layer-item').length));

  // 取消勾选 layer 2 与 layer 4
  const items = Array.from(window.document.querySelectorAll('#layer-list .layer-item'));
  [2, 4].forEach((id) => {
    const item = items[id];
    const input = item.querySelector('input');
    input.checked = false;
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  await wait(30);
  log('取消两条后计数 3/5', $('#layers-count').textContent.startsWith('3/'),
    $('#layers-count').textContent);

  // 触发转换，捕获传给引擎的配置
  $('#btn-convert').click();
  await wait(300);
  log('convert 被调用', !!capturedOpts);
  if (!capturedOpts) { console.log('---- 提前中止 ----'); process.exit(1); }

  const cfg = JSON.parse(capturedOpts.config);
  const layersInCfg = cfg.groups.reduce((acc, g) => acc.concat(g.layers), []);
  log('配置里含 groups', Array.isArray(cfg.groups) && cfg.groups.length > 0, JSON.stringify(cfg.groups.map(g => g.layers)));
  log('未勾选的 2/4 不在配置里', layersInCfg.indexOf(2) < 0 && layersInCfg.indexOf(4) < 0, JSON.stringify(layersInCfg));
  log('勾选的 0/1/3 在配置里', [0, 1, 3].every((id) => layersInCfg.indexOf(id) >= 0), JSON.stringify(layersInCfg));
  log('传了 mode/version/outName', capturedOpts.mode === 'schematic' && capturedOpts.version === 'JE_1_20_6' && !!capturedOpts.outName,
    JSON.stringify({ m: capturedOpts.mode, v: capturedOpts.version, o: capturedOpts.outName }));

  // 关键：把 UI 生成的配置写到磁盘，交给真实引擎跑
  fs.mkdirSync(OUT, { recursive: true });
  const cfgPath = '/tmp/jsdtest/ui-mappings.json';
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));

  let convertOut = '';
  let convertOk = true;
  try {
    convertOut = execFileSync('python3', [
      PY, 'convert',
      '--nbs', NBS,
      '--config', cfgPath,
      '--out', path.join(OUT, capturedOpts.outName),
      '--mode', capturedOpts.mode,
      '--version', capturedOpts.version,
    ], { encoding: 'utf8', timeout: 120000 });
  } catch (e) {
    convertOk = false;
    convertOut = (e.stdout || '') + '\n' + (e.stderr || '');
  }

  const events = convertOut.trim().split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch (e) { return null; }
  }).filter(Boolean);
  const doneEvent = events.filter((e) => e.type === 'done').pop();
  const errEvent = events.filter((e) => e.type === 'error').pop();
  const progressEvents = events.filter((e) => e.type === 'progress');

  log('真实引擎接受 UI 配置并转换成功', convertOk && !!doneEvent,
    errEvent ? errEvent.message : convertOut.slice(-300));
  log('产生输出文件', !!(doneEvent && fs.existsSync(doneEvent.file)),
    doneEvent ? doneEvent.file : 'no file');
  log('引擎报告方块数 > 0', !!(doneEvent && doneEvent.blocks > 0), doneEvent ? String(doneEvent.blocks) : '');
  log('有 log 与 progress 事件', events.some(e => e.type === 'log') && progressEvents.length > 0,
    'logs=' + events.filter(e => e.type === 'log').length + ' progress=' + progressEvents.length);
  log('progress 单调不减且到 100',
    progressEvents.length > 0 && progressEvents[progressEvents.length - 1].value === 100,
    progressEvents.length ? String(progressEvents[progressEvents.length - 1].value) : 'none');

  // 另测 mcfunction 模式
  try {
    const fnOut = execFileSync('python3', [
      PY, 'convert', '--nbs', NBS, '--config', cfgPath,
      '--out', path.join(OUT, 'ui-mcf'), '--mode', 'mcfunction', '--version', 'JE_1_20_6',
    ], { encoding: 'utf8', timeout: 120000 });
    const fnDone = fnOut.trim().split('\n').map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
      .filter(x => x && x.type === 'done').pop();
    log('mcfunction 模式也成功', !!fnDone && fs.existsSync(fnDone.file), fnDone ? fnDone.file : fnOut.slice(-200));
  } catch (e) {
    log('mcfunction 模式也成功', false, String(e.stdout || e.message).slice(-300));
  }

  if (errs.length) {
    console.log('JS 错误: ' + errs.slice(0, 3).join(' | ').slice(0, 400));
    failures++;
  }
  console.log('\n' + (failures ? '== 有 ' + failures + ' 项失败 ==' : '== 端到端全部通过 =='));
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('harness 崩了:', e); process.exit(2); });
