import {
  afterTurn,
  DENIED_NOTE,
  freshPersistRun,
  NO_PROGRESS_NOTE,
  noteContinued,
  STOPPED_NOTE,
  persistDecision,
  type PersistDecision,
  type PersistFacts,
  type PersistRun
} from '../shared/keep-until-done'
import { isNetworkFailure } from '../shared/network-failure'

/**
 * "Until done" (shared/keep-until-done.ts has the rules). Watches the turns of agents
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
  'now' | 'endedAt' | 'ok' | 'reply' | 'tools' | 'stoppedByPerson' | 'denied' | 'endedOnLimit' | 'endedOnNetwork'
>

export interface PersistDeps {
  now: () => number
  /** The switch and the live facts; null when the chat has no switch (or is gone). */
  facts: (chatId: string) => PersistLive | null
  /** The run kept in the store. */
  runStore: {
    get: (chatId: string) => { count: number; startedAt: number | null; note?: string } | null
    bump: (chatId: string) => void
    /** The person wrote: a new run. */
    restart: (chatId: string) => void
    note: (chatId: string, note: string) => void
  }
  /**
   * Deliver a notice to the agent (marked as Superagent's, not the person's). Getting it there can
   * take a while (its folder is brought up to date first), so `mayGo` is asked again at the very
   * end: false once the person stopped it, switched it off or wrote themselves.
   */
  send: (chatId: string, text: string, mayGo: () => boolean) => Promise<{ ok: boolean }>
  /** The person (or Main) pressed Stop a moment ago. */
  stopped: (chatId: string) => boolean
  /** When it was last stopped, to tell "Stop" from "stop, and do this instead". */
  stoppedAt?: (chatId: string) => number
  /** The person is writing to it: nothing goes until they sent it or left it. */
  typing?: (chatId: string) => boolean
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
/** After a Stop: a message of the person's this soon means "do this instead", and the mode stays on. */
export const STOP_GRACE_MS = 3_000

/** Given up for lack of progress, or the person's turn (a denial is only in the note): a restart changes neither. */
const SWEEP_LEAVES = new RegExp(`^(?:${NO_PROGRESS_NOTE}|${STOPPED_NOTE}|Waiting for you)`)

/** While the person has a draft in the box, a continue looks again this often. */
const TYPING_RETRY_MS = 15_000

interface Turn {
  endedAt: number
  ok: boolean
  reply: string
  tools: number
  stoppedByPerson: boolean
  denied: boolean
  endedOnLimit: boolean
  endedOnNetwork: boolean
}

/** A continue on its way: `off` once it must not arrive any more. */
interface Ticket {
  at: number
  text: string
  off: boolean
  /** Handed over: from here on it arrives, and the next notice in the chat is this one. */
  went: boolean
}

export interface Persister {
  onEvent: (chatId: string, data: { kind: string; text?: string; ok?: boolean; source?: string }) => void
  check: (chatId: string) => Promise<PersistDecision | null>
  /** A continue is about to go or just went: the card says Waiting, not Done. */
  pending: (chatId: string) => boolean
  /** The person pressed Stop (the process may be gone, so no turn_end follows). */
  personStopped: (chatId: string) => void
  /** Something it goes by changed without a turn of its own (an agent of this Main stopped). */
  lookAgain: (chatId: string) => void
  /** The person switched it on or off: what was planned or on its way before is over. */
  switched: (chatId: string) => void
  /** The switch just went on: look at the agent now, from its last reply. */
  kick: (chatId: string) => void
  /** A permission was answered no (or nobody answered it): `step` says which, `asked` when it was asked. */
  denied: (chatId: string, step: string, asked: number) => void
  /** …and yes: a no to the same step before is over. */
  allowed: (chatId: string, step: string) => void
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
  const sending = new Map<string, Ticket>()
  /** A step was not allowed in this turn: nothing goes until the person writes. */
  const refused = new Map<string, Set<string>>()
  /** Said once per stop, so a long wait is not logged every minute. */
  const said = new Map<string, string>()
  /** Stopped a moment ago: the switch goes off unless the person's next message is already coming. */
  const stopping = new Map<string, ReturnType<typeof setTimeout>>()
  /** When the person last wrote, so a Stop before that is not read as one of the new turn. */
  const wroteAt = new Map<string, number>()

