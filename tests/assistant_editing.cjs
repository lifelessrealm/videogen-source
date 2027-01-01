'use strict';
// Run with node tests/assistant_editing.cjs. No real models, user assets, or export jobs.
// The plan mirrors a Qwen3 8B Compact response to the two-shot synthetic promo test.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const plan=[
 {type:'beat_sync',index:1,beats:4},
 {type:'smart_audio',index:1,level:'balanced'},
 {type:'trim_silence',track:'visuals',index:2},
 {type:'motion',index:1,preset:'push'},
 {type:'caption',text:'LIFT OFF',style:'title',font:'Bungee',animation:'stamp',seconds:1.5},
 {type:'clip',track:'visuals',index:2,transition:'hblur'},
 {type:'timeline',export:'720',fps:30,fit:'fill'},
 {type:'render',target:'editor'}
];
const first='a'.repeat(32)+'.mp4',second='b'.repeat(32)+'.mp4',ticks='c'.repeat(32)+'.wav';
const draft={assets:{visuals:[
 {id:first,name:'Launch.mp4',seconds:4},{id:second,name:'Orbit.mp4',seconds:4}
],sound:[{id:ticks,name:'Ticks.wav',seconds:8,at:0,role:'dialogue'}]},captions:[],fps:30,overlap:.5};
const prompt='Sync my two videos every four beats. Duck audio 1 under dialogue, trim pauses from video 2, '+
 'slowly push in on video 1, and use a whip blur into video 2. Add LIFT OFF in Bungee with a stamp '+
 'animation for 1.5 seconds and export a 720p MP4.';

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1600,height:980}});
  const errors=[],requests=[],analysis=[],exports=[];
  let actions=plan,badCuts=false;
  page.setDefaultTimeout(6000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   const send=json=>route.fulfill({json});
   if(url.host!=='127.0.0.1:7828'){errors.push('Unexpected host '+url.host);return route.abort()}
   if(p==='/api/state')return send({ready:true,error:'',gpu:'Fixture',jobs:[],available:{editor:true,qwen8gguf:true}});
   if(p==='/api/assistant'){
    const body=req.postDataJSON();
    if(body.action==='models')return send({models:[{id:'qwen8gguf',name:'Qwen3 8B · Compact',reasoning:true,installed:true}]});
    requests.push(body);
    return send({status:'done',text:'Review the edits, sync, title, and export.',actions});
   }
   if(p==='/api/audio-tools'){
    const data=req.postDataJSON();analysis.push(data);
    if(data.action==='beat')return send({bpm:120,offset:0});
    if(data.action==='silence')return send({cuts:badCuts?[[2,1]]:[[1.1,1.9]]});
   }
   if(p==='/api/fonts')return send({fonts:[{id:'bungee',key:'Bungee',name:'Bungee'}]});
   // Only timeline metadata is needed. Skip decoding video, audio and font binaries.
   if(p.startsWith('/asset/')||p.startsWith('/api/fonts/'))return route.fulfill({status:204});
   if(p==='/api/render'){exports.push(req.postDataJSON());return send({id:'fixture'})}
   if(p==='/api/projects')return send({projects:[],items:[]});
   if(p==='/')return route.fulfill({path:path.join(web,'index.html')});
   if(/^\/[\w.-]+$/.test(p)&&fs.existsSync(path.join(web,p.slice(1))))return route.fulfill({path:path.join(web,p.slice(1))});
   errors.push('Unexpected request '+p);return route.abort();
  });
  await page.goto('http://127.0.0.1:7828/');
  await page.click('#tools [data-tool=editor]');
  await page.evaluate(data=>StudioEditor.load(data),draft);
  await page.click('#assistantToggle');
  await page.waitForSelector('#as-model option[value="local/qwen8gguf"]',{state:'attached'});
  const save=()=>page.evaluate(()=>StudioEditor.save());
  const before=await save();
  const send=async(proposal=plan)=>{
   actions=proposal;
   await page.fill('#as-input',prompt);
   await page.click('#as-send');
  };
  const review=async()=>{
   await send();
   await page.waitForSelector('#as-apply');
   return page.locator('.as-plan').last().innerText();
  };
  const apply=async()=>{
   await page.click('#as-apply');
   await page.waitForSelector('#as-confirm');
   const dialog=await page.locator('.as-confirm').innerText();
   assert.match(dialog,/Queue Timeline/i);
   assert.match(dialog,/3 visuals.*1 audio.*1 caption/i);
   assert.equal(exports.length,0,'Render started before confirmation');
  };
  const rejected=async(proposal,message)=>{
   const problems=page.locator('#as-log .as-error');
   const index=await problems.count();
   await send(proposal);
   await problems.nth(index).waitFor();
   assert.match(await problems.nth(index).innerText(),message);
   assert.equal(await page.locator('#as-apply,#as-confirm').count(),0);
   assert.deepEqual(await save(),before);
   assert.equal(exports.length,0);
  };

  const text=await review();
  assert.match(text,/120 BPM/);
  assert.match(text,/0\.8s shorter/);
  for(const item of ['Smart audio','Motion keyframes','LIFT OFF','Bungee','stamp','hblur','720','Request Timeline render']){
   assert.ok(text.includes(item),'Missing review detail: '+item);
  }
  const request=requests[0];
  assert.equal(request.provider,'local');
  assert.equal(request.model,'qwen8gguf');
  assert.equal(request.context.tool,'editor');
  assert.deepEqual(request.context.timeline.visualKinds,['video','video']);
  assert.deepEqual(request.context.timeline.soundRoles,['dialogue']);
  assert.ok(request.context.timeline.fonts.includes('Bungee'));
  const serialized=JSON.stringify(request.context);
  for(const secret of [first,second,ticks,'Launch.mp4','Orbit.mp4','Ticks.wav'])assert.ok(!serialized.includes(secret));
  assert.deepEqual(analysis,[
   {action:'beat',id:ticks,trim:0,speed:1,seconds:8},
   {action:'silence',id:second,trim:0,speed:1,seconds:4,threshold:-38,pause:.6,padding:.1}
  ]);
  assert.deepEqual(await save(),before,'A proposal must not mutate the timeline');
  await apply();
  const edited=await save();
  assert.equal(analysis.length,2,'Approval should use the reviewed timings');
  assert.equal(edited.export,'720');
  assert.equal(edited.fps,30);
  assert.equal(edited.fit,'fill');
  assert.equal(edited.duckLevel,'balanced');
  assert.equal(edited.assets.sound[0].role,'music');
  const [intro,orbit,tail]=edited.assets.visuals;
  assert.deepEqual(edited.assets.visuals.map(c=>c.id),[first,second,second]);
  assert.deepEqual([orbit.trim,orbit.seconds,tail.trim,tail.seconds],[0,1.1,1.9,2.1]);
  assert.equal(orbit.transition,'hblur');
  assert.equal(tail.transition,'cut');
  const {spans,fps}=await page.evaluate(()=>StudioEditor.draftLayout(StudioEditor.save()));
  const center=spans[1].at+spans[1].overlap/2;
  assert.ok(Math.abs(center-2)<=.5/fps+1e-6,'Transition center must land within half a frame of the fourth beat');
  assert.equal(intro.easing,'smooth');
  assert.deepEqual(intro.keyframes,[{at:0,x:50,y:50,zoom:100},{at:100,x:50,y:50,zoom:135}]);
  const [caption]=edited.captions;
  assert.deepEqual([caption.text,caption.style,caption.at,caption.seconds,caption.font,caption.animation],
   ['LIFT OFF','title',0,1.5,'Bungee','stamp']);

  await page.keyboard.press('Escape');
  await page.waitForSelector('#as-confirm',{state:'detached'});
  assert.equal(exports.length,0);
  assert.deepEqual(await save(),edited,'Declining export should retain the approved draft');
  await page.click('.tl-captions .tl-block');
  assert.equal(await page.inputValue('#timeline-font'),'Bungee');
  await page.getByRole('button',{name:'Undo changes'}).click();
  await page.getByText('Restored the previous settings.').waitFor();
  assert.deepEqual(await save(),before,'One undo should restore every original clip and audio role');

  // An explicit transition before beat sync should survive and not shift later hard cuts.
  const longer=structuredClone(draft);
  longer.assets.visuals.push({...longer.assets.visuals[0]});
  await page.evaluate(data=>StudioEditor.load(data),longer);
  await send([plan[5],plan[0],plan[4],plan[7]]);
  await page.waitForSelector('#as-apply');
  await apply();
  const layout=await page.evaluate(()=>StudioEditor.draftLayout(StudioEditor.save()));
  assert.equal(layout.spans[1].item.transition,'hblur');
  assert.ok(Math.abs(layout.spans[1].at+layout.spans[1].overlap/2-2)<=.5/layout.fps+.00001);
  assert.equal(layout.spans[2].at,4);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#as-confirm',{state:'detached'});
  await page.evaluate(data=>StudioEditor.load(data),draft);

  // Earlier operations on a draft copy must not leak through when a later one fails.
  badCuts=true;
  await rejected(plan,/pause timings/i);
  badCuts=false;
  await rejected([...plan.slice(0,4),{...plan[4],font:'Missing Family'}],/font.*unavailable/i);
  await rejected([{type:'motion',index:1,keyframes:[
   {at:100,x:50,y:50,zoom:115},{at:0,x:50,y:50,zoom:100}]}],/unsupported|keyframe/i);

  await review();
  await page.evaluate(()=>StudioEditor.load({...StudioEditor.save(),masterVolume:54}));
  await page.click('#as-apply');
  await page.getByText(/workspace changed/i).last().waitFor();
  assert.deepEqual(await save(),{...before,masterVolume:54});
  assert.equal(await page.locator('#as-confirm').count(),0);
  assert.equal(exports.length,0);

  await page.evaluate(data=>StudioEditor.load(data),draft);
  await review();
  await apply();
  await page.click('#as-confirm');
  await page.getByText('Added to the render queue.').waitFor();
  assert.equal(exports.length,1);
  assert.equal(exports[0].model,'editor');
  assert.equal(exports[0].export,'720');
  assert.deepEqual(exports[0].assets,edited.assets);
  assert.deepEqual(exports[0].captions,edited.captions);
  assert.deepEqual(errors,[]);
  console.log('Assistant timeline review, beat and silence analysis, edits, export, undo and safety checks passed.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
