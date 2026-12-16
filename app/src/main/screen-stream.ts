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
  | { ev: 'excluded'; gen?: number }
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
  /** Chunks not yet joined while a frame's bytes are still coming (one join per frame). */
  private chunks: Buffer[] = []
  private chunkLen = 0
  private endStart: ((ok: boolean) => void) | null = null
  private pendingFrame: Extract<Event, { ev: 'frame' }> | null = null
  private frameWaiters: ((f: StreamFrame | null) => void)[] = []
  private last = -1
  /** The last few changes as they came (time, rectangles, counted or ignored), for a diagnosis. */
  readonly recent: { t: number; rects: number[][]; counted: boolean }[] = []
  /** The exclusion asked for has been applied (true with nothing to exclude). */
  private excludedOk: boolean
  private excludeWanted: string
  /** The exclude request the helper must answer before frames are trusted. */
  private excludeGen = 0
  /** Since when the exclusion has waited for its answer (0: not waiting). */
  private excludeSince = 0
  /** Why it stopped, for the log and the Settings check. */
  why: string | null = null
  /**
   * Changes to leave out of `lastChange` (a bench's own filter). Superagent's own
   * windows are already left out by the helper, by the window on top where the
   * change is. The rectangle is in stream pixels.
   */
  ignore: ((rect: number[]) => boolean) | null = null

  constructor(private readonly opts: StreamOptions) {
    this.displayId = opts.displayId
    this.width = opts.width
    this.height = opts.height
    this.excludeWanted = (opts.exclude ?? []).join(',')
    this.excludedOk = this.excludeWanted === ''
    if (!this.excludedOk) this.excludeSince = Date.now()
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
        this.endStart = null
        resolve(ok)
      }
      this.endStart = done
      const p = (this.opts.spawnFn ?? spawn)(
        bin,
        [String(this.displayId), String(this.width), String(this.height), String(this.opts.fps ?? STREAM_FPS)],
        { stdio: ['pipe', 'pipe', 'ignore'] }
      )
      this.child = p
      // Writing to a helper that just died is an EPIPE: the exit handler says it.
      p.stdin?.on('error', () => {})
      p.stdout!.on('data', (chunk: Buffer) => {
        this.chunks.push(chunk)
        this.chunkLen += chunk.length
        if (this.pendingFrame && this.buf.length + this.chunkLen < this.pendingFrame.bytes) return
        this.buf = Buffer.concat([this.buf, ...this.chunks])
        this.chunks = []
        this.chunkLen = 0
        this.drain((e) => {
          if (e.ev === 'ready') {
            this.ready = true
            if (this.excludeWanted) this.sendExclude()
            if (this.ownPids) this.send(`own ${this.ownPids}`)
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

  private ownPids = ''
  /**
   * More processes whose windows count as Superagent's own: changes on top of
   * them are not reported (the helper's parent always is).
   */
  own(pids: number[]): void {
    this.ownPids = pids.join(',')
    if (this.ready) this.send(`own ${this.ownPids}`)
  }

  /** The helper's process id, for a test that pauses it. */
  get pid(): number | undefined {
    return this.child?.pid
  }

  /** Streaming, and every window asked to be left out is out. */
  get running(): boolean {
    return this.ready && !this.dead && this.excludedOk
  }

  /**
   * Started, but the exclusion has gone unanswered for `ms` (a window the helper
   * cannot find, a filter that failed): frames are never used, so the caller
   * should start over rather than keep it recording.
   */
  stuck(ms = 5000, now = Date.now()): boolean {
    if (this.dead) return true
    return this.ready && !this.excludedOk && this.excludeSince > 0 && now - this.excludeSince > ms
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
    this.excludeSince = Date.now()
    if (this.ready) this.sendExclude()
  }

  private sendExclude(): void {
    this.excludeGen++
    this.send(`exclude ${this.excludeGen} ${this.excludeWanted || '-'}`)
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
    this.why ??= 'stopped'
    this.endStart?.(false)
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
        this.recent.push({ t: e.t, rects, counted: !skip })
        if (this.recent.length > 40) this.recent.shift()
      } else if (e.ev === 'excluded') {
        // Only the answer to the newest request: an older one's may not cover the windows now asked for.
        if (e.gen === this.excludeGen) {
          this.excludedOk = true
          this.excludeSince = 0
        }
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
