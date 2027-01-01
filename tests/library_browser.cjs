'use strict';
// Fully intercepted local UI. No real library, files, queue or projects.
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const id=n=>String(n).padStart(24,'0');
const job=(n,status,flags={})=>({
 id:id(n),created:Date.now(),status,progress:35,file:'sample-'+n+(n===1?'.png':'.mp4'),
 settings:{model:n===1?'image':'wan',prompt:'Shot '+n+(n===1?' <img src="test">':''),seed:n},...flags
});
const jobs=[job(1,'done',{project:id(99)}),job(2,'failed'),job(3,'cancelled',{hiddenRecent:true}),
 job(4,'rendering'),job(5,'queued'),job(6,'stopping'),job(7,'missing'),job(8,'done',{hiddenLibrary:true})];
const requests=[],errors=[];
let fail=false;
async function mock(route){
 const req=route.request(),url=new URL(req.url()),p=url.pathname;
 if(url.host!=='127.0.0.1:7828'){errors.push('Unexpected host '+url.host);return route.abort()}
 if(p==='/api/state')return route.fulfill({json:{ready:true,gpu:'Local',jobs,available:{wan:true,image:true}}});
 if(p==='/api/queue'){
  const body=req.postDataJSON();
  requests.push(body);
  if(fail)return route.fulfill({status:400,json:{error:'Please try again'}});
  const remove=body.action==='removeLibrary',changed=[];
  if((remove&&!body.confirmed)||(!remove&&body.action!=='restoreLibrary')){
   errors.push('Unexpected queue action');return route.abort()
  }
  for(const row of jobs){
   if(!body.ids.includes(row.id)||remove===!!row.hiddenLibrary||['rendering','queued','stopping'].includes(row.status))continue;
   if(remove)row.hiddenLibrary=true;else delete row.hiddenLibrary;
   changed.push(row.id);
  }
  return route.fulfill({json:{ok:true,changed}});
 }
 if(p==='/media/'+id(1))return route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="16" height="9"/>'});
 if(p.startsWith('/api/')&&req.method()==='GET')return route.fulfill({json:{projects:[],items:[]}});
 if(p==='/')return route.fulfill({path:path.join(web,'index.html')});
 if(/^\/[\w.-]+$/.test(p)&&fs.existsSync(path.join(web,p.slice(1))))return route.fulfill({path:path.join(web,p.slice(1))});
 errors.push('Unexpected request '+p);return route.abort();
}

