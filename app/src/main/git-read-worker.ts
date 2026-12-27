import { execFile, type ChildProcess } from 'node:child_process'
import { parentPort } from 'node:worker_threads'
import type { ReadJob } from './git-read'

/** Starts git for main (git-read.ts): starting a process holds the thread that does it. */
parentPort!.on('message', ({ id, file, args, opts, input }: ReadJob) => {
  let child: ChildProcess
  try {
    child = execFile(file, args, { ...opts, encoding: 'utf8' }, (err, out, stderr) => {
      const e = err as (Error & { code?: unknown; killed?: boolean; signal?: string }) | null
      parentPort!.postMessage({
        id,
        out: out ?? '',
        stderr: stderr ?? '',
        err: e ? { message: e.message, code: e.code, killed: e.killed, signal: e.signal } : null
      })
    })
  } catch (e) {
    parentPort!.postMessage({ id, out: '', stderr: '', err: { message: (e as Error).message } })
    return
  }
  if (child.pid) parentPort!.postMessage({ id, pid: child.pid })
  if (input === undefined) return
  child.stdin?.on('error', () => undefined)
  child.stdin?.end(input)
})
