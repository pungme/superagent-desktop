/**
 * The pictures in replies, kept while the window lives. A transcript draws only the rows near the view, so
 * a row mounts again every time it scrolls back. Without this its pictures started over as a small
 * placeholder and the row changed height twice, hundreds of pixels each time (2026-12-30, "why does the
 * scrolling so bad": a reply with three screenshots leapt 472 px in one frame).
 *
 * The one who draws still asks main again and replaces what changed: an agent may write a new picture to
 * the same path.
 */
export class PictureCache {
  private map = new Map<string, string>()
  private held = 0

  constructor(private readonly maxChars: number) {}

  get(key: string): string | undefined {
    const url = this.map.get(key)
    if (url === undefined) return undefined
    // Seen again: the last to go.
    this.map.delete(key)
    this.map.set(key, url)
    return url
  }

  set(key: string, url: string): void {
    this.delete(key)
    // One picture over the whole limit is not worth all the others.
    if (url.length > this.maxChars) return
    this.map.set(key, url)
    this.held += url.length
    for (const [k] of this.map) {
      if (this.held <= this.maxChars) break
      this.delete(k)
    }
  }

  delete(key: string): void {
    const old = this.map.get(key)
    if (old === undefined) return
    this.held -= old.length
    this.map.delete(key)
  }
}

/** Reply pictures are read at 640 px (50 to 150 KB each): the last hundred or so. */
export const replyPictures = new PictureCache(10_000_000)

export const pictureKey = (src: string, base = ''): string => `${base}\n${src}`
