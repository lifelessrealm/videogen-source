'use strict';
// Offline only: a synthetic native bridge, fake project saves, no actual update or restart.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const web=path.resolve(__dirname,'../site/studio/web');
const offer={
  latest:'3.4.1', available:true, catalog:23,
  notes:'New editing controls.\n<img src="https://invalid.example/offer">'
};
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  const errors=[];
  async function setup({native=true,automatic=false,snooze='',recovered=false,delayed=false}={}){
    const p=await browser.newPage({viewport:{width:1160,height:790}});
    p.setDefaultTimeout(25000);
    p.on('pageerror',e=>errors.push(String(e)));
    p.on('request',()=>errors.push('Unexpected network request'));
    await p.route('**/*',r=>r.abort());
    await p.setContent('<html lang="en"><body><button id="appUpdates">Updates</button></body></html>');
    for(const file of ['style.css','updates.css'])await p.addStyleTag({path:path.join(web,file)});
    await p.evaluate(({native,automatic,snooze,recovered,delayed,offer})=>{
      // Keep the delayed startup check deterministic without changing the app code.
      const timer=window.setTimeout.bind(window);
      window.startup=[];
      window.setTimeout=(fn,ms,...args)=>{
        if(ms===2400){window.startup.push(fn);return 0}
        return timer(fn,ms,...args);
      };
      window.token='mock-app-token';
      window.currentProject={id:'fixture',name:'Example'};
      window.sending=window.restoring=window.importing=false;
      window.StudioEditor={isImporting:()=>window.importing};
      window.events=[];
      window.messages=[];
      window.notice=message=>messages.push(message);
      window.openConnectors=()=>events.push({action:'openConnectors'});
      window.faults={};
      window.saveProject=async(action,name)=>{
        if(action==='create')window.currentProject={id:'new-fixture',name};
        events.push(name?{action,name}:{action});
        if(faults.save)throw Error(faults.save);
        if(window.delaySave)await new Promise(resolve=>{window.finishSave=resolve});
        events.push({action:'saved'});
      };
      window.version={current:'3.3.0',latest:'',notes:'',available:false,catalog:22,automatic,snooze,recovered};
      window.next={...offer};
      window.attachNative=()=>{
        window.pywebview={api:{updates:async(key,payload)=>{
          if(key!==window.token)throw Error('Bad bridge token');
          events.push(payload);
          const {action}=payload;
          if(faults[action])return {error:faults[action]};
          switch(action){
            case 'ready':break;
            case 'automatic':version.automatic=payload.value;break;
            case 'later':version.snooze=version.latest;break;
            case 'check':Object.assign(version,next);break;
            case 'install':
              if(payload.version!==version.latest||!version.available)throw Error('Unexpected version');
              break;
            default:throw Error('Unknown bridge action');
          }
          return {...version};
        }}};
      };
      if(native&&!delayed)attachNative();
    },{native,automatic,snooze,recovered,delayed,offer});
    await p.addScriptTag({path:path.join(web,'updates.js')});
    return p;
  }
  const events=p=>p.evaluate(()=>events);
  const actions=p=>p.evaluate(()=>events.map(e=>e.action));
  const click=(p,id)=>p.locator('#'+id).click();
  const message=p=>p.locator('#releaseMessage').textContent();
  const startCheck=p=>p.evaluate(async()=>{for(const fn of startup.splice(0))await fn()});
  const layout=async(p,name)=>{
    assert(await p.locator('#releaseDialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1),name+' overflow');
    if(process.env.VG_SCREENSHOTS)await p.screenshot({path:path.join(process.env.VG_SCREENSHOTS,'updates-'+name+'.png')});
  };
  try{
    let p=await setup({native:false});
    await click(p,'appUpdates');
    assert.match(await message(p),/desktop app/i);
    assert(await p.isDisabled('#releaseCheck'));
    assert(await p.isDisabled('#releaseAuto'));
    assert(await p.isHidden('#releaseApply'));
    await click(p,'releaseMcp');
    assert(await p.isHidden('#releaseDialog'));
    assert.deepEqual(await actions(p),['openConnectors']);
    await p.close();

    p=await setup({automatic:true});
    await click(p,'appUpdates');
    await click(p,'releaseAuto');
    await startCheck(p);
    assert.deepEqual(await actions(p),['ready','automatic'],'Disabling checks must cancel the delayed startup check.');
    await p.close();

    p=await setup({automatic:true,delayed:true,recovered:true});
    assert.deepEqual(await actions(p),[]);
    await p.evaluate(()=>{
      attachNative();
      dispatchEvent(new Event('pywebviewready'));
      dispatchEvent(new Event('pywebviewready'));
    });
    assert.deepEqual(await actions(p),['ready']);
    assert.match(await p.evaluate(()=>messages[0]),/restored/i);
    await startCheck(p);
    assert.deepEqual(await actions(p),['ready','check']);
    assert.match(await p.evaluate(()=>messages[1]),/3\.4\.1/);
    await click(p,'appUpdates');
    assert.equal(await p.textContent('#releaseVersion'),'Studio 3.3.0');
    assert.match(await message(p),/3\.4\.1/);
    assert.match(await p.textContent('#releaseBadge'),/Verified update/);
    assert.equal(await p.textContent('#releaseNotes'),offer.notes);
    assert.equal(await p.locator('#releaseNotes img').count(),0);
    assert(await p.isVisible('#releaseSafety'));
    assert(await p.isVisible('#releaseApply'));
    assert(await p.isChecked('#releaseAuto'));
    assert(await p.locator('#appUpdates').evaluate(b=>b.classList.contains('has-release')));
    await layout(p,'offer');
    await p.setViewportSize({width:370,height:620});
    await p.evaluate(()=>{document.documentElement.dataset.theme='light'});
    await layout(p,'compact');
    await click(p,'releaseLater');
    assert(await p.isHidden('#releaseDialog'));
    assert.deepEqual(await actions(p),['ready','check','later']);
    const snooze=await p.evaluate(()=>version.snooze);
    assert.equal(snooze,offer.latest);
    await p.close();

    p=await setup({automatic:true,snooze});
    await startCheck(p);
    assert.deepEqual(await actions(p),['ready','check']);
    assert.deepEqual(await p.evaluate(()=>messages),[]);
    await click(p,'appUpdates');
    assert(await p.isVisible('#releaseApply'));
    await p.evaluate(()=>{faults.later='Could not save reminder.'});
    await click(p,'releaseLater');
    assert.match(await message(p),/reminder/);
    assert(await p.isVisible('#releaseDialog'));
    await click(p,'releaseClose');
    await p.close();

    p=await setup();
    await startCheck(p);
    assert.deepEqual(await actions(p),['ready']);
    await click(p,'appUpdates');
    assert(!(await p.isChecked('#releaseAuto')));
    await click(p,'releaseAuto');
    assert.deepEqual((await events(p)).at(-1),{action:'automatic',value:true});
    assert(await p.isChecked('#releaseAuto'));
    await p.evaluate(()=>{faults.automatic='Preferences unavailable.'});
    await click(p,'releaseAuto');
    assert(await p.isChecked('#releaseAuto'));
    assert.match(await message(p),/Preferences/);
    await p.evaluate(()=>{delete faults.automatic;next={latest:'3.3.0',available:false,notes:'',catalog:24}});
    await click(p,'releaseAuto');
    assert.deepEqual((await events(p)).at(-1),{action:'automatic',value:false});
    await click(p,'releaseCheck');
    assert.match(await message(p),/up to date/i);
    assert.match(await p.textContent('#releaseBadge'),/Catalog 24/);
    assert(await p.isHidden('#releaseApply'));
    await p.evaluate(mock=>{next=mock},offer);
    await click(p,'releaseCheck');
    await p.evaluate(()=>{faults.check='Signature validation failed.'});
    await click(p,'releaseCheck');
    assert.match(await message(p),/Signature validation failed/);
    assert(await p.isHidden('#releaseApply'));
    assert(await p.isHidden('#releaseLater'));
    assert(await p.isEnabled('#releaseCheck'));
    assert(!(await actions(p)).includes('install'));
    assert.notEqual(await p.locator('#releaseAuto').evaluate(el=>getComputedStyle(el).appearance),'none',
                    'Startup checkbox must show its checked state.');
    assert.doesNotMatch(await p.textContent('#releaseBadge'),/Verified update/);
    assert(await p.isHidden('#releaseSafety'));
    await p.close();

    p=await setup();
    await click(p,'appUpdates');
    await click(p,'releaseCheck');
    for(const flag of ['sending','restoring','importing']){
      await p.evaluate(k=>{window[k]=true},flag);
      await click(p,'releaseApply');
      assert.match(await message(p),/Finish importing or saving/i);
      assert.deepEqual(await actions(p),['ready','check']);
      await p.evaluate(k=>{window[k]=false},flag);
    }
    await p.evaluate(()=>{faults.save='Project could not be saved.'});
    await click(p,'releaseApply');
    assert.deepEqual(await actions(p),['ready','check','snapshot']);
    assert.match(await message(p),/could not be saved/);
    assert(await p.isEnabled('#releaseApply'));
    await p.evaluate(()=>{delete faults.save;faults.install='Not enough disk space.';window.delaySave=true});
    await click(p,'releaseApply');
    await p.waitForFunction(()=>typeof window.finishSave==='function');
    assert.deepEqual((await actions(p)).slice(-2),['snapshot','snapshot']);
    assert(await p.isDisabled('#releaseApply'));
    assert(await p.isDisabled('#releaseClose'));
    await p.keyboard.press('Escape');
    assert(await p.isVisible('#releaseDialog'));
    await p.evaluate(()=>finishSave());
    await p.waitForSelector('#releaseApply:enabled');
    assert.match(await message(p),/disk space/);
    assert.deepEqual((await actions(p)).slice(-3),['snapshot','saved','install']);
    assert.deepEqual((await events(p)).at(-1),{action:'install',version:offer.latest,project:'fixture'});
    await p.evaluate(()=>{currentProject=null;window.delaySave=false;delete faults.install});
    await click(p,'releaseApply');
    const last=(await events(p)).slice(-3);
    assert.deepEqual(last.map(x=>x.action),['create','saved','install']);
    assert.match(last[0].name,/^Before update/);
    assert.deepEqual(last[2],{action:'install',version:offer.latest,project:'new-fixture'});
    assert.match(await message(p),/Restarting Studio/);
    assert(await p.isDisabled('#releaseApply'));
    assert.deepEqual(errors,[]);
    console.log('Offline update UI passed desktop access, startup checks, verified offer, snooze, settings, failures, and save-before-install ordering.');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
