import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { isMonth } from '../shared/invoices'

/**
 * The chosen folder and its month's folder, known by what they are and not only by their path. Both are looked at
 * again around every read and write; where the disk can (`/.vol`), the files are reached by the folder's own number,
 * so a folder put in its place in between is never written to. Anything else than the same folder: nothing is done.
 */
export interface Is {
  ino: string
  born: string
}
export interface Place {
  folder: string
  is: Is
  month: string
  monthIs: Is
}
export class FolderChanged extends Error {
  readonly ends = true
  constructor() {
    super('The folder is not the one you chose any more: it was moved, replaced or cannot be reached. Nothing more was written. Choose the folder again.')
  }
}
const look = (path: string, follow = false): { is: Is; dev: string } => {
  const s = follow ? statSync(path, { bigint: true }) : lstatSync(path, { bigint: true })
  if (!s.isDirectory()) throw new Error('Not a folder')
  return { is: { ino: String(s.ino), born: String(s.birthtimeNs) }, dev: String(s.dev) }
}
const same = (a: Is, b: Is): boolean => a.ino === b.ino && a.born === b.born
/** The way to a folder by its number, or its path on a disk that has none. */
function way(path: string, at: { is: Is; dev: string }): string {
  const v = `/.vol/${at.dev}/${at.is.ino}`
  try {
    if (process.platform === 'darwin' && same(look(v, true).is, at.is)) return v
  } catch {
    // A network share or a stick: by its path, looked at before and after.
  }
  return path
}

/** Only from the person's own start. The folder is there already (invoice-files.ts realFolder). A link in the month's place is refused. */
export function takePlace(folder: string, month: string): Place {
  if (!isMonth(month)) throw new Error('Not a month')
  const top = look(folder)
  const inner = join(way(folder, top), month)
  try {
    mkdirSync(inner)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
  }
  let of: { is: Is }
  try {
    of = look(inner)
  } catch {
    throw new Error(`${month} in that folder is not a folder`)
  }
  return { folder, is: top.is, month, monthIs: of.is }
}

/** Where the month's files are reached now. Throws when it is not the very same folder. */
export function reach(p: Place): string {
  try {
    if (realpathSync.native(p.folder) !== p.folder || !same(look(p.folder).is, p.is)) throw new FolderChanged()
    const path = join(p.folder, p.month)
    const at = look(path)
    if (!same(at.is, p.monthIs)) throw new FolderChanged()
    return way(path, at)
  } catch {
    throw new FolderChanged()
  }
}
/** One piece of work in it, with the folder looked at before and after. */
export function inPlace<T>(p: Place, work: (dir: string) => T): T {
  const r = work(reach(p))
  reach(p)
  return r
}

/** A whole plain file of that name in there, never through a link and never more than `max`; undefined: none. */
export function readIn(dir: string, name: string, max: number): Buffer | undefined {
  let fd: number
  try {
    fd = openSync(join(dir, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch {
    return undefined
  }
  try {
    const s = fstatSync(fd)
    if (!s.isFile() || s.size > max) return undefined
    const b = Buffer.alloc(s.size)
    let at = 0
    while (at < b.length) {
      const n = readSync(fd, b, at, b.length - at, at)
      if (!n) return undefined
      at += n
    }
    return b
  } finally {
    closeSync(fd)
  }
}
