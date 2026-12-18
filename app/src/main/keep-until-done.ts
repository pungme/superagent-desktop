import {
  afterTurn,
  freshPersistRun,
  noteContinued,
  persistDecision,
  type PersistDecision,
  type PersistFacts,
  type PersistRun
} from '../shared/keep-until-done'
import { isNetworkFailure } from '../shared/network-failure'

/**
 * "Keep going until done" (shared/keep-until-done.ts has the rules). Watches the turns of agents
 * that have the switch on: when one ends without an honest DONE it is sent on, with a growing
 * pause, up to the ceiling. Waits while the Mac is loaded or the network is down (a timer every
 * minute, never a spin). The count and the clock of a run are kept in the store, so a restart
 * neither forgets them nor starts a fresh 50: `sweep` brings every agent with the switch on back
 * after a start.
 *
 * No Electron and no store import: a unit test drives it with fake timers and fake facts.
 */

/** What the app knows about an agent right now (null: not an agent with the switch on). */
export type PersistLive = Omit<
  PersistFacts,
  'now' | 'endedAt' | 'ok' | 'reply' | 'tools' | 'stoppedByPerson' | 'endedOnLimit' | 'endedOnNetwork'
>

export interface PersistDeps {
  now: () => number
  /** The switch and the live facts; null when the chat has no switch (or is gone). */
  facts: (chatId: string) => PersistLive | null
  /** The run kept in the store. */
  runStore: {
    get: (chatId: string) => { count: number; startedAt: number | null } | null
    bump: (chatId: string) => void
    /** The person wrote: a new run. */
    restart: (chatId: string) => void
    note: (chatId: string, note: string) => void
  }
  /** Deliver a notice to the agent (marked as Superagent's, not the person's). */
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  /** The person (or Main) pressed Stop a moment ago. */
  stopped: (chatId: string) => boolean
  isLimitText: (text: string) => boolean
  /** Its last reply in the store (for the sweep after a start). */
  lastReply: (chatId: string) => string
  /** Chats with the switch on (for the sweep). */
  switchedOn: () => string[]
  /** There is room to work: the Mac is not loaded and the project's ceiling is not reached. */
  room: (chatId: string) => boolean
  /** The Mac can reach the network. Unknown: backoff alone. */
  online?: () => Promise<boolean>
  /** The person stopped it: the switch goes off. */
  turnOff?: (chatId: string, why: string) => void
  /** List-price dollars the chat used since `since` (its turn_end costs, runCostFrom). */
  runCost?: (chatId: string, since: number) => number | null
  /** Stopped at the cost line: have Main ask the person "continue at this cost?". */
  costAsk?: (chatId: string, spent: number) => void
  /** Something on its card changed. */
  changed?: (chatId: string) => void
  log?: (chatId: string, what: string) => void
}

/** While the Mac has no room (or is offline) a continue looks again this often. */
export const ROOM_RETRY_MS = 60_000

interface Turn {
  endedAt: number
  ok: boolean
  reply: string
  tools: number
  stoppedByPerson: boolean
  endedOnLimit: boolean
  endedOnNetwork: boolean
}

export interface Persister {
  onEvent: (chatId: string, data: { kind: string; text?: string; ok?: boolean; source?: string }) => void
  check: (chatId: string) => Promise<PersistDecision | null>
  /** A continue is about to go or just went: the card says Waiting, not Done. */
  pending: (chatId: string) => boolean
  /** The switch just went on: look at the agent now, from its last reply. */
  kick: (chatId: string) => void
  /** After a start: every agent with the switch on that is idle is looked at, one by one. */
  sweep: (staggerMs?: number) => void
  /** The Mac woke or the network came back. */
  recheckNetwork: () => void
  stop: () => void
}

