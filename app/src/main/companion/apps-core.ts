import { createHash } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { APP_SCHEME } from '../../shared/user-apps'
import { DATA_LIMITS, goodKey } from '../../shared/user-app-data'
import type { WireAppFile, WireAppOpen } from '../../shared/companion-protocol'
import { applyData, listSource, readAppFile, type AppData } from '../user-app-files'

/**
 * The person's own apps on their phone, the part without Electron (tests run it on real folders):
 * what a page weighs, its pieces, and the one rule for saving. An app usually keeps its whole list
 * under one key, so "the last one wins" would lose entries: a phone names the value it started from,
 * and nothing else is ever written over.
 */

/** One answer carries at most this much, before it is written as text and sealed (fit-frame.ts: 1,000,000). */
export const PIECE_BYTES = 240_000
/** A save comes in parts of at most this many letters... */
export const PART_CHARS = 200_000
/** ...and as many of them as the largest store needs, written as JSON (every letter escaped once). */
export const MAX_PARTS = Math.ceil((DATA_LIMITS.dataBytes * 2.2) / PART_CHARS)

export const hashOf = (b: string | Buffer): string =>
  createHash('sha256').update(b).digest('hex').slice(0, 32)

/** Of what an app keeps. Every change makes a new object (applyData), so one is hashed once. */
const revs = new WeakMap<AppData, string>()
export function dataRev(d: AppData): string {
  let r = revs.get(d)
  if (!r) revs.set(d, (r = hashOf(JSON.stringify(d))))
  return r
}

/**
 * What an app keeps, with no half letters in it. JavaScript cuts an emoji in two without a word; no
 * reader of the phone's takes such text, so the whole of the app's entries would not open there. Two
 * names that become the same stay two.
 */
interface View {
  data: AppData
  /** The name on the phone -> its name here, where the two differ. */
  names: Map<string, string>
}
const views = new WeakMap<AppData, View>()
function viewOf(d: AppData): View {
  const have = views.get(d)
  if (have) return have
  const view: View = { data: d, names: new Map() }
  if (Object.entries(d).some(([k, v]) => !k.isWellFormed() || !v.isWellFormed())) {
    view.data = Object.fromEntries(Object.entries(d).filter(([k]) => k.isWellFormed()).map(([k, v]) => [k, v.toWellFormed()]))
    for (const [k, v] of Object.entries(d)) {
      if (k.isWellFormed()) continue
      let name = k.toWellFormed()
      while (Object.hasOwn(view.data, name)) name += '\ufffd'
      view.data[name] = v.toWellFormed()
      view.names.set(name, k)
    }
  }
  views.set(d, view)
  return view
}
/** Only for the phone's eyes: the app here goes on asking for its own names. */
export const wellFormed = (d: AppData): AppData => viewOf(d).data

const address = (id: string, path: string): string =>
  `${APP_SCHEME}://${id}/${path.split('/').map(encodeURIComponent).join('/')}`

interface Page {
  sig: string
  rev: string
  files: WireAppFile[]
}
const pages = new Map<string, Page>()

/** The files of a page and their fingerprints; read again only when one of them changed. */
export function pageOf(id: string, filesDir: string): Page | 'empty' | 'big' {
  const { files, over } = listSource(filesDir)
  if (over) return 'big'
  if (!files.includes('index.html')) return 'empty'
  const sig = files
    .map((f) => {
      const st = lstatSync(join(filesDir, f), { throwIfNoEntry: false })
      return `${f}\0${st?.size}\0${st?.mtimeMs}\0${st?.ino}`
    })
    .join('\n')
  const have = pages.get(id)
  if (have?.sig === sig) return have
  const out: WireAppFile[] = []
  for (const path of files) {
    const r = readAppFile(filesDir, id, address(id, path))
    // Too large to be served on the Mac either: the page finds it missing on both.
    if (r.ok) out.push({ path, type: r.type, size: r.body.length, hash: hashOf(r.body) })
  }
  const page = { sig, files: out, rev: hashOf(JSON.stringify(out)) }
  pages.set(id, page)
  return page
}

/** Everything the phone lacks, as far as one answer holds; the rest it asks for in pieces. */
export function openAnswer(
  id: string,
  filesDir: string,
  page: Page,
  data: AppData,
  have: { files: string[]; data?: string }
): WireAppOpen {
  let left = PIECE_BYTES
  const known = new Set(have.files)
  const text = JSON.stringify(data)
  const bytes = Buffer.byteLength(text)
  const rev = dataRev(data)
  const out: WireAppOpen = { page: page.rev, files: [], data: { rev, bytes } }
  if (have.data !== rev && bytes <= left) {
    out.data.text = text
    left -= bytes
  }
  // A page can have 300 of them: each file once, small ones with what is in them.
  out.files = page.files.map((f) => {
    if (known.has(f.hash) || f.size > left) return f
    const r = readAppFile(filesDir, id, address(id, f.path))
    if (!r.ok || hashOf(r.body) !== f.hash) return f
    left -= f.size
    known.add(f.hash)
    return { ...f, body: r.body.toString('base64') }
  })
  return out
}

