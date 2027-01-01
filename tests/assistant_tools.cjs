// Independent assistant primitives on a detached project. The local API is mocked.
'use strict';
const path=require('node:path'),assert=require('node:assert/strict'),{existsSync}=require('node:fs');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const sample={
  fps:24,transition:'fade',overlap:.25,assets:{
    visuals:[
      {id:'job.'+'1'.repeat(24),name:'One.mp4',seconds:4,trim:.5,speed:1.6},
      {id:'2'.repeat(32)+'.png',name:'Two.png',seconds:3}],
    sound:[{id:'3'.repeat(32)+'.wav',name:'Speech.wav',role:'dialogue',seconds:3,at:0},
      {id:'4'.repeat(32)+'.wav',name:'Underscore.wav',role:'effects',seconds:8,at:.25}]
  },captions:[{text:'Private text',at:3.5,seconds:1}]
};
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try{
    const page=await browser.newPage(),errors=[],requests=[];
    const custom='u'+'9'.repeat(64);
    let cuts=[[1,2]];
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',route=>{
      const req=route.request(),url=new URL(req.url()).pathname;
      if(url==='/api/state')return route.fulfill({json:{ready:true,gpu:'Desktop',error:'',jobs:[],available:{editor:true}}});
      if(url==='/api/fonts')return route.fulfill({json:{fonts:[
        {id:'anton',name:'Anton',key:'Anton'}, {id:custom,name:'Local font',key:custom,custom:true}
      ]}});
      if(url==='/api/audio-tools'){
        const body=req.postDataJSON();
        requests.push(body);
        return route.fulfill({json:body.action==='beat'?{offset:.125,bpm:120}:{cuts}});
      }
      if(url.startsWith('/api/'))return route.fulfill({json:{projects:[],items:[]}});
      if(url==='/')return route.fulfill({path:path.join(web,'index.html')});
      if(/^\/[\w.-]+$/.test(url)&&existsSync(path.join(web,url.slice(1))))return route.fulfill({path:path.join(web,url.slice(1))});
      return route.abort();
    });
    await page.goto('http://127.0.0.1:7828/');
    const fonts=await page.evaluate(()=>StudioEditor.assistantFonts());
    assert.deepEqual(fonts.find(f=>f.name==='Arial'),{name:'Arial',key:'Arial'});
    assert.deepEqual(fonts.find(f=>f.name==='Anton'),{name:'Anton',key:'Anton'});
    assert.deepEqual(fonts.find(f=>f.name==='Local font'),{name:'Local font',key:custom});

    // Validate plans before changing the visible timeline.
    const initial=await page.evaluate(()=>StudioEditor.save());
    const run=(action,draft=sample)=>page.evaluate(async({draft,action})=>{
      try{return {summary:await TimelineAudio.edit(draft,action),draft}}
      catch(e){return {error:e.message,draft}}
    },{draft,action});
    const fails=async(action,reason,draft=sample)=>{
      const result=await run(action,draft);
      assert.match(result.error,reason);
      assert.deepEqual(result.draft,draft);
    };
    const beat={type:'beat_sync',index:2,beats:4};
    let result=await run({...beat,bpm:120});
    assert.match(result.summary,/1 cut after 4 beats/);
    assert.equal(result.draft.assets.visuals[0].seconds,2.25);
    assert.equal(result.draft.assets.visuals[1].transition,'cut');
    assert.equal(result.draft.assets.sound[1].role,'music');
    assert.equal(requests.length,0);
    result=await run(beat);
    assert.equal(result.draft.assets.visuals[0].seconds,2.375);
    assert.deepEqual(requests.shift(),{id:sample.assets.sound[1].id,seconds:8,trim:0,speed:1,action:'beat'});
    for(const level of ['gentle','balanced','deep','off']){
      result=await run({type:'smart_audio',index:2,level});
      assert.equal(result.draft.duckLevel,level);
      assert.equal(result.draft.assets.sound[1].role,level==='off'?'effects':'music');
      assert.deepEqual(result.draft.assets.sound[0],sample.assets.sound[0]);
    }
    const motion={type:'motion',index:1};
    for(const [preset,zooms,pan] of [
      ['push',[100,135],[50,50]],['pull',[135,100],[50,50]],['left',[145,145],[95,5]],
      ['right',[145,145],[5,95]],['reset',[],[]]
    ]){
      result=await run({...motion,preset});
      const path=result.draft.assets.visuals[0].keyframes;
      assert.deepEqual(path.map(k=>k.zoom),zooms);
      assert.deepEqual(path.map(k=>k.x),pan);
    }
    result=await run({...motion,preset:'push',zoom:189});
    assert.equal(result.draft.assets.visuals[0].keyframes[1].zoom,189);
    const keyframes=[{at:0,zoom:120,x:50,y:50},{at:100,zoom:200,x:70,y:20}];
    result=await run({...motion,keyframes,easing:'linear'});
    assert.deepEqual(result.draft.assets.visuals[0].keyframes,keyframes);
    const silence={type:'trim_silence',track:'visuals',index:1};
    result=await run(silence,result.draft);
    assert.deepEqual(requests.shift(),{action:'silence',id:sample.assets.visuals[0].id,
      seconds:4,trim:.5,speed:1.6,threshold:-38,pause:.6,padding:.1});
    assert.deepEqual(result.draft.assets.visuals.map(c=>c.seconds),[1,2,3]);
    assert.equal(result.draft.assets.visuals[1].trim,3.7);
    assert.equal(result.draft.assets.visuals[1].keyframes[0].zoom,160);
    assert.equal(result.draft.captions[0].at,2.5);
    result=await run({...silence,track:'sound',index:2,pause:1});
    assert.equal(requests.shift().pause,1);
    assert.deepEqual(result.draft.assets.sound.map(c=>c.at),[0,.25,1.25]);
    assert.deepEqual(result.draft.captions,sample.captions);

    const one=structuredClone(sample);one.assets.visuals.pop();
    await fails(beat,/two visual clips/,one);
    const short=structuredClone(sample);
    short.assets.visuals.splice(1,0,{...sample.assets.visuals[0],seconds:.3});
    await fails({...beat,bpm:120},/Clip 2 needs/,short);
    await fails({...motion,keyframes:keyframes.slice().reverse()},/increasing/);
    await fails({...motion,preset:'pull',zoom:401},/Zoom/);
    await fails({...motion,keyframes:[{...keyframes[0],x:-1}]},/Pan X/);
    await fails({...motion,index:0,preset:'left'},/starting at 1/);
    await fails({...silence,index:2},/Choose a video/);
    await fails({...silence,padding:7},/Padding/);
    assert.deepEqual(requests,[]);
    cuts=[[0,9]];
    await fails(silence,/timings/);
    const stale=await page.evaluate(async({sample,beat})=>{
      const response=TimelineAudio.edit(sample,beat);
      sample.captions[0].text='Changed while waiting';
      try{await response}catch(e){return {error:e.message,draft:sample}}
    },{sample,beat});
    assert.match(stale.error,/timeline changed/);
    assert.deepEqual(stale.draft.assets,sample.assets);
    assert.equal(stale.draft.captions[0].text,'Changed while waiting');
    assert.deepEqual(await page.evaluate(()=>StudioEditor.save()),initial);

    await page.click('#tools [data-tool=editor]');
    await page.evaluate(d=>StudioEditor.load(d),sample);
    assert.equal(await page.inputValue('#timeline-speed'),'1.6');
    const rates=await page.locator('#timeline-speed option').evaluateAll(nodes=>nodes.map(n=>Number(n.value)));
    assert.deepEqual(rates,[.25,.5,.75,1,1.25,1.5,1.6,2,3,4]);
    assert.deepEqual(errors,[]);
    console.log('Detached timeline actions, analysis privacy, rollback, stale responses, fonts and custom speeds passed.');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
