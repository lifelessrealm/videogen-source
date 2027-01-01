// Run with node tests/assistant_browser.cjs. No cloud, model, media or native services needed.
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1520,height:950}}),errors=[],calls=[],renders=[],projects=[];
  page.setDefaultTimeout(4500);
  page.on('pageerror',e=>errors.push(e.message));
  let actions=[],waiting=false,installed=true;
  let sequence=false,hold=false,fail=false;
  const jobs=[],cancelled=[];
  await page.route('**/*',route=>{
   const r=route.request(),u=new URL(r.url()),p=u.pathname;
   assert.equal(u.host,'127.0.0.1:7828');
   if(p==='/api/state')return route.fulfill({json:{ready:true,gpu:'NVIDIA GeForce RTX 3080 Ti · 12 GB',error:'',jobs,
    available:{editor:true,wan:true,h3:true,image:true,sd15:true,music:true,narrate:true,speech:true,mesh:true,triposr:true},folder:'NEVER SEND'}});
   if(p==='/api/speakers')return route.fulfill({json:{voices:['Fixture voice']}});
   if(p==='/api/assistant'){
    const body=r.postDataJSON();calls.push(body);
    assert.ok(!body.provider||body.provider==='local','Cloud starts must use the desktop bridge');
    if(body.action==='models')return route.fulfill({json:{models:[{id:'qwen',name:'Small model',installed:false},
     {id:'qwen4',name:'Qwen3 · 4B',installed,reasoning:true}]}});
    if(body.action==='cancel')return route.fulfill({json:{status:'cancelled'}});
    if(body.action==='poll'&&body.id==='grok-test')return route.fulfill({json:{status:'running',id:'grok-test'}});
    if(waiting)return route.fulfill({json:{status:'running',id:'fixture',message:'Testing local model…'}});
    return route.fulfill({json:{status:'done',text:'A suggestion <img src="x">',actions}})
   }
   if(p==='/api/projects'){const body=r.postDataJSON();projects.push(body);return route.fulfill({json:{project:{id:'project',name:body.name},projects:[]}})}
   if(p==='/api/render'){
    const settings=r.postDataJSON();renders.push(settings);
    if(!sequence)return route.fulfill({json:{id:'render'}});
    const id=String(renders.length).padStart(24,'0');
    jobs.push({id,settings,status:hold?'rendering':fail?'failed':'done',progress:hold?44:100,
      media:{duration:2.04},message:fail?'Fixture failed':'Saved',created:Date.now(),file:'fixture-'+id+'.mp4'});
    return route.fulfill({json:{id}})
   }
   if(p==='/api/cancel'){
    const {id}=r.postDataJSON();cancelled.push(id);jobs.find(j=>j.id===id).status='cancelled';
    return route.fulfill({json:{ok:true}})
   }
   if(p.startsWith('/api/'))return route.fulfill({json:{projects:[],items:[]}});
   if(p==='/')return route.fulfill({path:path.join(web,'index.html')});
   if(/^\/[\w.-]+$/.test(p)&&fs.existsSync(path.join(web,p.slice(1))))return route.fulfill({path:path.join(web,p.slice(1))});
   return route.abort()
  });
  await page.goto('http://127.0.0.1:7828/');
  await page.evaluate(()=>{
   window.cloudCalls=[];
   window.pywebview={api:{
    assistant:async(key,payload)=>{
     window.cloudCalls.push({key,payload});
     if(payload.provider==='xai'){
      if(payload.messages.at(-1).content==='Stop this request')return {status:'running',id:'grok-test'};
      return {status:'done',text:'Grok answer',actions:[{type:'video',prompt:'Grok draft'}]}
     }
     return {status:'done',text:'Cloud answer',actions:[]}
    },
    controls:async(_,action)=>action==='desktop'?'win32':'window'
   }};
   window.dispatchEvent(new Event('pywebviewready'))
  });
  await page.waitForSelector('#chrome');
  await page.fill('#prompt','Private original');
  await page.keyboard.press('Control+j');
  await page.waitForSelector('#as-model option[value="local/qwen4"]',{state:'attached'});
  assert.equal(await page.inputValue('#as-model'),'local/qwen4');
  const sizes=[[680,520],[770,650],[940,575],[961,630],[1024,720],[1120,810],[1220,658],[1280,720],
   [1366,568],[1366,768],[1444,917],[1520,950],[1920,1024],[2560,1400],[3840,2160]];
  const layoutErrors=[];
  for(const [width,height] of sizes){
   await page.setViewportSize({width,height});
   for(const k of ['video','editor']){
    const issues=await page.evaluate(k=>{
     switchTool(k);
     const problems=[];
     if(document.querySelector('.panel').clientWidth<280)problems.push('inspector too narrow');
     for(const selector of ['body','.top','#studioAssistant','#as-log','#as-composer','#create','.preview','#videoFields','#strip','#viewer']){
      const n=document.querySelector(selector);
      if(n.scrollWidth>n.clientWidth+2)problems.push(selector+' +'+(n.scrollWidth-n.clientWidth));
     }
     for(const selector of ['#assistantToggle','#appUpdates','#chrome','#as-send','#as-model','#studioAssistant']){
      const r=document.querySelector(selector).getBoundingClientRect();
      if(!r.width||r.left<0||r.right>innerWidth||r.bottom>innerHeight)problems.push(selector+' outside viewport')
     }
     return problems
    },k);
    if(issues.length)layoutErrors.push([width,k,issues.join(', ')])
   }
  }
  if(layoutErrors.length)console.log('Layout checks',layoutErrors);
  await page.setViewportSize({width:1520,height:950});
  await page.evaluate(()=>switchTool('video'));
  const send=async(text='Apply draft')=>{await page.fill('#as-input',text);await page.click('#as-send')};
  const expectPlan=async()=>page.waitForSelector('#as-apply');
  const apply=async()=>{await expectPlan();await page.click('#as-apply')};
  const save=()=>page.evaluate(()=>StudioEditor.save());
  const prompt=()=>page.inputValue('#prompt');
  actions=[{type:'video',prompt:'<b>Test</b>',duration:5,ratio:'tall',quality:'high'},{type:'theme',mode:'light'}];
  await page.click('#as-think');await send();await expectPlan();
  assert.equal(await prompt(),'Private original');
  assert.equal(await page.locator('#as-log img,#as-log b').count(),0);
  assert.equal(calls.at(-1).thinking,true);assert.equal(calls.at(-1).context.prompt,'Private original');
  assert.ok(!JSON.stringify(calls.at(-1)).includes('NEVER SEND'));
  await apply();assert.equal(await prompt(),'<b>Test</b>');
  assert.equal(await page.inputValue('#duration'),'5');
  assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
  await page.getByRole('button',{name:'Undo changes'}).click();
  assert.equal(await prompt(),'Private original');
  await send();await expectPlan();await page.fill('#prompt','Revised manually');await apply();
  assert.equal(await prompt(),'Revised manually');
  await page.getByText(/workspace changed/).last().waitFor();
  actions=[{type:'video',prompt:'Should not apply'}, {type:'open',target:'quit'}];await send();
  await page.getByText(/unsupported control/).last().waitFor();
  assert.equal(await page.locator('#as-apply').count(),0);
  actions=[{type:'timeline',transition:'fade',masterVolume:70,ratio:'tall'},{type:'caption',text:'Tiny story',style:'title',seconds:2}];
  await send();await apply();assert.equal((await save()).masterVolume,70);
  assert.equal((await save()).captions[0].text,'Tiny story');
  await page.click('#timeline-undo');assert.equal((await save()).captions.length,0);
  actions=[{type:'image',prompt:'A still',ratio:'wide'}];await send();await apply();
  assert.equal(await page.inputValue('#creative-prompt'),'A still');
  actions=[{type:'video',prompt:'A local film'},{type:'render',target:'video'}];
  await send();await apply();await page.waitForSelector('#as-confirm');assert.equal(renders.length,0);
  await page.keyboard.press('Escape');await page.waitForSelector('#as-confirm',{state:'detached'});assert.equal(renders.length,0);
  await send();await apply();await page.click('#as-confirm');
  await page.getByText('Added to the render queue.').waitFor();assert.equal(renders.length,1);
  assert.equal(renders[0].prompt,'A local film');
  const queueDraft=async a=>{
   const previous=renders.length;
   actions=[a,{type:'render',target:a.type}];
   await send();await apply();await page.waitForSelector('#as-confirm');
   assert.equal(renders.length,previous);
   await page.click('#as-confirm');await page.waitForSelector('#as-busy',{state:'hidden'});
   assert.equal(renders.length,previous+1);assert.equal(renders.at(-1).model,a.type);
   return renders.at(-1)
  };
  const music=await queueDraft({type:'music',prompt:'Fixture',lyrics:'Placeholder',duration:22,bpm:90,keyscale:'C minor',timesignature:3});
  assert.equal(music.duration,22);assert.equal(music.lyrics,'Placeholder');assert.equal(music.timesignature,'3');
  await page.getByRole('button',{name:'Undo changes'}).click();
  assert.equal(await page.inputValue('#music-duration'),'30');assert.equal(await page.inputValue('#music-prompt'),'');
  await page.click('.swChoice:text-is("3")');
  actions=[{type:'music',prompt:'Three local takes'},{type:'render',target:'music'}];
  await send();await apply();await page.waitForSelector('#as-confirm');
  assert.match(await page.textContent('.as-confirm'),/3 local jobs/);
  await page.evaluate(()=>attachments.music.backing.items.push({id:'job.fixture',name:'Do not send.wav'}));
  await page.click('#as-confirm');await page.waitForSelector('#as-busy',{state:'hidden'});
  await page.getByText(/Settings changed. Review the draft/).last().waitFor();
  assert.equal(renders.length,2);
  await page.evaluate(()=>{attachments.music.backing.items=[];drafts.music.takes.value='1';drafts.music.prompt.value='';controls()});
  await page.click('.msMode[data-mode="advanced"]');
  await page.fill('.msSection[open] textarea','Original words');
  actions=[{type:'music',lyrics:'Do not overwrite sections'}];
  await send();await page.getByText(/lyrics are arranged in sections/).last().waitFor();
  assert.equal(await page.locator('#as-apply').count(),0);
  await page.click('.msMode[data-mode="simple"]');
  const voice=await queueDraft({type:'narrate',script:'A synthetic line.',speed:90});
  assert.equal(voice.speed,90);assert.equal(voice.prompt,'A synthetic line.');
  await page.waitForSelector('#creative-speaker option:nth-child(2)',{state:'attached'});
  const alt=await queueDraft({type:'narrate',speakerIndex:1});assert.equal(alt.speaker,'Fixture voice');
  actions=[{type:'mesh',method:'triposr',detail:'high'},{type:'render',target:'mesh'}];await send();await apply();
  await page.getByText(/Choose a model sheet or cutout in/).last().waitFor();assert.equal(renders.length,4);
  await page.evaluate(()=>attachments.mesh.source.items.push({id:'job.fixture',name:'Private.png'}));
  const mesh=await queueDraft({type:'mesh',method:'silhouette',layout:'pair',texture:false,rig:'spine'});
  assert.equal(mesh.assets.source[0].id,'job.fixture');assert.equal(mesh.texture,'false');
  assert.ok(!JSON.stringify(calls.at(-1).context).includes('Private.png'));
  assert.ok(!JSON.stringify(calls.at(-1).context).includes('A synthetic line.'));
  await page.evaluate(()=>switchTool('video'));
  actions=[{type:'project',name:'New workspace'}];await send();await apply();
  await page.waitForFunction(()=>window.projectId==='project');assert.equal(projects[0].action,'create');
  assert.equal(projects[0].draft.video.prompt,'A local film');
  actions=[];waiting=true;await send('Wait');await page.waitForSelector('#as-stop');
  await page.click('#as-stop');await page.getByText('Request stopped.').waitFor();
  assert.ok(calls.some(c=>c.action==='cancel'));waiting=false;
  const cloudCalls=()=>page.evaluate(()=>window.cloudCalls);
  await page.selectOption('#as-model',{value:'openai/gpt-5-mini'});
  await send('Question');await page.waitForSelector('#as-confirm');assert.equal((await cloudCalls()).length,0);
  assert.ok(!(await page.textContent('.as-confirm')).includes('A local film'));
  await page.click('#as-confirm');await page.getByText('Cloud answer').waitFor();
  const cloud=(await cloudCalls())[0];assert.equal(cloud.key,'__TOKEN__');assert.deepEqual(cloud.payload.context,{});
  assert.equal(cloud.payload.messages.length,1);assert.equal(cloud.payload.confirmed,true);
  await page.click('#as-context');await page.check('#as-share');await page.click('#as-context');
  await send('Use my prompt');assert.ok((await page.textContent('.as-confirm')).includes('A local film'));
  await page.click('#as-confirm');await page.waitForFunction(()=>cloudCalls.length===2);
  await page.click('#as-new');await page.click('#as-history');await page.locator('.as-thread').first().click();
  assert.ok(await page.locator('#as-log').getByText('Use my prompt').count());
  // Switching providers must isolate both conversations and context preferences.
  await page.selectOption('#as-model','xai/grok-4.7');
  assert.equal(await page.isChecked('#as-share'),false);
  assert.equal(await page.isVisible('#as-think'),false);
  await send('Ask Grok');await page.waitForSelector('#as-confirm');
  const preview=await page.textContent('.as-confirm');
  assert.match(preview,/grok-4\.7/);assert.match(preview,/charges/i);
  assert.doesNotMatch(preview,/A local film|Use my prompt|Cloud answer/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#as-confirm',{state:'detached'});
  assert.equal((await cloudCalls()).length,2);
  assert.equal(await page.inputValue('#as-input'),'Ask Grok');
  await page.click('#as-send');await page.click('#as-confirm');await expectPlan();
  const grok=(await cloudCalls()).at(-1);
  assert.equal(grok.key,'__TOKEN__');
  assert.deepEqual(grok.payload,{action:'start',provider:'xai',model:'grok-4.7',
   messages:[{role:'user',content:'Ask Grok'}],context:{},confirmed:true});
  assert.equal(await prompt(),'A local film');
  await page.getByRole('button',{name:'Dismiss',exact:true}).click();
  assert.equal(await prompt(),'A local film');
  await send('Apply the edit');await page.click('#as-confirm');await apply();
  assert.equal(await prompt(),'Grok draft');
  await page.getByRole('button',{name:'Undo changes'}).click();
  assert.equal(await prompt(),'A local film');
  await send('Stop this request');await page.click('#as-confirm');await page.click('#as-stop');
  await page.getByText('Provider charges may still apply.',{exact:false}).waitFor();
  assert.ok(calls.some(c=>c.action==='cancel'&&c.id==='grok-test'));
  assert.equal(await page.locator('#as-apply').count(),0);
  assert.equal(await prompt(),'A local film');
  await page.selectOption('#as-model','openai/gpt-5-mini');
  assert.equal(await page.isChecked('#as-share'),true);
  assert.equal(await page.locator('#as-log').getByText('Grok answer').count(),0);
  await page.keyboard.press('Escape');await page.waitForSelector('#studioAssistant',{state:'hidden'});
  // Brand new workspace. Interact only through the assistant through the first two exports.
  sequence=true;renders.length=0;
  await page.reload();await page.click('#assistantToggle');
  await page.waitForSelector('#as-model option[value="local/qwen4"]',{state:'attached'});
  const promptText='Generate a 2 second shot of a paper kite, add a warm grade and a title, then export a vertical MP4.';
  const generated=[{type:'video',model:'wan',duration:2,quality:'draft',steps:8,prompt:'A paper kite in clear skies.'},
   {type:'timeline',ratio:'tall',export:'720',fit:'fill'},{type:'clip',track:'visuals',index:1,look:'warm'},
   {type:'caption',text:'Kite',style:'title',seconds:1},{type:'sequence',source:'new'}];
  actions=generated;
  await send(promptText);await apply();await page.waitForSelector('#as-confirm');
  assert.equal(renders.length,0);
  await page.keyboard.press('Escape');await page.waitForSelector('#as-busy',{state:'hidden'});
  assert.equal(renders.length,0);assert.equal((await save()).assets.visuals.length,0);
  const approve=async text=>{await send(text);await apply();await page.click('#as-confirm')};
  await approve(promptText);await page.waitForSelector('.as-sequence-done');
  const emitted=await page.locator('.as-sequence-done').evaluate(el=>({...el.dataset}));
  assert.equal(renders.length,2);assert.equal(renders[0].model,'wan');assert.equal(renders[1].model,'editor');
  assert.equal(emitted.sourceId,jobs[0].id);assert.equal(emitted.exportId,jobs[1].id);
  assert.notEqual(emitted.sourceId,emitted.exportId);
  const clip=renders[1].assets.visuals[0];
  assert.equal(clip.id,'job.'+emitted.sourceId);assert.equal(clip.look,'warm');assert.equal(clip.seconds,2.04);
  assert.equal(renders[1].ratio,'tall');assert.equal(renders[1].captions[0].text,'Kite');
  assert.equal((await save()).assets.visuals[0].id,clip.id);
  actions=[{type:'clip',track:'visuals',index:1,look:'cool'},{type:'sequence',source:'last'}];
  await approve('Re-export the same source with cooler colors.');
  await page.waitForFunction(()=>document.querySelectorAll('.as-sequence-done').length===2);
  assert.equal(calls.at(-1).context.lastVideo,true);
  assert.equal(renders.length,3);assert.equal(renders[2].assets.visuals[0].id,clip.id);
  assert.equal(renders[2].assets.visuals[0].look,'cool');assert.equal(renders[2].captions[0].text,'Kite');
  actions=generated;await send(promptText);await page.getByText(/timeline contains work/).waitFor();
  assert.equal(renders.length,3);
  await page.reload();await page.click('#assistantToggle');
  await page.waitForSelector('#as-model option[value="local/qwen4"]',{state:'attached'});
  hold=true;await approve(promptText);
  await page.getByText(/Generate · 44%/).waitFor();
  await page.click('#as-stop');await page.getByText(/Sequence stopped/).waitFor();
  assert.deepEqual(cancelled,[jobs.at(-1).id]);assert.equal(renders.length,4);
  hold=false;fail=true;await approve(promptText);await page.getByText(/Fixture failed/).waitFor();
  assert.equal(renders.length,5);assert.equal((await save()).assets.visuals.length,0);
  hold=true;fail=false;await approve(promptText);await page.getByText(/Generate · 44%/).waitFor();
  await page.click('#tools [data-tool=editor]');await page.click('#timeline-title');
  const userDraft=await save();
  jobs.at(-1).status='done';await page.getByText(/project or timeline changed/).waitFor();
  assert.equal(renders.length,6);assert.deepEqual(await save(),userDraft);
  assert.deepEqual(errors,[]);assert.deepEqual(layoutErrors,[]);
  console.log('Assistant passed. Draft safeguards, undo, render gates, local and cloud controls, Grok consent and cancellation, layouts and history.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
