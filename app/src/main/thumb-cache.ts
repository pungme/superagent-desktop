/**
 * The pictures main has already made for the window, kept in memory.
 *
 * `files:thumbnail` decodes the whole file, scales it and encodes a JPEG, all on the main thread: a
 * Retina screenshot costs 30–100 ms. The window asks again every time a picture is drawn afresh (a
 * card re-made, a reply re-rendered, a chat scrolled back), and with 15 agents working that was most
 * of what main did: 31–66 % of its time in the app's own hot profiles of 2026-11-29, and main at
 * 50–98 % of a core. The answer for the same file (same path, size and mtime) at the same width is
 * the same, so it is made once and kept here, newest first, up to a budget in bytes.
 */
export interface Thumb {
  mediaType: string
  data: string
}

export class ThumbCache {
  private map = new Map<string, Thumb>()
  private bytes = 0
  hits = 0
  misses = 0

  constructor(
    private readonly maxBytes = 48 * 1024 * 1024,
    /** One picture larger than this is not kept: it would push out dozens of small ones. */
    private readonly maxEntry = 6 * 1024 * 1024
  ) {}

  /** The key for one file as it is now, at one width. A changed file has a new key. */
  static key(path: string, mtimeMs: number | string, size: number | string, width: number): string {
    return `${width}|${mtimeMs}|${size}|${path}`
  }

  get(key: string): Thumb | undefined {
    const v = this.map.get(key)
    if (!v) {
      this.misses++
      return undefined
    }
    this.hits++
    // Newest last: Map keeps insertion order, so the first key is the oldest.
    this.map.delete(key)
    this.map.set(key, v)
    return v
  }

  set(key: string, v: Thumb): void {
    const size = v.data.length
    if (size > this.maxEntry) return
    const old = this.map.get(key)
    if (old) {
      this.bytes -= old.data.length
      this.map.delete(key)
    }
    this.map.set(key, v)
    this.bytes += size
    while (this.bytes > this.maxBytes) {
      const first = this.map.keys().next()
      if (first.done) break
      this.bytes -= this.map.get(first.value)!.data.length
      this.map.delete(first.value)
    }
  }

  get size(): number {
    return this.map.size
  }

  get usedBytes(): number {
    return this.bytes
  }
}
