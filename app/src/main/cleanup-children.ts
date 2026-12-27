import { execFile } from 'child_process'
import type { ReadChild } from './git-read'
import { sizeCommand, SIZE_TIMEOUT_MS } from '../shared/conductor-cleanup'

/**
 * The child processes the Conductor's cleanup starts (git, lsof, a size), so they never outlive the
 * app: `killCleanupChildren` runs on quit and on process exit. No Electron here (the core's unit
 * tests import it).
 */
const live = new Set<ReadChild>()

export function trackChild<T extends ReadChild>(child: T): T {
  live.add(child)
  const done = (): void => void live.delete(child)
  child.once('exit', done)
  child.once('error', done)
  return child
}

export function killCleanupChildren(): number {
  let n = 0
  for (const c of live) {
    try {
      if (c.exitCode == null && c.signalCode == null && c.kill('SIGKILL')) n++
    } catch {
      // already gone
    }
  }
  live.clear()
  return n
}

/** Tests only. */
export function _liveChildren(): number {
  return live.size
}

let hooked = false
/** Kill them on any normal exit of this process too, besides the app's will-quit. */
export function hookChildExit(): void {
  if (hooked) return
  hooked = true
  process.once('exit', () => void killCleanupChildren())
}

/**
 * One folder's size, at the lowest priority, skipping node_modules, build output and .git
 * (`sizeCommand`), with a timeout. Never a whole tree. 0 when it could not say.
 */
export function measureSize(path: string, run: typeof execFile = execFile): Promise<number> {
  const { cmd, args } = sizeCommand(path)
  return new Promise((resolve) => {
    const child = run(
      cmd,
      args,
      { timeout: SIZE_TIMEOUT_MS, killSignal: 'SIGKILL' },
      (err, out) => {
        const kb = Number(/^\s*(\d+)/.exec(String(out ?? ''))?.[1])
        // du exits 1 when some file could not be read; what it counted is still good.
        resolve(Number.isFinite(kb) ? kb * 1024 : 0)
        void err
      }
    )
    if (child) trackChild(child)
  })
}