(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 try{
  const page=await browser.newPage({viewport:{width:1366,height:780}});
  page.setDefaultTimeout(5000);
  page.on('pageerror',err=>errors.push(err.message));
  await page.route('**/*',mock);
  await page.goto('http://127.0.0.1:7828/');
  const click=s=>page.click(s);
  const card=n=>page.locator('#grid .mediaCard').filter({hasText:'Shot '+n});
  const remove=n=>card(n).getByRole('button',{name:'Remove from Library'});
  const confirm='.libraryReview .primary';
  const gridCount=n=>page.waitForFunction(n=>document.querySelectorAll('#grid .mediaCard').length===n,n);
  const undo=()=>page.getByRole('button',{name:'Undo',exact:true}).click();
  const sync=()=>page.evaluate(()=>refresh());
  const current=()=>page.evaluate(()=>({active,recent:recentJobs().map(j=>j.id),library:libraryJobs().map(j=>j.id)}));
  await click('#libView');await gridCount(7);
  assert.ok(await page.locator('#libraryTrash').isVisible());
  assert.equal(await page.textContent('#navCount'),'7');
  assert.equal(await page.textContent('#libraryCount'),'7 items');
  assert.equal(await card(8).count(),0);
  for(const n of [4,5,6])assert.ok(await remove(n).isDisabled());
  for(const n of [1,2,3,7])assert.ok(await remove(n).isEnabled());
  for(const [width,height] of [[320,650],[390,720],[680,520],[1024,720],[1366,780]]){
   await page.setViewportSize({width,height});
   const problems=await page.evaluate(()=>{
    setTheme(innerWidth===390||innerWidth===1024?'light':'dark');
    return [...document.querySelectorAll('#library,.libraryHeader,.libraryActions,#grid,#grid .libraryCardActions')]
     .filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>e.id||e.className);
   });
   assert.deepEqual(problems,[],'Overflow at '+width);
  }

  // Select a preview, then remove it from the library. The original remains in the job store.
  await card(1).locator('.card').click();
  await page.waitForSelector('#screen img[src="/media/'+id(1)+'"]');
  await click('#libView');
  await remove(1).click();
  assert.equal(await page.locator('.libraryReview li').count(),1);
  assert.equal(await page.locator('.libraryReview img').count(),0);
  assert.match(await page.locator('.libraryReview').innerText(),/files and projects stay on disk/i);
  assert.match(await page.locator('.libraryReview').innerText(),/restore these items from Trash/i);
  await page.keyboard.press('Escape');
  assert.equal(requests.length,0);
  await remove(1).click();
  fail=true;
  await click(confirm);
  await page.getByText('Please try again').waitFor();
  assert.ok(await page.isEnabled(confirm));
  assert.equal((await current()).active,id(1));
  fail=false;
  await click(confirm);
  await gridCount(6);
  assert.deepEqual(requests.at(-1),{action:'removeLibrary',ids:[id(1)],confirmed:true});
  assert.equal(jobs[0].project,id(99));
  assert.equal(jobs[0].status,'done');
  assert.equal((await current()).active,null);
  assert.ok(!(await current()).recent.includes(id(1)));
  assert.equal(await page.locator('#screen [src="/media/'+id(1)+'"]').count(),0);
  assert.ok(await page.locator('#download').evaluate(node=>node.hidden&&!node.hasAttribute('href')));
  fail=true;
  await undo();
  await page.locator('#toast').filter({hasText:'Please try again'}).waitFor();
  assert.equal(await page.locator('#grid .mediaCard').count(),6);
  fail=false;
  await undo();await gridCount(7);
  assert.equal(requests.at(-1).action,'restoreLibrary');
  assert.deepEqual(requests.at(-1).ids,[id(1)]);
  assert.ok((await current()).recent.includes(id(1)));

  // Clear is explicit about its scope even with a restrictive query.
  await page.fill('#search','Shot 1');await gridCount(1);
  assert.equal(await page.textContent('#libraryCount'),'1 of 7 items');
  await click('#clearLibrary');
  const review=page.locator('.libraryReview');
  assert.equal(await review.locator('li').count(),4);
  assert.match(await review.innerText(),/3 items outside your current search or filter/);
  assert.match(await review.innerText(),/3 active jobs will stay/);
  assert.doesNotMatch(await review.innerText(),/sample-[4568]/);
  await review.getByRole('button',{name:'Cancel'}).click();
  const prior=requests.length;
  await click('#clearLibrary');
  assert.equal(requests.length,prior);
  // The new entry was not reviewed, and the formerly failed job is now queued.
  jobs.push(job(9,'failed'));
  jobs[1].status='queued';await sync();
  await click(confirm);await gridCount(0);
  assert.deepEqual(requests.at(-1),{action:'removeLibrary',ids:[id(1),id(3),id(7)],confirmed:true});
  assert.deepEqual((await current()).library,[2,4,5,6,9].map(id));
  assert.ok(await page.getByText('No matching items').isVisible());
  await undo();await gridCount(1);
  assert.deepEqual(requests.at(-1).ids,[id(1),id(3),id(7)]);
  assert.ok(!(await current()).recent.includes(id(3)),'Restore must preserve prior Recent visibility');
  assert.equal(jobs.length,9);
  assert.equal(jobs[7].hiddenLibrary,true);

  await page.fill('#search','');await gridCount(8);
  await click('#clearLibrary');await click(confirm);await gridCount(4);
  assert.ok(await page.isDisabled('#clearLibrary'));
  assert.deepEqual((await current()).library,[2,4,5,6].map(id));
  for(const row of jobs)if(!row.hiddenLibrary)row.status='failed';
  await sync();
  await click('#clearLibrary');await click(confirm);
  await page.getByText('Your library is empty').waitFor();
  assert.ok(await page.locator('#libraryTrash').isEnabled());
  assert.equal(await page.textContent('#libraryCount'),'0 items');
  assert.ok(await page.locator('#navCount').evaluate(node=>node.hidden));
  assert.ok(await page.isDisabled('#clearLibrary'));
  assert.deepEqual((await current()).recent,[]);
  assert.equal(jobs.length,9);
  assert.deepEqual(errors,[]);
  console.log('Library review, removal, selected preview, scoped clear, undo and layout passed.');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
