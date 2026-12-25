import type Database from 'better-sqlite3'
import { Worker } from 'node:worker_threads'
import { runRead, type ReadArgs, type ReadName, type ReadResult } from './store-reads'

/**
 * Asks a thread for the store's long reads (store-reads.ts), so main goes on while they run. The thread
 * starts with the first question and is let go after a minute without one: the Statistics page alone
 * takes hundreds of MB while it counts. Without it (unit tests, a thread that stops) the read runs here,
 * as before: slower for everyone, but answered.
 */
interface Pending {
  run: () => void
  resolve: (v: unknown) => void
  reject: (e: Error) => void
}

const IDLE_MS = 60_000
const MAX_FAILS = 3
let built: string | null = null
let worker: Worker | null = null
let fails = 0
let seq = 0
let idle: NodeJS.Timeout | undefined
const pending = new Map<number, Pending>()

/** Main says where the built worker is; before that (and in tests) reads run where they are asked. */
export function startStoreReads(workerPath: string): void {
  built = workerPath
}

/** The store is closed or its file replaced: the next read opens it again. */
export function endStoreReads(): void {
  clearTimeout(idle)
  const w = worker
  worker = null
  rerun()
  void w?.terminate()
}

/** Answers what the thread will not answer any more. */
function rerun(): void {
  const left = [...pending.values()]
  pending.clear()
  for (const p of left) p.run()
}

function current(path: string): Worker | null {
  if (worker || !built || fails >= MAX_FAILS) return worker
  let w: Worker
  try {
    w = new Worker(built, { workerData: { path } })
  } catch {
    fails = MAX_FAILS
    return null
  }
  worker = w
  w.on('message', (m: { id: number; result?: unknown; error?: string }) => {
    fails = 0
    const p = pending.get(m.id)
    pending.delete(m.id)
    if (m.error !== undefined) p?.reject(new Error(m.error))
    else p?.resolve(m.result)
    if (pending.size || worker !== w) return
    clearTimeout(idle)
    idle = setTimeout(endStoreReads, IDLE_MS)
    idle.unref()
  })
  const gone = (): void => {
    if (worker !== w) return
    worker = null
    fails++
    rerun()
  }
  w.on('error', gone)
  w.on('exit', gone)
  w.unref()
  return w
}

export function readStore<N extends ReadName>(
  db: Database.Database,
  name: N,
  ...args: ReadArgs<N>
): Promise<ReadResult<N>> {
  return new Promise((resolve, reject) => {
    const run = (): void => {
      try {
        resolve(runRead(db, name, args))
      } catch (e) {
        reject(e as Error)
      }
    }
    const w = current(db.name)
    if (!w) return run()
    clearTimeout(idle)
    const id = ++seq
    pending.set(id, { run, resolve: resolve as (v: unknown) => void, reject })
    w.postMessage({ id, name, args })
  })
}
