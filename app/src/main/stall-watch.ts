import { Worker } from 'node:worker_threads'

/**
 * Names the code behind a beachball. health.ts notices a stall only once it is over, and its profiler
 * starts later still: from 23 to 27 December 2026 it logged 85 stalls and the cause of none. This one
 * looks from a second thread WHILE main is stuck and writes the function main is in to memory.log.
 *
 * Costs a counter four times a second; V8's debugger is touched only during a stall. The worker writes
 * the log itself, so a hang that ends in a force quit is on record too (after STUCK_MS; without a name when
 * main sits in one native call, a single long query say: V8 can only stop between JavaScript steps).
 */
export interface StallWatchData {
  beat: SharedArrayBuffer
  logPath: string
  stallMs: number
}

export interface Frame {
  fn: string
  file: string
  line: number
}

export const BEAT_MS = 250
/** How often the worker looks at the counter. */
export const LOOK_MS = 200
/** macOS shows the spinning ball after a few seconds; a second is already felt. */
export const TRACE_STALL_MS = 1000
/**
 * Looks per stall. Each holds main until the worker has read the stack: 2 to 30 ms, longer when the Mac is
 * so busy that the worker is not run. A worker that dies lets main go at once.
 */
export const MAX_LOOKS = 6
/** An answer that took this long came after a native call: the name is its caller, or what ran next. */
export const LATE_MS = 250
/** Still stuck after this: write what is known now, the person may force quit. */
export const STUCK_MS = 10_000

/** `buildShape index.js:120 < walk index.js:98`: innermost first, Node's own timers left out. */
export function stackLine(frames: Frame[], depth = 7): string {
  const own = frames.filter(
    (f) => !/^(listOnTimeout|processTimers|processTicksAndRejections)$/.test(f.fn)
  )
  return (own.length ? own : frames)
    .slice(0, depth)
    .map((f) => `${f.fn || '(anon)'}${f.file ? ` ${f.file}:${f.line}` : ''}`)
    .join(' < ')
}

/**
 * The worker's rule, apart from threads and clocks so it can be tested. `tick` is called on the
 * worker's own timer: when that timer is late as well, the Mac slept or starved the whole process, and
 * nothing in main is to blame.
 */
export class StallTracker {
  private beat = -1
  private beatAt: number
  private tickAt: number
  private looks = 0
  private lost = 0
  private told = false
  /** A look main has not answered yet: it stays open, and no second one is asked for. */
  private waiting = false
  private stacks = new Map<string, number>()

  constructor(
    private stallMs: number,
    now: number
  ) {
    this.beatAt = this.tickAt = now
  }

  add(frames: Frame[], waitedMs = 0): void {
    this.waiting = false
    const stack = stackLine(frames)
    const s =
      stack && waitedMs >= LATE_MS
        ? `${stack} [late ${waitedMs}ms: a long native call, or the code after it]`
        : stack
    if (s) this.stacks.set(s, (this.stacks.get(s) ?? 0) + 1)
  }

  tick(beat: number, now: number): { line?: string; look?: boolean } {
    const gap = now - this.tickAt
    this.tickAt = now
    if (gap >= this.stallMs) this.lost += gap
    const held = now - this.beatAt
    if (beat !== this.beat) {
      const line = this.beat >= 0 && this.looks ? this.describe('stall-trace', held) : undefined
      this.beat = beat
      this.beatAt = now
      this.looks = this.lost = 0
      this.told = this.waiting = false
      this.stacks.clear()
      return line ? { line } : {}
    }
    // Before the first beat main is still starting.
    if (beat === 0 || held - this.lost < this.stallMs) return {}
    if (!this.told && held - this.lost >= STUCK_MS) {
      this.told = true
      return { line: this.describe('stall-trace (still stuck)', held) }
    }
    // The first ones close together, then rarer: a long hang is looked at all along its length.
    if (
      this.waiting ||
      this.looks >= MAX_LOOKS ||
      held - this.lost < this.stallMs * 1.5 ** this.looks
    )
      return {}
    this.looks++
    this.waiting = true
    return { look: true }
  }

  private describe(what: string, held: number): string {
    const seen = [...this.stacks].sort((a, b) => b[1] - a[1])
    const slept = this.lost ? ` (all threads stopped for ${this.lost}ms of it)` : ''
    const where =
      seen.map(([s, n]) => `${n}× ${s}`).join(' | ') || 'one native call, or outside JavaScript'
    return `${what} main~${held}ms${slept} in ${where}`
  }
}

let worker: Worker | null = null

/** Start watching this thread. Without the worker the app runs as before, only without the names. */
export function startStallWatch(workerPath: string, logPath: string): void {
  if (worker) return
  const beat = new SharedArrayBuffer(4)
  const cell = new Int32Array(beat)
  const data: StallWatchData = {
    beat,
    logPath,
    stallMs: Number(process.env.COVE_STALL_TRACE_MS) || TRACE_STALL_MS
  }
  try {
    worker = new Worker(workerPath, { workerData: data })
  } catch {
    return
  }
  const timer = setInterval(() => Atomics.add(cell, 0, 1), Math.min(BEAT_MS, data.stallMs / 4))
  timer.unref()
  const over = (): void => {
    clearInterval(timer)
    worker = null
  }
  worker.on('error', over)
  worker.on('exit', over)
  worker.unref()
}
