// In-memory browser fixture. No real server, queue or files are modified.
'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const job=(n,status)=>({
 id:String(n).padStart(24,'0'),status,created:Date.now(),progress:30,
 file:'sample-'+n+'.mp4',settings:{model:'wan',prompt:'Example '+n,frames:48,seed:n}
});
const state={ready:true,error:'',gpu:'Desktop',available:{wan:true},jobs:[
 job(1,'rendering'),job(2,'queued'),job(3,'cancelled'),job(4,'done'),job(5,'failed')
]};
const requests=[],errors=[];
let simulateFailure=false;
async function mock(route){
 const req=route.request(),url=new URL(req.url()).pathname;
 if(url==='/api/state')return route.fulfill({json:state});
 if(url==='/api/queue'){
  const body=req.postDataJSON();
  requests.push(body);
  if(simulateFailure)return route.fulfill({status:400,json:{error:'Please try again'}});
  if(['hideRecent','showRecent'].includes(body.action)){
   state.jobs.find(row=>row.id===body.id).hiddenRecent=body.action==='hideRecent';
   return route.fulfill({json:{ok:true}});
  }
  if(!body.confirmed||!['clear','remove'].includes(body.action))return route.fulfill({status:400,json:{error:'Unexpected action'}});
  const ids=body.ids||[body.id],before=state.jobs.length;
  state.jobs=state.jobs.filter(j=>!ids.includes(j.id)||!['queued','cancelled','failed'].includes(j.status));
  const current=state.jobs.find(row=>row.status==='rendering'&&row.id===body.stopId&&ids.includes(row.id));
  if(current)Object.assign(current,{status:'stopping',removeAfterStop:true});
  return route.fulfill({json:{ok:true,removed:before-state.jobs.length,stopping:!!current}});
 }
 if(url.startsWith('/api/'))return route.fulfill({json:{projects:[],items:[]}});
 if(url==='/')return route.fulfill({path:path.join(web,'index.html')});
 if(/^\/[\w.-]+$/.test(url))return route.fulfill({path:path.join(web,url.slice(1))});
 return route.abort();
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  page.setDefaultTimeout(7000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',mock);
  await page.goto('http://127.0.0.1:7828/');
  const click=s=>page.locator(s).click();
  const see=s=>page.locator(s).waitFor({state:'visible'});
  const gone=s=>page.locator(s).waitFor({state:'detached'});
  const example=(area,n)=>area+' .mediaCard:has-text("Example '+n+'")';
  const recent=example('#strip',4);
  await see(recent);
  await click(recent+' .recentAction');
  await gone(recent);
  assert.equal(requests.at(-1).action,'hideRecent');
  assert.equal(state.jobs.length,5);
  await click('#toast button');
  await see(recent);
  assert.equal(requests.at(-1).action,'showRecent');
  await click(recent+' .recentAction');
  await gone(recent);
  await click('#libView');
  await page.selectOption('#filter','hiddenRecent');
  assert.equal(await page.locator('#grid .mediaCard').count(),1);
  await click(example('#grid',4)+' [aria-label="Restore to Recent"]');
  await gone('#grid .mediaCard');
  await click('#createView');
  await see(recent);
  assert.equal(state.jobs.find(j=>j.status==='done').hiddenRecent,false);

  // Queue cleanup must never erase a recoverable Trash record.
  state.jobs.push({...job(8,'failed'),hiddenLibrary:true});
  await page.evaluate(()=>refresh());
  const row=n=>'#workBody .workLine:has-text("Example '+n+'")';
  const confirm='.queueReview .primary';
  await click('#queue');
  await see(row(1));
  assert.equal(await page.locator('#workBody .queueRemove').count(),4);
  const before=requests.length;
  await click(row(1)+' .queueRemove');
  assert.equal(await page.textContent(confirm),'Stop and remove');
  await click('.queueReview .small');
  await gone('.queueReview');
  assert.equal(requests.length,before);
  await click(row(2)+' .queueRemove');
  simulateFailure=true;
  await click(confirm);
  await page.waitForFunction(()=>document.querySelector('.queueReview .tip')?.textContent==='Please try again');
  simulateFailure=false;
  await click(confirm);
  await gone(row(2));
  assert.equal(requests.at(-1).action,'remove');
  assert.equal(requests.at(-1).id,job(2).id);
  assert.equal(requests.at(-1).stopId,undefined);

  await click('#queueClear');
  assert.equal(await page.isChecked('.queueReview input'),false);
  // A job arriving during review must not be sent in the confirmed list.
  state.jobs.push(job(6,'queued'));
  await click(confirm);
  await gone(row(3));
  await gone(row(5));
  assert.deepEqual(requests.at(-1).ids.sort(),[job(1).id,job(3).id,job(5).id]);
  assert.equal(requests.at(-1).stopId,null);
  await see(row(6));
  await click(row(6)+' .queueRemove');
  await click(confirm);
  await gone(row(6));
  assert.deepEqual(state.jobs.map(j=>j.status),['rendering','done','failed']);
  assert.equal(state.jobs.find(j=>j.id===job(8).id).hiddenLibrary,true);

  await page.setViewportSize({width:390,height:740});
  await click('#queueClear');
  assert.ok(await page.isDisabled(confirm));
  assert.ok(await page.locator('.queueReview').evaluate(n=>n.scrollWidth<=n.clientWidth));
  await page.check('.queueReview input');
  assert.equal(await page.textContent(confirm),'Stop and clear');
  await click(confirm);
  await gone('.queueReview');
  await gone(row(1)+' .queueRemove');
  assert.equal(requests.at(-1).stopId,job(1).id);
  assert.deepEqual(state.jobs.map(j=>j.status),['stopping','done','failed']);
  // Mock the worker acknowledging the stop.
  state.jobs=state.jobs.filter(j=>!j.removeAfterStop);
  await page.waitForFunction(()=>document.querySelector('#workBody')?.textContent.includes('Your queue is empty'));
  await click('#closeWork');
  await click('#libView');
  await page.selectOption('#filter','all');
  await see(example('#grid',4));
  assert.deepEqual(errors,[]);
  console.log('Recent hide, undo and restore, queue review, retry, scoped clear and explicit stop passed');
 }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
