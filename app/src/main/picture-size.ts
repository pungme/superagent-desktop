import { promises as fsp } from 'fs'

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

const some = (w: number, h: number): { w: number; h: number } | null => (w > 0 && h > 0 ? { w, h } : null)

export async function pictureSize(path: string): Promise<{ w: number; h: number } | null> {
  const f = await fsp.open(path, 'r').catch(() => null)
  if (!f) return null
  try {
    const { buffer, bytesRead } = await f.read(Buffer.alloc(65536), 0, 65536, 0)
    return sizeFromHeader(buffer.subarray(0, bytesRead))
  } catch {
    return null
  } finally {
    await f.close().catch(() => undefined)
  }
}
