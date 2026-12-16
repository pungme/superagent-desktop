import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'

/**
 * The live picture of one display for computer use (T3): runs the native
 * stream helper (native/screenstream, ScreenCaptureKit) while a session looks
 * and acts, so a look is a read from the helper's memory (~10 ms) instead of a
 * new capture (~280 ms), and the wait after an action is told by the stream's
 * change events instead of by taking pictures.
 *
 * No Electron here: computer-use.ts decides when it runs and turns a frame into
 * a picture, through the same guards as a captured one. Without the helper, or
 * when it fails, `running` is false and computer use captures as before.
 *
 * Protocol (the helper's header comment is the reference): JSON lines on stdout;
 * a "frame" line is followed by exactly `bytes` bytes of BGRA. Commands on stdin.
 */

export interface StreamFrame {
  seq: number
  /** When its pixels were on screen (epoch ms). */
  t: number
  /** Nothing newer than this frame had been seen by then (epoch ms). */
  asOf: number
  width: number
  height: number
  /** BGRA, rows packed, width * height * 4 bytes. */
  bgra: Buffer
}

export interface StreamOptions {
  bin: string | null
  displayId: number
  width: number
  height: number
  fps?: number
  /** Window numbers to leave out of every frame (Superagent's dot). */
  exclude?: number[]
  /** For a test: how to start the helper. */
  spawnFn?: typeof spawn
  startTimeoutMs?: number
}

type Event =
  | { ev: 'ready'; w: number; h: number }
  | { ev: 'change'; t: number; seq: number; rects?: number[][]; rect?: number[] }
  | { ev: 'excluded' }
  | { ev: 'error'; why: string }
  | { ev: 'frame'; seq?: number; t?: number; asOf?: number; w?: number; h?: number; bytes: number }

export const STREAM_FPS = 15

export class ScreenStream {
  readonly displayId: number
  readonly width: number
  readonly height: number
  private child: ChildProcess | null = null
  private ready = false
  private dead = false
  private buf: Buffer = Buffer.alloc(0)
  private pendingFrame: Extract<Event, { ev: 'frame' }> | null = null
  private frameWaiters: ((f: StreamFrame | null) => void)[] = []
  private last = -1
  /** The exclusion asked for has been applied (true with nothing to exclude). */
  private excludedOk: boolean
  private excludeWanted: string
  /** Why it stopped, for the log and the Settings check. */
  why: string | null = null
  /**
   * Changes to leave out of `lastChange`: ones wholly inside Superagent's own
   * windows (its chats stream and animate all the time, and computer use never
   * acts there). The rectangle is in stream pixels.
   */
  ignore: ((rect: number[]) => boolean) | null = null

  constructor(private readonly opts: StreamOptions) {
    this.displayId = opts.displayId
    this.width = opts.width
    this.height = opts.height
    this.excludeWanted = (opts.exclude ?? []).join(',')
    this.excludedOk = this.excludeWanted === ''
  }

  /** Starts the helper; true once it streams, false if it cannot (missing, refused, no permission). */
  start(): Promise<boolean> {
    const { bin } = this.opts
    if (!bin || !existsSync(bin)) {
      this.dead = true
      this.why = 'missing'
      return Promise.resolve(false)
    }
    return new Promise((resolve) => {
      let settled = false
      const done = (ok: boolean): void => {
        if (settled) return
        settled = true
        resolve(ok)
      }
      const p = (this.opts.spawnFn ?? spawn)(
        bin,
        [String(this.displayId), String(this.width), String(this.height), String(this.opts.fps ?? STREAM_FPS)],
        { stdio: ['pipe', 'pipe', 'ignore'] }
      )
      this.child = p
      p.stdout!.on('data', (chunk: Buffer) => {
        this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
        this.drain((e) => {
          if (e.ev === 'ready') {
            this.ready = true
            if (this.excludeWanted) this.send(`exclude ${this.excludeWanted}`)
            done(true)
          } else if (e.ev === 'error') {
            this.why = e.why
            done(false)
          }
        })
      })
      const gone = (): void => {
        if (this.child !== p) return
        this.child = null
        this.ready = false
        this.dead = true
        this.why ??= 'stopped'
        for (const w of this.frameWaiters.splice(0)) w(null)
        done(false)
      }
      p.on('exit', gone)
      p.on('error', gone)
      const t = setTimeout(() => {
        if (!settled) {
          this.why = 'start timed out'
          this.stop()
          done(false)
        }
      }, this.opts.startTimeoutMs ?? 3000)
      t.unref?.()
    })
  }

