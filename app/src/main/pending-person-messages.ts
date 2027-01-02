import { answeredBy, type Answered, type PostedAsk } from '../shared/answered-by'
import { extractAsks, type ChoiceSpec } from '../shared/ask-block'
import { quietReply } from '../shared/quiet-turns'
import type { PersonMessage as RoutePersonMessage } from '../shared/route-match'

interface Row {
  ok?: boolean
  /** Its automatic retries ran out: a failed turn too, though it ends quietly. */
  paused?: boolean
  kind?: string
  text?: string
  source?: string
  replyTo?: { role?: string; text?: string }
  images?: unknown[]
}

/** Words of the person's (system reminders and other Conductors are not human intent). */
const fromPerson = (d: Row): boolean =>
  d.kind === 'user' &&
  !!(d.text?.trim() || d.replyTo?.text) &&
  d.source !== 'superagent' &&
  !/^\s*\[(?:(?:Superagent|Conductor)\]|From the .+ Conductor\])/.test(d.text ?? '')

/** When a question Main posted was closed outside Main's chat (main/ask-ledger.ts `closedElsewhere`). */
export type ClosedElsewhere = (spec: ChoiceSpec, at: number) => number | undefined

export interface SaidRow {
  d: Row
  at: number
  answers?: Answered
  /** A message of the person: what Main had said last before it. */
  heard?: { text: string; at: number }
  /** All of what Main said since the person's message before it. */
  told?: { text: string; at: number }[]
}

/** Main's events, each message of the person with the question it answers (shared/answered-by.ts). */
export function rowsWithAnswers(events: { data: string; ts: number }[], closed?: ClosedElsewhere): SaidRow[] {
  const out: SaidRow[] = []
  const asks: PostedAsk[] = []
  let before: string | undefined
  let heard: SaidRow['heard']
  let told: { text: string; at: number }[] = []
  for (const e of events) {
    let d: Row
    try {
      d = JSON.parse(e.data) as Row
    } catch {
      continue
    }
    let answers: Answered | undefined
    try {
      if (d.kind === 'assistant' && d.text?.trim() && !quietReply(d.text, false)) {
        // (A "[quiet]" answer to a heartbeat is never shown: the question above it is still the newest.)
        before = d.text.slice(0, 4000)
        heard = { text: d.text, at: e.ts }
        told.push(heard)
        for (const a of asks) a.newest = false
        for (const spec of d.text.includes('```ask') ? extractAsks(d.text) : []) {
          // Looked up only when a message may answer it, once.
          let looked: { at: number | undefined } | undefined
          asks.push({ spec, newest: true, at: e.ts, ...(closed ? { closedAt: () => (looked ??= { at: closed(spec, e.ts) }).at } : {}) })
        }
      } else if (fromPerson(d)) answers = answeredBy({ text: d.text ?? '', replyTo: d.replyTo?.text, at: e.ts }, asks, before)
    } catch {
      // a malformed ask block: the message itself is never lost for it
    }
    out.push({ d, at: e.ts, ...(answers ? { answers } : {}), ...(heard && fromPerson(d) ? { heard, told } : {}) })
    if (fromPerson(d)) told = []
  }
  return out
}

/** Failed turns never consume the human request. */
export function pendingFromEvents(events: { data: string; ts: number }[], closed?: ClosedElsewhere): RoutePersonMessage[] {
  let pending: RoutePersonMessage[] = []
  let prevMain: { text: string; at: number } | null = null
  for (const { d, at, answers } of rowsWithAnswers(events, closed)) {
    if (d.kind === 'turn_end' && d.ok !== false && !d.paused) pending = []
    else if (d.kind === 'assistant' && d.text?.trim()) prevMain = { text: d.text.slice(0, 4000), at }
    else if (fromPerson(d))
      pending.push({
        text: (d.text ?? '').slice(0, 4000),
        replyTo: d.replyTo?.text?.slice(0, 4000) || undefined,
        at,
        prevMain,
        ...(answers ? { answers } : {})
      })
  }
  return pending
}
