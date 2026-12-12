/* jsdom 边界/错误路径测试：
   A. 完全没有 window.Native（连 mock 也没有）→ 不白屏、不报错
   B. inspect 返回 error → toast 提示、不崩
   C. convert 返回 error / progress 报错 → 结果卡不出现、按钮恢复
   D. 坏 JSON / 空返回 → 兜底不崩
*/
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const WWW = '/root/workspace/nbs2droid/assets/www';
const html = fs.readFileSync(path.join(WWW, 'index.html'), 'utf8');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeDom() {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', (e) => errors.push('jsdomError: ' + (e.stack || e.message)));
  vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));
  vc.on('warn', () => {});
  vc.on('info', () => {});
  const dom = new JSDOM(html, {
    url: 'http://localhost/index.html',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole: vc,
  });
  dom.window.HTMLElement.prototype.scrollIntoView = function () {};
  return { dom, window: dom.window, errors };
}

function inject(window, file) {
  const code = fs.readFileSync(path.join(WWW, file), 'utf8');
  const s = window.document.createElement('script');
  s.textContent = code;
  window.document.body.appendChild(s);
}

(async () => {
  let failures = 0;
  const report = [];

  // ---------------- A. 无 Native ----------------
  {
    const { window, errors } = makeDom();
    inject(window, 'defaults.js');
    // 故意不注入 mock.js
    inject(window, 'app.js');
    await wait(120);
    const $ = (s) => window.document.querySelector(s);
    const checks = [
      ['无 Native 时状态点显示无原生桥', $('#status-text').textContent.includes('无原生桥'), $('#status-text').textContent],
      ['无 Native 时显示横幅', !$('#bridge-banner').hidden],
      ['无 Native 时映射页仍渲染', window.document.querySelectorAll('#instr-list .instr-row').length >= 20,
        String(window.document.querySelectorAll('#instr-list .instr-row').length)],
      ['无 Native 时版本下拉有兜底项', $('#version-select').options.length > 20, String($('#version-select').options.length)],
      ['无 Native 时点选择文件弹错误不崩', true, ''],
    ];
    $('#btn-pick').click();
    await wait(120);
    checks[4][1] = window.document.querySelectorAll('#toast-wrap .toast').length > 0;
    checks.forEach(([name, cond, extra]) => {
      report.push((cond ? 'PASS  ' : 'FAIL  ') + name + (cond ? '' : ' :: ' + extra));
      if (!cond) failures++;
    });
    const real = errors.filter(e => !/Not implemented/.test(e));
    if (real.length) { failures++; report.push('FAIL  A 段 JS 错误: ' + real[0].slice(0, 300)); }
    window.close();
  }

  // ---------------- B/C/D. 错误路径 ----------------
  {
    const { window, errors } = makeDom();
    const $ = (s) => window.document.querySelector(s);
    let convertBehavior = 'error';
    let progressBehavior = 'error';

    // 手写一个受控的 Native
    window.Native = {
      snapshot() { return JSON.stringify({ version: '9.9.9', runtimeReady: true, configPath: '/x/mappings.json', mappings: null }); },
      pickNbs() { return JSON.stringify({ ok: true, path: '/x/a.nbs', name: 'a.nbs' }); },
      inspect() { return JSON.stringify({ ok: false, error: '读取 NBS 失败: 文件损坏' }); },
      convert() {
        if (convertBehavior === 'error') return JSON.stringify({ ok: false, error: '位置冲突! 轨道 3 与轨道 5' });
        if (convertBehavior === 'badjson') return '这不是 JSON';
        if (convertBehavior === 'empty') return null;
        return JSON.stringify({ ok: true, started: true });
      },
      progress() {
        if (progressBehavior === 'error') return JSON.stringify({ running: false, error: '引擎崩溃了' });
        return JSON.stringify({ running: true, value: 50, message: '处理轨道组 1' });
      },
      saveMappings() { return JSON.stringify({ ok: true }); },
      readMappings() { return JSON.stringify({ version: 1, instruments: { '5': { sound: 'guitar', block: 'wool', label: '' } }, groups: [], auto_group: { enabled: true, stride: 4, base_coords: [0, 64, 0] } }); },
      versions() { return JSON.stringify(['JE_1_20_6', 'JE_1_19_4']); },
    };

    inject(window, 'defaults.js');
    inject(window, 'app.js'); // 不注入 mock.js，用上面的受控 Native
    await wait(150);

    function push(name, cond, extra) {
      report.push((cond ? 'PASS  ' : 'FAIL  ') + name + (cond ? '' : ' :: ' + extra));
      if (!cond) failures++;
    }

    push('真实桥时状态点就绪', $('#status-text').textContent.includes('就绪'), $('#status-text').textContent);
    push('versions() 只两项', $('#version-select').options.length === 2, String($('#version-select').options.length));
    push('readMappings 补齐后仍有 20 条乐器', window.document.querySelectorAll('#instr-list .instr-row').length >= 20,
      String(window.document.querySelectorAll('#instr-list .instr-row').length));
    // block 少了 minecraft: 前缀 → 应被归一化
    const blockInput = window.document.querySelector('#instr-list .instr-row[data-instr="5"] [data-role="block"]');
    push('方块前缀自动补 minecraft:', blockInput && blockInput.value === 'minecraft:wool', blockInput && blockInput.value);

    // B. inspect 失败
    $('#btn-pick').click();
    await wait(200);
    push('inspect 失败后有错误 toast', window.document.querySelectorAll('#toast-wrap .toast.is-err').length > 0,
      String(window.document.querySelectorAll('#toast-wrap .toast.is-err').length));
    push('inspect 失败后曲目卡不显示', $('#info-card').hidden);
    push('inspect 失败后转换按钮禁用', $('#btn-convert').disabled);

    // 让 inspect 成功一次，进入 convert 错误路径
    window.Native.inspect = () => JSON.stringify({
      ok: true, name: 'T', author: '', tempo: 8, length: 64, notes: 10, layers: 2,
      layer_info: [{ id: 0, name: 'A', notes: 6, instruments: [0] }, { id: 1, name: 'B', notes: 4, instruments: [5] }],
      instruments: [{ id: 0, name: 'harp', count: 6 }, { id: 5, name: 'guitar', count: 4 }],
      key_range: [33, 57], pan_range: [0, 0], has_custom_instruments: false,
    });
    $('#btn-pick').click();
    await wait(200);
    push('inspect 成功后转换按钮可用', !$('#btn-convert').disabled);

    // C1. convert 返回 ok:false
    $('#btn-convert').click();
    await wait(300);
    const errToasts = window.document.querySelectorAll('#toast-wrap .toast.is-err').length;
    push('convert ok:false 有错误 toast', errToasts > 0, String(errToasts));
    push('convert 失败后按钮恢复可用', !$('#btn-convert').disabled);
    push('convert 失败后进度显示失败', $('#progress-label').textContent.includes('失败'), $('#progress-label').textContent);

    // C2. convert 返回非 JSON
    convertBehavior = 'badjson';
    $('#btn-convert').click();
    await wait(300);
    push('convert 返回坏 JSON 不崩且有提示',
      window.document.querySelectorAll('#toast-wrap .toast.is-err').length > 0);

    // C3. convert 返回 null
    convertBehavior = 'empty';
    $('#btn-convert').click();
    await wait(300);
    push('convert 返回 null 不崩', !$('#btn-convert').disabled);

    // C4. convert 启动成功但 progress 报错
    convertBehavior = 'ok';
    progressBehavior = 'error';
    $('#btn-convert').click();
    await wait(900);
    push('progress 报错后停止且按钮恢复', !$('#btn-convert').disabled);
    push('progress 报错写进日志', $('#log').textContent.includes('错误'), $('#log').textContent.slice(-80));

    const real = errors.filter(e => !/Not implemented/.test(e));
    if (real.length) { failures++; report.push('FAIL  B/C 段 JS 错误: ' + real.slice(0, 3).map(e => e.slice(0, 200)).join(' | ')); }
    window.close();
  }

  console.log(report.join('\n'));
  console.log('\n' + (failures ? '== 有 ' + failures + ' 项失败 ==' : '== 全部通过 =='));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('harness 崩了:', e); process.exit(2); });
