import { EventEmitter } from 'events'
import { createServer, type Server, type Socket } from 'net'
import { networkInterfaces } from 'os'
import { aadFor, Opener, type DeviceKeys } from './crypto'
import {
  DIRECT_VERSION,
  HANDSHAKE_BYTES,
  UsedHellos,
  macAnswer,
  whoSaidHello,
  type DirectSecrets
} from './direct-crypto'
import type { PhoneLink } from './phone-link'

/**
 * The Mac's end of the direct link: a phone on the same Wi-Fi connects here instead of meeting us
 * at the relay. Plain TCP carrying a 64-byte handshake each way (direct-crypto.ts), then frames of
 * a 4-byte big-endian length and the same sealed text the relay carries.
 *
 * Nothing is announced: no Bonjour, no name. A phone learns the address from us, over the link it
 * already has (`direct` frame). To anybody else on the network this is an open port that hangs up:
 * a caller who does not hold a paired phone's secret is closed without a byte, and so is one who
 * plays back a phone's recorded first message (good once, for minutes; see UsedHellos for the one
 * exception, after an app restart). The rest of the app hears of a connection only once a sealed
 * frame has opened, so a caller who cannot make one costs no log line and no work out there.
 *
 * Only private IPv4 addresses of real network ports (en*) are listened on, never a VPN, a virtual
 * machine's bridge or a public address, and only callers of that same subnet are heard.
 *
 *  'open'  { conn, deviceId, keys, next, link }   a paired phone is there; its first frame follows
 *  'msg'   { conn, data }                         a sealed frame from it
 *  'close' { conn }                               it went away
 */

export interface LanAddress {
  address: string
  netmask: string
}

export interface KnownPhone {
  id: string
  secrets: DirectSecrets
  /** These are of the secret this phone was offered as its next one (devices.ts, rotation). */
  next?: true
}

/** From the first byte to a `hello` that opened: longer, and the caller is let go. */
export const HELLO_WITHIN_MS = 3000
/** Callers that have not said a good `hello` yet, in all and from one address. */
export const MAX_WAITING = 16
export const MAX_WAITING_PER_ADDRESS = 4
/** A frame before the good `hello`, and after it (the relay's own ceiling, plus room). */
export const MAX_FIRST_FRAME = 4096
export const MAX_FRAME = 2 * 1024 * 1024
/** A phone pings every 10 s on this link; this long without a byte and it is gone. */
export const SILENT_MS = 45_000
/** As on the relay socket: this much unsent and the phone is not reading. */
const MAX_BUFFERED = 64 * 1024 * 1024
const LOOK_EVERY_MS = 10_000

const bits = (ip: string): number =>
  ip.split('.').reduce((n, part) => ((n << 8) | (Number(part) & 255)) >>> 0, 0)

export function privateIPv4(ip: string): boolean {
  const n = bits(ip)
  return n >>> 24 === 10 || n >>> 20 === 0xac1 || n >>> 16 === 0xc0a8
}

export function sameSubnet(a: string, b: string, netmask: string): boolean {
  const m = bits(netmask)
  return m !== 0 && (bits(a) & m) === (bits(b) & m)
}

let lanForTests: LanAddress[] | null = null
export function _setLanForTests(list: LanAddress[] | null): void {
  lanForTests = list
}

/** This Mac's own addresses on a local network. */
export function lanAddresses(all?: ReturnType<typeof networkInterfaces>): LanAddress[] {
  if (!all && lanForTests) return lanForTests
  const out: LanAddress[] = []
  for (const [name, list] of Object.entries(all ?? networkInterfaces())) {
    if (!/^en\d+$/.test(name)) continue
    for (const a of list ?? [])
      if (a.family === 'IPv4' && !a.internal && privateIPv4(a.address))
        out.push({ address: a.address, netmask: a.netmask })
  }
  return out
}

interface Conn {
  id: string
  socket: Socket
  from: string
  buf: Buffer
  /** Whose handshake it was; frames follow. */
  met: { phone: KnownPhone; keys: DeviceKeys } | null
  /** A sealed frame opened: 'open' was emitted. */
  announced: boolean
  /** Its `hello` opened and was right. */
  trusted: boolean
  heardAt: number
  deadline: ReturnType<typeof setTimeout>
}