  /** Why it waits or stopped, for the card and the panel; written only when it changes. */
  function noteOn(chatId: string, note: string): void {
    if ((deps.runStore.get(chatId)?.note ?? '') === note) return
    deps.runStore.note(chatId, note)
    deps.changed?.(chatId)
  }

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

  function unschedule(chatId: string): void {
    clearTimeout(timers.get(chatId))
    timers.delete(chatId)
  }

  /** What is on its way must not arrive. */
  function callBack(chatId: string): void {
    const t = sending.get(chatId)
    if (t) t.off = true
    sending.delete(chatId)
  }

  function forgetStop(chatId: string): void {
    clearTimeout(stopping.get(chatId))
    stopping.delete(chatId)
  }

  /** It is on, but its run starts with the person's next message: nothing is sent before that. */
  const noRunYet = (chatId: string): boolean => {
    const kept = deps.runStore.get(chatId)
    return !!kept && kept.startedAt == null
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
    if (noRunYet(chatId) || stopping.has(chatId)) {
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
        denied: turn.denied,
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
      if (d.note) noteOn(chatId, d.note)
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
    if (deps.typing?.(chatId)) {
      logOnce(chatId, 'continue waits: the person is writing')
      schedule(chatId, deps.now() + TYPING_RETRY_MS)
      return { act: 'wait', at: deps.now() + TYPING_RETRY_MS, why: 'the person is writing' }
    }
    // Turned off, stopped or answered while the network was asked.
    if (last.get(chatId) !== turn || !deps.facts(chatId)) return null
    const ticket: Ticket = { at: deps.now(), text: d.text, off: false, went: false }
    sending.set(chatId, ticket)
    const network = turn.endedOnNetwork && !turn.endedOnLimit
    const mayGo = (): boolean => (ticket.went = !ticket.off && !!deps.facts(chatId))
    const r = await deps.send(chatId, d.text, mayGo).catch(() => ({ ok: false }))
    if (ticket.off) {
      deps.log?.(chatId, 'continue called back: stopped, switched or the person wrote')
      return null
    }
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
      const t = sending.get(chatId)
      // Our own continue, or another notice from Superagent: not the person, the run goes on.
      if (data.source === 'superagent' || (t?.went && data.text === t.text)) {
        // Another notice got there first: it works on that now, ours would only come on top.
        if (t?.went) sending.delete(chatId)
        else callBack(chatId)
        unschedule(chatId)
        last.delete(chatId)
        // It works again: why it stood still is over. (Not for a chat just stopped or never started.)
        if (deps.facts(chatId) && !stopping.has(chatId) && !refused.has(chatId) && !noRunYet(chatId)) noteOn(chatId, '')
        return
      }
      wroteAt.set(chatId, deps.now())
      callBack(chatId)
      forgetStop(chatId)
      refused.delete(chatId)
      // The person (or Main) wrote: a new request, a new run with a fresh count and clock.
      runs.delete(chatId)
      last.delete(chatId)
      said.delete(chatId)
      unschedule(chatId)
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
      if (!deps.facts(chatId) || noRunYet(chatId)) return
      const wrote = wroteAt.get(chatId)
      const stoppedByPerson =
        deps.stopped(chatId) && !(wrote != null && deps.stoppedAt && deps.stoppedAt(chatId) <= wrote)
      if (stoppedByPerson) {
        personStopped(chatId)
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
        denied: refused.has(chatId),
        endedOnLimit,
        endedOnNetwork: !endedOnLimit && isNetworkFailure(c.reply)
      })
      schedule(chatId, deps.now() + 1_000)
    }
  }

  /** Its last turn as the store has it. */
  const quietTurn = (chatId: string): Turn => ({
    endedAt: deps.now() - 5_000,
    ok: true,
    reply: deps.lastReply(chatId),
    tools: 0,
    stoppedByPerson: false,
    denied: refused.has(chatId),
    endedOnLimit: false,
    endedOnNetwork: false
  })

  /**
   * Stop means stop, also after a restart: nothing more is sent and the switch goes off, unless it
   * was "stop, and do this instead" (their message is here within a moment). Told directly as well:
   * a real Stop ends the process, and then no turn_end comes (2026-12-27, the e2e with a real Stop).
   * Written down at once: a quit within that moment must not lose it (the sweep reads the note).
   */
  function personStopped(chatId: string): void {
    if (!deps.facts(chatId)) return
    last.delete(chatId)
    current.delete(chatId)
    callBack(chatId)
    unschedule(chatId)
    forgetStop(chatId)
    noteOn(chatId, STOPPED_NOTE)
    const t = setTimeout(() => turnOff(chatId), STOP_GRACE_MS)
    ;(t as { unref?: () => void }).unref?.()
    stopping.set(chatId, t)
  }

  function turnOff(chatId: string): void {
    stopping.delete(chatId)
    runs.delete(chatId)
    deps.turnOff?.(chatId, 'You stopped it')
  }

  function switched(chatId: string): void {
    // A Stop before this is over: the switch is the person's newer word.
    wroteAt.set(chatId, deps.now())
    forgetStop(chatId)
    callBack(chatId)
    unschedule(chatId)
    refused.delete(chatId)
    last.delete(chatId)
    runs.delete(chatId)
    said.delete(chatId)
  }

  /** Look at an idle chat from its last reply. Changes nothing about its run. */
  function look(chatId: string): void {
    last.set(chatId, quietTurn(chatId))
    schedule(chatId, deps.now() + 1_000)
  }

  function kick(chatId: string): void {
    switched(chatId)
    if (deps.facts(chatId)) look(chatId)
  }

  /** Nothing to look at: planned already, just stopped, working, no run, or it stands still for a reason only the person ends. */
  function standsStill(chatId: string, notes: RegExp): boolean {
    if (last.has(chatId) || timers.has(chatId) || stopping.has(chatId) || sending.has(chatId)) return true
    const live = deps.facts(chatId)
    return !live || live.working || noRunYet(chatId) || notes.test(deps.runStore.get(chatId)?.note ?? '')
  }

  return {
    onEvent,
    check,
    personStopped,
    switched,
    denied(chatId, step, asked) {
      // A card from before the person's last message ends with the run it belonged to.
      if (!deps.facts(chatId) || asked < (wroteAt.get(chatId) ?? 0)) return
      refused.set(chatId, (refused.get(chatId) ?? new Set()).add(step))
      // At once: a quit before the turn ends must not lose it (the sweep leaves this note alone).
      if (!noRunYet(chatId) && !stopping.has(chatId)) noteOn(chatId, DENIED_NOTE)
    },
    allowed(chatId, step) {
      const steps = refused.get(chatId)
      if (!steps?.delete(step) || steps.size) return
      refused.delete(chatId)
      if (deps.facts(chatId) && deps.runStore.get(chatId)?.note === DENIED_NOTE) noteOn(chatId, '')
    },
    lookAgain(chatId) {
      if (!standsStill(chatId, /^(?:Stopped|Paused|Waiting for you)/)) look(chatId)
    },
    pending(chatId) {
      const t = sending.get(chatId)
      return (t !== undefined && deps.now() - t.at < 30_000) || timers.has(chatId)
    },
    kick,
    sweep(staggerMs = 8_000) {
      let i = 0
      for (const id of deps.switchedOn()) {
        // Stopped, and the app quit before the switch went off.
        if (deps.runStore.get(id)?.note === STOPPED_NOTE) {
          if (!stopping.has(id)) turnOff(id)
          continue
        }
        const still = (): boolean => standsStill(id, SWEEP_LEAVES)
        if (still()) continue
        // Asked again when its turn comes: it may have been stopped or written to meanwhile.
        const t = setTimeout(() => void (still() || look(id)), i++ * staggerMs)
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
      for (const t of [...timers.values(), ...stopping.values()]) clearTimeout(t)
      timers.clear()
      stopping.clear()
    }
  }
}
