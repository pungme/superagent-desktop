import { parentPort, workerData } from 'node:worker_threads'
import { makeZip, type ZipJob } from './invoice-zip'

/** The accountant's zip, off main (invoice-zip.ts). Stop ends the whole worker. It asks main once, for the table. */
const port = parentPort!
makeZip(workerData as ZipJob, (packed) =>
  new Promise((go) => {
    port.once('message', (t: Uint8Array) => go(Buffer.from(t)))
    port.postMessage({ packed })
  })
).then(
  (done) => port.postMessage({ done }),
  (e: Error) => port.postMessage({ error: String(e?.message ?? e).slice(0, 200) })
)
