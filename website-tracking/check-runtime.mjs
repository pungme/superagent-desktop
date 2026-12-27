// Run only against the local Wrangler instance; never pollute live counters.
import assert from 'node:assert/strict';
const base = 'http://127.0.0.1:8789';
const counts = async () => (await fetch(`${base}/counts.json`)).json();
const before = await counts();
const responses = await Promise.all(Array.from({ length: 100 }, () => fetch(`${base}/click`, {
  method: 'POST', headers: { Origin: 'https://superagent.computer' },
  body: JSON.stringify({ platform: 'mac', placement: 'hero' })
})));
assert.ok(responses.every(response => response.status === 204));
const after = await counts();
assert.equal(after.clicks['mac:hero'] - before.clicks['mac:hero'], 100);
for (const key of Object.keys(before.clicks)) {
  if (key !== 'mac:hero') assert.equal(after.clicks[key], before.clicks[key]);
}
const bad = await fetch(`${base}/click`, { method: 'POST', headers: { Origin: 'https://other.example' }, body: '{}' });
assert.equal(bad.status, 403);
assert.deepEqual(await counts(), after);
console.log('PASS: real local Cloudflare runtime: 100 concurrent events = 100 increments; other buckets unchanged; foreign origin rejected.');
