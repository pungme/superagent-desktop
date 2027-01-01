import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { ASKED, type Facts, payeeOf, readQuestion, settle, toProposal, withPayee } from '../shared/invoice-facts'
import type { Kind } from './invoice-files'

/**
 * Reading a stranger's paper. Its words and a small picture of its first page come from Apple's PDFKit and
 * Vision in a process of its own that has no internet, sees no file of the person's and writes only into one
 * empty folder (sandbox-exec). Then a model that has nothing but those words is asked what they say, and
 * `settle` holds its answer against the paper. No Electron.
 */
const SCRIPT = `
ObjC.import('PDFKit'); ObjC.import('AppKit'); ObjC.import('Vision')
let failed = false
function words(path) {
  const h = $.VNImageRequestHandler.alloc.initWithURLOptions($.NSURL.fileURLWithPath(path), $({}))
  const q = $.VNRecognizeTextRequest.alloc.init
  q.recognitionLevel = 0; q.usesLanguageCorrection = false
  h.performRequestsError($([q]), null)
  const out = [], r = q.results
  // No list at all is Vision giving up (a busy Mac), not a paper without words.
  if (r.count === undefined) { failed = true; return '' }
  for (let i = 0; i < r.count; i++) { const c = r.objectAtIndex(i).topCandidates(1); if (c.count) out.push(c.objectAtIndex(0).string.js) }
  return out.join('\\n')
}
function save(rep, path, k) { rep.representationUsingTypeProperties($.NSBitmapImageFileTypeJPEG, $({ NSImageCompressionFactor: k })).writeToFileAtomically(path, false) }
function run(argv) {
  const [file, kind, small, large] = argv, url = $.NSURL.fileURLWithPath(file)
  let pages = 1, text = '', scan = false
  if (kind === 'pdf') {
    const doc = $.PDFDocument.alloc.initWithURL(url)
    pages = parseInt(doc.pageCount, 10) || 0
    if (!pages) return JSON.stringify({ ok: false })
    if (doc.isLocked) return JSON.stringify({ ok: true, locked: true, pages, text })
    for (let i = 0; i < pages; i++) if (i < 4 || i >= pages - 2) { const s = doc.pageAtIndex(i).string; if (s && s.js) text += s.js + '\\n' }
    const page = doc.pageAtIndex(0), shot = (w, h) => $.NSBitmapImageRep.imageRepWithData(page.thumbnailOfSizeForBox({ width: w, height: h }, 1).TIFFRepresentation)
    save(shot(640, 900), small, 0.6)
    if (text.trim().length < 40) { save(shot(1700, 2400), large, 0.9); text = words(large); scan = true }
  } else {
    const rep = $.NSBitmapImageRep.imageRepWithData($.NSData.dataWithContentsOfURL(url))
    const w = parseInt(rep.pixelsWide, 10), h = parseInt(rep.pixelsHigh, 10)
    if (!w || !h || w * h > 80e6) return JSON.stringify({ ok: false })
    const k = Math.min(1, 640 / w, 900 / h), to = { width: Math.round(w * k), height: Math.round(h * k) }
    const img = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, to.width, to.height, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
    $.NSGraphicsContext.saveGraphicsState; $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(img))
    rep.drawInRect({ origin: { x: 0, y: 0 }, size: to }); $.NSGraphicsContext.restoreGraphicsState
    save(img, small, 0.6)
    text = words(file); scan = true
  }
  return JSON.stringify({ ok: true, failed, pages, text: text.slice(0, 60000), scan, part: text.length > 60000 || (scan ? pages > 1 : pages > 6) })
}`

export const WARM = `
ObjC.import('AppKit'); ObjC.import('Vision')
function run() {
  const r = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, 400, 200, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
  $.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(r))
  $.NSColor.whiteColor.setFill; $.NSRectFill({ origin: { x: 0, y: 0 }, size: { width: 400, height: 200 } })
  $('Invoice 100').drawAtPointWithAttributes({ x: 40, y: 80 }, $({}))
  const q = $.VNRecognizeTextRequest.alloc.init
  q.recognitionLevel = 0; q.usesLanguageCorrection = false
  $.VNImageRequestHandler.alloc.initWithDataOptions(r.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})), $({})).performRequestsError($([q]), null)
  return String(q.results.count)
}`

