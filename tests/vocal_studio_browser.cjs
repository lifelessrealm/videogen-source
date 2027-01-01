// Local synthetic audio. No app or model installation is required.
'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const web=path.join(__dirname,'..','site','studio','web');
const refId='a'.repeat(32)+'.wav',id='e'.repeat(24);
const state={ready:true,jobs:[],available:{wan:true,voice:true,narrate:true,mdx:true,editor:true,music:true},gpu:'Test'};
const errors=[],uploads=[],renders=[];
let saved;
function audio(s){
 const n=s*8000,b=Buffer.alloc(44+n*2);
 b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);
 b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(16000,28);
 b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);
 for(let i=0;i<n;i+=5)b.writeInt16LE(Math.floor(26000*(.56+.32*Math.sin(29*i/n)+.16*Math.cos(i/170))*Math.sin(i/19)),44+i*2);
 return b
}
const file=(name,s=9)=>({name:name+'.wav',mimeType:'audio/wav',buffer:audio(s)});
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--mute-audio']});
 try{
  const page=await browser.newPage({viewport:{width:1240,height:805}});
  page.setDefaultTimeout(6200);
  page.on('pageerror',e=>{errors.push(e.stack);console.error(e.stack)});
  await page.route('**/*',async route=>{
   const req=route.request(),{hostname,pathname:p,searchParams}=new URL(req.url());
   if(hostname!=='127.0.0.1'){errors.push('Unexpected host');return route.abort()}
   const send=json=>route.fulfill({json});
   if(p==='/')return route.fulfill({path:path.join(web,'index.html')});
   if(p==='/api/state')return send(state);
   if(p==='/api/projects'){
    const q=req.postDataJSON(),project={id:'1'.repeat(24),name:'Test'};
    if(q.action==='profiles')return send({items:q.kind==='voice'?[{id:refId,filename:'Take.wav',name:'Mara'}]:[]});
    return send({projects:[],project,draft:saved})
   }
   if(p==='/api/upload'){uploads.push(searchParams.get('name'));return send({id:String(uploads.length).padStart(32,'0')+'.wav'})}
   if(p==='/api/render'){
    const settings=req.postDataJSON();renders.push(settings);
    state.jobs=[{id,settings,status:'queued',progress:0}];return send({id})
   }
   if(p==='/api/cancel'){assert.equal(req.postDataJSON().id,id);state.jobs[0].status='stopped';return send({ok:true})}
   if(p.startsWith('/api/'))return send({items:[],projects:[],fonts:[],voices:[]});
   if(/^\/(media|asset)\/[\w.-]+$/.test(p)){
    const data=audio(p.includes(refId)?8:9),range=req.headers().range;
    if(range){
     const offset=Number(/bytes=(\d+)/.exec(range)?.[1]||0);
     return route.fulfill({status:206,contentType:'audio/wav',body:data.subarray(offset),headers:{'Accept-Ranges':'bytes','Content-Range':'bytes '+offset+'-'+(data.length-1)+'/'+data.length}})
    }
    return route.fulfill({contentType:'audio/wav',body:data,headers:{'Content-Length':String(data.length)}})
   }
   if(/^\/[\w.-]+$/.test(p)&&fs.existsSync(path.join(web,p.slice(1))))return route.fulfill({path:path.join(web,p.slice(1))});
   return route.fulfill({status:404})
  });
  const click=s=>page.click(s),visible=s=>page.waitForSelector(s,{state:'visible'}),refresh=()=>page.evaluate(()=>refresh());
  const photo=async name=>{
   if(process.env.VOCAL_SHOTS){await page.waitForTimeout(410);await page.screenshot({path:path.join(process.env.VOCAL_SHOTS,'vocal-'+name+'.png')})}
  };
  await page.goto('http://127.0.0.1:7002/');
  await click('#tools [data-tool=voice]');await visible('.vs-lead .vsPick');await photo('empty');
  assert.equal(await page.isDisabled('#voice-authorized'),true);
  await click('#go');assert.equal(uploads.length,0);
  await page.setInputFiles('#voice-source',file('Afterglow · Lead'));
  await page.setInputFiles('#voice-reference',file('Reference',14));await visible('.vs-sample .va-limit');
  await click('#go');assert.deepEqual(uploads,[]);
  await page.check('#voice-authorized');
  await page.setInputFiles('#voice-reference',{name:'wrong.exe',mimeType:'application/octet-stream',buffer:Buffer.of(0)});
  assert.equal(await page.isChecked('#voice-authorized'),true);
  await page.setInputFiles('#voice-reference',file('New reference'));
  assert.equal(await page.isChecked('#voice-authorized'),false);
  await click('.vs-sample .vsLink');
  await page.locator('#workBody').getByRole('button',{name:'Voice',exact:true}).first().click();
  await visible('.vs-sample .vsInfo strong:has-text("Mara")');
  assert.equal(await page.isChecked('#voice-authorized'),false);
  await page.check('#voice-authorized');
  await page.setInputFiles('#voice-backing',file('Afterglow · Music'));
  assert.equal(await page.isChecked('#voice-backing-on'),true);
  await page.uncheck('#voice-backing-on');await page.fill('#voice-seed','42');await click('[data-vocal-format=flac]');
  const dry=await page.evaluate(()=>toolPayload('voice'));
  assert.deepEqual(dry.assets.backing,[]);assert.equal(dry.seed,42);assert.equal(dry.format,'flac');
  assert.equal(dry.backingEnabled,undefined);assert.equal(dry.authorized,true);
  assert.deepEqual(uploads,['Afterglow · Lead.wav']);
  saved=await page.evaluate(()=>snapshot());
  assert.equal(saved.panels.voice.assets.backing.length,1);assert.equal(saved.panels.voice.authorized,undefined);
  await page.check('#voice-backing-on');await click('[data-vocal-format=wav]');
  await click('#go');await visible('.vsReport');
  assert.equal(renders.length,1);assert.equal(renders[0].assets.backing.length,1);
  assert.equal(renders[0].format,'wav');assert.equal(renders[0].assets.reference[0].id,refId);
  const job=state.jobs[0];Object.assign(job,{status:'rendering',progress:57});
  await refresh();assert.match(await page.innerText('.vsReport'),/57%/);
  Object.assign(job,{status:'done',file:'Afterglow · Take 01.wav'});await refresh();
  await page.waitForFunction(()=>document.querySelectorAll('.vocalStudio .va-samples').length===4);
  await page.evaluate(()=>document.querySelectorAll('.va-audio').forEach((a,i)=>a.currentTime=[2,3,2,2][i]));
  const dock='#vocalPlayer audio';
  assert.match(await page.innerText('.vsMeta'),/With backing/);
  await click('[data-vocal-side=original]');
  await page.waitForFunction(()=>document.querySelector('#vocalPlayer audio').currentTime>1.9);
  assert.equal(await page.getAttribute(dock,'src'),await page.getAttribute('.vs-lead audio','src'));
  await click('[data-vocal-side=converted]');await visible('#vocalPlayer .va-samples');await refresh();
  assert.equal(new URL(await page.getAttribute(dock,'src')).pathname,'/media/'+id);
  assert.equal(await page.getAttribute('.vsActions a','href'),'/media/'+id);
  await click('[aria-label="Send converted audio"]');await visible('.vsMenu button:has-text("Add to timeline")');
  await page.keyboard.press('Escape');await page.evaluate(()=>document.activeElement.blur());
  if(process.env.VOCAL_SHOTS)await page.waitForSelector('#toast',{state:'hidden'});
  for(const [width,height,theme] of [[1240,805,'dark'],[992,700,'dark'],[1280,800,'light'],[720,550,'dark'],[680,520,'light'],[1600,1000,'dark']]){
   await page.setViewportSize({width,height});await page.evaluate(t=>setTheme(t),theme);
   await photo(String(width));
   for(const sel of ['.vsPair','.vsCard','.vsHead','.vsBacking','.vsPlayer','.vsOptions','.vocalStudio']){
    const problem=await page.locator(sel).evaluateAll(nodes=>nodes.filter(el=>el.clientWidth===0||el.scrollWidth>el.clientWidth+2).map(el=>[el.className,el.scrollWidth,el.clientWidth]));
    assert.deepEqual(problem,[],width+' '+sel+' '+JSON.stringify(problem))
   }
   assert.ok(await page.locator('.vocalStudio').evaluate(n=>n.scrollHeight<=n.clientHeight+2),'unexpected scrolling at '+width)
  }
  await click('#libView');assert.equal(await page.locator('.vocalStudio audio').count(),0);
  await click('#createView');await visible('#vocalPlayer .va-samples');
  await page.setInputFiles('#voice-source',file('Other song'));assert.equal(await page.isVisible('.vsActions'),false);
  await click('[aria-label="Recent conversions"]');await click('.vsMenu button:has-text("Take 01")');
  await click('[data-vocal-side=original]');
  assert.equal(new URL(await page.getAttribute(dock,'src')).pathname,'/asset/'+job.settings.assets.source[0].id);
  await click('[aria-label="Use conversion settings"]');
  assert.equal(await page.isChecked('#voice-authorized'),false);assert.equal(await page.inputValue('#voice-format'),'wav');
  await click('.vs-lead .vsCaption .vsLink');await visible('#creative-operation');
  assert.equal(await page.inputValue('#creative-operation'),'stems');
  assert.equal(await page.evaluate(()=>StudioCreative.save('narrate').assets.source[0].id),job.settings.assets.source[0].id);
  await click('#tools [data-tool=voice]');await page.evaluate(()=>restoreProject('1'.repeat(24)));
  await visible('.vs-sample .vsInfo strong:has-text("Mara")');
  assert.equal(await page.isChecked('#voice-backing-on'),false);assert.equal(await page.isChecked('#voice-authorized'),false);
  assert.equal(await page.getAttribute('[data-vocal-format=flac]','aria-pressed'),'true');
  await assert.rejects(page.evaluate(()=>toolPayload('voice')),/permission/);
  job.status='rendering';await refresh();await page.evaluate(id=>choose(id),id);
  await click('.vsActions button:has-text("Cancel")');await visible('.vsReport:has-text("stopped")');
  await click('#reset');await visible('.vs-lead .vsPick');assert.equal(await page.locator('.vocalStudio audio').count(),0);
  await click('#tools [data-tool=faces]');await visible('.sv-upload');
  assert.equal(await page.locator('#go i:visible').count(),1);assert.deepEqual(errors,[]);
  console.log('Vocal Studio inputs, consent, Library, A/B, queue, backing, stems, projects and layout passed.')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
