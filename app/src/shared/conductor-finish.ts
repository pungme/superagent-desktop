import { judgeReply, endsMidWork, statusLine, waitsOnPerson } from './conductor-state'
import { judgeIdle } from './conductor-keepgoing'
import { imagesInText } from './agent-images'
import { withAskRef } from './ask-link'
import { CHECK_BEFORE_REPORTING, CHECK_BEFORE_REPORTING_SHORT, auditFinish, auditText, type ImageFact } from './finish-audit'

/**
 * Finish reports (2026-11-30, WD-231): the Conductor told the person "#123 is still making the
 * mockups, I'll show them here as soon as they're ready", saved no promise, and when #123 ended its
 * turn with a DONE report and three screenshots nothing woke it: the person had to ask "status?".
 * Following up must never depend on the model remembering a promise, so every finish that carries
 * a real result or needs the person wakes the project's Conductor with a `[Superagent] Finished:`
 * message, and the Conductor tells the person on its own. These are the rules; main/conductor-finish.ts
 * has the timers (batching, holding while Main works, one report per finish).
 */

export type FinishKind = 'done' | 'needs-you' | 'result'

export interface FinishJudgement {
  report: boolean
  kind?: FinishKind
  /** A few words on why (tests and the agent log). */
  why: string
}

/** Shorter than this, and with no picture, a turn without a status line is chatter ("OK, on it."). */
const MIN_RESULT_CHARS = 160

/** The reply's last words promise more work of its own: a progress note, not a result. */
const FORWARD =
  /\b(?:i(?:'ll| will| am going to|'m going to)|will (?:report|check|tell|show|confirm|continue|come back|ping)|next,? i|now i|then i|still (?:running|building|working|waiting)|in about \d+ ?(?:min|minutes|h)|check back|rendering now|building now|is running|are running)\b/i

const plain = (t: string): string =>
  t
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()

/**
 * Whether a finished turn is worth a report to the person. Only real results and things that need
 * them: a DONE line, an ask block or NEEDS YOU, a question to the person, or a finished report of
 * some substance. Never a failed or limit-stopped turn (the stall watcher resumes those), never a
 * turn the keeper or the stall watcher will send on (it ended mid-work), never a WAITING ON a build.
 */
export function finishKind(
  reply: string,
  opts: { ok?: boolean; isLimit?: boolean; hasOpenApproval?: boolean } = {}
): FinishJudgement {
  if (opts.ok === false) return { report: false, why: 'turn failed' }
  if (opts.isLimit) return { report: false, why: 'usage limit' }
  const text = plain(reply)
  const pictures = imagesInText(reply).length
  if (!text && !pictures) return { report: false, why: 'no report' }
  const j = judgeReply(reply)
  // The agent's own status line is the strongest word there is.
  if (j.marked) {
    if (j.state === 'done') return { report: true, kind: 'done', why: j.why }
    // It wrote DONE but its report says otherwise (asks, offers, left something open): still a
    // result Main should see, not a finish it may call done.
    if (statusLine(reply)?.state === 'done')
      return waitsOnPerson(j.why)
        ? { report: true, kind: 'needs-you', why: j.why }
        : { report: true, kind: 'result', why: j.why }
    if (j.state === 'needs-you') return { report: true, kind: 'needs-you', why: j.why }
    // Ready to check: its side is finished, the person should look; Main tells them what.
    if (j.state === 'ready') return { report: true, kind: 'result', why: `ready to check: ${j.why}` }
    // "NEEDS YOU: …" without choices is saved as Waiting for the person's answer: still theirs.
    if (j.state === 'waiting' && waitsOnPerson(j.why))
      return { report: true, kind: 'needs-you', why: j.why }
    if (j.state === 'waiting' && /\b(?:you|your|pung)\b/i.test(j.why))
      return { report: true, kind: 'needs-you', why: j.why }
    return { report: false, why: `status line: ${j.state} (${j.why})` }
  }
  if (j.state === 'needs-you') return { report: true, kind: 'needs-you', why: j.why }
  // Mid-work narration is never a finish, whatever words an earlier sentence held.
  if (endsMidWork(text)) return { report: false, why: 'ends mid-work' }
  const idle = judgeIdle(reply, { hasOpenApproval: opts.hasOpenApproval })
  // The keeper sends it on by itself: a report now would be a step, not a result.
  if (idle.kind === 'continue') return { report: false, why: 'the keeper sends it on' }
  if (j.state === 'waiting' && (waitsOnPerson(j.why) || /^(?:your|access)/.test(j.why)))
    return { report: true, kind: 'needs-you', why: j.why }
  // Only the open approval of needs-person is certain; its word guesses ("involves a payment")
  // fired on 2000 mid-work notes in the replay of real data.
  if (idle.kind === 'needs-person' && opts.hasOpenApproval)
    return { report: true, kind: 'needs-you', why: idle.why }
  if (j.state === 'waiting') return { report: false, why: `waits on ${j.why}` }
  if (endsMidWork(text)) return { report: false, why: 'ends mid-work' }
  if (FORWARD.test(text.slice(-350))) return { report: false, why: 'promises more work' }
  if (text.length < MIN_RESULT_CHARS && !pictures) return { report: false, why: 'short reply' }
  if (j.why === 'no DONE line' || idle.kind === 'finished' || pictures > 0)
    return { report: true, kind: 'result', why: j.why }
  // A long reply that neither says it finished nor what it waits on: a progress note.
  return { report: false, why: 'progress note' }
}

