import { execFile } from 'child_process'
import type { EventEmitter } from 'events'
import { createReclaimer, type Reclaimer } from './agent-reclaim-core'
import { parseProcs, simulatorsBootedBy } from '../shared/agent-leftovers'
import { agentPidsOf, listSessions } from './agent'
import { backgroundOfChat } from './companion/reaper'
import { gate } from './governor'
import { getDb } from './store'
import { healthLog } from './health'
import { simOwners } from './simulator'

/**
 * Wires the reclaimer (agent-reclaim-core.ts) to the app: a `ps` of the Mac, SIGTERM / SIGKILL, the
 * agents' events, the simulators an agent owns (sim-cleanup.ts shuts them down). Superagent does this,
 * not the agents: it records what runs under each agent while it works and frees ITS leftovers when it
 * finishes, goes idle for 5 min with nothing it waits on, is closed, or its turn is killed.
 * Off in a test run unless COVE_E2E_RECLAIM is set (unpackaged only) and with COVE_PERF_DATA.
 */

const TICK_MS = 20_000
let reclaimer: Reclaimer | null = null

export function reclaimOn(): boolean {
  if (process.env.COVE_PERF_DATA || process.env.VITEST) return false
  const test = !!process.env.COVE_USER_DATA || Object.keys(process.env).some((k) => k.startsWith('COVE_E2E_'))
  return test ? process.env.COVE_E2E_RECLAIM === '1' : true
}

function ps(): Promise<ReturnType<typeof parseProcs>> {
  return new Promise((resolve, reject) => {
    execFile(
      '/bin/ps',
      ['-axo', 'pid=,ppid=,pgid=,lstart=,pcpu=,args='],
      { maxBuffer: 16 * 1024 * 1024, timeout: 8000, env: { ...process.env, LC_ALL: 'C' } },
      (err, out) => (err ? reject(err) : resolve(parseProcs(out)))
    )
  })
}

function row(chatId: string): { closed: boolean; done: boolean } {
  try {
    const r = getDb()
      .prepare('SELECT conductorClosedAt AS c, conductorState AS s FROM chats WHERE id = ?')
      .get(chatId) as { c: number | null; s: string | null } | undefined
    return { closed: r?.c != null, done: r?.s === 'done' }
  } catch {
    return { closed: false, done: false }
  }
}

export function startReclaim(
  agentBus: EventEmitter,
  p: {
    generating: (chatId: string) => boolean
    approvalOpen: (chatId: string) => boolean
    shutSims: (chatId: string) => Promise<number>
  }
): Reclaimer | null {
  if (reclaimer) return reclaimer
  if (!reclaimOn()) return null
  const r = createReclaimer({
    ps,
    kill: (pid, sig) => {
      try {
        process.kill(pid, sig)
      } catch {
        // already gone
      }
    },
    selfPid: process.pid,
    rootsOf: agentPidsOf,
    runningChats: () => [...new Set(listSessions().map((s) => s.chatId).filter((c): c is string => !!c))],
    ownsSims: (chatId) => simOwners.entries().some(([, o]) => o.chatId === chatId),
    shutSims: p.shutSims,
    closed: (c) => row(c).closed,
    done: (c) => row(c).done,
    generating: p.generating,
    waitingOn: (c) =>
      backgroundOfChat(c) + (p.approvalOpen(c) ? 1 : 0) + (gate.stateOf(c)?.slot === 'waiting' ? 1 : 0),
    log: healthLog
  })
  reclaimer = r
  agentBus.on('started', ({ chatId }: { chatId?: string }) => {
    if (!chatId) return
    r.noteStarted(chatId)
    // The agent's own plumbing is what is under it a moment after start: that is the baseline.
    setTimeout(() => void r.sample().catch(() => undefined), 2500).unref?.()
  })
  agentBus.on('event', ({ chatId, event }: { chatId?: string; event: { type?: string } }) => {
    if (!chatId || event?.type !== 'result') return
    // Record what its turn started before anything can orphan it, then start the idle clock.
    void r.sample().catch(() => undefined)
    r.noteTurnEnd(chatId)
  })
  agentBus.on('exit', ({ chatId }: { chatId?: string }) => {
    if (!chatId) return
    r.noteTurnEnd(chatId)
    // A killed turn or a closed agent: let its process group finish dying, then free what it left.
    setTimeout(() => void r.tick().catch(() => undefined), 3000).unref?.()
  })
  let n = 0
  const timer = setInterval(() => {
    n++
    // A light sample while any agent runs; the full look (and any freeing) every third time.
    if (n % 3 === 0) void r.tick().catch(() => undefined)
    else if (listSessions().length) void r.sample().catch(() => undefined)
  }, TICK_MS)
  timer.unref?.()
  return r
}

/** Free a closed agent's leftovers now (the Conductor closed it). */
export async function reclaimClosed(chatId: string): Promise<void> {
  if (!reclaimer) return
  await reclaimer.reclaim(chatId, 'closed').catch(() => undefined)
}

export function reclaimerOrNull(): Reclaimer | null {
  return reclaimer
}

/** A shell command that boots a simulator by UDID: record it as the agent's (a free device only). */
export function claimBootedBy(chatId: string, command: string): string[] {
  const out: string[] = []
  for (const udid of simulatorsBootedBy(command)) if (simOwners.claim(chatId, udid)) out.push(udid)
  return out
}
