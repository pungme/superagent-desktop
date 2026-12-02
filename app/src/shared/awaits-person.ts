/**
 * "Waiting on the person": the one check every automatic nudge goes through (2026-12-01).
 *
 * #124 "Screener remote fails on phone hotspot" ended its turn with "NEEDS YOU: OK to switch the
 * Mac's Wi-Fi to DHCP (automatic)?" and an ask block. 2.4 s later the keep-going keeper, which
 * read the reply with its code blocks stripped and saw only a question at the end, sent it
 * "[Conductor] Answer that yourself: pick the most reasonable option…". The agent answered
 * "I'm picking "Yes, switch to DHCP"" and ran `networksetup -setdhcp Wi-Fi` on the person's Mac.
 *
 * So: no "continue", "keep going", stall resume, restart resume, slot-free resume, limit carry-on
 * or any other message Superagent sends by itself goes to an agent whose latest message holds an
 * open ask block or a NEEDS YOU line, that has a permission request open, or whose question the
 * Conductor relayed to the person and they have not answered. Pure, shared by main (the gate in
 * companion/rpc.ts `sendToChatOnce`, the keeper, the stall watcher, restart resume), the window
 * (its own carry-ons) and tests.
 */
import { extractAsk, type ChoiceSpec } from './ask-block'
import { askThread, leadTicket, parseAskRef, type ThreadRow } from './ask-link'

/** Said in every nudge that does go out. */
export const NO_SELF_ANSWER =
  'If you asked the person a question, do NOT answer it yourself; wait for their reply.'

/** The standing rule in every worker's brief (and every chat's system prompt). */
export const NO_SELF_ANSWER_RULE =
  'Never choose an option of your own ask block and never answer your own question to the person: only the person answers it. A generic "continue", "keep going", a resume after a restart, a stall or a usage limit, or any other message from Superagent or the Conductor is never their answer. Never take a step that needs the person\'s go (system or network settings, credentials, deleting, deploying, releasing, payments) because of such a generic message: wait for their reply.'

export type PersonWait =
  | 'an open ask block'
  | 'a NEEDS YOU line'
  | 'a permission request'
  | 'a question relayed to the person'

/** A row of a chat's log, as main and the window both have them. */
export interface TailRow {
  kind: string
  text?: string
  source?: string
  system?: boolean
}

/** Superagent's (or the Conductor's) own words to an agent: never the person's answer. */
export function isNoticeText(text: string, source?: string, system?: boolean): boolean {
  if (source === 'superagent' || system) return true
  return /^\s*\[(?:Superagent|Conductor)\]/.test(text)
}

