import { app, type DownloadItem, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { MAX_FILE } from './invoice-mime'

/**
 * A file a page gives, for our own code: no save window, no row, nothing in the person's Downloads. It lands
 * in a folder of Superagent's under a name that opens nothing, is read into memory and deleted. Only for a page
 * that was made `ownPage`; there, a download nobody asked for is refused. The session's one `will-download`
 * listener asks here first (browser.ts); every other page's download goes on as it did.
 */
interface Wanted {
  done: (r: PageFile) => void
}
export type PageFile = { data: Buffer; from: string } | { why: string }
const pages = new WeakMap<WebContents, Wanted | null>()

const holdDir = (): string => {
  const dir = join(app.getPath('userData'), 'page-files')
  mkdirSync(dir, { recursive: true })
  return dir
}
/** What a crash left there. */
export function sweepPageFiles(): void {
  rmSync(join(app.getPath('userData'), 'page-files'), { recursive: true, force: true })
}

/** This page belongs to our own code: no window of its own, and no download but one that was asked for. */
export function ownPage(wc: WebContents, onWindow: (url: string) => void): void {
  if (pages.has(wc)) return
  pages.set(wc, null)
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) onWindow(url)
    return { action: 'deny' }
  })
}

/** True: it was dealt with here. */
export function claimDownload(event: { preventDefault: () => void }, item: DownloadItem, wc: WebContents | undefined): boolean {
  if (!wc || !pages.has(wc)) return false
  const want = pages.get(wc)
  if (!want) {
    event.preventDefault()
    return true
  }
  // One file for one press: a second one is refused above.
  pages.set(wc, null)
  if (item.getTotalBytes() > MAX_FILE) {
    event.preventDefault()
    want.done({ why: 'That file is too big (over 20 MB).' })
    return true
  }
  const part = join(holdDir(), `${randomUUID()}.part`)
  item.setSavePath(part)
  item.on('updated', () => {
    if (item.getReceivedBytes() > MAX_FILE) item.cancel()
  })
  item.once('done', (_e, state) => {
    let r: PageFile
    try {
      r = state === 'completed' ? { data: readFileSync(part), from: item.getURL() } : { why: 'The download stopped before it was done.' }
    } catch {
      r = { why: 'The download could not be read.' }
    }
    rmSync(part, { force: true })
    want.done(r)
  })
  return true
}

/** The next file this page gives after `start`, or why there was none. */
export async function nextFile(wc: WebContents, start: () => Promise<unknown>, ms: number): Promise<PageFile> {
  if (!pages.has(wc)) throw new Error('Not a page of ours')
  if (pages.get(wc)) return { why: 'A download is already under way.' }
  return new Promise((resolve) => {
    let over = false
    const want: Wanted = {
      done: (r) => {
        if (over) return
        over = true
        clearTimeout(timer)
        if (pages.get(wc) === want) pages.set(wc, null)
        resolve(r)
      }
    }
    const timer = setTimeout(() => want.done({ why: 'No file came.' }), ms)
    pages.set(wc, want)
    start().catch((e: Error) => want.done({ why: String(e.message ?? e).slice(0, 200) }))
  })
}
