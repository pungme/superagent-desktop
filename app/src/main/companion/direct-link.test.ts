import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHmac, createPrivateKey, createPublicKey } from 'crypto'
import { connect } from 'net'
import { readFileSync } from 'fs'
import { join } from 'path'
import { aadFor, Opener, Sealer } from './crypto'
import {
  deriveDirectSecrets,
  macAnswer,
  oneTimeKey,
  phoneFinish,
  phoneHello,
  STEP_SECONDS,
  stepAt,
  UsedHellos,
  whoSaidHello,
  type OneTimeKey
} from './direct-crypto'
import {
  DirectServer,
  HELLO_WITHIN_MS,
  MAX_WAITING_PER_ADDRESS,
  lanAddresses,
  privateIPv4,
  sameSubnet,
  type DirectOpen,
  type KnownPhone,
  type LanAddress
} from './direct-server'
import { DirectPhone } from './direct-phone.testkit'

const machineId = 'ab'.repeat(32)
const secret = Buffer.alloc(32, 7)
const secrets = deriveDirectSecrets(secret, machineId)

describe('the handshake', () => {
  it('gives both ends the same keys, new ones every time', () => {
    const run = (): Buffer => {
      const own = oneTimeKey()
      const hello = phoneHello(secrets, machineId, own)
      const mac = macAnswer(secrets, machineId, hello)
      const phone = phoneFinish(secrets, machineId, own, mac.msg)!
      expect(phone.m2p.equals(mac.keys.m2p)).toBe(true)
      expect(phone.p2m.equals(mac.keys.p2m)).toBe(true)
      expect(phone.m2p.equals(phone.p2m)).toBe(false)
      return phone.m2p
    }
    expect(run().equals(run())).toBe(false)
  })

  it('a Mac without the secret cannot answer, and an answer to another hello does not fit', () => {
    const own = oneTimeKey()
    const hello = phoneHello(secrets, machineId, own)
    const wrong = deriveDirectSecrets(Buffer.alloc(32, 8), machineId)
    expect(phoneFinish(secrets, machineId, own, macAnswer(wrong, machineId, hello).msg)).toBeNull()
    const recorded = macAnswer(secrets, machineId, phoneHello(secrets, machineId)).msg
    expect(phoneFinish(secrets, machineId, own, recorded)).toBeNull()
    // Nor does the phone's own message sent back to it.
    expect(phoneFinish(secrets, machineId, own, hello)).toBeNull()
  })

  it('knows which phone, and nobody else: a wrong key, another Mac, another version', () => {
    const phones = [
      { id: 'a', secrets: deriveDirectSecrets(Buffer.alloc(32, 1), machineId) },
      { id: 'b', secrets }
    ]
    expect(whoSaidHello(phoneHello(secrets, machineId), machineId, phones)?.phone.id).toBe('b')
    const stranger = deriveDirectSecrets(Buffer.alloc(32, 9), machineId)
    expect(whoSaidHello(phoneHello(stranger, machineId), machineId, phones)).toBeNull()
    expect(whoSaidHello(phoneHello(secrets, 'cd'.repeat(32)), machineId, phones)).toBeNull()
    const e = oneTimeKey().publicKey
    const v2 = createHmac('sha256', secrets.helloKey)
      .update('sa-direct-2 phone')
      .update(machineId)
      .update(e)
      .digest()
    expect(whoSaidHello(Buffer.concat([e, v2]), machineId, phones)).toBeNull()
  })

  it('matches the vectors the iPhone app checks too', () => {
    const v = JSON.parse(
      readFileSync(join(__dirname, '../../shared/fixtures/companion/direct-vectors.json'), 'utf8')
    ) as Record<string, string>
    const key = (hex: string): OneTimeKey => {
      const privateKey = createPrivateKey({
        key: Buffer.concat([
          Buffer.from('302e020100300506032b656e04220420', 'hex'),
          Buffer.from(hex, 'hex')
        ]),
        format: 'der',
        type: 'pkcs8'
      })
      const der = createPublicKey(privateKey).export({ format: 'der', type: 'spki' }) as Buffer
      return { privateKey, publicKey: der.subarray(-32) }
    }
    const s = deriveDirectSecrets(Buffer.from(v.secretHex, 'hex'), v.machineId)
    const phone = key(v.phonePrivateHex)
    const hello = phoneHello(s, v.machineId, phone, Number(v.unixSeconds) * 1000)
    const mac = macAnswer(s, v.machineId, hello, key(v.macPrivateHex))
    expect({
      hello: hello.toString('hex'),
      answer: mac.msg.toString('hex'),
      m2p: mac.keys.m2p.toString('hex'),
      p2m: mac.keys.p2m.toString('hex')
    }).toEqual({ hello: v.helloHex, answer: v.answerHex, m2p: v.keyM2pHex, p2m: v.keyP2mHex })
    expect(phoneFinish(s, v.machineId, phone, mac.msg)).not.toBeNull()
  })

  it('a first message is good for a step of the clock each way, and once', () => {
    const phones = [{ id: 'b', secrets }]
    const t = 1_798_000_000_000
    const step = STEP_SECONDS * 1000
    const msg = phoneHello(secrets, machineId, oneTimeKey(), t)
    const who = (now: number): boolean => !!whoSaidHello(msg, machineId, phones, now)
    expect([t - step, t, t + step].map(who)).toEqual([true, true, true])
    expect([t - 2 * step, t + 2 * step].map(who)).toEqual([false, false])
    const used = new UsedHellos()
    const at = stepAt(t)
    expect(used.take(msg, at, t)).toBe(true)
    expect(used.take(msg, at, t + step)).toBe(false)
    // Long after, it has been let go of; the clock set back does not make it good again.
    expect(used.take(phoneHello(secrets, machineId), at + 5, t + 5 * step)).toBe(true)
    expect(used.take(msg, at, t)).toBe(false)
  })

  it('a frame taken out of the stream is noticed', () => {
    const { keys } = macAnswer(secrets, machineId, phoneHello(secrets, machineId))
    const s = new Sealer(keys.p2m, aadFor(machineId, 'p2m'))
    const o = new Opener(keys.p2m, aadFor(machineId, 'p2m'), true)
    const [one, , three] = [s.seal('1'), s.seal('2'), s.seal('3')]
    expect(o.open(one)).toBe('1')
    expect(o.open(three)).toBeNull()
  })
})

