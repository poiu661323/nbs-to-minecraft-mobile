/* 验证 UI 保存的配置能被引擎 defaultconfig 往返：UI 默认配置 vs 引擎默认配置键一致 */
const fs=require('fs'),path=require('path');
const {execFileSync}=require('child_process');
const {JSDOM,VirtualConsole}=require('jsdom');
const WWW='/root/workspace/nbs2droid/assets/www', PY='/root/workspace/nbs2droid/assets/py/main.py';

// 1. 引擎默认配置
const engPath='/tmp/jsdtest/engine-default.json';
execFileSync('python3',[PY,'defaultconfig','--out',engPath]);
const eng=JSON.parse(fs.readFileSync(engPath,'utf8'));

// 2. UI 默认配置
const vc=new VirtualConsole(); vc.on('info',()=>{}); vc.on('warn',()=>{}); vc.on('jsdomError',()=>{});
const html=fs.readFileSync(path.join(WWW,'index.html'),'utf8');
const dom=new JSDOM(html,{url:'http://localhost/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc});
const w=dom.window;
w.HTMLElement.prototype.scrollIntoView=function(){};
const s=w.document.createElement('script');
s.textContent=fs.readFileSync(path.join(WWW,'defaults.js'),'utf8');
w.document.body.appendChild(s);
const ui=w.NBSDefaults.defaultConfig();

let fail=0; const chk=(n,c,e)=>{console.log((c?'PASS  ':'FAIL  ')+n+(c?'':' :: '+e));if(!c)fail++;};

const engKeys=Object.keys(eng).sort(), uiKeys=Object.keys(ui).sort();
chk('顶层字段一致', JSON.stringify(engKeys)===JSON.stringify(uiKeys), 'eng='+engKeys+' ui='+uiKeys);
chk('version 都是 1', eng.version===1 && ui.version===1, eng.version+'/'+ui.version);
chk('auto_group 一致', JSON.stringify(eng.auto_group)===JSON.stringify(ui.auto_group),
  JSON.stringify(eng.auto_group)+' vs '+JSON.stringify(ui.auto_group));
chk('groups 都是空数组', Array.isArray(eng.groups)&&eng.groups.length===0&&Array.isArray(ui.groups)&&ui.groups.length===0);

const engIns=Object.keys(eng.instruments).sort((a,b)=>a-b);
const uiIns=Object.keys(ui.instruments).sort((a,b)=>a-b);
chk('乐器 ID 集合一致(20 个)', JSON.stringify(engIns)===JSON.stringify(uiIns), 'eng='+engIns.length+' ui='+uiIns.length);

// 逐个乐器比对 sound / block
let mismatches=[];
engIns.forEach(id=>{
  const e=eng.instruments[id], u=ui.instruments[id];
  if(!u){mismatches.push(id+': UI 缺失');return;}
  if(e.sound!==u.sound) mismatches.push(id+': sound '+e.sound+' vs '+u.sound);
  const eb=(e.block||'').replace(/^minecraft:/,''), ub=(u.block||'').replace(/^minecraft:/,'');
  if(eb!==ub) mismatches.push(id+': block '+e.block+' vs '+u.block);
});
chk('每种乐器的 sound/block 与引擎默认一致', mismatches.length===0, mismatches.slice(0,5).join(' | '));

// 引擎能加载并接受 UI 配置（用 convert 的 load_config 路径间接验证：跑一次 inspect 后 convert）
const uiCfgPath='/tmp/jsdtest/ui-default.json';
fs.writeFileSync(uiCfgPath, JSON.stringify(ui,null,2));
try{
  const out=execFileSync('python3',[PY,'convert','--nbs','/tmp/jsdtest/test.nbs','--config',uiCfgPath,
    '--out','/tmp/jsdtest/out/ui-default','--mode','schematic','--version','JE_1_20_6'],
    {encoding:'utf8',timeout:120000});
  const done=out.trim().split('\n').map(l=>{try{return JSON.parse(l)}catch(e){return null}}).filter(x=>x&&x.type==='done').pop();
  chk('引擎接受 UI 默认配置(自动分组路径)', !!done, out.slice(-200));
}catch(e){
  chk('引擎接受 UI 默认配置(自动分组路径)', false, String(e.stdout||e.message).slice(-300));
}
console.log('\n'+(fail?('== '+fail+' 项失败 =='):'== 配置契约完全一致 =='));
process.exit(fail?1:0);
