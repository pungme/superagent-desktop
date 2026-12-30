import { judgeReply, waitsOnPerson } from './conductor-state'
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
 * 2026-12-20, the person: "Did u do the send notification only when needs u or significant? Like
 * agent should decide what or when to send". The first cut still pushed every Conductor reply as
 * news. Now the AGENT decides, and Superagent only adds what is plainly actionable:
 * - a question for the person (an ask block / agent_status needs_you, a NEEDS YOU) from the
 *   Conductor or a chat on its own, and a READY TO CHECK only when what is left is a step only the
 *   person can take (`personOnlyAction`: a device, a sign-in, a payment, an approval, a go). That is
 *   "needs you";
 * - a significant outcome: only when the agent called `notify_person` in that turn, with its own
 *   one-sentence text (released, a review verdict, a failure that changes plans). That is the
 *   agent's judgement, not a guess from the reply's words;
 * - everything else stays off the phone: progress notes, "On it", routing receipts ("Started #212"),
 *   answers in a conversation, wake-up checks, and a worker's turns under a Conductor (its Conductor
 *   decides what reaches the person; workers do not get the tool). One exception (2026-12-30): a
 *   worker's own question with choices, which its Conductor no longer repeats.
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
  /** The question with buttons, as asked, when the phone can answer it from the push itself. */
  ask?: PushAsk
}

/**
 * A question the phone can answer from the notification (2026-12-21, "can the option be right away
 * in the push notification?"). Exactly the words and labels of the ask block: the Mac finds the
 * question by them (shared/ask-link.ts `askKey`), so an answer from the push is claimed like a tap
 * in the app (a second answer anywhere finds it taken).
 */
export interface PushAsk {
  question: string
  options: string[]
  /** When the message with the question was written (the chat log's time): an answer from the
   *  push is refused once the person wrote anything in that chat after it. */
  at?: number
}

/**
 * Whether the person wrote in the chat after `at` (Superagent's own notices do not count). A
 * notification's button answers only a question nobody has said anything to yet: the app's ask
 * rule keeps a question open through a follow-up ("what are the 27 columns?", #109), but a button
 * pressed on an old banner must not answer for a conversation that has moved on.
 */
export function personWroteAfter(
  rows: { kind: string; ts: number; data: string }[],
  at: number,
  isNotice: (m: { text?: string; source?: string }) => boolean
): boolean {
  return rows.some((r) => {
    if (r.kind !== 'user' || r.ts <= at) return false
    try {
      return !isNotice(JSON.parse(r.data) as { text?: string; source?: string })
    } catch {
      return true
    }
  })
}

/** Labels longer than this, or more of them, and the push offers "Open" only. */
export const PUSH_ASK_MAX_OPTIONS = 4
export const PUSH_ASK_MAX_LABEL = 60
/** Its JSON above this and it rides without buttons (APNs carries 4 KB, sealed and in base64). */
export const PUSH_ASK_MAX_BYTES = 1400

/**
 * The reply's last ask block as a push can carry it, or null: a multiple-choice question (several
 * picks), more than four options, a long label or a very long question is answered in the app.
 */
export function pushAskOf(reply: string): PushAsk | null {
  const blocks = [...reply.matchAll(ASK_RE)]
  const spec = blocks.length ? parseChoiceSpec(blocks[blocks.length - 1][1]) : null
  if (!spec || spec.multiple || !spec.question?.trim()) return null
  const options = spec.options.map((o) => o.label)
  if (options.length < 2 || options.length > PUSH_ASK_MAX_OPTIONS) return null
  if (options.some((l) => !l.trim() || l.length > PUSH_ASK_MAX_LABEL)) return null
  const ask = { question: spec.question, options }
  return new TextEncoder().encode(JSON.stringify(ask)).length <= PUSH_ASK_MAX_BYTES ? ask : null
}

export type ChatRole = 'conductor' | 'worker' | 'solo'

const MAX_LINE = 140

