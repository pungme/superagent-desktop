import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { brotliDecompressSync, gunzipSync, inflateRawSync, inflateSync } from 'node:zlib'

/**
 * Which files under a folder hold one of these words: in the name, as plain bytes (UTF-8, UTF-16 as LevelDB
 * and Chromium write it, base64 at its three offsets), or inside a gzip / zlib / brotli body in the file.
 * LevelDB's own compression keeps a word's first occurrence as it is, so plain bytes find it there too.
 */
export function traces(root: string, words: string[]): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  const forms = words.map((w) => ({ w, bytes: formsOf(w) }))
  const walk = (dir: string): void => {
    let names: string[] = []
    try {
      names = readdirSync(dir)
    } catch {
      return
    }
    for (const n of names) {
      const p = join(dir, n)
      let st
      try {
        st = lstatSync(p)
      } catch {
        continue
      }
      const hit = new Set(words.filter((w) => n.toLowerCase().includes(w.toLowerCase())).map((w) => `${w} (name)`))
      if (st.isDirectory()) walk(p)
      else if (st.isFile() && st.size < 400_000_000) {
        try {
          for (const buf of bodies(readFileSync(p)))
            for (const { w, bytes } of forms) if (bytes.some((b) => buf.includes(b))) hit.add(w)
        } catch {
          // gone while we looked
        }
      }
      if (hit.size) out[relative(root, p)] = [...hit].sort()
    }
  }
  walk(root)
  return out
}

function formsOf(w: string): Buffer[] {
  const b = Buffer.from(w)
  // The middle of the base64 text, the same whatever stands before and after the word.
  const b64 = [0, 1, 2].map((lead) => {
    const t = Buffer.concat([Buffer.alloc(lead, 65), b]).toString('base64').replace(/=+$/, '')
    return Buffer.from(t.slice(lead ? 4 : 0, -4))
  })
  return [b, Buffer.from(w, 'utf16le'), Buffer.from(encodeURIComponent(w)), ...b64.filter((x) => x.length >= 10)]
}

function* bodies(buf: Buffer): Generator<Buffer> {
  yield buf
  const lim = { maxOutputLength: 50_000_000, finishFlush: 2 }
  let tries = 0
  for (let i = buf.indexOf(Buffer.from([0x1f, 0x8b, 8])); i >= 0 && tries < 200; i = buf.indexOf(Buffer.from([0x1f, 0x8b, 8]), i + 1), tries++)
    yield* attempt(() => gunzipSync(buf.subarray(i), lim))
  for (const head of [0x5e, 0x9c, 0xda])
    for (let i = buf.indexOf(Buffer.from([0x78, head])); i >= 0 && tries < 400; i = buf.indexOf(Buffer.from([0x78, head]), i + 1), tries++) {
      yield* attempt(() => inflateSync(buf.subarray(i), lim))
      yield* attempt(() => inflateRawSync(buf.subarray(i + 2), lim))
    }
  if (buf.length < 5_000_000) yield* attempt(() => brotliDecompressSync(buf, lim as never))
}
function* attempt(f: () => Buffer): Generator<Buffer> {
  try {
    const b = f()
    if (b.length) yield b
  } catch {
    // not that
  }
}
