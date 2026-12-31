import { randomBytes } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, truncateSync, writeFileSync, writeSync } from 'node:fs'
import { join } from 'node:path'
import { loudness, MINUTES_LISTS, RATE, type Line, type Meeting, type MeetingHit, type MeetingRow, type OpenTodo } from '../../shared/meetings'

/**
 * Meetings on disk, one folder each inside the app's own folder: `meeting.json`, `words.jsonl` (one
 * finished stretch per line, only ever added to) and the sound. No Electron here: tests use real folders.
 */

const ID = /^[a-z0-9-]{4,60}$/
/** 0 when it is not there. Any other trouble is thrown: unreadable is not empty. */
export function sizeOf(path: string): number {
  try {
    return statSync(path).size
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw e
  }
}
export const isMeetingId = (s: unknown): s is string => typeof s === 'string' && ID.test(s)

/** The transcript is there and cannot be read: not the same as nothing said. */
export class WordsUnread extends Error {}

export class MeetingStore {
  private kept = new Map<string, Meeting>()
  private words = new Map<string, Line[]>()
  /** The last line on disk is cut: the next one starts on its own. */
  private torn = new Set<string>()
  constructor(readonly root: string) {}

  /** What is kept in memory goes; the disk is read again. */
  forget(): void {
    this.kept.clear()
    this.words.clear()
    this.torn.clear()
  }

  dir(id: string): string {
    if (!isMeetingId(id)) throw new Error('No such meeting')
    return join(this.root, id)
  }
  path(id: string, file: string): string {
    return join(this.dir(id), file)
  }

  create(m: Omit<Meeting, 'id'>, id = `${new Date(m.startedAt).toISOString().slice(0, 10)}-${randomBytes(4).toString('hex')}`): Meeting {
    mkdirSync(this.dir(id), { recursive: true, mode: 0o700 })
    const made = { id, ...m }
    try {
      this.save(made)
    } catch (e) {
      rmSync(this.dir(id), { recursive: true, force: true })
      throw e
    }
    return made
  }

  save(m: Meeting): void {
    // Whole or not at all: a full disk or a crash never leaves half a meeting.
    const to = this.path(m.id, 'meeting.json')
    writeFileSync(`${to}.new`, JSON.stringify(m), { mode: 0o600 })
    renameSync(`${to}.new`, to)
    // Only now: what is shown is what a restart would find.
    this.kept.set(m.id, m)
  }
  change(id: string, set: Partial<Meeting>): Meeting | undefined {
    const m = this.get(id)
    if (!m) return undefined
    const next = { ...m, ...set }
    for (const k of Object.keys(set) as (keyof Meeting)[]) if (set[k] === undefined) delete next[k]
    this.save(next)
    return next
  }

  get(id: string): Meeting | undefined {
    if (!isMeetingId(id)) return undefined
    const have = this.kept.get(id)
    if (have) return have
    try {
      const m = JSON.parse(readFileSync(this.path(id, 'meeting.json'), 'utf8')) as Meeting
      if (m?.id !== id || typeof m.startedAt !== 'number') return undefined
      this.kept.set(id, m)
      return m
    } catch {
      return undefined
    }
  }

  all(): Meeting[] {
    let names: string[] = []
    try {
      names = readdirSync(this.root)
    } catch {
      // none yet
    }
    return names.flatMap((n) => this.get(n) ?? []).sort((a, b) => b.startedAt - a.startedAt)
  }

  /** Throws `WordsUnread` rather than say that nothing was said. */
  lines(id: string): Line[] {
    const have = this.words.get(id)
    if (have) return have
    const out: Line[] = []
    let raw = ''
    try {
      raw = readFileSync(this.path(id, 'words.jsonl'), 'utf8')
    } catch (e) {
      // Not there: nothing said yet. Anything else is not kept, so the next look tries again.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new WordsUnread(String(e))
    }
    if (raw && !raw.endsWith('\n')) this.torn.add(id)
    for (const l of raw.split('\n')) {
      if (!l) continue
      try {
        const x = JSON.parse(l) as Line
        if (typeof x.text === 'string') out.push(x)
      } catch {
        // The last one, cut by a crash: its words are heard again.
      }
    }
    this.words.set(id, out)
    return out
  }
  addLine(id: string, line: Line): number {
    const all = this.lines(id)
    const p = this.path(id, 'words.jsonl')
    const before = sizeOf(p)
    try {
      appendFileSync(p, `${this.torn.has(id) ? '\n' : ''}${JSON.stringify(line)}\n`, { mode: 0o600 })
    } catch (e) {
      // Half of it may be there: taken back, or else the next one starts on its own.
      try {
        if (sizeOf(p) > before) truncateSync(p, before)
      } catch {
        this.torn.add(id)
      }
      throw e
    }
    this.torn.delete(id)
    all.push(line)
    return all.length - 1
  }
  clearLines(id: string): void {
    rmSync(this.path(id, 'words.jsonl'), { force: true })
    this.words.delete(id)
  }