export interface DirectOffer {
  v: number
  port: number
  hosts: string[]
}

export class DirectServer extends EventEmitter {
  private servers = new Map<string, { server: Server; at: LanAddress }>()
  /** Outlives stop(): switching the link off and on makes no recording good again. */
  private used = new UsedHellos()
  private conns = new Map<Socket, Conn>()
  private running = false
  private port = 0
  private n = 0
  private timer: ReturnType<typeof setInterval> | null = null
  private busy: Promise<void> = Promise.resolve()

  constructor(
    private d: {
      machineId: () => string
      phones: () => KnownPhone[]
      addresses?: () => LanAddress[]
      /** The port used last time, so an address a phone kept still works after a restart. */
      savedPort?: () => number
      savePort?: (port: number) => void
      /** The addresses changed: tell the phones. */
      changed?: () => void
      now?: () => number
    }
  ) {
    super()
  }

  /** Where a phone finds this Mac, or null while nothing listens. */
  get offer(): DirectOffer | null {
    return this.running && this.servers.size
      ? { v: DIRECT_VERSION, port: this.port, hosts: [...this.servers.keys()].sort() }
      : null
  }

  start(): Promise<void> {
    if (!this.running) {
      this.running = true
      this.port = this.d.savedPort?.() ?? 0
      this.timer = setInterval(() => {
        void this.refresh()
        const now = Date.now()
        for (const c of this.conns.values()) if (now - c.heardAt > SILENT_MS) c.socket.destroy()
      }, LOOK_EVERY_MS)
      this.timer.unref?.()
    }
    return this.refresh()
  }

  /** Stop listening and let every phone go, at once. */
  stop(): void {
    this.running = false
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    for (const s of this.servers.values()) s.server.close()
    this.servers.clear()
    for (const c of [...this.conns.values()]) c.socket.destroy()
  }

  /** A phone was removed: let go whoever shook hands as it and has not said hello yet. */
  recheck(): void {
    for (const c of [...this.conns.values()])
      if (c.met && !c.announced && !this.stillKnown(c.met.phone)) c.socket.destroy()
  }

  /** The phone as it is listed now, if it is, and with the secret it shook hands with. */
  private stillKnown(p: KnownPhone): KnownPhone | undefined {
    return this.d
      .phones()
      .find((k) => k.id === p.id && k.secrets.psk.equals(p.secrets.psk))
  }

  /** Listen on the addresses this Mac has now (Wi-Fi changed, a cable went in). One at a time. */
  refresh(): Promise<void> {
    this.busy = this.busy.then(() => this.look()).catch(() => undefined)
    return this.busy
  }

  private async look(): Promise<void> {
    if (!this.running) return
    const want = new Map((this.d.addresses ?? lanAddresses)().map((a) => [a.address, a]))
    let moved = false
    for (const [address, { server, at }] of this.servers) {
      const now = want.get(address)
      // The same address on another network: who is on it is judged by the mask of now.
      if (now) at.netmask = now.netmask
      else {
        server.close()
        this.servers.delete(address)
        moved = true
      }
    }
    for (const found of want.values()) {
      const a = { ...found }
      if (this.servers.has(a.address)) continue
      let server = await this.listen(a, this.port)
      // The port of last time is somebody else's now: any other, unless an address already uses it.
      if (!server && this.port && !this.servers.size) server = await this.listen(a, 0)
      if (!server) continue
      if (!this.running) return void server.close()
      const port = (server.address() as { port: number }).port
      if (port !== this.port) {
        this.port = port
        this.d.savePort?.(port)
      }
      this.servers.set(a.address, { server, at: a })
      moved = true
    }
    if (moved) this.d.changed?.()
  }

  private listen(a: LanAddress, port: number): Promise<Server | null> {
    return new Promise((done) => {
      const server = createServer((socket) => this.accept(socket, a))
      server.once('error', () => done(null))
      server.listen({ host: a.address, port }, () => {
        server.on('error', () => undefined)
        done(server)
      })
    })
  }

