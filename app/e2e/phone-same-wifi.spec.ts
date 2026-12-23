import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'
import type { AddressInfo } from 'net'
import WebSocket from 'ws'
import { build } from 'esbuild'
import { deriveKeys, aadFor, Sealer, Opener } from '../src/main/companion/crypto'
import { DirectPhone } from '../src/main/companion/direct-phone.testkit'
import { lanAddresses } from '../src/main/companion/direct-server'
import type { PairPayload, ServerFrame } from '../src/shared/companion-protocol'

/**
 * The same-Wi-Fi link in the real app: its own Electron (BoringSSL), its own database of paired
 * phones, a made-up phone and a local relay. Nothing of the person's is involved. Skips itself
 * without the relay repo, or on a machine with no local network.
 */
const relayDir = join(__dirname, '..', '..', '..', 'superagent-relay')
test.describe.configure({ mode: 'serial' })
test.skip(!existsSync(join(relayDir, 'src', 'node.ts')), 'needs the relay repo beside this one')
test.skip(process.platform !== 'darwin' || !lanAddresses().length, 'needs a Mac on a network')

let app: ElectronApplication
let window: Page
let relay: { close: () => void; address: () => AddressInfo | string | null }
let secret: Buffer
let machine = ''
let token = ''
let url = ''
let offer = { v: 0, port: 0, hosts: [] as string[] }

/** One relayed connection, read until a frame passes. */
async function relayed(first: unknown): Promise<{
  until: (p: (f: ServerFrame) => boolean) => Promise<ServerFrame>
  ws: WebSocket
}> {
  const keys = deriveKeys(secret, machine)
  const sealer = new Sealer(keys.p2m, aadFor(machine, 'p2m'))
  const opener = new Opener(keys.m2p, aadFor(machine, 'm2p'))
  const seen: ServerFrame[] = []
  const ws = new WebSocket(url)
  ws.on('message', (d) => {
    const plain = d.toString().startsWith('{') ? null : opener.open(d.toString())
    if (plain) seen.push(JSON.parse(plain) as ServerFrame)
  })
  await new Promise((r) => ws.once('open', r))
  ws.send(sealer.seal(JSON.stringify(first)))
  return {
    ws,
    until: async (p) => {
      await expect.poll(() => seen.some(p), { timeout: 10_000 }).toBe(true)
      return seen.find(p)!
    }
  }
}
const hello = (caps: string[]): object => ({
  t: 'hello',
  v: 1,
  device: 'iphone-e2e',
  token,
  app: 'ios/e2e',
  caps
})
/** What the app listens on, as anybody on the Mac can see it. */
function listening(): string[] {
  const pid = String(app.process().pid)
  try {
    return execFileSync('lsof', ['-nP', '-a', '-p', pid, '-iTCP', '-sTCP:LISTEN', '-Fn'])
      .toString()
      .split('\n')
      .filter((l) => l.startsWith('n'))
      .map((l) => l.slice(1))
      .filter((a) => !a.startsWith('127.0.0.1') && !a.startsWith('[::1]'))
  } catch {
    return []
  }
}

test.beforeAll(async () => {
  const out = join(mkdtempSync(join(tmpdir(), 'cove-relay-')), 'relay.cjs')
  await build({
    entryPoints: [join(relayDir, 'src', 'node.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    nodePaths: [join(__dirname, '..', 'node_modules')],
    logLevel: 'silent'
  })
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  relay = (require(out) as { startRelay: (port: number) => typeof relay }).startRelay(0)
  await new Promise((r) => setTimeout(r, 100))
  const port = (relay.address() as AddressInfo).port
  app = await electron.launch({
    args: [
      join(__dirname, '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_USER_DATA: mkdtempSync(join(tmpdir(), 'cove-wifi-data-')),
      COVE_RELAY_URL: `ws://127.0.0.1:${port}`,
      COVE_E2E_RELAY: '1',
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  const { payload } = (await window.evaluate(() => window.cove.companionPairStart())) as {
    payload: PairPayload
  }
  secret = Buffer.from(payload.k, 'base64url')
  machine = payload.m
  url = `ws://127.0.0.1:${port}/c/${machine}`
  await expect
    .poll(() => window.evaluate(async () => (await window.cove.companionState()).relay.state), {
      timeout: 15_000
    })
    .toBe('connected')
  const pairing = await relayed({
    t: 'pair',
    device: { id: 'iphone-e2e', name: 'Test iPhone', model: 'iPhone' }
  })
  await expect
    .poll(() => window.evaluate(async () => !!(await window.cove.companionState()).pairing.request))
    .toBe(true)
  await window.evaluate(() => window.cove.companionPairDecide(true))
  const paired = await pairing.until((f) => f.t === 'paired')
  token = (paired as { token: string }).token
  pairing.ws.close()
})
test.afterAll(async () => {
  await app?.close()
  relay?.close()
})

test('nothing is open for a phone from before; one that can use it is told where', async () => {
  const old = await relayed(hello(['chats-delta']))
  await old.until((f) => f.t === 'welcome')
  await new Promise((r) => setTimeout(r, 500))
  expect(listening()).toEqual([])
  old.ws.close()
  const now = await relayed(hello(['chats-delta', 'direct']))
  offer = (await now.until((f) => f.t === 'direct')) as unknown as typeof offer
  expect(offer.hosts).toEqual(
    lanAddresses()
      .map((a) => a.address)
      .sort()
  )
  expect(listening().sort()).toEqual(offer.hosts.map((h) => `${h}:${offer.port}`).sort())
  now.ws.close()
})

test('works straight over the network address, and ends when the phone is removed', async () => {
  const stranger = new DirectPhone(Buffer.alloc(32, 9), machine, offer.port, offer.hosts[0])
  expect(await stranger.connect()).toBe(false)
  expect(stranger.raw.length).toBe(0)

  const phone = new DirectPhone(secret, machine, offer.port, offer.hosts[0])
  expect(await phone.connect()).toBe(true)
  phone.send(hello(['chats-delta', 'direct']))
  await phone.until((f) => f.t === 'welcome')
  phone.send({ t: 'req', id: 'a', method: 'tree.list' })
  expect(await phone.until((f) => f.t === 'res')).toMatchObject({ id: 'a', ok: true })
  expect(await window.evaluate(async () => (await window.cove.companionState()).connected)).toEqual(
    ['iphone-e2e']
  )

  await window.evaluate(() => window.cove.companionRevoke('iphone-e2e'))
  await phone.closed
  await expect.poll(listening).toEqual([])
  expect(await new DirectPhone(secret, machine, offer.port, offer.hosts[0]).connect()).toBe(false)
})