  /** The sound and the words go with it: the folder is all there is. */
  remove(id: string): void {
    rmSync(this.dir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    this.kept.delete(id)
    this.words.delete(id)
  }

  rows(): MeetingRow[] {
    return this.all().map(({ id, title, startedAt, seconds, source, step, problem, minutes }) => ({
      id, title, startedAt, seconds, source, step, problem,
      todos: minutes?.todos.length ?? 0,
      open: minutes?.todos.filter((t) => !t.done).length ?? 0,
      decisions: minutes?.decisions.length ?? 0,
      line: minutes?.summary[0]?.text ?? ''
    }))
  }
  openTodos(): OpenTodo[] {
    return this.all().flatMap((m) => (m.minutes?.todos ?? []).filter((t) => !t.done).map((t) => ({ ...t, meeting: m.id, title: m.title, startedAt: m.startedAt })))
  }

  /** Every word typed has to be in the same line, title or point. */
  search(q: string, most = 60): MeetingHit[] {
    const want = q.toLowerCase().split(/\s+/).filter(Boolean)
    if (!want.length) return []
    const has = (s: string): boolean => {
      const t = s.toLowerCase()
      return want.every((w) => t.includes(w))
    }
    const hits: MeetingHit[] = []
    for (const m of this.all()) {
      const at = { id: m.id, title: m.title, startedAt: m.startedAt }
      const found: MeetingHit[] = []
      if (has(m.title)) found.push({ ...at, text: m.minutes?.summary[0]?.text ?? '' })
      for (const k of MINUTES_LISTS) for (const i of m.minutes?.[k] ?? []) if (has([i.text, i.who, i.due].filter(Boolean).join(' '))) found.push({ ...at, text: i.text, line: i.at[0] })
      let lines: Line[] = []
      try {
        lines = this.lines(m.id)
      } catch {
        // Said on its page; the other meetings are still searched.
      }
      lines.forEach((l, line) => {
        if (found.length < 6 && has(l.text)) found.push({ ...at, text: l.text, line })
      })
      hits.push(...found.slice(0, 6))
      if (hits.length >= most) break
    }
    return hits.slice(0, most)
  }
}

// --- the sound while it is recorded: a .wav that is right at every moment ---------------------

const HEAD = 44
/** Whether a recording's file holds any sound at all. */
export const holdsSound = (path: string): boolean => sizeOf(path) > HEAD + 1
function wavHead(bytes: number): Buffer {
  const h = Buffer.alloc(HEAD)
  h.write('RIFF', 0)
  h.writeUInt32LE(36 + bytes, 4)
  h.write('WAVEfmt ', 8)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(RATE, 24)
  h.writeUInt32LE(RATE * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write('data', 36)
  h.writeUInt32LE(bytes, 40)
  return h
}
const HEAD_EVERY = RATE * 2 * 5

/** 16 kHz, one channel, 16 bit. Written as it comes; its header is brought up to date every five seconds. */
export class WavFile {
  private fd: number
  private headed = 0
  bytes = 0
  constructor(readonly path: string) {
    this.fd = openSync(path, 'wx+', 0o600)
    writeSync(this.fd, wavHead(0), 0, HEAD, 0)
  }
  add(pcm: Uint8Array): void {
    // A short write must not shift every later sample by a byte.
    let at = 0
    while (at < pcm.byteLength) at += writeSync(this.fd, pcm, at, pcm.byteLength - at, HEAD + this.bytes + at)
    this.bytes += pcm.byteLength
    if (this.bytes - this.headed >= HEAD_EVERY) this.head()
  }
  private head(): void {
    writeSync(this.fd, wavHead(this.bytes), 0, HEAD, 0)
    this.headed = this.bytes
  }
  get seconds(): number {
    return this.bytes / 2 / RATE
  }
  close(): void {
    this.head()
    closeSync(this.fd)
  }
}

/** After a crash the header can be five seconds old: the file's own length says what is there. */
export function mendWav(path: string): number {
  const fd = openSync(path, 'r+')
  try {
    const bytes = Math.max(0, fstatSync(fd).size - HEAD) & ~1
    writeSync(fd, wavHead(bytes), 0, HEAD, 0)
    return bytes / 2 / RATE
  } finally {
    closeSync(fd)
  }
}

/** Samples of our own .wav from one second to another, as the speech engines want them. */
export function readWav(path: string, from: number, to: number): Float32Array {
  const fd = openSync(path, 'r')
  try {
    const have = Math.max(0, fstatSync(fd).size - HEAD) >> 1
    const a = Math.min(have, Math.max(0, Math.round(from * RATE)))
    const b = Math.min(have, Math.max(a, Math.round(to * RATE)))
    const buf = Buffer.alloc((b - a) * 2)
    let got = 0
    while (got < buf.length) {
      const n = readSync(fd, buf, got, buf.length - got, HEAD + a * 2 + got)
      if (!n) break
      got += n
    }
    const out = new Float32Array(got >> 1)
    for (let i = 0; i < out.length; i++) out[i] = buf.readInt16LE(i * 2) / 32768
    return out
  } finally {
    closeSync(fd)
  }
}

export const LEVELS_MAX = 480
/** The whole meeting in at most 480 bars. */
export function levelsOf(path: string, seconds: number): number[] {
  const n = Math.min(LEVELS_MAX, Math.max(1, Math.floor(seconds)))
  const step = seconds / n
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    // Two seconds of each stretch are enough for its picture, and an hour is read in no time.
    const f = readWav(path, i * step, i * step + Math.min(step, 2))
    out.push(loudness(Int16Array.from(f, (x) => x * 32767)))
  }
  return out
}

export const soundThere = (s: MeetingStore, m: Meeting): string | null => {
  const p = m.sound && s.path(m.id, m.sound)
  return p && existsSync(p) ? p : null
}
