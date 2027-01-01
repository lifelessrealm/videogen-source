// Offline UI test. Every API and media request is intercepted, including video previews.
'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web'),id=n=>String(n).padStart(24,'0');
const errors=[],jobs=[],renders=[],saves=[],plans=[],cancelled=[];
let hold=false,fail=false;
const actions=[
 {type:'music',prompt:'Original bright instrumental',duration:12,bpm:120},
 {type:'scene',index:2,prompt:'A camera circles the mountaintop',section:'Finale'},
 {type:'director',source:'new',concept:'Kite flight',scenes:2,style:'dream'}
];
async function mock(route){
 const r=route.request(),u=new URL(r.url()),p=u.pathname;
 assert.equal(u.host,'127.0.0.1:7828');
 const respond=json=>route.fulfill({json});
 if(p==='/api/state')return respond({ready:true,gpu:'Fixture',error:'',jobs,
   available:{editor:true,wan:true,h3:true,music:true,montage:true,qwen:true}});
 if(p==='/api/assistant'){
  const a=r.postDataJSON();
  if(a.action==='models')return respond({models:[{id:'qwen',name:'Local fixture',installed:true}]});
  assert.equal(a.provider,'local');assert(!a.context.director);return respond({status:'done',text:'Review the draft.',actions})
 }
 if(p==='/api/director'){
  const body=r.postDataJSON();plans.push(body);
  if(body.action==='cue')return respond({name:'scene-audio-fixture.wav'});
  const result={bpm:120,duration:body.song?12.04:12,offset:0,tempoSource:'manual'};
  if(body.action==='plan'){
   result.scenes=Array.from({length:body.scenes},(_,i)=>({
    at:i*result.duration/body.scenes,seconds:result.duration/body.scenes,prompt:'Shot '+(i+1),section:'Verse',cue:'',energy:40
   }));
   result.method='Fixture planner'
  }
  return respond(result)
 }
 if(p==='/api/projects'){
  const body=r.postDataJSON();
  if(body.action==='profiles')return respond({items:[{name:'Actor',description:'The pilot wears a knitted hat.'}]});
  saves.push(body);return respond({project:{id:id(99),name:body.name},projects:[]})
 }
 if(p==='/api/render'){
  const settings=r.postDataJSON();renders.push(settings);
  const key=id(renders.length);
  jobs.push({id:key,settings,project:settings.project,status:hold?'rendering':fail?'failed':'done',progress:hold?50:100,
   message:hold?'Rendering':fail?'Fixture failed':'Saved',created:Date.now(),file:'take-'+key+(settings.model==='music'?'.flac':'.mp4')});
  return respond({id:key})
 }
 if(p==='/api/cancel'){
  const {id}=r.postDataJSON();cancelled.push(id);jobs.find(j=>j.id===id).status='cancelled';
  return respond({ok:true})
 }
 if(p.startsWith('/api/'))return respond({projects:[],items:[],fonts:[]});
 if(p==='/')return route.fulfill({path:path.join(web,'index.html')});
 if(/^\/[\w.-]+$/.test(p)&&fs.existsSync(path.join(web,p.slice(1))))return route.fulfill({path:path.join(web,p.slice(1))});
 return route.abort()
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 const page=await browser.newPage({viewport:{width:1366,height:768}});
 page.setDefaultTimeout(6500);page.on('pageerror',err=>errors.push(err.message));
 try{
  await page.route('**/*',mock);await page.goto('http://127.0.0.1:7828/');
  const click=s=>page.click(s),yes=()=>click('#mv-approve'),save=()=>page.evaluate(()=>StudioDirector.save());
  const wait=fn=>page.waitForFunction(fn);
  await click('#assistantToggle');
  await wait(()=>document.querySelector('#as-model').value==='local/qwen');
  await page.fill('#as-input','Prepare a new music video');await click('#as-send');await click('#as-apply');
  await wait(()=>document.querySelector('#mv-director').open);
  assert.equal(renders.length,0);
  assert.equal((await save()).scenes[1].prompt,actions[1].prompt);
  await click('#mv-save');await page.fill('#mv-name','A fictional set');await yes();await wait(()=>window.projectId);
  assert.equal(saves[0].name,'A fictional set');
  await click('.mv-cast summary');await page.selectOption('#mv-profile','c0');
  await page.fill('#mv-prompt','Tracking close to the kite.');
  await page.selectOption('#mv-camera','track');
  await page.fill('#mv-cue','A sample subtitle');
  await page.fill('#mv-end','5.5');await page.press('#mv-end','Tab');
  assert.equal((await save()).scenes[1].at,5.5);
  for(const [width,height] of [[1366,768],[950,700],[1520,950]]){
   await page.setViewportSize({width,height});
   const clipped=await page.evaluate(()=>[...document.querySelectorAll('#mv-director,.mv-body,.mv-config,.mv-board,.mv-detail,.mv-shot,.mv-foot')]
    .filter(n=>n.scrollWidth>n.clientWidth+3).map(n=>n.className));
   assert.deepEqual(clipped,[])
  }
  await click('#mv-run');
  assert.match(await page.innerText('.mv-confirm pre'),/including assembly space/);
  await page.keyboard.press('Escape');assert.equal(renders.length,0);
  await click('#mv-shot');await yes();await wait(()=>StudioDirector.save().scenes[0].takes.length===1);
  await click('#mv-lock');assert(await page.isDisabled('#mv-shot'));
  await click('#mv-arrange');assert(await page.isDisabled('#mv-later'));await click('#mv-arrange');
  await click('#mv-run');await yes();await wait(()=>StudioDirector.save().output);
  assert.deepEqual(renders.map(r=>r.model),['wan','music','wan','montage']);
  assert.equal(renders[0].camera,'track');assert.match(renders[0].prompt,/Tracking close.*knitted hat/);
  assert(renders.every(r=>r.project===id(99)));
  assert.equal(renders[3].assets.soundtrack[0].id,'job.'+id(2));
  assert.deepEqual(renders[3].assets.visuals.map(a=>a.id),['job.'+id(1),'job.'+id(3)]);
  assert(Math.abs(renders[3].director.lengths.reduce((a,b)=>a+b,0)-12.04)<.001);
  assert(saves.some(s=>s.draft.director.pendingExport===id(4)));
  assert(saves.some(s=>s.draft.director.output?.id==='job.'+id(4)));
  await click('#mv-card1');await click('.mv-sync summary');await click('#mv-sync-export');await yes();
  await page.waitForSelector('#mv-sync-folder');
  assert.deepEqual(plans.at(-1),{action:'cue',source:(await save()).song,at:5.518,seconds:6.522,confirmed:true});
  await page.evaluate(()=>{window.VGOffline=()=>true});
  await click('#mv-sync-provider');assert.match(await page.textContent('#mv-status'),/Offline mode/);
  await page.evaluate(()=>{window.VGOffline=()=>false;window.openConnectors=(...args)=>{window.provided=args}});
  await click('#mv-sync-provider');await page.keyboard.press('Escape');assert(!await page.evaluate(()=>window.provided));
  await click('#mv-sync-provider');await yes();
  assert.deepEqual(await page.evaluate(()=>window.provided),['higgsfield','','lip-sync']);
  await click('#mv-card1');await click('#mv-shot');await yes();
  await wait(()=>StudioDirector.save().scenes[1].takes.length===2);
  assert.equal((await save()).output,null);
  await page.selectOption('#mv-take','0');assert.equal((await save()).scenes[1].pick,0);
  await click('#mv-timeline');await page.check('#mv-subtitles');await yes();
  await wait(()=>document.body.dataset.tool==='editor');
  const draft=await page.evaluate(()=>StudioEditor.save());
  assert.deepEqual(draft.assets.visuals.map(v=>v.id),['job.'+id(1),'job.'+id(3)]);
  assert.equal(draft.assets.sound[0].id,'job.'+id(2));
  assert.equal(draft.captions[0].text,'A sample subtitle');
  assert.equal(draft.captions[0].seconds,draft.assets.visuals[0].seconds);
  const existing=await save();
  existing.apiKey='NEVER SAVE';existing.provider='higgsfield';existing.music.cloud={token:'NEVER SAVE'};
  existing.music.authorized=true;existing.scenes[0].secret='NEVER SAVE';existing.cast.token='NEVER SAVE';
  existing.song={id:'a'.repeat(32)+'.wav',name:'original.wav'};
  existing.scenes[0].takes=[{id:'b'.repeat(32)+'.mp4',name:'original.mp4'}];
  existing.scenes[1].pending=id(5);existing.scenes[1].takes.pop();existing.scenes[1].pick=0;
  await page.evaluate(s=>{StudioDirector.load(s);return StudioDirector.open()},existing);
  assert.doesNotMatch(JSON.stringify(await save()),/NEVER SAVE|higgsfield|authorized/);
  assert.doesNotMatch(await page.evaluate(async()=>JSON.stringify((await snapshot()).director)),/NEVER SAVE|higgsfield|authorized/);
  await page.evaluate(j=>StudioDirector.open(j),jobs[1]);
  assert.equal((await save()).scenes[1].pending,id(5));
  assert.equal(renders.length,5);await click('#mv-resume');await yes();
  await wait(()=>!StudioDirector.save().scenes[1].pending);
  assert.equal(renders.length,5);assert.equal((await save()).scenes[1].takes.length,2);
  await click('#mv-run');await yes();await wait(()=>StudioDirector.save().output);
  assert.equal(renders[5].assets.soundtrack[0].id,existing.song.id);
  assert.equal(renders[5].assets.visuals[0].id,existing.scenes[0].takes[0].id);
  fail=true;await click('#mv-card1');await click('#mv-shot');await yes();
  await wait(()=>document.querySelector('#mv-status')?.innerText.includes('Fixture failed'));
  assert.equal((await save()).scenes[1].takes.length,2);
  fail=false;hold=true;await click('#mv-shot');await yes();
  await wait(()=>document.querySelector('#mv-status')?.innerText.includes('50%'));
  await click('#mv-stop');await page.waitForSelector('#mv-resume');
  assert.deepEqual(cancelled,[id(8)]);
  await click('#mv-detach');await yes();assert(!(await save()).scenes[1].pending);
  await click('#mv-close');await page.evaluate(()=>{StudioDirector.load(null);switchTool('music')});
  await page.evaluate(()=>drafts.music.prompt.value='New soundtrack');
  await click('.directorEntry');await click('#mv-copy');
  await wait(()=>StudioDirector.save().music.prompt==='New soundtrack');
  await click('#mv-existing');await page.selectOption('#mv-song','job.'+id(2));
  await click('#mv-idea-travel');await click('#mv-style-neon');await click('#mv-start');
  await wait(()=>StudioDirector.save().scenes.length===6);
  assert.equal(plans.at(-1).preset,'travel');assert.equal(plans.at(-1).style,'neon');
  await page.fill('#mv-cue','First line');await page.selectOption('#mv-camera','orbit');
  await click('#mv-arrange');await click('#mv-later');
  const moved=await save();
  assert.equal(moved.scenes[0].cue,'First line');assert.equal(moved.scenes[0].prompt,'Shot 2');
  assert.equal(moved.scenes[1].camera,'orbit');assert.equal(moved.scenes[1].at,12.04/6);
  await click('#mv-ratio-tall');assert.equal((await save()).ratio,'tall');
  assert.equal(plans.at(-1).song.id,'job.'+id(2));assert.equal(renders.length,8);
  await page.evaluate(()=>{
   const d=StudioDirector.save();
   d.mode='new';d.song=null;d.music.prompt='Original song';d.music.duration=12;
   d.music.assets.reference=[{id:'a'.repeat(32)+'.webm',name:'sample.webm'}];
   StudioDirector.load(d)
  });
  await click('#mv-renderSong');await yes();
  assert.match(await page.innerText('.mv-confirm'),/permission to use this voice/);
  await page.keyboard.press('Escape');assert.equal(renders.length,8);
  assert(!Object.hasOwn((await save()).music,'authorized'));
  assert.deepEqual(errors,[]);
  console.log('Director passed • local assistant, plan, settings, lock, retake, queue, resume, cancel, timeline, portable references, responsive layout.')
 }catch(err){
  console.error(errors,await page.locator('#mv-status,#as-status').allTextContents(),renders.map(r=>r.model));
  throw err
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