  /** Streaming, and every window asked to be left out is out. */
  get running(): boolean {
    return this.ready && !this.dead && this.excludedOk
  }

  /** The capture time of the newest change, or null when it is not streaming. */
  lastChange(): number | null {
    return this.ready && !this.dead ? this.last : null
  }

  /** Change which windows are left out; frames are not trusted until the helper says it applied it. */
  exclude(ids: number[]): void {
    const want = ids.join(',')
    if (want === this.excludeWanted) return
    this.excludeWanted = want
    this.excludedOk = false
    if (this.ready) this.send(`exclude ${want || '-'}`)
  }

  /**
   * The newest picture, or null when none comes in time. With `notBefore`, it
   * comes at once when the stream has already seen the screen as of then;
   * otherwise the helper waits for its next look.
   */
  snap(timeoutMs = 600, notBefore?: number): Promise<StreamFrame | null> {
    if (!this.running) return Promise.resolve(null)
    return new Promise((resolve) => {
      let over = false
      const t = setTimeout(() => {
        over = true
        const i = this.frameWaiters.indexOf(take)
        if (i >= 0) this.frameWaiters.splice(i, 1)
        resolve(null)
      }, timeoutMs)
      const take = (f: StreamFrame | null): void => {
        if (over) return
        clearTimeout(t)
        resolve(f)
      }
      this.frameWaiters.push(take)
      this.send(notBefore ? `snap ${notBefore.toFixed(1)}` : 'snap')
    })
  }

  stop(): void {
    const p = this.child
    this.child = null
    this.ready = false
    this.dead = true
    for (const w of this.frameWaiters.splice(0)) w(null)
    try {
      p?.stdin?.end()
      p?.kill('SIGTERM')
    } catch {
      /* already gone */
    }
  }

  private send(line: string): void {
    try {
      this.child?.stdin?.write(`${line}\n`)
    } catch {
      /* the exit handler says it */
    }
  }

  /** Parse everything complete in the buffer. */
  private drain(onEvent: (e: Event) => void): void {
    for (;;) {
      if (this.pendingFrame) {
        const n = this.pendingFrame.bytes
        if (this.buf.length < n) return
        const bytes = this.buf.subarray(0, n)
        this.buf = this.buf.subarray(n)
        this.deliver(this.pendingFrame, Buffer.from(bytes))
        this.pendingFrame = null
        continue
      }
      const nl = this.buf.indexOf(10)
      if (nl < 0) return
      const line = this.buf.subarray(0, nl).toString('utf8')
      this.buf = this.buf.subarray(nl + 1)
      let e: Event
      try {
        e = JSON.parse(line) as Event
      } catch {
        continue
      }
      if (e.ev === 'change') {
        // It counts when any of its rectangles is outside what is ignored.
        const rects = Array.isArray(e.rects) ? e.rects : Array.isArray(e.rect) ? [e.rect] : []
        let skip = false
        try {
          skip = !!this.ignore && rects.length > 0 && rects.every((r) => this.ignore!(r))
        } catch {
          skip = false
        }
        if (!skip && typeof e.t === 'number' && e.t > this.last) this.last = e.t
      } else if (e.ev === 'excluded') {
        this.excludedOk = true
      } else if (e.ev === 'frame') {
        if (e.bytes > 0) this.pendingFrame = e
        else this.deliver(e, null)
      }
      onEvent(e)
    }
  }

  private deliver(h: Extract<Event, { ev: 'frame' }>, bgra: Buffer | null): void {
    const w = this.frameWaiters.shift()
    if (!w) return
    const ok =
      bgra &&
      typeof h.w === 'number' &&
      typeof h.h === 'number' &&
      bgra.length === h.w * h.h * 4 &&
      typeof h.t === 'number' &&
      typeof h.asOf === 'number'
    w(
      ok
        ? { seq: h.seq ?? 0, t: h.t!, asOf: h.asOf!, width: h.w!, height: h.h!, bgra: bgra! }
        : null
    )
  }
}

/**
 * Whether a frame may stand in for a picture taken now: it shows the screen as
 * of a moment no earlier than `notBefore` (when the windows were listed before
 * the look, so the covering of secret windows holds for it), and it is the
 * size the look asked for.
 */
export function frameUsable(
  f: StreamFrame | null,
  notBefore: number,
  size: { width: number; height: number }
): f is StreamFrame {
  return !!f && f.asOf >= notBefore && f.width === size.width && f.height === size.height
}
