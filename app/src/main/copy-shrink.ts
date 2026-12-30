import { execFile } from 'child_process'
import type { EventEmitter } from 'events'
import { resolve, sep } from 'path'
import { shrinkCopy, type InUse, type Shrunk } from './chat-copy'
import { isRepoSet, setMembers } from './repo-set'

/**
 * When an agent has finished, the repos it got a worktree of and never touched become links again
 * (chat-copy.ts `shrinkCopy` decides, and keeps whatever is unclear). Finished = its process ended:
 * put to sleep after its idle time, stopped or closed. Not at a turn's end: a running agent was told
 * which repos are its own, and is only told again when it starts.
 */

/** The process's own children get this long to go. */
const AFTER_EXIT_MS = 15_000

export interface ShrinkWiring {
  cwdOf: (chatId: string) => string | null | undefined
  /** Chats with a running agent. */
  running: () => string[]
  /** Every chat's folder. */
  chatCwds: () => string[]
  log: (line: string) => void
  inUse?: () => Promise<InUse | null>
  afterMs?: number
}

export function startCopyShrink(bus: EventEmitter, w: ShrinkWiring): void {
  bus.on('exit', ({ chatId }: { chatId?: string }) => {
    if (!chatId) return
    setTimeout(
      () => void shrinkAfter(chatId, w).catch(() => undefined),
      w.afterMs ?? AFTER_EXIT_MS
    ).unref?.()
  })
}

const within = (dir: string, p: string): boolean => p === dir || p.startsWith(dir + sep)

/** Null when there was nothing to look at. */
export async function shrinkAfter(chatId: string, w: ShrinkWiring): Promise<Shrunk | null> {
  const at = w.cwdOf(chatId)
  if (!at) return null
  const cwd = resolve(at)
  if (!isRepoSet(cwd)) return null
  const busy = (): boolean =>
    // An agent in this copy again, or a chat that lives in one of its worktrees.
    w.running().some((id) => within(cwd, resolve(w.cwdOf(id) || sep))) ||
    w.chatCwds().some((c) => resolve(c) !== cwd && within(cwd, resolve(c)))
  if (!setMembers(cwd).length || busy()) return null
  const r = await shrinkCopy(cwd, {
    inUse: w.inUse ?? whatRuns,
    stop: busy,
    leaving: [chatId]
  })
  if (r.linked.length || r.kept.length)
    w.log(
      `copy ${cwd}: linked again ${r.linked.join(', ') || 'none'}; kept ` +
        (r.kept.map((n) => `${n} (${r.why[n]})`).join(', ') || 'none')
    )
  return r
}

const read = (cmd: string, args: string[], partial: boolean): Promise<string | null> =>
  new Promise((done) =>
    execFile(cmd, args, { timeout: 30_000, maxBuffer: 32 * 1024 * 1024 }, (err, out) =>
      // Cut off, or not there to run: that is not "nothing runs".
      done(
        err && !(partial && typeof err.code === 'number' && !err.killed) ? null : String(out ?? '')
      )
    )
  )

/** Null when either could not be asked (Windows has neither): nothing is linked back then. */
export async function whatRuns(): Promise<InUse | null> {
  if (process.platform === 'win32') return null
  // lsof exits 1 when some process could not be read; what it did list is still good.
  const [cwds, commands] = await Promise.all([
    read('lsof', ['-d', 'cwd', '-Fn'], true),
    read('ps', ['-axww', '-o', 'args='], false)
  ])
  if (!cwds || !commands) return null
  const folders = cwds.split('\n').flatMap((l) => (l.startsWith('n') ? [l.slice(1)] : []))
  return folders.length ? { cwds: folders, commands: commands.split('\n') } : null
}
