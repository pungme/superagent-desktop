/* eslint-disable @typescript-eslint/explicit-function-return-type */
// What the phone link costs: round trip, a long transcript, the remote-control picture stream.
//
//   node scripts/phone-link-bench.mjs wss://superagent-relay.superagent-relay.workers.dev
//   node scripts/phone-link-bench.mjs direct [host]      the same loads over the direct link
//
// Made-up machine, made-up phone, random payloads: nothing of the person's is read or sent. About
// 15 MB in all. Both ends run in this process, so times are one clock's.
import { generateKeyPairSync, sign, randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
const WebSocket = createRequire(import.meta.url)('ws')

const target = process.argv[2] ?? 'ws://127.0.0.1:8787'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const now = () => performance.now()
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))]

/** Two ends of a link: each `{ send(text), on(text) }`, plus how long it took to be ready. */
async function overRelay(base) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const id = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex')
  const mac = { on: () => {} }
  const phone = { on: () => {} }
  let conn = ''
  const m = new WebSocket(`${base}/m/${id}`)
  await new Promise((ok, no) => {
    m.on('error', no)
    m.on('message', (raw) => {
      const f = JSON.parse(raw)
      if (f.t === 'challenge')
        m.send(
          JSON.stringify({
            t: 'auth',
            sig: sign(null, Buffer.from(f.nonce, 'base64'), privateKey).toString('base64')
          })
        )
      if (f.t === 'ok') ok()
      if (f.t === 'open') conn = f.c
      if (f.t === 'msg') mac.on(f.d)
    })
  })
  const t0 = now()
  const p = new WebSocket(`${base}/c/${id}`)
  p.on('message', (raw) => {
    const s = raw.toString()
    if (!s.startsWith('{')) phone.on(s)
  })
  await new Promise((ok, no) => {
    p.on('open', ok)
    p.on('error', no)
  })
  mac.send = (d) => m.send(JSON.stringify({ t: 'msg', c: conn, d }))
  phone.send = (d) => p.send(d)
  while (!conn) await sleep(2)
  return {
    mac,
    phone,
    ready: now() - t0,
    close: () => {
      p.close()
      m.close()
    }
  }
}

const link =
  target === 'direct'
    ? await (await import('./phone-link-bench-direct.mjs')).overDirect(process.argv[3])
    : await overRelay(target.replace(/\/+$/, ''))
const { mac, phone } = link
const out = {
  target: target === 'direct' ? 'direct' : new URL(target).host,
  open_ms: Math.round(link.ready)
}

// 1. Round trip: 60 small frames, one at a time.
mac.on = (d) => mac.send(d)
const rtts = []
for (let i = 0; i < 60; i++) {
  const t = now()
  await new Promise((ok) => {
    phone.on = ok
    phone.send(randomBytes(90).toString('base64'))
  })
  rtts.push(now() - t)
}
out.rtt_ms = { p50: +pct(rtts, 0.5).toFixed(1), p95: +pct(rtts, 0.95).toFixed(1) }
await sleep(2000)

/** Send frames of these sizes (paced by gapMs) from the Mac; what arrived, and when. */
async function push(sizes, gapMs = 0) {
  const sent = new Map()
  const lat = []
  let bytes = 0,
    got = 0,
    last = 0
  phone.on = (d) => {
    const at = now()
    const i = +d.slice(0, 8)
    lat.push(at - sent.get(i))
    got++
    bytes += d.length
    last = at
  }
  const t0 = now()
  for (let i = 0; i < sizes.length; i++) {
    sent.set(i, now())
    mac.send(
      String(i).padStart(8, '0') +
        randomBytes(Math.ceil(sizes[i] * 0.75))
          .toString('base64')
          .slice(0, sizes[i])
    )
    if (gapMs) await sleep(gapMs)
  }
  const until = now() + 20000
  while (got < sizes.length && now() < until && (last === 0 || now() - last < 4000)) await sleep(20)
  return {
    frames: sizes.length,
    arrived: got,
    ms: Math.round(last - t0),
    mb: +(bytes / 1e6).toFixed(2),
    p50: Math.round(pct(lat, 0.5)),
    p95: Math.round(pct(lat, 0.95))
  }
}
// 2. A long chat opened: 400 events, 2 MB, one frame each, as fast as the socket takes them.
out.transcript = await push(Array(400).fill(5000))
await sleep(3000)
// 3. The picture stream as the Governor paces it over the relay: 200 kB frames, 250 kB of JPEG a second.
out.stream_relay_pace = await push(Array(12).fill(355_000), 800)
await sleep(3000)
// 4. The same pictures at ten a second.
out.stream_10fps = await push(Array(20).fill(355_000), 100)
console.log(JSON.stringify(out, null, 1))
link.close()
setTimeout(() => process.exit(0), 200)
