import { execFile } from 'child_process'

/**
 * Whether a chat's agent is really gone, and whether the chat is being deleted.
 *
 * Stopping one only asks (kill-tree.ts: SIGTERM, SIGKILL after 4 s), and what it started can outlive it. A
 * delete that takes the chat's copy of the project away must not do so under a process that still writes
 * there, nor have a waiting message start a new one in it (2026-12-26, review of the phone's Keep).
 */

/** Per chat, the process groups of stopped agents that still run. */
const leaving = new Map<string, Set<number>>()
/** A group is watched this long after its stop; whatever lives on is a server someone meant to leave up. */
const WATCH_MS = 60_000
const POLL_MS = 100

/** The agent leads its own process group (DETACH_FOR_TREE_KILL); Windows has none, so the process alone. */
const target = (pid: number): number => (process.platform === 'win32' ? pid : -pid)

function alive(pid: number): boolean {
  try {
    process.kill(target(pid), 0)
    return true
  } catch (e) {
    // Not ours to signal is still there.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/**
 * Its agent is being stopped. Watched from now until it is gone, so that its number is never taken for a
 * later process that got the same one.
 */
export function noteStopping(chatId: string | undefined, pid: number | undefined): void {
  if (!chatId || !pid || !alive(pid)) return
  const pids = leaving.get(chatId) ?? new Set<number>()
  if (pids.has(pid)) return
  leaving.set(chatId, pids.add(pid))
  const until = Date.now() + WATCH_MS
  const timer = setInterval(() => {
    if (alive(pid) && Date.now() < until) return
    clearInterval(timer)
    pids.delete(pid)
    if (!pids.size && leaving.get(chatId) === pids) leaving.delete(chatId)
  }, POLL_MS)
  timer.unref?.()
}

/** The process groups that descend from these agents: a command it runs can lead a group of its own. */
function groupsUnder(roots: number[]): Promise<number[]> {
  if (process.platform === 'win32' || !roots.length) return Promise.resolve([])
  return new Promise((resolve) =>
    execFile(
      '/bin/ps',
      ['-axo', 'pid=,ppid=,pgid='],
      { maxBuffer: 16 * 1024 * 1024, timeout: 5000 },
      (_err, out) => {
        const rows = String(out ?? '')
          .split('\n')
          .map((l) => l.trim().split(/\s+/).map(Number))
        const under = new Set(roots)
        for (let grew = true; grew;) {
          grew = false
          for (const [pid, ppid] of rows)
            if (under.has(ppid) && !under.has(pid)) {
              under.add(pid)
              grew = true
            }
        }
        // Only a group led by one of them: never one something else belongs to as well.
        resolve([
          ...new Set(
            rows.filter(([pid, , pgid]) => under.has(pid) && under.has(pgid)).map((r) => r[2])
          )
        ])
      }
    )
  )
}

/**
 * Stops a chat's agent for good, with every command it still runs, and waits for all of it (agentGone).
 * `pids`: the agent's own processes; `stop` is what ends the session (agent.ts stopAgent).
 */
export async function stopAndWait(
  chatId: string,
  pids: number[],
  stop: () => void,
  limitMs?: number,
  killMs?: number
): Promise<boolean> {
  const groups = await groupsUnder(pids)
  for (const g of groups) noteStopping(chatId, g)
  stop()
  for (const g of groups)
    if (!pids.includes(g))
      try {
        process.kill(-g, 'SIGTERM')
      } catch {
        // gone already
      }
  return agentGone(chatId, limitMs, killMs)
}

/**
 * Resolves true once every stopped agent of the chat has exited with all it started, false when one is
 * still there after `limitMs`. What ignores the request is killed after `killMs`.
 */
export async function agentGone(chatId: string, limitMs = 7_000, killMs = 4_500): Promise<boolean> {
  const from = Date.now()
  let killed = false
  while (leaving.has(chatId)) {
    const waited = Date.now() - from
    if (waited >= limitMs) return false
    if (!killed && waited >= killMs) {
      killed = true
      for (const pid of leaving.get(chatId) ?? [])
        try {
          process.kill(target(pid), 'SIGKILL')
        } catch {
          // gone meanwhile
        }
    }
    await new Promise((r) => setTimeout(r, POLL_MS))
  }
  return true
}

const deleting = new Map<string, Promise<void>>()

export const isBeingDeleted = (chatId: string | undefined): boolean =>
  !!chatId && deleting.has(chatId)

/** Resolves when no delete of the chat is under way (at once, mostly). What was held then goes on. */
export async function deleteSettled(chatId: string): Promise<void> {
  while (deleting.has(chatId)) await deleting.get(chatId)
}

/** Runs a delete with the chat closed to new messages and agents. null: one is under way already. */
export async function whileDeleting<T>(chatId: string, run: () => Promise<T>): Promise<T | null> {
  if (deleting.has(chatId)) return null
  let over = (): void => {}
  deleting.set(chatId, new Promise<void>((r) => (over = r)))
  try {
    return await run()
  } finally {
    deleting.delete(chatId)
    over()
  }
}
