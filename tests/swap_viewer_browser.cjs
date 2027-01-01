// Isolated Chromium and synthetic local video. Requires Playwright and ffmpeg on PATH or FFMPEG_PATH.
'use strict';
const {chromium}=require('playwright');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict'),path=require('node:path');
const web=path.join(__dirname,'..','site','studio','web');
const html='<!doctype html><html data-theme="dark"><meta charset="utf-8">'+
 '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/swap-viewer.css">'+
 '<body style="padding:18px"><main id="create"><div class="glass" style="width:max-content;padding:14px;border-radius:17px">'+
 '<div id="host" style="width:542px;height:484px"></div></div><button hidden id="faces-source"></button></main>'+
 '<script src="/swap-viewer.js"></script><script src="/fixture.js"></script></body></html>';
const fixture="const host=document.querySelector('#host'), viewer=SwapViewer.mount(host);"+
 "const input=document.getElementById('faces-source');let picks=0;input.onclick=()=>picks++;"+
 "const before={url:'/asset/clip.webm',name:'original.webm'},after={url:'/media/result',name:'swap.webm'};"+
 "const still=color=>{const c=document.createElement('canvas');c.width=160;c.height=100;const ctx=c.getContext('2d');"+
 "ctx.fillStyle=color;ctx.fillRect(0,0,160,100);return new Promise(ok=>c.toBlob(blob=>ok({url:URL.createObjectURL(blob),name:'sample.png'})))};"+
 "const videos=()=>Array.from(host.querySelectorAll('video'));viewer.sync({});";
