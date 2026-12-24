/* eslint-disable @typescript-eslint/explicit-function-return-type */
// The direct (same Wi-Fi) half of phone-link-bench.mjs, on the app's own listener and handshake.
// Both ends are this Mac, so no radio is crossed: WIFI_RTT_MS=<ms> holds every byte back by half
// of that each way (measure yours: `ping` a phone, or twice the router's time).
import { build } from 'esbuild'
import { connect, createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

async function load(name) {
  const outfile = join(mkdtempSync(join(tmpdir(), 'link-bench-')), `${name}.mjs`)
  await build({
    entryPoints: [new URL(`../src/main/companion/${name}.ts`, import.meta.url).pathname],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error'
  })
  return import(pathToFileURL(outfile).href)
}

/** Bytes held back by `ms`, order kept. */
function slowed(port, host, ms) {
  const later = (from, to) => {
    from.on('data', (d) => setTimeout(() => to.write(d), ms))
    from.on('close', () => setTimeout(() => to.destroy(), ms))
    from.on('error', () => {})
  }
  const s = createServer((a) => {
    const b = connect(port, host)
    a.setNoDelay(true)
    b.setNoDelay(true)
    later(a, b)
    later(b, a)
  })
  return new Promise((ok) => s.listen(0, host, () => ok(s)))
}

export async function overDirect(host) {
  const { DirectServer, lanAddresses } = await load('direct-server')
  const c = await load('direct-crypto')
  const { Sealer, aadFor } = await load('crypto')
  const at = host ? { address: host, netmask: '255.255.255.0' } : lanAddresses()[0]
  const id = randomBytes(32).toString('hex')
  const secrets = c.deriveDirectSecrets(randomBytes(32), id)
  const server = new DirectServer({
    machineId: () => id,
    phones: () => [{ id: 'p', secrets }],
    addresses: () => [at]
  })
  const mac = { on: () => {} }
  const phone = { on: () => {} }
  let name = ''
  let known
  const opened = new Promise((ok) => (known = ok))
  server.on('open', (o) => {
    name = o.conn
    o.link.trust()
    mac.send = (d) => o.link.send(name, d)
    known()
  })
  server.on('msg', (m) => mac.on(m.data))
  await server.start()
  const rtt = Number(process.env.WIFI_RTT_MS) || 0
  const proxy = rtt ? await slowed(server.offer.port, at.address, rtt / 2) : null
  const t0 = performance.now()
  const s = connect(proxy ? proxy.address().port : server.offer.port, at.address)
  s.setNoDelay(true)
  const own = c.oneTimeKey()
  s.on('connect', () => s.write(c.phoneHello(secrets, id, own)))
  const say = (d) => {
    const h = Buffer.alloc(4)
    h.writeUInt32BE(d.length)
    s.write(Buffer.concat([h, Buffer.from(d, 'latin1')]))
  }
  let chunks = [],
    have = 0,
    up = false
  await new Promise((ok) =>
    s.on('data', (d) => {
      chunks.push(d)
      have += d.length
      for (;;) {
        const first = up ? 4 : 64
        if (have < first) return
        let buf = chunks.length > 1 ? Buffer.concat(chunks) : chunks[0]
        chunks = [buf]
        if (!up) {
          const keys = c.phoneFinish(secrets, id, own, buf.subarray(0, 64))
          if (!keys) throw new Error('handshake failed')
          // As the app: the first frame is a sealed one, and only then is there a connection.
          say(new Sealer(keys.p2m, aadFor(id, 'p2m')).seal('{}'))
          up = true
          buf = buf.subarray(64)
          chunks = [buf]
          have -= 64
          ok()
          continue
        }
        const n = buf.readUInt32BE(0)
        if (have < 4 + n) return
        const text = buf.toString('latin1', 4, 4 + n)
        buf = buf.subarray(4 + n)
        chunks = [buf]
        have -= 4 + n
        phone.on(text)
      }
    })
  )
  await opened
  phone.send = say
  return {
    mac,
    phone,
    ready: performance.now() - t0,
    close: () => {
      s.destroy()
      server.stop()
      proxy?.close()
    }
  }
}
