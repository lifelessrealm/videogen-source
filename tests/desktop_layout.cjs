// Run with node tests/desktop_layout.cjs. Requires Playwright and Chromium.
// All pages and API calls are local fixtures. No native controls are invoked.
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const packs=Array.from({length:24},(_,i)=>({
 id:String(i),name:'Sample model '+i,group:'Local',size:1000000,remaining:1000000,
 description:'An optional pack for a local model. Includes a longer description.',requires:[]
}));
const sizes=[[680,520],[770,650],[940,575],[961,630],[1024,720],[1120,810],
 [1220,658],[1366,768],[1444,917],[1920,1024],[2560,1400],[3840,2160]];

async function desktop(page,platform){
 await page.route('**/*',route=>{
  const {pathname}=new URL(route.request().url());
  if(pathname==='/api/state')return route.fulfill({json:{
   ready:true,error:'',gpu:'NVIDIA GeForce RTX 3080 Ti · 12 GB',jobs:[],free:100,
   available:{wan:true,h3:true,editor:true,edit:true,mesh:true,image:true,narrate:true}
  }});
  if(pathname==='/api/models')return route.fulfill({json:{packs,selected:[],folder:'Models',transfer:{}}});
  if(pathname.startsWith('/api/'))return route.fulfill({json:{projects:[],items:[]}});
  if(pathname==='/')return route.fulfill({path:path.join(web,'index.html')});
  if(/^\/[\w.-]+$/.test(pathname))return route.fulfill({path:path.join(web,pathname.slice(1))});
  return route.abort();
 });
 await page.goto('http://127.0.0.1:7828/');
 await page.evaluate(platform=>{
  let mode='window';
  window.pywebview={api:{controls:async(_,action)=>{
   if(action==='desktop')return platform;
   if(action==='toggle')mode=mode==='window'?'maximized':'window';
   if(action==='fullscreen')mode=mode==='fullscreen'?'window':'fullscreen';
   return mode;
  }}};
  window.dispatchEvent(new Event('pywebviewready'));
 },platform);
 await page.waitForSelector('#chrome');
 await page.keyboard.press('F11');
 await page.waitForSelector('html.full-window');
 await page.keyboard.press('Escape');
 await page.waitForSelector('html:not(.maximized)');
 const tools=await page.locator('#tools [data-tool]').evaluateAll(nodes=>nodes.map(n=>n.dataset.tool));
 assert.ok(tools.length>=11);
 for(const [width,height] of sizes){
  await page.setViewportSize({width,height});
  for(const tool of tools){
   const problems=await page.evaluate(tool=>{
    switchTool(tool);
    const failures=[];
    for(const selector of ['body','.top','#create','#tools','.panel','.preview','#extra','#videoFields','#songDock','#screen','#strip','#viewer']){
     const el=document.querySelector(selector);
     if(el.scrollWidth>el.clientWidth+2)failures.push(selector+' horizontal overflow');
     if(!['#extra','#videoFields'].includes(selector)&&el.scrollHeight>el.clientHeight+2)failures.push(selector+' vertical overflow');
    }
    for(const el of document.querySelectorAll('#chrome button,#go,#tools button')){
     const r=el.getBoundingClientRect();
     if(r.width===0||r.left<0||r.right>innerWidth||r.bottom>innerHeight)failures.push(el.id||el.textContent);
    }
    if(document.querySelector(tool==='music'?'#songDock':tool==='faces'?'.swapPanel':tool==='voice'?'.vocalStudio':'.preview').getBoundingClientRect().bottom<innerHeight*.9)failures.push('unused height');
    return failures;
   },tool);
   assert.deepEqual(problems,[],platform+' '+width+' × '+height+' '+tool+' '+problems);
  }
  await page.click('#modelSettings');
  await page.waitForSelector('#mm-list input');
  const r=await page.locator('#modelManager').boundingBox();
  assert.ok(r.y>=0&&r.y+r.height<=height+1,'Settings bounds at '+width+' × '+height+' '+JSON.stringify(r));
  await page.click('#mm-close');
 }
}

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  for(const platform of ['win32','darwin']){
   const page=await browser.newPage();
   const errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   await desktop(page,platform);
   assert.deepEqual(errors,[]);
   console.log(platform+' toolbar, tools, and model dialog fit all '+sizes.length+' sizes');
   await page.close();
  }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