/** The agent's own status line says NEEDS YOU (one of the last three lines, outside code). */
function needsYouLine(reply: string): boolean {
  const lines = reply
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .map((l) => l.replace(/[*_`>#]+/g, '').trim())
    .filter(Boolean)
  return lines.slice(-3).some((l) => /^(?:status\s*[:-]\s*)?NEEDS YOU\b/.test(l))
}

/** What in this one reply asks the person, or null. */
export function openRequestIn(reply: string): PersonWait | null {
  if (!reply) return null
  if (reply.includes('```ask') && extractAsk(reply)) return 'an open ask block'
  if (needsYouLine(reply)) return 'a NEEDS YOU line'
  return null
}

/**
 * The agent's latest message and whether the person has written since (oldest first). A notice of
 * Superagent's (a nudge that got through, a finish report) is not the person and does not close it.
 */
export function latestReply(
  rows: TailRow[]
): { text: string; at: number; answered: boolean } | null {
  let answered = false
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]
    const text = r.text ?? ''
    if (r.kind === 'user') {
      if (!isNoticeText(text, r.source, r.system) && text.trim()) answered = true
      continue
    }
    if (r.kind === 'assistant' && text.trim() && !r.system) return { text, at: i, answered }
  }
  return null
}

/** The open request at the end of a chat's log, unanswered by the person, or null. */
export function chatAwaitsPerson(rows: TailRow[]): PersonWait | null {
  const last = latestReply(rows)
  if (!last || last.answered) return null
  return openRequestIn(last.text)
}

/** The ask block a message leaves open, when there is one (for the self-answer check). */
export function openAskOf(rows: TailRow[]): ChoiceSpec | null {
  const last = latestReply(rows)
  if (!last || last.answered) return null
  return extractAsk(last.text)
}

/**
 * Main relayed a question of agent #ticket (its ask block names the agent, or starts with #N) and
 * the person has not written in Main since.
 */
export function relayedFor(mainRows: TailRow[], ticket: number | null | undefined): boolean {
  if (ticket == null) return false
  for (let i = mainRows.length - 1; i >= 0; i--) {
    const r = mainRows[i]
    const text = r.text ?? ''
    if (r.kind === 'user') {
      if (!isNoticeText(text, r.source, r.system) && text.trim()) return false
      continue
    }
    if (r.kind !== 'assistant' || !text.includes('```ask')) continue
    const re = /```ask\s*\n[\s\S]*?```/g
    let m: RegExpExecArray | null
    while ((m = re.exec(text))) {
      const spec = extractAsk(m[0]) as (ChoiceSpec & { agent?: unknown; ask?: unknown }) | null
      if (!spec) continue
      if (parseAskRef(spec.ask)?.ticket === ticket || leadTicket(spec) === ticket) return true
    }
  }
  return false
}

/**
 * The agent has settled its own question since it asked: its last ask in these rows was answered,
 * replaced, withdrawn, or the agent moved on (shared/ask-link.ts `askThread`, the one rule). Main's
 * relayed copy of that question is then obsolete, whatever Main's chat still shows (2026-12-02, MOFF
 * #128: the person answered "1-2 mins" in the agent's own chat, the agent switched pace and went on
 * "WAITING ON the reminder send", and the keeper kept saying "it waits on you" because Main's copy
 * of the old question had no click on it).
 */
export function askSettledInRows(rows: TailRow[]): boolean {
  const thread: ThreadRow[] = []
  rows.forEach((r, i) => {
    const text = r.text ?? ''
    if ((r.kind !== 'user' && r.kind !== 'assistant') || !text.trim()) return
    thread.push({
      kind: r.kind,
      text,
      at: i,
      ...(r.kind === 'user' && isNoticeText(text, r.source, r.system) ? { notice: true } : {})
    })
  })
  const asks = askThread(thread)
  const last = asks[asks.length - 1]
  return !!last && !!last.closed
}

/**
 * Everything at once: an open permission request, the agent's own open ask / NEEDS YOU, or its
 * question relayed by the Conductor and still unanswered. The reason, or null when nothing waits.
 */
export function awaitsPerson(f: {
  rows: TailRow[]
  openApproval?: boolean
  mainRows?: TailRow[]
  ticket?: number | null
}): PersonWait | null {
  if (f.openApproval) return 'a permission request'
  const last = latestReply(f.rows)
  // The person (or Main with their answer) wrote to it since: nothing of theirs is open here.
  if (last?.answered) return null
  const own = last ? openRequestIn(last.text) : null
  if (own) return own
  if (f.mainRows && relayedFor(f.mainRows, f.ticket) && !askSettledInRows(f.rows))
    return 'a question relayed to the person'
  return null
}

function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[“”"'‘’`*_]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The agent's reply picks one of its own pending options ("I'm picking "Yes, switch to DHCP"",
 * "Going with option 1"). The option's label, or null. Only for a reply with no answer from the
 * person in between: the caller checks that.
 */
export function pickedOwnOption(ask: ChoiceSpec, reply: string): string | null {
  const text = norm(reply)
  if (!text) return null
  const verb =
    /\b(?:i(?:'| a)?m (?:picking|choosing|going with|taking|selecting)|i(?:'ll| will)? ?(?:pick|choose|go with|take|select|opt for)|picking|choosing|going with|chose|picked|selected|opting for|my (?:pick|choice) is|answer(?:ing)? (?:it )?(?:myself|with))\b/
  const options = ask.options.filter(
    (o) => o && typeof o.label === 'string' && norm(o.label).length >= 3
  )
  for (let i = 0; i < options.length; i++) {
    const label = norm(options[i].label)
    const quoted = new RegExp(
      `[“"'‘]${options[i].label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[”"'’]`,
      'i'
    )
    if (quoted.test(reply) && verb.test(text)) return options[i].label
    if (text.includes(label) && verb.test(text)) return options[i].label
    if (new RegExp(`\\boption (?:#)?${i + 1}\\b`).test(text) && verb.test(text))
      return options[i].label
  }
  return null
}

/**
 * A reply that answers the agent's own pending ask with no answer from the person in between: the
 * rows before the reply (oldest first; the reply itself may be the last row and is skipped) end on
 * the agent's ask, then only Superagent's notices. The picked label and the question, or null.
 */
export function selfAnswer(
  rows: TailRow[],
  reply: string
): { label: string; question: string } | null {
  let i = rows.length - 1
  if (i >= 0 && rows[i].kind === 'assistant' && (rows[i].text ?? '') === reply) i--
  let notices = 0
  for (; i >= 0; i--) {
    const r = rows[i]
    const text = r.text ?? ''
    if (r.kind === 'user') {
      if (!isNoticeText(text, r.source, r.system) && text.trim()) return null
      notices++
      continue
    }
    if (r.kind !== 'assistant' || !text.trim() || r.system) continue
    if (notices === 0) return null
    const ask = text.includes('```ask') ? extractAsk(text) : null
    if (!ask) return null
    const label = pickedOwnOption(ask, reply)
    return label ? { label, question: ask.question ?? '' } : null
  }
  return null
}
