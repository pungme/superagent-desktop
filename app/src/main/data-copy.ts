import Database from 'better-sqlite3'
import { Worker } from 'node:worker_threads'
import { constants, existsSync, statSync } from 'fs'
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'fs/promises'
import { join } from 'path'
import { LIBRARY_TABLES } from '../shared/browser-library'
import { INCOGNITO_ROWS, incognitoIds } from './incognito-ids'

/**
 * A consistent copy of Superagent's live stores, taken by the app itself, for agents that need real
 * data (COVE_PERF_DATA). Agents used to run `sqlite3 <live cove.db> .backup`, a second program on the
 * app's own file while it writes (2026-12-01: the app then showed "could not open its data").
 *
 * How: a connection of the app's own holds a read transaction, which pins a WAL snapshot (no
 * checkpoint can restart the WAL under it), while the database file and its WAL are cloned (`cp -c`
 * style: APFS clones are instant and cost no space; elsewhere a plain copy). A checkpoint may write
 * pages into the main file meanwhile, but only pages whose frames are in the WAL we copy, so opening
 * the copy replays the WAL and is consistent. The copy is then folded into one plain file by the
 * bundled SQLite library in a worker on the COPY (async, never the live file). The -shm is never copied.
 *
 * Copies live under `root/<stamp>/` and are reused for an hour while their files are untouched,
 * so five agents asking at once share one; copies older than a day are removed. No Electron.
 */

export const COPIED_STORES = ['cove.db', 'transcripts.sqlite'] as const
export const REUSE_MS = 60 * 60_000
const KEEP_MS = 24 * 60 * 60_000
const MANIFEST = 'copy.json'

export interface DataCopy {
  folder: string
  files: string[]
  takenAt: number
  reused: boolean
}

interface Manifest {
  companionStripped?: 1
  /** 2: rewritten as well, so that no scrap of a chat deleted long ago is in it. 3: nor of the browsing history. */
  incognitoStripped?: 3
  takenAt: number
  /** The chats that asked for this copy (the cleanup of store copies removes it once all are closed). */
  owners?: string[]
  files: Record<string, { size: number; mtimeMs: number }>
}

const clone = (from: string, to: string): Promise<void> =>
  copyFile(from, to, constants.COPYFILE_FICLONE)

/** One store, consistent, into `dest` (no -shm; the WAL folded in). */
export async function snapshotStore(src: string, dest: string): Promise<void> {
  const conn = new Database(src, { readonly: true, fileMustExist: true, timeout: 5000 })
  try {
    conn.exec('BEGIN')
    // The first read starts the transaction: from here the WAL cannot be reset under us.
    conn.prepare('SELECT count(*) FROM sqlite_master').get()
    await clone(src, dest)
    if (existsSync(src + '-wal')) await clone(src + '-wal', dest + '-wal')
    conn.exec('COMMIT')
  } finally {
    conn.close()
  }
  if (existsSync(dest + '-wal')) await foldWal(dest)
}

/** Replay and rebuild the COPY off the main thread, using the SQLite library shipped with the app. */
function foldWal(dest: string, rebuild = false): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const worker = new Worker(`
      const { workerData } = require('node:worker_threads')
      const Database = require(workerData.sqlite)
      const db = new Database(workerData.dest, { fileMustExist: true })
      try {
        if (workerData.rebuild) db.exec('VACUUM')
        db.pragma('wal_checkpoint(TRUNCATE)')
      } finally { db.close() }
    `, { eval: true, workerData: { dest, rebuild, sqlite: require.resolve('better-sqlite3') } })
    const timer = setTimeout(() => {
      void worker.terminate().then(() => reject(new Error('Store copy checkpoint timed out')))
    }, 5 * 60_000)
    worker.once('error', (error) => { clearTimeout(timer); reject(error) })
    worker.once('exit', (code) => {
      clearTimeout(timer)
      if (code === 0) resolve()
      else reject(new Error(`Store copy checkpoint stopped (${code})`))
    })
  }).then(async () => {
    await rm(dest + '-wal', { force: true })
    await rm(dest + '-shm', { force: true })
  })
}

