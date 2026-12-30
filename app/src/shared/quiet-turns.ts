/**
 * How Superagent's own messages to an agent read in the chat (2026-12-01: the WePush Conductor on
 * the phone showed a whole "[Superagent] heartbeat: nothing happened for 10 min. #103 … Say
 * nothing to the person unless something changed for them." as a big grey paragraph, then Main's
 * own "Nothing new for you. Two things still need your answer: …" as a bubble).
 *
 * The full text still goes to the model; only what is DRAWN changes, on the Mac window
 * (EasyChat → SystemNoticeRow), on the way to the phone (companion session), in the phone's push
 * and chat-list preview, and on the phone itself (`QuietTurns.swift` mirrors these rules).
 *
 * 1. A `[Superagent]` / `[Conductor]` notice is one short line in the Conductor's own voice
 *    (`noticeLine`): "Let me check on the agents…", "Checking on #142…", "#212 finished, let me
 *    look". Never the instructions, the list of waiting agents or the load.
 * 2. A wake-up (heartbeat, watch, promise reminder) is a check whose answer may be silence. Its
 *    line ends in "…" (the phone keys on that). When Main's turn after it ends with nothing for
 *    the person (`[quiet]`, which the prompt asks for, or an older "Nothing new…" reply), the
 *    turn folds into that line: "Checked on the agents at 23:56, nothing new". While it runs,
 *    only the line shows. A check in a row of quiet checks replaces the one before it.
 * 3. An assistant message starting with `[quiet]` is never drawn, wherever it is.
 */

import { describeNotice, isSystemNotice, type NoticeKind } from './system-notice'
import { parseFinishHead } from './conductor-finish'
import { oncePer } from './once-per'

/** What Main answers a wake-up with when nothing changed for the person. Never drawn. */
export const QUIET_MARK = '[quiet]'

/** Wake-ups whose answer may be silence: Main checks and acts; the person hears only news. */
const WAKE_KINDS: ReadonlySet<NoticeKind> = new Set(['heartbeat', 'stalled-work', 'watch', 'promise'])

export interface NoticeLike {
  text?: string
  source?: string
}

/** A notice that wakes Main for a check whose answer may be silence. */
export function isWakeNotice(m: NoticeLike): boolean {
  if (!isSystemNotice(m)) return false
  const t = m.text ?? ''
  const kind = describeNotice(t).kind
  // "never came true and was removed" is a watch notice too, but Main has to say what still waits.
  return WAKE_KINDS.has(kind) && !/\bnever came true\b/.test(t)
}

const short = (s: string, n = 40): string => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s)

/** "#212" when the text has the agent's number, else its title in quotes. */
function who(title?: string, ticket?: number): string {
  if (ticket != null) return `#${ticket}`
  return title ? `"${short(title)}"` : 'An agent'
}

/** "#1", "#1 and #2", "#1, #2 and #3", "4 agents". */
function listOf(tickets: string[], count?: number): string {
  const u = [...new Set(tickets)]
  if (!u.length) return count && count > 1 ? `${count} agents` : 'An agent'
  if (u.length > 3) return `${u.length} agents`
  return u.length === 1 ? u[0] : `${u.slice(0, -1).join(', ')} and ${u[u.length - 1]}`
}

const HEARTBEAT_LINE = 'Let me check on the agents…'

/**
 * The line a notice is drawn as, in the Conductor's voice. Short (one line), plain, and never
 * the instructions behind it. Wake-ups end in "…" and nothing else does.
 */