  private accept(socket: Socket, at: LanAddress): void {
    socket.on('error', () => undefined)
    const from = socket.remoteAddress ?? ''
    const waiting = [...this.conns.values()].filter((c) => !c.trusted)
    if (
      !this.running ||
      !sameSubnet(from, at.address, at.netmask) ||
      waiting.length >= MAX_WAITING ||
      waiting.filter((c) => c.from === from).length >= MAX_WAITING_PER_ADDRESS
    )
      return void socket.destroy()
    socket.setNoDelay(true)
    const c: Conn = {
      id: `direct-${++this.n}`,
      socket,
      from,
      buf: Buffer.alloc(0),
      met: null,
      announced: false,
      trusted: false,
      heardAt: Date.now(),
      deadline: setTimeout(() => socket.destroy(), HELLO_WITHIN_MS)
    }
    this.conns.set(socket, c)
    socket.on('data', (d: Buffer) => {
      c.heardAt = Date.now()
      c.buf = c.buf.length ? Buffer.concat([c.buf, d]) : d
      try {
        this.read(c)
      } catch {
        // The keychain, a bad key: nothing this caller needs to hear about.
        socket.destroy()
      }
    })
    socket.on('close', () => {
      clearTimeout(c.deadline)
      this.conns.delete(socket)
      if (c.announced) this.emit('close', { conn: c.id })
    })
  }

  private read(c: Conn): void {
    if (!c.met) {
      if (c.buf.length < HANDSHAKE_BYTES) return
      const hello = c.buf.subarray(0, HANDSHAKE_BYTES)
      // The phone waits for our answer before it says more: anything extra is not a phone.
      const now = this.d.now?.() ?? Date.now()
      const who =
        c.buf.length === HANDSHAKE_BYTES
          ? whoSaidHello(hello, this.d.machineId(), this.d.phones(), now)
          : null
      if (!who || !this.used.take(hello, who.step, now)) return void c.socket.destroy()
      const phone = who.phone
      const { msg, keys } = macAnswer(phone.secrets, this.d.machineId(), hello)
      c.buf = Buffer.alloc(0)
      c.met = { phone, keys }
      c.socket.write(msg)
      return
    }
    while (c.buf.length >= 4 && !c.socket.destroyed && !c.socket.writableEnded) {
      const size = c.buf.readUInt32BE(0)
      if (size === 0 || size > (c.trusted ? MAX_FRAME : MAX_FIRST_FRAME))
        return void c.socket.destroy()
      if (c.buf.length < 4 + size) return
      const data = c.buf.toString('latin1', 4, 4 + size)
      c.buf = c.buf.subarray(4 + size)
      if (!c.announced) {
        const phone = this.stillKnown(c.met.phone)
        const aad = aadFor(this.d.machineId(), 'p2m')
        if (!phone || new Opener(c.met.keys.p2m, aad, true).open(data) === null)
          return void c.socket.destroy()
        c.announced = true
        this.emit('open', {
          conn: c.id,
          deviceId: phone.id,
          keys: c.met.keys,
          next: phone.next === true,
          link: this.linkOf(c)
        })
      }
      this.emit('msg', { conn: c.id, data })
    }
  }

  private linkOf(c: Conn): PhoneLink {
    return {
      send: (_conn, data) => {
        if (c.socket.destroyed || c.socket.writableEnded) return
        if (c.socket.writableLength > MAX_BUFFERED) return void c.socket.destroy()
        const head = Buffer.alloc(4)
        head.writeUInt32BE(data.length)
        c.socket.cork()
        c.socket.write(head)
        c.socket.write(data, 'latin1')
        c.socket.uncork()
      },
      // `flush`: a last word (`bye`) is on its way. Otherwise what is unsent is dropped with the
      // socket: a phone just revoked gets nothing more.
      closeConn: (_conn, flush) => {
        if (!flush) return void c.socket.destroy()
        c.socket.end()
        setTimeout(() => c.socket.destroy(), 1000).unref()
      },
      get bufferedAmount() {
        return c.socket.writableLength
      },
      // Nothing is paced here: only the relay throws away what comes too fast.
      get queued() {
        return 0
      },
      trust: () => {
        c.trusted = true
        clearTimeout(c.deadline)
      }
    }
  }
}
export type DirectOpen = {
  conn: string
  deviceId: string
  keys: DeviceKeys
  next: boolean
  link: PhoneLink
}
