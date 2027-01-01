// All routes are intercepted. These fixtures never touch the real Library, archives or media.
'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const id=n=>String(n).padStart(24,'0');
const fixture=(n,kind,name,opts={})=>({
 kind,id:id(n),name,detail:kind==='project'?'Draft and 2 versions':'cut-'+n+'.mp4',
 removedAt:n===1?null:1767000000000+n*1000,bytes:n*1048576,files:kind==='project'?3:1,
 canRestore:true,canPurge:true,receipt:id(n).padStart(64,'e'),reason:'',...opts
});
let rows=[
 fixture(1,'library','Legacy clip <b>no HTML</b>'),
 fixture(2,'project','Paper lanterns'),
 fixture(3,'library','Night garden',{canPurge:false,reason:'Referenced by a saved project.'}),
 fixture(4,'library','City rain'),fixture(5,'library','Reused frame'),
 fixture(6,'library','In the timeline history'),fixture(7,'library','Active timeline'),
 fixture(8,'library','Narration source'),fixture(9,'library','Image source'),fixture(10,'library','Mesh input')
];
const jobs=rows.filter(r=>r.kind==='library').map(r=>({
 id:r.id,created:r.removedAt||1767000000000,status:'done',file:r.detail,settings:{model:'wan',prompt:r.name,frames:48},
 hiddenLibrary:true,hiddenRecent:r.id===id(1)
}));
const errors=[],requests=[],projects=[];
const changes=()=>requests.filter(r=>r.action!=='list');
async function mock(route){
 const req=route.request(),url=new URL(req.url()),p=url.pathname;
 if(url.host!=='127.0.0.1:7828'){errors.push('Unexpected request');return route.abort()}
 if(p==='/api/state')return route.fulfill({json:{ready:true,error:'',gpu:'Desktop',jobs,available:{wan:true,editor:true}}});
 if(p==='/api/projects')return route.fulfill({json:{projects,items:[]}});
 if(p==='/api/trash'){
  const body=req.postDataJSON();
  requests.push(body);
  const items=rows.map(row=>row.kind==='library'&&body.protected.includes(row.id)?
    {...row,canPurge:false,reason:'Used by an open draft.'}:row);
  if(body.action==='list')return route.fulfill({json:{items,warning:'',count:items.length,bytes:items.reduce((n,r)=>n+r.bytes,0)}});
  if(!body.confirmed||!['restore','purge'].includes(body.action)||!body.items.length){
   errors.push('Unconfirmed or unknown action');return route.abort()
  }
  const targets=body.items.map(x=>items.find(r=>r.kind===x.kind&&r.id===x.id&&x.receipt===r.receipt));
  if(targets.some(r=>!r||!(body.action==='restore'?r.canRestore:r.canPurge)))
   return route.fulfill({status:400,json:{error:'Trash changed. Review again.'}});
  rows=rows.filter(row=>!targets.some(r=>r.id===row.id&&r.kind===row.kind));
  for(const row of targets){
   if(body.action==='restore'&&row.kind==='project')projects.push({id:row.id,name:row.name,versions:[1,2],updated:Date.now()});
   const job=jobs.findIndex(j=>j.id===row.id);
   if(job>=0&&body.action==='restore')delete jobs[job].hiddenLibrary;
   if(job>=0&&body.action==='purge')jobs.splice(job,1);
  }
  return route.fulfill({json:{ok:true,changed:targets.length}});
 }
 if(p.startsWith('/api/'))return route.fulfill({json:{items:[],fonts:[]}});
 if(p==='/')return route.fulfill({path:path.join(web,'index.html')});
 if(/^\/[\w.-]+$/.test(p)&&fs.existsSync(path.join(web,p.slice(1))))return route.fulfill({path:path.join(web,p.slice(1))});
 return route.abort();
}
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:768}});
  page.setDefaultTimeout(6000);page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',mock);
  await page.goto('http://127.0.0.1:7828/');
  const click=s=>page.click(s),visible=s=>page.waitForSelector(s,{state:'visible'});
  const gone=s=>page.waitForSelector(s,{state:'detached'});
  const row=n=>'.trashItem[data-id="'+id(n)+'"]';
  const yes='#trashReview .trashConfirm',del=n=>row(n)+' .trashDelete',restore=n=>row(n)+' .trashReturn';
  await page.evaluate(ids=>{
   const clip=n=>({id:'job.'+ids[n],name:'Clip '+n+'.mp4',seconds:3});
   const timeline=n=>({assets:{visuals:[clip(n)],sound:[]}});
   reuse=ids[5];
   StudioEditor.load(timeline(6));
   StudioEditor.applyDraft(timeline(7));
   StudioCreative.addJob({id:ids[8],file:'Sound.wav'},'narrate');
   StudioCreative.addJob({id:ids[9],file:'Picture.png'},'image');
   attachments.mesh={front:{items:[clip(10),{id:'b'.repeat(32)+'.png'}]}};
  },Array.from({length:11},(_,n)=>id(n)));
  await click('#libView');await click('#libraryTrash');
  await visible(row(1));
  assert.deepEqual(requests[0],{action:'list',protected:requests[0].protected});
  assert.deepEqual(requests[0].protected.sort(),[5,6,7,8,9,10].map(id));
  assert.equal(await page.locator('#trashList b').count(),0);
  assert.match(await page.textContent('#trashSummary'),/10 items.*55 MB/);
  assert.match(await page.textContent(row(1)),/Removal date unknown/);
  assert.match(await page.textContent(row(3)),/saved project/);
  assert.match(await page.textContent(row(5)),/starting frame/);
  assert.match(await page.textContent(row(6)),/undo history/);
  for(let n=3;n<=10;n++)if(n!==4){
   assert.ok(await page.isDisabled(del(n)));
   assert.ok(await page.isEnabled(restore(n)));
  }
  for(const [width,height] of [[320,640],[390,750],[685,510],[1024,720],[1366,768]]){
   await page.setViewportSize({width,height});
   const bad=await page.evaluate(()=>{
    setTheme(innerWidth===390||innerWidth===1024?'light':'dark');
    return [...document.querySelectorAll('#trashDialog,.trashHead,.trashFoot,.trashTools,.trashItem,.trashTabs,#trashList')]
     .filter(n=>n.scrollWidth>n.clientWidth+2).map(n=>n.id||n.className)
   });
   assert.deepEqual(bad,[],'Overflow at '+width);
  }
  await click(del(1));await visible(yes);
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Cancel');
  assert.match(await page.textContent('#trashImpact'),/cannot be undone/);
  await page.keyboard.press('Escape');await gone('#trashReview');
  assert.equal(changes().length,0);
  // A newly referenced item must not be sent for deletion, even after the review dialog appeared.
  await click(del(4));
  await page.evaluate(id=>{reuse=id},id(4));
  await click(yes);
  await visible('#trashStatus.error');
  assert.equal(changes().length,0);
  assert.ok(await page.isDisabled(del(4)));
  await page.evaluate(id=>{reuse=id},id(5));
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.waitForSelector(del(4)+':enabled');

  // Stale server receipts are never retried automatically.
  await click(del(4));
  const changedReceipt='f'.repeat(64);
  rows.find(r=>r.id===id(4)).receipt=changedReceipt;
  await click(yes);
  await page.getByText('Trash changed. Review again.').waitFor();
  assert.equal(changes().length,1);
  assert.equal(changes()[0].items[0].receipt,id(4).padStart(64,'e'));
  await click(del(4));await click(yes);await gone(row(4));await visible(row(1));
  assert.deepEqual(changes().at(-1).items,[{id:id(4),kind:'library',receipt:changedReceipt}]);
  await click(restore(1));await click(yes);await visible(row(2));
  assert.equal(changes().at(-1).action,'restore');
  await click('#trashDialog [aria-label="Close Trash"]');
  await visible('#grid .mediaCard');
  assert.equal(await page.evaluate(()=>recentJobs().length),0,'Restoring a legacy entry preserves the Hidden from Recent preference');

  // Empty Projects view must also link to Trash and refresh restored project records.
  await click('#projects');await visible('.projectEmpty');
  await page.fill('.projectName','Uncommitted title');
  await click('#projectsTrash');
  await visible(row(2));
  await click('.trashTabs [data-filter=project]');
  assert.equal(await page.locator('.trashItem').count(),1);
  await click('#trashRestore');await click(yes);
  await visible('.trashEmpty');
  await click('#trashDialog [aria-label="Close Trash"]');
  await visible('.projectItem');
  assert.equal(await page.inputValue('.projectName'),'Uncommitted title');
  assert.equal(await page.evaluate(()=>window.projectId),undefined);
  await click('#closeWork');

  // Selection and bulk operations are bound to the eligible receipts shown for review.
  rows.push(fixture(11,'project','Storyboard one'),fixture(12,'project','Storyboard two'),fixture(13,'project','Other'));
  await click('#libraryTrash');await visible(row(11));
  await page.fill('#trashQuery','Storyboard');
  await page.check('#trashSelectAll');
  assert.equal(await page.locator('.trashItem.picked').count(),2);
  await click('#trashPurge');await visible(yes);
  assert.equal(await page.locator('#trashReview li').count(),2);
  rows.push(fixture(14,'project','Storyboard three'));
  await click(yes);await visible(row(14));
  assert.deepEqual(changes().at(-1).items.map(r=>r.id),[id(11),id(12)]);
  await page.fill('#trashQuery','');
  await click('#trashPurge');
  assert.match(await page.innerText('#trashReview'),/7 items excluded/);
  await click(yes);await gone(row(14));await visible(row(3));
  assert.deepEqual(changes().at(-1).items.map(r=>r.id),[id(13),id(14)]);
  assert.ok(await page.isDisabled('#trashPurge'));
  await click('#trashRestore');await click(yes);await visible('.trashEmpty');
  assert.equal(changes().at(-1).items.length,7);
  assert.ok(await page.isDisabled('#trashRestore'));
  assert.equal(rows.length,0);
  assert.deepEqual(errors,[]);
  console.log('Trash review, receipts, legacy restore, scoped bulk actions, layout and draft protection passed.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
