// The totals are private, clicks are not. Run after compiling worker.ts (see README.md); made-up passwords only.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const build = resolve(import.meta.dirname, '../../.superagent/download-tracking/build/worker.js');
const { default: worker, DownloadCounts, guesser } = await import(pathToFileURL(build));
const PASSWORD = 'made-up: pässword';
const stored = new Map([['counts', { since: '2026-12-27T00:00:00.000Z', clicks: { 'mac:nav': 0, 'mac:hero': 98765, 'mac:footer': 0, 'windows:nav': 0, 'windows:hero': 0, 'windows:footer': 0 } }]]);
const storage = { get: async k => structuredClone(stored.get(k)), put: async (k, v) => { stored.set(k, structuredClone(v)); }, transaction: async fn => fn(storage) };
const object = new DownloadCounts({ storage });
const COUNTS = { idFromName: n => n, get: () => object };
let allowed = true;
const SIGN_INS = { limit: async () => ({ success: allowed }) };
const env = { COUNTS, SIGN_INS, COUNTS_PASSWORD: PASSWORD };
const basic = (password, name = 'pungme') => `Basic ${Buffer.from(`${name}:${password}`).toString('base64')}`;
const read = (path, authorization, e = env, method = 'GET', scheme = 'https') =>
  worker.fetch(new Request(`${scheme}://counter.example${path}`, { method, headers: authorization ? { Authorization: authorization } : {} }), e);
async function refused(response, status) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
  assert.doesNotMatch(await response.text(), /\d|clicks/i);
}
const paths = ['/', '/counts.json', '/counts.json/', '/mac:hero', '/anything'];
for (const path of paths) {
  await refused(await read(path), 401);
  assert.match((await read(path)).headers.get('WWW-Authenticate'), /^Basic /);
  for (const wrong of [basic(PASSWORD, 'owner'), basic(PASSWORD, ''), basic('wrong'), basic(''), basic(`${PASSWORD}x`), basic(PASSWORD.slice(0, -1)), 'Basic !!!', 'Basic', `Bearer ${PASSWORD}`, `Basic ${btoa('no-colon')}`]) {
    await refused(await read(path, wrong), 401);
  }
  // No secret: closed for everyone, also for an empty password.
  for (const secret of [undefined, '', ' \n']) {
    for (const header of [undefined, basic(''), basic(' \n'), basic('undefined'), basic(PASSWORD)]) {
      await refused(await read(path, header, { COUNTS, SIGN_INS, COUNTS_PASSWORD: secret }), 503);
    }
  }
  // Too many tries: the right password is refused as well.
  allowed = false;
  await refused(await read(path, basic(PASSWORD)), 429);
  allowed = true;
  const http = await read(path, undefined, env, 'GET', 'http');
  assert.equal(http.headers.get('Location'), `https://counter.example${path}`);
  assert.equal(http.headers.get('WWW-Authenticate'), null);
  await refused(http, 308);
}
await refused(await read('/', undefined, env, 'HEAD'), 401);
await refused(await read('/counts.json', undefined, env, 'POST'), 401);

const page = await read('/', basic(PASSWORD));
assert.equal(page.status, 200);
assert.equal(page.headers.get('Cache-Control'), 'no-store');
assert.match(await page.text(), /98765/);
assert.equal((await read('/', basic(PASSWORD, 'Pungme'))).status, 200);
const json = await read('/counts.json', basic(PASSWORD));
assert.equal(json.headers.get('Cache-Control'), 'no-store');
assert.equal((await json.json()).clicks['mac:hero'], 98765);

// The website's cross-origin click needs no sign-in, works without the secret, and other sites stay out.
const click = (origin, e = env) => worker.fetch(new Request('https://counter.example/click', { method: 'POST', headers: { Origin: origin }, body: '{"platform":"mac","placement":"hero"}' }), e);
const counted = await click('https://superagent.computer');
assert.equal(counted.status, 204);
assert.equal(counted.headers.get('Access-Control-Allow-Origin'), 'https://superagent.computer');
assert.equal((await click('https://www.superagent.computer', { COUNTS, SIGN_INS })).status, 204);
assert.equal((await click('https://evil.example')).status, 403);
assert.equal((await read('/click')).status, 405);
assert.equal((await (await read('/counts.json', basic(PASSWORD))).json()).clicks['mac:hero'], 98767);

assert.equal(guesser('203.0.113.7'), '203.0.113.7');
assert.equal(guesser('2001:db8:1:2:3:4:5:6'), guesser('2001:0db8:1:2::9'));
assert.notEqual(guesser('2001:db8:1:2::1'), guesser('2001:db8:1:3::1'));
assert.equal(guesser('2001:db8::1'), '2001:db8:0:0');
console.log('PASS: page, export and every other route need the password; no secret = closed; website clicks still count without it.');
