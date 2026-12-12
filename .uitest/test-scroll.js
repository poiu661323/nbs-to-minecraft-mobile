const fs=require('fs'),path=require('path');
const {JSDOM,VirtualConsole}=require('jsdom');
const WWW='/root/workspace/nbs2droid/assets/www';
const html=fs.readFileSync(path.join(WWW,'index.html'),'utf8');
const vc=new VirtualConsole(); vc.on('jsdomError',e=>console.log('ERR',e.message)); vc.on('info',()=>{}); vc.on('warn',()=>{});
const dom=new JSDOM(html,{url:'http://localhost/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc});
const w=dom.window;
const style=w.document.createElement('style');
style.textContent=fs.readFileSync(path.join(WWW,'style.css'),'utf8');
w.document.head.appendChild(style);
w.HTMLElement.prototype.scrollIntoView=function(){};
function inject(f){const s=w.document.createElement('script');s.textContent=fs.readFileSync(path.join(WWW,f),'utf8');w.document.body.appendChild(s);}
inject('defaults.js');inject('mock.js');inject('app.js');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await wait(150);
  const d=w.document, gs=(s)=>w.getComputedStyle(d.querySelector(s));
  let fail=0; const chk=(n,c,e)=>{console.log((c?'PASS  ':'FAIL  ')+n+(c?'':' :: '+e));if(!c)fail++;};
  chk('body 不滚动(overflow hidden)', gs('body').overflow==='hidden', gs('body').overflow);
  chk('html/body 高度锁定', gs('body').height!=='auto', gs('body').height);
  chk('#main 是唯一滚动容器', gs('#main').overflowY==='auto', gs('#main').overflowY);
  chk('#main 无横向滚动', gs('#main').overflowX==='hidden', gs('#main').overflowX);
  chk('#app 是纵向 flex 撑满', gs('#app').display==='flex' && gs('#app').flexDirection==='column', gs('#app').display+'/'+gs('#app').flexDirection);
  // 只有日志区允许内部滚动
  d.querySelector('#btn-pick').click(); await wait(250);
  d.querySelector('#btn-convert').click(); await wait(400);
  chk('日志区内部滚动(max-height 限制)', gs('#log').overflowY==='auto', gs('#log').overflowY);
  chk('日志父卡片不是滚动容器', gs('#progress-card').overflowY!=='auto', gs('#progress-card').overflowY);
  // 触控目标尺寸
  const tap=44;
  const pickH=parseFloat(gs('#btn-pick').minHeight)||0;
  chk('主按钮触控高度 >=44', pickH>=tap, pickH+'px');
  const tabH=parseFloat(gs('.tab').minHeight)||0;
  chk('tab 触控高度 >=36', tabH>=36, tabH+'px');
  const inputH=parseFloat(gs('.input').minHeight)||0;
  chk('输入框高度 >=44', inputH>=tap, inputH+'px');
  chk('输入框字号 >=16 (防 iOS 缩放)', parseFloat(gs('.input').fontSize)>=16, gs('.input').fontSize);
  // 主色/背景
  chk('背景深色 #111418', gs('body').backgroundColor==='rgb(17, 20, 24)', gs('body').backgroundColor);
  chk('主色青绿', gs('.tab.is-active').backgroundColor==='rgb(61, 220, 151)', gs('.tab.is-active').backgroundColor);
  chk('卡片圆角 12px', gs('.card').borderRadius==='12px', gs('.card').borderRadius);
  console.log('\n'+(fail?('== '+fail+' 项失败 =='):'== 布局/主题检查全部通过 =='));
  process.exit(fail?1:0);
})();
