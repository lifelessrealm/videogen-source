'use strict';
// All fixtures are synthetic. No real app process, user media or model calls.
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const ref={id:'f'.repeat(32)+'.wav',name:'Demo',filename:'Take.wav'};
const source={id:'c'.repeat(32)+'.wav',name:'Sample.wav'};
const item={id:'a'.repeat(24),status:'done',file:'Glacier.mp4',
 settings:{model:'wan',duration:5,prompt:'Snow over the glacier',ratio:'wide',seed:123,quality:'draft',steps:14,negative:''}};
const image={id:'b'.repeat(24),status:'done',file:'Valley.png',settings:{model:'image',operation:'generate',prompt:'Green valley'}};
const transcript={id:'7'.repeat(24),status:'done',progress:100,message:'Ready',file:'Words.srt',settings:{model:'editor',prompt:'Timed words'}};
const profiles={brand:[],voice:[ref],character:[]},errors=[];
const logo='d'.repeat(32)+'.png';
let project,transcription;
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 const page=await browser.newPage({viewport:{width:1400,height:890}});
 try{
  page.setDefaultTimeout(4000);page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
   const req=route.request(),url=new URL(req.url()),p=url.pathname;
   if(url.host!=='127.0.0.1:7828'){errors.push(url.host);return route.abort()}
   const send=json=>route.fulfill({json});
   if(p==='/media/'+transcript.id)return route.fulfill({body:'1\n00:00:00,000 --> 00:00:00,300\nBlue\n\n2\n00:00:00,700 --> 00:00:01,000\nSky\n'});
   if(p==='/api/state')return send({gpu:'Test',jobs:[item,image,transcript,{...item,id:'e'.repeat(24),hiddenLibrary:true}],
    ready:true,available:{wan:true,image:true,sd15:true,voice:true,narrate:true,editor:true,music:true,u2netp:true,realesrgan:true,whisper_tiny:true}});
   if(p==='/api/projects'){
    const data=req.postDataJSON();
    if(data.action==='profiles'){
     if(data.items)profiles[data.kind]=data.items;
     return send({items:profiles[data.kind]})
    }
    if(data.action==='create')project={project:{name:data.name,id:'1'.repeat(24),versions:[]},draft:data.draft};
    if(data.action==='save')project.draft=data.draft;
    return send(project||{projects:[]})
   }
   if(p==='/api/speakers')return send({voices:[]});
   if(p==='/api/fonts')return send({fonts:[]});
   if(p==='/api/upload')return send({id:logo});
   if(p==='/api/render'){
    const payload=req.postDataJSON();
    if(payload.model==='editor'&&payload.autoCaption?.words===1){transcription=payload;return send({id:transcript.id})}
    errors.push('unexpected render');return route.abort()
   }
   if(p.startsWith('/api/'))return send({});
   if(/^\/(asset|media|poster)\//.test(p))return route.fulfill({status:204});
   if(p==='/')return route.fulfill({path:path.join(web,'index.html')});
   if(/^\/[\w.-]+$/.test(p)&&fs.existsSync(path.join(web,p.slice(1))))return route.fulfill({path:path.join(web,p.slice(1))});
   return route.fulfill({status:404})
  });
  await page.goto('http://127.0.0.1:7828/');
  await page.waitForFunction(()=>typeof StudioKit!=='undefined'&&state.ready);
  const open=async tab=>{
   await page.waitForFunction(()=>$('workDialog').open||workMode==='');
   if(tab==='enhance'&&!await page.locator('#workDialog').isVisible())await page.click('#enhanceKit');
   else if(tab==='templates'&&!await page.locator('#workDialog').isVisible())await page.click('#kitLaunch');
   else await page.evaluate(tab=>StudioKit.open(tab),tab)
  };
  const work=page.locator('#workBody'),choose=label=>work.getByRole('button',{name:label,exact:true}).first().click();
  const entry=name=>work.getByLabel(name,{exact:true});
  await open('templates');await page.waitForSelector('#kit-templates');await page.click('#closeWork');
  await page.fill('#prompt','A spring glacier');
  await open('enhance');
  await entry('Camera control').selectOption('orbit');
  await choose('Apply to Video');
  assert.match(await page.inputValue('#prompt'),/glacier[\s\S]+sunrise/);
  assert.equal(await page.evaluate(()=>VideoTuning.read().camera),'orbit');
  await open('cast');await entry('Character name').fill('Astronaut');await entry('Appearance').fill('Blue space suit');
  await choose('Save character');await choose('Apply to Video');assert.match(await page.inputValue('#prompt'),/^Blue space suit/);
  await open('history');assert.equal(await work.getByText('Snow over the glacier',{exact:true}).count(),1);
  await choose('Remove background');
  assert.equal(await page.inputValue('#creative-operation'),'cutout');
  assert.equal(await page.inputValue('#creative-background'),'u2netp');
  await open('history');await choose('Upscale image');assert.equal(await page.inputValue('#creative-upscaler'),'realesrgan');
  await open('history');await choose('Reuse settings');assert.equal(await page.inputValue('#seed'),'123');
  await open('singers');await choose('Voice');
  assert.equal(await page.evaluate(()=>attachments.voice.reference.items[0].id),ref.id);
  await page.evaluate(a=>{const spec=attachments.voice.source;spec.items=[a];redrawFiles(spec)},source);
  await assert.rejects(page.evaluate(()=>toolPayload('voice')),/permission/);
  await page.check('#voice-authorized');await page.selectOption('#voice-format','flac');
  const payload=await page.evaluate(()=>toolPayload('voice'));
  assert.equal(payload.format,'flac');assert.equal(payload.authorized,true);
  await page.evaluate(p=>loadPanel(p),payload);
  assert.equal(await page.isChecked('#voice-authorized'),false);
  await open('singers');await choose('Music');
  assert.equal(await page.evaluate(()=>attachments.music.reference.items[0].id),ref.id);
  assert.equal(await page.isChecked('#music-authorized'),false);
  await open('singers');await choose('Audio');
  await page.waitForSelector('#creative-profile');
  assert.equal(await page.inputValue('#creative-profile'),ref.id);assert.equal(await page.isChecked('#creative-authorized'),false);
  await open('history');await choose('Social cut');
  await entry('Start · seconds').fill('1');await entry('Length · seconds').fill('3');
  await entry('Opening title · Optional').fill('Explore');await choose('Create timeline cut');
  const timeline=()=>page.evaluate(()=>StudioEditor.save());
  let s=await timeline();assert.equal(s.ratio,'tall');assert.equal(s.assets.visuals[0].trim,1);assert.equal(s.assets.visuals[0].seconds,3);
  await open('brand');await entry('Kit name').fill('Daybreak');await entry('Caption font').selectOption('Georgia');
  const png=await page.evaluate(()=>document.createElement('canvas').toDataURL().split(',')[1]);
  await work.locator('input[type=file]').setInputFiles({name:'brand.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
  await choose('Save kit');await choose('Update kit');await choose('Apply to timeline');
  s=await timeline();assert.equal(s.captions[0].font,'Georgia');assert.equal(s.logo.id,logo);
  await page.waitForSelector('#timeline-brand-mark',{state:'attached'});
  await page.click('#timeline-lyrics');
  await entry('Lyrics · One line per caption').fill('Blue sea');
  await choose('Read SRT');
  await page.waitForFunction(()=>document.querySelector('#workStatus').innerText.includes('differ at word 2'));
  assert.equal((await timeline()).captions.length,1);
  await entry('Lyrics · One line per caption').fill('[Verse]\nBlue sky');
  await choose('Listen with Whisper');
  const speech=page.locator('#speech');
  await speech.getByRole('button',{name:'Create captions'}).click();
  await speech.getByRole('button',{name:'Use word timings'}).click();
  assert.equal(transcription.autoCaption.source,'mix');assert.equal(transcription.autoCaption.transcriber,'whisper_tiny');
  await choose('Match my lyrics');await choose('Add karaoke captions');
  assert.deepEqual((await timeline()).captions[1].karaoke,[0,.7]);
  assert.equal(await page.locator('.tl-lyric').count(),2);
  await open('lyrics');await entry('Timing source').selectOption('estimate');
  await entry('Lyrics · One line per caption').fill('Clear view\nThe horizon');
  await choose('Preview estimated timing');await choose('Add karaoke captions');
  assert.equal((await timeline()).captions[3].at,1.5);
  await open('broll');await entry('Script or scene').fill('Snow over the glacier.');
  await choose('Suggest shots');await choose('Add to storyboard');await choose('Append muted shot');
  assert.equal((await timeline()).assets.visuals[1].muted,true);
  await page.setViewportSize({width:660,height:700});
  for(const key of ['brand','cuts','singers','cast','history','enhance','broll','lyrics','templates']){
   await open(key);
   assert.equal(await work.evaluate(n=>n.scrollWidth<=n.clientWidth+1),true,key+' overflows')
  }
  await choose('Create project');
  await page.waitForFunction(()=>currentProject?.name==='Product reveal');
  assert.equal(await page.evaluate(()=>boardData.shots.length),3);assert.equal(await page.inputValue('#duration'),'15');
  assert.deepEqual(errors,[]);console.log('Studio kit fixtures passed.');
 }catch(e){
  console.error(errors,await page.locator('#workStatus').textContent(),await page.locator('#toast').textContent());throw e
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
