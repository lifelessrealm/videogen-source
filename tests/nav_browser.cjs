'use strict';
// No real desktop commands involved. Exercise both desktop layouts with intercepted local assets.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
async function desktop(page,platform){
 await page.route('**/*',route=>{
  const {pathname}=new URL(route.request().url());
  if(pathname==='/api/state')return route.fulfill({json:{
   ready:true,error:'',gpu:'NVIDIA GeForce RTX 3080 Ti · 12 GB',jobs:[],free:100,
   available:{wan:true,h3:true,editor:true,edit:true,mesh:true,image:true,narrate:true}
  }});
  if(pathname.startsWith('/api/'))return route.fulfill({json:{projects:[],items:[]}});
  if(pathname==='/')return route.fulfill({path:path.join(web,'index.html')});
  if(/^\/[\w.-]+$/.test(pathname))return route.fulfill({path:path.join(web,pathname.slice(1))});
  return route.abort();
 });
 await page.addInitScript(platform=>{
  let mode='window';
  window.pywebview={api:{controls:async(_,action)=>{
   if(action==='desktop')return platform;
   if(action==='toggle')mode=mode==='window'?'maximized':'window';
   if(action==='fullscreen')mode=mode==='fullscreen'?'window':'fullscreen';
   return mode;
  }}};
 },platform);
 await page.goto('http://127.0.0.1:7828/');
 await page.waitForSelector('#chrome');
}

async function verify(page){
 page.setDefaultTimeout(5000);
 const toggle=page.locator('#navToggle');
 const check=async shown=>{
  assert.equal(await toggle.getAttribute('aria-expanded'),String(shown));
  assert.equal(await toggle.getAttribute('aria-label'),shown?'Hide navigation':'Show navigation');
  assert.equal(await page.locator('#tools').isVisible(),shown);
  assert.ok(await toggle.isVisible());
 };
 await check(true);
 await page.locator('#prompt').fill('A quiet lighthouse.');
 await page.keyboard.press('Control+b');
 await check(true);
 await page.locator('#system').click();
 await page.keyboard.press('Meta+b');
 await check(true);
 await page.keyboard.press('Escape');
 await page.locator('#tools [data-tool=video]').focus();
 await page.keyboard.press('Control+b');
 await check(false);
 assert.ok(await toggle.evaluate(el=>el===document.activeElement&&getComputedStyle(el).outlineStyle!=='none'));
 assert.equal(await page.locator('#prompt').inputValue(),'A quiet lighthouse.');
 // On a desktop restart the loopback port changes. Preserve this preference there too.
 await page.goto('http://127.0.0.1:7922/');
 await page.waitForSelector('#chrome');
 await check(false);
 await page.keyboard.press('Meta+b');
 await check(true);
 await page.keyboard.press('Control+Shift+b');
 await check(true);
 await page.click('#libView');
 await check(false);
 await toggle.click();
 await check(true);
 assert.ok(await page.locator('#create').isVisible());
 await page.click('#tools [data-tool=editor]');
 await page.waitForSelector('#timeline-zoom');
 await page.evaluate(()=>{
  const slider=document.querySelector('#timeline-zoom');
  slider.value=3;
  slider.dispatchEvent(new Event('input'));
  window.refits=0;
  slider.addEventListener('input',()=>window.refits++);
 });
 await page.keyboard.press('F11');
 await page.waitForSelector('html.full-window');
 await toggle.click();
 await page.waitForFunction(()=>window.refits===1);
 await check(false);
 assert.equal(await page.locator('#timeline-zoom').inputValue(),'3');
 await toggle.click();
 await page.waitForFunction(()=>window.refits===2);
 await check(true);
 await page.keyboard.press('Escape');
 await page.waitForSelector('html:not(.full-window)');
 await page.evaluate(()=>{
  document.querySelector('#projects span').textContent='An example project name much longer than the available space';
 });
 for(const [width,height] of [[375,760],[650,520],[680,520],[736,610],[860,580],[961,630],
   [961,720],[1024,700],[1131,720],[1221,700],[1280,600],[1331,780],[1366,768],
   [1441,840],[1541,870],[1611,900],[1920,1080],[2560,1440],[3840,2160]]){
  await page.setViewportSize({width,height});
  const details=await page.evaluate(()=>{
   const failures=[];
   function inspect(){
    const header=document.querySelector('.top');
    const nav=document.querySelector('#navToggle');
    const panel=document.querySelector('.panel').getBoundingClientRect();
    const preview=document.querySelector('.preview').getBoundingClientRect();
    const controls=[...header.querySelectorAll('button,a')].map(el=>el.getBoundingClientRect()).filter(r=>r.width);
    if(header.scrollWidth>header.clientWidth+1)failures.push('header overflow');
    if(!nav.getBoundingClientRect().width)failures.push('missing toggle');
    for(const [i,r] of controls.entries()){
     if(r.left<0||r.right>innerWidth+1||r.bottom>innerHeight)failures.push('title bar bounds');
     for(const n of controls.slice(i+1)){
      if(Math.min(n.right,r.right)>Math.max(n.left,r.left)+1&&Math.min(n.bottom,r.bottom)>Math.max(n.top,r.top)+1)failures.push('overlap');
     }
    }
    const viewer=document.querySelector('#viewer').getBoundingClientRect();
    const strip=document.querySelector('#strip').getBoundingClientRect();
    if(innerWidth>=650&&(viewer.right>panel.left+1||panel.right>preview.right+1||
       strip.top<panel.bottom-1||strip.right<panel.right-1||preview.right>innerWidth+1||
       preview.bottom>innerHeight+1||panel.bottom>innerHeight+1))failures.push('workspace bounds');
    return {width:preview.width,height:preview.height,top:panel.top};
   }
   setTheme(innerWidth%2?'light':'dark');
   const full=inspect();
   document.querySelector('#navToggle').click();
   const hidden=inspect();
   document.querySelector('#navToggle').click();
   const again=inspect();
   return {failures,full,hidden,again};
  });
  assert.deepEqual(details.failures,[],width+' × '+height+' '+JSON.stringify(details));
  assert.deepEqual(details.again,details.full);
  if(width<650)assert.ok(details.hidden.top<details.full.top);
  else if(width<=960||height<=630)assert.ok(details.hidden.height>details.full.height);
  else assert.ok(details.hidden.width>details.full.width);
 }
 await page.click('#assistantToggle');
 await page.waitForSelector('body.as-open');
 await toggle.click();
 await check(false);
 const gap=await page.evaluate(()=>document.querySelector('#studioAssistant').getBoundingClientRect().left-
   document.querySelector('.preview').getBoundingClientRect().right);
 assert.ok(gap>=0,'Assistant must not obscure the editor in a wide window.');
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  for(const platform of ['win32','darwin']){
   const page=await browser.newPage(),errors=[];
   page.on('pageerror',error=>errors.push(error.message));
   await desktop(page,platform);
   await verify(page);
   assert.deepEqual(errors,[]);
   console.log(platform+' navigation, shortcuts, persistence and editor layout passed');
   await page.close();
  }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
