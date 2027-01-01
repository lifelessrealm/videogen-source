// Vocal Studio transport contract. Uses local synthetic PCM and a muted browser.
'use strict';
const {chromium}=require('playwright');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const web=path.join(__dirname,'..','site','studio','web');
const errors=[],requests=[];
function audio(seconds){
 const n=8000*seconds,out=Buffer.alloc(44+n*2);
 out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);
 out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(8000,24);out.writeUInt32LE(16000,28);
 out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(n*2,40);
 // Leave a silent middle so the check distinguishes decoded data from random bars.
 for(let i=0;i<n;i+=13)if(i<n*.35||i>n*.55)out.writeInt16LE(3000+i%12000,44+i*2);
 return out
}
const html='<!doctype html><html data-theme="dark"><meta charset="utf-8">'+
 '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/vocal-audio.css">'+
 '<body style="padding:15px"><main id="create" style="display:flex;align-items:stretch;flex-direction:column;height:auto;gap:16px">'+
 '<div id="lead" style="height:99px"></div><div id="sample" style="height:99px"></div>'+
 '<div id="backing"></div><div id="output"></div><audio id="other"></audio></main>'+
 '<script src="/song-player.js"></script><script src="/vocal-audio.js"></script><script>'+
 'const group=VocalAudio.create(),strip={},item=k=>({url:"/media/"+k,name:k+".wav"});'+
 'for(const kind of ["lead","sample","backing","output"])strip[kind]=group.mount(document.getElementById(kind),{kind,label:kind});'+
 'const out=()=>document.querySelector("#output audio");</script></body></html>';
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--mute-audio']});
 try{
  const page=await browser.newPage({viewport:{width:850,height:580}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.stack));
  await page.route('**/*',async route=>{
   const req=route.request(),{hostname,pathname}=new URL(req.url());
   if(hostname!=='127.0.0.1'){errors.push('Unexpected network request');return route.abort()}
   if(pathname==='/')return route.fulfill({contentType:'text/html',body:html,
    headers:{'Content-Security-Policy':"connect-src 'self'; media-src 'self' blob:"}});
   if(/^\/(?:song-player\.js|vocal-audio\.(?:js|css)|style\.css)$/.test(pathname))return route.fulfill({path:path.join(web,pathname.slice(1))});
   if(/^\/(media|asset)\/[\w.-]+$/.test(pathname)){
    requests.push(pathname);
    if(pathname.endsWith('/missing'))return route.fulfill({status:404});
    const data=audio(pathname.includes('short')?2:pathname.includes('sample')?15:9);
    const range=req.headers().range;
    if(range){
     const offset=Number(/bytes=(\d+)/.exec(range)?.[1]||0);
     return route.fulfill({status:206,contentType:'audio/wav',body:data.subarray(offset),headers:{'Accept-Ranges':'bytes','Content-Range':'bytes '+offset+'-'+(data.length-1)+'/'+data.length}})
    }
    return route.fulfill({contentType:'audio/wav',body:data,headers:{'Content-Length':String(data.length)}})
   }
   return route.fulfill({status:404})
  });
  await page.goto('http://127.0.0.1:7826/');
  assert.equal(await page.locator('.va-strip:visible').count(),0);
  await page.evaluate(()=>{
   strip.output.sync({url:'https://example.invalid/reference.wav'});
   strip.sample.sync({url:'/api/state'});
   strip.lead.sync({url:'blob:https://example.invalid/recording'})
  });
  assert.equal(await page.locator('.va-audio').count(),0);
  await page.evaluate(()=>{
   for(const [k,p] of Object.entries(strip))p.sync(item(k))
  });
  await page.waitForFunction(()=>document.querySelectorAll('.va-samples').length===4);
  assert.equal(await page.isVisible('#sample .va-limit'),true);
  assert.equal(await page.isVisible('#lead .va-limit'),false);
  assert.equal(await page.locator('#sample .va-duration').textContent(),'0:15');
  assert.ok(await page.evaluate(()=>{
   const path=document.querySelector('#output .va-wave path'),width=path.closest('svg').viewBox.baseVal.width;
   const xs=Array.from(path.getAttribute('d').matchAll(/M([\d.]+)/g),m=>+m[1]/width);
   return xs.length>12&&xs.every(x=>x<.38||x>.52)
  }));
  for(const width of [188,250,386,530,802])for(const theme of ['light','dark']){
   const sizes=await page.evaluate(([w,t])=>{
    document.getElementById('create').style.width=w+'px';document.documentElement.dataset.theme=t;
    return [...document.querySelectorAll('.va-strip')].map(n=>[n.clientHeight,n.scrollWidth-n.clientWidth,n.querySelector('.va-wave').clientWidth])
   },[width,theme]);
   assert.ok(sizes.every(([h,over,w])=>h>=40&&over<=1&&w>=25),JSON.stringify({width,theme,sizes}))
  }
  await page.locator('#output .va-seek').fill('3.25');
  await page.evaluate(()=>strip.output.sync(item('converted'),true));
  await page.waitForFunction(()=>out().paused&&Math.abs(out().currentTime-3.25)<.04);
  await page.click('#output .va-play');
  await page.waitForFunction(()=>!out().paused&&out().currentTime>3.3);
  await page.evaluate(()=>{
   strip.output.sync(item('original'),true);strip.output.sync(item('output'),true)
  });
  await page.waitForFunction(()=>!out().paused&&out().currentTime>3.3&&out().src.endsWith('output'));
  const count=requests.length;
  await page.evaluate(()=>{for(let i=0;i<4;i++)strip.output.sync(item('output'))});
  assert.equal(await page.evaluate(()=>out().paused),false);
  assert.equal(requests.length,count);
  await page.click('#lead .va-play');
  await page.waitForFunction(()=>out().paused&&!document.querySelector('#lead audio').paused);
  await page.evaluate(()=>{const alt=document.getElementById('other');alt.src='/media/other';return alt.play()});
  await page.waitForFunction(()=>document.querySelector('#lead audio').paused);
  await page.click('#sample .va-play');
  await page.waitForFunction(()=>document.querySelector('#other').paused);
  await page.evaluate(()=>{strip.sample.stop();strip.output.sync(item('short'),true)});
  await page.waitForFunction(()=>out().currentTime>1.9&&out().currentTime<=2&&out().paused);
  await page.evaluate(()=>{
   strip.output.sync(item('missing'))
  });
  await page.waitForSelector('#output .va-status');
  assert.equal(await page.isVisible('#output .va-play'),false);
  await page.evaluate(()=>{
   strip.output.sync(item('short'));strip.output.sync(null);group.leave()
  });
  assert.equal(await page.locator('.va-audio').count(),0);
  assert.equal(await page.locator('.va-strip:visible').count(),0);
  await page.evaluate(async()=>{
   const bytes=await (await fetch('/asset/local.wav')).arrayBuffer();
   const file=new File([bytes],'local.wav',{type:'audio/wav'});
   window.local=URL.createObjectURL(file);
   strip.lead.sync({url:window.local,name:file.name,file})
  });
  await page.waitForSelector('#lead .va-samples');
  await page.click('#lead .va-play');
  await page.waitForFunction(()=>!document.querySelector('#lead audio').paused);
  assert.equal(await page.evaluate(()=>{
   const n=document.querySelector('#lead audio');group.leave();URL.revokeObjectURL(window.local);
   return n.paused&&!n.hasAttribute('src')&&!n.isConnected
  }),true);
  assert.deepEqual(errors,[]);
  console.log('Vocal transport passed waveform, seek, live and paused A/B, single playback, error, resize and cleanup checks.')
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
