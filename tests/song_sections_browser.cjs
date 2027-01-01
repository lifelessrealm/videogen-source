// Standalone Songwriter arrangement controls. No host, API or audio model required.
'use strict';
const assert=require('node:assert/strict'),path=require('node:path');
const {chromium}=require('playwright');
const web=path.join(__dirname,'..','site','studio','web');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
 const page=await browser.newPage({viewport:{width:720,height:620}});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  page.setDefaultTimeout(3200);
  await page.route('**/*',route=>route.abort());
  await page.setContent('<main class="msPanel" id="extra"><div class="swLyrics"></div></main>');
  for(const file of ['style.css','music-studio.css','song-sections.css'])await page.addStyleTag({path:path.join(web,file)});
  await page.addStyleTag({content:'body{margin:0;padding:15px;background:var(--base)}#extra.msPanel{display:block;width:630px}.swLyrics{display:flex;flex-direction:column;width:545px;height:375px}'});
  await page.evaluate(()=>{
   window.el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)n.textContent=text;return n};
   window.button=(name,fn,cls)=>{const n=el('button',cls,name);n.onclick=fn;return n};
   window.notice=msg=>{window.message=msg}
  });
  for(const file of ['song-sections.js','music-studio.js'])await page.addScriptTag({path:path.join(web,file)});
  await page.evaluate(()=>{
   const fields=window.fields={lyrics:el('textarea')},mode=el('input');
   const kinds=['Intro','Verse','Pre-Chorus','Chorus','Hook','Bridge','Break','Solo','Outro'];
   const voices={auto:'Auto',male:'Male',female:'Female',instrumental:'Instrumental'},delivery={auto:'Auto',soft:'Soft',powerful:'Powerful'};
   const make=(type='Verse',lyrics='')=>({type,lyrics,repeat:1,vocalStyle:'auto',delivery:'auto',direction:''});
   fields.lyrics.value='[Verse 1]\nFirst line\nSecond line\n\n[Chorus]\nSample chorus\n\n[Verse 2]\nOther verse\n\n[Chorus] x2';
   window.edits=0;mode.oninput=()=>window.edits++;
   const widget=window.widget=SongSections.create({fields,mode,kinds,voices,delivery,make,parseLyrics:StudioMusic.parseLyrics,
    pair:(...children)=>{const d=el('div','two');d.append(...children);return d},tip:text=>el('p','tip',text),
    buttonText:(name,fn)=>button(name,fn,'msButton'),inputEvent:n=>n.dispatchEvent(new Event('input',{bubbles:true}))});
   document.querySelector('.swLyrics').append(widget.box);
   document.addEventListener('songhistory',e=>window.latest=e.detail);widget.start()
  });
  const cards=page.locator('.msSection'),active=page.locator('.msSection[open]');
  const open=async i=>{const summary=cards.nth(i).locator('summary');await summary.click();await page.waitForFunction(i=>{
   const list=[...document.querySelectorAll('.msSection')];return list[i].open&&list.filter(n=>n.open).length===1
  },i)};
  const rows=()=>page.evaluate(()=>fields.sections.value),plain=()=>page.evaluate(()=>widget.plain());
  const select=(name,value)=>active.locator('[aria-label="'+name+'"]').selectOption(value);
  assert.deepEqual(await page.locator('.msSection summary strong').allTextContents(),['Verse 1','Chorus','Verse 2','Chorus ×2']);
  assert.equal(await cards.nth(0).locator('.msLines').textContent(),'First line');
  assert.equal((await plain()).match(/Sample chorus/g).length,3);
  await select('Singer','male');
  await active.locator('[aria-label="Move down"]').click();
  assert.equal((await rows())[1].vocalStyle,'male');
  await active.locator('button:text("Copy")').click();assert.equal(await cards.count(),5);
  await active.locator('button:text("Remove")').click();assert.equal(await cards.count(),4);
  await page.locator('.msGrip').nth(2).dragTo(cards.nth(3).locator('summary'));
  assert.equal((await rows())[3].lyrics,'Other verse');
  await active.locator('summary').press('Alt+ArrowUp');assert.equal((await rows())[2].lyrics,'Other verse');
  await active.locator('summary').press('Control+z');assert.equal((await rows())[3].lyrics,'Other verse');
  await active.locator('summary').press('Control+Shift+z');assert.equal((await rows())[2].lyrics,'Other verse');
  await open(0);await active.locator('.msWords').fill('Revised chorus');
  assert.equal(await cards.nth(3).locator('.msLines').textContent(),'Revised chorus');
  await open(3);assert.match(await active.locator('.msReuse').innerText(),/Linked to chorus/);
  await active.locator('.msReuse button').click();assert.equal((await rows())[3].lyrics,'Revised chorus');
  await select('Repeat','3');await select('Delivery','powerful');
  await active.locator('[aria-label="Section type and cue"]').click();
  await active.locator('[aria-label="Performance cue"]').fill('soft ending');
  assert.match(await plain(),/\[Chorus - soft ending\]/);
  assert.equal((await rows())[3].delivery,'powerful');
  await page.evaluate(()=>widget.undo());assert.equal((await rows())[3].direction,'');
  await page.evaluate(()=>widget.redo());assert.equal((await rows())[3].direction,'soft ending');
  assert.deepEqual(await page.evaluate(()=>latest),{canUndo:true,canRedo:false});
  await page.click('button:text("Paste lyrics")');
  await page.fill('.msPaste textarea','One\n\nAgain\n\nTwo\n\nAgain');
  await page.click('.msPaste .msApply');
  assert.deepEqual((await rows()).map(r=>r.type),['Verse','Chorus','Verse','Chorus']);
  await page.evaluate(()=>widget.undo());assert.equal((await rows())[3].direction,'soft ending');
  await page.evaluate(()=>widget.redo());assert.equal((await rows())[0].lyrics,'One');
  await page.click('.msQuick [data-part="Chorus"]');
  assert.match(await active.locator('.msReuse').innerText(),/Linked/);
  await page.click('.msQuick [data-part="Bridge"]');
  assert.equal((await rows()).at(-1).type,'Bridge');
  await page.selectOption('.msPartMenu select','Outro');assert.equal((await rows()).at(-1).type,'Outro');
  await page.evaluate(()=>widget.resetHistory());assert.deepEqual(await page.evaluate(()=>latest),{canUndo:false,canRedo:false});
  const before=await rows();await page.evaluate(()=>widget.undo());assert.deepEqual(await rows(),before);
  await page.evaluate(()=>{fields.sections.value=Array.from({length:29},(_,i)=>({type:'Verse',lyrics:'Long line '.repeat(100)+i}))});
  assert.equal(await cards.count(),24);assert(await page.isDisabled('.msQuick [data-part="Verse"]'));
  for(const [w,h] of [[545,375],[400,260],[308,190],[268,165]]){
   const wide=await page.evaluate(([w,h])=>{
    const host=document.querySelector('.swLyrics');host.style.width=w+'px';host.style.height=h+'px';
    const selectors=['.msComposer','.msList','.msSectionFoot','.msSection[open]','.msBody','.msPartSettings'];
    return selectors.filter(sel=>{const n=host.querySelector(sel);return n.scrollWidth>n.clientWidth+1||n.getBoundingClientRect().right>host.getBoundingClientRect().right+1})
   },[w,h]);
   assert.deepEqual(wide,[],'Width '+w)
  }
  assert.equal(await page.evaluate(()=>widget.canUndo()),false);assert(await page.evaluate(()=>edits>5));assert.deepEqual(errors,[]);
  console.log('Song sections passed. Drag, keys, history, repeats, singer, cues, parsing and compact layouts.')
 }catch(e){console.error(errors);throw e}
 finally{await browser.close()}
})().catch(error=>{console.error(error);process.exitCode=1});
