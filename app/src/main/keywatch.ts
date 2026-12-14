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

export function startKeyWatch(opts: {
  bin: string | null
  acting: () => boolean
  onVerdict: (v: Exclude<TakeoverVerdict, null>) => void
  /** For a test: how to start it, and the clock. */
  spawnFn?: typeof spawn
  now?: () => number
  args?: string[]
}): void {
  if (child) return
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
  p.on('exit', () => {
    if (child === p) child = null
    if (!ready && state !== 'needs-permission') state = 'missing'
    else if (state === 'on') state = 'off'
  })
  p.on('error', () => {
    if (child === p) child = null
    state = 'missing'
  })
}

export function stopKeyWatch(): void {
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