function stamp(now: number): string {
  const d = new Date(now)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

async function readManifest(folder: string): Promise<Manifest | null> {
  try {
    return JSON.parse(await readFile(join(folder, MANIFEST), 'utf8')) as Manifest
  } catch {
    return null
  }
}

/** Untouched since it was taken: every file there, same size and time. */
function untouched(folder: string, m: Manifest): boolean {
  return Object.entries(m.files).every(([name, was]) => {
    try {
      const st = statSync(join(folder, name))
      return st.size === was.size && st.mtimeMs === was.mtimeMs
    } catch {
      return false
    }
  })
}

let inFlight: Promise<DataCopy> | null = null

/**
 * The folder of a fresh copy of the stores in `dataDir`: a reused one (< 1 h old, untouched) unless
 * `fresh`. Calls that come while one is being taken share it.
 */
export function copyStores(
  dataDir: string,
  root: string,
  opts: { fresh?: boolean; now?: () => number; owner?: string } = {}
): Promise<DataCopy> {
  if (inFlight) return inFlight.then((c) => noteOwner(c, opts.owner))
  inFlight = takeCopy(dataDir, root, opts).finally(() => {
    inFlight = null
  })
  return inFlight.then((c) => noteOwner(c, opts.owner))
}

/** Records who asked, in the copy's note, so the cleanup knows when nobody needs it any more. */
async function noteOwner(c: DataCopy, owner?: string): Promise<DataCopy> {
  if (!owner) return c
  try {
    const m = await readManifest(c.folder)
    if (!m) return c
    const owners = new Set(m.owners ?? [])
    if (owners.has(owner)) return c
    owners.add(owner)
    await writeFile(join(c.folder, MANIFEST), JSON.stringify({ ...m, owners: [...owners] }))
  } catch {
    // the copy is still good; it just falls back to the age rule
  }
  return c
}

async function takeCopy(
  dataDir: string,
  root: string,
  { fresh = false, now = Date.now }: { fresh?: boolean; now?: () => number; owner?: string }
): Promise<DataCopy> {
  await mkdir(root, { recursive: true })
  const names = (await readdir(root)).sort().reverse()
  let reuse: DataCopy | null = null
  for (const name of names) {
    const folder = join(root, name)
    const m = await readManifest(folder)
    const age = m ? now() - m.takenAt : Infinity
    if (!reuse && !fresh && m && m.companionStripped === 1 && m.incognitoStripped === 3 && age < REUSE_MS && untouched(folder, m)) {
      reuse = { folder, files: Object.keys(m.files), takenAt: m.takenAt, reused: true }
      continue
    }
    // Old or broken copies go (a half-written one has no manifest: give it an hour first).
    const born = m?.takenAt ?? statSync(folder).mtimeMs
    if (now() - born > (m ? KEEP_MS : REUSE_MS)) await rm(folder, { recursive: true, force: true })
  }
  if (reuse) return reuse
  const takenAt = now()
  let folder = join(root, stamp(takenAt))
  for (let i = 2; existsSync(folder); i++) folder = join(root, `${stamp(takenAt)}-${i}`)
  await mkdir(folder, { recursive: true })
  const manifest: Manifest = { takenAt, companionStripped: 1, incognitoStripped: 3, files: {} }
  const secret = new Set<string>()
  try {
    for (const file of COPIED_STORES) {
      const src = join(dataDir, file)
      if (!existsSync(src)) continue
      await snapshotStore(src, join(folder, file))
      if (file === 'cove.db') {
        await stripCopiedCompanion(join(folder, file))
        for (const id of copiedIncognito(join(folder, file))) secret.add(id)
      }
      // Asked again for each store: a chat made since the first one was copied is only in the second.
      for (const id of incognitoIds()) secret.add(id)
      await stripCopiedIncognito(join(folder, file), [...secret])
      const st = statSync(join(folder, file))
      manifest.files[file] = { size: st.size, mtimeMs: st.mtimeMs }
    }
  } catch (e) {
    await rm(folder, { recursive: true, force: true })
    throw e
  }
  await writeFile(join(folder, MANIFEST), JSON.stringify(manifest))
  return { folder, files: Object.keys(manifest.files), takenAt, reused: false }
}

/** On the COPY only. Identity is a separate companion/identity.bin file, never copied here.
 * safeStorage's keychain key alone cannot recreate it. Remove all phone keys/tokens (including
 * approval/rekey keys) and companion settings. secure_delete also clears deleted key bytes.
 */
export async function stripCopiedCompanion(file: string): Promise<void> {
  const db = new Database(file, { fileMustExist: true })
  try {
    db.pragma('secure_delete = ON')
    db.transaction(() => {
      const table = (name: string): boolean => !!db.prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?"
      ).get(name)
      if (table('devices')) db.exec('DELETE FROM devices')
      if (table('kv')) db.exec("DELETE FROM kv WHERE key LIKE 'companion.%' OR key = 'cove.companion.workActivity'")
      // Where the person browsed and what they kept is not an agent's to read.
      for (const t of LIBRARY_TABLES) if (table(t)) db.exec(`DELETE FROM ${t}`)
    })()
    db.pragma('wal_checkpoint(TRUNCATE)')
  } finally {
    db.close()
  }
  await foldWal(file)
}

