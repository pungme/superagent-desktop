import { app, ipcMain, webContents, dialog } from 'electron'
import { healthLog } from './health'
import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { runTranscriptOp, TRANSCRIPT_SCHEMA } from './transcript-db'
import { isKnownIncognito } from './incognito-ids'
import { memoryDb, memoryTranscripts } from './incognito-memory'
import { retrySync, rideOutOtherPrograms } from './sqlite-retry'
import type { TranscriptPatch, TranscriptSnapshot, TranscriptAck, TranscriptTail } from '../shared/transcript'
let worker: Worker | undefined
let reader: Database.Database | undefined
let seq = 0
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
let started = false
export function initTranscripts(root: string): void {
  // registerStoreIpc may try the start-up again: the worker, listeners and reader are made once.
  if (started) return
  const path = join(root, 'transcripts.sqlite')
  // Only small, empty schema creation is synchronous; migration and writes use the worker.
  retrySync(() => {
    const setup = new Database(path, { timeout: 5000 })
    try {
      setup.exec(TRANSCRIPT_SCHEMA)
    } finally {
      setup.close()
    }
  })
  reader = rideOutOtherPrograms(new Database(path, { readonly: true, timeout: 5000 }), { log: healthLog })
  started = true
  // The worker that writes every conversation. If it stops (an error inside it, the system
  // killing it), saving used to stay off until Superagent was restarted: every save, every
  // phone append and every chat load failed with "Transcript storage is unavailable". It is
  // started again, after a pause that grows with each failure in a row.
  let failures = 0
  let respawn: ReturnType<typeof setTimeout> | undefined
  const startWorker = (): void => {
    const w = new Worker(join(__dirname, 'transcript-worker.js'), {
      workerData: { path, legacyPath: join(root, 'cove.db') }
    })
    worker = w
    w.on('message', ({ seq, result, error }) => {
      failures = 0
      const call = pending.get(seq)
      pending.delete(seq)
      if (error) call?.reject(new Error(error))
      else call?.resolve(result)
    })
    const fail = (error: Error): void => {
      for (const p of pending.values()) p.reject(error)
      pending.clear()
      if (worker === w) worker = undefined
      if (respawn) return
      const wait = Math.min(30_000, 1_000 * 2 ** failures++)
      healthLog(`transcript worker stopped (${error.message}); starting it again in ${wait} ms`)
      respawn = setTimeout(() => {
        respawn = undefined
        startWorker()
      }, wait)
      respawn.unref?.()
    }
    w.on('error', fail)
    w.on('exit', () => fail(new Error('Transcript worker stopped.')))
    w.unref()
  }
  startWorker()
  const renderers = new Set<number>()
  const flushes = new Map<number, { resolve: () => void; reject: (error: Error) => void }>()
  ipcMain.on('transcripts:ready', (event) => {
    renderers.add(event.sender.id)
    event.sender.once('destroyed', () => renderers.delete(event.sender.id))
  })
  ipcMain.on('transcripts:flushed', (event, error?: string) => {
    const wait = flushes.get(event.sender.id)
    flushes.delete(event.sender.id)
    if (error) wait?.reject(new Error(error))
    else wait?.resolve()
  })
  let flushing = false
  /**
   * Every window saves what it has; the ones that cannot are named, not waited
   * for forever. A crashed web view is skipped (it will never answer), a window
   * that does not answer in time is reported, and the caller decides.
   */
  flushAll = (timeoutMs: number): Promise<string[]> =>
    Promise.all(
      [...renderers].map(
        (id) =>
          new Promise<string | null>((resolve) => {
            const contents = webContents.fromId(id)
            if (!contents || contents.isDestroyed() || contents.isCrashed()) return resolve(null)
            const name = (): string =>
              contents.getTitle() || contents.getURL().replace(/^.*\//, '') || `window ${id}`
            const timer = setTimeout(() => {
              flushes.delete(id)
              resolve(`${name()} did not answer in ${Math.round(timeoutMs / 1000)}s`)
            }, timeoutMs)
            flushes.set(id, {
              resolve: () => {
                clearTimeout(timer)
                resolve(null)
              },
              reject: (error) => {
                clearTimeout(timer)
                resolve(`${name()}: ${error.message}`)
              }
            })
            contents.send('transcripts:flush')
          })
      )
    ).then((results) => results.filter((r): r is string => r !== null))
  app.on('before-quit', (event) => {
    if (quitting) return
    event.preventDefault()
    if (flushing) return
    flushing = true
    void flushAll(15000)
      .then((stragglers) =>
        transcriptRequest('barrier').then(
          () => stragglers,
          () => stragglers
        )
      )
      .then((stragglers) => {
        if (!stragglers.length) {
          quitting = true
          app.quit()
          return
        }
        healthLog(`quit: did not finish saving: ${stragglers.join(' | ')}`)
        // Not a dead end: say which window, say what is at stake (a second of
        // typing at most — autosave runs every second), and let the user go.
        const choice =
          process.env.COVE_E2E_QUIT_ANSWER === 'keep'
            ? 1
            : process.env.COVE_E2E_QUIT_ANYWAY === '1'
              ? 0
              : dialog.showMessageBoxSync({
                  type: 'warning',
                  buttons: ['Quit anyway', 'Keep open'],
                  defaultId: 0,
                  cancelId: 1,
                  message: 'A window did not finish saving',
                  detail: `${stragglers.join('\n')}\n\nConversations save as they go, so quitting now loses at most the last moment of that window. Keep open to try again.`
                })
        if (choice === 0) {
          quitting = true
          app.quit()
        } else flushing = false
      })
  })
}
let quitting = false
let flushAll: (timeoutMs: number) => Promise<string[]> = () => Promise.resolve([])
/** The guard above stands aside: the caller has flushed, or must go regardless. */
export function allowQuit(): void {
  quitting = true
}
/** Save every window's conversation now; the names of those that could not. */
export function flushAllTranscripts(timeoutMs = 8000): Promise<string[]> {
  return flushAll(timeoutMs)
}
export function transcriptRequest<T = void>(op: string, id = '', value?: unknown): Promise<T> {
  if (id && isKnownIncognito(id)) {
    // Never the file. Only a forget goes there as well: an older version, or a crash of one, left rows in it.
    try {
      const result = runTranscriptOp(memoryTranscripts(), op, id, value) as T
      if (op !== 'forget') return Promise.resolve(result)
    } catch (error) {
      return Promise.reject(error as Error)
    }
  }
  if (!worker) return Promise.reject(new Error('Transcript storage is unavailable'))
  return new Promise((resolve, reject) => {
    const key = ++seq
    pending.set(key, { resolve, reject })
    worker!.postMessage({ seq: key, op, id, value })
  })
}
export const loadTranscript = (id: string): Promise<TranscriptSnapshot> =>
  transcriptRequest('load', id)
export const loadTranscriptTail = (id: string, from: number): Promise<TranscriptTail> =>
  transcriptRequest('loadTail', id, from)
export const saveTranscriptPatch = (id: string, patch: TranscriptPatch): Promise<TranscriptAck> =>
  transcriptRequest('save', id, patch)
function readerOf(id: string): Database.Database | undefined {
  if (!isKnownIncognito(id)) return reader
  memoryTranscripts()
  return memoryDb()
}
/** Compatibility for infrequent synchronous consumers (recap/phone projection). Autosave and
 * renderer hydration never use this. Undefined means the untouched legacy copy is authoritative. */
export function readTranscript(id: string): string | undefined {
  const reader = readerOf(id)
  if (!reader) return undefined
  return reader.transaction(() => {
    if (!reader.prepare('SELECT 1 FROM transcripts WHERE id=?').get(id)) return undefined
    const rows = reader
      .prepare('SELECT data FROM transcript_items WHERE chatId=? ORDER BY position')
      .all(id) as { data: string }[]
    return '[' + rows.map((r) => r.data).join(',') + ']'
  })()
}

/**
 * The last few items of a conversation, read at once on the main process's read-only connection
 * (one indexed range, a few dozen rows): what a chat that is opening draws while the worker reads
 * the whole transcript, which for a long agent is 6-60 MB and several hundred ms over IPC. Only
 * ever drawn: the chat saves nothing until the whole one has landed. Null when the conversation
 * is not in the new store yet (the worker moves it on its first load).
 */
export function readTranscriptTail(id: string, max = TAIL_ITEMS): string | null {
  const reader = readerOf(id)
  if (!reader) return null
  try {
    return reader.transaction(() => {
      const st = reader!.prepare('SELECT length FROM transcripts WHERE id=?').get(id) as
        { length: number } | undefined
      if (!st || st.length === 0) return null
      const rows = reader!
        .prepare(
          'SELECT data FROM transcript_items WHERE chatId=? AND position>=? ORDER BY position'
        )
        .all(id, Math.max(0, st.length - max)) as { data: string }[]
      return '[' + rows.map((r) => r.data).join(',') + ']'
    })()
  } catch {
    return null
  }
}
const TAIL_ITEMS = 40

/** When a conversation's first message was sent (its id says so), read at once like the tail. Null: not known. */
export function firstMessageAt(id: string): number | null {
  const row = reader
    ?.prepare('SELECT substr(data, 1, 120) AS head FROM transcript_items WHERE chatId=? AND position=0')
    .get(id) as { head: string } | undefined
  const ms = /^\{"kind":"\w+","msg":\{"id":"u-(1\d{12})\b/.exec(row?.head ?? '')?.[1]
  return ms ? Number(ms) : null
}

export function resetTranscripts(): Promise<void> {
  return worker ? transcriptRequest('reset') : Promise.resolve()
}
