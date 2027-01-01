/**
 * The "waiting on the person" gate of main (shared/awaits-person.ts has the rules). Every message
 * Superagent sends to an agent by itself (keep-going nudges, stall / restart / slot-free resumes,
 * limit carry-ons) passes `nudgeBlocked` in companion/rpc.ts `sendToChatOnce`, so a path added
 * later cannot forget it. The probes keep this file free of Electron and of conductor-tools (the
 * import cycle broke start-up once): conductor-tools hands in the open-approval check.
 */
import { awaitsPerson, openAskOf, selfAnswer, type PersonWait, type TailRow } from '../shared/awaits-person'
import { leavesQuestionOpen } from '../shared/persons-turn'
import { answersAsk } from './fold-sends'
import { conductorOfMain, conductorOfWorker } from './conductor-store'
import { getDb, tailChatTexts } from './store'

export interface PersonWaitDeps {
  /** The chat's last user / assistant rows, oldest first. */
  tail: (chatId: string) => TailRow[]
  /** A permission prompt of this chat is open (hook gate or Conductor approval). */
  openApproval: (chatId: string) => boolean
  /** For a Conductor worker: its Main chat and ticket. */
  conductorOf: (chatId: string) => { mainChatId: string; ticket: number | null } | null
  /** This chat is a Conductor's Main (notices to Main are wake-ups, not nudges). */
  isMain: (chatId: string) => boolean
}

let deps: PersonWaitDeps | null = null
const approvalProbes = new Set<(chatId: string) => boolean>()

/**
 * An open permission prompt counts as waiting: companion/rpc.ts hands in the hook's pending gates,
 * conductor-tools its Conductor approvals.
 */
export function addPersonWaitApprovalProbe(fn: (chatId: string) => boolean): void {
  approvalProbes.add(fn)
}
function approvalProbe(chatId: string): boolean {
  for (const fn of approvalProbes) {
    try {
      if (fn(chatId)) return true
    } catch {
      // a probe that fails says nothing
    }
  }
  return false
}

/** Tests hand in their own store. */
export function setPersonWaitDeps(d: PersonWaitDeps | null): void {
  deps = d
}

function parseRows(rows: { kind: string; data: string }[]): TailRow[] {
  const out: TailRow[] = []
  for (const r of rows) {
    try {
      const d = JSON.parse(r.data) as TailRow
      out.push({ kind: d.kind ?? r.kind, text: d.text, source: d.source, system: d.system })
    } catch {
      // a broken row says nothing
    }
  }
  return out
}

function realDeps(): PersonWaitDeps {
  return {
    // Deep enough to still hold the agent's ask when it has worked on for a while (#128: 90 rows).
    tail: (chatId) => parseRows(tailChatTexts(chatId, 150)),
    openApproval: (chatId) => approvalProbe(chatId),
    conductorOf: (chatId) => {
      const db = getDb()
      const c = conductorOfWorker(db, chatId)
      if (!c) return null
      const row = db.prepare('SELECT ticketNumber FROM chats WHERE id = ?').get(chatId) as
        { ticketNumber: number | null } | undefined
      return { mainChatId: c.chatId, ticket: row?.ticketNumber ?? null }
    },
    isMain: (chatId) => conductorOfMain(getDb(), chatId) !== null
  }
}

/** Why this chat is waiting on the person right now, or null. Any failure to look says null. */
export function waitsOnPerson(chatId: string): PersonWait | null {
  try {
    const d = deps ?? realDeps()
    const worker = d.conductorOf(chatId)
    return awaitsPerson({
      rows: d.tail(chatId),
      openApproval: d.openApproval(chatId),
      mainRows: worker ? d.tail(worker.mainChatId) : undefined,
      ticket: worker?.ticket
    })
  } catch {
    return null
  }
}

/**
 * Whether a message Superagent sends by itself must be held back. Only automatic sends
 * (`source: 'superagent'`) to an agent: the person's own words, a click on an ask, Main's
 * conductor_send_to_session and notices to a Conductor's Main always go.
 */
export function nudgeBlocked(chatId: string, source: string | undefined): PersonWait | null {
  if (source !== 'superagent') return null
  try {
    const d = deps ?? realDeps()
    if (d.isMain(chatId)) return null
  } catch {
    return null
  }
  return waitsOnPerson(chatId)
}

/** The agent's new reply picks one of its own pending options without the person's answer. */
export function answeredItself(
  chatId: string,
  reply: string
): { label: string; question: string } | null {
  try {
    const d = deps ?? realDeps()
    return selfAnswer(d.tail(chatId), reply)
  } catch {
    return null
  }
}

/**
 * The text picks an option of the chat's open ask block (see fold-sends.ts `answersAsk`). Any
 * failure to look says no, so a message is then treated as ordinary text.
 */
export function pickOfOpenAsk(chatId: string, text: string): boolean {
  try {
    const d = deps ?? realDeps()
    return answersAsk(openAskOf(d.tail(chatId)), text)
  } catch {
    return false
  }
}

/** As `realDeps`, but a row that cannot be read is an error, not nothing. */
function strictDeps(): PersonWaitDeps {
  if (deps) return deps
  return {
    ...realDeps(),
    tail: (id) =>
      tailChatTexts(id, 150).map((row) => {
        const value = JSON.parse(row.data) as TailRow
        const kind = value?.kind ?? row.kind
        if (!value || typeof kind !== 'string') throw new Error('Unknown chat state')
        return { ...value, kind }
      })
  }
}

/**
 * The chat's last reply leaves a question open in plain words, and the person has written nothing
 * since. A Watch message could pass for the answer ("yes"). Unknown state fails closed.
 */
export function watchLeftAQuestion(chatId: string): boolean {
  try {
    const rows = strictDeps().tail(chatId)
    for (let i = rows.length - 1; i >= 0; i--) {
      const r = rows[i]
      if (r.kind === 'user' && r.source !== 'superagent') return false
      if (r.kind === 'assistant' && r.text?.trim()) return leavesQuestionOpen(r.text)
    }
    return false
  } catch {
    return true
  }
}

/**
 * Watch input cannot answer any question, including Main's. Unknown state fails closed.
 * `permissionsOnly`: a closed or archived chat, whose old question no longer waits for anybody.
 */
export function watchWaitsOnPerson(chatId: string, permissionsOnly = false): boolean {
  try {
    const d = strictDeps()
    // Unlike the automatic-nudge probe, a failed permission check blocks a Watch message.
    if (!deps) for (const probe of approvalProbes) { if (probe(chatId)) return true }
    if (permissionsOnly) return d.openApproval(chatId)
    const worker = d.conductorOf(chatId)
    return awaitsPerson({ rows: d.tail(chatId), openApproval: d.openApproval(chatId),
      mainRows: worker ? d.tail(worker.mainChatId) : undefined, ticket: worker?.ticket }) !== null
  } catch { return true }
}
