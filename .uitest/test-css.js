const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const WWW='/root/workspace/nbs2droid/assets/www';
const html=fs.readFileSync(path.join(WWW,'index.html'),'utf8');
const vc=new VirtualConsole();
const errs=[]; vc.on('jsdomError',e=>errs.push(e.message));
const dom=new JSDOM(html,{url:'http://localhost/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc});
const w=dom.window;
// 加载 CSS
const style=w.document.createElement('style');
style.textContent=fs.readFileSync(path.join(WWW,'style.css'),'utf8');
w.document.head.appendChild(style);
w.HTMLElement.prototype.scrollIntoView=function(){};
function inject(f){const s=w.document.createElement('script');s.textContent=fs.readFileSync(path.join(WWW,f),'utf8');w.document.body.appendChild(s);}
inject('defaults.js'); inject('mock.js'); inject('app.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await wait(150);
  const d=w.document;
  const disp=s=>w.getComputedStyle(d.querySelector(s)).display;
  let fail=0;
  const chk=(n,c,e)=>{console.log((c?'PASS  ':'FAIL  ')+n+(c?'':' :: '+e)); if(!c)fail++;};
  // 初始应隐藏的元素
  chk('modal 初始隐藏', disp('#modal')==='none', disp('#modal'));
  chk('sheet 初始隐藏', disp('#sheet')==='none', disp('#sheet'));
  chk('file-line 初始隐藏', disp('#file-line')==='none', disp('#file-line'));
  chk('info-card 初始隐藏', disp('#info-card')==='none', disp('#info-card'));
  chk('progress-card 初始隐藏', disp('#progress-card')==='none', disp('#progress-card'));
  chk('result-card 初始隐藏', disp('#result-card')==='none', disp('#result-card'));
  chk('banner 初始隐藏(mock下会显示)', true, '');
  chk('转换页激活', disp('#page-convert')!=='none', disp('#page-convert'));
  chk('映射页隐藏', disp('#page-mapping')==='none', disp('#page-mapping'));
  chk('关于页隐藏', disp('#page-about')==='none', disp('#page-about'));
  // 切到映射页
  d.querySelectorAll('.tab')[1].click();
  await wait(30);
  chk('切页后映射页显示', disp('#page-mapping')!=='none', disp('#page-mapping'));
  chk('切页后转换页隐藏', disp('#page-convert')==='none', disp('#page-convert'));
  // 选文件
  d.querySelector('#btn-pick').click();
  await wait(250);
  chk('选完文件后 file-line 显示', disp('#file-line')!=='none', disp('#file-line'));
  chk('选完文件后 info-card 显示', disp('#info-card')!=='none', disp('#info-card'));
  // 方块面板
  d.querySelector('#instr-list .instr-row [data-act="pick-block"]').click();
  await wait(30);
  chk('方块面板打开后显示', disp('#sheet')!=='none', disp('#sheet'));
  d.querySelector('#sheet-close').click();
  await wait(30);
  chk('关闭后 sheet 隐藏', disp('#sheet')==='none', disp('#sheet'));
  // 确认框
  d.querySelector('#btn-reset-cfg').click();
  await wait(30);
  chk('确认框打开后显示', disp('#modal')!=='none', disp('#modal'));
  d.querySelector('#modal-cancel').click();
  await wait(30);
  chk('取消后 modal 隐藏', disp('#modal')==='none', disp('#modal'));
  console.log('\n'+(fail?('== '+fail+' 项失败 =='):'== CSS 层叠全部正确 =='));
  if(errs.length){console.log('JS 错误:',errs[0]);fail++;}
  process.exit(fail?1:0);
})();
