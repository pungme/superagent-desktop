import { createReadStream, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { secretForms } from '../shared/logins'

/**
 * Did a site put a saved password into the browser's files on disk?
 *
 * A page can copy what it is given into localStorage, sessionStorage or
 * IndexedDB. Superagent removes such keys while it fills (login-fill.ts, every
 * 200 ms) and Chromium writes storage to disk only after a delay of seconds, so
 * normally nothing reaches the disk. When it did (a commit forced in between,
 * the app quitting at that moment), Chromium's LevelDB keeps the old bytes
 * until it compacts its files on its own schedule: no API removes them. So
 * after each sign-in the site-data folders are read, and a find is told to the
 * person by site, never hidden.
 *
 * No Electron here: logins.ts hands in the folders.
 */

/** The browser's site-storage folders under a profile or partition folder. */
export const STORE_DIRS = [
  'Local Storage',
  'Session Storage',
  'IndexedDB',
  'Service Worker',
  'File System',
  'WebStorage'
]
const SKIP = new Set([
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'GrShaderCache',
  'ShaderCache',
  'Crashpad'
])
const MAX_FILE = 64 * 1024 * 1024

/** Every byte form a secret may take in those files: UTF-8 / Latin-1 and UTF-16 (localStorage keeps both). */
export function needles(secrets: string[]): Buffer[] {
  const out = new Map<string, Buffer>()
  for (const s of secrets)
    for (const f of secretForms(s)) {
      if (f.length < 6) continue
      for (const b of [Buffer.from(f, 'utf8'), Buffer.from(f, 'utf16le')])
        out.set(b.toString('hex'), b)
    }
  return [...out.values()]
}

/** The store folders that exist below `root`, at any depth up to 4 (profiles: Default/, Profile 1/…). */
export function storeDirs(root: string, depth = 0): string[] {
  let entries: string[]
  try {
    entries = readdirSync(root)
  } catch {
    return []
  }
  const out: string[] = []
  for (const name of entries) {
    if (SKIP.has(name)) continue
    const p = join(root, name)
    let dir = false
    try {
      dir = statSync(p).isDirectory()
    } catch {
      continue
    }
    if (!dir) continue
    if (STORE_DIRS.includes(name)) out.push(p)
    else if (depth < 4) out.push(...storeDirs(p, depth + 1))
  }
  return out
}

function files(dir: string, out: string[] = [], depth = 0): string[] {
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const name of entries) {
    const p = join(dir, name)
    try {
      const st = statSync(p)
      if (st.isDirectory()) {
        if (depth < 6) files(p, out, depth + 1)
      } else if (st.isFile() && st.size > 0 && st.size <= MAX_FILE) out.push(p)
    } catch {
      // gone meanwhile
    }
  }
  return out
}

/** Whether one file holds any of the needles (streamed, with an overlap so a needle across chunks is found). */
function fileHas(path: string, ns: Buffer[]): Promise<boolean> {
  const longest = Math.max(...ns.map((n) => n.length))
  return new Promise((resolve) => {
    let tail = Buffer.alloc(0)
    let done = false
    const s = createReadStream(path, { highWaterMark: 1 << 20 })
    s.on('data', (chunk: Buffer | string) => {
      if (done) return
      const buf = Buffer.concat([tail, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)])
      if (ns.some((n) => buf.includes(n))) {
        done = true
        s.destroy()
        resolve(true)
        return
      }
      tail = buf.subarray(Math.max(0, buf.length - longest))
    })
    s.on('error', () => !done && resolve(false))
    s.on('close', () => !done && resolve(false))
  })
}

/** The files below `roots`' site-storage folders that hold any of `secrets`. */
export async function findOnDisk(roots: string[], secrets: string[]): Promise<string[]> {
  const ns = needles(secrets)
  if (!ns.length) return []
  const found: string[] = []
  for (const root of roots)
    for (const dir of storeDirs(root))
      for (const f of files(dir)) if (await fileHas(f, ns)) found.push(f)
  return found
}