const q = (s: string): string => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
/** Vision keeps its compiled model in osascript's own cache, the one place of the home folder it may read.
 * No internet, no other program, no message to another app, nothing of the person's to read, one folder to write in. */
export const readerFence = (dir: string, home: string): string => `(version 1)
(allow default)
(deny network*)
(deny appleevent-send)
(deny process-exec*)
(allow process-exec* (literal "/usr/bin/osascript"))
(deny file-write*)
(allow file-write* (subpath ${q(dir)}) (literal "/dev/null"))
(deny file-read-data (subpath ${q(home)}) (subpath "/Volumes") (subpath "/private/tmp"))
(allow file-read-data (subpath ${q(dir)}) (subpath ${q(join(home, 'Library/Caches/com.apple.osascript'))}))`

export interface Paper {
  text: string
  pages: number
  /** Read from a picture: letters may be wrong. */
  scan?: boolean
  locked?: boolean
  /** Not all of it was read. */
  part?: boolean
  picture?: Buffer
  /** Only some of its fields were taken: what else it says nobody has seen. */
  fields?: true
}

/**
 * Vision compiles its model on first use into a cache the fence may read and not write: with none there (a new Mac,
 * a cleaned one) every picture reads as empty. It is filled by reading a small picture of our own, outside the
 * fence; a stranger's paper is only ever read inside.
 */
let warming: Promise<void> | undefined
/** On a busy Mac one picture took 37 seconds, on an idle one a quarter of a second. */
const READ_MS = 50_000
/** For one paper with everything: a paper made to hang the reader holds the run up no longer. */
const PAPER_MS = 120_000
/** Asked before each new try: the cache can be cleaned at any time, and when it is there this takes a moment. */
export const warmReader = (): Promise<void> =>
  (warming ??= new Promise((done) =>
    execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', WARM], { timeout: READ_MS }, () => {
      warming = undefined
      done()
    })
  ))

