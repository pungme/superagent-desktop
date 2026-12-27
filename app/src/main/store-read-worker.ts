import Database from 'better-sqlite3'
import { parentPort, workerData } from 'node:worker_threads'
import { runRead, type ReadArgs, type ReadName } from './store-reads'

/** The long reads of the store, off main (store-reader.ts). Read-only: it can change nothing. */
const db = new Database((workerData as { path: string }).path, { readonly: true, timeout: 5000 })

parentPort!.on('message', (m: { id: number; name: ReadName; args: ReadArgs<ReadName> }) => {
  try {
    parentPort!.postMessage({ id: m.id, result: runRead(db, m.name, m.args) })
  } catch (e) {
    parentPort!.postMessage({ id: m.id, error: (e as Error).message })
  }
})
