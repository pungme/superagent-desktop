import { toolingNote } from '../shared/tooling-stuck'
import { IN_DECISION_CARD } from '../shared/decisions'
import { idleRepeatNote } from '../shared/boss-gate'
import type Database from 'better-sqlite3'
import {
  decide,
  freshRun,
  isBareGoOn,
  judgeIdle,
  type KeepDecision,
  type KeepRun
} from '../shared/conductor-keepgoing'
import { bumpNudges, conductorOfWorker, setKeepNote } from './conductor-store'
import { ticketLabel } from '../shared/conductor'
import { isSystemNotice } from '../shared/system-notice'

/**
 * "Conductor keeps worker sessions going": when a session's turn ends, wait a moment, and if the
 * session is truly idle read its last reply. Stopped early (a "want me to continue?", a question it
 * could answer, "next I'll…") → send it "continue". Needs the person (a decision, a permission, a
 * payment, credentials) → do not push; tell Main, who tells the person. Limits: a cap of nudges per
 * run, a stop on loops with no progress, and a per-session switch.
 *
 * Plain over its dependencies so a test drives it with a fake clock and a fake send.
 */
export interface KeeperDeps {
  db: () => Database.Database
  isGenerating: (chatId: string) => boolean
  hasOpenApproval: (chatId: string) => boolean
  /**
   * Why it waits on the person right now (an open ask block or NEEDS YOU line in its latest
   * message, an open permission, its question relayed and unanswered), or null: person-wait.ts.
   * Read from the store at the moment of deciding, never from the turn this keeper saw.
   */
  waitsOnPerson?: (chatId: string) => string | null
  /** One line per decision in agents.log. */
  log?: (chatId: string, what: string) => void
  /** Deliver text to a session as if the person typed it. */
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  /** Say something to Main so it tells the person. */
  tellMain: (mainChatId: string, text: string) => Promise<{ ok: boolean }>
  /** Settings → Conductor "Let the Conductor answer obvious questions for you" (off by default). */
  selfAnswer?: (workspaceId: string) => boolean
  /** The session was stopped on purpose a moment ago. */
  stopped: (chatId: string) => boolean
  /** "Keep going until done" is on for it: that switch sends it on, not this keeper (keep-until-done.ts). */
  persisting?: (chatId: string) => boolean
  changed: (workspaceId: string) => void
  /**
   * The reply is the CLI's own "you've hit your limit" message. A turn can end on it as a success;
   * the account switch moves the chat and sends again, so a nudge on top would answer a limit and
   * then fight the switch (two messages, or "continue" sent to the account that is out).
   */
  isLimitText?: (text: string) => boolean
  /**
   * The turn ended on that message. Superagent moves the chat and sends again by itself;
   * this is the Conductor's check that it really did (it moves the agent if not).
   */
  onLimit?: (chatId: string) => void
  /** How long a session has to stay idle before it is read; lets a queued message or a stop win. */
  delayMs?: number
  /** The Mac is loaded (governor.ts): a nudge waits, LOAD_RETRY_MS at a time, up to MAX_LOAD_WAITS. */
  loaded?: (chatId: string) => boolean
  /** Tests shorten the wait for the load to fall. */
  loadRetryMs?: number
}

export const LOAD_RETRY_MS = 60_000
/** Ten minutes at most: a Mac that stays busy still gets its sessions kept going. */
export const MAX_LOAD_WAITS = 10

export interface KeeperEvent {
  kind: string
  text?: string
  ok?: boolean
  /** Who wrote a 'user' event: Superagent itself, or (`via`) the Conductor. */
  source?: string
  via?: string
}

interface Turn {
  reply: string
  tools: number
  ok: boolean
}

