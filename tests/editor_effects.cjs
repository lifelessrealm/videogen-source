// Run with Node + Playwright. Synthetic test patterns only, no server or models.
'use strict';
const path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {execFileSync}=require('node:child_process');
const {existsSync}=require('node:fs');
const web=path.join(__dirname,'..','site','studio','web');
const png=execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=480x270:d=1','-frames:v','1','-c:v','png','-f','image2pipe','pipe:1'],{windowsHide:true});
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:768}}),errors=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   const url=new URL(route.request().url()).pathname;
   if(url==='/api/state')return route.fulfill({json:{ready:true,gpu:'Desktop',error:'',jobs:[],available:{editor:true}}});
   if(url.startsWith('/asset/'))return route.fulfill({body:png,contentType:'image/png'});
   if(url.startsWith('/api/'))return route.fulfill({json:{fonts:[],projects:[],items:[]}});
   if(url==='/')return route.fulfill({path:path.join(web,'index.html')});
   if(/^\/[\w.-]+$/.test(url)&&existsSync(path.join(web,url.slice(1))))return route.fulfill({path:path.join(web,url.slice(1))});
   return route.abort();
  });
  await page.goto('http://127.0.0.1:7828/');
  await page.click('#tools [data-tool=editor]');
  await page.evaluate(()=>StudioEditor.load({assets:{visuals:[1,2].map(n=>({id:String(n).repeat(32)+'.png',name:'Sample.png',seconds:2})),sound:[]}}));
  const save=()=>page.evaluate(()=>StudioEditor.save());
  const click=id=>page.click('#timeline-'+id);
  const input=(id,value)=>page.locator('#timeline-'+id).evaluate((n,v)=>{
   n.value=v;n.dispatchEvent(new Event('input'));n.dispatchEvent(new Event('change'));
  },value);
  await page.click('#timeline-motion > summary');
  await click('motion-right');await input('seek',.8);await click('key-add');
  await input('key-zoom',192);await input('key-x',42);await input('key-y',63);await input('key-time',50);
  await page.selectOption('#timeline-easing','linear');
  const clip=(await save()).assets.visuals[0];
  assert.equal(clip.easing,'linear');
  assert.deepEqual(clip.keyframes[1],{at:50,zoom:192,x:42,y:63});
  await click('key-1');
  const motion=await page.locator('.tl-camera img').first().evaluate(n=>n.style.transform);
  assert.match(motion,/scale\(1.92\)/);
  assert.equal(await page.locator('.tl-key-mark').count(),3);
  assert.ok(await page.locator('#timeline-motion').evaluate(n=>n.scrollWidth<=n.clientWidth+1));
  await click('key-delete');assert.equal((await save()).assets.visuals[0].keyframes.length,2);
  await click('undo');assert.equal((await save()).assets.visuals[0].keyframes.length,3);
  await click('duplicate');await input('key-zoom',170);
  assert.equal((await save()).assets.visuals[0].keyframes[0].zoom,145);
  await click('remove');await page.click('.tl-visual .tl-block:first-child');
  await input('seek',1);await click('split');
  const [left,right]=(await save()).assets.visuals;
  assert.equal(left.keyframes.at(-1).zoom,right.keyframes[0].zoom);
  await click('undo');
  const transitions=['dissolve','hblur','fadegrays','diagtl','vertopen','rectcrop','hlslice','squeezeh','hlwind','wipetr'];
  for(const k of transitions){
   await page.selectOption('#timeline-transition',k);
   await input('seek',1.72);
   const active=await page.locator('#timeline-canvas').evaluate(n=>Array.from(n.querySelectorAll(':scope > .tl-camera,:scope > img')).some(e=>{
    const s=e.style;
    return s.maskImage!=='none'||s.clipPath!=='none'||s.transform!=='none'||s.filter.includes('url')||s.filter.includes('grayscale');
   }));
   assert.ok(active,k);
  }
  await input('seek',.1);await click('title');
  for(const k of ['focus','tracking','flip','stamp','swing','elastic','drift','wipe','words','pulse']){
   await page.selectOption('#timeline-animation',k);
   const sample=await page.evaluate(()=>{
    const original=window.requestAnimationFrame;
    let step;
    try{
     window.requestAnimationFrame=fn=>{step=fn;return -1};
     document.getElementById('timeline-preview-animation').click();
     step(performance.now()+105);
     const n=document.querySelector('.tl-cue');
     const sample={motion:n.style.transform,gap:n.style.letterSpacing,mask:n.style.clipPath,words:n.childElementCount};
     window.StudioEditor.leave();
     return sample;
    }finally{window.requestAnimationFrame=original}
   });
   assert.ok(sample.motion!=='none'||sample.gap||sample.mask||sample.words,k);
   assert.equal((await save()).captions[0].animation,k);
  }
  assert.deepEqual(errors,[]);
  console.log('Editor motion paths, split, duplicate, undo, transitions and animated captions passed.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