describe('where it listens', () => {
  it('private IPv4 of real ports only: no VPN, no virtual machine, no public address', () => {
    const a = (address: string, internal = false): never =>
      ({ address, netmask: '255.255.255.0', family: 'IPv4', internal }) as never
    expect(
      lanAddresses({
        lo0: [a('127.0.0.1', true)],
        en0: [a('192.168.1.20'), { address: 'fe80::1', family: 'IPv6', internal: false } as never],
        en7: [a('84.12.3.4')],
        utun4: [a('10.8.0.2')],
        bridge100: [a('192.168.64.1')]
      }).map((x) => x.address)
    ).toEqual(['192.168.1.20'])
    expect(['10.0.0.1', '172.16.0.1', '172.31.9.9', '192.168.0.1'].every(privateIPv4)).toBe(true)
    expect(['172.32.0.1', '100.64.0.1', '169.254.1.1', '8.8.8.8'].some(privateIPv4)).toBe(false)
    expect(sameSubnet('192.168.1.5', '192.168.1.20', '255.255.255.0')).toBe(true)
    expect(sameSubnet('192.168.2.5', '192.168.1.20', '255.255.255.0')).toBe(false)
  })
})

describe('the listener', () => {
  let server: DirectServer
  let lan: LanAddress[]
  let opens: DirectOpen[]
  let msgs: string[]
  let saved: number
  let changes: number
  let known: KnownPhone[]
  let closes: number
  beforeEach(async () => {
    lan = [{ address: '127.0.0.1', netmask: '255.0.0.0' }]
    opens = []
    msgs = []
    saved = 0
    changes = 0
    closes = 0
    known = [{ id: 'p', secrets }]
    server = new DirectServer({
      machineId: () => machineId,
      phones: () => known,
      addresses: () => lan,
      savedPort: () => saved,
      savePort: (p) => (saved = p),
      changed: () => changes++
    })
    server.on('open', (o) => opens.push(o))
    server.on('msg', (m) => msgs.push(m.data))
    server.on('close', () => closes++)
    await server.start()
  })
  afterEach(() => server.stop())
  /** Say these bytes; what came back before it was hung up, and after how long. */
  const say = (bytes: Buffer | null): Promise<{ heard: number; ms: number }> =>
    new Promise((done) => {
      const t = Date.now()
      let heard = 0
      const s = connect(server.offer!.port, '127.0.0.1')
      s.on('error', () => undefined)
      s.on('connect', () => bytes && s.write(bytes))
      s.on('data', (d) => (heard += d.length))
      s.on('close', () => done({ heard, ms: Date.now() - t }))
    })

  it('a stranger is hung up on without a byte, whatever it says', async () => {
    const wrong = phoneHello(deriveDirectSecrets(Buffer.alloc(32, 9), machineId), machineId)
    for (const bytes of [
      Buffer.from('GET / HTTP/1.1\r\nHost: 192.168.1.20\r\nConnection: keep-alive\r\n\r\n\r\n\r\n'),
      Buffer.alloc(64),
      wrong,
      Buffer.concat([phoneHello(secrets, machineId), Buffer.from('more')])
    ]) {
      const r = await say(bytes)
      expect(r.heard).toBe(0)
      expect(r.ms).toBeLessThan(1000)
    }
    expect(opens).toEqual([])
  })

  it('a silent caller, and one that never says a right hello, are let go in seconds', async () => {
    const [silent, half] = await Promise.all([say(null), say(phoneHello(secrets, machineId))])
    expect(silent.heard).toBe(0)
    expect(half.heard).toBe(64)
    for (const r of [silent, half]) expect(r.ms).toBeLessThan(HELLO_WITHIN_MS + 1000)
    // Nobody was told of either.
    expect([opens.length, closes]).toEqual([0, 0])
  }, 8000)

  it('one address cannot fill the waiting room, and the wrong subnet is not heard', async () => {
    const held = Array.from({ length: MAX_WAITING_PER_ADDRESS }, () =>
      connect(server.offer!.port, '127.0.0.1').on('error', () => undefined)
    )
    await new Promise((r) => setTimeout(r, 100))
    expect((await say(null)).ms).toBeLessThan(500)
    held.forEach((s) => s.destroy())
    server.stop()
    // Same address, but we are told our network is another: the caller is not on it.
    const far = new DirectServer({
      machineId: () => machineId,
      phones: () => [{ id: 'p', secrets }],
      addresses: () => [{ address: '127.0.0.1', netmask: '0.0.0.0' }]
    })
    await far.start()
    expect(await new DirectPhone(secret, machineId, far.offer!.port).connect()).toBe(false)
    far.stop()
  })

  it('an oversized first frame ends it; after a right hello big ones pass', async () => {
    const big = new DirectPhone(secret, machineId, server.offer!.port)
    expect(await big.connect()).toBe(true)
    big.write(DirectPhone.framed('x'.repeat(5000)))
    await big.closed
    expect(msgs).toEqual([])
    const ok = new DirectPhone(secret, machineId, server.offer!.port)
    await ok.connect()
    ok.send({ t: 'hello' })
    for (let i = 0; i < 100 && !opens.length; i++) await new Promise((r) => setTimeout(r, 10))
    opens[0].link.trust!()
    msgs = []
    ok.write(DirectPhone.framed('x'.repeat(900_000)))
    for (let i = 0; i < 100 && !msgs.length; i++) await new Promise((r) => setTimeout(r, 10))
    expect(msgs[0].length).toBe(900_000)
    ok.socket.destroy()
  })

  it('follows the network: another address, none at all, and the same port after a restart', async () => {
    const port = server.offer!.port
    expect(saved).toBe(port)
    lan = []
    await server.refresh()
    expect(server.offer).toBeNull()
    expect(changes).toBe(2)
    lan = [{ address: '127.0.0.1', netmask: '255.0.0.0' }]
    await server.refresh()
    expect(server.offer).toEqual({ v: 1, port, hosts: ['127.0.0.1'] })
  })

  it('a first message played back gets not a byte, nor does one from another time', async () => {
    const phone = new DirectPhone(secret, machineId, server.offer!.port)
    expect(await phone.connect()).toBe(true)
    phone.socket.destroy()
    for (let i = 0; i < 5; i++) {
      const r = await say(phone.wrote[0])
      expect(r.heard).toBe(0)
      expect(r.ms).toBeLessThan(1000)
    }
    // Nor after the switch went off and on.
    server.stop()
    await server.start()
    expect((await say(phone.wrote[0])).heard).toBe(0)
    for (const off of [-3, 3]) {
      const t = Date.now() + off * STEP_SECONDS * 1000
      expect((await say(phoneHello(secrets, machineId, oneTimeKey(), t))).heard).toBe(0)
    }
    expect(opens).toEqual([])
  })

  it('nobody is announced before a sealed frame opens', async () => {
    const phone = new DirectPhone(secret, machineId, server.offer!.port)
    expect(await phone.connect()).toBe(true)
    await new Promise((r) => setTimeout(r, 50))
    expect(opens).toEqual([])
    phone.write(DirectPhone.framed('x'.repeat(200)))
    await phone.closed
    expect([opens.length, msgs.length, closes]).toEqual([0, 0, 0])
    const real = new DirectPhone(secret, machineId, server.offer!.port)
    await real.connect()
    real.send({ t: 'hello' })
    for (let i = 0; i < 100 && !msgs.length; i++) await new Promise((r) => setTimeout(r, 10))
    expect([opens.length, msgs.length]).toEqual([1, 1])
    real.socket.destroy()
    for (let i = 0; i < 100 && !closes; i++) await new Promise((r) => setTimeout(r, 10))
    expect(closes).toBe(1)
  })

  it('a phone removed, or paired anew, between handshake and hello is let go unannounced', async () => {
    const other = deriveDirectSecrets(Buffer.alloc(32, 3), machineId)
    for (const now of [[], [{ id: 'p', secrets: other }]]) {
      known = [{ id: 'p', secrets }]
      const waits = new DirectPhone(secret, machineId, server.offer!.port)
      const speaks = new DirectPhone(secret, machineId, server.offer!.port)
      expect(await waits.connect()).toBe(true)
      expect(await speaks.connect()).toBe(true)
      known = now
      speaks.send({ t: 'hello' })
      await speaks.closed
      // One that says nothing goes when the removal is told, not at its three seconds.
      const t = Date.now()
      server.recheck()
      await waits.closed
      expect(Date.now() - t).toBeLessThan(500)
    }
    expect([opens.length, msgs.length, closes]).toEqual([0, 0, 0])
  })

  it('judges callers by the network it is on now, when only the mask changed', async () => {
    const port = server.offer!.port
    const phone = (): DirectPhone => new DirectPhone(secret, machineId, port)
    const before = phone()
    expect(await before.connect()).toBe(true)
    before.socket.destroy()
    // Another network that gave this Mac the same address: that caller is not on it.
    lan = [{ address: '127.0.0.1', netmask: '0.0.0.0' }]
    await server.refresh()
    expect(await phone().connect()).toBe(false)
    lan = [{ address: '127.0.0.1', netmask: '255.0.0.0' }]
    await server.refresh()
    const back = phone()
    expect(await back.connect()).toBe(true)
    back.socket.destroy()
    expect(server.offer!.port).toBe(port)
  })
})
