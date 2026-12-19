import { judgeReply, waitsOnPerson } from './conductor-state'
import { finishKind } from './conductor-finish'
import { ASK_RE, parseChoiceSpec } from './ask-block'

/**
 * Which moments reach the phone as a push, and how a project's burst reads as ONE push.
 *
 * 2026-12-19, the person, with a lock screen of three "Claude is done · wepush — Tap to see what it
 * did." in a minute: "lets do a smarter push notification like this is pointless. More like which
 * project needs you etc. not just for every reply." Before, every turn end of every chat buzzed the
 * phone, workers under a Conductor included (the Conductor already watches those and tells the
 * person what matters).
 *
 * Now a turn end pushes only when it is worth the person's attention:
 * - a worker under a Conductor: never (its Conductor relays what matters, as the Conductor's turn);
 * - the Conductor itself: when it asks the person (an ask block, a go) or reports something (any
 *   turn with words for the person; its wake-up checks that found nothing are quiet already);
 * - an answer to what the person typed at the Mac: only when it asks them something (they are
 *   reading it there);
 * - a chat on its own (no Conductor over it): when it asks, waits on the person, or finishes with a
 *   real result (`finishKind`: a DONE, a READY TO CHECK, a report of substance), never a progress
 *   note, a WAITING ON a build or a one-line "On it."
 * Permission prompts keep their own push (Approve / Deny on it); the agent's Notification hook,
 * which only ever announced that same prompt or "waiting for your input", no longer pushes.
 *
 * What is pushed is kept per project until the phone is opened (`createPushDigest` in
 * main/companion/push-digest.ts) and every push for the project says all of it: "Needs you · 2
 * questions", "Release 2.1.36 as a beta? · Which header?". APNs replaces the project's previous
 * push (one collapse id per project), and iOS groups them by project (thread-id).
 */

export type MomentKind = 'ask' | 'report'

export interface Moment {
  kind: MomentKind
  chatId: string
  /** The sentence the push shows: the question, or the reply's opening sentence. */
  line: string
  /** The chat's own title, said for a chat on its own ("Fix the header"); none for the Conductor. */
  about?: string
  at: number
}

export type ChatRole = 'conductor' | 'worker' | 'solo'

const MAX_LINE = 140

function clean(s: string): string {
  return s
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function cut(s: string, n = MAX_LINE): string {
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s
}

/** The reply's opening sentence, never a status line or an ask block. */
export function openingSentence(reply: string): string {
  const body = reply
    .replace(/```[\s\S]*?```/g, '\n')
    .split('\n')
    .map(clean)
    .filter(
      (l) =>
        l &&
        !/^(?:DONE|READY (?:TO|FOR) \w+|NEEDS YOU|WAITING(?: ON| FOR)?)\b/.test(l) &&
        !/^progress\s*:/i.test(l) &&
        !/^check\s*:/i.test(l)
    )
  const first = body[0] ?? ''
  const sentence = /^(.{12,}?[.!?])(?:\s|$)/.exec(first)?.[1] ?? first
  return cut(sentence)
}

/** The question of the reply's last ask block, if any. */
export function askQuestion(reply: string): string | null {
  const blocks = [...reply.matchAll(ASK_RE)]
  const spec = blocks.length ? parseChoiceSpec(blocks[blocks.length - 1][1]) : null
  const q = spec?.question ? clean(spec.question) : ''
  return q ? cut(q) : null
}

/**
 * Whether a finished turn is worth a push, and what it says. `reply` is the turn's last reply with
 * its agent_status call folded in (shared/agent-status.ts `withStatus`), `quiet` a wake-up check
 * that found nothing for the person (shared/quiet-turns.ts).
 */
export function turnMoment(i: {
  role: ChatRole
  reply: string | null | undefined
  quiet?: boolean
  /**
   * Who started the turn: the person at the Mac, the person on the phone, or Superagent (a
   * finished agent, a check). An answer to what the person just typed at the Mac is read there:
   * only a question in it still reaches the phone.
   */
  startedBy?: 'mac' | 'phone' | 'superagent'
}): { kind: MomentKind; line: string } | null {
  if (i.role === 'worker' || i.quiet) return null
  const reply = i.reply ?? ''
  if (!reply.trim()) return null
  const j = judgeReply(reply)
  const question = askQuestion(reply)
  if (j.state === 'needs-you')
    return {
      kind: 'ask',
      line: question ?? (openingSentence(reply) || 'It has a question for you.')
    }
  if (j.state === 'waiting' && waitsOnPerson(j.why))
    return {
      kind: 'ask',
      line: question ?? (openingSentence(reply) || 'It waits for your answer.')
    }
  if (j.state === 'ready')
    return {
      kind: 'ask',
      line: openingSentence(reply) || cut(`Ready for you to check: ${j.why}.`)
    }
  const line = openingSentence(reply)
  if (!line || i.startedBy === 'mac') return null
  if (i.role === 'conductor') return { kind: 'report', line }
  const f = finishKind(reply)
  if (!f.report) return null
  return { kind: f.kind === 'needs-you' ? 'ask' : 'report', line }
}

/**
 * What a project's push says: the moments not pushed before, and how many questions pushed
 * earlier are still open (said as a count, never repeated: one unanswered question at the top of
 * every push buried what was new, 2026-12-19 replay).
 */
export interface DigestPush {
  kind: 'needs-you' | 'done'
  title: string
  body: string
  /** The chat a tap opens: the oldest open question, else the newest report. */
  chatId: string
}

function said(m: Moment): string {
  return m.about ? `${cut(m.about, 40)}: ${m.line}` : m.line
}

/**
 * One push for the project. The phone puts the project's name in front ("wepush · Needs you"), so
 * the title says what kind of thing it is and the body is the sentence itself. Never "Tap to see
 * what it did.": a moment without words is never kept.
 */
export function digestPush(moments: Moment[], earlierAsks = 0): DigestPush | null {
  if (!moments.length) return null
  const still =
    earlierAsks > 0
      ? earlierAsks === 1
        ? '1 earlier question is still open.'
        : `${earlierAsks} earlier questions are still open.`
      : ''
  const asks = moments.filter((m) => m.kind === 'ask').sort((a, b) => a.at - b.at)
  const reports = moments.filter((m) => m.kind === 'report').sort((a, b) => b.at - a.at)
  const parts: string[] = []
  let title: string
  if (asks.length) {
    const open = asks.length + earlierAsks
    title = open === 1 ? 'Needs you' : `Needs you · ${open} questions`
    parts.push(...asks.slice(0, 3).map(said))
    if (asks.length > 3) parts.push(`and ${asks.length - 3} more`)
    if (reports.length)
      parts.push(
        reports.length === 1 ? `Also: ${said(reports[0])}` : `Also ${reports.length} updates.`
      )
  } else {
    title =
      reports.length === 1
        ? reports[0].about
          ? cut(reports[0].about, 60)
          : 'Update'
        : `${reports.length} updates`
    parts.push(
      ...(reports.length === 1
        ? [reports[0].line]
        : reports
            .slice(0, 3)
            .map(said)
            .concat(reports.length > 3 ? [`and ${reports.length - 3} more`] : []))
    )
  }
  if (still) parts.push(still)
  return {
    kind: asks.length ? 'needs-you' : 'done',
    title,
    body: cut(parts.join(parts.length > 1 ? '\n' : ' '), 400),
    chatId: (asks[0] ?? reports[0]).chatId
  }
}

/** The same push again (nothing new to say) is not sent. */
export function digestSig(p: DigestPush): string {
  return `${p.kind}|${p.title}|${p.body}`
}