/** One piece, or null when what it belongs to has changed since the phone began: it starts again. */
export function pieceOf(b: Buffer, hash: string, offset: number): { body: string; size: number } | null {
  if (hashOf(b) !== hash) return null
  return { body: b.subarray(offset, offset + PIECE_BYTES).toString('base64'), size: b.length }
}
export function filePiece(id: string, filesDir: string, path: string, hash: string, offset: number): ReturnType<typeof pieceOf> {
  const r = readAppFile(filesDir, id, address(id, path))
  return r.ok ? pieceOf(r.body, hash, offset) : null
}

/** `[key, value or null (removed), fingerprint of the value it started from or null (there was none)]` */
export type PhoneChange = [string, string | null, string | null]

export function readChanges(text: string): PhoneChange[] | null {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(raw) || raw.length > DATA_LIMITS.dataKeys * 2) return null
  const ok = raw.every(
    (c) =>
      Array.isArray(c) &&
      c.length === 3 &&
      typeof c[0] === 'string' &&
      goodKey(c[0]) &&
      (c[1] === null || typeof c[1] === 'string') &&
      (c[2] === null || typeof c[2] === 'string')
  )
  return ok ? (raw as PhoneChange[]) : null
}

export type Joined =
  | { ok: true; data: AppData; keys: string[] }
  | { ok: false; conflict: string[] }
  | { ok: false; full: true }

/**
 * A phone's changes on top of what is here now: all of them or none. The same save again (its answer
 * was lost on the way) finds its own values and is simply saved. The phone speaks of the entries as
 * it was shown them (wellFormed); only the ones it changed are written, under the names they have here.
 */
export function joinChanges(data: AppData, changes: PhoneChange[]): Joined {
  const conflict: string[] = []
  const todo: [string, string | null][] = []
  const shown = viewOf(data)
  for (const [key, value, from] of changes) {
    const now = Object.hasOwn(shown.data, key) ? shown.data[key] : null
    if (now === value) continue
    if ((now === null ? null : hashOf(now)) !== from) conflict.push(key)
    else todo.push([shown.names.get(key) ?? key, value])
  }
  if (conflict.length) return { ok: false, conflict }
  if (!todo.length) return { ok: true, data, keys: [] }
  const next = applyData(data, todo)
  return next.ok ? { ok: true, data: next.data, keys: todo.map(([k]) => k) } : { ok: false, full: true }
}

/**
 * What an older page on the Mac had for entries the phone changed too: for each its first version and
 * its newest few, all in the room one app has. `skipped`: how many versions did not stay.
 */
export interface Aside {
  entries: Record<string, string[]>
  skipped: number
}
const VERSIONS = 5
const jsonBytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v))
export function addAside(aside: Aside, late: [string, string][]): Aside {
  // Counted as it goes: a page can come with thousands of entries at once.
  const entries = { ...aside.entries }
  let { skipped } = aside
  let bytes = jsonBytes({ entries, skipped: 0 }) + 16
  const sizeOf = (key: string, list: string[]): number => (list.length ? jsonBytes(key) + jsonBytes(list) + 2 : 0)
  let changed = false
  for (const [key, value] of late) {
    const have = Object.hasOwn(entries, key) ? entries[key] : []
    if (have.includes(value)) continue
    changed = true
    const others = bytes - sizeOf(key, have)
    const fits = (l: string[]): boolean => others + sizeOf(key, l) <= DATA_LIMITS.dataBytes
    // The first is what the phone took the place of; of the rest the newest say most.
    let list = [...have, value]
    while (list.length > 2 && (list.length > VERSIONS || !fits(list))) list = [list[0], ...list.slice(2)]
    if (!fits(list)) list = have
    skipped += have.length + 1 - list.length
    if (list === have) continue
    entries[key] = list
    bytes = others + sizeOf(key, list)
  }
  return changed ? { entries, skipped } : aside
}
export function asideText(a: Aside): string {
  const lines = Object.entries(a.entries).flatMap(([k, list]) =>
    list.map((v, i) => `${k.slice(2)}${list.length > 1 ? ` (${i + 1} of ${list.length})` : ''}: ${v}`))
  return lines.join('\n')
}

/** Saves on their way in, one per phone: a new one takes the place of one that never ended. */
export class Parts {
  private on = new Map<string, { save: string; of: number; texts: string[]; at: number }>()
  /** The whole text once it is here; 'more' until then; null when a part is missing. */
  add(phone: string, save: string, part: number, of: number, text: string, now = Date.now()): string | 'more' | null {
    for (const [k, v] of this.on) if (now - v.at > 120_000) this.on.delete(k)
    if (part >= of || of > MAX_PARTS || text.length > PART_CHARS) return null
    let s = this.on.get(phone)
    if (part === 0) this.on.set(phone, (s = { save, of, texts: [], at: now }))
    // The same part again: its answer was lost.
    if (!s || s.save !== save || s.of !== of || part > s.texts.length) return null
    s.texts[part] = text
    s.at = now
    if (part < of - 1) return 'more'
    this.on.delete(phone)
    return s.texts.join('')
  }
}
