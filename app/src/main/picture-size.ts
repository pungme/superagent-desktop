import { constants, promises as fsp } from 'fs'

/** As much of the file as is read. */
const HEAD = 65536

/**
 * How large a PNG or JPEG is, from its first bytes. Decoding one takes 30 to 100 ms and they wait for
 * each other; the room a picture will take in a chat must be known before it is in view, or the text
 * below it moves when it arrives (2026-12-30).
 */
export function sizeFromHeader(b: Buffer): { w: number; h: number } | null {
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('latin1', 12, 16) === 'IHDR')
    return some(b.readUInt32BE(16), b.readUInt32BE(20))
  if (b.length < 4 || b.readUInt16BE(0) !== 0xffd8) return null
  let at = 2
  while (at + 9 <= b.length && b[at] === 0xff) {
    const kind = b[at + 1]
    // A frame header (SOF0-15), but not the tables that share its range.
    if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc)
      return some(b.readUInt16BE(at + 7), b.readUInt16BE(at + 5))
    at += 2 + b.readUInt16BE(at + 2)
  }
  return null
}

/** Larger than any real picture's side: a broken file, not a size to lay out by. */
const SIDE = 65535
const some = (w: number, h: number): { w: number; h: number } | null =>
  w > 0 && h > 0 && w <= SIDE && h <= SIDE ? { w, h } : null

export type PictureLook = { size: { w: number; h: number } } | { missing: true } | null

/** Two at a time: Node has four threads for every file the app touches, and a dead network disk holds one. */
const AT_ONCE = 2
/** Nobody waits longer than this: the picture is drawn without knowing its size, as it always was. */
const WAIT_MS = 1000

let running = 0
const waiting: (() => void)[] = []

/** `job` when a place is free, or `late` once `ms` have passed. A job that hangs keeps its place, so it can
 *  never be joined by more than the ones already let in. */
export function inTurn<T>(job: () => Promise<T>, late: T, ms = WAIT_MS): Promise<T> {
  return new Promise((done) => {
    const start = (): void => {
      running++
      void job()
        .then(finish, () => finish(late))
        .finally(() => {
          running--
          waiting.shift()?.()
        })
    }
    const timer = setTimeout(() => {
      const at = waiting.indexOf(start)
      if (at >= 0) waiting.splice(at, 1)
      done(late)
    }, ms)
    const finish = (v: T): void => {
      clearTimeout(timer)
      done(v)
    }
    if (running < AT_ONCE) start()
    else waiting.push(start)
  })
}

/** Whether a picture is there and how large it is. Null when that cannot be told: not a plain file (a folder,
 *  a pipe, a device), not a PNG or JPEG, unreadable, or too slow. */
export const lookAtPicture = (path: string): Promise<PictureLook> => inTurn(() => look(path), null)

async function look(path: string): Promise<PictureLook> {
  let f: fsp.FileHandle | null = null
  try {
    if (!(await fsp.stat(path)).isFile()) return null
    // Not waiting for the other end, should a pipe have taken its place since.
    f = await fsp.open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    if (!(await f.stat()).isFile()) return null
    const { buffer, bytesRead } = await f.read(Buffer.alloc(HEAD), 0, HEAD, 0)
    const size = sizeFromHeader(buffer.subarray(0, bytesRead))
    return size && { size }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    return code === 'ENOENT' || code === 'ENOTDIR' ? { missing: true } : null
  } finally {
    await f?.close().catch(() => undefined)
  }
}