/**
 * May the sweep report this agent's last reply as a finish right now? Not while it runs again (a
 * nudge, a resume, the person's message: the saved state is the turn before), not while a message
 * waits for it, and never a reply that only narrates what comes next (finishKind).
 */
export function reportableNow(i: { active: boolean; unread: number; reply: string }): boolean {
  if (i.active || i.unread > 0) return false
  return finishKind(i.reply).report
}

export interface FinishItem {
  chatId: string
  title: string
  ticket: number | null
  kind: FinishKind
  /** The whole last reply. */
  reply: string
  /** Its pictures, as absolute paths (or URLs). */
  images: string[]
  /** When the turn ended. */
  at: number
  /** Promises that waited on it ("what" (done when: …)). */
  promises?: string[]
  /** Its picture files as read from disk (size), so a missing or blank one is found without opening it. */
  imageFacts?: ImageFact[]
  /** It asked again what the person had answered, and was given this answer: nothing is left to ask. */
  answered?: string
  /** Names of the tools the agent called in its turn (for the hand-off check); absent = unknown. */
  tools?: string[]
}

const ASK_BLOCK = /```ask\b[\s\S]*?```/g
/** Whether a reply says anything beside its ask block. */
export const saysMoreThanAsk = (reply: string): boolean => /\w/.test(reply.replace(ASK_BLOCK, ''))

/** One finish, as a key: a second turn_end of the same words is the same finish. */
export function finishSig(chatId: string, reply: string): string {
  let h = 0
  for (let i = 0; i < reply.length; i++) h = (h * 31 + reply.charCodeAt(i)) | 0
  return `${chatId}:${reply.length}:${h}`
}

const label = (i: Pick<FinishItem, 'ticket' | 'title'>): string =>
  `${i.ticket != null ? `#${i.ticket} ` : ''}"${i.title || 'A session'}"`

const KIND_WORDS: Record<FinishKind, string> = {
  done: 'done',
  'needs-you': 'needs the person',
  result: 'finished with a result'
}

/**
 * Whether Main already told the person about this finish, from what Main wrote after it ended:
 * a message that names the agent by its number or its title.
 */
export function alreadyReported(
  item: Pick<FinishItem, 'ticket' | 'title'>,
  mainSaidSince: string[]
): boolean {
  const num = item.ticket != null ? new RegExp(`#${item.ticket}\\b`) : null
  const title = item.title?.trim().toLowerCase()
  // A ticket key in its title ("WD-231 Recommendation score badge"): Main often names it so.
  const keys = (item.title?.match(/\b[A-Z][A-Z0-9]{1,9}-\d+\b/g) ?? []).map(
    (k) => new RegExp(`\\b${k}\\b`)
  )
  return mainSaidSince.some(
    (t) =>
      (num && num.test(t)) ||
      keys.some((k) => k.test(t)) ||
      (!!title && title.length >= 6 && t.toLowerCase().includes(title))
  )
}

/** The report's words for one agent, kept short enough that 17 at once still fit one message. */
function excerpt(reply: string, max: number): string {
  // Pictures are listed apart; code blocks other than an ask block are noise for the person.
  const t = reply
    .replace(/!\[[^\]]*\]\([^)]*\)\s*/g, '')
    .replace(/```(?!ask\b)[\s\S]*?```/g, '[code]')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (t.length <= max) return t
  // An ask block at the end must reach Main whole: it says what is asked and which options there are.
  const ask = /```ask\b[\s\S]*?```/.exec(t)?.[0] ?? ''
  const room = Math.max(200, max - ask.length)
  const head = t.replace(ask, '').trim()
  const cut = head.slice(0, room).replace(/\s+\S*$/, '')
  return `${cut} …${ask ? `\n${ask}` : ''}`
}

