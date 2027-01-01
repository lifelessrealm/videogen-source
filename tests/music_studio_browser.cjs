// Isolated local UI. Every request is mocked, including uploads and render jobs.
'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const web=path.join(__dirname,'..','site','studio','web');
const state={jobs:[],ready:true,available:Object.fromEntries(['music','edit','mdx','voice','wan','music_xl','music_xl_base','music_xl_sft','music_base','spleeter4'].map(k=>[k,true])),folder:'Music',gpu:'Test',free:100};
const errors=[],renders=[];
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage({viewport:{width:1360,height:850}});
  page.setDefaultTimeout(4000);
  page.on('pageerror',e=>errors.push(e.stack));
  await page.route('**/*',async route=>{
   const req=route.request(),{hostname,pathname}=new URL(req.url());
   if(hostname!=='127.0.0.1'){errors.push('Unexpected host');return route.abort()}
   if(pathname==='/')return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(web,'index.html'),'utf8').replace('__TOKEN__','test')});
   if(pathname==='/api/state')return route.fulfill({json:state});
   if(pathname==='/api/render'){
    renders.push(req.postDataJSON());return route.fulfill({json:{id:String(renders.length).padStart(24,'0')}})
   }
   if(pathname.startsWith('/media/')){
    const data=Buffer.alloc(16044);
    data.write('RIFF');data.writeUInt32LE(data.length-8,4);data.write('WAVEfmt ',8);
    data.writeUInt32LE(16,16);data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);
    data.writeUInt32LE(8000,24);data.writeUInt32LE(16000,28);data.writeUInt16LE(2,32);
    data.writeUInt16LE(16,34);data.write('data',36);data.writeUInt32LE(16000,40);
    const start=Number(/bytes=(\d+)/.exec(req.headers().range||'')?.[1]||0);
    return route.fulfill({status:206,contentType:'audio/wav',headers:{'accept-ranges':'bytes',
     'content-range':'bytes '+start+'-'+(data.length-1)+'/'+data.length},body:data.subarray(start)})
   }
   if(pathname==='/api/upload')return route.fulfill({json:{id:'a'.repeat(32)+'.wav'}});
   if(pathname.startsWith('/api/'))return route.fulfill({json:{items:[],projects:[]}});
   if(/^\/[\w.-]+$/.test(pathname)&&fs.existsSync(path.join(web,pathname.slice(1))))return route.fulfill({path:path.join(web,pathname.slice(1))});
   return route.fulfill({status:404})
  });
  await page.goto('http://127.0.0.1:7921/');
  await page.click('#tools [data-tool=music]');
  await page.fill('#music-prompt','Original ambient arrangement');
  assert.equal(await page.locator('.msSection').count(),2);
  await page.click('.msMode[data-mode=simple]');
  await page.fill('#music-lyrics','[Verse 1]\nOne\n\n[Chorus]\nTwo\n\n[Verse 2]\nThree\n\n[Chorus] x2');
  await page.click('.msMode[data-mode=advanced]');
  assert.equal(await page.locator('.msSection').count(),4);
  assert.equal(await page.locator('.msSection summary strong').last().textContent(),'Chorus ×2');
  await page.selectOption('.msSection[open] [aria-label=Singer]','male');
  await page.click('.msSection[open] [aria-label="Move down"]');
  assert.equal((await page.evaluate(()=>drafts.music.sections.value))[1].vocalStyle,'male');
  await page.click('.msSection[open] button:text("Copy")');
  assert.equal(await page.locator('.msSection').count(),5);
  await page.click('.msSection[open] button:text("Remove")');
  await page.locator('.msGrip').nth(2).dragTo(page.locator('.msSection summary').nth(3));
  assert.equal(await page.evaluate(()=>drafts.music.sections.value[3].lyrics),'Three');
  await page.click('button:text("Paste lyrics")');
  await page.fill('.msPaste textarea','One\n\nAgain\n\nTwo\n\nAgain');
  await page.click('.msPaste .msApply');
  assert.deepEqual(await page.evaluate(()=>drafts.music.sections.value.map(r=>r.type)),['Verse','Chorus','Verse','Chorus']);
  await page.click('.swSettings > summary');
  await page.selectOption('#music-musicModel','music_xl_sft');
  await page.selectOption('#music-format','flac');
  await page.click('.swChoice:text-is("3")');
  assert.equal(await page.textContent('#goText'),'Generate 3 takes');
  await page.click('summary:text("Singer & backing")');
  await page.click('.msChips [data-delivery=powerful]');
  await page.evaluate(()=>drafts.music.seed.value='4294967295');
  await page.click('#go');
  await page.waitForFunction(()=>!sending);
  assert.equal(renders.length,3);
  assert.deepEqual(renders.map(r=>r.seed),[4294967295,0,1]);
  assert.equal(renders[1].format,'flac');
  assert.equal(renders[1].musicModel,'music_xl_sft');
  assert.equal(renders[1].sections[1].type,'Chorus');
  assert.equal(renders[1].delivery,'powerful');
  await page.evaluate(async()=>{const copy=JSON.parse(JSON.stringify((await snapshot()).panels.music));loadPanel(copy)});
  assert.equal(await page.locator('.msSection').count(),4);
  await page.click('summary:text("Stem mixer")');
  assert.equal(await page.isVisible('#music-drumGain'),false);
  await page.selectOption('#music-separator','spleeter4');
  assert.equal(await page.isVisible('#music-drumGain'),true);
  assert.equal(await page.isVisible('#music-bedGain'),false);
  await page.fill('#music-drumGain','-6');
  await page.fill('#music-drumPan','-52');
  await page.fill('#music-leadPan','24');
  await page.click('.swSettings > summary');
  await page.selectOption('#music-stem','bass');
  const stems=await page.evaluate(()=>toolPayload('music'));
  assert.equal(stems.drumGain,-6);assert.equal(stems.stem,'bass');
  assert.equal(stems.separator,'spleeter4');
  assert.equal(stems.drumPan,-52);assert.equal(stems.leadPan,24);
  await page.selectOption('#music-separator','mdx');
  assert.equal(await page.inputValue('#music-stem'),'mix');
  assert.equal(await page.evaluate(async()=>(await toolPayload('music')).drumGain),0);
  assert.equal(await page.evaluate(async()=>(await toolPayload('music')).drumPan),0);
  await page.click('summary:text("Mix & mastering")');
  await page.click('summary:text("EQ, compression & reverb")');
  await page.fill('#music-eqMid','-4');
  await page.fill('#music-reverb','30');
  await page.fill('#music-compression','48');
  const mastered=await page.evaluate(()=>toolPayload('music'));
  assert.equal(mastered.eqMid,-4);assert.equal(mastered.reverb,30);assert.equal(mastered.compression,48);
  await page.click('button:text("Reset processing")');
  assert.equal(await page.inputValue('#music-reverb'),'0');
  await page.setInputFiles('#music-reference',{name:'sample.wav',mimeType:'audio/wav',buffer:Buffer.alloc(400)});
  const denied=await page.evaluate(async()=>{try{await toolPayload('music');return ''}catch(e){return e.message}});
  assert.match(denied,/permission/);
  await page.check('#music-authorized');
  assert.equal(await page.evaluate(async()=>(await toolPayload('music')).authorized),true);
  await page.evaluate(()=>loadPanel({model:'music',prompt:'Mix',musicOperation:'remix',musicModel:'edit',assets:{source:[{id:'b'.repeat(32)+'.wav',name:'mix.wav'}],reference:[{id:'a'.repeat(32)+'.wav',name:'reference.wav'}]}}));
  assert.equal(await page.isChecked('#music-authorized'),false);
  assert.equal(await page.isVisible('#music-lyrics'),false);
  assert.equal(await page.isVisible('#music-duration'),false);
  await page.selectOption('#music-musicOperation','replace');
  assert.equal(await page.isVisible('#music-regionStart'),true);
  for(const width of [1030,1360]){
   await page.setViewportSize({width,height:800});
   await page.click('.msMode[data-mode=advanced]');
   for(const theme of ['light','dark']){
    await page.evaluate(t=>setTheme(t),theme);
    const widths=await page.evaluate(()=>{const panel=document.querySelector('.msPanel');return [panel.scrollWidth-panel.clientWidth,document.documentElement.scrollWidth-innerWidth]});
    assert.ok(widths.every(w=>w<=1),'overflow '+widths+' at '+width)
   }
  }
  state.jobs=[1,2].map(take=>({id:String(take).repeat(24),file:'mix'+take+'.wav',status:'done',
   settings:{model:'music',take,prompt:'Studio test',seed:take,bpm:120}}));
  await page.evaluate(async()=>{await refresh();choose(state.jobs[0].id)});
  await page.click('#songDock .sp-more');await page.click('#songDock .sp-option:text("Compare takes")');
  await page.waitForFunction(()=>document.querySelector('.takeDialog audio')?.readyState>=1);
  await page.evaluate(()=>document.querySelector('.takeDialog audio').currentTime=.35);
  await page.waitForFunction(()=>{const a=document.querySelector('.takeDialog audio');return a.currentTime>.3&&!a.seeking});
  await page.getByRole('button',{name:'B',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('.takeDialog audio')?.currentTime>.3);
  assert.match(await page.locator('.takeDialog audio').getAttribute('src'),/2222$/);
  await page.getByRole('button',{name:'Use in mixer',exact:true}).click();
  assert.equal(await page.inputValue('#music-musicOperation'),'remix');
  assert.equal(await page.evaluate(()=>attachments.music.source.items[0].id),'job.'+'2'.repeat(24));
  // Editing Text after reopening must never bring back an earlier draft.
  await page.evaluate(()=>loadPanel({model:'music',assets:{},prompt:'Session',musicMode:'advanced',
   sections:[{type:'Verse',lyrics:'First',vocalStyle:'male'},{type:'Chorus',lyrics:'Again',repeat:2,delivery:'powerful'},
    {type:'Chorus',lyrics:''}]}));
  await page.click('.msMode[data-mode=simple]');
  const plain=await page.inputValue('#music-lyrics');
  assert.match(plain,/\[Chorus\] x2/);
  await page.fill('#music-lyrics',plain.replace('First','Second'));
  await page.evaluate(async()=>loadPanel(JSON.parse(JSON.stringify((await snapshot()).panels.music))));
  await page.click('.msMode[data-mode=advanced]');
  const arranged=await page.evaluate(()=>drafts.music.sections.value);
  assert.equal(arranged[0].lyrics,'Second');assert.equal(arranged[0].vocalStyle,'male');
  assert.equal(arranged[1].repeat,2);assert.equal(arranged[1].delivery,'powerful');
  assert.equal(arranged[2].lyrics,'');
  assert.equal((await page.evaluate(()=>StudioMusic.words())).split('Again').length-1,3);
  await page.click('.msSection[open] [aria-label="Remove"]');
  await page.click('[aria-label="Undo lyric edit"]');
  assert.equal(await page.locator('.msSection').count(),3);
  await page.click('[aria-label="Redo lyric edit"]');
  await page.click('.msSection[open] [aria-label="Remove"]');
  await page.click('.msSection[open] [aria-label="Remove"]');
  await page.evaluate(async()=>loadPanel(JSON.parse(JSON.stringify((await snapshot()).panels.music))));
  assert.equal(await page.locator('.msSection').count(),0);
  const empty=await page.evaluate(()=>toolPayload('music'));
  assert.deepEqual(empty.sections,[]);assert.equal(empty.lyrics,'');
  await page.click('.msMode[data-mode=simple]');
  const over='[Verse]\nMore\n'.repeat(25);
  await page.fill('#music-lyrics',over);
  await page.click('.msMode[data-mode=advanced]');
  assert.equal(await page.inputValue('#music-lyrics'),over);
  assert.equal(await page.isVisible('#music-lyrics'),true);
  await page.click('#libView');
  assert.equal(await page.evaluate(()=>$('songAudio').paused),true);
  await page.click('#createView');await page.waitForSelector('#songDock .sp-bar');
  assert.deepEqual(errors,[]);
  console.log('Music UI passed including advanced arrangement, seed wrap, reusable drafts, explicit voice consent and responsive themes.');
 }catch(e){console.error(errors);throw e}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
