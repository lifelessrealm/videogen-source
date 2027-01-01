'use strict';
// Run via cloud_browser.py with playwright available to Node. No external traffic.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const path = require('node:path');

async function run() {
  const url = new URL(process.argv[2]);
  assert.equal(url.hostname, '127.0.0.1');
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  try {
    const page = await browser.newPage({viewport:{width:1350,height:880}});
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    page.on('console', msg => {if (msg.type()==='error') errors.push(msg.text())});
    const fake = 'test-only-credential-12345';
    const providers=['openai','anthropic','xai'];
    await page.route('**/*', route => {
      const req = route.request();
      if (new URL(req.url()).origin !== url.origin || req.url().includes(fake) || req.postData()?.includes(fake)) {
        errors.push('Unexpected network request');
        return route.abort();
      }
      return route.continue();
    });
    await page.addInitScript(fakeKey => {
      const memory = new Set(), saved = new Set();
      window.bridgeCalls = [];
      window.pywebview = {api:{
        controls:async (_,action) => action==='desktop'?'win32':'normal',
        cloud:async (token,payload) => {
          if (token!==document.querySelector('meta[name="studio"]').content) throw Error('Bad token');
          const {provider,action,key} = payload;
          window.bridgeCalls.push({provider,action,model:payload.model,confirmed:payload.confirmed});
          if (action==='console'||action==='check') {
            if (provider!=='xai'||payload.confirmed!==true||
              Object.keys(payload).sort().join(',')!=='action,confirmed,provider') throw Error('Unexpected Grok action payload');
            if(action==='console')return {opened:true};
            if(!memory.has(provider)&&!saved.has(provider))throw Error('Check requires a synthetic key');
            return {models:['grok-4.7','grok-example']};
          }
          if (action==='save' || action==='session') {
            if (key!==fakeKey) throw Error('Expected a synthetic key');
            if (action==='session') memory.add(provider);
            else {memory.delete(provider);saved.add(provider)}
          }
          if (action==='clear' || action==='remove') memory.delete(provider);
          if (action==='remove') saved.delete(provider);
          const state = memory.has(provider)?'session':saved.has(provider)?'saved':'empty';
          if (action==='prompt' || action==='plan') {
            if (state==='empty' || payload.confirmed!==true ||
              Object.keys(payload).sort().join(',')!=='action,confirmed,model,provider,text') throw Error('Bad request');
            const expected=provider==='xai'?'grok-4.7':provider+'-test-1';
            if (payload.model!==expected) throw Error('Lost model selection');
            if (payload.text==='fail') return {error:'Test quota reached.'};
            if (payload.text==='wait') await new Promise(resolve=>{window.releaseBridge=()=>{
              delete window.releaseBridge;resolve()
            }});
            if (action==='prompt') return {text:provider+' proposes '+payload.text};
            return {shots:['A door opens','A cat walks in','The door shuts'].map(text=>({camera:provider,text}))};
          }
          return {state:action==='remove'?'removed':action==='clear'?'cleared':state};
        }
      }};
    },fake);
    page.setDefaultTimeout(5000);
    const click = s=>page.click(s);
    const fill = (s,value)=>page.fill(s,value);
    const select = provider=>click('#cc-tabs [data-provider='+provider+']');
    const requests = ()=>page.evaluate(()=>window.bridgeCalls.filter(c=>['plan','prompt'].includes(c.action)).length);
    const dismiss = async()=>{
      await click('#cc-close');
      await page.waitForSelector('#cc-key',{state:'detached'});
    };
    const state = text=>page.locator('#cc-state').filter({hasText:text}).waitFor();
    const layout = async name=>{
      const overflow = await page.locator('dialog[open]').evaluateAll(nodes=>
        nodes.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.id));
      assert.deepEqual(overflow,[],name);
      if (process.env.VG_SCREENSHOTS) {
        await page.mouse.move(5,5);
        await page.screenshot({path:path.join(process.env.VG_SCREENSHOTS,'cloud-'+name+'.png')});
      }
    };
    await page.goto(url.href);
    await page.waitForSelector('#chrome');
    await click('#modelSettings');
    await click('#mm-cloud');
    await state('No key');
    assert.deepEqual(await page.locator('#cc-tabs [data-provider]').evaluateAll(buttons=>
      buttons.map(b=>b.dataset.provider).sort()),[...providers].sort());
    assert.equal(await page.getAttribute('#cc-key','type'),'password');
    assert.equal(await page.getAttribute('#cc-key','autocomplete'),'off');
    assert.equal(await page.isChecked('#cc-keep'),false);
    assert.notEqual(await page.locator('#cc-keep').evaluate(el=>getComputedStyle(el).appearance),'none');
    await fill('#cc-key',fake);
    await select('anthropic');
    assert.equal(await page.inputValue('#cc-key'),'');
    await fill('#cc-key',fake);
    await page.check('#cc-keep');
    await click('#cc-save');
    await state('Key saved');
    assert.equal(await page.inputValue('#cc-key'),'');
    await layout('settings');
    await select('openai');
    await state('No key');
    await fill('#cc-key',fake);await click('#cc-save');await state('Session key');
    await select('xai');await state('No key');
    assert.equal(await page.inputValue('#cc-key'),'');
    assert.equal(await page.isChecked('#cc-keep'),false);
    assert.equal(await page.isVisible('#cc-check'),false);
    assert.equal(await page.evaluate(()=>window.bridgeCalls.filter(c=>['console','check'].includes(c.action)).length),0);
    await click('#cc-console');
    await page.locator('#cc-msg').filter({hasText:/create a key/i}).waitFor();
    assert.equal(await page.evaluate(()=>window.bridgeCalls.filter(c=>c.action==='console'&&c.confirmed&&c.provider==='xai').length),1);
    await fill('#cc-key',fake);await click('#cc-save');await state('Session key');
    assert.equal(await page.inputValue('#cc-key'),'');
    assert.equal(await page.evaluate(()=>window.bridgeCalls.filter(c=>c.action==='check').length),0);
    await click('#cc-check');
    await page.locator('#cc-verified').filter({hasText:'grok-example'}).waitFor();
    assert.equal(await page.evaluate(()=>window.bridgeCalls.filter(c=>c.action==='check'&&c.confirmed&&c.provider==='xai').length),1);
    assert.equal(await page.locator('#cc-options option[value="grok-example"]').count(),1);
    assert.equal(await page.inputValue('#cc-model'),'grok-4.7');
    assert.equal(page.context().pages().length,1);
    assert.equal(await requests(),0);
    await dismiss();await click('#mm-close');
    for(const provider of providers) {
      await click('button[data-theme='+(provider==='openai'?'dark':'light')+']');
      await fill('#prompt','Original');
      await click('#cloudRefine');
      await select(provider);
      await state(provider==='anthropic'?'Key saved':'Session key');
      assert.equal(await page.inputValue('#cc-text'),'Original');
      assert.equal(await page.isVisible('#cc-key'),false);
      if(provider==='xai'){
        assert.equal(await page.inputValue('#cc-model'),'grok-4.7');
        assert.equal(await page.locator('#cc-options option[value="grok-4.7"]').count(),1);
        assert.equal(await page.locator('#cc-options option[value="grok-example"]').count(),1);
        const before=await requests();
        await dismiss();
        assert.equal(await requests(),before);
        assert.equal(await page.inputValue('#prompt'),'Original');
        await click('#cloudRefine');await page.waitForSelector('#cc-go:enabled');
      }else await fill('#cc-model',provider+'-test-1');
      await fill('#cc-text','fail');
      await click('#cc-go');
      await page.getByText('Test quota reached.').waitFor();
      assert.equal(await page.inputValue('#prompt'),'Original');
      await fill('#cc-text','A quiet room');
      await click('#cc-go');
      await page.waitForSelector('#cc-output');
      assert.equal(await page.inputValue('#cc-output'),provider+' proposes A quiet room');
      assert.equal(await page.inputValue('#prompt'),'Original');
      await layout(provider);
      await fill('#cc-output','Accepted suggestion');
      await click('#cc-apply');
      assert.equal(await page.inputValue('#prompt'),'Accepted suggestion');
      await click('#board');
      await fill('#workBody textarea:first-child','An empty room.');
      await page.getByRole('button',{name:'Cloud planner',exact:true}).click();
      await page.waitForSelector('#cc-go:enabled');
      assert.equal(await page.inputValue('#cc-text'),'An empty room.');
      if(provider==='xai'){
        assert.equal(await page.inputValue('#cc-model'),'grok-4.7');
        const previous=await page.locator('#workBody .shot textarea').evaluateAll(nodes=>nodes.map(n=>n.value));
        const before=await requests();
        await dismiss();assert.equal(await requests(),before);
        const planner=page.getByRole('button',{name:'Cloud planner',exact:true});
        await planner.click();await page.waitForSelector('#cc-go:enabled');
        await fill('#cc-text','wait');await click('#cc-go');
        await page.waitForFunction(()=>!!window.releaseBridge);
        await dismiss();await page.evaluate(()=>window.releaseBridge());
        assert.deepEqual(await page.locator('#workBody .shot textarea').evaluateAll(nodes=>nodes.map(n=>n.value)),previous);
        assert.equal(await page.inputValue('#workBody textarea:first-child'),'An empty room.');
        await planner.click();await page.waitForSelector('#cc-go:enabled');
      }
      await click('#cc-go');
      await page.waitForSelector('#workBody .shot');
      assert.equal(await page.locator('#workBody .shot').count(),3);
      await page.getByRole('button',{name:'Use 3 shots in Video'}).click();
      const directions = await page.inputValue('#shots');
      assert.equal(directions.split('\n').length,3);
      assert.ok(directions.includes(provider+'. A door opens'));
      assert.equal(await page.inputValue('#duration'),'15');
    }
    await click('#cloudRefine');
    await fill('#cc-text','wait');await click('#cc-go');
    await page.waitForFunction(()=>!!window.releaseBridge);
    assert.equal(await page.isDisabled('#cc-go'),true);
    await dismiss();
    await page.evaluate(()=>window.releaseBridge());
    assert.equal(await page.inputValue('#prompt'),'Accepted suggestion');
    await click('#modelSettings');await click('#mm-cloud');
    await select('openai');await click('#cc-delete');await state('No key');
    await select('anthropic');await click('#cc-delete');await state('No key');
    await select('xai');await click('#cc-delete');await state('No key');
    for(const width of [680,375]) {
      await page.setViewportSize({width,height:620});
      await layout('compact-'+width);
    }
    await dismiss();await click('#mm-close');await click('#cloudRefine');
    await state('No key');
    assert.ok(await page.isDisabled('#cc-go'));
    await layout('empty');
    await dismiss();
    const calls = await page.evaluate(()=>window.bridgeCalls);
    for (const provider of providers) {
      for (const action of ['prompt','plan',provider==='anthropic'?'remove':'clear']) {
        assert.ok(calls.some(c=>c.provider===provider&&c.action===action));
      }
    }
    const grok=calls.filter(c=>c.provider==='xai'&&['prompt','plan'].includes(c.action));
    assert.equal(grok.length,5); // Failed, accepted and dismissed prompt plus dismissed and accepted storyboard.
    assert.ok(grok.every(c=>c.model==='grok-4.7'));
    assert.equal(await page.evaluate(k=>JSON.stringify([localStorage,sessionStorage,document.cookie]).includes(k),fake),false);
    assert.deepEqual(errors,[]);
    console.log('Verified OpenAI, Anthropic and Grok with a fake bridge, key lifecycle, consent, cancellation, prompt review, storyboard and responsive layouts.');
  } finally {
    await browser.close();
  }
}
run().catch(error=>{console.error(error);process.exitCode=1});
