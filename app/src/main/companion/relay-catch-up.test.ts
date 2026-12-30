import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import type { AddressInfo } from 'net'
import type { ServerFrame, WireEvent } from '../../shared/companion-protocol'

/**
 * A long catch-up through the real RelayClient and ClientConn to a stand-in relay that counts as
 * superagent-relay does (100 messages a second, 200 at once, 2 MB a second) and throws away the
 * rest without a word. The relay repository is not needed.
 */
const h = vi.hoisted(() => ({ log: [] as unknown[], keys: null as unknown, reads: 0 }))
vi.mock('electron', () => ({
  app: { getVersion: () => '9.9.9', getPath: () => '/tmp/superagent-catch-up' },
  powerMonitor: { on: () => undefined }
}))
vi.mock('./identity', () => ({ machineId: () => 'ab'.repeat(32), signNonce: () => 'sig' }))
vi.mock('./conn-log', () => ({ connLog: () => undefined }))
vi.mock('./devices', () => ({
  allDeviceKeys: () => [{ id: 'iphone', keys: h.keys, next: false }],
  tokenMatches: () => true,
  touchDevice: () => undefined,
  commitRekey: () => undefined,
  beginRekey: () => null
}))
vi.mock('./log', () => ({
  eventsAfter: (_: string, after: number) => {
    h.reads++
    const rest = (h.log as WireEvent[]).filter((e) => e.seq > after)
    return { events: rest.slice(0, 500), hasMore: rest.length > 500 }
  },
  logDiverged: () => false,
  tailStart: () => 0
}))
vi.mock('../store', () => ({ lastChatEventSeq: () => h.log.length }))
vi.mock('../drafts', () => ({ draftOf: () => '', saveDraft: () => undefined }))
vi.mock('./pairing', () => ({ pendingPairing: () => null, prettyHostname: () => 'Mac' }))
vi.mock('./phone-diagnostics', () => ({ savePhoneDiagnostic: () => ({ ok: true }) }))
vi.mock('./rpc', () => ({
  handleRpc: async () => ({ ok: true, result: 'answer' }),
  listTree: () => [],
  listChats: () => [],
  listSplits: () => []
}))
vi.mock('../browser', () => ({ openPanes: () => [] }))
vi.mock('../simulator', () => ({ openSimulators: () => [], deviceLabel: async () => '' }))
vi.mock('./index', () => ({ wireBrowser: () => null, notePhoneSeen: () => undefined }))
vi.mock('./battery', () => ({ readWireBattery: async () => null, noteBattery: () => undefined }))
vi.mock('../remote-control', () => ({
  handleRemoteRpc: async () => ({ ok: true }),
  remoteConnGone: () => undefined,
  remoteControlOn: () => false,
  remoteHeard: () => undefined,
  remoteWire: () => null
}))

import { aadFor, deriveKeys, Opener, Sealer } from './crypto'
import { RelayClient } from './relay-client'
import { ClientConn, replayDelay } from './session'

const M = 'ab'.repeat(32)
const keys = deriveKeys(Buffer.alloc(32, 7), M)
h.keys = keys

const phone = {
  sealer: new Sealer(keys.p2m, aadFor(M, 'p2m')),
  opener: new Opener(keys.m2p, aadFor(M, 'm2p')),
  got: [] as ServerFrame[]
}
let lost = 0
let mac: WebSocket
const say = (frame: unknown): void =>
  mac.send(JSON.stringify({ t: 'msg', c: 'c1', d: phone.sealer.seal(JSON.stringify(frame)) }))

let wss: WebSocketServer
const relay = new RelayClient()
let conn: ClientConn

