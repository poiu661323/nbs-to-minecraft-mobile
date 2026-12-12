const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const WWW='/root/workspace/nbs2droid/assets/www';
const html=fs.readFileSync(path.join(WWW,'index.html'),'utf8');
const vc=new VirtualConsole(); vc.on('info',()=>{}); vc.on('warn',()=>{}); vc.on('jsdomError',e=>console.log('JSERR',e.message));
const dom=new JSDOM(html,{url:'http://localhost/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc});
const w=dom.window; w.HTMLElement.prototype.scrollIntoView=function(){};
function inject(f){const s=w.document.createElement('script');s.textContent=fs.readFileSync(path.join(WWW,f),'utf8');w.document.body.appendChild(s);}
inject('defaults.js');inject('mock.js');inject('app.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await wait(150);
  const d=w.document, $=s=>d.querySelector(s), $$=s=>Array.from(d.querySelectorAll(s));
  let fail=0; const chk=(n,c,e)=>{console.log((c?'PASS  ':'FAIL  ')+n+(c?'':' :: '+e));if(!c)fail++;};

  // 选文件
  $('#btn-pick').click(); await wait(250);

  // 模式提示初始渲染
  chk('模式提示已渲染', $('#mode-note').textContent.length>10, $('#mode-note').textContent.slice(0,30));

  // 全选 / 清空
  $('#btn-none-layers').click(); await wait(30);
  chk('清空后 0/8', $('#layers-count').textContent.startsWith('0/'), $('#layers-count').textContent);
  chk('清空后转换按钮禁用', $('#btn-convert').disabled);
  chk('清空后提示改文案', $('#action-note').textContent.includes('至少'), $('#action-note').textContent);
  chk('清空后 checkbox 视觉同步', $$('#layer-list .check.is-checked').length===0, String($$('#layer-list .check.is-checked').length));

  $('#btn-all-layers').click(); await wait(30);
  chk('全选后 8/8', $('#layers-count').textContent.startsWith('8/'), $('#layers-count').textContent);
  chk('全选后转换按钮可用', !$('#btn-convert').disabled);
  chk('全选后 checkbox 视觉同步', $$('#layer-list .check.is-checked').length===8, String($$('#layer-list .check.is-checked').length));

  // 输出文件名编辑
  $('#out-name').value = '我的曲子/测试';
  $('#out-name').dispatchEvent(new w.Event('input',{bubbles:true}));
  await wait(20);

  // 切到映射页，建一个只含 layer 0 的手动分组，制造「有勾选轨道未覆盖」
  $$('.tab')[1].click(); await wait(30);
  $('#btn-add-group').click(); await wait(30);
  const card = $$('#group-list .group-card')[0];
  card.querySelector('[data-act="toggle-layer"]').click(); await wait(30);
  chk('分组 chip 点亮', card.querySelectorAll('.layer-tog.is-on').length===1, String(card.querySelectorAll('.layer-tog.is-on').length));
  chk('分组 meta 显示 1 条轨道', card.querySelector('[data-role="meta"]').textContent.includes('1'), card.querySelector('[data-role="meta"]').textContent);

  // 回转换页，应有「N 条未覆盖」提示
  $$('.tab')[0].click(); await wait(30);
  const note = $('#action-note').textContent;
  chk('提示未覆盖的轨道', note.includes('不在任何分组'), note);

  // 真正转换：应只转换 layer 0（配置被裁到分组内）
  $('#btn-convert').click(); await wait(500);
  chk('转换启动（进度卡出现）', !$('#progress-card').hidden);
  await wait(4000);
  chk('转换完成', !$('#result-card').hidden, $('#progress-pct').textContent);
  // 输出名清洗：斜杠应被替换
  const resTxt = $('#result-grid').textContent;
  chk('输出名里的斜杠被清洗', !/[\\/]/.test(resTxt.split('完整路径')[0]), resTxt.slice(0,120));

  // mcfunction 结果提示
  $$('#mode-seg .seg')[1].click(); await wait(20);
  $('#btn-convert').click(); await wait(4200);
  chk('mcfunction 结果提示正确', $('#result-hint').textContent.includes('data/'), $('#result-hint').textContent.slice(0,50));

  console.log('\n'+(fail?('== '+fail+' 项失败 =='):'== 交互流程全部通过 =='));
  process.exit(fail?1:0);
})();
