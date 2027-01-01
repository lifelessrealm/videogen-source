// Exercise the real editor with generated media and a mocked local API.
'use strict';
const path=require('node:path'),assert=require('node:assert/strict'),{existsSync}=require('node:fs');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const generate=(...args)=>execFileSync('ffmpeg',['-v','error','-nostdin','-f','lavfi',...args,'pipe:1'],
  {windowsHide:true,maxBuffer:8*1024*1024});
const video=generate('-i','testsrc2=s=256x144:r=15:d=10','-f','lavfi','-i','anullsrc=r=16000:cl=mono:d=10',
  '-c:v','libx264','-c:a','aac','-movflags','frag_keyframe+empty_moov','-f','mp4');
const wav=generate('-i','anullsrc=r=16000:cl=mono:d=10','-f','wav');
const clip=(n,name,seconds)=>({id:String(n).repeat(32)+path.extname(name),name,seconds});
const fixture={
  transition:'fade',overlap:.3,assets:{
    visuals:[
      {...clip(1,'Grid.mp4',4),speed:2,trim:.5,easing:'linear',
        keyframes:[{at:0,zoom:100,x:50,y:50},{at:100,zoom:180,x:90,y:10}]},
      clip(2,'Shapes.mp4',3.5),clip(3,'Outro.mp4',4)],
    sound:[{...clip(4,'Dialogue.wav',3),role:'dialogue'},
      {...clip(5,'Background.wav',8),role:'effects',trim:.2,at:.2}]
  },
  captions:[{text:'Early',at:.6,seconds:1.8},{text:'Inside a pause',at:1.4,seconds:.4},{text:'Late',at:4.7,seconds:1}]
};
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try{
    const page=await browser.newPage({viewport:{width:1366,height:768}}),errors=[],requests=[];
    let cuts=[[1,2]];
    page.setDefaultTimeout(4500);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url()).pathname;
      if(url==='/api/state')return route.fulfill({json:{ready:true,gpu:'Desktop',error:'',jobs:[],available:{editor:true}}});
      if(url==='/api/audio-tools'){
        const body=req.postDataJSON();
        requests.push(body);
        return route.fulfill({json:body.action==='beat'?{offset:.1,bpm:120}:{cuts}});
      }
      if(url.startsWith('/asset/'))return route.fulfill(url.endsWith('.wav')?
        {body:wav,contentType:'audio/wav'}:{body:video,contentType:'video/mp4'});
      if(url.startsWith('/api/'))return route.fulfill({json:{fonts:[],projects:[],items:[]}});
      if(url==='/')return route.fulfill({path:path.join(web,'index.html')});
      if(/^\/[\w.-]+$/.test(url)&&existsSync(path.join(web,url.slice(1))))return route.fulfill({path:path.join(web,url.slice(1))});
      return route.abort();
    });
    await page.goto('http://127.0.0.1:7828/');
    await page.click('#tools [data-tool=editor]');
    const load=project=>page.evaluate(p=>StudioEditor.load(p),project);
    const save=()=>page.evaluate(()=>StudioEditor.save());
    const payload=()=>page.evaluate(()=>StudioEditor.payload());
    const dialog=page.locator('.tl-audio-lab[open]');
    const button=name=>dialog.getByRole('button',{name,exact:true});
    const field=name=>dialog.getByLabel(name);
    const apply=button('Apply edit'),ready=dialog.locator('.lab-result.ready');
    const open=async(tab='Beat sync')=>{
      await page.click('#timeline-audio-tools');
      await button(tab).click();
      assert.ok(await apply.isDisabled());
    };
    const undo=async()=>{
      await page.click('#timeline-undo');
      assert.deepEqual(await save(),original);
    };
    // Controls must fit inside the panel and the viewport without horizontal scrolling.
    async function fit(){
      const clipped=await dialog.evaluate(d=>{
        const bounds=d.getBoundingClientRect();
        return [...d.querySelectorAll('button,input,select')].filter(n=>{
          const r=n.getBoundingClientRect();
          return r.width===0||r.height===0||r.left<bounds.left||r.right>bounds.right||
            r.top<0||r.bottom>innerHeight||r.left<0||r.right>innerWidth||n.scrollWidth>n.clientWidth+1;
        }).map(n=>n.textContent||n.outerHTML);
      });
      assert.deepEqual(clipped,[]);
    }
    await open();
    assert.ok(await button('Review').isDisabled());
    await button('Close').click();
    await load(fixture);
    const original=await save();
    const source=({id,seconds,speed,trim})=>({id,seconds,speed,trim});
    const launcher=page.locator('#timeline-audio-tools');
    assert.ok(await launcher.evaluate(n=>n.scrollWidth<=n.clientWidth+1&&n.scrollHeight<=n.clientHeight+1));

    // Manual tempo does not invoke analysis. The first cut is relative to the song offset.
    await open();
    await fit();
    await field('Music track').selectOption('1');
    await field('Cut every').selectOption('2');
    await field('Tempo').fill('120');
    await button('Review').click();
    await ready.waitFor();
    assert.deepEqual(await save(),original);
    await field('Tempo').fill('100');
    assert.ok(await apply.isDisabled(),'Changing a field invalidates the previous review');
    await field('Tempo').fill('120');
    await button('Review').click();
    await apply.click();
    let draft=await payload();
    assert.deepEqual(draft.assets.visuals.map(c=>c.seconds),[1.2,1,4]);
    assert.deepEqual(draft.assets.visuals.slice(1).map(c=>c.transition),['cut','cut']);
    assert.deepEqual(draft.assets.sound.map(c=>c.role),['dialogue','music']);
    assert.deepEqual(draft.captions,original.captions);
    assert.deepEqual(requests,[]);
    await undo();

    // Detected phase adds 0.1 s to the first cut only.
    await open();
    await field('Music track').selectOption('1');
    await button('Find beats').click();
    await ready.waitFor();
    assert.match(await ready.innerText(),/120 BPM/);
    assert.deepEqual(requests.shift(),{...source(original.assets.sound[1]),action:'beat'});
    await apply.click();
    draft=await save();
    assert.deepEqual(draft.assets.visuals.map(c=>c.seconds),[2.3,2,4]);
    await undo();

    await page.setViewportSize({width:1024,height:680});
    await open('Smart audio');
    await fit();
    await field('Music track').selectOption('1');
    await field('Duck music').selectOption('deep');
    await button('Review').click();
    await ready.waitFor();
    await apply.click();
    draft=await payload();
    assert.equal(draft.duckLevel,'deep');
    assert.deepEqual(draft.assets.sound.map(c=>c.role),['dialogue','music']);
    assert.deepEqual(draft.assets.visuals,original.assets.visuals);
    assert.deepEqual(requests,[]);
    await undo();
    await page.click('#timeline-redo');
    assert.deepEqual(await save(),draft);
    await undo();

    // Trimming video must ripple captions, adjust source time for speed and preserve camera framing.
    await open('Trim silence');
    await fit();
    await field('Quiet below').fill('-42');
    await field('Pause length').fill('0.8');
    await field('Keep each side').fill('0.15');
    await button('Find pauses').click();
    await ready.waitFor();
    assert.deepEqual(requests.shift(),{...source(original.assets.visuals[0]),action:'silence',threshold:-42,pause:.8,padding:.15});
    assert.deepEqual(await save(),original);
    await apply.click();
    draft=await payload();
    assert.deepEqual(draft.assets.visuals.map(c=>[c.seconds,c.trim]),[[1,.5],[2,4.5],[3.5,0],[4,0]]);
    assert.equal(draft.assets.visuals[1].transition,'cut');
    assert.deepEqual(draft.assets.visuals[0].keyframes.at(-1),{at:100,zoom:120,x:60,y:40});
    assert.deepEqual(draft.assets.visuals[1].keyframes[0],{at:0,zoom:140,x:70,y:30});
    assert.deepEqual(draft.captions.map(c=>[c.text,c.at,c.seconds]),[['Early',.6,.8],['Late',3.7,1]]);
    assert.deepEqual(draft.assets.sound,original.assets.sound);
    await undo();

    await open('Trim silence');
    await field('Source clip').selectOption('sound.1');
    await button('Find pauses').click();
    await ready.waitFor();
    assert.deepEqual(requests.shift(),{...source(original.assets.sound[1]),action:'silence',threshold:-38,pause:.6,padding:.1});
    await apply.click();
    draft=await payload();
    assert.deepEqual(draft.assets.sound.slice(1).map(c=>[c.seconds,c.at,c.trim]),[[1,.2,.2],[6,1.2,2.2]]);
    assert.deepEqual(draft.assets.visuals,original.assets.visuals);
    assert.deepEqual(draft.captions,original.captions);
    await undo();

    cuts=[];
    await open('Trim silence');
    await button('Find pauses').click();
    await dialog.getByText(/No pauses matched/).waitFor();
    assert.ok(await apply.isDisabled());
    await button('Cancel').click();
    assert.deepEqual(await save(),original);
    assert.deepEqual(errors,[]);
    console.log('Manual and automatic beat sync, dialogue ducking, video/audio trimming, caption and motion retiming, review, undo and dialog layout passed.');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
