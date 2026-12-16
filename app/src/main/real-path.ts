import { lstatSync, readlinkSync, realpathSync, statSync } from 'fs'
import { basename, dirname, join, resolve } from 'path'

/**
 * The path as it really is: symlinks resolved as far as it exists, a final symlink that points at
 * nothing (dangling) followed by its text too, so an escape through a link is seen.
 */
export function realish(p: string, depth = 0): string {
  const abs = resolve(p)
  try {
    if (depth < 16 && lstatSync(abs).isSymbolicLink()) {
      const t = readlinkSync(abs)
      return realish(t.startsWith('/') ? t : join(dirname(abs), t), depth + 1)
    }
  } catch {
    // not there: resolved below through its parent
  }
  let rest = ''
  let cur = abs
  for (let i = 0; i < 64; i++) {
    try {
      return join(realpathSync(cur), rest)
    } catch {
      const up = dirname(cur)
      if (up === cur) return abs
      rest = rest ? join(basename(cur), rest) : basename(cur)
      cur = up
    }
  }
  return abs
}

export function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
