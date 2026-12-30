/**
 * Sends to the relay no faster than it takes.
 *
 * The relay allows one Mac and all its phones together 100 messages a second (200 at once) and
 * 2 MB a second, and the relays out there throw away what is over that without telling either
 * end. A chat's catch-up is hundreds of events written in one go: 1,200 sent, 200 arrived. So
 * what does not fit now waits here, in order, and part of the allowance is left to the phones.
 *
 * Counting what leaves is not enough: after a network stall everything written meanwhile reaches
 * the relay in one burst. So only so much may be on its way at once, and the relay is asked how far
 * it is with WebSocket's own ping. That one carries a number, which its answer has to bring back
 * (RFC 6455, 5.5.3), so an answer is never taken for another's; and it is no message, so it
 * is not counted, billed or thrown away. The relay's `{"t":"ping"}` has neither: after a phone's
 * flood had some thrown away, each answer counted for too old a ping and the Mac stayed slow.
 */
export const PACE = {
  /** The relay: 100 a second, 200 at once. burst + inFlight stays under that 200. */
  framesPerSecond: 80,
  frameBurst: 100,
  framesInFlight: 60,
  /** The relay: 2 MB a second, 2 MB at once. burst + in flight stays under that 2 MB. */
  bytesPerSecond: 1_600_000,
  byteBurst: 1_000_000,
  /**
   * What is on its way cannot be taken back: a phone's welcome waits behind it, and so does the next
   * one after the phone hung up. 800 KB was 27 s of a 30 KB/s upload. This is still 2 MB a second at
   * 100 ms to the relay and back.
   */
  bytesInFlight: 200_000,
  /** Ask the relay where it is after this many frames, so a long run never waits for the answer. */
  pingEvery: 30,
  /** Too much on its way and no answer in this long: ask again. */
  askAgainMs: 3000
}

/** The most the relay takes in one message (its LIMITS.maxFrameBytes). Over it, it hangs up on us. */
export const RELAY_MAX_FRAME = 1_048_576

/** The relay's own ping, a message like any other. Its answer does not say which one it answers. */
export const PLAIN_PING = '{"t":"ping"}'

interface Item {
  text: string
  bytes: number
  /** The phone it is for; null for the relay itself. */
  conn: string | null
}

export class RelayPacer {
  private queue: Item[] = []
  /** Push requests, in no order with any phone's, and a phone's welcome: a few frames that go first. */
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
  /** What had been written at each question not answered yet, oldest first. */
  private asked: { id: number; frames: number; bytes: number }[] = []
  private askedAt = 0
  private lastId = 0
  /** Whether this link brings the numbers back; null while neither is known. */
  private answers: boolean | null = null

  constructor(
    private write: (text: string) => void,
    /** Send a WebSocket ping carrying this number. */
    private ask: (id: number) => void,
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
    // Never ahead of the same phone's own: its frames are numbered, and it refuses an older number.
    const ahead = urgent && !(conn && this.queue.some((i) => i.conn === conn))
    ;(ahead ? this.urgent : this.queue).push(item)
    this.queuedBytes_ += item.bytes
    this.pump()
  }

  /** Forget what still waits for this phone: it left, or may hear no more. */
  drop(conn: string): void {
    const others = (i: Item): boolean => {
      if (i.conn !== conn) return true
      this.queuedBytes_ -= i.bytes
      return false
    }
    this.queue = this.queue.filter(others)
    this.urgent = this.urgent.filter(others)
  }

  /** The link's keepalive. Never waits, but counts. */
  ping(): void {
    this.refill()
    this.spend(PLAIN_PING)
  }

  /** The number of a WebSocket ping came back: what was written before it has arrived. */
  answered(id: number): void {
    const i = this.asked.findIndex((a) => a.id === id)
    if (i < 0) return
    this.answers = true
    this.ackFrames = this.asked[i].frames
    this.ackBytes = this.asked[i].bytes
    this.asked.splice(0, i + 1)
    this.pump()
  }

  /**
   * The relay answered its own ping. With a question from before it still open and no number ever
   * back, something on the way does not return them: from here only the rate holds on this link.
   */
  pong(): void {
    if (this.answers !== null || !this.asked.length) return
    this.answers = false
    this.pump()
  }

  /** The link is gone, and what waited with it. What was spent stays spent: the relay remembers too. */
  reset(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.queue = []
    this.urgent = []
    this.queuedBytes_ = 0
    this.asked = []
    this.answers = null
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
      this.spend(next.text, next.bytes)
      if (this.sentFrames - this.askedFrames >= PACE.pingEvery) this.question()
    }
  }

  private spend(text: string, bytes = Buffer.byteLength(text)): void {
    this.frames -= 1
    this.bytes -= bytes
    this.sentFrames += 1
    this.sentBytes += bytes
    this.write(text)
  }

  private question(): void {
    this.askedAt = this.now()
    this.asked.push({ id: ++this.lastId, frames: this.sentFrames, bytes: this.sentBytes })
    this.ask(this.lastId)
  }

  private get askedFrames(): number {
    return this.asked.length ? this.asked[this.asked.length - 1].frames : this.ackFrames
  }

  /** Milliseconds until a frame of this size may go; 0 for now. */
  private waitFor(size: number): number {
    const flying = this.sentBytes - this.ackBytes
    const tooMuch =
      this.sentFrames - this.ackFrames >= PACE.framesInFlight ||
      // A frame bigger than the whole allowance goes alone.
      (flying > 0 && flying + size > PACE.bytesInFlight)
    if (tooMuch && this.answers !== false) {
      if (this.askedFrames < this.sentFrames) this.question()
      else if (this.now() - this.askedAt >= PACE.askAgainMs) {
        this.question()
        // Never a number back on this link so far: does the relay answer at all?
        if (this.answers === null) this.spend(PLAIN_PING)
      }
      return Math.max(1, PACE.askAgainMs - (this.now() - this.askedAt))
    }
    const need = Math.min(size, PACE.byteBurst)
    const forFrames = (1 - this.frames) / PACE.framesPerSecond
    const forBytes = (need - this.bytes) / PACE.bytesPerSecond
    return Math.max(0, Math.ceil(Math.max(forFrames, forBytes) * 1000))
  }
}
