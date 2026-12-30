import { spawn, type ChildProcess } from 'child_process'
import { createInterface } from 'readline'
import { existsSync } from 'fs'
import { createTakeover, type TakeoverVerdict } from '../shared/takeover'

/**
 * Runs keywatch (native/keywatch.c, listen-only) while computer use has a yes,
 * and turns its lines into verdicts for computer-use.ts. Without the helper or
 * without Input Monitoring it simply is not there: the Stop button and ⌥Esc
 * are unchanged, and `keyWatchState` says why.
 */

export type KeyWatchState = 'off' | 'on' | 'needs-permission' | 'missing'
let state: KeyWatchState = 'off'
let child: ChildProcess | null = null

export const keyWatchState = (): KeyWatchState => state

type StartOpts = {
  bin: string | null
  acting: () => boolean
  onVerdict: (v: Exclude<TakeoverVerdict, null>) => void
  /** The helper died without being asked to: whether it was started again. */
  onLost?: (restarted: boolean) => void
  /** The helper is listening (also after a restart). */
  onReady?: () => void
  /** For a test: how to start it, and the clock. */
  spawnFn?: typeof spawn
  now?: () => number
  args?: string[]
  restartAfterMs?: number
}

/** Wanted while computer use has a yes; a death while it is wanted is restarted. */
let wanted: StartOpts | null = null
let restarts: number[] = []
const MAX_RESTARTS = 3
const RESTART_WINDOW_MS = 60_000

export function startKeyWatch(opts: StartOpts): void {
  if (child) return
  wanted = opts
  launch(opts)
}

function launch(opts: StartOpts): void {
  if (!opts.bin || !existsSync(opts.bin)) {
    state = 'missing'
    return
  }
  const detect = createTakeover({ acting: opts.acting })
  const now = opts.now ?? Date.now
  let ready = false
  const p = (opts.spawnFn ?? spawn)(opts.bin, opts.args ?? [], {
    stdio: ['pipe', 'pipe', 'ignore']
  })
  child = p
  const rl = createInterface({ input: p.stdout! })
  rl.on('line', (line) => {
    if (line === 'ready') {
      ready = true
      state = 'on'
      opts.onReady?.()
      return
    }
    if (line.startsWith('{')) {
      // {"ok":false}: macOS refused the tap (Input Monitoring).
      state = 'needs-permission'
      return
    }
    const v = detect.feed(line, now())
    if (v) opts.onVerdict(v)
  })
  const gone = (): void => {
    if (child !== p) return
    child = null
    const refused = state === 'needs-permission'
    if (!ready && !refused) state = 'missing'
    else if (state === 'on') state = 'off'
    // Killed or crashed while still wanted (not refused, not stopped): start it
    // again, a few times, and say so either way.
    if (!ready || refused || wanted !== opts) return
    const t = (opts.now ?? Date.now)()
    restarts = restarts.filter((x) => t - x < RESTART_WINDOW_MS)
    if (restarts.length >= MAX_RESTARTS) {
      opts.onLost?.(false)
      return
    }
    restarts.push(t)
    opts.onLost?.(true)
    setTimeout(() => {
      if (wanted === opts && !child) launch(opts)
    }, opts.restartAfterMs ?? 500)
  }
  p.on('exit', gone)
  p.on('error', gone)
}

/** For a test. */
export const keyWatchPid = (): number | undefined => child?.pid

export function stopKeyWatch(): void {
  wanted = null
  restarts = []
  const p = child
  child = null
  if (state === 'on') state = 'off'
  try {
    p?.kill('SIGTERM')
  } catch {
    /* already gone */
  }
}

/** For a test: what the dry helper is fed. */
export function writeToKeyWatch(line: string): void {
  child?.stdin?.write(`${line}\n`)
}