/**
 * The message that wakes Main: every agent that finished in this batch, one block each. `known`: the whole
 * order is further up in its conversation (since the last compaction), so it goes in short: 3.2 KB word for
 * word with every finish filled a busy Conductor (2026-12-29).
 */
export function finishReportText(items: FinishItem[], known = false): string {
  const n = items.length
  const per = n <= 2 ? 1400 : n <= 5 ? 700 : 350
  const pics = n <= 5 ? 4 : 2
  const head =
    n === 1
      ? `[Superagent] Finished: ${label(items[0])} ${KIND_WORDS[items[0].kind]}.`
      : `[Superagent] Finished: ${n} agents. ${items.map((i) => `${label(i)} ${KIND_WORDS[i.kind]}`).join('; ')}.`
  const how = known ? CHECK_BEFORE_REPORTING_SHORT :
    'Do the next step BEFORE you report (2026-12-13, never relay a finish without it): for each agent below whose work is on main (conductor_verify) with nothing open, mark it done but do not close it: the person has not seen it yet, and Superagent closes it by itself once they have. A real-device check stays a to-do for the person, not a reason to leave it unmarked. Start or send whatever else an agent can do. ' +
    'Tell the person now, on your own, in one short message (they did not ask and should not have to): ' +
    'per agent one or two plain sentences with what it delivered, or exactly what it needs from them. ' +
    'Show its screenshots inline by copying the image lines below as they are. If its report ends with an ' +
    'ask block AND nothing after it in the report settles it, the person already has that question in their decision card: do not repeat it, add at most one line with what you checked or would take; ' +
    'a question the report or the state block shows as answered, withdrawn or no longer mattering is not open: say where the agent stands in one line. Before you say done or on main, ' +
    'call conductor_verify for it. Leave out Superagent internals and anything the person already knows. ' +
    CHECK_BEFORE_REPORTING
  const blocks = items.map((i) => {
    // Its ask block carries the hidden reference Main copies into its relay (shared/ask-link.ts).
    const lines = [
      `${label(i)} — ${KIND_WORDS[i.kind]}. Its report:`,
      i.answered != null ? excerpt(i.reply.replace(ASK_BLOCK, ''), per) : excerpt(withAskRef(i.reply, i.ticket), per)
    ]
    if (i.answered != null)
      lines.push(`(It also asked again what the person had answered: "${i.answered}". Superagent gave it that answer; it is no open question.)`)
    const imgs = i.images.slice(0, pics)
    if (imgs.length) {
      lines.push('Screenshots:')
      for (const p of imgs) lines.push(`![${label(i).replace(/"/g, '')}](${p})`)
      if (i.images.length > imgs.length)
        lines.push(`(${i.images.length - imgs.length} more: open the agent's report)`)
    }
    const audit = auditText(auditFinish(i.reply, i.images, i.imageFacts, i.tools))
    if (audit) lines.push(audit)
    if (i.promises?.length)
      lines.push(
        `You promised: ${i.promises.join('; ')}. If that is now true, do the follow-up and close the promise.`
      )
    return lines.join('\n')
  })
  return [head, how, ...blocks].join('\n\n')
}

/** For the quiet notice in Main's chat: who finished. */
export function parseFinishHead(detail: string): { names: string; count: number } | null {
  const one = /^Finished: (#\d+ )?"(.+?)" (done|needs the person|finished with a result)\./.exec(detail)
  if (one) return { names: `${one[1] ?? ''}${one[2]}`.trim(), count: 1 }
  const many = /^Finished: (\d+) agents\. (.+?)\.(?:\n|$)/.exec(detail)
  if (many) return { names: many[2], count: Number(many[1]) }
  return null
}

/**
 * The app's own report when the model did not write one (its turn failed, or it stayed silent):
 * one plain line with the agent and what it said last, and its first pictures. Never empty.
 */
export function plainFinishLine(i: FinishItem): string {
  const words = i.reply
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const first = (/^(.{20,240}?[.!?])(?:\s|$)/.exec(words)?.[1] ?? words.slice(0, 240)).trim()
  const what =
    i.kind === 'needs-you' ? 'needs you' : i.kind === 'done' ? 'is done' : 'finished'
  const lines = [`${label(i)} ${what}${first ? `: ${first}` : '.'}`]
  for (const p of i.images.slice(0, 4)) lines.push(`![${label(i).replace(/"/g, '')}](${p})`)
  lines.push('(Not checked by the Conductor: this is the agent\'s own report, unread and unverified.)')
  return lines.join('\n\n')
}
