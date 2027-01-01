// Browser exercises with synthetic fixtures only. Requires Playwright and ffmpeg.
'use strict';
const path=require('node:path'), assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const generate=(source,...params)=>execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi','-i',source,...params,'pipe:1'],
 {windowsHide:true,maxBuffer:8*1024*1024});
const files=[
 {name:'Grid.mp4',mimeType:'video/mp4',buffer:generate('testsrc2=s=480x270:r=24:d=4','-c:v','libx264','-movflags','frag_keyframe+empty_moov','-f','mp4')},
 {name:'Ocean.png',mimeType:'image/png',buffer:generate('color=c=0x314d69:s=640x360','-frames:v','1','-c:v','png','-f','image2pipe')},
 {name:'Voice.wav',mimeType:'audio/wav',buffer:generate('anullsrc=r=16000:cl=mono:d=3','-f','wav')}
];
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1520,height:950}}),errors=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   const u=new URL(route.request().url()),url=u.pathname;
   if(url==='/api/state')return route.fulfill({json:{ready:true,gpu:'Desktop',error:'',jobs:[],available:{editor:true}}});
   if(url==='/api/upload'){
    const name=u.searchParams.get('name'),idx=files.findIndex(f=>f.name===name);
    return route.fulfill({json:{id:String(idx).repeat(32)+path.extname(name),name}});
   }
   if(url.startsWith('/asset/')){
    const f=files[+url[7]];
    return route.fulfill({body:f.buffer,contentType:f.mimeType});
   }
   if(url.startsWith('/api/'))return route.fulfill({json:{projects:[],items:[]}});
   if(url==='/')return route.fulfill({path:path.join(web,'index.html')});
   if(/^\/[\w.-]+$/.test(url))return route.fulfill({path:path.join(web,url.slice(1))});
   return route.abort();
  });
  await page.goto('http://127.0.0.1:7828/');
  await page.click('#tools [data-tool=editor]');
  const save=()=>page.evaluate(()=>StudioEditor.save());
  const click=id=>page.click('#timeline-'+id);
  const select=(id,value)=>page.selectOption('#timeline-'+id,value);
  const slider=(id,value)=>page.locator('#timeline-'+id).evaluate((ctrl,n)=>{
   ctrl.value=n;ctrl.dispatchEvent(new Event('input'));ctrl.dispatchEvent(new Event('change'));
  },value);
  await page.setInputFiles('#timeline-import',files);
  await page.waitForSelector('.tl-sound .tl-block');
  await slider('volume',87);await click('clip-mute');
  assert.equal((await save()).assets.sound[0].muted,true);
  await click('clip-mute');await select('role','effects');
  await slider('masterVolume',68);
  assert.equal((await save()).masterVolume,68);
  await click('mute');assert.equal((await save()).muted,true);await click('mute');
  await page.click('.tl-visual .tl-block:first-child');
  // Navigation should only change the view. Boundaries are measured in source
  // time, and every drag or frame nudge is a single undoable edit.
  const initial=await save();
  await page.waitForFunction(()=>{
   const film=document.querySelector('.tl-media-film');
   return film?.width&&film.getContext('2d').getImageData(1,1,1,1).data[3]===255&&
     document.querySelector('.tl-media-wave path')?.getAttribute('d').split('M').length>10;
  });
  await click('zoom-in');await click('zoom-in');
  const map=await page.locator('#timeline-overview').boundingBox();
  await page.mouse.click(map.x+map.width*.82,map.y+map.height/2);
  assert.equal(await page.locator('#timeline-zoom').inputValue(),'3');
  assert.ok(await page.locator('#timeline-tracks').evaluate(n=>n.scrollLeft>n.clientWidth));
  assert.match(await page.locator('.tl-selected').textContent(),/Ocean/);
  await click('prev');await click('prev');
  assert.match(await page.locator('.tl-selected').textContent(),/Grid/);
  await click('next');await click('prev');await click('fit-view');
  assert.deepEqual(await save(),initial);
  const drag=async(from,to)=>{
   await page.mouse.move(from.x+from.width/2,from.y+from.height/2);
   await page.mouse.down();await page.mouse.move(to.x,to.y,{steps:10});await page.mouse.up();
  };
  const bar=await page.locator('.tl-range').boundingBox();
  await drag(await page.locator('#timeline-grip-in').boundingBox(),{x:bar.x+bar.width/4+6,y:bar.y+15});
  const trimmed=(await save()).assets.visuals[0];
  assert.ok(Math.abs(trimmed.trim-1)<.025&&Math.abs(trimmed.seconds-3)<.025);
  await click('undo');assert.deepEqual(await save(),initial);
  await click('out-less');assert.equal((await save()).assets.visuals[0].seconds,3.967);
  await click('undo');
  const tiles=page.locator('.tl-visual .tl-block'),secondBox=await tiles.nth(1).boundingBox();
  await drag(await tiles.first().boundingBox(),{x:secondBox.x+secondBox.width/2,y:secondBox.y+18});
  assert.equal((await save()).assets.visuals[0].name,'Ocean.png');
  await click('undo');assert.deepEqual(await save(),initial);
  await tiles.first().click();await click('tab-text');
  assert.equal((await save()).captions.length,1);
  const titled=await save();
  await click('show-text');assert.ok(await page.locator('.tl-cue').first().isHidden());
  assert.deepEqual(await page.evaluate(()=>StudioEditor.payload()),titled);
  await click('show-text');await click('undo');await tiles.first().click();
  assert.deepEqual(await save(),initial);
  await click('tab-look');assert.ok(await page.locator('#timeline-look').evaluate(n=>n===document.activeElement));
  await select('speed','2');
  assert.equal((await save()).assets.visuals[0].seconds,2);
  await select('look','cinema');
  await select('transition','wipeleft');
  await slider('seek',1.75);
  assert.match(await page.locator('#timeline-canvas img').evaluate(n=>n.style.clipPath),/inset/);
  await page.click('.tl-cut');
  await select('incoming','circleopen');
  await click('preview-transition');await page.waitForTimeout(750);await click('play');
  assert.equal((await save()).assets.visuals[1].transition,'circleopen');
  await slider('zoom',4);
  assert.ok(await page.locator('#timeline-tracks').evaluate(e=>e.scrollWidth>3*e.clientWidth));
  await click('fit-view');
  await page.evaluate(()=>{
   window.TimelineSpeech={open({project,onCues}){
    if(project.masterVolume!==68)throw Error('Wrong project');
    onCues(StudioEditor.parseSRT('1\n00:00:02,000 --> 00:00:03,500\nMeet the ocean\n\n2\n00:00:03,500 --> 00:00:04,800\nA new day'));
   }};
  });
  await click('auto-captions');
  assert.equal((await save()).captions.length,2);
  await click('undo');assert.equal((await save()).captions.length,0);
  await click('redo');await page.click('.tl-captions .tl-block:first-child');
  await page.click('[data-style="Punch"]');
  await select('animation','bounce');
  const cue=await page.locator('.tl-cue').boundingBox();
  await page.mouse.move(cue.x+cue.width/2,cue.y+cue.height/2);
  await page.mouse.down();await page.mouse.move(cue.x+cue.width/2+40,cue.y-70,{steps:8});await page.mouse.up();
  await page.waitForFunction(()=>StudioEditor.save().captions[0].y<80);
  await click('apply-all');
  const [a,b]=(await save()).captions;
  assert.equal(a.color,'#ffe65a');assert.equal(a.x,b.x);assert.equal(b.animation,'bounce');
  assert.notEqual(a.text,b.text);
  const transparent=page.locator('#timeline-color + .tl-clear-color');
  const assertColor=async(value)=>{
   const [first,second]=(await save()).captions;
   assert.equal(first.color,value);
   assert.equal(second.color,'#ffe65a');
   assert.equal(await transparent.getAttribute('aria-pressed'),String(value==='transparent'));
   assert.equal(await page.locator('#timeline-color').inputValue(),'#ffe65a');
   const shown=await page.locator('.tl-cue').first().evaluate(n=>getComputedStyle(n).color);
   assert.equal(shown,value==='transparent'?'rgba(0, 0, 0, 0)':'rgb(255, 230, 90)');
  };
  await transparent.click();await assertColor('transparent');
  await transparent.click();await assertColor('#ffe65a');
  await click('undo');await assertColor('transparent');
  await click('undo');await assertColor('#ffe65a');
  await click('redo');await assertColor('transparent');
  await click('redo');await assertColor('#ffe65a');
  if(process.env.EDITOR_SCREEN)await page.screenshot({path:process.env.EDITOR_SCREEN});
  await page.setViewportSize({width:1366,height:768});
  await page.click('.tl-visual .tl-block:first-child');
  await slider('seek',1);
  await page.evaluate(()=>document.activeElement.blur());
  await page.keyboard.press('s');
  assert.equal((await save()).assets.visuals.length,3);
  assert.equal((await save()).assets.visuals[1].trim,2);
  await page.keyboard.press('Control+z');
  assert.equal((await save()).assets.visuals.length,2);
  const payload=await page.evaluate(()=>StudioEditor.payload());
  assert.equal(payload.assets.sound[0].volume,87);
  await page.evaluate(()=>StudioEditor.load({...StudioEditor.save(),autoCaption:{}}));
  assert.ok(!('autoCaption' in await save()));
  assert.deepEqual(errors,[]);
  console.log('Timeline imports, mix, speed, cuts, zoom, captions, drag, style, split and undo passed');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
