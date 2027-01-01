// In-memory PCM, canvas image and optional FFmpeg test pattern. No Studio or model process.
'use strict';
const {chromium}=require('playwright'),{execFileSync}=require('node:child_process');
const path=require('node:path'),assert=require('node:assert/strict');
const web=path.join(__dirname,'..','site','studio','web');
const html='<!doctype html><html data-theme="dark"><meta charset="utf-8">'+
 '<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/director.css">'+
 '<link rel="stylesheet" href="/director-player.css"><body><section id="host" class="mv-director" '+
 'style="position:relative;display:grid;grid-template-rows:minmax(0,1fr) 38px;gap:10px;width:675px;height:480px"></section>'+
 '<audio id="other"></audio><script src="/song-player.js"></script><script src="/director-player.js"></script></body></html>';
function audio(){
 const n=32000,out=Buffer.alloc(44+n*2);
 out.write('RIFF');out.writeUInt32LE(out.length-8,4);out.write('WAVEfmt ',8);out.writeUInt32LE(16,16);
 out.writeUInt16LE(1,20);out.writeUInt16LE(1,22);out.writeUInt32LE(8000,24);out.writeUInt32LE(16000,28);
 out.writeUInt16LE(2,32);out.writeUInt16LE(16,34);out.write('data',36);out.writeUInt32LE(n*2,40);
 // The silent center should be visible in the decoded peaks.
 for(let i=0;i<n;i+=31)if(i<n*.3||i>n*.7)out.writeInt16LE(2000+i%12000,44+i*2);
 return out
}
function video(seconds){
 try{
  return execFileSync(process.env.FFMPEG_PATH||'ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=160x100:r=20',
   '-f','lavfi','-i','anullsrc=r=48000:cl=mono','-t',String(seconds),'-c:v','libvpx','-g','5','-deadline','realtime',
   '-c:a','libopus','-f','webm','-live','0','-'],{windowsHide:true})
 }catch(e){if(e.code!=='ENOENT')throw e}
}
const wav=audio(),take=video(.55),movie=take&&video(4),errors=[];
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH,args:['--mute-audio']});
 try{
  const page=await browser.newPage({viewport:{width:1240,height:850}});
  page.setDefaultTimeout(6500);page.on('pageerror',err=>errors.push(err.stack));
  const png=Buffer.from(await page.evaluate(()=>{
   const c=document.createElement('canvas');c.width=160;c.height=90;
   const ctx=c.getContext('2d');ctx.fillStyle='#ec6c4a';ctx.fillRect(0,0,160,90);
   return c.toDataURL().split(',')[1]
  }),'base64');
  await page.route('**/*',route=>{
   const req=route.request(),{origin,pathname:p}=new URL(req.url());
   if(origin!=='http://127.0.0.1:7828'){errors.push('Unexpected external request');return route.abort()}
   if(p==='/')return route.fulfill({contentType:'text/html',body:html});
   if(/^\/(?:director-player\.(?:css|js)|director\.css|style\.css|song-player\.js)$/.test(p))
    return route.fulfill({path:path.join(web,p.slice(1))});
   if(p.endsWith('.png'))return route.fulfill({contentType:'image/png',body:png});
   if(p.startsWith('/asset/')||p.startsWith('/media/')){
    if(p.endsWith('.mp3'))return route.fulfill({status:404});
    const data=p.startsWith('/media/')?movie:p.endsWith('.wav')?wav:take;
    const contentType=data===wav?'audio/wav':'video/webm',range=req.headers().range;
    if(range){
     const offset=Number(/bytes=(\d+)/.exec(range)?.[1]||0);
     return route.fulfill({status:206,contentType,body:data.subarray(offset),
      headers:{'Accept-Ranges':'bytes','Content-Range':'bytes '+offset+'-'+(data.length-1)+'/'+data.length}})
    }
    return route.fulfill({contentType,body:data,headers:{'Content-Length':String(data.length)}})
   }
   return route.fulfill({status:404})
  });
  await page.goto('http://127.0.0.1:7828/');
  await page.evaluate(video=>{
   window.el=(tag,c='',text)=>{const n=document.createElement(tag);n.className=c;if(text)n.textContent=text;return n};
   window.glyph=()=>el('i');
   window.button=(label,fn,c)=>{const n=el('button',c,label);n.onclick=fn;return n};
   window.assetURL=id=>id.startsWith('job.')?'/media/'+id.slice(4):'/asset/'+id;
   window.file=ext=>({id:'b'.repeat(32)+'.'+ext,name:'Demo.'+ext});
   window.draft={song:file('wav'),duration:4,ratio:'wide',output:video?{id:'job.'+'d'.repeat(24),name:'final.mp4'}:null,
    scenes:['Intro','Chorus','Outro'].map((section,i)=>({section,cue:'Line '+i,at:[0,1.2,3][i],seconds:[1.2,1.8,1][i],
     takes:i===2?[]:[file(i===1&&video?'webm':'png')],pick:0}))};
   window.events=[];window.changes=0;
   window.mount=(final=false,index=0)=>{
    window.player?.destroy();
    window.player=DirectorPlayer.create({draft,index,final,onScene:i=>events.push(i),onStatus:msg=>events.push(msg),
     onRatio:r=>{draft.ratio=r},onFinal:value=>mount(value),onEdit:i=>events.push('edit:'+i),
     placeholder:s=>el('div','mv-placeholder',s?.section||'Create a song')});
    document.getElementById('host').replaceChildren(player.view,player.wave)
   };
   for(const event of ['click','input'])document.getElementById('host').addEventListener(event,()=>changes++);
   mount()
  },!!take);
  const click=k=>page.click('#mv-'+k),wait=fn=>page.waitForFunction(fn),read=fn=>page.evaluate(fn);
  await page.waitForSelector('.dsp-samples');
  assert.ok(await read(()=>{
   const p=document.querySelector('.dsp-samples path'),w=p.closest('svg').viewBox.baseVal.width;
   const bars=[...p.getAttribute('d').matchAll(/M([\d.]+) [\d.]+v([\d.]+)/g)].map(m=>[+m[1]/w,+m[2]]);
   return bars.length>20&&bars.some(([x,h])=>x<.25&&h>8)&&bars.every(([x,h])=>x<.35||x>.65||h<=1)
  }));
  for(const width of [280,352,398,458,560,580,700,1080])for(const theme of ['dark','light']){
   const clipped=await page.evaluate(([w,t])=>{
    document.getElementById('host').style.width=w+'px';document.documentElement.dataset.theme=t;
    return [...document.querySelectorAll('.dsp-view,.dsp-head,.dsp-controls,.dsp-wave')]
     .filter(n=>n.scrollWidth>n.clientWidth+2).map(n=>n.className)
   },[width,theme]);
   assert.deepEqual(clipped,[],width+'px · '+theme+' '+clipped)
  }
  await click('previewLyrics');
  assert.equal(await page.innerText('.dsp-lyrics'),'Line 0');
  await read(()=>{draft.scenes[0].cue='Revised';player.updateText()});
  assert.equal(await page.innerText('.dsp-lyrics'),'Revised');
  await click('expand');await page.waitForSelector('.dsp-expanded');
  await page.locator('#mv-expandedSeek').press('ArrowRight');
  assert.equal(await read(()=>+document.getElementById('mv-seek').value),1);
  await page.keyboard.press('Escape');assert.equal(await page.locator('.dsp-expanded').count(),0);
  await page.locator('#mv-seek').fill('0.5');
  assert.ok(await read(()=>document.querySelector('.dsp-frame img').style.transform.startsWith('scale(1.03')));
  await click('play');
  await wait(()=>events.includes(1));
  if(take){
   await wait(()=>document.querySelector('.dsp-frame video')?.currentTime>.1);
   assert.ok(await read(()=>{const v=document.querySelector('.dsp-frame video');return v.muted&&v.loop}))
  }
  await wait(()=>events.includes(2));
  await read(()=>player.pause());
  assert.equal(await page.innerText('.mv-placeholder'),'Outro');
  await click('prev');await click('listen');
  await wait(()=>document.getElementById('mv-play').getAttribute('aria-pressed')==='false');
  assert.deepEqual(await read(()=>events),[1,2,1]);
  assert.equal(await read(()=>changes),0);
  await click('ratio-tall');
  assert.equal(await read(()=>draft.ratio),'tall');
  assert.ok(await read(()=>{const f=document.querySelector('.dsp-frame');return Math.abs(f.clientWidth/f.clientHeight-9/16)<.01}));
  await click('ratio-wide');await click('editScene');assert.equal(await read(()=>events.at(-1)),'edit:1');
  await read(()=>player.seekScene(0));assert.equal(await read(()=>document.getElementById('mv-track').currentTime),0);
  if(movie){
   await click('film');await wait(()=>document.getElementById('mv-finalVideo').readyState>=1);
   assert.ok(await page.isDisabled('#mv-ratio-wide'));assert.equal(await page.locator('#mv-track').count(),0);
   await click('play');await wait(()=>document.getElementById('mv-finalVideo').currentTime>.1);
   await click('film')
  }
  await read(()=>{draft.song=file('mp3');mount()});await page.waitForSelector('.dsp-note');
  assert.ok(await read(()=>document.getElementById('mv-play').title.includes('silent')));
  await click('play');await wait(()=>+document.getElementById('mv-seek').value>.1);
  await read(()=>{draft.song=null;draft.scenes=[];mount()});
  assert.equal(await page.locator('#mv-play').count(),0);
  await read(()=>{draft.song=file('wav');mount()});await page.waitForSelector('.dsp-samples');
  await click('play');await wait(()=>!document.getElementById('mv-track').paused);
  await read(()=>{const a=document.getElementById('other');a.src=assetURL(draft.song.id);return a.play()});
  await wait(()=>document.getElementById('mv-track').paused);
  assert.ok(await read(()=>{
   const audio=document.getElementById('mv-track');player.destroy();
   return audio.paused&&!audio.hasAttribute('src')&&!audio.isConnected
  }));
  assert.deepEqual(errors,[]);
  console.log('Director player passed waveform, sync, cues, preview ratios, seek, expansion, fallback and cleanup.'+
   (movie?' Tested looped clip and final cut.':' FFmpeg unavailable, skipped video fixtures.'))
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
