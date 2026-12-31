import { execFile } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import {
  constants,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { copyFile, mkdir, readFile, rename, rm, stat, utimes, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'

const run = promisify(execFile)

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

/** Pictures only an incognito chat showed: drawn, never copied. A copy an ordinary chat already has stays. */
const notKept = new Set<string>()
export const neverKeepShown = (path: string): void => void notKept.add(path)
export const mayKeepShown = (path: string): void => void notKept.delete(path)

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
  if (!f || notKept.has(path)) return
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

/** At most `limit` of these at once, in the order they came. */
function lane(limit: number): <T>(job: () => Promise<T>) => Promise<T> {
  let running = 0
  const waiting: (() => void)[] = []
  return async (job) => {
    if (running >= limit) await new Promise<void>((go) => waiting.push(go))
    else running++
    try {
      return await job()
    } finally {
      // The place goes straight to the next one, so nobody new slips in before it.
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}
/** One conversion at a time: a reply with ten pictures does not start ten processes. */
const inTheBackground = lane(1)
/** Pictures somebody is looking at do not wait behind those. */
const onScreen = lane(3)

const SIPS = '/usr/bin/sips'
const SIPS_OPTS = { timeout: 20_000 }

/** `src` as a JPEG at most `width` wide, written to `out`, in a process of its own. */
async function sipsJpeg(src: string, width: number, quality: number, out: string): Promise<void> {
  const { stdout } = await run(SIPS, ['-g', 'pixelWidth', src], SIPS_OPTS)
  const has = Number(/pixelWidth:\s*(\d+)/.exec(stdout)?.[1])
  if (!has) throw new Error('not a picture')
  const scale = has > width ? ['--resampleWidth', String(width)] : []
  const jpeg = ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality)]
  await run(SIPS, [...scale, ...jpeg, src, '--out', out], SIPS_OPTS)
}

/**
 * The bytes of a picture on screen, scaled beside the main thread: a JPEG at most `width` wide, or
 * with `box` a PNG (its transparency kept) whose longest side is that. Null when it cannot be done
 * this way; the caller may then do it the old way.
 */
export async function scaledAside(
  src: string,
  to: { width: number; quality: number } | { box: number }
): Promise<Buffer | null> {
  if (process.platform !== 'darwin') return null
  const out = join(tmpdir(), `superagent-thumb-${randomUUID()}`)
  try {
    return await onScreen(async () => {
      if ('box' in to)
        await run(SIPS, ['-Z', String(to.box), '-s', 'format', 'png', src, '--out', out], SIPS_OPTS)
      else await sipsJpeg(src, to.width, to.quality, out)
      const made = await readFile(out)
      return made.length ? made : null
    })
  } catch {
    return null
  } finally {
    await rm(out, { force: true }).catch(() => undefined)
  }
}

/**
 * keepShownImage away from the main thread (keepReplyImages, and thumbnail.ts with `seen` for a
 * picture somebody is waiting to see): macOS's `sips` scales and
 * encodes it in a process of its own. Doing it here held the main thread 100 to 280 ms for each full
 * Retina screenshot, while every window and agent waited (2026-12-25). The file is cloned first, at
 * once, so an agent that deletes it a moment later does not take it away mid-conversion.
 * False when no copy was made; the caller may then make it the old way.
 */
export async function keepShownImageAside(
  path: string,
  fileMtimeMs: number,
  seen = false
): Promise<boolean> {
  const f = fileFor(path)
  if (!f || process.platform !== 'darwin') return false
  if (freshKeptShownImage(path, fileMtimeMs)) return true
  if (notKept.has(path)) return false
  const tmp = join(root, `.tmp-${randomUUID()}`)
  // Neither ends in .jpg, or one left behind by a quit would count as a kept copy (sips looks inside).
  const src = `${tmp}-src`
  const out = `${tmp}-out.jpg_`
  try {
    await mkdir(root, { recursive: true })
    // How old the picture in the clone is, for the copy: a screenshot taken again while this one waits
    // its turn is newer than that, so the copy made from the old one never passes for it.
    const taken = new Date(Math.ceil((await stat(path)).mtimeMs))
    await copyFile(path, src, constants.COPYFILE_FICLONE)
    await (seen ? onScreen : inTheBackground)(async () => {
      await sipsJpeg(src, KEPT_WIDTH, 82, out)
      await utimes(out, taken, taken)
      await rename(out, f)
      await writeFile(sourceNoteFor(f), path)
    })
    prune()
    return true
  } catch {
    return false
  } finally {
    await Promise.all([rm(src, { force: true }), rm(out, { force: true })]).catch(() => undefined)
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
  const all = readdirSync(root)
  // A conversion the app quit in the middle of: nobody finishes it.
  for (const n of all.filter((x) => x.startsWith('.tmp-')))
    try {
      if (Date.now() - statSync(join(root, n)).ctimeMs > 60 * 60_000) unlinkSync(join(root, n))
    } catch {
      // done meanwhile
    }
  const copies = all.filter((n) => n.endsWith('.jpg') && !n.startsWith('.tmp-'))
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
