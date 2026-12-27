import { connect, type Socket } from 'net'
import { aadFor, Opener, Sealer } from './crypto'
import { deriveDirectSecrets, oneTimeKey, phoneFinish, phoneHello } from './direct-crypto'
import type { ServerFrame } from '../../shared/companion-protocol'

/** A phone on the same Wi-Fi, as far as the Mac can tell (tests and scripts/phone-link-bench). */
export class DirectPhone {
  socket!: Socket
  /** Every byte heard, and every byte said. */
  raw = Buffer.alloc(0)
  wrote: Buffer[] = []
  inbox: ServerFrame[] = []
  sealer: Sealer | null = null
  private opener: Opener | null = null
  private buf = Buffer.alloc(0)
  private waiters: ((f: ServerFrame) => void)[] = []
  private own = oneTimeKey()
  private end!: () => void
  readonly closed = new Promise<void>((r) => (this.end = r))

  constructor(
    private secret: Buffer,
    private machineId: string,
    private port: number,
    private host = '127.0.0.1',
    private now = () => Date.now()
  ) {}

  /** Connect and shake hands; false when the Mac hung up instead. */
  async connect(): Promise<boolean> {
    const secrets = deriveDirectSecrets(this.secret, this.machineId)
    return new Promise((done) => {
      this.socket = connect(this.port, this.host)
      this.socket.setNoDelay(true)
      this.socket.on('error', () => undefined)
      this.socket.on('close', () => {
        this.end()
        done(false)
      })
      this.socket.on('connect', () => 
        this.write(phoneHello(secrets, this.machineId, this.own, this.now()))
      )
      this.socket.on('data', (d) => {
        this.raw = Buffer.concat([this.raw, d])
        this.buf = Buffer.concat([this.buf, d])
        if (!this.opener) {
          if (this.buf.length < 64) return
          const keys = phoneFinish(secrets, this.machineId, this.own, this.buf.subarray(0, 64))
          this.buf = this.buf.subarray(64)
          if (!keys) return void this.socket.destroy()
          this.sealer = new Sealer(keys.p2m, aadFor(this.machineId, 'p2m'))
          this.opener = new Opener(keys.m2p, aadFor(this.machineId, 'm2p'), true)
          done(true)
        }
        while (this.buf.length >= 4) {
          const n = this.buf.readUInt32BE(0)
          if (this.buf.length < 4 + n) return
          const plain = this.opener.open(this.buf.toString('latin1', 4, 4 + n))
          this.buf = this.buf.subarray(4 + n)
          if (plain === null) throw new Error('phone could not decrypt a frame')
          const frame = JSON.parse(plain) as ServerFrame
          const w = this.waiters.shift()
          if (w) w(frame)
          else this.inbox.push(frame)
        }
      })
    })
  }

  write(b: Buffer): void {
    this.wrote.push(b)
    this.socket.write(b)
  }

  static framed(sealed: string): Buffer {
    const head = Buffer.alloc(4)
    head.writeUInt32BE(sealed.length)
    return Buffer.concat([head, Buffer.from(sealed, 'latin1')])
  }

  send(frame: unknown): void {
    this.write(DirectPhone.framed(this.sealer!.seal(JSON.stringify(frame))))
  }

  next(): Promise<ServerFrame> {
    const f = this.inbox.shift()
    return f ? Promise.resolve(f) : new Promise((r) => this.waiters.push(r))
  }

  async until(pred: (f: ServerFrame) => boolean): Promise<ServerFrame> {
    for (;;) {
      const f = await this.next()
      if (pred(f)) return f
    }
  }

  /** Play recorded bytes at the Mac, the first message alone as a phone would; what it said back. */
  static replay(port: number, chunks: Buffer[], host = '127.0.0.1'): Promise<Buffer> {
    return new Promise((done) => {
      let heard = Buffer.alloc(0)
      const s = connect(port, host)
      s.on('error', () => undefined)
      s.on('close', () => done(heard))
      s.on('connect', () => s.write(chunks[0]))
      s.on('data', (d) => {
        if (!heard.length) for (const c of chunks.slice(1)) s.write(c)
        heard = Buffer.concat([heard, d])
      })
    })
  }
}
