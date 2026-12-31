import { answeredBy, type Answered, type PostedAsk } from '../shared/answered-by'
import { extractAsk } from '../shared/ask-block'
import type { PersonMessage as RoutePersonMessage } from '../shared/route-match'

/** Failed turns never consume the human request; system reminders are not human intent. */
export function pendingFromEvents(events: { data: string; ts: number }[]): RoutePersonMessage[] {
  let pending: RoutePersonMessage[] = []
  let prevMain: { text: string; at: number } | null = null
  const asks: PostedAsk[] = []
  for (const e of events) {
    try {
      const d = JSON.parse(e.data) as {
        ok?: boolean
        /** Its automatic retries ran out: a failed turn too, though it ends quietly. */
        paused?: boolean
        kind?: string
        text?: string
        source?: string
        replyTo?: { text?: string }
      }
      if (d.kind === 'turn_end' && d.ok !== false && !d.paused) pending = []
      else if (d.kind === 'assistant' && d.text?.trim()) {
        prevMain = { text: d.text.slice(0, 4000), at: e.ts }
        for (const a of asks) a.newest = false
        const spec = d.text.includes('```ask') ? extractAsk(d.text) : null
        if (spec) asks.push({ spec, newest: true })
      } else if (
        d.kind === 'user' &&
        (d.text?.trim() || d.replyTo?.text) &&
        d.source !== 'superagent' &&
        !/^\s*\[(?:(?:Superagent|Conductor)\]|From the .+ Conductor\])/.test(d.text ?? '')
      ) {
        let answers: Answered | undefined
        try {
          answers = answeredBy({ text: d.text ?? '', replyTo: d.replyTo?.text }, asks, prevMain?.text)
        } catch {
          // a malformed ask block: the message itself is never lost for it
        }
        pending.push({
          text: (d.text ?? '').slice(0, 4000),
          replyTo: d.replyTo?.text?.slice(0, 4000) || undefined,
          at: e.ts,
          prevMain,
          ...(answers ? { answers } : {})
        })
      }
    } catch {
      // skip
    }
  }
  return pending
}
