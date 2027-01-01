// node tests/shot_studio_browser.cjs — real Shot Studio UI, in-memory queue, no model or GPU.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const web = path.join(__dirname, '..', 'site', 'studio', 'web');
const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8').replace('__TOKEN__', 'test');
const origin = 'http://127.0.0.1:7894';
const state = { ready: true, available: { wan: true, h3: true }, jobs: [], folder: 'Studio', gpu: 'Test' };
const errors = [], renders = [];
const file = path.join(web, 'bloom.jpg');
const uploaded = 'data:image/jpeg;base64,' + fs.readFileSync(file).toString('base64');

async function mockStudio(route) {
  const request = route.request();
  const url = new URL(request.url()), p = url.pathname;
  if (url.origin !== origin) {
    errors.push('Unexpected request ' + url.origin);
    return route.abort();
  }
  if (p === '/') return route.fulfill({ contentType: 'text/html', body: html });
  if (p === '/api/state') return route.fulfill({ json: state });
  if (p === '/api/render') {
    const payload = request.postDataJSON();
    renders.push(payload);
    const id = String(renders.length).padStart(24, '0');
    const { image, reuse, ...settings } = payload;
    state.jobs.unshift({ id, settings, image: !!(image || reuse), created: Date.now(),
      status: 'rendering', progress: 25, message: 'Rendering' });
    return route.fulfill({ json: { id } });
  }
  if (p === '/api/projects') return route.fulfill({ json: { items: [], projects: [] } });
  if (p.startsWith('/frame/')) return route.fulfill({ path: file });
  if (/^\/[\w-]+\.(js|css|jpg|svg)$/.test(p)) return route.fulfill({ path: path.join(web, p.slice(1)) });
  errors.push('Unexpected request ' + p);
  return route.fulfill({ status: 404 });
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
    page.setDefaultTimeout(6000);
    page.on('pageerror', e => errors.push(e.stack));
    await page.route('**/*', mockStudio);
    const click = s => page.locator(s).click();
    const visible = s => page.locator(s).waitFor({ state: 'visible' });
    const hero = page.locator('.shot-frame img.hero');
    const pan = '#shotMoves [data-motion="panleft"]';
    const checkUploaded = async () => {
      await hero.waitFor();
      await hero.evaluate(img => img.decode());
      assert.ok(await hero.getAttribute('src') === uploaded, 'Motion guide should display the imported still');
    };
    await page.goto(origin + '/');
    await visible('#go:enabled');
    const first = await hero.getAttribute('src');
    await click('#next');
    const scene = await hero.getAttribute('src');
    assert.notEqual(scene, first);
    await click('#useScene');
    await visible('#picked');
    assert.ok(await page.inputValue('#prompt'));
    assert.ok(await page.getAttribute('#still', 'src') === 'data:image/jpeg;base64,' +
      fs.readFileSync(path.join(web, path.basename(scene))).toString('base64'), 'Starter image matches selected scene');
    await click('#clearImage');
    await page.setInputFiles('#image', file);
    await visible('#picked');
    await checkUploaded();

    await click('#strip .card:first-child');
    assert.equal(await hero.getAttribute('src'), first);
    await click('#motionDraft');
    await checkUploaded();
    await page.selectOption('#shotCamera', 'rise');
    await page.selectOption('#model', 'h3');
    assert.equal(await page.inputValue('#tune-camera'), 'rise');
    assert.equal(await page.getAttribute('#shotMoves [data-motion=rise]', 'aria-pressed'), 'true');
    await page.selectOption('#model', 'wan');
    await page.selectOption('#duration', '5');
    await page.selectOption('#exportSize', 'hd');
    assert.equal(await page.getAttribute('#shot-seek', 'max'), '5');
    for (const [format, ratio] of [['square', 1], ['wide', 16 / 9], ['tall', 9 / 16]]) {
      await page.selectOption('#format', format);
      const box = await page.locator('.shot-frame').boundingBox();
      assert.ok(Math.abs(box.width / box.height - ratio) < .01, 'Framing for ' + format);
    }
    await click('#shot-grid');
    await visible('.shot-frame.show-thirds');
    assert.equal(await page.getAttribute('#shot-grid', 'aria-pressed'), 'true');
    await click('#shot-grid');
    assert.equal(await page.getAttribute('#shot-grid', 'aria-pressed'), 'false');
    await click(pan);
    assert.equal(await page.inputValue('#tune-camera'), 'panleft');
    assert.match(await page.textContent('#shot-motion'), /pan left/i);
    await click('#shot-play');
    await page.waitForFunction(() => document.querySelector('#shot-seek').valueAsNumber > .1);
    await click('#shot-play');
    assert.match(await page.getAttribute('#shot-play', 'aria-label'), /^Play/);
    const offset = () => hero.evaluate(img => new DOMMatrix(getComputedStyle(img).transform).m41);
    await page.press('#shot-seek', 'Home');
    const start = await offset();
    await page.press('#shot-seek', 'End');
    assert.ok(start < 0 && await offset() > 0, 'Scrubbing moves the still opposite the camera');
    await click(pan);
    assert.equal(await page.inputValue('#tune-camera'), 'auto');
    assert.match(await page.textContent('#shot-motion'), /auto/i);

    await click('#fineTune');
    await visible('dialog[open] #advanced');
    await page.selectOption('#tune-camera', 'orbit');
    await page.selectOption('#tune-lens', 'portrait');
    await page.selectOption('#tune-sampler', 'heun');
    await page.fill('#steps', '');
    await click('#tuneDone');
    await click('#go');
    await visible('dialog[open] #steps:invalid');
    assert.equal(renders.length, 0);
    await page.fill('#seed', '421');
    await page.fill('#steps', '24');
    await page.fill('#negative', 'flicker');
    await click('#tuneDone');
    assert.ok(await page.isHidden('#tune-camera'));
    assert.match(await page.textContent('#shot-motion'), /orbit/i);
    await click(pan);
    const prompt = 'Pan across the meadow as the petals open.';
    await page.fill('#prompt', prompt);
    assert.equal(renders.length, 0, 'The motion guide never queues a render');
    await click('#go');
    await visible('.busy progress');
    assert.equal(renders.length, 1);
    const { image, ...payload } = renders[0];
    assert.ok(image === uploaded, 'The guide must not transform the source image');
    assert.deepEqual(payload, {
      prompt, model: 'wan', duration: 5, ratio: 'tall', quality: 'standard', export: 'hd',
      camera: 'panleft', lens: 'portrait', sampler: 'heun', scheduler: 'simple',
      cfg: 5, shift: 8, tile: 'balanced', steps: 24, seed: 421, negative: 'flicker',
      shots: '', extend: false, continuity: 'bridge', seedMode: 'increment',
      audio: true, reuse: null, project: ''
    });

    const id = state.jobs[0].id;
    await click('#motionDraft');
    await checkUploaded();
    assert.equal(state.jobs[0].status, 'rendering');
    await click('#reset');
    await click('#libView');
    await click('#grid .card');
    await click('#reuse');
    assert.equal(await page.inputValue('#format'), 'tall');
    assert.equal(await page.inputValue('#tune-camera'), 'panleft');
    assert.equal(await page.inputValue('#seed'), '421');
    assert.equal(await page.getAttribute('#still', 'src'), '/frame/' + id);
    await Promise.all([
      page.waitForResponse(origin + '/api/render'),
      page.press('#prompt', 'Control+Enter')
    ]);
    assert.equal(renders.length, 2);
    assert.deepEqual(renders[1], { ...payload, image: '', reuse: id });
    assert.deepEqual(errors, []);
    console.log('Shot Studio preview, framing, fine-tuning, queue and reuse passed.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error, errors); process.exitCode = 1; });