export function createPersister(deps: PersistDeps): Persister {
  const runs = new Map<string, PersistRun>()
  const last = new Map<string, Turn>()
  const current = new Map<string, { reply: string; tools: number }>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const sending = new Map<string, number>()
  /** Said once per stop, so a long wait is not logged every minute. */
  const said = new Map<string, string>()

  function runOf(chatId: string): PersistRun {
    let r = runs.get(chatId)
    if (!r) {
      const kept = deps.runStore.get(chatId)
      r = freshPersistRun(deps.now(), kept?.count ?? 0, kept?.startedAt ?? deps.now())
      runs.set(chatId, r)
    }
    return r
  }

  function schedule(chatId: string, at: number): void {
    clearTimeout(timers.get(chatId))
    const t = setTimeout(
      () => {
        timers.delete(chatId)
        void check(chatId).catch(() => undefined)
      },
      Math.max(0, at - deps.now())
    )
    ;(t as { unref?: () => void }).unref?.()
    timers.set(chatId, t)
  }

  const logOnce = (chatId: string, what: string): void => {
    if (said.get(chatId) === what) return
    said.set(chatId, what)
    deps.log?.(chatId, what)
  }

  function costOf(chatId: string, since: number): { runCostUsd?: number } {
    try {
      const c = deps.runCost?.(chatId, since)
      return c == null ? {} : { runCostUsd: c }
    } catch {
      return {}
    }
  }

  async function check(chatId: string): Promise<PersistDecision | null> {
    const turn = last.get(chatId)
    if (!turn) return null
    const live = deps.facts(chatId)
    if (!live) {
      last.delete(chatId)
      return null
    }
    const run = runOf(chatId)
    const d = persistDecision(
      {
        ...live,
        now: deps.now(),
        endedAt: turn.endedAt,
        ok: turn.ok,
        reply: turn.reply,
        tools: turn.tools,
        stoppedByPerson: turn.stoppedByPerson,
        endedOnLimit: turn.endedOnLimit,
        endedOnNetwork: turn.endedOnNetwork,
        ...costOf(chatId, run.startedAt),
        backoffScale: Number(process.env.COVE_E2E_KEEP_SCALE) > 0 && process.env.COVE_USER_DATA ? Number(process.env.COVE_E2E_KEEP_SCALE) : undefined
      },
      run
    )
    if (d.act === 'wait') {
      logOnce(chatId, `waits: ${d.why}`)
      schedule(chatId, d.at)
      return d
    }
    if (d.act === 'none') {
      logOnce(chatId, `left alone: ${d.why}`)
      // A reason that can pass (a hand mark, a held spawn) is looked at again by its next turn;
      // the person's ask closes by their answer, which starts a new run.
      last.delete(chatId)
      return d
    }
    if (d.act === 'stop') {
      last.delete(chatId)
      deps.runStore.note(chatId, d.note)
      deps.changed?.(chatId)
      logOnce(chatId, `stopped: ${d.note}`)
      if (d.cost != null) deps.costAsk?.(chatId, d.cost)
      return d
    }
    // A continue: only with room, and (after a network failure) with the network back.
    if (turn.endedOnNetwork && deps.online && !(await deps.online().catch(() => true))) {
      logOnce(chatId, 'continue waits: the Mac is offline')
      schedule(chatId, deps.now() + ROOM_RETRY_MS)
      return { act: 'wait', at: deps.now() + ROOM_RETRY_MS, why: 'offline' }
    }
    if (!deps.room(chatId)) {
      logOnce(chatId, 'continue waits: the Mac is busy or the most agents are working')
      schedule(chatId, deps.now() + ROOM_RETRY_MS)
      return { act: 'wait', at: deps.now() + ROOM_RETRY_MS, why: 'no room' }
    }
    sending.set(chatId, deps.now())
    const network = turn.endedOnNetwork && !turn.endedOnLimit
    const r = await deps.send(chatId, d.text).catch(() => ({ ok: false }))
    if (!r.ok) {
      sending.delete(chatId)
      deps.log?.(chatId, `continue not delivered (${d.why})`)
      schedule(chatId, deps.now() + ROOM_RETRY_MS)
      return d
    }
    noteContinued(run, deps.now(), network)
    if (!network) deps.runStore.bump(chatId)
    said.delete(chatId)
    last.delete(chatId)
    deps.changed?.(chatId)
    deps.log?.(chatId, `continued (${run.count}): ${d.why}`)
    return d
  }

  function onEvent(
    chatId: string,
    data: { kind: string; text?: string; ok?: boolean; source?: string }
  ): void {
    if (data.kind === 'user') {
      const at = sending.get(chatId)
      sending.delete(chatId)
      // Our own continue, or another notice from Superagent: not the person, the run goes on.
      if ((at !== undefined && deps.now() - at < 30_000) || data.source === 'superagent') {
        clearTimeout(timers.get(chatId))
        timers.delete(chatId)
        last.delete(chatId)
        return
      }
      // The person (or Main) wrote: a new request, a new run with a fresh count and clock.
      runs.delete(chatId)
      last.delete(chatId)
      said.delete(chatId)
      clearTimeout(timers.get(chatId))
      timers.delete(chatId)
      if (deps.facts(chatId)) {
        deps.runStore.restart(chatId)
        deps.changed?.(chatId)
      }
      return
    }
    if (data.kind === 'tool') {
      const c = current.get(chatId) ?? { reply: '', tools: 0 }
      c.tools += 1
      current.set(chatId, c)
      return
    }
    if (data.kind === 'assistant' && data.text) {
      const c = current.get(chatId) ?? { reply: '', tools: 0 }
      c.reply = data.text
      current.set(chatId, c)
      return
    }
    if (data.kind === 'turn_end') {
      const c = current.get(chatId) ?? { reply: '', tools: 0 }
      current.delete(chatId)
      if (!deps.facts(chatId)) return
      const stoppedByPerson = deps.stopped(chatId)
      sending.delete(chatId)
      if (stoppedByPerson) {
        // Stop means stop, also after a restart: the switch goes off.
        deps.turnOff?.(chatId, 'You stopped it')
        last.delete(chatId)
        return
      }
      // Its answer to our continue has come: nothing of ours is on its way any more.
      sending.delete(chatId)
      afterTurn(runOf(chatId), c)
      const endedOnLimit = !!c.reply && deps.isLimitText(c.reply)
      last.set(chatId, {
        endedAt: deps.now(),
        ok: data.ok !== false,
        reply: c.reply,
        tools: c.tools,
        stoppedByPerson,
        endedOnLimit,
        endedOnNetwork: !endedOnLimit && isNetworkFailure(c.reply)
      })
      schedule(chatId, deps.now() + 1_000)
    }
  }

  function kick(chatId: string): void {
    runs.delete(chatId)
    said.delete(chatId)
    if (!deps.facts(chatId)) return
    last.set(chatId, {
      endedAt: deps.now() - 5_000,
      ok: true,
      reply: deps.lastReply(chatId),
      tools: 0,
      stoppedByPerson: false,
      endedOnLimit: false,
      endedOnNetwork: false
    })
    schedule(chatId, deps.now() + 1_000)
  }

  return {
    onEvent,
    check,
    pending(chatId) {
      const at = sending.get(chatId)
      return (at !== undefined && deps.now() - at < 30_000) || timers.has(chatId)
    },
    kick,
    sweep(staggerMs = 8_000) {
      let i = 0
      for (const id of deps.switchedOn()) {
        const live = deps.facts(id)
        // Working again (the restart resume got there first) or not an agent: nothing to do.
        if (!live || live.working || last.has(id)) continue
        const t = setTimeout(() => kick(id), i++ * staggerMs)
        ;(t as { unref?: () => void }).unref?.()
      }
    },
    recheckNetwork() {
      for (const [chatId, turn] of last) {
        if (!turn.endedOnNetwork) continue
        const run = runs.get(chatId)
        if (run) run.netTries = 0
        schedule(chatId, deps.now() + 5_000)
      }
    },
    stop() {
      for (const t of timers.values()) clearTimeout(t)
      timers.clear()
    }
  }
}
