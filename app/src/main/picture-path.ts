import { homedir } from 'os'
import { join, resolve } from 'path'

/**
 * Where an image the agent named in a reply lives on disk: an absolute path, a
 * file:// URL, one under ~, or one relative to the chat's folder. Null for
 * anything that is not a local file (a web address is the window's to load).
 */
export function localImagePath(given: string, base?: string): string | null {
  let p = given.trim()
  if (!p || /^(https?|data|blob):/i.test(p)) return null
  if (/^file:\/\//i.test(p)) {
    try {
      p = decodeURIComponent(new URL(p).pathname)
    } catch {
      return null
    }
  } else {
    try {
      p = decodeURIComponent(p)
    } catch {
      // a literal % in a file name: use it as written
    }
  }
  if (p === '~' || p.startsWith('~/')) p = join(homedir(), p.slice(1))
  if (p.startsWith('/')) return p
  return base ? resolve(base, p) : null
}
