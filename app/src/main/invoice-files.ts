import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, copyFileSync, fsyncSync, linkSync, lstatSync, openSync, readdirSync, realpathSync, rmSync, writeSync } from 'node:fs'
import { basename, join } from 'node:path'
import { cleanCompany } from '../shared/invoice-facts'
import { readIn } from './invoice-place'

/**
 * Where invoices are put: only into the folder the person chose, only what is really a PDF, a picture,
 * an e-invoice or a table, under a name made here, and never over something that is there. No Electron.
 */
export type Kind = 'pdf' | 'png' | 'jpg' | 'xml' | 'csv'

/** What the bytes are, whatever anybody calls them. Null: not something to keep. */
export function kindOf(b: Buffer): Kind | null {
  if (b.length < 20 || b.length > 20 * 1024 * 1024) return null
  if (b.subarray(0, 5).toString('latin1') === '%PDF-') return b.subarray(-2048).includes('%%EOF') ? 'pdf' : null
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg'
  if (b.includes(0)) return null
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(b)
  } catch {
    return null
  }
  const start = text.trimStart()
  if (start.startsWith('<')) {
    // An e-invoice (UBL or CII) by its root. No web page, no drawing, nothing that brings a DOCTYPE or a style sheet along.
    const root = /^(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<([\w-]+:)?(Invoice|CreditNote|CrossIndustryInvoice)[\s>]/.exec(start)
    return root && !/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet|<([\w-]+:)?script/i.test(text) ? 'xml' : null
  }
  return /<[a-z!/]/i.test(start) || !safeTable(start) ? null : 'csv'
}

