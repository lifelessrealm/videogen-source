// node tests/ui.cjs  (requires Playwright and its Chromium or CHROMIUM_PATH)
// Serve everything in memory. No running studio, GPU or network access is needed.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const web = path.join(__dirname, '..', 'site', 'studio', 'web');
const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8').replace('__TOKEN__', 'test-token');
const csp = "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
const tools = ['video', 'edit', 'music', 'montage', 'voice', 'faces', 'reference', 'mesh'];
const state = {
  ready: true, error: '', gpu: 'RTX 3080 Ti  ·  12 GB', folder: 'D:\\Video Gen\\Videos',
  available: Object.fromEntries([...tools, 'wan', 'h3', 'hunyuan'].map(k => [k, true])),
  free: 1024, jobs: []
};
const errors = [];
let payload;

async function mockStudio(route) {
  const request = route.request();
  const { hostname, pathname } = new URL(request.url());
  if (hostname !== '127.0.0.1') {
    errors.push('Unexpected host: ' + hostname);
    return route.abort();
  }
  if (pathname === '/') {
    return route.fulfill({ body: html, contentType: 'text/html; charset=utf-8',
      headers: { 'Content-Security-Policy': csp } });
  }
  if (pathname.startsWith('/api/') && request.headers()['x-studio'] !== 'test-token') {
    return route.fulfill({ status: 403 });
  }
  if (pathname === '/api/state') return route.fulfill({ json: state });
  if (pathname === '/api/projects' && request.postDataJSON().action === 'profiles') {
    return route.fulfill({ json: {items: []} });
  }
  if (pathname === '/api/system') {
    const input=request.postDataJSON();
    if(input.action==='offline')state.offline=input.enabled;
    return route.fulfill({json:{offline:!!state.offline, threads:12,cpu:16,ram:32*2**30,available:18*2**30,
      free:2**40,disk:2**41,gpus:[{name:'Test GPU',capacity:12288,used:2600,usage:33,temp:63}]}});
  }
  if (pathname === '/api/upload') return route.fulfill({ json: { id: 'a'.repeat(32) + '.jpg' } });
  if (pathname === '/api/render') {
    payload = request.postDataJSON();
    const id = (state.jobs.length + 1).toString(16).padStart(24, '0');
    const { image, ...settings } = payload;
    state.jobs.unshift({
      id, image: !!image, created: Date.now(), status: 'rendering', progress: 20,
      message: 'Rendering step 4 of 20', settings: { ...settings, seed: 42 }
    });
    return route.fulfill({ json: { id } });
  }
  if (pathname === '/api/cancel') {
    const job = state.jobs.find(j => j.id === request.postDataJSON().id);
    job.status = 'cancelled';
    return route.fulfill({ json: { ok: true } });
  }
  if (pathname.startsWith('/frame/')) return route.fulfill({ path: path.join(web, 'abyss.jpg') });
  if (/^\/[\w-]+\.(js|css|jpg|svg)$/.test(pathname)) {
    return route.fulfill({ path: path.join(web, pathname.slice(1)) });
  }
  errors.push('Unexpected request: ' + pathname);
  return route.fulfill({ status: 404 });
}

