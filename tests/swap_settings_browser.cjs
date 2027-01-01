// Exercise real attachment helpers and project round-trips without a face model or personal media.
'use strict';
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const web=path.join(__dirname,'..','site','studio','web');
const pixel=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const file=name=>({name,buffer:pixel,mimeType:'image/png'});
const errors=[],state={jobs:[],available:{faces:true,wan:true,edit:true},ready:true,folder:'Studio',gpu:'Test'};
let uploads=0;
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
 try{
  const page=await browser.newPage({viewport:{width:1160,height:800}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.stack));
  await page.route('**/*',async route=>{
   const req=route.request(),{hostname,pathname}=new URL(req.url());
   if(hostname!=='127.0.0.1'){errors.push('Unexpected network request');return route.abort()}
   if(pathname==='/')return route.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(web,'index.html'),'utf8').replace('__TOKEN__','test')});
   if(pathname==='/api/state')return route.fulfill({json:state});
   if(pathname==='/api/upload')return route.fulfill({json:{id:String(++uploads).padStart(32,'0')+'.png'}});
   if(pathname.startsWith('/api/'))return route.fulfill({json:{items:[],projects:[]}});
   if(/^\/(media|poster|asset)\//.test(pathname))return route.fulfill({contentType:'image/png',body:pixel});
   if(/^\/[\w.-]+$/.test(pathname)&&fs.existsSync(path.join(web,pathname.slice(1))))return route.fulfill({path:path.join(web,pathname.slice(1))});
   return route.fulfill({status:404})
  });
  await page.goto('http://127.0.0.1:7892/');
  await page.click('#tools [data-tool=faces]');
  const card=page.locator('.swapSettings'),toggle=card.getByRole('switch',{name:'Group shot'});
  await card.waitFor();
  assert.equal(await page.inputValue('#faces-strength'),'1');
  assert.equal(await page.inputValue('#faces-detail'),'normal');
  assert.equal(await toggle.getAttribute('aria-checked'),'false');
  await page.setInputFiles('#faces-source',file('An extra long example original filename for testing.png'));
  await page.setInputFiles('#faces-reference',file('first.png'));
  await card.locator('.ss-reference .dropzone').evaluate((zone,bytes)=>{
   const dataTransfer=new DataTransfer();
   dataTransfer.items.add(new File([new Uint8Array(bytes)],'second.png',{type:'image/png'}));
   for(const name of ['dragover','drop'])zone.dispatchEvent(new DragEvent(name,{bubbles:true,cancelable:true,dataTransfer}))
  },Array.from(pixel));
  await card.locator('.ssChoice[data-detail=fine]').click();
  await page.press('#faces-strength','ArrowLeft');
  assert.equal(await card.locator('.ssValue').textContent(),'90%');
  await toggle.click();
  const denied=await page.evaluate(async()=>{try{await toolPayload('faces');return ''}catch(e){return e.message}});
  assert.match(denied,/solo|original|match/i);
  assert.equal(uploads,0);
  await page.evaluate(async()=>loadPanel((await snapshot()).panels.faces));
  assert.equal(await toggle.getAttribute('aria-checked'),'true');
  assert.equal(await page.isVisible('#faces-match-area'),true);
  state.jobs.push({id:'7'.repeat(24),status:'done',file:'solo.png',settings:{model:'image',prompt:'Solo shot'}});
  await page.evaluate(()=>refresh());
  await card.locator('.ss-match .fromLibrary').click();await page.click('.libraryChoice');
  await toggle.click();
  assert.equal(await toggle.getAttribute('aria-checked'),'true');
  const payload=await page.evaluate(()=>toolPayload('faces'));
  assert.equal(payload.strength,.9);assert.equal(payload.detail,'fine');
  assert.equal(payload.assets.reference.length,2);assert.equal(payload.assets.match[0].id,'job.'+'7'.repeat(24));
  const saved=await page.evaluate(async()=>(await snapshot()).panels.faces);
  await page.evaluate(s=>loadPanel(s),saved);
  assert.equal(await toggle.getAttribute('aria-checked'),'true');
  assert.equal(await card.locator('.ssChoice[data-detail=fine]').getAttribute('aria-pressed'),'true');
  await card.locator('.ss-match button[aria-label="Remove solo.png"]').click();
  await toggle.click();assert.equal(await toggle.getAttribute('aria-checked'),'false');
  const refs=card.locator('.ss-reference .fileLine');
  await refs.first().hover();await refs.first().getByLabel('Move later').click();
  assert.equal(await page.evaluate(()=>attachments.faces.reference.items[0].name),'second.png');
  await refs.first().hover();await refs.first().getByLabel('Remove second.png').click();
  await page.setInputFiles('#faces-reference',Array.from({length:11},(_,i)=>file(i+'.png')));
  assert.equal(await refs.count(),12);
  await page.setInputFiles('#faces-reference',file('thirteenth.png'));
  assert.equal(await refs.count(),12);
  for(const [width,height] of [[650,520],[992,647],[1440,880],[1920,1080]]){
   await page.setViewportSize({width,height});
   for(const theme of ['dark','light']){
    await page.evaluate(t=>setTheme(t),theme);
    assert.ok(await card.evaluate(c=>c.clientWidth>0&&c.scrollWidth<=c.clientWidth+1),'settings overflow at '+width);
    await page.locator('#faces-strength').scrollIntoViewIfNeeded();
    assert.ok(await card.evaluate(c=>c.querySelector('#faces-strength').getBoundingClientRect().bottom<=c.getBoundingClientRect().bottom+1))
   }
  }
  assert.deepEqual(errors,[]);
  console.log('Face settings passed. File and Library inputs, group matching, detail, blend, twelve references and project reuse.')
 }catch(e){console.error(errors);throw e}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
