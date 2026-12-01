import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'

/**
 * Claude Code files a conversation under the folder it ran in (`~/.claude/projects/<cwd with every
 * non-alphanumeric character as '-'>/<session>.jsonl`), and `--resume <session>` only looks under the
 * folder it is started in. A chat whose folder changed between two runs (it worked read-only in the
 * project folder and got its own copy when it first wrote, or its old copy was cleaned up and a
 * fresh one cut) then lost its whole conversation: the resume failed and a fresh session started.
 * Before such a resume, the transcript is cloned (copy-on-write) to where the new folder's run
 * looks for it. Every account's config folder shares ~/.claude/projects (accounts.ts).
 * Best-effort: anything unexpected leaves things as they were (a fresh session, as before).
 */

export const PROJECTS_DIR = join(homedir(), '.claude', 'projects')

/** Claude Code's folder name for a working directory (paths under 200 characters). */
export const projectKey = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')

/** Returns the file placed, or null when nothing was needed or found. Never throws. */
export function carryTranscript(
  sessionId: string,
  cwd: string,
  projects: string = PROJECTS_DIR
): string | null {
  try {
    if (!/^[A-Za-z0-9-]+$/.test(sessionId) || !cwd) return null
    const key = projectKey(cwd)
    if (key.length > 200) return null
    const file = `${sessionId}.jsonl`
    const target = join(projects, key, file)
    if (existsSync(target)) return null
    let best: { path: string; t: number } | null = null
    for (const dir of readdirSync(projects)) {
      const p = join(projects, dir, file)
      try {
        const t = statSync(p).mtimeMs
        if (!best || t > best.t) best = { path: p, t }
      } catch {
        // not in this one
      }
    }
    if (!best) return null
    mkdirSync(join(projects, key), { recursive: true })
    copyFileSync(best.path, target, constants.COPYFILE_FICLONE)
    return target
  } catch {
    return null
  }
}