async function checkUI(page) {
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  await page.route('**/*', mockStudio);
  const click = selector => page.locator(selector).click();
  const visible = selector => page.locator(selector).waitFor({ state: 'visible' });
  const tool = name => click(`#tools [data-tool="${name}"]`);
  const fits = async label => {
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, `${label}: horizontal overflow of ${overflow}px`);
  };

  await page.goto('http://127.0.0.1:7828/');
  await visible('#go:enabled');
  for (const theme of ['light', 'dark']) {
    await click(`#appearance button[data-theme="${theme}"]`);
    assert.equal(await page.getAttribute('html', 'data-theme'), theme);
    // A new studio process chooses a different port, but reuses the same browser profile.
    await page.goto(theme === 'light' ? 'http://127.0.0.1:7829/' : 'http://127.0.0.1:7830/');
    await visible('#go:enabled');
    assert.equal(await page.getAttribute('html', 'data-theme'), theme);
    await fits(theme);
  }

  const initial = await page.textContent('#caption');
  await click('#next');
  assert.notEqual(await page.textContent('#caption'), initial);
  await click('#previous');
  assert.equal(await page.textContent('#caption'), initial);
  await click('#expand');
  await page.waitForFunction(() => document.fullscreenElement?.id === 'viewer');
  await click('#expand');
  await page.waitForFunction(() => !document.fullscreenElement);
  await page.getByRole('button', { name: 'Use this scene' }).click();
  await visible('#picked');
  await page.selectOption('#model', 'h3');
  await visible('#audio');
  await click('#go');
  await visible('.busy progress');
  assert.equal(payload.model, 'h3');
  assert.match(payload.image, /^data:image\/jpeg;base64,/);
  await click('.busy button');
  await page.locator('.busy progress').waitFor({ state: 'detached' });
  assert.equal(state.jobs[0].status, 'cancelled');

  await click('#libView');
  await visible('#grid .card');
  await page.fill('#search', 'no-such-job');
  assert.equal(await page.locator('#grid .card').count(), 0);
  await page.fill('#search', '');
  await click('#grid .card');
  await click('#reuse');
  assert.equal(await page.inputValue('#seed'), '42');
  await click('#reset');
  await page.selectOption('#model', 'wan');
  await page.selectOption('#format', 'tall');
  await page.selectOption('#duration', '300');
  await page.selectOption('#exportSize', 'uhd');
  await visible('#shots');
  await page.fill('#prompt', 'Landscape');
  await page.press('#prompt', 'Control+Enter');
  await visible('.busy progress');
  assert.equal(payload.ratio, 'tall');
  assert.equal(payload.export, 'uhd');
  assert.ok(payload.extend && !payload.image);

  await tool('music');
  await page.locator('.swStarters button').first().click();
  assert.ok(await page.inputValue('#music-prompt'));
  // A short silent PCM file exercises local media previews without a codec pack.
  const wav = Buffer.alloc(44 + 800);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  await click('.swGuide summary');
  await page.setInputFiles('#music-source', {name:'guide.wav', mimeType:'audio/wav', buffer:wav});
  await page.waitForFunction(() => document.querySelector('#songAudio')?.duration > 0);
  await click('#music-source + .assetList .move');
  await tool('mesh');
  await page.setInputFiles('#mesh-source', path.join(web, 'bloom.jpg'));
  await page.selectOption('#mesh-method', 'hunyuan');
  await visible('#warning');
  await click('#go');
  await visible('.busy progress');
  assert.equal(payload.assets.source[0].name, 'bloom.jpg');
  await click('#reuse');
  assert.equal(await page.inputValue('#mesh-method'), 'hunyuan');

  for (const [width, height] of [[1366, 768], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const name of tools) {
      await tool(name);
      if (name === 'montage') {
        const embedded = '#create > #mv-director.mv-embedded[open]';
        await visible(embedded);
        assert.ok(await page.isHidden('#extra .fields'));
        assert.equal(await page.evaluate(() => StudioDirector.save().active), true);
        await fits(`${width}px Director Studio`);
        await click('#mv-close');
        await visible('#extra .fields');
        assert.ok(!await page.evaluate(() => StudioDirector.save().active));
        await page.selectOption('#montage-beats', '8');
        await click('#extra .directorEntry');
        await visible(embedded);
        await click('#libView');
        await visible('#library');
        await click('#createView');
        await visible(embedded);
        await click('#mv-close');
        assert.equal(await page.inputValue('#montage-beats'), '8');
        await click('#extra .directorEntry');
        await visible(embedded);
      } else {
        await visible(name === 'video' ? '#videoFields' : '#extra .fields');
        assert.ok(await page.isHidden('#create > #mv-director.mv-embedded[open]'));
      }
      await fits(`${width}px ${name}`);
    }
    await click('#libView');
    await fits(`${width}px library`);
    await click('#createView');
  }

  state.ready = false;
  state.error = 'Engine unavailable';
  await page.reload();
  await visible('#alert');
  assert.ok(await page.isDisabled('#go'));
  await click('#system');
  await visible('#dialog');
  await visible('.sysMeter:first-child');
  assert.match(await page.locator('.sysStats').innerText(),/63 °C/);
  await click('#offlineToggle');
  await page.waitForSelector('html.vg-offline');
  await click('#offlineToggle');
  await page.waitForSelector('html:not(.vg-offline)');
  await click('#dismiss');
  assert.deepEqual(errors, []);
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    const page = await browser.newPage({ viewport: { width: 1420, height: 900 } });
    await checkUI(page);
    console.log('Studio UI smoke tests passed.');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error, errors);
  process.exitCode = 1;
});
