'use strict';
// Run "python tests/test_timeline_speech.py --browser" with playwright on NODE_PATH.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');

async function run(){
  const [endpoint,picture,noise]=process.argv.slice(2);
  const origin=new URL(endpoint);
  assert.equal(origin.hostname,'127.0.0.1');
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||undefined});
  const page=await browser.newPage({viewport:{width:1360,height:880}});
  const errors=[],requests=[];
  page.on('pageerror',error=>errors.push(String(error)));
  page.on('console',msg=>{if(msg.type()==='error')errors.push(msg.text())});
  page.setDefaultTimeout(6500);
  const click=selector=>page.click(selector);
  const speechButton=name=>page.locator('#speech').getByRole('button',{name,exact:true});
  const edit=()=>page.evaluate(()=>StudioEditor.save());
  const screenshot=async name=>{
    if(process.env.VG_SCREENSHOTS){
      const folder=process.env.VG_SCREENSHOTS==='1'?'.':process.env.VG_SCREENSHOTS;
      await page.screenshot({path:path.join(folder,'speech-'+name+'.png')});
    }
  };
  await page.route('**/*',route=>{
    const req=route.request(),url=new URL(req.url());
    if(url.origin!==origin.origin){errors.push('Unexpected external request');return route.abort()}
    if(url.pathname==='/api/render')requests.push(req.postDataJSON());
    return route.continue();
  });
  try{
    await page.goto(origin.href);
    await page.waitForSelector('#go:enabled');
    await click('#tools [data-tool=editor]');
    await page.setInputFiles('#timeline-import',[picture,noise]);
    await page.waitForFunction(()=>StudioEditor.save().assets.sound.length===1);
    await click('#timeline-title');
    await page.fill('#timeline-text','Existing title');
    const original=await edit();
    assert.equal(original.captions.length,1);
    assert.equal(original.captions[0].text,'Existing title');
    await click('#timeline-auto-captions');
    assert.equal(await page.inputValue('#speech-model'),'whisper_tiny');
    assert.equal(await page.inputValue('#speech-source'),'dialogue');
    await page.selectOption('#speech-model','whisper_base');
    await speechButton('Choose models').waitFor();
    assert.equal(requests.length,0);
    await page.selectOption('#speech-model','whisper_tiny');
    await page.selectOption('#speech-translation','english');
    assert.ok(await page.isDisabled('#speech-words'));
    assert.equal(await page.inputValue('#speech-words'),'0');
    await page.selectOption('#speech-translation','original');
    assert.equal(await page.isDisabled('#speech-words'),false);
    await page.selectOption('#speech-language','en');
    await page.selectOption('#speech-words','3');
    await page.selectOption('#speech-source','sound');
    await screenshot('settings');
    await speechButton('Create captions').click();
    await page.waitForSelector('#speech .speechPreview',{timeout:18000});
    assert.equal(requests.length,1);
    assert.equal(requests[0].model,'editor');
    assert.deepEqual(requests[0].autoCaption,{source:'sound',transcriber:'whisper_tiny',language:'en',
                                           translation:'original',words:3});
    assert.deepEqual(requests[0].captions,[]);
    assert.deepEqual(requests[0].assets,original.assets);
    assert.deepEqual((await edit()).captions,original.captions);
    assert.deepEqual(await page.locator('.speechPreview span').allTextContents(),['Watch the clouds','drift away.']);
    await screenshot('review');
    await speechButton('Add 2 captions').click();
    await page.waitForSelector('#speech',{state:'detached'});
    const updated=await edit();
    assert.equal(updated.captions.length,3);
    assert.deepEqual(updated.captions[0],original.captions[0]);
    assert.deepEqual(updated.captions.slice(1).map(c=>[c.at,c.seconds,c.text]),[
      [.25,.85,'Watch the clouds'],[1.2,.9,'drift away.']]);
    assert.equal(updated.autoCaption,undefined);
    assert.equal(await page.locator('.tl-captions .tl-block').count(),3);
    assert.equal(await page.inputValue('#timeline-text'),'Watch the clouds');
    await screenshot('inserted');
    await click('#timeline-undo');
    assert.deepEqual((await edit()).captions,original.captions);
    await click('#timeline-redo');
    assert.deepEqual((await edit()).captions,updated.captions);
    // Cancel before rendering. No extra Whisper calls or caption insertions.
    await click('#queue');
    await page.getByRole('button',{name:'Pause',exact:true}).click();
    await page.getByRole('button',{name:'Resume',exact:true}).waitFor();
    await click('#closeWork');
    await click('#timeline-auto-captions');
    await speechButton('Create captions').click();
    await page.locator('#speech [role=status]').filter({hasText:'Queue paused'}).waitFor();
    await speechButton('Cancel job').click();
    await speechButton('Create captions').waitFor();
    await page.locator('#speech button.round').click();
    assert.deepEqual((await edit()).captions,updated.captions);
    const jobs=await page.evaluate(()=>state.jobs.map(j=>[j.status,j.file]));
    assert.equal(jobs.length,2);
    assert.equal(jobs[0][0],'cancelled');
    assert.equal(jobs[1][0],'done');
    assert.ok(jobs[1][1].endsWith('.srt'));
    assert.deepEqual(errors,[]);
    console.log('Verified imported fixtures, worker mix, SRT preview and insertion, undo/redo and queue cancellation.');
  }catch(err){
    console.error(errors,await page.locator('#speech').allTextContents());
    await screenshot('failure');
    throw err;
  }finally{await browser.close()}
}
run().catch(err=>{console.error(err);process.exitCode=1})