function clean(s: string): string {
  return (
    s
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      // Heading marks only at a line's start: "#212" keeps its #.
      .replace(/^\s*#+\s+/gm, '')
      .replace(/[*_`>]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
  )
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
  /** The turn's `notify_person` text: the agent chose to tell the person this. */
  notice?: string | null
}): { kind: MomentKind; line: string; ask?: PushAsk } | null {
  const reply = i.reply ?? ''
  if (i.role === 'worker') {
    // Only its question with choices: it stands in the decision card and on the phone as it is
    // (2026-12-30), and its Conductor no longer repeats it. Everything else is its Conductor's.
    if (i.quiet || !reply.trim() || judgeReply(reply).state !== 'needs-you') return null
    const line = askQuestion(reply)
    if (!line) return null
    const ask = pushAskOf(reply)
    return { kind: 'ask', line, ...(ask ? { ask } : {}) }
  }
  const notice = i.notice ? notifyText(i.notice) : ''
  if (!i.quiet && reply.trim()) {
    const j = judgeReply(reply)
    const question = askQuestion(reply)
    if (j.state === 'needs-you') {
      const ask = pushAskOf(reply)
      return {
        kind: 'ask',
        line: question ?? (notice || openingSentence(reply) || 'It has a question for you.'),
        ...(ask ? { ask } : {})
      }
    }
    if (j.state === 'waiting' && waitsOnPerson(j.why))
      return {
        kind: 'ask',
        line: question ?? (notice || openingSentence(reply) || 'It waits for your answer.')
      }
    // READY TO CHECK is mostly the Conductor's queue (it checks screens and tests itself): it
    // reaches the phone only when what is left is something only the person can do.
    if (j.state === 'ready' && personOnlyAction(j.why))
      return { kind: 'ask', line: notice || cut(`Ready for you: ${clean(j.why)}`) }
  }
  // Nothing to answer: only what the agent itself chose to send.
  return notice ? { kind: 'report', line: notice } : null
}

/**
 * Whether a READY TO CHECK's "what is left" is a step only the person can take, said in concrete
 * words (each pattern needs the action itself, aimed at the person, not just a topic word):
 * - a real device: "try it on your iPhone", "on a real device";
 * - a sign-in or a secret: "sign in to App Store Connect", "your Firebase credentials";
 * - a payment: "pay for the domain", "your card details";
 * - an approval: "approve the Apple Developer agreement", "your approval";
 * - a go: "your go to merge", "release go for 2.1.36".
 * "Your check", "review the sidebar card screenshots", "the approval card in light and dark" are
 * the Conductor's to do, and a negated step ("no sign-in needed") is none.
 */
const PERSON_ACTIONS: RegExp[] = [
  /\b(?:on|with|using) (?:your|a real|the real|a physical) (?:iphone|ipad|phone|device|android(?: phone)?)\b/,
  /\b(?:real|physical) (?:iphone|ipad|phone|device)\b/,
  /\b(?:sign|log)[- ]?in (?:to|on|with|once|again|at)\b/,
  /\byour (?:\w+ )?(?:credentials|password|api key|access token|login|2fa code|one[- ]time code)\b/,
  /\b(?:pay for|payment (?:for|of)|your payment|purchase (?:the|a|an)|your (?:credit )?card details|billing details)\b/,
  /\b(?:approve|accept|sign) (?:the|a|an|this|that) (?!\w+ (?:card|screen|screenshots?|ui|view|row|sheet)\b)/,
  /\byour (?:approval|sign-?off|permission)\b/,
  /\byour go\b/,
  /\b(?:release|merge|deploy|publish|submission|submit|testflight|app store) go\b/,
  /\bgo (?:to|for) (?:the )?(?:release|merge|deploy|publish|submit)/
]

const NEGATED =
  /\b(?:no|not|without|never|nothing)\b\s+(?:\w+\s+){0,2}(?:needed|required|sign-?in|login|payment|device|approval|go|action|credentials|step)\b/

export function personOnlyAction(why: string | undefined): boolean {
  const w = (why ?? '').toLowerCase().replace(/\s+/g, ' ').trim()
  if (!w || NEGATED.test(w)) return false
  return PERSON_ACTIONS.some((re) => re.test(w))
}

/** The agent's tool for telling the person something significant (main/push-intent.ts). */
export const NOTIFY_TOOL = 'notify_person'

export const NOTIFY_TOOL_DESCRIPTION =
  'Send the person a push to their phone about a SIGNIFICANT outcome they would want to hear now, away from the Mac: a release or deploy went out, a review passed or failed, work they asked for is finished and checked, something broke that changes the plan. Never for progress ("started", "working on it", "sent it to #212"), acknowledgements, answers in a conversation, or a check that found nothing. Do not use it for questions: an ask block (or agent_status needs_you) reaches the phone by itself. At most once per turn; one sentence saying what happened, no greeting.'

/** The notice as the phone shows it: one plain sentence, cut to fit. Empty when there is none. */
export function notifyText(raw: string): string {
  return cut(clean(raw ?? ''))
}

/** The same news from the same chat within this long is a repeat. */
export const NOTICE_REPEAT_MS = 6 * 60 * 60_000

export function isRepeatNotice(
  last: { text: string; at: number } | undefined,
  text: string,
  now: number
): boolean {
  if (!last || now - last.at > NOTICE_REPEAT_MS) return false
  const norm = (s: string): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
  return norm(last.text) === norm(text)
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
  /** Buttons: only when this push carries exactly one new question, and it can be answered so. */
  ask?: PushAsk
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
    chatId: (asks[0] ?? reports[0]).chatId,
    // Two questions in one push: which one would a button answer? The app, then.
    ...(asks.length === 1 && asks[0].ask ? { ask: asks[0].ask } : {})
  }
}

/** The same push again (nothing new to say) is not sent. */
export function digestSig(p: DigestPush): string {
  return `${p.kind}|${p.title}|${p.body}${p.ask ? `|${p.chatId}` : ''}`
}
