import { execFile, spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { MAC_LIMITS } from '../shared/user-app-mac'

/**
 * Runs one helper of an app and gives back what it printed. No shell reads the command, it gets no
 * input, and it is a group of its own, so that all of it ends at once: when its time is up, when it
 * prints too much, when the person takes the app's yes back, and when Superagent quits or is killed.
 */
export interface Ran {
  /** Null: it did not get to an end by itself. */
  code: number | null
  out: string
  err: string
  /** Why it was ended. */
  ended?: 'time' | 'output' | 'memory' | 'stopped'
  /** It never started. */
  failed?: string
}
export interface Running {
  done: Promise<Ran>
  /** When nobody is left in its group: after `done`, for a server it started much later. */
  gone: Promise<void>
  stop: () => void
}

/** Ends the group when our end of the pipe closes without the second line: Superagent is gone. */
const WATCH = `IFS= read -r g
IFS= read -r done && exit 0
case "$g" in ''|*[!0-9]*) ;; *) kill -9 -- "-$g" 2>/dev/null ;; esac`
function watchdog(pid: number): () => void {
  const w = spawn('/bin/sh', ['-c', WATCH], { detached: true, cwd: '/', env: { PATH: '/usr/bin:/bin' }, stdio: ['pipe', 'ignore', 'ignore'] })
  w.on('error', () => undefined)
  w.stdin.on('error', () => undefined)
  w.unref()
  w.stdin.write(`${pid}\n`)
  return () => void w.stdin.end('\n\n')
}

/** Every group still there, with the app it belongs to. */
const alive = new Map<number, string>()
const gone = (pid: number): boolean => {
  try {
    process.kill(-pid, 0)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ESRCH'
  }
}
function end(pid: number): void {
  // Twice: one that was being born during the first round is there for the second.
  for (let i = 0; i < 2; i++)
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      return
    }
}
/** Everything this app's helpers started, now. */
export function stopRuns(app?: string): void {
  for (const [pid, of] of alive) if (app === undefined || of === app) end(pid)
}
export const runsOf = (app: string): number => [...alive].filter(([pid, of]) => of === app && !gone(pid)).length

const memoryOf = (pid: number): Promise<number> =>
  new Promise((done) =>
    execFile('/bin/ps', ['-ax', '-o', 'pgid=,rss='], { timeout: 5000 }, (e, out) =>
      done(
        e
          ? 0
          : String(out)
              .split('\n')
              .map((l) => l.trim().split(/\s+/).map(Number))
              .reduce((n, [g, rss]) => (g === pid ? n + rss * 1024 : n), 0)
      )
    )
  )

export function runHelper(o: {
  app: string
  argv: string[]
  cwd: string
  env: Record<string, string>
  ms: number
  /** What it leaves running in its group stays until `stopRuns` (a server it started). A program that leaves the group is out of reach. */
  leaves?: boolean
}): Running {
  let ended: Ran['ended']
  let pid = 0
  const cut = (why: NonNullable<Ran['ended']>): void => {
    ended ??= why
    if (pid) end(pid)
  }
  let left: () => void = () => undefined
  const empty = new Promise<void>((r) => (left = r))
  const done = new Promise<Ran>((resolve) => {
    const begin = (): ReturnType<typeof spawn> | string => {
      try {
        return spawn(o.argv[0], o.argv.slice(1), { cwd: o.cwd, env: o.env, shell: false, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (e) {
        return (e as NodeJS.ErrnoException).code ?? 'unknown'
      }
    }
    // Some refusals are thrown (a file that only looks like a program), others come as `error` below.
    const child = begin()
    if (typeof child === 'string') {
      left()
      return resolve({ code: null, out: '', err: '', failed: child })
    }
    pid = child.pid ?? 0
    const unwatch = pid ? watchdog(pid) : () => undefined
    if (pid) alive.set(pid, o.app)
    let size = 0
    const text = { out: '', err: '' }
    const read = { out: new StringDecoder('utf8'), err: new StringDecoder('utf8') }
    const take = (to: 'out' | 'err') => (d: Buffer) => {
      size += d.length
      if (size > MAC_LIMITS.output) return cut('output')
      text[to] += read[to].write(d)
    }
    child.stdout!.on('data', take('out'))
    child.stderr!.on('data', take('err'))
    const timer = setTimeout(() => cut('time'), o.ms)
    const memory = setInterval(() => void memoryOf(pid).then((n) => n > MAC_LIMITS.memory && cut('memory')), 1000)
    let settled = false
    const finish = (r: Ran): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      clearInterval(memory)
      resolve(r)
      const over = (): void => {
        alive.delete(pid)
        unwatch()
        left()
      }
      if (!o.leaves || ended) {
        if (pid) end(pid)
        return over()
      }
      // A group that still has somebody in it stays on the list, and under the watchdog.
      const look = setInterval(() => {
        if (!gone(pid)) return
        clearInterval(look)
        over()
      }, 2000)
      look.unref()
      if (gone(pid)) {
        clearInterval(look)
        over()
      }
    }
    child.on('error', (e) => finish({ code: null, out: '', err: '', failed: (e as NodeJS.ErrnoException).code ?? 'unknown' }))
    child.on('exit', (code) => {
      // What it left running may hold its output open for good: what is there by now is what it said.
      const say = (): void => finish({ code: ended ? null : code, out: text.out, err: text.err, ...(ended ? { ended } : {}) })
      if (!o.leaves && pid) end(pid)
      const wait = setTimeout(say, 500)
      child.once('close', () => {
        clearTimeout(wait)
        say()
      })
    })
  })
  return { done, gone: empty, stop: () => cut('stopped') }
}
