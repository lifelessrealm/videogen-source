'use strict';
// Offline component test with a synthetic native bridge and no provider traffic.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const web=path.resolve(__dirname,'../site/studio/web');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const p=await browser.newPage({viewport:{width:1280,height:800}});
  const errors=[];
  p.setDefaultTimeout(25000);
  p.on('pageerror',e=>errors.push(String(e)));
  p.on('request',req=>errors.push('unexpected network request'));
  await p.route('**/*',r=>r.abort());
  await p.setContent('<html lang="en"><body><button id="open">Open</button></body></html>');
  for(const file of ['style.css','connectors.css'])await p.addStyleTag({path:path.join(web,file)});
  await p.evaluate(()=>{
   window.token='fake-bridge-id';
   window.el=(tag,cls,text)=>{const e=document.createElement(tag);e.className=cls||'';e.textContent=text||'';return e};
   window.button=(text,action,cls)=>Object.assign(el('button',cls,text),{onclick:action});
   window.icon=()=>'<span>x</span>';
  });
  await p.addScriptTag({path:path.join(web,'connectors.js')});
  await p.evaluate(()=>window.openConnectors());
  assert(await p.isDisabled('#mc-connect'));
  await p.click('#mc-close');
  await p.waitForSelector('#mc-connect',{state:'detached'});
  await p.evaluate(()=>{
   window.calls=[];
   window.pywebview={api:{connectors:async(key,payload)=>{
    if(key!==window.token)throw Error('authentication failed');
    calls.push(payload);
    if(payload.action==='review')return {request:JSON.stringify(payload.arguments),ticket:'short-lived'};
    if(payload.action==='call')return {text:'<img src="https://invalid.example/">'};
    if(payload.action!=='connect')return {connected:false,tools:[]};
    return {connected:true,tools:[
     {name:'list_models',schema:{type:'object'}},
     {name:'generate_intone',schema:{type:'object',properties:{audio_id:{type:'string'}},required:['audio_id']}},
     {name:'generate_video',description:'<img src="https://invalid.example/">',
      schema:{type:'object',properties:{prompt:{type:'string'},model:{enum:['sample','other']},duration:{type:'integer'},audio:{type:'boolean'}},required:['prompt']}}
    ]};
   }}};
  });
  const layout=async name=>{
   assert(await p.locator('dialog').evaluate(e=>e.scrollWidth<=e.clientWidth+1),name+' overflow');
   if(process.env.VG_SCREENSHOTS)await p.screenshot({path:path.join(process.env.VG_SCREENSHOTS,'connectors-'+name+'.png')});
  };
  for(const provider of ['runway','higgsfield']){
   await p.evaluate(id=>{document.documentElement.dataset.theme=id==='runway'?'dark':'light';window.openConnectors(id,'Initial idea')},provider);
   await layout(provider+'-account');
   await p.click('#mc-connect');
   await p.fill('#mc-search','video');
   await p.click('#mc-list button');
   assert.equal(await p.inputValue('#mc-field-0'),'Initial idea');
   await p.fill('#mc-field-0','Synthetic prompt');
   await p.selectOption('#mc-field-1','1');
   await p.fill('#mc-field-2','10');
   await p.selectOption('#mc-field-3','1');
   await layout(provider+'-fields');
   await p.click('.mc-compose .primary');
   await p.waitForSelector('.mc-confirm');
   const actions=()=>p.evaluate(()=>calls.slice(-1)[0]);
   const reviewed=await actions();
   assert.equal(reviewed.action,'review');
   assert.deepEqual(reviewed.arguments,{prompt:'Synthetic prompt',model:'other',duration:10,audio:false});
   await p.click('.mc-confirm .small');
   assert.equal((await actions()).action,'review');
   await p.click('.mc-compose .primary');
   await layout(provider+'-confirmation');
   await p.click('.mc-confirm .primary');
   await p.waitForSelector('.mc-output');
   assert.deepEqual(await actions(),{provider,action:'call',ticket:'short-lived',confirmed:true});
   assert.equal(await p.locator('img').count(),0);
   assert.match(await p.textContent('.mc-output pre'),/img src/);
   await p.setViewportSize({width:370,height:620});
   await layout(provider+'-compact');
   await p.setViewportSize({width:1280,height:800});
   await p.click('#mc-disconnect');
   await p.click('#mc-close');
   await p.waitForSelector('#mc-connect',{state:'detached'});
  }
  await p.evaluate(()=>{window.calls=[];window.openConnectors('higgsfield','Must not be sent','lip-sync')});
  await p.click('#mc-connect');
  await p.waitForSelector('#mc-field-0');
  assert.equal(await p.locator('#mc-list button').count(),1);
  assert.match(await p.textContent('#mc-list'),/intone/i);
  assert.equal(await p.inputValue('#mc-field-0'),'');
  await p.fill('#mc-field-0','remote-asset');
  await p.click('.mc-compose .primary');await p.waitForSelector('.mc-confirm');
  assert.match(await p.textContent('.mc-confirm'),/permission to use the voice and likeness/);
  assert.deepEqual(await p.evaluate(()=>calls.at(-1).arguments),{audio_id:'remote-asset'});
  await p.evaluate(()=>window.VGOffline=()=>true);
  await p.click('.mc-confirm .primary');
  assert.match(await p.textContent('#mc-status'),/Offline mode/);
  assert(!await p.evaluate(()=>calls.some(c=>c.action==='call')));
  await p.click('#mc-close');
  assert.deepEqual(errors,[]);
  console.log('Connector desktop-only access, provider selection, typed fields, review, explicit confirmation and safe output rendering passed.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
