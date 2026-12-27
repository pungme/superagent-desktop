/**
 * How much one app may keep, counted once for both sides: the page's own store (preload/user-app.ts)
 * refuses what main (main/user-app-files.ts) would refuse, where the page can still say so. They
 * used to count differently, and a whole batch could be dropped without a word.
 */
export const DATA_LIMITS = {
  dataBytes: 5 * 1024 * 1024,
  dataKeys: 5000,
  keyLength: 300
} as const

/** The length in UTF-8, as it is written to disk. */
export function utf8Bytes(s: string): number {
  let n = s.length
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c < 0x80) continue
    if (c < 0x800) n += 1
    else if (c >= 0xd800 && c < 0xdc00 && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 2
      i++
    } else n += 2
  }
  return n
}
/** The braces of the file, and for each entry its quotes, colon and comma. */
export const EMPTY_BYTES = 2
export const entryBytes = (key: string, text: string): number =>
  utf8Bytes(key) + utf8Bytes(text) + 8
export const goodKey = (k: string): boolean => !!k && k.length <= DATA_LIMITS.keyLength

/** An app's entries as its page holds them, and what changed since they were last sent. */
export class PageStore {
  private kept: Map<string, string>
  private bytes: number
  private dirty = new Set<string>()
  constructor(start: Record<string, string>) {
    this.kept = new Map(Object.entries(start))
    this.bytes = [...this.kept].reduce((n, [k, v]) => n + entryBytes(k, v), EMPTY_BYTES)
  }
  get(key: string): string | undefined {
    return this.kept.get(key)
  }
  keys(): string[] {
    return [...this.kept.keys()]
  }
  /** True when something changed. Throws what the page can show. */
  put(key: string, text: string): boolean {
    if (!goodKey(key)) throw new Error('A key is 1 to 300 characters')
    const old = this.kept.get(key)
    if (old === text) return false
    const next = this.bytes - (old === undefined ? 0 : entryBytes(key, old)) + entryBytes(key, text)
    if (next > DATA_LIMITS.dataBytes) throw new Error('This app is full: it can keep 5 MB')
    if (old === undefined && this.kept.size >= DATA_LIMITS.dataKeys)
      throw new Error(`This app is full: it can keep ${DATA_LIMITS.dataKeys} entries`)
    this.bytes = next
    this.kept.set(key, text)
    this.dirty.add(key)
    return true
  }
  drop(key: string): boolean {
    const old = this.kept.get(key)
    if (old === undefined) return false
    this.bytes -= entryBytes(key, old)
    this.kept.delete(key)
    this.dirty.add(key)
    return true
  }
  /** What to send, once. */
  changes(): [string, string | null][] {
    const out = [...this.dirty].map((k): [string, string | null] => [k, this.kept.get(k) ?? null])
    this.dirty.clear()
    return out
  }
}
