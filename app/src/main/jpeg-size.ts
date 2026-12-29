/**
 * A JPEG's width and height as it is shown, read from its header: no decode, so it is free on the main
 * thread. An EXIF "turned on its side" flag swaps them, as <img> does. Null when the header does not say.
 */
export function jpegSize(b: Buffer): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null
  let sideways = false
  let at = 2
  while (at + 4 <= b.length) {
    if (b[at] !== 0xff) return null
    const marker = b[at + 1]
    // Padding before a marker.
    if (marker === 0xff) {
      at++
      continue
    }
    const len = b.readUInt16BE(at + 2)
    if (len < 2) return null
    // Start of frame: C0-CF, except the tables that share the range (C4, C8, CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (at + 9 > b.length) return null
      const height = b.readUInt16BE(at + 5)
      const width = b.readUInt16BE(at + 7)
      if (!width || !height) return null
      return sideways ? { width: height, height: width } : { width, height }
    }
    // The picture itself starts: no size came before it.
    if (marker === 0xda || marker === 0xd9) return null
    if (marker === 0xe1) sideways ||= exifSideways(b.subarray(at + 4, at + 2 + len))
    at += 2 + len
  }
  return null
}

/** EXIF orientation 5-8: the picture is stored turned by 90°. */
function exifSideways(b: Buffer): boolean {
  if (b.length < 14 || b.toString('latin1', 0, 6) !== 'Exif\0\0') return false
  const t = b.subarray(6)
  const le = t.toString('latin1', 0, 2) === 'II'
  const u16 = (o: number): number => (le ? t.readUInt16LE(o) : t.readUInt16BE(o))
  const ifd = le ? t.readUInt32LE(4) : t.readUInt32BE(4)
  if (ifd + 2 > t.length) return false
  for (let i = 0, n = u16(ifd); i < n; i++) {
    const e = ifd + 2 + i * 12
    if (e + 12 > t.length) return false
    if (u16(e) === 0x0112) return u16(e + 8) >= 5 && u16(e + 8) <= 8
  }
  return false
}
