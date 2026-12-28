import { execFile } from 'child_process'
import { realpathSync } from 'fs'
import { relative, isAbsolute, dirname } from 'path'
import { inWorktree } from '../../shared/worktree-path'

/**
 * Who works in a folder that is about to be deleted, merged or thrown away. Folders are compared as they
 * really are on disk: a chat keeps the path the person picked (through a link, in other capitals) while git
 * names the resolved one, and a chat of a folder of repos works in the folder above the branch's.
 */

/** The folder as the disk spells it: links followed, capitals as they are. What is not there stays as said. */
export function realFolder(path: string): string {
  try {
    return realpathSync.native(path)
  } catch {
    const up = dirname(path)
    return up === path ? path : realFolder(up) + path.slice(up.length).replace(/[\\/]+$/, '')
  }
}

/** `inner` is `outer` or inside it: the way there, or null. */
export function within(outer: string, inner: string): string | null {
  const way = relative(outer, inner)
  return way === '..' || /^\.\.[\\/]/.test(way) || isAbsolute(way) ? null : way
}

/**
 * Whether work in one of these folders touches the other: the same one, or one inside the other. A chat in
 * the project's own folder does not count for the copies under its `.worktrees`: those are apart from it.
 */
export function sharesFolder(a: string, b: string): boolean {
  const [x, y] = [realFolder(a), realFolder(b)]
  const way = within(x, y) ?? within(y, x)
  return way !== null && !inWorktree(`/${way}/`.replace(/\\/g, '/'))
}

/**
 * The programs that run in a folder or below it (their working directory): an agent of another chat, a dev
 * server, a terminal. null: the Mac could not say. Windows has no such list and answers "none".
 */
export function runsIn(folder: string): Promise<boolean | null> {
  if (process.platform === 'win32') return Promise.resolve(false)
  const at = realFolder(folder)
  return new Promise((resolve) =>
    execFile(
      process.platform === 'darwin' ? '/usr/sbin/lsof' : 'lsof',
      ['-w', '-d', 'cwd', '-Fpn'],
      // Without the locale it writes other letters as escapes, which match no folder.
      {
        timeout: 20_000,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, LC_ALL: 'en_US.UTF-8' }
      },
      (err, out) => {
        const cwds = String(out ?? '')
          .split('\n')
          .filter((l) => l.startsWith('n'))
          .map((l) => l.slice(1))
        if (cwds.some((c) => within(at, c) !== null)) return resolve(true)
        // It exits 1 when some process could not be read; cut off half way it proves nothing.
        resolve(cwds.length && !(err as { killed?: boolean } | null)?.killed ? false : null)
      }
    )
  )
}
