// In-memory project service only. Never touches named projects or user files.
'use strict';
const path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
const id=n=>String(n).padStart(24,'0');
const record=(n,name)=>({id:id(n),name,updated:1767000000100+n,versions:[1767000000000]});
const state={ready:true,gpu:'Desktop',available:{wan:true,editor:true},jobs:[
  {id:id(99),project:id(1),created:Date.now(),file:'demo.mp4',status:'done',
    settings:{model:'wan',prompt:'Retained output',frames:48,seed:5}}
]};
let rows=[record(1,'Forest'),record(2,'Dunes')],failure=false,serial=10;
const drafts=new Map(),requests=[],errors=[];
const removals=()=>requests.filter(r=>['clear','delete'].includes(r.action));
async function mock(route){
  const req=route.request(),url=new URL(req.url()).pathname;
  if(url==='/api/state')return route.fulfill({json:state});
  if(url==='/api/projects'){
    const data=req.postDataJSON();
    requests.push(data);
    if(data.action==='list')return route.fulfill({json:{projects:rows}});
    if(['delete','clear'].includes(data.action)){
      if(failure)return route.fulfill({status:400,json:{error:'Could not move projects to Trash.'}});
      if(!data.confirmed||!data.ids?.length)return route.fulfill({status:400,json:{error:'Review required'}});
      const ids=rows.filter(r=>data.ids.includes(r.id)).map(r=>r.id);
      rows=rows.filter(r=>!ids.includes(r.id));
      return route.fulfill({json:{ok:true,removed:ids.length,ids,projects:rows}});
    }
    if(data.action==='create')rows.unshift(record(++serial,data.name));
    const row=data.action==='create'?rows[0]:rows.find(r=>r.id===data.id);
    if(!row)return route.fulfill({status:400,json:{error:'No such project'}});
    if(data.action==='get')return route.fulfill({json:{project:row,draft:drafts.get(row.id)}});
    if(data.action==='snapshot')row.versions.unshift(Date.now());
    drafts.set(row.id,data.draft);
    return route.fulfill({json:{project:row}});
  }
  if(url.startsWith('/api/'))return route.fulfill({json:{items:[],fonts:[]}});
  if(url==='/')return route.fulfill({path:path.join(web,'index.html')});
  if(/^\/[\w.-]+$/.test(url))return route.fulfill({path:path.join(web,url.slice(1))});
  return route.abort();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  try{
    const page=await browser.newPage({viewport:{width:1366,height:768}});
    page.setDefaultTimeout(5000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/*',mock);
    await page.goto('http://127.0.0.1:7828/');
    const click=s=>page.click(s);
    const row=n=>'.projectItem[data-project="'+id(n)+'"]';
    const exists=s=>page.locator(s).waitFor({state:'visible'});
    const gone=s=>page.locator(s).waitFor({state:'detached'});
    const review='.projectReview[open]',yes=review+' .projectConfirm';
    const openId=()=>page.evaluate(()=>window.projectId);
    const create=async name=>{
      await page.fill('#workBody input',name);
      await page.getByRole('button',{name:'Save as new'}).click();
      await page.waitForFunction(name=>document.querySelector('#projects span').textContent===name,name);
      await exists('#projectsClear');
    };
    await page.fill('#prompt','One continuous shot');
    const edit=await page.evaluate(()=>{
      StudioEditor.load({
        assets:{visuals:[{id:'1'.repeat(32)+'.png',name:'Synthetic frame.png',seconds:5}],
          sound:[{id:'2'.repeat(32)+'.wav',name:'Synthetic silence.wav',seconds:3}]},
        captions:[{text:'Opening title',at:.1,seconds:1}]
      });
      return StudioEditor.save();
    });
    await click('#projects');
    await exists(row(1)+' .projectMedia');
    await create('North');
    await exists(row(11));
    assert.equal(await openId(),id(11));

    // Cancel is focused and Escape cannot remove anything.
    await click(row(1)+' .projectDelete');
    await exists(yes);
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'Cancel');
    assert.match(await page.innerText(review),/Forest/);
    assert.match(await page.innerText(review),/Trash/);
    assert.match(await page.innerText(review),/Library/);
    await page.keyboard.press('Escape');
    await gone(review);
    assert.equal(removals().length,0);
    await click('#projectsClear');
    await click(review+' button:text("Cancel")');
    assert.equal(removals().length,0);

    // A failed request can be retried, and deleting another project leaves autosave active.
    await click(row(2)+' .projectDelete');
    failure=true;await click(yes);
    await exists(review+' .projectError:not(:empty)');
    assert.equal(await openId(),id(11));
    failure=false;await click(yes);
    await gone(row(2));
    assert.deepEqual(removals().at(-1),{action:'delete',ids:[id(2)],confirmed:true});
    assert.equal(await openId(),id(11));
    await exists(row(1)+' .projectMedia');
    await click('#closeWork');
    await page.fill('#prompt','Keep these edits');
    await click('#projects');
    await click(row(11)+' .projectDelete');
    assert.match(await page.innerText(review),/autosave off/i);
    failure=true;await click(yes);
    await exists(review+' .projectError:not(:empty)');
    assert.equal(await openId(),id(11));
    await click(review+' button:text("Cancel")');
    await click('#closeWork');
    await page.fill('#prompt','Saved after failure');
    await page.waitForTimeout(1150);
    assert.equal(drafts.get(id(11)).video.prompt,'Saved after failure');

    // Finish an outstanding autosave before moving an open project to Trash.
    failure=false;
    await page.fill('#prompt','Still in the workspace');
    await click('#projects');
    await click(row(11)+' .projectDelete');
    await click(yes);await gone(row(11));
    assert.equal(await openId(),undefined);
    assert.equal(await page.innerText('#projects span'),'Projects');
    assert.equal(drafts.get(id(11)).video.prompt,'Still in the workspace');
    assert.equal(await page.inputValue('#prompt'),'Still in the workspace');
    assert.deepEqual(await page.evaluate(()=>StudioEditor.save()),edit);
    await click('#closeWork');
    const saved=requests.filter(r=>r.action==='save').length;
    await page.fill('#prompt','New unsaved text');
    await page.waitForTimeout(1150);
    assert.equal(requests.filter(r=>r.action==='save').length,saved);
    await click('#projects');
    await create('New home');
    await exists(row(12));
    assert.equal(drafts.get(id(12)).video.prompt,'New unsaved text');
    assert.deepEqual(drafts.get(id(12)).editor,edit);

    // The confirmation applies only to the listed IDs. Another session adds a project.
    await page.setViewportSize({width:390,height:740});
    assert.ok(await page.locator('#workDialog').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await click('#projectsClear');
    assert.equal(await page.locator(review+' li').count(),2);
    assert.ok(await page.locator(review).evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    rows.push(record(3,'Another workspace'));
    await click(yes);await gone(review);
    await exists(row(3));
    assert.deepEqual(removals().at(-1),{action:'clear',ids:[id(12),id(1)],confirmed:true});
    assert.equal(await openId(),undefined);
    assert.equal(await page.inputValue('#prompt'),'New unsaved text');
    assert.deepEqual(await page.evaluate(()=>StudioEditor.save()),edit);
    assert.deepEqual(rows.map(r=>r.id),[id(3)]);
    await click('#projectsClear');await click(yes);
    await exists('.projectEmpty');
    assert.ok(await page.locator('#projectsTrash').isVisible());
    assert.equal(await page.locator('#projectsClear').count(),0);
    assert.deepEqual(rows,[]);
    await click('#closeWork');
    await click('#libView');
    await exists('#grid .mediaCard:has-text("Retained output")');
    assert.deepEqual(errors,[]);
    console.log('Project review, cancellation, deletion retry, autosave safety, scoped clear and retained media passed.');
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
