import { createHash, randomUUID } from 'crypto'
import {
  chmodSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { basename, dirname, join, relative, sep } from 'path'
import type { WireEditableFile, WireFileSaved } from '../../shared/companion-protocol'

/**
 * Editing a project's text file from the phone. What the phone opened is named by where
 * the file really is and a digest of its bytes; a save goes through only while it still is that one, so
 * what an agent or the person wrote on the Mac meanwhile is never replaced.
 */

/** The whole file has to fit one relay frame with room to spare, there and back. */
export const EDIT_MAX_BYTES = 400_000

const digest = (b: Buffer): string => createHash('sha256').update(b).digest('hex')
/** Where the file really is, in the version's name: the same text in another file (the project's own,
 *  when a chat's copy was cleared meanwhile) is not the version that was opened. */
const place = (path: string): string => digest(Buffer.from(path, 'utf8')).slice(0, 24)
const revOf = (path: string, b: Buffer): string => `${place(path)}.${digest(b)}`
const within = (root: string, path: string): boolean => path === root || path.startsWith(root + sep)

/**
 * The real file a phone's path names, or null when it is not one of the project's. Links are followed
 * first: a link in the project may lead elsewhere in it (a chat's copy links to the project's own
 * folders), never out of it. Nothing under `.git`: its hooks and settings run commands.
 */
export function editablePath(roots: readonly string[], rel: string): string | null {
  const first = roots[0]
  if (!first || !rel || rel.includes('\0')) return null
  let real: string
  try {
    real = realpathSync(join(first, rel))
  } catch {
    return null
  }
  for (const root of roots) {
    let base: string
    try {
      base = realpathSync(root)
    } catch {
      continue
    }
    if (!within(base, real)) continue
    const parts = relative(base, real).split(sep)
    return parts.some((p) => p.toLowerCase() === '.git') ? null : real
  }
  return null
}

/** Every line ends the Windows way: the phone types `\n`, and the file keeps its own. */
const crlf = (text: string): boolean => text.includes('\r\n') && !/(^|[^\r])\n/.test(text)

export function openForEdit(path: string): WireEditableFile {
  let bytes: Buffer
  try {
    const st = statSync(path)
    if (!st.isFile()) return { ok: false, why: 'That is not a file.' }
    if (st.size > EDIT_MAX_BYTES)
      return { ok: false, why: 'This file is too large to edit on the phone.' }
    bytes = readFileSync(path)
  } catch {
    return { ok: false, why: 'That file is not there any more.' }
  }
  const text = bytes.toString('utf8')
  // Something the phone could not give back exactly as it is.
  if (bytes.includes(0) || !Buffer.from(text, 'utf8').equals(bytes))
    return { ok: false, why: 'This file is not plain text, so it can only be edited on the Mac.' }
  return {
    ok: true,
    text: crlf(text) ? text.replace(/\r\n/g, '\n') : text,
    rev: revOf(path, bytes)
  }
}

export function saveEdit(path: string, rev: string, text: string): WireFileSaved {
  const now = (): Buffer | null => {
    try {
      return readFileSync(path)
    } catch {
      return null
    }
  }
  if (!rev.startsWith(place(path) + '.')) return { saved: false, reason: 'gone' }
  const before = now()
  if (!before) return { saved: false, reason: 'gone' }
  const out = Buffer.from(
    crlf(before.toString('utf8')) ? text.replace(/\r?\n/g, '\r\n') : text,
    'utf8'
  )
  // Sent again after its answer got lost: it is in there already.
  if (out.equals(before)) return { saved: true, rev: revOf(path, out) }
  if (revOf(path, before) !== rev) return { saved: false, reason: 'changed' }
  // Written beside it and put in its place in one step: a full disk or a crash leaves the old file whole.
  const temp = join(
    dirname(path),
    `.${basename(path).slice(0, 100)}.${randomUUID().slice(0, 8)}.tmp`
  )
  try {
    writeFileSync(temp, out, { flag: 'wx' })
    chmodSync(temp, statSync(path).mode & 0o7777)
    const last = now()
    if (!last || revOf(path, last) !== rev) {
      unlinkSync(temp)
      return { saved: false, reason: last ? 'changed' : 'gone' }
    }
    renameSync(temp, path)
  } catch (err) {
    try {
      unlinkSync(temp)
    } catch {
      /* never written, or already in place */
    }
    throw err
  }
  return { saved: true, rev: revOf(path, out) }
}
