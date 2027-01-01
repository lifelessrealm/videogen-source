const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
 const page=await browser.newPage({viewport:{width:1420,height:900}});
 const errors=[];
 page.on('pageerror',e=>errors.push(e.stack));
 page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())});
 page.setDefaultTimeout(4000);
 const click=s=>page.click(s);
 const action=name=>page.getByRole('button',{name,exact:true}).click();
 const snap=async name=>{if(process.env.VG_SCREENSHOTS){await page.mouse.move(3,4);await page.waitForTimeout(340);await page.screenshot({path:name+'.png'})}};
 try {
  await page.addInitScript(()=>{window.pywebview={api:{controls:async()=>'win32',folder:async()=>''}}});
  await page.goto(process.argv[2]);
  await page.waitForSelector('#chrome');
  await page.waitForSelector('#go:enabled');
  await snap('vg3-dark');
  await click('button[data-theme=light]');await snap('vg3-light');
  await click('button[data-theme=dark]');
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
  await page.setInputFiles('#workBody input[type=file]',process.argv[3]);
  await action('Save character');await action('Apply');
  await page.waitForSelector('#picked');
  await click('#advanced summary');
  await page.selectOption('#tune-camera','orbit');
  await page.selectOption('#tune-sampler','heun');
  await page.selectOption('#tune-seedMode','locked');
  await page.selectOption('#tune-continuity','cut');
  await click('#projects');await page.fill('#workBody input','Moonrise');await action('Save as new');
  await action('Save version');await page.waitForSelector('#workBody select');
  await click('#closeWork');
  await page.selectOption('#model','wan');
  await page.fill('#tune-cfg','7.5');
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