/** More than this is no table of one invoice: refused, never looked at in part. */
export const TABLE = { bytes: 2 * 1024 * 1024, rows: 20_000, columns: 200, cell: 5_000 }
const NUMBER = /^[+-]?\d[\d\s.,'’]*%?( ?([A-Z]{3}|[€$£]))?$/
/** What a spreadsheet would take for a sum to work out, whatever stands before it. */
const runs = (cell: string): boolean => {
  const c = cell.replace(/^[\s\u0000-\u0020\u00a0\u200b-\u200f\u2060\ufeff'"]+/, '')
  return /^[=@＝＠|]/.test(c) || (/^[+\-＋－−]/.test(c) && !/^[+-]$/.test(c.trim()) && !NUMBER.test(c.trim()))
}
/** The cells one way of cutting gives; null: not a table that way, or too large. */
function cellsOf(text: string, sep: string): string[][] | null {
  const rows: string[][] = [[]]
  let cell = ''
  let quoted = false
  const end = (): boolean => {
    const row = rows[rows.length - 1]
    if (cell.length > TABLE.cell || row.length >= TABLE.columns) return false
    row.push(cell)
    cell = ''
    return true
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (text[i + 1] === '"') cell += text[++i]
      else quoted = false
    } else if (c === '"' && !cell.trim()) {
      cell = ''
      quoted = true
    } else if (c === sep) {
      if (!end()) return null
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++
      if (!end() || rows.length > TABLE.rows) return null
      rows.push([])
    } else cell += c
  }
  return !quoted && end() ? rows : null
}
/** The person's spreadsheet may be told by the file itself where to cut. */
const OWN_CUT = /^[\s"'\ufeff]*sep\s*=/i
/** An old format (SYLK) by its first letters, whatever the file is called: sums in it need no "=". A plain table may start so too; it is refused and named. */
const SYLK = /^[\s"'\ufeff]*(ID|[Ii][Dd](?!\p{L}))/u
/**
 * Every cell of the whole file, cut at each sign a spreadsheet might cut at (which one it takes depends on the
 * person's country): none may be something it would run. One that cannot be cut cleanly is not kept.
 * Programs do not agree on where a quote begins (` "a,=1+1"` is two cells to some), so no quote is believed: whatever
 * stands behind any separator or line end is looked at as if a cell began there, since in every program one can only begin there.
 */
export function safeTable(text: string): boolean {
  if (Buffer.byteLength(text) > TABLE.bytes) return false
  if (OWN_CUT.test(text) || SYLK.test(text) || text.split(/[,;\t|\r\n\v\f\u0085\u2028\u2029]/).some(runs)) return false
  let table = false
  for (const sep of [',', ';', '\t', '|']) {
    const rows = cellsOf(text, sep)
    if (!rows) return false
    if (rows.some((r) => r.some(runs))) return false
    table ||= rows.length > 1 && rows[0].length > 1
  }
  return table
}

export const markOf = (b: Buffer): string => createHash('sha256').update(b).digest('hex').slice(0, 24)

/** The chosen folder as it really is. Refused: not a folder, the home folder itself, a system place, an app or a hidden place. */
export function realFolder(path: string, home: string): string | null {
  try {
    const real = realpathSync.native(path)
    if (!lstatSync(real).isDirectory()) return null
    const homeReal = realpathSync.native(home)
    if (real === homeReal || real === '/' || /^\/(System|Library|usr|bin|sbin|etc|private\/etc|Applications|dev|cores)(\/|$)/.test(real)) return null
    const inner = real.startsWith(`${homeReal}/`) ? real.slice(homeReal.length) : real
    return /\/(\.[^/]+|Library|Applications|[^/]+\.(app|photoslibrary|bundle))(\/|$)/.test(inner) ? null : real
  } catch {
    return null
  }
}

/** "2026-12-03 Northwind Cloud 7F3A-0012.pdf" */
export function nameFor(f: { date?: string; month: string; company: string; number?: string }, kind: Kind): string {
  const company = cleanCompany(f.company).replace(/[.\s]+$/, '') || 'Unknown'
  const number = (f.number ?? '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
  return `${[f.date ?? f.month, company, number].filter(Boolean).join(' ')}.${kind}`
}

/**
 * Its name in the zip for the accountant: always one made here, with the ending of what it really is, whatever it is
 * called in the folder. Ours there already (perhaps with a " (2)") stays the same. `used`: the names given so far.
 */
export function zipName(f: Parameters<typeof nameFor>[0], kind: Kind, inFolder: string, used: Set<string>): string {
  const made = nameFor(f, kind)
  const stem = made.slice(0, -kind.length - 1)
  const ours = inFolder.startsWith(stem) && /^( \(\d{1,3}\))?$/.test(inFolder.slice(stem.length, -kind.length - 1)) && inFolder.endsWith(`.${kind}`)
  let name = ours ? inFolder : made
  for (let i = 2; used.has(name.normalize('NFC').toLowerCase()); i++) name = `${stem} (${i}).${kind}`
  used.add(name.normalize('NFC').toLowerCase())
  return name
}

/** Written whole under a name of its own, then given its real one only if nothing has that: never over a file, never half. Its name. */
export function putFile(dir: string, name: string, data: Buffer): string {
  const part = partName()
  const fd = openSync(join(dir, part), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
  try {
    for (let at = 0; at < data.length; ) at += writeSync(fd, data, at)
    fsyncSync(fd)
  } catch (e) {
    rmSync(join(dir, part), { force: true })
    throw e
  } finally {
    closeSync(fd)
  }
  return nameIt(dir, part, name)
}
export const partName = (): string => `.superagent-${randomUUID()}.part`
/** Gives a finished part its real name; the part is gone afterwards, whatever happens. */
export function nameIt(dir: string, part: string, name: string): string {
  const from = join(dir, part)
  try {
    if (basename(name) !== name || name.startsWith('.')) throw new Error('Not a file name')
    const dot = name.lastIndexOf('.')
    for (let i = 1; i < 500; i++) {
      const to = i === 1 ? name : `${name.slice(0, dot)} (${i})${name.slice(dot)}`
      try {
        linkSync(from, join(dir, to))
        return to
      } catch (e) {
        const { code } = e as NodeJS.ErrnoException
        if (code === 'EEXIST') continue
        // A disk without hard links (a USB stick): copied there, still never over anything.
        if (!['ENOTSUP', 'EPERM', 'EOPNOTSUPP', 'EMLINK'].includes(code ?? '')) throw e
        copyFileSync(from, join(dir, to), constants.COPYFILE_EXCL)
        return to
      }
    }
    throw new Error('Too many files with that name')
  } finally {
    rmSync(from, { force: true })
  }
}

/** The plain files in there, without the hidden ones. */
export const plainFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && !e.name.startsWith('.')).map((e) => e.name)
/** What a person sees in there, with whether it is a plain file. */
export const savedFiles = (dir: string): { name: string; plain: boolean }[] => readdirSync(dir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.')).map((e) => ({ name: e.name, plain: e.isFile() }))
/** The very same file is there already, from an earlier run or put there by the person: its name. */
export function sameIn(dir: string, data: Buffer): string | undefined {
  const mark = markOf(data)
  return plainFiles(dir).find((n) => {
    const b = lstatSync(join(dir, n)).size === data.length ? readIn(dir, n, data.length) : undefined
    return !!b && markOf(b) === mark
  })
}

/** The Mac's mark for "came from elsewhere": it checks such a file before it opens it. */
export const markFromWeb = (file: string): Promise<void> =>
  new Promise((done) => {
    if (process.platform !== 'darwin') return done()
    const at = Math.floor(Date.now() / 1000).toString(16)
    execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', `0083;${at};Superagent;${randomUUID().toUpperCase()}`, file], () => done())
  })

/** One cell: quoted, and never something a spreadsheet would run. */
const cell = (v: string): string => `"${(/^[=+\-@\t\r]/.test(v) && !/^-\d+(\.\d+)?$/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`
export const csv = (rows: string[][]): Buffer => Buffer.from('\ufeff' + rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n', 'utf8')
