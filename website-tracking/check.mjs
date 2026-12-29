// Run after compiling worker.ts to .superagent/download-tracking/build/worker.js.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '../app/node_modules/playwright-core/index.mjs';
const root = resolve(import.meta.dirname, '..');
const artifacts = resolve(root, '../.superagent/download-tracking');
const { default: worker, DownloadCounts } = await import(pathToFileURL(`${artifacts}/build/worker.js`));
const stored = new Map();
const storage = { get: async k => structuredClone(stored.get(k)), put: async (k,v) => { stored.set(k,structuredClone(v)); }, transaction: async fn => fn(storage) };
const object = new DownloadCounts({ storage });
const auth = { Authorization: `Basic ${btoa('pungme:made-up test password')}` };
const env = { COUNTS_PASSWORD: 'made-up test password', SIGN_INS: { limit: async () => ({ success: true }) }, COUNTS: { idFromName: n => n, get: () => object } };
const request = (body, origin = 'https://superagent.computer') => new Request('https://counter/click', { method:'POST', headers:{Origin:origin}, body });
const counts = async () => (await worker.fetch(new Request('https://counter/counts.json',{headers:auth}),env)).json();
for (const [body,origin,status] of [['{}',undefined,400],['null',undefined,400],['x'.repeat(129),undefined,413],['{"platform":"mac","placement":"hero"}','https://evil.example',403]]) {
  assert.equal((await worker.fetch(request(body,origin),env)).status,status);
}
assert.equal((await worker.fetch(new Request('https://counter/click'),env)).status,405);
assert.equal(Object.values((await counts()).clicks).reduce((a,b)=>a+b),0);
const server = createServer(async (req,res) => {
  try {
    const path = new URL(req.url,'http://localhost').pathname;
    if (path === '/counter') {
      const response = await worker.fetch(new Request('https://counter/',{headers:auth}),env);
      res.writeHead(response.status,Object.fromEntries(response.headers)); res.end(await response.text()); return;
    }
    const file = resolve(root, 'docs', path === '/' ? 'index.html' : `.${path}`);
    if (!file.startsWith(`${root}/docs/`)) {res.writeHead(403);res.end();return;}
    res.setHeader('content-type',file.endsWith('.js')?'application/javascript':file.endsWith('.html')?'text/html':'application/octet-stream');
    res.end(await readFile(file));
  } catch {res.writeHead(404);res.end();}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const base = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ headless:true, args:['--use-mock-keychain','--password-store=basic'] });
try {
  for (const windows of [false,true]) {
    const context = await browser.newContext({ userAgent:windows?'Mozilla/5.0 (Windows NT 10.0; Win64; x64)':'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',viewport:{width:1440,height:1000} });
    await context.route('https://superagent-downloads.superagent-relay.workers.dev/click',async route=>{
      const response=await worker.fetch(request(route.request().postData()),env);
      await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers)});
    });
    await context.route('https://github.com/**',r=>r.fulfill({status:200,body:'installer navigation verified'}));
    const page=await context.newPage();
    await page.goto(base);
    assert.equal(await page.locator('a[data-download-placement]').count(),5);
    assert.match(await page.locator('#nav-dl').getAttribute('href'),windows?/SuperAgent-Setup.exe$/:/SuperAgent.dmg$/);
    // Prevent navigation only in the harness, after the production listener has run.
    await page.evaluate(()=>document.addEventListener('click',event=>event.preventDefault()));
    for (const link of await page.locator('a[data-download-placement]').all()) {
      const sent=page.waitForRequest('**/click'); await link.click(); await sent;
    }
    await context.close();
  }
  assert.deepEqual((await counts()).clicks,{'mac:nav':1,'mac:hero':2,'mac:footer':2,'windows:nav':1,'windows:hero':2,'windows:footer':2});
  // A failing analytics endpoint cannot consume the native navigation.
  for (const mode of ['blocked','throw','no-js']) {
    const context=await browser.newContext({javaScriptEnabled:mode!=='no-js'});
    await context.route('**/click',r=>r.abort());
    await context.route('https://github.com/**',r=>r.fulfill({status:200,body:'installer navigation verified'}));
    const page=await context.newPage();
    if(mode==='throw') await page.addInitScript(()=>{navigator.sendBeacon=()=>{throw Error('denied')};window.fetch=()=>{throw Error('denied')};});
    await page.goto(base);
    await page.locator('#nav-dl').click();
    await page.waitForURL('https://github.com/**');
    await context.close();
  }
  // Readable dashboard stress: large lifetime totals, both system themes.
  const data=await storage.get('counts');
  for(const key of Object.keys(data.clicks)) data.clicks[key]+=123456;
  await storage.put('counts',data);
  for(const colorScheme of ['light','dark']) {
    const page=await browser.newPage({colorScheme,viewport:{width:1000,height:900}});
    await page.goto(`${base}/counter`);
    await page.screenshot({path:`${artifacts}/counts-${colorScheme}.png`});
    assert.equal(await page.locator('tr').count(),7);
    await page.goto(base);
    await page.screenshot({path:`${artifacts}/website-${colorScheme}.png`});
    await page.close();
  }
  console.log('PASS: 10 website clicks = 10 correctly attributed events; invalid events rejected; direct navigation survives blocked/throwing analytics and disabled JS; light/dark screenshots saved.');
} finally { await browser.close(); await new Promise(r=>server.close(r)); }