export function createKeeper(deps: KeeperDeps): {
  onEvent: (chatId: string, data: KeeperEvent) => void
  /** Run the check for a finished turn at once (what the timer calls). */
  check: (chatId: string) => Promise<KeepDecision | null>
  /** It is about to look at (or just sent on) this session: shown as Waiting, not Done. */
  pending: (chatId: string) => boolean
} {
  const runs = new Map<string, KeepRun>()
  const turns = new Map<string, Turn>()
  /** Our own nudge on its way into a session, with when: a late or lost echo must not eat the person's message. */
  const nudging = new Map<string, number>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const told = new Map<string, string>()
  /** How often Main was told this agent went idle on the same note for the same note within 6 h; Main's own sends do not reset it (boss-gate). */
  const toldCount = new Map<string, { note: string; n: number; at: number }>()
  const loadWaits = new Map<string, number>()

  const blank = (): Turn => ({ reply: '', tools: 0, ok: true })

  async function check(chatId: string): Promise<KeepDecision | null> {
    const turn = turns.get(chatId)
    turns.delete(chatId)
    if (!turn) return null
    const db = deps.db()
    const info = conductorOfWorker(db, chatId)
    if (!info) return null
    const row = db
      .prepare(
        'SELECT title, ticketNumber, conductorKeepOff, conductorClosedAt FROM chats WHERE id = ?'
      )
      .get(chatId) as
      | {
          title: string | null
          ticketNumber: number | null
          conductorKeepOff: number | null
          conductorClosedAt: number | null
        }
      | undefined
    if (!row || row.conductorKeepOff || row.conductorClosedAt != null) return null
    if (deps.persisting?.(chatId)) return null
    // A turn that failed, was stopped, or is already followed by another one is not "went idle".
    if (!turn.ok || deps.stopped(chatId) || deps.isGenerating(chatId)) return null

    if (turn.reply && deps.isLimitText?.(turn.reply)) {
      deps.onLimit?.(chatId)
      return null
    }

    const waiting = deps.waitsOnPerson?.(chatId) ?? null
    const judged = judgeIdle(turn.reply, { hasOpenApproval: deps.hasOpenApproval(chatId) })
    // The store's word wins over the reply this keeper saw: never a nudge while the person owes
    // an answer (2026-12-01, #124).
    const verdict: typeof judged =
      waiting && judged.kind !== 'needs-person'
        ? { kind: 'needs-person', why: `it waits on you (${waiting})` }
        : judged
    deps.log?.(chatId, `verdict ${verdict.kind}${verdict.kind === 'needs-person' ? `: ${verdict.why}` : ''}`)
    // Keeping it going would start more work on a Mac that is already loaded: look again later.
    if (verdict.kind === 'continue' && deps.loaded?.(chatId)) {
      const n = (loadWaits.get(chatId) ?? 0) + 1
      if (n <= MAX_LOAD_WAITS) {
        loadWaits.set(chatId, n)
        turns.set(chatId, turn)
        clearTimeout(timers.get(chatId))
        timers.set(
          chatId,
          setTimeout(() => {
            timers.delete(chatId)
            void check(chatId).catch(() => undefined)
          }, deps.loadRetryMs ?? LOAD_RETRY_MS)
        )
        return null
      }
    }
    loadWaits.delete(chatId)
    const run = runs.get(chatId) ?? freshRun()
    runs.set(chatId, run)
    const decision = decide(run, verdict, { tools: turn.tools, reply: turn.reply })
    const label = row.ticketNumber != null ? ticketLabel(row.ticketNumber) : 'a session'
    const name = row.title || label

    if (decision.act === 'nudge') {
      nudging.set(chatId, Date.now())
      // Looked at once more right before sending: an ask may have landed since.
      const late = deps.waitsOnPerson?.(chatId) ?? null
      if (late) {
        deps.log?.(chatId, `nudge held: it waits on you (${late})`)
        run.nudges = Math.max(0, run.nudges - 1)
        run.awaiting = false
        return { act: 'none' }
      }
      const sent = await deps.send(chatId, decision.text)
      deps.log?.(chatId, `nudge ${sent.ok ? 'sent' : 'not sent'}: ${decision.text.slice(0, 80)}`)
      if (!sent.ok) {
        nudging.delete(chatId)
        run.nudges = Math.max(0, run.nudges - 1)
        run.awaiting = false
        return null
      }
      bumpNudges(db, chatId)
      deps.changed(info.workspaceId)
      told.delete(chatId)
    } else if (decision.act === 'stop' || decision.act === 'tell') {
      const note =
        decision.act === 'tell' ? `Needs you: ${decision.note}` : `Stopped: ${decision.note}`
      // Say it once per stop, not on every idle check; a telling that failed is tried again.
      if (told.get(chatId) !== note) {
        setKeepNote(db, chatId, note)
        deps.changed(info.workspaceId)
        const prior = toldCount.get(chatId)
        const times = (prior?.note === note && Date.now() - prior.at < 6 * 3_600_000 ? prior.n : 0) + 1
        const said = await deps
          .tellMain(
            info.chatId,
            `[Superagent] The session "${name}" went idle and Conductor did not send it on. ${note}. ` +
              `Read its last lines first (conductor_inspect_session): if they show it carried on or the question no longer matters, do not relay anything and say where it stands in one line. If its last message ends with an ask block that is still open${deps.selfAnswer?.(info.workspaceId) ? " and really is the person's" : ''}, that question ${IN_DECISION_CARD}; add at most one line with what you checked. Otherwise settle it yourself first, with checkable facts: a question about the code, a branch, a release or whether something exists is answered by looking (git fetch, conductor_check on_main / release, grep the repo or origin/main), then send the agent the answer with conductor_send_to_session; a question built on a stale checkout or a wrong premise is corrected, not relayed. Send it on with the person's own words or saved decisions, ${deps.selfAnswer?.(info.workspaceId) ? 'answer its question (conductor_answer_ask) when the answer is obvious and low-risk, ' : ''}restart or close it. Only what is truly the person's (${deps.selfAnswer?.(info.workspaceId) ? '' : 'every question the agent asks them, '}a release, deploy, merge to main, destructive step, mail, ticket change, payment, credential, real ambiguity) goes to them, once: what the agent did not ask with an ask block of its own, you ask in one or two plain sentences and with an ask block. Say in ONE line what you did.${idleRepeatNote(times)}${toolingNote(turn.reply)}`
          )
          .catch(() => ({ ok: false }))
        if (said?.ok !== false) {
          told.set(chatId, note)
          toldCount.set(chatId, { note, n: times, at: Date.now() })
        }
      }
    }
    return decision
  }

  function onEvent(chatId: string, data: KeeperEvent): void {
    if (data.kind === 'user') {
      nudging.delete(chatId)
      // Only the person, or new work from the Conductor, starts a new run with fresh limits. Our own
      // nudge, any other notice of Superagent's (a stall resume, a wait that ended) and a Conductor's
      // bare "continue" carry the same run on: each of them used to reset the cap, so an agent that
      // got one now and then was sent on for ever.
      const sameRun =
        isSystemNotice(data) || (data.via === 'conductor' && isBareGoOn(data.text ?? ''))
      if (!sameRun) runs.delete(chatId)
      told.delete(chatId)
      // A new turn starts: a check still pending for the last one, or waiting out the Mac's load,
      // is about a turn that is over. Dropped, so it cannot read or eat the new one.
      clearTimeout(timers.get(chatId))
      timers.delete(chatId)
      turns.delete(chatId)
      loadWaits.delete(chatId)
      return
    }
    if (data.kind === 'tool') {
      const t = turns.get(chatId) ?? blank()
      t.tools += 1
      turns.set(chatId, t)
      return
    }
    if (data.kind === 'assistant' && data.text) {
      const t = turns.get(chatId) ?? blank()
      t.reply = data.text
      turns.set(chatId, t)
      return
    }
    if (data.kind === 'turn_end') {
      const t = turns.get(chatId) ?? blank()
      t.ok = data.ok !== false
      turns.set(chatId, t)
      clearTimeout(timers.get(chatId))
      timers.set(
        chatId,
        setTimeout(() => {
          timers.delete(chatId)
          void check(chatId).catch(() => undefined)
        }, deps.delayMs ?? 2500)
      )
    }
  }

  /**
   * Conductor is about to look at this session's idle turn (and may send it on), or has just sent
   * it on and the reply has not started: its work is not over, so it shows as Waiting, not Done.
   */
  function pending(chatId: string): boolean {
    const at = nudging.get(chatId)
    return timers.has(chatId) || (at !== undefined && Date.now() - at < 30_000)
  }

  return { onEvent, check, pending }
}
