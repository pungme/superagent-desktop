/**
 * Sends to the relay no faster than it takes.
 *
 * The relay allows one Mac and all its phones together 100 messages a second (200 at once) and
 * 2 MB a second, and the relays out there throw away what is over that without telling either
 * end. A chat's catch-up is hundreds of events written in one go: 1,200 sent, 200 arrived. So
 * what does not fit now waits here, in order, and part of the allowance is left to the phones.
 *
 * Counting what leaves is not enough: after a network stall everything written meanwhile reaches
 * the relay in one burst. So only so much may be on its way at once; the relay's answer to a ping
 * says that what was written before it has arrived.
 */
export const PACE = {
  /** The relay: 100 a second, 200 at once. burst + inFlight stays under that 200. */
  framesPerSecond: 80,
  frameBurst: 100,
  framesInFlight: 60,
  /** The relay: 2 MB a second, 2 MB at once. burst + in flight stays under that 2 MB. */
  bytesPerSecond: 1_600_000,
  byteBurst: 1_000_000,
  bytesInFlight: 800_000,
  /** Ask the relay where it is after this many frames, so a long run never waits for the answer. */
  pingEvery: 30,
  /** No answer to a ping in this long: it may have been thrown away itself, so ask again. */
  pingAgainMs: 3000,
  /**
   * A ping this old was thrown away: answers come in order, and a link that says nothing for a
   * minute is dropped (relay-client.ts). Never sooner: the answers of a long stall still come, and
   * would be taken for those of newer pings, letting more out than the relay takes.
   */
  pingLostMs: 90_000
}

/** One frame over this never fits the relay's allowance. */
export const RELAY_MAX_FRAME = 2_000_000

const PING = '{"t":"ping"}'

interface Item {
  text: string
  bytes: number
  /** The phone it is for; null for the relay itself. */
  conn: string | null
}

export class RelayPacer {
  private queue: Item[] = []
  /** Push requests: a few small frames, in no order with any phone's, so they go first. */
  private urgent: Item[] = []
  private queuedBytes_ = 0
  private frames = PACE.frameBurst
  private bytes = PACE.byteBurst
  private refilled: number
  private timer: ReturnType<typeof setTimeout> | null = null
  /** Written so far, and how much of that the relay is known to have. */
  private sentFrames = 0
  private sentBytes = 0
  private ackFrames = 0
  private ackBytes = 0
  /** What had been written at each ping not answered yet, oldest first. */
  private pings: { frames: number; bytes: number; at: number }[] = []
  private pingedAt = 0

  constructor(
    private write: (text: string) => void,
    private now: () => number = Date.now
  ) {
    this.refilled = now()
  }

  get queued(): number {
    return this.queue.length + this.urgent.length
  }
  get queuedBytes(): number {
    return this.queuedBytes_
  }

  send(conn: string | null, text: string, urgent = false): void {
    const item = { text, bytes: Buffer.byteLength(text), conn }
    ;(urgent ? this.urgent : this.queue).push(item)
    this.queuedBytes_ += item.bytes
    this.pump()
  }

  /** Forget what still waits for this phone: it left, or may hear no more. */
  drop(conn: string): void {
    this.queue = this.queue.filter((i) => {
      if (i.conn !== conn) return true
      this.queuedBytes_ -= i.bytes
      return false
    })
  }

  /** The link's keepalive, which also says how far the relay is. Never waits. */
  ping(): void {
    this.refill()
    this.frames -= 1
    this.bytes -= PING.length
    this.sentFrames += 1
    this.sentBytes += PING.length
    this.pingedAt = this.now()
    this.pings.push({ frames: this.sentFrames, bytes: this.sentBytes, at: this.pingedAt })
    this.write(PING)
  }

  /** The relay answered a ping. */
  pong(): void {
    const p = this.pings.shift()
    if (!p) return
    this.ackFrames = p.frames
    this.ackBytes = p.bytes
    this.pump()
  }

  /** The link is gone, and what waited with it. What was spent stays spent: the relay remembers too. */
  reset(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.queue = []
    this.urgent = []
    this.queuedBytes_ = 0
    this.pings = []
    this.ackFrames = this.sentFrames
    this.ackBytes = this.sentBytes
  }

  private refill(): void {
    const now = this.now()
    const s = Math.max(0, now - this.refilled) / 1000
    this.refilled = now
    this.frames = Math.min(PACE.frameBurst, this.frames + s * PACE.framesPerSecond)
    this.bytes = Math.min(PACE.byteBurst, this.bytes + s * PACE.bytesPerSecond)
  }

  private pump(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.refill()
    for (;;) {
      const from = this.urgent.length ? this.urgent : this.queue
      const next = from[0]
      if (!next) return
      const wait = this.waitFor(next.bytes)
      if (wait > 0) {
        this.timer = setTimeout(() => this.pump(), wait)
        return
      }
      from.shift()
      this.queuedBytes_ -= next.bytes
      this.frames -= 1
      this.bytes -= next.bytes
      this.sentFrames += 1
      this.sentBytes += next.bytes
      this.write(next.text)
      if (this.sentFrames - this.askedFrames >= PACE.pingEvery) this.ping()
    }
  }

  private get askedFrames(): number {
    return this.pings.length ? this.pings[this.pings.length - 1].frames : this.ackFrames
  }

  /** Milliseconds until a frame of this size may go; 0 for now. */
  private waitFor(size: number): number {
    const flying = this.sentBytes - this.ackBytes
    const tooMuch =
      this.sentFrames - this.ackFrames >= PACE.framesInFlight ||
      // A frame bigger than the whole allowance goes alone.
      (flying > 0 && flying + size > PACE.bytesInFlight)
    if (tooMuch) {
      const now = this.now()
      while (this.pings.length && now - this.pings[0].at > PACE.pingLostMs) this.pings.shift()
      if (this.askedFrames < this.sentFrames || now - this.pingedAt >= PACE.pingAgainMs) this.ping()
      return Math.max(1, PACE.pingAgainMs - (this.now() - this.pingedAt))
    }
    const need = Math.min(size, PACE.byteBurst)
    const forFrames = (1 - this.frames) / PACE.framesPerSecond
    const forBytes = (need - this.bytes) / PACE.bytesPerSecond
    return Math.max(0, Math.ceil(Math.max(forFrames, forBytes) * 1000))
  }
}