export function noticeLine(text: string): string {
  const v = describeNotice(text)
  const d = v.detail
  const ag = who(v.title, v.ticket)
  let m: RegExpExecArray | null
  switch (v.kind) {
    case 'heartbeat':
      return HEARTBEAT_LINE
    case 'stalled-work': {
      const tickets = d.match(/^- #\d+/gm)?.map((x) => x.slice(2)) ?? []
      return tickets.length ? `${listOf(tickets)} went quiet, let me look…` : 'Some work went quiet, let me look…'
    }
    case 'watch': {
      if (/\bnever came true\b/.test(d)) return 'A watch ran out, so let me say what still waits'
      const cond = /^Watch "(.+?)"/.exec(d)?.[1] ?? ''
      const tickets = cond.match(/#\d+/g) ?? []
      if (tickets.length) return `Checking on ${listOf(tickets)}…`
      if (/^load/.test(cond)) return 'The Mac has room now, picking up what waited…'
      return 'Time to pick up what I said I would…'
    }
    case 'promise':
      return `${ag} finished a turn, let me check…`
    case 'finished': {
      const f = parseFinishHead(d)
      const tickets = (f?.count === 1 ? /^#\d+/.exec(f.names)?.[0] : null) ?? null
      if (f?.count === 1)
        return `${tickets ?? `"${short(f.names.replace(/^#\d+\s*/, ''))}"`} finished, let me look`
      const names = f?.names ?? ''
      return `${listOf(names.match(/#\d+/g) ?? [], f?.count)} finished, let me look`
    }
    case 'needs-you':
      return `${ag} needs you, let me look`
    case 'stopped':
      return `${ag} stopped, let me look`
    case 'ready':
      return `${ag} is ready to land, let me check it`
    case 'review-needed':
      return `${ag} finished, starting a review`
    case 'verdict':
      if ((m = /^Review findings to settle: (\d+) card/.exec(d)))
        return m[1] === '1' ? 'An agent answered its review, let me check the fixes…' : `${m[1]} agents answered their reviews, let me check the fixes…`
      return `The review of ${ag} is in`
    case 'no-evidence':
      return `${ag} finished without real-data checks, asking for them`
    case 'overlap':
      return 'A few agents changed the same files, checking the result'
    case 'keep-going':
      return /Continue from where you stopped/.test(text)
        ? 'Told it to pick up where it stopped'
        : /What you (?:waited for happened|were waiting on can no longer happen)/.test(text)
          ? 'Told it what it waited for already happened'
          : /Still waiting on /.test(text)
            ? 'Asked whether it is still waiting'
            : 'Told it to keep going'
    case 'resume':
      return /^The Mac is free now/.test(d)
        ? 'The Mac has room now, carrying on'
        : 'Superagent restarted, picking up where it stopped'
    default:
      break
  }
  if ((m = /^Reminder: (?:#(\d+) )?"(.+?)" finished/.exec(d)))
    return `${who(m[2], m[1] ? Number(m[1]) : undefined)} finished, let me tell you`
  // Newer wording than describeNotice's "Needs you: … Tell the person".
  if (
    (m =
      /^The session "(.+?)" went idle and Conductor did not send it on\. (Needs you|Stopped)/.exec(
        d
      ))
  )
    return `${who(m[1])} ${m[2] === 'Needs you' ? 'needs you' : 'stopped'}, let me look`
  if (/^\(Superagent: your last turn was cut off by a usage limit/.test(d))
    return 'Carrying on after a usage limit'
  if (/another account/i.test(d)) {
    const t = /#\d+/.exec(d)?.[0]
    return t ? `Moving ${t} to another account` : 'Moving to another account'
  }
  if (/^The reviewer of /.test(d)) return `The review of ${ag} ended without a verdict`
  if (/was held while the Mac was busy/.test(d)) return `Sending ${ag} its brief again`
  if (/^Your review ended without a verdict line/.test(d)) return 'Asked for the verdict line'
  if ((m = /^(.+?) works by itself now, as the person set it up\. This is the job for (\w+)/.exec(d))) return `By itself: the job for ${m[2]}`
  return 'Looking at something Superagent flagged'
}

/** The line once a quiet check is over: "Checked on the agents at 23:56, nothing new". */
export function checkedLine(line: string, at: string, checks = 1, since?: string): string {
  const on = /^Checking on (.+?)…$/.exec(line)?.[1]
  const what =
    line === HEARTBEAT_LINE ? 'Checked on the agents' : on ? `Checked on ${on}` : 'Checked'
  const more = checks > 1 && since ? ` (${checks} checks since ${since})` : ''
  return `${what} at ${at}, nothing new${more}`
}

/** "Nothing new for you.", "No change.", "Still nothing", "All quiet." */
const NOTHING_NEW =
  /^\W*(nothing (new|changed|has changed|to report|moved)|no (news|change|changes|update|updates)\b|still (nothing|no change|the same)|all quiet|quiet\b|no-?op\b)/i

/**
 * A reply with nothing for the person. `afterWake`: it answers a heartbeat / watch / reminder.
 * `streaming`: the words are still arriving, so "[qu" may become the mark.
 */
export function quietReply(text: string, afterWake: boolean, streaming = false): boolean {
  const t = text.trim()
  if (t.toLowerCase().startsWith(QUIET_MARK)) return true
  if (streaming && t && QUIET_MARK.startsWith(t.toLowerCase())) return true
  if (!afterWake) return false
  if (!t) return true
  return NOTHING_NEW.test(t)
}

/** One row of a conversation. `other`: a tool step, a diff, a thought, a file. */
export interface QuietRow {
  role: 'user' | 'assistant' | 'other'
  text?: string
  source?: string
  streaming?: boolean
  /** When it arrived (ms), for "Checked at 23:56". */
  at?: number
  /** It ends the agent's turn (a turn-end event, or the reply that carries the turn's tokens). */
  endsTurn?: boolean
}

export type Fate = { hide: true } | { line: string }

/** What one row says by itself, read once: the plan is made again at every streamed word. */
const facts = oncePer((r: QuietRow) => {
  const notice = r.role === 'user' && isSystemNotice(r)
  return {
    notice,
    line: notice ? noticeLine(r.text ?? '') : '',
    wake: notice && isWakeNotice(r),
    marked: r.role === 'assistant' && quietReply(r.text ?? '', false, r.streaming)
  }
})

/**
 * What happens to each row (by index, conversation order); rows not in the map are drawn as they
 * are. `clock` writes a time the way the chat does ("23:56").
 */
export function quietPlan(
  rows: readonly QuietRow[],
  clock: (ms: number) => string
): Map<number, Fate> {
  const plan = new Map<number, Fate>()
  /** The last quiet check that is still on screen, to be replaced by the next one in a row. */
  let prev: { index: number; checks: number; since: string; line: string } | null = null
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]
    const f = facts(r)
    if (f.marked) {
      plan.set(i, { hide: true })
      continue
    }
    if (!f.notice) {
      // Anything drawn ends a run of quiet checks.
      if (
        r.role === 'user' ||
        (r.role === 'assistant' && (r.text ?? '').trim()) ||
        r.role === 'other'
      )
        prev = null
      continue
    }
    const line = f.line
    plan.set(i, { line })
    if (!f.wake) {
      prev = null
      continue
    }
    // The turn it started: up to its end (a line the app writes later is not its answer), or the
    // next message into the agent (the person or another notice).
    let end = i + 1
    while (end < rows.length && rows[end].role !== 'user') if (rows[end++].endsTurn) break
    let last = -1
    for (let j = end - 1; j > i; j--)
      if (rows[j].role === 'assistant' && (rows[j].text ?? '').trim()) {
        last = j
        break
      }
    const lastRow = last >= 0 ? rows[last] : null
    if (lastRow && !quietReply(lastRow.text ?? '', true, lastRow.streaming)) {
      prev = null // news: the turn is drawn as it is
      continue
    }
    for (let j = i + 1; j < end; j++) plan.set(j, { hide: true })
    // Still running (nothing said yet, or "[qu" arriving): only the line, "Let me check…".
    const over = !!lastRow && !lastRow.streaming
    if (!over) {
      prev = null
      i = end - 1
      continue
    }
    const at = lastRow.at ?? r.at
    const when = at != null ? clock(at) : ''
    if (prev && prev.line === line) {
      plan.set(prev.index, { hide: true })
      prev = { index: i, checks: prev.checks + 1, since: prev.since, line }
    } else prev = { index: i, checks: 1, since: r.at != null ? clock(r.at) : when, line }
    plan.set(i, { line: checkedLine(line, when, prev.checks, prev.since) })
    i = end - 1
  }
  return plan
}

/**
 * `items` as drawn: hidden rows left out, notices given their line through `withLine`. The same
 * array when nothing changes.
 */
export function applyQuiet<T>(
  items: readonly T[],
  view: (it: T) => QuietRow,
  withLine: (it: T, line: string) => T,
  clock: (ms: number) => string
): T[] {
  const plan = quietPlan(items.map(view), clock)
  if (!plan.size) return items as T[]
  const out: T[] = []
  items.forEach((it, i) => {
    const f = plan.get(i)
    if (!f) out.push(it)
    else if ('line' in f) out.push(withLine(it, f.line))
  })
  return out
}

/**
 * The Mac's side of the phone link, one conversation's events in order. A notice goes as a
 * `notice` with its line (every phone draws those quietly); a quiet reply, and the steps of a
 * wake-up turn, go as `hidden` (an event kind no phone draws). Nothing is dropped: the phone reads
 * a missing sequence number as a gap. Streaming text of a wake-up turn is held back; the finished
 * reply arrives as an event anyway. Folding a finished quiet check into "Checked at…" is the
 * phone's (it can redraw; a sent event cannot be taken back).
 */
export class PhoneQuiet {
  private wake = new Map<string, boolean>()
  private stream = new Map<string, string>()

  /** What this event becomes on the phone: as it is, `hidden`, or a `notice` with this text. */
  view(
    chatId: string,
    data: { kind: string; text?: string; source?: string }
  ): 'as-is' | 'hidden' | { notice: string } {
    if (data.kind === 'user') {
      this.stream.delete(chatId)
      this.wake.set(chatId, isWakeNotice(data))
      return isSystemNotice(data) ? { notice: noticeLine(data.text ?? '') } : 'as-is'
    }
    const waking = this.wake.get(chatId) === true
    if (data.kind === 'assistant') {
      this.stream.delete(chatId)
      return quietReply(data.text ?? '', waking) ? 'hidden' : 'as-is'
    }
    if (data.kind === 'turn_end') {
      // The check is over: what the app writes after it is not part of it.
      this.stream.delete(chatId)
      this.wake.delete(chatId)
      return 'as-is'
    }
    if (waking && ['tool', 'tool_result', 'thinking', 'diff'].includes(data.kind)) return 'hidden'
    return 'as-is'
  }

  /** Whether a piece of streaming text is held back from the phone. */
  holdsDelta(chatId: string, text: string): boolean {
    if (this.wake.get(chatId)) return true
    const so = (this.stream.get(chatId) ?? '') + text
    this.stream.set(chatId, so.length > 64 ? so.slice(0, 64) : so)
    return quietReply(so, false, true)
  }
}

/** Plain-text rows (oldest first) as their visible text, for a chat-list preview. */
export function lastVisibleText(
  rows: readonly QuietRow[],
  clock: (ms: number) => string
): string | null {
  const plan = quietPlan(rows, clock)
  for (let i = rows.length - 1; i >= 0; i--) {
    const f = plan.get(i)
    if (f && 'hide' in f) continue
    if (rows[i].role === 'other') continue
    const text = (f && 'line' in f ? f.line : (rows[i].text ?? '')).replace(/\s+/g, ' ').trim()
    if (text) return text.slice(0, 140)
  }
  return null
}
