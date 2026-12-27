import { EventEmitter } from 'events'
import { execFile, type ChildProcess } from 'child_process'
import { Worker } from 'worker_threads'

/**
 * Git reads, started off the main thread. Starting a process holds the thread that does it (5 to 10 ms
 * each in this app on a busy Mac), and the looks at every agent's copy start hundreds: 4 to 5 seconds
 * out of 36 with nobody touching the app (2026-12-25). A small worker starts them instead; the caller
 * sees what `execFile` gives it: the same error fields, output and handle.
 *
 * Only commands that read go there. A command that writes stays on the direct path, so a worker that
 * stops never leaves one half known: its reads are simply run again. Without the worker (unit tests,
 * a worker that keeps failing) everything is started directly, as before.
 */
export interface ReadOpts {
  cwd?: string
  timeout?: number
  maxBuffer?: number
  env?: NodeJS.ProcessEnv
}
export interface ReadJob {
  id: number
  file: string
  args: string[]
  opts: ReadOpts
  input?: string
}
type Done = (err: (Error & { code?: number | string | null }) | null, out: string, stderr: string) => void
/** What a caller may do with a running read (cleanup-children.ts ends them on quit). */
export type ReadChild = Pick<ChildProcess, 'kill' | 'once' | 'exitCode' | 'signalCode'>

const READS = new Set([
  'rev-parse',
  'rev-list',
  'status',
  'merge-base',
  'merge-tree',
  'cherry',
  'log',
  'show',
  'diff',
  'check-ignore',
  'for-each-ref',
  'cat-file',
  'patch-id',
  'ls-files'
])

/** Whether this git command only reads. Unknown ones do not count as reads. */
export function isGitRead(file: string, args: string[]): boolean {
  let a = args
  if (file === 'nice') {
    if (a[0] !== '-n' || a[2] !== 'git') return false
    a = a.slice(3)
  } else if (file !== 'git') return false
  while (a[0] === '-C' || a[0] === '-c') a = a.slice(2)
  const [verb, ...rest] = a
  if (READS.has(verb)) return !rest.some((r) => r.startsWith('--output'))
  if (verb === 'worktree') return rest[0] === 'list'
  if (verb === 'tag') return rest[0] === '--list'
  // `symbolic-ref HEAD` reads, `symbolic-ref HEAD refs/heads/x` writes.
  if (verb === 'symbolic-ref')
    return rest.every((r) => ['--short', '--quiet', '-q'].includes(r) || r === rest.at(-1))
  return false
}

class Handle extends EventEmitter {
  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  pid?: number
  private ended?: NodeJS.Signals
  constructor(
    readonly job: ReadJob,
    readonly done: Done
  ) {
    super()
  }
  started(pid: number): void {
    this.pid = pid
    if (this.ended) this.kill(this.ended)
  }
  /** Run again after the worker died: from now on this is the process to end. */
  again(pid: number | undefined): void {
    this.pid = undefined
    if (pid !== undefined) this.started(pid)
  }
  kill(signal: NodeJS.Signals | number = 'SIGTERM'): boolean {
    if (this.exitCode !== null || this.signalCode !== null) return false
    if (this.pid === undefined) {
      this.ended = signal as NodeJS.Signals
      return true
    }
    try {
      return process.kill(this.pid, signal)
    } catch {
      return false
    }
  }
}

const MAX_FAILS = 3
let workerPath: string | null = null
let worker: Worker | null = null
let fails = 0
let seq = 0
const live = new Map<number, Handle>()

/** Main says where the built worker is; before that (and in tests) reads start directly. */
export function startGitReads(path: string): void {
  workerPath = path
}

function direct(job: ReadJob, done: Done): ChildProcess {
  const child = execFile(job.file, job.args, { ...job.opts, encoding: 'utf8' }, (err, out, stderr) =>
    done(err, out ?? '', stderr ?? '')
  )
  if (job.input !== undefined) {
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(job.input)
  }
  return child
}

function settle(h: Handle, err: Parameters<Done>[0], out: string, stderr: string): void {
  h.exitCode = err ? (typeof err.code === 'number' ? err.code : 1) : 0
  h.emit('exit', h.exitCode)
  h.done(err, out, stderr)
}

function current(): Worker | null {
  if (worker || !workerPath || fails >= MAX_FAILS) return worker
  let w: Worker
  try {
    w = new Worker(workerPath)
  } catch {
    fails = MAX_FAILS
    return null
  }
  worker = w
  w.on('message', (m: { id: number; pid?: number; err?: object | null; out: string; stderr: string }) => {
    const h = live.get(m.id)
    if (!h) return
    if (m.pid !== undefined) return h.started(m.pid)
    fails = 0
    live.delete(m.id)
    const err = m.err ? Object.assign(new Error(), m.err) : null
    settle(h, err, m.out, m.stderr)
  })
  const gone = (): void => {
    if (worker !== w) return
    worker = null
    fails++
    const again = [...live.values()]
    live.clear()
    for (const h of again)
      h.again(direct(h.job, (err, out, stderr) => settle(h, err, out, stderr)).pid)
  }
  w.on('error', gone)
  w.on('exit', gone)
  w.unref()
  return w
}

/** `execFile` for git, with text output. `input` is written to its stdin. */
export function execGit(
  file: string,
  args: string[],
  opts: ReadOpts,
  done: Done,
  input?: string
): ReadChild {
  const job: ReadJob = { id: ++seq, file, args, opts, ...(input === undefined ? {} : { input }) }
  const w = isGitRead(file, args) ? current() : null
  if (!w) return direct(job, done)
  const h = new Handle(job, done)
  live.set(job.id, h)
  // The worker's own environment is a copy from when it started: today's goes along.
  w.postMessage({ ...job, opts: { ...opts, env: { ...(opts.env ?? process.env) } } })
  return h as unknown as ReadChild
}
