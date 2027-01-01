'use strict';
// Isolated model settings UI. No real model API, files or system dialogs.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const web=path.resolve(__dirname,'../site/studio/web');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  for(const native of [true,false]){
   const p=await browser.newPage({viewport:native?{width:1170,height:790}:{width:380,height:690}});
   const errors=[];
   p.setDefaultTimeout(4500);
   p.on('pageerror',e=>errors.push(String(e)));
   p.on('request',()=>errors.push('Unexpected network request'));
   await p.route('**/*',r=>r.abort());
   await p.setContent('<html lang="en"><body></body></html>');
   for(const file of ['style.css','models.css'])await p.addStyleTag({path:path.join(web,file)});
   await p.evaluate(native=>{
    document.documentElement.dataset.theme=native?'dark':'light';
    window.token='token';
    window.el=(tag,cls,text)=>{
     const n=document.createElement(tag);
     if(cls)n.className=cls;
     if(text!==undefined)n.textContent=text;
     return n;
    };
    window.icon=()=>'';
    if(native)window.pickModelFolder=async()=>'/fixtures/unsaved';
    window.requests=[];
    const file={name:'Assistant.gguf',path:'Weights/Assistant.gguf',sha256:'a'.repeat(64),size:5000};
    const pack={id:'local',name:'Assistant',group:'Text',size:5000,description:'Local model',files:[file],
     remaining:5000,location:'/fixtures/<img>',requires:[]};
    // Scanned originals are protected. Only an older managed copy can be uninstalled.
    const copy={...pack,id:'managed',name:'Studio copy',installed:true,verified:true,remaining:0,
     removal:{files:['Weights/Managed.gguf'],size:file.size,previous:true,receipt:'receipt'}};
    const extras=native?[]:['Partial','Different','Large'].map(name=>({...pack,id:name.toLowerCase(),name}));
    let pending,waitForCancel=true;
    window.api=async(route,data)=>{
     if(route!=='models')throw Error('Unexpected API request');
     if(data)requests.push(data);
     const result={default:pack.location,folder:pack.location,savedFolder:pack.location,
      selected:[],free:2e9,packs:[pack,copy,...extras],transfer:{},busy:false};
     if(data?.action==='inspect'){
      result.folder=data.folder;
     }else if(data?.action==='cancel'){
      result.transfer={status:'cancelled',action:pending,message:'Scan stopped'};
      pending='';waitForCancel=false;
     }else if(data){
      pending=data.action;
      result.busy=true;
      result.transfer={status:'active',message:'Verifying',action:pending};
     }else if(pending==='scan'&&waitForCancel){
      result.busy=true;
      result.transfer={status:'active',message:'Verifying',action:pending};
     }else if(pending){
      result.transfer={status:'done',message:'Done',action:pending};
      if(pending==='scan'){
       Object.assign(pack,{verified:true,remaining:0,runtime:false});
       result.transfer.summary={added:['local'],existing:[],needsSetup:['local']};
       if(!native)Object.assign(result.transfer.summary,{incomplete:['partial'],conflicts:['different'],noSpace:['large']});
      }else if(pending==='uninstall'){
       result.transfer.pack=copy.id;
       Object.assign(copy,{installed:false,verified:false,remaining:file.size,removal:null});
      }
      pending='';
     }
     return structuredClone(result);
    };
   },native);
   await p.addScriptTag({path:path.join(web,'models.js')});
   await p.evaluate(()=>StudioModels.open());
   const scan=p.locator('.mm-location #mm-scan');
   await p.waitForSelector('#mm-list input');
   assert.equal(await p.locator('#mm-scan').count(),1);
   assert.equal((await scan.innerText()).trim(),'Scan models folder');
   assert.equal(await p.locator('.mm-import').count(),0);
   assert.equal(await p.getByRole('button',{name:/^Import\b/}).count(),0);
   assert.ok(await scan.isEnabled());
   if(native)await p.click('#mm-pick');
   else{
    await p.fill('#mm-folder','/fixtures/unsaved');
    await p.locator('#mm-folder').blur();
   }
   await p.waitForFunction(()=>document.querySelector('#mm-scan').disabled);
   assert.equal(await p.inputValue('#mm-folder'),'/fixtures/unsaved');
   await p.click('#mm-reset');
   await p.waitForFunction(()=>!document.querySelector('#mm-scan').disabled);
   await p.locator('#mm-list input[value=local]').check();
   await scan.click();
   const stop=p.getByRole('button',{name:'Cancel scan'});
   await stop.waitFor();
   assert.ok(await scan.isDisabled());
   await stop.click();
   await stop.waitFor({state:'hidden'});
   await scan.click();
   await stop.waitFor();
   const results=p.locator('#mm-scan-results');
   await results.waitFor();
   assert.match(await results.locator('summary').innerText(),/1 added.*0 already verified/i);
   assert.ok(await results.evaluate(e=>e.open));
   const report=await results.innerText();
   assert.match(report,/Added.*Assistant/);
   assert.match(report,/Install.*update.*Assistant/);
   if(!native){
    assert.match(report,/Missing files.*Partial/);
    assert.match(report,/Existing files differ.*Different/);
    assert.match(report,/Not enough space.*Large/);
   }
   assert.equal(await p.getByRole('button',{name:'Uninstall Assistant'}).count(),0);
   assert.ok(await p.locator('.mm-location').evaluate(e=>e.scrollWidth<=e.clientWidth));
   await p.getByRole('button',{name:'Uninstall Studio copy'}).click();
   assert.equal(await p.locator('.mm-preview img').count(),0);
   assert.ok(await p.locator('.mm-preview').evaluate(e=>e.scrollWidth<=e.clientWidth));
   const remove=p.getByRole('button',{name:'Uninstall permanently'});
   assert.ok(await remove.isDisabled());
   await p.locator('.mm-attest input').check();
   await remove.click();
   await p.getByRole('button',{name:'Cancel uninstall'}).waitFor();
   await p.getByRole('button',{name:'Uninstall Studio copy'}).waitFor({state:'hidden'});
   const actions=await p.evaluate(()=>requests.filter(r=>r.action!=='inspect'));
   assert.deepEqual(actions.map(r=>r.action),['scan','cancel','scan','uninstall']);
   for(const request of actions.filter(r=>r.action==='scan')){
    assert.equal(request.folder,'/fixtures/<img>');
    assert.deepEqual(request.ids,['local']);
    assert.equal(request.source,undefined);
   }
   const del=actions.at(-1);
   assert.equal(del.id,'managed');
   assert.equal(del.receipt,'receipt');
   assert.equal(del.reviewPrevious,true);
   assert.equal(del.confirmed,true);
   assert.equal(del.folder,'/fixtures/<img>');
   assert.deepEqual(errors,[]);
   await p.close();
  }
  console.log('Scan, cancel, saved-folder checks and uninstall passed in native and browser modes.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
