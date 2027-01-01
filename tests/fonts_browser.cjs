// Run with Playwright and Python 3. All HTTP responses are local fixtures.
'use strict';
const path=require('node:path'), assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const bundle=JSON.parse(execFileSync(process.env.VG_PYTHON||'python',['-B','-c',
 "import fonts,json,base64;print(json.dumps({k:[name,base64.b64encode(data).decode()] for k,(name,data) in fonts._bundle().items()}))"
],{cwd:path.dirname(web),windowsHide:true,maxBuffer:12*1024*1024,encoding:'utf8'}));
const rows=Object.entries(bundle).map(([id,[name]])=>({id,key:name,name,custom:false}));
const file=Buffer.from(bundle.pacifico[1],'base64');
const id='u'+createHash('sha256').update(file).digest('hex');
const csp="default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:768}}),errors=[],uploads=[];
  page.setDefaultTimeout(10000);
  page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{
   const req=route.request(),u=new URL(req.url()),url=u.pathname;
   if(url==='/api/state')return route.fulfill({json:{ready:true,gpu:'Desktop',error:'',jobs:[],available:{editor:true}}});
   if(url.startsWith('/api/fonts')){
    if(req.headers()['x-studio']!=='__TOKEN__')return route.fulfill({status:403});
    if(url==='/api/fonts'){
     if(req.method()==='GET')return route.fulfill({json:{fonts:rows}});
     uploads.push([u.searchParams.get('name'),req.postDataBuffer().equals(file)]);
     const face={id,key:id,name:'Pacifico',custom:true};
     rows.push(face);
     return route.fulfill({json:face});
    }
    if(url==='/api/fonts/licenses')return route.fulfill({path:path.join(web,'..','font-licenses.txt')});
    const key=url.split('/').pop();
    return route.fulfill({body:key===id?file:Buffer.from(bundle[key][1],'base64'),contentType:'font/ttf'});
   }
   if(url.startsWith('/api/'))return route.fulfill({json:{projects:[],items:[]}});
   if(url==='/')return route.fulfill({path:path.join(web,'index.html'),headers:{'content-security-policy':csp}});
   if(/^\/[\w.-]+$/.test(url))return route.fulfill({path:path.join(web,url.slice(1))});
   return route.abort();
  });
  const click=id=>page.click('#timeline-'+id);
  const saved=()=>page.evaluate(()=>StudioEditor.save().captions[0].font);
  const loaded=key=>page.waitForFunction(alias=>[...document.fonts].some(f=>f.family===alias&&f.status==='loaded'),'StudioFace_'+key);
  await page.goto('http://127.0.0.1:7828/');
  await page.click('#tools [data-tool=editor]');
  await click('title');
  await page.waitForFunction(()=>document.querySelectorAll('#timeline-font option').length===28);
  await click('browse-fonts');
  const search=page.locator('#timeline-font-browser input[type=search]');
  await search.fill('no such font');
  assert.equal(await page.locator('.tl-face').count(),0);
  await search.fill('BUNG');
  await loaded('bungee');
  const sample=page.locator('.tl-face[data-font=Bungee] span');
  assert.equal(await sample.innerText(),'New title');
  assert.match(await sample.evaluate(n=>getComputedStyle(n).fontFamily),/StudioFace_bungee/);
  await sample.click();
  assert.equal(await saved(),'Bungee');
  assert.match(await page.locator('.tl-cue').evaluate(n=>n.style.fontFamily),/StudioFace_bungee/);
  await click('browse-fonts');
  await click('font-licenses');
  await page.waitForFunction(()=>document.querySelector('.tl-font-terms').textContent.includes('SIL OPEN FONT LICENSE'));
  await click('font-licenses');
  await page.setViewportSize({width:390,height:740});
  assert.ok(await page.locator('#timeline-font-browser').evaluate(n=>n.scrollWidth<=n.clientWidth));
  await page.setViewportSize({width:1366,height:768});
  const add=buffer=>page.setInputFiles('#timeline-font-file',{name:'New font.ttf',mimeType:'font/ttf',buffer});
  await add(Buffer.from('invalid font'));
  await page.waitForFunction(()=>document.querySelector('.tl-face-status').textContent.includes('valid TTF'));
  assert.deepEqual(uploads,[]);
  await add(file);
  await loaded(id);
  assert.deepEqual(uploads,[['New font.ttf',true]]);
  assert.equal(await saved(),id);
  assert.equal(await page.locator('#timeline-font optgroup[label="My fonts"] option').innerText(),'Pacifico');
  await click('undo');
  assert.equal(await saved(),'Bungee');
  await click('redo');
  assert.equal(await saved(),id);
  await page.evaluate(()=>StudioEditor.load(StudioEditor.save()));
  assert.equal(await saved(),id);
  await page.evaluate(()=>{
   const s=StudioEditor.save();s.captions[0].font='u'+'a'.repeat(64);StudioEditor.load(s);
  });
  assert.match(await page.locator('#timeline-font option:checked').innerText(),/Arial fallback/);
  assert.deepEqual(errors,[]);
  console.log('Font picker, search, preview, licenses, narrow layout, import, undo, reload and fallback passed');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
