// Exercise real attachment helpers and project round-trips without a face model or personal media.
'use strict';
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const web=path.join(__dirname,'..','site','studio','web');
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const file=name=>({name,buffer:pixel,mimeType:'image/png'});
const errors=[],state={jobs:[],available:{faces:true,wan:true,edit:true},ready:true,folder:'Studio',gpu:'Test'};
let uploads=0,cancelled;
const first='3'.repeat(24);
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage({viewport:{width:1160,height:800}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.stack));
  await page.route('**/*',async route=>{
   const req=route.request(),{hostname,pathname}=new URL(req.url());
   if(hostname!=='127.0.0.1'){errors.push('Unexpected network request');return route.abort()}
   if(pathname==='/')return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(web,'index.html'),'utf8').replace('__TOKEN__','test')});
   if(pathname==='/api/state')return route.fulfill({json:state});
   if(pathname==='/api/render'){
    const settings=req.postDataJSON();
    state.jobs.unshift({id:first,status:'queued',settings,progress:0});
    return route.fulfill({json:{id:first}})
   }
   if(pathname==='/api/cancel'){
    cancelled=req.postDataJSON().id;
    state.jobs[0].status='stopped';
    return route.fulfill({json:{}})
   }
   if(pathname==='/api/upload')return route.fulfill({json:{id:String(++uploads).padStart(32,'0')+'.png'}});
   if(pathname.startsWith('/api/'))return route.fulfill({json:{items:[],projects:[]}});
   if(/^\/(media|poster|asset)\//.test(pathname))return route.fulfill({contentType:'image/png',body:pixel});
   if(/^\/[\w.-]+$/.test(pathname)&&fs.existsSync(path.join(web,pathname.slice(1))))return route.fulfill({path:path.join(web,pathname.slice(1))});
   return route.fulfill({status:404})
  });
  await page.goto('http://127.0.0.1:7892/');
  await page.click('#tools [data-tool=faces]');

  const visible=selector=>page.locator(selector).waitFor({state:'visible'});
  const refreshState=()=>page.evaluate(()=>refresh());
  const screenshot=name=>process.env.SWAP_SHOTS?page.screenshot({path:path.join(process.env.SWAP_SHOTS,name+'.png')}):null;
  await visible('.sv-upload');
  await screenshot('sf-empty');
  await page.setInputFiles('#faces-source',file('Blue hour.png'));
  await page.setInputFiles('#faces-reference',[file('One.png'),file('Two.png'),file('Three.png')]);
  await page.press('#faces-strength','ArrowLeft');
  await visible('.sv-root img');
  assert.equal(await page.isVisible('.sv-divider'),false);
  await page.click('#go');
  await visible('.swapActions');
  const job=state.jobs[0];
  assert.equal(job.settings.model,'faces');
  assert.equal(job.settings.assets.reference.length,3);
  assert.equal(job.settings.strength,.9);
  assert.equal(job.settings.groupShot,undefined);
  job.status='rendering';job.progress=44;
  await refreshState();
  assert.match(await page.textContent('.swapStatus'),/44%/);
  job.status='done';job.file='Blue hour · 01.png';
  await refreshState();
  await visible('.sv-comparing');
  assert.equal(await page.getAttribute('.swapActions a','href'),'/media/'+first);
  await page.press('.sv-divider','ArrowRight');
  const split=await page.inputValue('.sv-divider');
  assert.ok(Number(split)>50);
  await refreshState();
  assert.equal(await page.inputValue('.sv-divider'),split);
  await page.click('.swapActions button:has-text("Send to")');
  await visible('.swapMenu button:has-text("Add to timeline")');
  await page.keyboard.press('Escape');
  for(const [width,height,theme] of [[1160,800,'dark'],[992,666,'light'],[720,555,'dark'],[680,520,'light'],[1480,900,'dark']]){
   await page.setViewportSize({width,height});
   await page.evaluate(t=>setTheme(t),theme);
   await screenshot('sf-'+width);
   for(const selector of ['.swapPanel','.swapRight','#swapViewport','.swapSettings','.swapActions','.heading']){
    const bounds=await page.locator(selector).first().evaluate(n=>[n.clientWidth,n.scrollWidth,n.clientHeight,n.scrollHeight]);
    assert.ok(bounds[0]>0&&bounds[0]>=bounds[1]-1&&bounds[2]>0&&(selector==='.swapSettings'||bounds[2]>=bounds[3]-2),selector+' at '+width+' '+bounds);
   }
  }
  await page.click('.swapActions [aria-label="Return to inputs"]');
  await page.click('.ss-source .move');
  await page.setInputFiles('#faces-source',file('Other.png'));
  await page.click('#swapTools [aria-label="Recent swaps"]');
  await page.click('.swapMenu button:has-text("Blue hour")');
  await visible('.sv-comparing');
  assert.equal(await page.textContent('.swapFilename'),'Blue hour.png');
  assert.ok((await page.locator('.sv-root img').first().getAttribute('src')).endsWith('/asset/'+job.settings.assets.source[0].id));
  await page.click('#libView');
  assert.equal(await page.locator('.sv-root img').count(),0);
  await page.click('#createView');
  await visible('.sv-comparing');
  await page.click('.swapActions button:has-text("Use settings")');
  assert.equal(await page.evaluate(()=>attachments.faces.source.items[0].name),'Blue hour.png');
  await page.evaluate(id=>choose(id),first);
  await visible('.sv-comparing');
  await page.click('.ss-source .move');
  assert.equal(await page.isVisible('.swapActions'),false);
  await visible('.sv-upload');
  job.status='rendering';await refreshState();
  await page.evaluate(id=>choose(id),first);
  await page.click('.swapActions button:has-text("Cancel")');
  await visible('.swapActions button:has-text("Use settings")');
  assert.equal(cancelled,first);
  job.status='failed';job.message='Example failure';await refreshState();
  await page.click('.swapActions button:has-text("Details")');
  assert.equal(await page.textContent('#about'),'Example failure');
  await page.keyboard.press('Escape');
  await page.click('#reset');
  await visible('.sv-upload');
  await page.click('#tools [data-tool=reference]');
  await visible('#reference-prompt');
  await page.click('#tools [data-tool=faces]');
  await visible('.sv-upload');
  assert.deepEqual(errors,[]);
  console.log('Swap Studio queue, comparisons, history, output actions, cancellation and sizing passed')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