const hasTable = (db: Database.Database, name: string): boolean =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)

/** The incognito chats a copied cove.db holds, also those a crash left. */
function copiedIncognito(file: string): string[] {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    if (!hasTable(db, 'chats')) return []
    const cols = db.pragma('table_info(chats)') as { name: string }[]
    if (!cols.some((c) => c.name === 'incognito')) return []
    return db.prepare('SELECT id FROM chats WHERE incognito = 1').pluck().all() as string[]
  } finally {
    db.close()
  }
}

/**
 * On the COPY only: every row of these chats, and their bytes. Works on either store. secure_delete is not
 * enough: a page that was split keeps the old text in its unused part, so the copy is written anew.
 */
export async function stripCopiedIncognito(file: string, chats: string[]): Promise<void> {
  const db = new Database(file, { fileMustExist: true })
  try {
    db.pragma('secure_delete = ON')
    db.transaction(() => {
      // The sessions of the ones already gone.
      if (hasTable(db, 'kv')) db.prepare("DELETE FROM kv WHERE key = 'incognito.leftovers'").run()
      for (const id of chats) {
        for (const [table, column] of [
          ...INCOGNITO_ROWS.map((t) => [t, 'chatId']),
          ['transcript_items', 'chatId'],
          ['transcripts', 'id'],
          ['chat_counts', 'id'],
          ['chat_data', 'id'],
          ['chats', 'id']
        ])
          if (hasTable(db, table)) db.prepare(`DELETE FROM ${table} WHERE ${column} = ?`).run(id)
        if (hasTable(db, 'kv')) db.prepare('DELETE FROM kv WHERE instr(key, ?) > 0').run(id)
      }
    })()
    db.pragma('wal_checkpoint(TRUNCATE)')
  } finally {
    db.close()
  }
  // Always: a restart forgets that there ever was one, and the scraps in the live file are copied with it.
  await foldWal(file, true)
}

/** What the agent is told. */
export function describeCopy(c: DataCopy, now = Date.now()): string {
  const mins = Math.round((now - c.takenAt) / 60_000)
  return (
    `${c.folder}\n` +
    `Copies of ${c.files.join(' and ')} (${c.reused ? `taken ${mins} min ago, shared` : 'taken now'}). ` +
    'Use the folder as COVE_PERF_DATA. Other agents may share it: clone it (cp -c) before anything ' +
    'writes to it. Never open the live stores in the app data folder.'
  )
}