/** null: it is no such file, or a damaged one. 'failed': the reader gave up, which says nothing about the paper. */
export async function openPaper(data: Buffer, kind: Kind, warm: () => Promise<void> = warmReader, signal?: AbortSignal): Promise<Paper | 'failed' | null> {
  return again((ms) => openOnce(data, kind, Math.min(ms, READ_MS), signal), warm, signal)
}
export type Opened = { paper: Paper; failed?: boolean } | 'failed' | null
/** An empty picture is empty when it reads so twice; a reader that failed is made ready again and asked up to four times, within `limit`. */
export async function again(once: (ms: number) => Promise<Opened>, warm: () => Promise<void>, signal?: AbortSignal, limit = PAPER_MS): Promise<Paper | 'failed' | null> {
  const until = Date.now() + limit
  const left = (): number => until - Date.now()
  let empty = 0
  for (let i = 0; i < 4 && left() > 0; i++) {
    const p = await once(left())
    if (p === null) return null
    if (p !== 'failed' && !p.failed && (!p.paper.scan || p.paper.text.trim() || empty++)) return p.paper
    if (signal?.aborted) break
    if (i < 3 && left() > 0) {
      let t: NodeJS.Timeout | undefined
      await Promise.race([warm(), new Promise((r) => (t = setTimeout(r, left())))])
      clearTimeout(t)
    }
  }
  return 'failed'
}
async function openOnce(data: Buffer, kind: Kind, ms: number, signal?: AbortSignal): Promise<Opened> {
  if (kind === 'xml' || kind === 'csv') return { paper: { text: kind === 'xml' ? xmlWords(data.toString('utf8')) : data.toString('utf8').slice(0, 60_000), pages: 1, ...(kind === 'xml' ? { fields: true as const } : {}), ...(kind === 'csv' && data.length > 60_000 ? { part: true } : {}) } }
  if (process.platform !== 'darwin') return { paper: { text: '', pages: 1 } }
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'superagent-paper-')))
  const [file, small, large] = [`in.${kind}`, 'small.jpg', 'large.jpg'].map((n) => join(dir, n))
  try {
    writeFileSync(file, data, { mode: 0o600 })
    const said = await new Promise<string>((done) =>
      execFile(
        '/usr/bin/sandbox-exec',
        ['-p', readerFence(dir, realpathSync.native(homedir())), '/usr/bin/osascript', '-l', 'JavaScript', '-e', SCRIPT, file, kind, small, large],
        { timeout: ms, signal, maxBuffer: 4 * 1024 * 1024, cwd: dir, env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir } },
        (_err, out) => done(String(out ?? ''))
      )
    )
    if (!said.trim()) return 'failed'
    const r = JSON.parse(said) as { ok?: boolean; failed?: boolean; pages?: number; text?: string; scan?: boolean; locked?: boolean; part?: boolean }
    if (!r.ok) return null
    const picture = existsSync(small) ? readFileSync(small) : undefined
    return { ...(r.failed ? { failed: true } : {}), paper: { text: String(r.text ?? ''), pages: Number(r.pages) || 1, ...(r.scan ? { scan: true } : {}), ...(r.locked ? { locked: true } : {}), ...(r.part ? { part: true } : {}), ...(picture && picture.length < 260_000 ? { picture } : {}) } }
  } catch {
    return 'failed'
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** An e-invoice says in its own fields what a paper prints: put into the words the rules know. */
export function xmlWords(xml: string): string {
  const one = (re: RegExp): string => re.exec(xml)?.[1]?.trim() ?? ''
  const P = '(?:[\\w-]+:)?'
  const el = (path: string[]): string => one(new RegExp(path.map((p) => `<${P}${p}(?:\\s[^>]*)?>`).join('[\\s\\S]*?') + '\\s*([^<]*)<', 'i'))
  const day = (el(['IssueDate']) || el(['IssueDateTime', 'DateTimeString'])).replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
  const cur = el(['DocumentCurrencyCode']) || el(['InvoiceCurrencyCode'])
  const cash = (s: string): string => (/^-?\d+(\.\d+)?$/.test(s) ? Number(s).toFixed(2) : '')
  const total = cash(el(['TaxInclusiveAmount']) || el(['GrandTotalAmount']))
  const tax = cash(el(['TaxTotal', 'TaxAmount']) || el(['TaxTotalAmount']))
  const number = /<(?:[\w-]+:)?ExchangedDocument[\s>]/.test(xml) ? el(['ExchangedDocument', 'ID']) : el(['ID'])
  const seller = el(['SellerTradeParty', 'Name']) || el(['AccountingSupplierParty', 'RegistrationName']) || el(['AccountingSupplierParty', 'Name'])
  // It says what it is by its root or its code: 381 and its like are credit notes, 384 corrects an invoice.
  const code = el(['InvoiceTypeCode']) || el(['ExchangedDocument', 'TypeCode'])
  const title = new RegExp(`<${P}CreditNote[\\s>]`).test(xml) || /^(81|83|261|381|396|532)$/.test(code) ? 'Credit note' : code === '384' ? 'Corrected invoice' : 'Invoice'
  return [seller, title, number && `Invoice number ${number}`, day && `${title === 'Credit note' ? title : 'Invoice'} date ${day}`, tax && `VAT ${tax} ${cur}`, total && `Invoice total ${total} ${cur}`].filter(Boolean).join('\n')
}

/** Asks the model that has no tools; null when there is none or it says nothing usable. */
export type Ask = (prompt: string) => Promise<string | null>

/** All that two files of one invoice may differ in: a line that says only this. Nothing longer, and no list of wordings. */
const HARMLESS = /^(?:copy|kopie|copie|(?:page|seite|sheet|blatt|feuille) \d{1,3}(?: (?:of|von|de|\/) \d{1,3})?)$/i
export const wordsOf = (text: string): string => createHash('sha256').update(text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l && !HARMLESS.test(l)).join('\n')).digest('hex')

export async function readPaper(p: Paper, ask: Ask, mailed?: string): Promise<Facts> {
  if (p.locked) return { doubts: [{ of: 'unread', say: 'It has a password, so nobody could read it.' }] }
  if (p.text.trim().length < 20) return { doubts: [{ of: 'unread', say: 'Nothing on it could be read.' }] }
  const said = await ask(readQuestion(p.text, randomUUID())).catch(() => null)
  const f = withPayee(settle(p.text, toProposal(said), mailed), payeeOf(said))
  if (p.scan) f.doubts.push({ of: 'scan', say: 'Read from a picture. Check the numbers.' })
  if (p.part || p.text.length > ASKED) f.doubts.push({ of: 'part', say: p.pages > 1 ? `It has ${p.pages} pages and not all were read. Check the numbers.` : 'It is very long and not all of it was read. Check the numbers.' })
  return p.scan || p.part || p.fields || p.text.length > ASKED ? f : { ...f, words: wordsOf(p.text) }
}
