import { lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, type Dirent } from 'fs'
import { lstat, readdir, rm } from 'fs/promises'
import { homedir } from 'os'
import { join, relative, sep } from 'path'

/**
 * The part of a simulator that iOS makes again by itself, and taking it out (shared/sim-trim.ts has the
 * rules for when). No Electron and no simctl here: tests run it on made-up device folders.
 *
 *  - `SnapshotCache.cachedb`: the lock screen's rendered wallpaper previews. Each is a cache with its own
 *    index, so a whole one goes at once and none is left half there. The wallpapers themselves
 *    (`…/versions/<n>/*`) stay.
 *  - `*.tracev3`: the device's own system log.
 *
 * They are moved out in one go (a rename each, no pause between the last check and the move) and deleted
 * afterwards, so a device that boots a second later finds empty caches, never a folder being emptied.
 */
const POSTER = ['Library', 'Application Support', 'PRBPosterExtensionDataStore']
const POSTER_SETS = ['configurations', 'descriptors', 'staticdescriptors', 'suggestionDescriptors']
const LOGS = ['var', 'db', 'diagnostics']
const LOG_SETS = ['Persist', 'Special', 'Signpost', 'HighVolume']
export const SNAPSHOT_CACHE = 'SnapshotCache.cachedb'
const UDID = /^[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}$/i

export const devicesRoot = (): string =>
  join(homedir(), 'Library', 'Developer', 'CoreSimulator', 'Devices')
export const trimTrash = (): string =>
  join(homedir(), 'Library', 'Caches', 'SuperAgent', 'sim-trash')

/** Real folders only: a link is never followed out of the device. */
function dirs(path: string): string[] {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((e: Dirent) => e.isDirectory() && !e.isSymbolicLink())
      .map((e) => join(path, e.name))
  } catch {
    return []
  }
}

/** What may go in one device, by its exact place. Anything somewhere else is not on the list. */
export function trimmable(udid: string, root = devicesRoot()): string[] {
  if (!UDID.test(udid)) return []
  const data = join(root, udid, 'data')
  let real: string
  try {
    real = join(realpathSync(root), udid, 'data')
    if (realpathSync(data) !== real) return []
  } catch {
    return []
  }
  const out: string[] = []
  // …/<n>/Extensions/<extension>/<set>/<id>/versions/<n>/scratch/SnapshotCache.cachedb
  for (const store of dirs(join(data, ...POSTER)))
    for (const ext of dirs(join(store, 'Extensions')))
      for (const set of POSTER_SETS)
        for (const id of dirs(join(ext, set)))
          for (const version of dirs(join(id, 'versions')))
            out.push(...dirs(join(version, 'scratch')).filter((p) => p.endsWith(sep + SNAPSHOT_CACHE)))
  for (const set of LOG_SETS) {
    const dir = join(data, ...LOGS, set)
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue
    for (const e of readdirSync(dir, { withFileTypes: true }))
      if (e.isFile() && e.name.endsWith('.tracev3')) out.push(join(dir, e.name))
  }
  // A link anywhere on the way ("var", "Library") leads out of the device: each must really be where it seems.
  return out.filter((p) => {
    try {
      return realpathSync(p) === join(real, relative(data, p))
    } catch {
      return false
    }
  })
}

/** Moves them out of the device; the folder they are now in, or null when there was nothing. */
export function takeOut(udid: string, root = devicesRoot(), trash = trimTrash()): string | null {
  const list = trimmable(udid, root)
  if (!list.length) return null
  const to = join(trash, `${udid}-${Date.now()}`)
  mkdirSync(to, { recursive: true })
  taken.add(to)
  let n = 0
  for (const path of list) {
    try {
      renameSync(path, join(to, String(n)))
      n++
    } catch {
      // gone, or on another disk: it stays
    }
  }
  return to
}

/** Real bytes on disk under a folder (what deleting it gives back). */
async function bytesIn(dir: string): Promise<number> {
  let n = 0
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [] as Dirent[])) {
    const p = join(dir, e.name)
    if (e.isDirectory()) n += await bytesIn(p)
    else n += ((await lstat(p).catch(() => null))?.blocks ?? 0) * 512
  }
  return n
}

/** What `takeOut` would give back. Read-only. */
export async function trimmableBytes(udid: string, root = devicesRoot()): Promise<number> {
  let n = 0
  for (const p of trimmable(udid, root)) {
    const st = await lstat(p).catch(() => null)
    n += st?.isDirectory() ? await bytesIn(p) : (st?.blocks ?? 0) * 512
  }
  return n
}

const taken = new Set<string>()
/** What a run that was cut off (the app quit) left in the trash; never a folder this run moved out itself. */
export async function emptyLeftTrash(trash = trimTrash()): Promise<void> {
  for (const dir of dirs(trash)) if (!taken.has(dir)) await emptyTrash(dir)
}

/** Deletes one folder taken out (or the whole trash). Returns the bytes given back. */
export async function emptyTrash(trash = trimTrash()): Promise<number> {
  if (!lstatSync(trash, { throwIfNoEntry: false })?.isDirectory()) return 0
  const bytes = await bytesIn(trash)
  await rm(trash, { recursive: true, force: true }).catch(() => undefined)
  return bytes
}