beforeAll(async () => {
  wss = new WebSocketServer({ port: 0 })
  wss.on('connection', (ws) => {
    mac = ws
    let [msgs, bytes, at] = [200, 2_000_000, Date.now()]
    ws.send('{"t":"challenge","nonce":"AAAA"}')
    ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()) as { t: string; d?: string }
      if (f.t === 'auth') return ws.send('{"t":"ok"}')
      const s = (Date.now() - at) / 1000
      at = Date.now()
      msgs = Math.min(200, msgs + s * 100)
      bytes = Math.min(2_000_000, bytes + s * 2_000_000)
      const size = (raw as Buffer).length
      if (msgs < 1 || bytes < size) return void lost++
      msgs -= 1
      bytes -= size
      if (f.t === 'ping') return ws.send('{"t":"pong"}')
      if (f.t === 'msg') phone.got.push(JSON.parse(phone.opener.open(f.d!)!) as ServerFrame)
    })
  })
  await new Promise((r) => wss.once('listening', r))
  relay.on('msg', ({ data }: { data: string }) => void conn.receive(data))
  relay.start(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`)
  await vi.waitFor(() => expect(relay.state).toBe('connected'))
  conn = new ClientConn(
    'c1',
    relay,
    () => undefined,
    () => undefined
  )
  say({ t: 'hello', v: 1, device: 'iphone', token: 't', app: 'ios/1', caps: [] })
  await vi.waitFor(() => expect(phone.got.some((f) => f.t === 'welcome')).toBe(true))
})
afterAll(() => {
  relay.stop()
  wss.close()
})

const event = (seq: number): WireEvent =>
  ({
    chatId: 'c',
    seq,
    ts: 1,
    data: { kind: 'assistant', id: `m${seq}`, text: 'x'.repeat(3000) }
  }) as WireEvent

it('a catch-up of 600 events arrives whole and in order, and an answer is not stuck behind it', async () => {
  h.log = Array.from({ length: 600 }, (_, i) => event(i + 1))
  say({ t: 'subscribe', chatId: 'c', afterSeq: 0 })
  await new Promise((r) => setTimeout(r, 2000))
  // The chat goes on meanwhile: index.ts holds live events back while a chat is caught up.
  if (conn.replaying('c')) h.log.push(event(601))
  const asked = Date.now()
  say({ t: 'req', id: 'r1', method: 'chat.list', params: {} })
  let answered = 0
  // Until nothing has come for a second.
  for (let n = -1, quiet = 0; quiet < 10; quiet = phone.got.length === n ? quiet + 1 : 0) {
    n = phone.got.length
    await new Promise((r) => setTimeout(r, 100))
    if (!answered && phone.got.some((f) => f.t === 'res')) answered = Date.now() - asked
  }
  const seqs = phone.got.flatMap((f) => (f.t === 'event' ? [f.event.seq] : []))
  expect({ arrived: seqs.length, thrownAway: lost }).toEqual({ arrived: 601, thrownAway: 0 })
  expect(seqs).toEqual(Array.from({ length: 601 }, (_, i) => i + 1))
  expect(phone.got.at(-1)?.t).toBe('draft')
  expect(answered).toBeGreaterThan(0)
  expect(answered).toBeLessThan(1000)
}, 20_000)

it('a chat emptied while it is caught up: what was read of it is not sent after the reset', async () => {
  phone.got.length = 0
  h.log = Array.from({ length: 300 }, (_, i) => event(i + 1))
  say({ t: 'subscribe', chatId: 'c', afterSeq: 0 })
  await vi.waitFor(() => expect(phone.got.length).toBeGreaterThan(20), 3000)
  h.log = [event(1), event(2)]
  conn.send({ t: 'reset', chatId: 'c' })
  await vi.waitFor(() => expect(phone.got.at(-1)?.t).toBe('draft'), { timeout: 5000, interval: 50 })
  const after = phone.got.slice(phone.got.findIndex((f) => f.t === 'reset') + 1)
  expect(after.flatMap((f) => (f.t === 'event' ? [f.event.seq] : []))).toEqual([1, 2])
}, 15_000)

it('a phone sent away hears its goodbye; one that was removed hears nothing that still waited', async () => {
  h.log = Array.from({ length: 400 }, (_, i) => event(i + 1))
  const goodbye = async (flush: boolean): Promise<boolean> => {
    phone.got.length = 0
    conn = new ClientConn(
      'c1',
      relay,
      () => undefined,
      () => undefined
    )
    // A new connection of the Mac's has its own counter: the phone starts a new one too.
    phone.sealer = new Sealer(keys.p2m, aadFor(M, 'p2m'))
    phone.opener = new Opener(keys.m2p, aadFor(M, 'm2p'))
    say({ t: 'hello', v: 1, device: 'iphone', token: 't', app: 'ios/1', caps: [] })
    say({ t: 'subscribe', chatId: 'c', afterSeq: 0 })
    await vi.waitFor(() => expect(relay.queued).toBeGreaterThan(10), 5000)
    conn.send({ t: 'bye', reason: 'unauthorized' })
    conn.close(flush)
    await vi.waitFor(() => expect(relay.queued).toBe(0), 5000)
    await new Promise((r) => setTimeout(r, 100))
    return phone.got.some((f) => f.t === 'bye')
  }
  expect(await goodbye(true)).toBe(true)
  expect(await goodbye(false)).toBe(false)
}, 20_000)

/** A fresh connection on both ends, welcomed, once what the relay allows has come back. */
async function again(): Promise<void> {
  conn.close()
  await new Promise((r) => setTimeout(r, 1500))
  phone.got.length = 0
  lost = 0
  conn = new ClientConn(
    'c1',
    relay,
    () => undefined,
    () => undefined
  )
  phone.sealer = new Sealer(keys.p2m, aadFor(M, 'p2m'))
  phone.opener = new Opener(keys.m2p, aadFor(M, 'm2p'))
  say({ t: 'hello', v: 1, device: 'iphone', token: 't', app: 'ios/1', caps: [] })
  await vi.waitFor(() => expect(phone.got.some((f) => f.t === 'welcome')).toBe(true))
}
const textOf = (chatId: string, from = 0, to?: number): string =>
  phone.got
    .slice(from, to)
    .flatMap((f) => (f.t === 'delta' && f.chatId === chatId ? [f.text] : []))
    .join('')

it('a catch-up completes while text streams, here and in another chat, and no letter is lost', async () => {
  await again()
  h.log = Array.from({ length: 400 }, (_, i) => event(i + 1))
  let n = 0
  const said = { c: '', other: '' }
  const stream = setInterval(() => {
    for (let i = 0; i < 3; i++)
      for (const chatId of ['c', 'other'] as const) {
        const text = `${n++} `
        said[chatId] += text
        conn.send({ t: 'delta', chatId, text })
      }
  }, 50) // 120 pieces a second
  await new Promise((r) => setTimeout(r, 500))
  say({ t: 'subscribe', chatId: 'c', afterSeq: 0 })
  await vi.waitFor(() => expect(phone.got.some((f) => f.t === 'draft')).toBe(true), {
    timeout: 9000,
    interval: 50
  })
  // The other chat went on arriving meanwhile, several times a second.
  expect(phone.got.filter((f) => f.t === 'delta' && f.chatId === 'other').length).toBeGreaterThan(
    20
  )
  clearInterval(stream)
  await new Promise((r) => setTimeout(r, 500))
  expect(phone.got.filter((f) => f.t === 'event')).toHaveLength(400)
  expect(lost).toBe(0)
  expect(textOf('other')).toBe(said.other)
  // The caught-up chat's text came after its older messages, which would have wiped it. What was on its
  // way while the phone asked came before the first of them: counted up to there, not up to the asking.
  const first = phone.got.findIndex((f) => f.t === 'event')
  const last = phone.got.findLastIndex((f) => f.t === 'event')
  expect(textOf('c', 0, first) + textOf('c', last)).toBe(said.c)
}, 20_000)

it('text goes out before the event that follows it, and the first of it at once', async () => {
  await again()
  const t0 = Date.now()
  conn.send({ t: 'delta', chatId: 'live', text: 'Hel' })
  await vi.waitFor(() => expect(textOf('live')).toBe('Hel'), { interval: 2 })
  expect(Date.now() - t0).toBeLessThan(80)
  conn.send({ t: 'delta', chatId: 'live', text: 'lo ' })
  conn.send({ t: 'delta', chatId: 'live', text: 'there' })
  conn.send({ t: 'event', event: { ...event(1), chatId: 'live' } })
  await new Promise((r) => setTimeout(r, 300))
  expect(
    phone.got.filter((f) => f.t !== 'welcome').map((f) => (f.t === 'delta' ? f.text : f.t))
  ).toEqual(['Hel', 'lo there', 'event'])
})

it('a message finished during the catch-up is not followed by the text it was typed from', async () => {
  await again()
  h.log = Array.from({ length: 300 }, (_, i) => event(i + 1))
  say({ t: 'subscribe', chatId: 'c', afterSeq: 0 })
  await vi.waitFor(() => expect(conn.replaying('c')).toBe(true))
  conn.send({ t: 'delta', chatId: 'c', text: 'half a mess' })
  // As index.ts does with an event of a chat still being caught up.
  h.log.push(event(301))
  conn.heldBack(event(301))
  conn.send({ t: 'delta', chatId: 'c', text: 'the next one' })
  await vi.waitFor(() => expect(phone.got.some((f) => f.t === 'draft')).toBe(true), 8000)
  await new Promise((r) => setTimeout(r, 300))
  expect(phone.got.filter((f) => f.t === 'event')).toHaveLength(301)
  expect(textOf('c')).toBe('the next one')
}, 15_000)

it('a phone that keeps asking for one catch-up is answered less and less often', async () => {
  expect([1, 3, 4, 5, 8, 9, 300].map(replayDelay)).toEqual([
    0, 0, 1000, 2000, 15_000, 15_000, 15_000
  ])
  await again()
  h.log = [event(1)]
  h.reads = 0
  for (let i = 0; i < 100; i++) say({ t: 'subscribe', chatId: 'asked', afterSeq: 0 })
  await new Promise((r) => setTimeout(r, 1500))
  // Each answer reads the log: the first three, then none for a while.
  expect(h.reads).toBe(3)
})
