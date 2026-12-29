import { createHash } from 'crypto'
import type { Dirent } from 'fs'
import { lstat, readdir } from 'fs/promises'
import { join } from 'path'
import { looseEntries } from '../repo-set'

/**
 * What a chat wrote beside the repos of its copy, file by file. No branch holds any of it, so throwing it away
 * is final: a folder's name alone does not say that a repository or somebody's mockups are in it (2026-12-27,
 * re-review of #684).
 */
export interface LooseWork {
  /** The entries at the top it was read from: only these were looked at, so only these may go. */
  names: string[]
  /** Every file, and an empty folder as `notes/`. */
  files: string[]
  /** Folders that are git repositories, at any depth. */
  repos: string[]
  /** Folders that hold a `.superagent`: it moves to the project first. */
  keepsakes: string[]
  /** Changes when anything in it does. */
  rev: string
}

/** null: some of it could not be read. */
export async function looseWork(setPath: string): Promise<LooseWork | null> {
  const names = looseEntries(setPath).filter((n) => n !== '.superagent')
  const out: LooseWork = { names, files: [], repos: [], keepsakes: [], rev: '' }
  const rev = createHash('sha256')
  const file = async (rel: string): Promise<void> => {
    const s = await lstat(join(setPath, rel))
    out.files.push(rel)
    rev.update(JSON.stringify([rel, s.size, s.mtimeMs]))
  }
  const folder = async (rel: string): Promise<void> => {
    const inside: Dirent[] = await readdir(join(setPath, rel), { withFileTypes: true })
    const has = (n: string): boolean => inside.some((e) => e.name === n)
    // Also one without a working folder of its own (`git clone --bare`).
    if (has('.git') || (has('HEAD') && has('objects') && has('refs'))) out.repos.push(rel)
    if (!inside.length) {
      out.files.push(`${rel}/`)
      rev.update(JSON.stringify([rel]))
    }
    for (const e of inside.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = `${rel}/${e.name}`
      if (e.name === '.git') continue
      // A link is one file here: what it points at is not in the copy.
      if (!e.isDirectory()) await file(at)
      else if (e.name === '.superagent') out.keepsakes.push(rel)
      else await folder(at)
    }
  }
  try {
    for (const name of names)
      if ((await lstat(join(setPath, name))).isDirectory()) await folder(name)
      else await file(name)
  } catch {
    return null
  }
  out.rev = rev.digest('hex')
  return out
}