function clip(negative){
 return execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x200:r=20',
  '-f','lavfi','-i','anullsrc=r=48000:cl=mono','-t','4','-vf',negative?'negate':'null','-c:v','libvpx',
  '-g','10','-deadline','realtime','-c:a','libopus','-f','webm','-live','0','-'],{windowsHide:true})
}
const errors=[],source=clip(false),result=clip(true);
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--mute-audio']});
 try{
  const page=await browser.newPage({viewport:{width:1750,height:1120}});
  page.setDefaultTimeout(6500);
  // Detect detached-panel retention when Use settings or reset replaces a host.
  await page.addInitScript(()=>{
   const watchers=new Set(),listeners={play:new Set(),visibilitychange:new Set()};
   for(const name of ['ResizeObserver','IntersectionObserver']){
    window[name]=class extends window[name]{
     observe(target,...args){watchers.add(this);return super.observe(target,...args)}
     disconnect(){watchers.delete(this);return super.disconnect()}
    }
   }
   for(const method of ['addEventListener','removeEventListener']){
    const original=document[method];
    document[method]=function(type,listener,...args){
     listeners[type]?.[method==='addEventListener'?'add':'delete'](listener);
     return original.call(this,type,listener,...args)
    }
   }
   window.globalCounts=()=>[listeners.play.size,listeners.visibilitychange.size,watchers.size]
  });
  page.on('pageerror',e=>errors.push(e.stack));
  page.on('console',m=>{if(m.type()==='error'&&m.text().includes('Content Security Policy'))errors.push(m.text())});
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(url.hostname!=='127.0.0.1'){errors.push('External request');return route.abort()}
   if(p==='/')return route.fulfill({contentType:'text/html',body:html,headers:{'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' blob:;" }});
   if(p==='/fixture.js')return route.fulfill({contentType:'text/javascript',body:fixture});
   if(['/style.css','/swap-viewer.css','/swap-viewer.js'].includes(p))return route.fulfill({path:path.join(web,p.slice(1))});
   if(p==='/asset/clip.webm'||p==='/media/result'){
    const media=p.startsWith('/asset/')?source:result,range=req.headers().range;
    const start=Number(range?.match(/bytes=(\d+)/)?.[1]||0),data=media.subarray(start);
    const headers={'Content-Length':String(data.length),'Accept-Ranges':'bytes'};
    if(range)headers['Content-Range']='bytes '+start+'-'+(media.length-1)+'/'+media.length;
    return route.fulfill({status:range?206:200,headers,contentType:'video/webm',body:data})
   }
   return route.fulfill({status:404})
  });
  await page.goto('http://127.0.0.1:9347/');
  assert.deepEqual(await page.evaluate(()=>globalCounts()),[1,1,2]);
  assert.equal(await page.evaluate(()=>viewer===SwapViewer.mount(host)),true);
  await page.click('.sv-upload');
  assert.equal(await page.evaluate(()=>picks),1);
  await page.evaluate(()=>viewer.sync({result:{name:'outside.png',url:'https://example.invalid/external.png'}}));
  assert.equal(await page.locator('.sv-stage img').count(),0);
  await page.evaluate(async()=>{
   window.original=await still('#c52737');window.edited=await still('#2589bf');
   viewer.sync({source:original})
  });
  await page.waitForSelector('.sv-stage img');
  assert.equal(await page.isVisible('.sv-player'),false);
  assert.equal(await page.getByRole('button',{name:'Split',exact:true}).isEnabled(),false);
  await page.evaluate(()=>viewer.sync({source:original,result:edited}));
  await page.waitForSelector('.sv-wipe');
  for(const [name,index] of [['Original',0],['Swap',1]]){
   await page.getByRole('button',{name,exact:true}).click();
   assert.deepEqual(await page.evaluate(()=>Array.from(host.querySelectorAll('.sv-layer'),e=>!e.hidden)),[index===0,index===1])
  }
  await page.getByRole('button',{name:'Split',exact:true}).click();
  const bounds=await page.locator('.sv-stage').boundingBox(),y=bounds.y+bounds.height*.68;
  await page.mouse.move(bounds.x+bounds.width/2,y);await page.mouse.down();
  await page.mouse.move(bounds.x+bounds.width*.74,y);await page.mouse.up();
  assert.equal(await page.inputValue('.sv-divider'),'74');
  await page.locator('.sv-divider').press('ArrowLeft');
  assert.equal(await page.inputValue('.sv-divider'),'73');
  assert.match(await page.evaluate(()=>getComputedStyle(document.querySelector('.sv-layer')).clipPath),/27%/);
  await page.click('.sv-zoom');
  await page.mouse.move(bounds.x+40,y);await page.mouse.down();await page.mouse.move(bounds.x+85,y-8);await page.mouse.up();
  const transforms=await page.evaluate(()=>Array.from(host.querySelectorAll('img'),e=>getComputedStyle(e).transform));
  assert.equal(transforms[0],transforms[1]);assert.match(transforms[0],/^matrix\(2, 0, 0, 2, 45, -8\)/);
  await page.click('.sv-zoom');await page.click('.sv-zoom');
  await page.evaluate(()=>viewer.sync({source:{name:'missing.jpg',url:'/missing.jpg'},result:edited}));
  await page.waitForSelector('.sv-note');assert.match(await page.innerText('.sv-note'),/Original unavailable/);
  await page.evaluate(()=>{viewer.sync({source:original});viewer.sync({result:after});viewer.sync({source:before,result:after})});
  await page.waitForSelector('.sv-wipe');
  await page.waitForFunction(()=>document.querySelectorAll('.sv-sampled').length>=5);
  assert.ok(await page.evaluate(()=>videos().every(e=>e.paused)&&videos()[1].muted&&!videos()[0].muted));
  assert.ok(await page.evaluate(()=>{
   const frames=Array.from(host.querySelectorAll('canvas.sv-sampled'),e=>e.toDataURL());
   return new Set(frames).size>3
  }));
  await page.locator('.sv-seek').fill('1.2');
  await page.waitForFunction(()=>videos().every(e=>Math.abs(e.currentTime-1.2)<.04&&!e.seeking));
  await page.click('.sv-play');
  await page.waitForFunction(()=>videos().every(e=>!e.paused&&e.currentTime>1.32));
  assert.equal(await page.evaluate(()=>{
   const nodes=videos();for(let i=0;i<20;i++)viewer.sync({source:{...before},result:{...after}});
   return nodes.every((n,i)=>videos()[i]===n&&!n.paused)&&Math.abs(nodes[0].currentTime-nodes[1].currentTime)<.11
  }),true);
  await page.click('.sv-audio');
  assert.equal(await page.evaluate(()=>videos().every(e=>e.muted)),true);
  await page.click('.sv-audio');await page.click('.sv-play');
  assert.ok(await page.evaluate(()=>videos().every(e=>e.paused)&&videos()[1].muted));
  for(const [w,h] of [[285,260],[285,360],[390,390],[542,484],[795,532],[1600,1000]]){
   for(const theme of ['light','dark']){
    const layout=await page.evaluate(([w,h,theme])=>{
     host.style.width=w+'px';host.style.height=h+'px';document.documentElement.dataset.theme=theme;
     const root=document.querySelector('.sv-root');
     return [root.scrollWidth-w,root.scrollHeight-h,root.querySelector('.sv-stage').clientHeight]
    },[w,h,theme]);
    assert.ok(layout[0]<=1&&layout[1]<=1&&layout[2]>=140,'Unexpected size '+layout+' at '+w+'×'+h)
   }
  }
  await page.evaluate(()=>viewer.sync({result:after}));
  await page.waitForSelector('.sv-note');assert.equal(await page.evaluate(()=>videos().length===1&&!videos()[0].muted),true);
  await page.click('.sv-play');await page.waitForFunction(()=>!videos()[0].paused);
  await page.evaluate(()=>host.hidden=true);
  await page.waitForFunction(()=>videos()[0].paused);
  await page.evaluate(()=>{host.hidden=false;window.old=videos()[0];viewer.leave();viewer.leave()});
  assert.ok(await page.evaluate(()=>old.paused&&!old.hasAttribute('src')&&!videos().length&&!host.querySelector('canvas')));
  assert.deepEqual(await page.evaluate(()=>globalCounts()),[0,0,0]);
  await page.evaluate(()=>{
   for(let n=0;n<5;n++){
    const wrapper=document.createElement('div');host.after(wrapper);
    const temporary=SwapViewer.mount(wrapper);
    temporary.sync({source:original,result:edited});temporary.leave();wrapper.remove()
   }
  });
  assert.deepEqual(await page.evaluate(()=>globalCounts()),[0,0,0]);
  await page.evaluate(()=>viewer.sync({source:before}));
  await page.waitForSelector('.sv-player');
  assert.deepEqual(await page.evaluate(()=>globalCounts()),[1,1,2]);
  assert.ok(await page.evaluate(()=>videos().length===1&&videos()[0].paused));
  await page.evaluate(()=>{viewer.sync({});viewer.leave()});
  assert.deepEqual(await page.evaluate(()=>globalCounts()),[0,0,0]);
  assert.deepEqual(errors,[]);
  console.log('Swap viewer passed still, zoom, wipe, video playback, thumbnails, seek, audio, error, lifecycle and layout checks.')
 }catch(e){console.error(errors);throw e}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
