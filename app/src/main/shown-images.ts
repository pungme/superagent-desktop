import { createHash } from 'crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { join } from 'path'

/**
 * A copy of each picture an agent showed from a file, so the reply still has
 * it after the file is gone.
 *
 * A reply holds only the path. Agents like to draw mockups and take
 * screenshots into /tmp, which macOS empties on restart, so a conversation
 * that showed two mockups yesterday showed two file names today. The first
 * time a picture is shown, a copy at the size it was shown at is kept here,
 * and used when the file has gone.
 *
 * "Shown" means named in a reply, not drawn in a window: a reply is kept the
 * moment it is recorded (keepReplyImages in files.ts), because an agent's own
 * cleanup or the removal of its worktree can take the file away before anyone
 * opens that chat (2026-12-03: a Conductor message's two screenshots, made in
 * an agent's worktree, were gone by the time it was read).
 *
 * Nothing kept here is the only copy left of a picture AND thrown away: the
 * size cap only removes copies whose file is still on disk (and so can be
 * kept again). Worktree, store-copy and agent cleanup never touch this folder.
 */

/** The longest side kept: what the chat asks for when a picture is enlarged. */
export const KEPT_WIDTH = 1600
const MAX_FILES = 2000

let root = ''
/** Set once by main, from app.getPath('userData'); tests use a temporary folder. */
export function setShownImagesRoot(userData: string): void {
  root = join(userData, 'attachments', 'shown')
}

function fileFor(path: string): string | null {
  if (!root) return null
  return join(root, `${createHash('sha1').update(path).digest('hex')}.jpg`)
}

/**
 * The targets of the Markdown images in a reply: `![caption](/a/b.png)`,
 * `![caption](<a path with spaces.png>)`, with or without a "title". Web
 * addresses come back too; the caller keeps only files on this Mac.
 */
export function replyImageTargets(text: string): string[] {
  const out: string[] = []
  const re = /!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"\n]*")?\s*\)/g
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const target = (m[1] ?? m[2] ?? '').trim()
    if (target && !out.includes(target)) out.push(target)
  }
  return out
}

/** Beside each copy, the path it is a copy of: what the cap checks before removing one. */
function sourceNoteFor(copy: string): string {
  return copy.replace(/\.jpg$/, '.src')
}

/**
 * Keep `jpeg` as the copy of `path`, unless the copy is already newer than the
 * file: a chat re-renders its pictures often, and rewriting each copy every
 * time would be disk writes for nothing.
 */
export function keepShownImage(path: string, fileMtimeMs: number, jpeg: () => Buffer): void {
  const f = fileFor(path)
  if (!f) return
  try {
    if (existsSync(f) && statSync(f).mtimeMs >= fileMtimeMs) return
    mkdirSync(root, { recursive: true })
    writeFileSync(f, jpeg())
    writeFileSync(sourceNoteFor(f), path)
    prune()
  } catch {
    // A copy is a convenience. Never let it stop the picture being shown.
  }
}

/** The kept copy of `path`, when the file itself can no longer be read. */
export function keptShownImage(path: string): string | null {
  const f = fileFor(path)
  return f && existsSync(f) ? f : null
}

/**
 * The kept copy of `path` when it was made from the file as it is now (no older than its mtime):
 * a picture already scaled to at most KEPT_WIDTH, far cheaper to decode than the original.
 */
export function freshKeptShownImage(path: string, fileMtimeMs: number): string | null {
  const f = fileFor(path)
  if (!f) return null
  try {
    return statSync(f).mtimeMs >= fileMtimeMs ? f : null
  } catch {
    return null
  }
}

/**
 * Keep the folder near MAX_FILES pictures, oldest first, but only by removing
 * copies that can be made again: their file is still on disk. A copy whose
 * file has gone is the only picture left of that reply, and stays. A copy with
 * no note (made before notes) counts as gone, so it stays too.
 */
export function prune(max = MAX_FILES): void {
  const copies = readdirSync(root).filter((n) => n.endsWith('.jpg'))
  if (copies.length <= max) return
  const aged = copies
    .map((n) => {
      const p = join(root, n)
      try {
        return { p, t: statSync(p).mtimeMs }
      } catch {
        return null
      }
    })
    .filter((x): x is { p: string; t: number } => !!x)
    .sort((a, b) => a.t - b.t)
  let over = aged.length - max
  for (const { p } of aged) {
    if (over <= 0) break
    let source = ''
    try {
      source = readFileSync(sourceNoteFor(p), 'utf8')
    } catch {
      continue
    }
    if (!source || !existsSync(source)) continue
    try {
      unlinkSync(p)
      unlinkSync(sourceNoteFor(p))
      over--
    } catch {
      // fine
    }
  }
}
