// Standalone transport contract. Headless, muted, synthetic PCM only. No studio or model process.
'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const web=path.join(__dirname,'..','site','studio','web');
const errors=[],requests=[];
function fixture(){
 const n=8000*9,out=Buffer.alloc(44+n*2);
 out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);
 out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(8000,24);out.writeUInt32LE(16000,28);
 out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(n*2,40);
 // Sparse impulses with a silent interval, so a fabricated waveform cannot pass.
 for(let i=0;i<n;i+=31)if(i<24000||i>40000)out.writeInt16LE(2500+i%12000,44+i*2);
 return out
}
const html='<!doctype html><html data-theme="dark"><meta charset="utf-8"><link rel="stylesheet" href="/style.css">'+
 '<link rel="stylesheet" href="/song-player.css"><body style="display:block;padding:8px"><main id="create" style="display:block;height:auto">'+
 '<section id="songDock"></section><audio id="alternate"></audio></main><script src="/song-player.js"></script><script>'+
 'const el=(tag,c,t)=>{const n=document.createElement(tag);if(c)n.className=c;if(t!==undefined)n.textContent=t;return n};'+
 'const calls=[],messages=[],glyph=k=>el("i"),notice=m=>messages.push(m),api=async(...p)=>calls.push(p),refresh=async()=>SongPlayer.sync();'+
 'const make=(take,status="done",prompt="Night Drive")=>({settings:{take,prompt,seed:41+take,duration:9,model:"music"},id:String(take).padStart(24,"0"),file:"sample"+take+".wav",created:1000+take,status,message:"Fixture",progress:40});'+
 'let state={jobs:[]},active=null;const getJob=()=>state.jobs.find(j=>j.id===active&&!j.hiddenLibrary),live=j=>["rendering","queued","stopping"].includes(j.status);'+
 'const attachments={music:{source:{items:[]}}},choose=id=>{active=id;SongPlayer.sync()},loadPanel=s=>calls.push(["reuse",s]),compareTakes=j=>calls.push(["compare",j]);'+
 'window.StudioDirector={open:j=>calls.push(["director",j.id])};const host=document.querySelector("#songDock");SongPlayer.mount(host);SongPlayer.mount(host);SongPlayer.sync();'+
 'const player=document.getElementById("songAudio");</script></body></html>';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--mute-audio']});
 try{
  const page=await browser.newPage({viewport:{width:1040,height:520}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.stack));
  await page.route('**/*',async route=>{
   const req=route.request(),{hostname,pathname}=new URL(req.url());
   if(hostname!=='127.0.0.1'){errors.push('Unexpected network request');return route.abort()}
   if(pathname==='/')return route.fulfill({contentType:'text/html',body:html,
    headers:{'Content-Security-Policy':"connect-src 'self'; media-src 'self' blob:"}});
   if(/^\/(?:song-player\.(?:js|css)|style.css)$/.test(pathname))return route.fulfill({path:path.join(web,pathname.slice(1))});
   if(/^\/(?:media|asset)\/[\w.-]+$/.test(pathname)){
    requests.push(pathname);
    if(pathname.endsWith('9'))return route.fulfill({status:404});
    const data=fixture(),r=req.headers().range;
    if(r){
     const offset=+(r.match(/bytes=(\d+)/)?.[1]||0);
     return route.fulfill({status:206,contentType:'audio/wav',body:data.subarray(offset),headers:{'Accept-Ranges':'bytes','Content-Range':'bytes '+offset+'-'+(data.length-1)+'/'+data.length}})
    }
    return route.fulfill({contentType:'audio/wav',body:data,headers:{'Content-Length':String(data.length)}})
   }
   return route.fulfill({status:404})
  });
  await page.goto('http://127.0.0.1:7717/');
  assert.equal(await page.locator('#songDock audio').count(),1);
  assert.equal(await page.isVisible('.sp-play'),false);
  assert.equal(await page.locator('.sp-samples').count(),0);
  await page.evaluate(()=>{state.jobs=[make(2),make(1)];choose(state.jobs[1].id)});
  await page.waitForSelector('.sp-samples');
  assert.equal(await page.evaluate(()=>player.paused),true);
  assert.equal(await page.evaluate(()=>player.duration),9);
  assert.ok(await page.evaluate(()=>{
   const wave=document.querySelector('.sp-wave path'),width=wave.closest('svg').viewBox.baseVal.width;
   const xs=Array.from(wave.getAttribute('d').matchAll(/M([\d.]+)/g),m=>+m[1]/width);
   return xs.length>12&&xs.every(x=>x<.36||x>.53)
  }));
  for(const width of [475,580,680,870,980,1320,2200]){
   for(const theme of ['dark','light']){
    const sizes=await page.evaluate(([w,t])=>{
     host.style.width=w+'px';document.documentElement.dataset.theme=t;
     const row=host.querySelector('.sp-bar');return [row.scrollWidth-row.clientWidth,row.offsetHeight,host.querySelector('.sp-track').offsetWidth]
    },[width,theme]);
    assert.ok(sizes[0]<=1&&sizes[1]<=88&&sizes[1]>=60&&sizes[2]>=45,'width '+width+' metrics '+sizes)
   }
  }
  await page.evaluate(()=>host.style.width='920px');
  await page.locator('.sp-seek').fill('3.2');
  await page.locator('.sp-side').nth(1).click();
  await page.waitForFunction(()=>player.readyState>=1&&player.src.endsWith('2')&&Math.abs(player.currentTime-3.2)<.05);
  assert.equal(await page.evaluate(()=>player.paused),true);
  await page.click('.sp-play');
  await page.waitForFunction(()=>!player.paused&&player.currentTime>3.25);
  await page.locator('.sp-side').first().click();
  await page.waitForFunction(()=>player.src.endsWith('1')&&!player.paused&&player.currentTime>3.25);
  const count=requests.length;
  await page.evaluate(()=>{state=JSON.parse(JSON.stringify(state));for(let i=0;i<3;i++)SongPlayer.sync()});
  assert.equal(await page.evaluate(()=>player.paused),false);
  assert.equal(requests.length,count);
  await page.locator('.sp-gain').fill('39');
  assert.equal(await page.evaluate(()=>player.volume),.39);
  await page.click('.sp-mute');assert.equal(await page.evaluate(()=>player.muted),true);
  await page.click('.sp-mute');assert.equal(await page.evaluate(()=>player.muted),false);
  await page.evaluate(async()=>{const alt=document.querySelector('#alternate');alt.src='/media/different.wav';await alt.play()});
  assert.equal(await page.evaluate(()=>player.paused),true);
  await page.click('.sp-play');assert.equal(await page.evaluate(()=>document.querySelector('#alternate').paused),true);
  await page.click('.sp-more');assert.equal(await page.getAttribute('.sp-actions a','download'),'sample1.wav');
  await page.click('.sp-option:text("Compare takes")');
  assert.equal(await page.evaluate(()=>calls.at(-1)[0]),'compare');
  await page.click('.sp-quick');assert.equal(await page.evaluate(()=>calls.at(-1)[0]),'director');
  await page.evaluate(()=>{attachments.music.source.items=[{id:'a'.repeat(32)+'.wav',name:'Reference.wav'}];SongPlayer.sync()});
  await page.click('.sp-select');await page.click('.sp-choice:has-text("Reference.wav")');
  await page.waitForFunction(()=>player.src.includes('/asset/')&&player.readyState>=1);
  assert.equal(await page.evaluate(()=>player.paused),true);
  await page.evaluate(async()=>{
   window.violations=[];
   document.addEventListener('securitypolicyviolation',e=>violations.push(e.violatedDirective));
   const file=new File([await (await fetch('/asset/test.wav')).arrayBuffer()],'local.wav',{type:'audio/wav'});
   attachments.music.source.items=[{name:file.name,file,url:URL.createObjectURL(file)}];
   SongPlayer.sync()
  });
  await page.waitForFunction(()=>player.src.startsWith('blob:')&&player.readyState>=1&&!!document.querySelector('.sp-samples'));
  await page.evaluate(()=>{
   const {file,url}=attachments.music.source.items[0];
   attachments.music.source.items=[{name:file.name,url:URL.createObjectURL(file)}];
   SongPlayer.sync();URL.revokeObjectURL(url)
  });
  await page.waitForFunction(()=>player.src===attachments.music.source.items[0].url&&player.readyState>=1);
  assert.equal(await page.locator('.sp-samples').count(),0);
  assert.equal(await page.locator('.sp-seek').isEnabled(),true);
  await page.evaluate(()=>{state.jobs.unshift(make(3,'rendering'));choose(state.jobs[0].id)});
  assert.equal(await page.locator('.sp-status progress').getAttribute('value'),'40');
  await page.click('.sp-action');assert.equal(await page.evaluate(()=>calls.at(-1)[0]),'cancel');
  await page.evaluate(()=>{getJob().status='failed';SongPlayer.sync()});
  assert.match(await page.locator('.sp-status').textContent(),/failed/);
  await page.click('.sp-action');assert.equal(await page.evaluate(()=>calls.at(-1)[0]),'reuse');
  await page.evaluate(()=>{getJob().status='done';SongPlayer.sync()});
  await page.waitForFunction(()=>player.readyState>=1&&player.paused);
  await page.click('.sp-play');await page.evaluate(()=>SongPlayer.leave());
  assert.ok(await page.evaluate(()=>player.paused&&!player.getAttribute('src')));
  await page.evaluate(()=>SongPlayer.sync());await page.waitForFunction(()=>player.readyState>=1&&player.paused);
  await page.evaluate(()=>{state.jobs.unshift(make(9));choose(state.jobs[0].id)});
  await page.waitForSelector('.sp-error');
  assert.equal(await page.locator('.sp-samples').count(),0);
  assert.deepEqual(await page.evaluate(()=>violations),[]);
  assert.deepEqual(errors,[]);
  console.log('Song dock passed real waveform, source changes, A/B playback, progress, actions, lifecycle and themes at 475–2200px.');
 }catch(e){console.error(errors);throw e}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
