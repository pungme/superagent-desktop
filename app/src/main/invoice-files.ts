import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, writeSync } from 'node:fs'
import { basename, join } from 'node:path'
import { crc32, deflateRawSync } from 'node:zlib'
import { cleanCompany } from '../shared/invoice-facts'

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
  const rows = start.split(/\r?\n/).filter(Boolean).slice(0, 5000)
  const sep = [',', ';', '\t'].find((s) => rows.length > 1 && rows[0].split(s).length > 1)
  if (!sep) return null
  // A cell that a spreadsheet would run.
  const runs = rows.some((r) => r.split(sep).some((c) => /^\s*"?\s*(=|@|[+-](?![\d.,\s]))/.test(c)))
  return runs || /<[a-z!/]/i.test(start) ? null : 'csv'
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

/** The month's own folder in it. A link there is never followed. */
export function monthFolder(folder: string, month: string): string {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Not a month')
  const dir = join(folder, month)
  if (!existsSync(dir)) mkdirSync(dir)
  if (!lstatSync(dir).isDirectory()) throw new Error(`${month} in that folder is not a folder`)
  return dir
}

/** "2026-12-03 Northwind Cloud 7F3A-0012.pdf" */
export function nameFor(f: { date?: string; month: string; company: string; number?: string }, kind: Kind): string {
  const company = cleanCompany(f.company).replace(/[.\s]+$/, '') || 'Unknown'
  const number = (f.number ?? '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30)
  return `${[f.date ?? f.month, company, number].filter(Boolean).join(' ')}.${kind}`
}

/** Written whole under a name of its own, then given its real one only if nothing has that: never over a file, never half. */
export function putFile(dir: string, name: string, data: Buffer): string {
  if (basename(name) !== name || name.startsWith('.')) throw new Error('Not a file name')
  const part = join(dir, `.superagent-${randomUUID()}.part`)
  const fd = openSync(part, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
  try {
    try {
      for (let at = 0; at < data.length; ) at += writeSync(fd, data, at)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    const dot = name.lastIndexOf('.')
    for (let i = 1; i < 500; i++) {
      const file = join(dir, i === 1 ? name : `${name.slice(0, dot)} (${i})${name.slice(dot)}`)
      try {
        linkSync(part, file)
        return file
      } catch (e) {
        const { code } = e as NodeJS.ErrnoException
        if (code === 'EEXIST') continue
        // A disk without hard links (a USB stick): made fresh there, still never over anything.
        if (!['ENOTSUP', 'EPERM', 'EOPNOTSUPP', 'EMLINK'].includes(code ?? '')) throw e
        const to = openSync(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
        try {
          for (let at = 0; at < data.length; ) at += writeSync(to, data, at)
        } finally {
          closeSync(to)
        }
        return file
      }
    }
    throw new Error('Too many files with that name')
  } finally {
    rmSync(part, { force: true })
  }
}

/** The very same file is there already, from an earlier run or put there by the person. */
export function sameIn(dir: string, data: Buffer): string | undefined {
  const mark = markOf(data)
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && !e.name.startsWith('.'))
    .map((e) => join(dir, e.name))
    .find((p) => lstatSync(p).size === data.length && markOf(readFileSync(p)) === mark)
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

/** A plain zip of a few files, by their bare names. */
export function zip(files: { name: string; data: Buffer }[], at = new Date()): Buffer {
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1)
  const day = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate()
  const parts: Buffer[] = []
  const list: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const name = Buffer.from(basename(f.name), 'utf8')
    const body = deflateRawSync(f.data)
    const h = Buffer.alloc(26)
    // Version 2.0, names in UTF-8, deflate.
    h.writeUInt16LE(20, 0)
    h.writeUInt16LE(0x0800, 2)
    h.writeUInt16LE(8, 4)
    h.writeUInt16LE(time, 6)
    h.writeUInt16LE(day, 8)
    h.writeUInt32LE(crc32(f.data), 10)
    h.writeUInt32LE(body.length, 14)
    h.writeUInt32LE(f.data.length, 18)
    h.writeUInt16LE(name.length, 22)
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), h, name, body)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    list.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), h, tail, name)
    offset += 30 + name.length + body.length
  }
  const dir = Buffer.concat(list)
  const end = Buffer.alloc(18)
  end.writeUInt16LE(files.length, 4)
  end.writeUInt16LE(files.length, 6)
  end.writeUInt32LE(dir.length, 8)
  end.writeUInt32LE(offset, 12)
  return Buffer.concat([...parts, dir, Buffer.from('PK\x05\x06', 'latin1'), end])
}
