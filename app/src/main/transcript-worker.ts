import { parentPort, workerData } from 'node:worker_threads'
import { runTranscriptOp, TranscriptDatabase } from './transcript-db'
const store = new TranscriptDatabase(workerData.path, workerData.legacyPath)
parentPort!.on('message', ({ seq, op, id, value }) => {
  try {
    parentPort!.postMessage({ seq, result: runTranscriptOp(store, op, id, value) })
  } catch (error) { parentPort!.postMessage({ seq, error: (error as Error).message }) }
})
