import { execFile } from 'node:child_process'
import { mkdtemp, open, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WirePdfInfo } from '../shared/companion-protocol'
import { FILE_CHUNK_MAX_BYTES } from '../shared/companion-protocol'

/**
 * What a chat card for a PDF needs: is it really one, how many pages, and a
 * picture of the first. macOS's own PDFKit does the reading, driven through
 * osascript so the app ships no PDF library — a few dozen ms per file.
 */
const SCRIPT = `
ObjC.import('PDFKit'); ObjC.import('AppKit'); ObjC.import('Foundation')
function run(argv) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]))
  if (!doc.pageCount) return JSON.stringify({ ok: false })
  const pages = parseInt(doc.pageCount, 10)
  if (doc.isLocked) return JSON.stringify({ ok: true, locked: true, pages: pages })
  const page = doc.pageAtIndex(0)
  const img = page.thumbnailOfSizeForBox({ width: 600, height: 800 }, 1)
  const rep = $.NSBitmapImageRep.imageRepWithData(img.TIFFRepresentation)
  const jpg = rep.representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({ NSImageCompressionFactor: 0.8 }))
  jpg.writeToFileAtomically(argv[1], true)
  return JSON.stringify({ ok: true, pages: pages })
}`

const cache = new Map<string, WirePdfInfo>()

/** The file starts with %PDF- (allowing the junk some writers put before it). */
export async function looksLikePdf(abs: string): Promise<boolean> {
  // Not on main's own time: opening one file the first time held it 0.87 s (2026-12-27).
  const f = await open(abs, 'r').catch(() => null)
  if (!f) return false
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(1024), 0, 1024, 0)
    return buffer.subarray(0, bytesRead).includes('%PDF-')
  } catch {
    return false
  } finally {
    await f.close().catch(() => undefined)
  }
}

/** Null when the file does not exist; otherwise always an answer. */
export async function pdfInfo(abs: string, rel: string): Promise<WirePdfInfo | null> {
  let st
  try {
    st = await stat(abs)
  } catch {
    return null
  }
  if (!st.isFile()) return null
  const size = st.size
  const key = `${abs}|${st.mtimeMs}|${size}`
  const hit = cache.get(key)
  if (hit) return { ...hit, path: rel }
  let info: WirePdfInfo
  if (size === 0 || !(await looksLikePdf(abs))) {
    info = { path: rel, size, mtime: st.mtimeMs, state: 'invalid' }
  } else {
    const dir = await mkdtemp(join(tmpdir(), 'cove-pdf-'))
    const out = join(dir, 't.jpg')
    try {
      const raw = await new Promise<string>((res, rej) =>
        execFile(
          '/usr/bin/osascript',
          ['-l', 'JavaScript', '-e', SCRIPT, abs, out],
          { timeout: 30_000 },
          (err, stdout) => (err ? rej(err) : res(stdout))
        )
      )
      const r = JSON.parse(raw.trim()) as { ok: boolean; locked?: boolean; pages?: number }
      if (!r.ok) info = { path: rel, size, mtime: st.mtimeMs, state: 'invalid' }
      else {
        let thumb: string | undefined
        try {
          thumb = (await readFile(out)).toString('base64')
        } catch {
          thumb = undefined
        }
        info = {
          path: rel,
          size,
          mtime: st.mtimeMs,
          pages: r.pages,
          thumb,
          state: r.locked ? 'locked' : size > FILE_CHUNK_MAX_BYTES ? 'too-big' : 'ok'
        }
      }
    } catch {
      // PDFKit could not be driven (not macOS, timed out): still a PDF by its header.
      info = {
        path: rel,
        size,
        mtime: st.mtimeMs,
        state: size > FILE_CHUNK_MAX_BYTES ? 'too-big' : 'ok'
      }
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
  if (cache.size > 60) cache.delete(cache.keys().next().value as string)
  cache.set(key, info)
  return info
}
