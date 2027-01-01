const {chromium}=require('playwright'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
 const page=await browser.newPage({viewport:{width:1420,height:900}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.stack));
 page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())});
 page.setDefaultTimeout(8500);
 const [, ,endpoint,picture,root]=process.argv;
 const origin=new URL(endpoint);
 assert.equal(origin.hostname,'127.0.0.1');
 const flag=path.join(root,'Data','offline-mode');
 const response=(route,action)=>page.waitForResponse(r=>r.url()===origin.origin+'/api/'+route&&
   (!action||r.request().postDataJSON().action===action));
 const setOffline=async enabled=>{
  const [r]=await Promise.all([response('system','offline'),page.setChecked('#offlineToggle',enabled)]);
  assert.equal(r.status(),200);
  assert.equal((await r.json()).offline,enabled);
  await page.waitForFunction(v=>!document.querySelector('#offlineToggle').disabled&&
    document.documentElement.classList.contains('vg-offline')===v,enabled);
  assert.equal(fs.existsSync(flag),enabled);
  assert.equal(await page.evaluate(async()=>(await api('state')).offline),enabled);
 };
 const click=s=>page.click(s);
 const action=name=>page.getByRole('button',{name,exact:true}).click();
 const snap=async name=>{if(process.env.VG_SCREENSHOTS){await page.mouse.move(3,4);await page.waitForTimeout(340);await page.screenshot({path:name+'.png'})}};
 try {
  await page.route(/^https?:/,route=>{
   const url=new URL(route.request().url());
   if(url.origin===origin.origin)return route.continue();
   errors.push('Unexpected remote host '+url.hostname);return route.abort();
  });
  await page.addInitScript(()=>{window.pywebview={api:{controls:async()=>'win32',folder:async()=>''}}});
  await page.goto(endpoint);
  await page.waitForSelector('#chrome');
  await page.waitForSelector('#go:enabled');
  await snap('vg3-dark');
  await click('button[data-theme=light]');await snap('vg3-light');
  await click('button[data-theme=dark]');
  const [telemetry]=await Promise.all([response('system','hardware'),click('#system')]);
  assert.equal(telemetry.status(),200);
  const hardware=await telemetry.json();
  assert.equal(hardware.offline,false);
  assert.ok(hardware.threads>=1&&hardware.disk>0&&hardware.free>=0&&hardware.free<=hardware.disk);
  if(hardware.cpu!=null)assert.ok(hardware.cpu>=0&&hardware.cpu<=100);
  await page.locator('.sysMeter').filter({hasText:'CPU · '+hardware.threads+' threads'}).waitFor();
  await page.locator('.sysMeter').filter({hasText:'Studio drive'}).waitFor();
  if(hardware.ram)await page.locator('.sysMeter').filter({hasText:'Memory'}).waitFor();
  await setOffline(true);
  await click('#dismiss');
  console.log('Verified local hardware readings and enabled Offline mode in the disposable studio.');
  await click('#modelSettings');await page.waitForSelector('#mm-list input',{state:'attached'});
  assert.ok(await page.locator('#mm-list input').count()>=15);
  await snap('vg3-models');await click('#mm-close');
  await click('#queue');await action('Pause');await action('Resume');
  await page.getByRole('button',{name:'Pause',exact:true}).waitFor();await click('#closeWork');
  await page.selectOption('#model','h3');
  await click('#board');
  await page.fill('#workBody textarea','An astronaut looks up. Two moons rise over the desert.');
  await action('Split script');await action('Use 2 shots in Video');
  assert.equal(await page.inputValue('#duration'),'10');
  assert.equal(await page.isVisible('#shotBox'),true);
  await click('#cast');
  await page.fill('#workBody input[type=text],#workBody input:not([type])','Explorer');
  await page.fill('#workBody textarea','Orange pressure suit');
  await page.setInputFiles('#workBody input[type=file]',picture);
  await action('Save character');await action('Apply');
  await page.waitForSelector('#picked');
  await click('#fineTune');
  await page.selectOption('#tune-camera','orbit');
  await page.selectOption('#tune-sampler','heun');
  await page.selectOption('#tune-seedMode','locked');
  await page.selectOption('#tune-continuity','cut');
  await click('#tuneDone');
  // Two tools share a single import, so both references must remap to one fresh ID.
  await page.evaluate(async()=>{
   const asset=(await snapshot()).video.asset;
   StudioEditor.load({assets:{visuals:[{...asset,seconds:2.5}],sound:[]},
    captions:[{text:'Launch',at:0,seconds:1,style:'title'}]});
  });
  await click('#projects');await page.fill('#workBody .projectName','Moonrise');await action('Save as new');
  await action('Save version');await page.waitForSelector('#workBody select');
  await click('#closeWork');
  await page.selectOption('#model','wan');
  await click('#fineTune');
  await page.fill('#tune-cfg','7.5');
  await click('#tuneDone');
  await click('#clearImage');await page.fill('#prompt','Changed draft');
  await click('#tools [data-tool=mesh]');await click('#projects');
  await page.locator('#workBody select').selectOption({index:1});await action('Open');
  await page.waitForSelector('#picked');
  assert.ok((await page.inputValue('#prompt')).includes('Orange pressure suit'));
  assert.equal(await page.inputValue('#duration'),'10');
  for(const [key,val] of Object.entries({camera:'orbit',sampler:'heun',seedMode:'locked',continuity:'cut'})){
   assert.equal(await page.inputValue('#tune-'+key),val)
  }
  assert.equal((await page.inputValue('#shots')).split('\n').length,2);
  const original=await page.evaluate(async()=>({id:currentProject.id,draft:await snapshot()}));
  await click('#projects');
  const [exported]=await Promise.all([response('project-export'),click('.projectExport')]);
  const bundle=await exported.json();
  assert.equal(exported.status(),200,JSON.stringify(bundle));
  assert.match(bundle.file,/\.vgproject$/);assert.equal(path.basename(bundle.file),bundle.file);
  assert.equal(bundle.assets,1);
  const file=path.join(root,'Exports',bundle.file);
  assert.equal(fs.statSync(file).size,bundle.bytes);
  await page.waitForSelector('.openExports');
  const [chooser]=await Promise.all([page.waitForEvent('filechooser'),action('Import project')]);
  const [received]=await Promise.all([response('project-import'),chooser.setFiles(file)]);
  assert.equal(received.status(),200);
  const card=page.locator('.projectItem').filter({hasText:'Moonrise (imported)'});
  await card.waitFor();assert.equal(await page.locator('.projectItem').count(),2);
  const copiedId=await card.getAttribute('data-project');
  assert.match(copiedId,/^[0-9a-f]{24}$/);assert.notEqual(copiedId,original.id);
  // Change the source before opening the copy so a stale display cannot pass.
  await click('#closeWork');await click('#clearImage');await page.fill('#prompt','Original only');
  await click('#projects');await card.getByRole('button',{name:'Open',exact:true}).click();
  await page.waitForFunction(id=>currentProject?.id===id&&document.querySelector('#still').naturalWidth>0,copiedId);
  const draft=await page.evaluate(()=>snapshot());
  assert.equal(draft.video.prompt,original.draft.video.prompt);
  assert.equal(draft.video.camera,'orbit');assert.equal(draft.video.seedMode,'locked');
  assert.deepEqual(draft.board,original.draft.board);
  assert.notEqual(draft.video.asset.id,original.draft.video.asset.id);
  assert.equal(draft.editor.assets.visuals[0].id,draft.video.asset.id);
  assert.equal(draft.editor.assets.visuals[0].seconds,2.5);assert.equal(draft.editor.captions[0].text,'Launch');
  const bytes=await page.evaluate(async id=>Array.from(new Uint8Array(await (await fetch('/asset/'+id)).arrayBuffer())),draft.video.asset.id);
  assert.deepEqual(Buffer.from(bytes),fs.readFileSync(picture));
  assert.equal(await page.evaluate(async id=>(await api('projects',{action:'get',id})).draft.video.prompt,original.id),'Original only');
  console.log('Exported, imported and opened an independent portable project while Offline mode was on.');
  await click('#system');await page.waitForSelector('.sysMeter');
  assert.equal(await page.isChecked('#offlineToggle'),true);await setOffline(false);await click('#dismiss');
  for(const key of await page.locator('#tools button[data-tool]').evaluateAll(bs=>bs.map(x=>x.dataset.tool))){
   await click('#tools button[data-tool='+key+']');
   await page.waitForTimeout(160);
   if(key==='editor'||key==='mesh')await snap('vg3-'+key);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1));
  }
  await click('#tools button[data-tool=video]');
  await page.setViewportSize({width:1060,height:710});await snap('vg3-small');
  assert.deepEqual(errors,[]);
  console.log('Verified model catalog, queue, storyboard, character reference, project restore, and all panels.');
 }catch(e){
  console.log(errors,await page.locator('#workStatus').textContent());
  await snap('vg3-failed');throw e
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
