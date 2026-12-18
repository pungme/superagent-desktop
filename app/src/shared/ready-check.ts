/**
 * Ready to check is not the person's queue (2026-12-18, "dont ask user to check unless user is really
 * needed. conductor should default to be the one who is checking it"; the picture: a Conductor with 40
 * agents piled up in Ready to check). Pure rules; main/conductor-tools.ts `readyCheckSweep` applies them
 * and `conductor_check_result` records what Main found.
 *
 * - An agent that ends Ready to check is checked by Superagent and the Conductor: screenshots, real-data
 *   runs, git and the done check, the live URL, or a reviewer (conductor_review).
 * - Pass: Done (it closes like any Done agent), or, when its commits are still off main, ONE line with the
 *   person's go to land it. Fail: back to the agent with what failed.
 * - Only what truly needs a person stays with them, as one plain line, never "Ready to check": a real
 *   physical device, a sign-in / credentials, a payment, a release / merge / deploy go.
 * - The backlog goes a few at a time (`pickReadyBatch`), never all at once.
 */

export type PersonKind = 'device' | 'login' | 'payment' | 'go'

export interface PersonPart {
  kind: PersonKind
  /** One line for the card: what the person must do. */
  line: string
}

/** A sign-in, credentials or access only the person can give (Superagent never types a password). */
const LOGIN =
  /\b(?:needs?|requires?|your|ask(?:s|ing)? (?:you )?for|blocked (?:on|by)|waiting (?:on|for)|once you)\b[^.;]{0,30}\b(?:sign(?:ing)?[- ]?in|log(?:ging)?[- ]?in|credentials?|passwords?|api keys?|access tokens?|2fa|one[- ]time codes?|apple id|vpn access|ssh access|admin access)\b|\b(?:sign(?:ing)?[- ]?in|log(?:ging)?[- ]?in|credentials?|passwords?|api keys?|2fa|one[- ]time codes?)\b[^.;]{0,30}\b(?:from you|by you|you (?:have|need) to)\b/i
/**
 * A check only a REAL device can do (the person's phone in hand, TestFlight install, camera, Face ID):
 * stricter than conductor-ready's DEVICE_ONLY, which also takes "iPhone 17 screenshots" (a simulator).
 */
const REAL_DEVICE =
  /\b(?:real|physical|actual)\s+(?:devices?|phones?|iphones?|ipads?|hardware|mac)\b|\b(?:install(?:ed)?|try|test)\b[^.;]{0,30}\b(?:from|via|on|in)\s+testflight\b|\bon your (?:own )?(?:phone|iphone|ipad|device|watch)\b|\b(?:camera|face id|touch id|biometrics?|nfc|haptics?)\b[^.;]{0,30}\b(?:check|verif\w*|test\w*|try)\b/i
/** Money: a payment, a purchase, billing. */
const PAYMENT =
  /\b(?:payments?|pay for|purchases?|buy(?:ing)?|billing|credit card|card details|checkout|invoice to pay|paid plan|subscription)\b[^.;]{0,40}\b(?:you|your|needed|required|approve|go)\b|\b(?:you|your)\b[^.;]{0,30}\b(?:payments?|pay|purchase|buy|billing|card)\b/i
/** The person's go for something that leaves the room: a release, a merge to main, a deploy, a store submission. */
const GO =
  /\b(?:your|pung'?s?|the person'?s?|owner'?s?)\s+(?:go|ok(?:ay)?|approval|sign[- ]?off|yes|call|decision)\b[^.;]{0,40}\b(?:merge|merging|land|landing|release|releasing|deploy|deploying|ship|shipping|publish|submit|prod)\w*|\b(?:merge|land|release|deploy|ship|publish|submit)\w*\b[^.;]{0,30}\b(?:your|pung'?s?|the person'?s?)\s+(?:go|ok(?:ay)?|approval|sign[- ]?off|call)\b|\b(?:awaiting|waiting (?:for|on)|needs?)\s+(?:your\s+|a\s+|the\s+)?(?:merge|release|deploy|landing|ship)\s+(?:go|ok|approval)\b|\b(?:prod(?:uction)?\s+reads?|prod(?:uction)?\s+access)\b[^.;]{0,30}\b(?:go|approval)\b/i

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim()
const cut = (s: string, max: number): string => {
  const t = squash(s)
  return t.length <= max ? t : `${t.slice(0, max - 1).replace(/[\s,;:.]+\S*$/, '')}…`
}

/**
 * What only a person can do, from the card's reason and the end of the report; null when the gap is
 * something Superagent and the Conductor can check themselves (a screen, a test run, git, a URL).
 * A go to land or release is returned too: it stays the person's, but only AFTER the work was checked
 * (`readyPlan` checks first).
 */
export function personPart(why: string, reply = ''): PersonPart | null {
  const tail = reply.slice(-700)
  const both = `${why}\n${tail}`
  if (LOGIN.test(both)) return { kind: 'login', line: 'Your part: sign in or give access' }
  if (PAYMENT.test(both)) return { kind: 'payment', line: 'Your part: the payment' }
  if (REAL_DEVICE.test(both))
    return { kind: 'device', line: 'Your part: try it on a real device' }
  if (GO.test(both)) return { kind: 'go', line: 'Your go to land it' }
  return null
}

export type ReadyPlan =
  /** Only the person can close this gap: the card says what, one line. */
  | { act: 'person'; part: PersonPart }
  /** The Conductor checks it: the agent is put in the next batch for Main. */
  | { act: 'check' }

/**
 * Where a Ready to check agent goes. A device, a sign-in or a payment is the person's at once (nothing to
 * check first that would change it). Everything else, a release / merge go included, is checked by the
 * Conductor first; the go reaches the person only once the work passed (`passOutcome`).
 */
export function readyPlan(i: { why: string; reply: string }): ReadyPlan {
  const p = personPart(i.why, i.reply)
  if (p && p.kind !== 'go') return { act: 'person', part: p }
  return { act: 'check' }
}

/** What a passing check makes of the agent. */
export function passOutcome(i: {
  unmerged: number
  shipKnown: boolean
  /** Its branch, for the line. */
  branch?: string
  why: string
  reply: string
}): { state: 'done'; why: string } | { state: 'waiting'; why: string } {
  const part = personPart(i.why, i.reply)
  if (part && part.kind !== 'go') return { state: 'waiting', why: part.line }
  if (i.shipKnown && i.unmerged > 0)
    return {
      state: 'waiting',
      why: `Your go to land it: checked, ${i.unmerged} commit${i.unmerged === 1 ? '' : 's'} off main${i.branch ? ` on ${i.branch}` : ''}`
    }
  if (part?.kind === 'go') return { state: 'waiting', why: 'Your go to release it: checked' }
  return { state: 'done', why: 'checked by the Conductor' }
}

// ---- the batch -------------------------------------------------------------------------------------

export interface ReadyCandidate {
  chatId: string
  /** Its report, as a key (shared/conductor-finish.ts finishSig): a new report is a new check. */
  sig: string
  /** When its report was written. */
  endedAt: number
}

export interface SentCheck {
  sig: string
  at: number
  /** Main recorded a result for this report (conductor_check_result): never in flight, never handed over again. */
  settled?: boolean
}

/** At most this many agents are being checked by Main at once, per project. */
export const READY_BATCH = 3
/** A fresh report goes to Main with the finish report itself; the sweep takes it only after this. */
export const READY_FRESH_MS = 10 * 60_000
/** Main did not settle a check in this long: it is asked again. */
export const READY_RESEND_MS = 3 * 3_600_000
/** One batch per project at most this often. */
export const READY_BATCH_EVERY_MS = 10 * 60_000

/**
 * The next few Ready agents Main checks now: the oldest first, never more than READY_BATCH in flight
 * (sent for the same report within READY_RESEND_MS and still Ready), never a fresh report.
 */
export function pickReadyBatch(
  cands: ReadyCandidate[],
  sent: ReadonlyMap<string, SentCheck>,
  now: number,
  opts: { max?: number; lastBatchAt?: number | null; everyMs?: number } = {}
): string[] {
  const max = opts.max ?? READY_BATCH
  if (opts.lastBatchAt != null && now - opts.lastBatchAt < (opts.everyMs ?? READY_BATCH_EVERY_MS)) return []
  const inFlight = cands.filter((c) => {
    const s = sent.get(c.chatId)
    return !!s && !s.settled && s.sig === c.sig && now - s.at < READY_RESEND_MS
  }).length
  const room = max - inFlight
  if (room <= 0) return []
  return cands
    .filter((c) => {
      const s = sent.get(c.chatId)
      if (s && s.sig === c.sig && (s.settled || now - s.at < READY_RESEND_MS)) return false
      return now - c.endedAt >= READY_FRESH_MS
    })
    .sort((a, b) => a.endedAt - b.endedAt)
    .slice(0, room)
    .map((c) => c.chatId)
}

// ---- the words ---------------------------------------------------------------------------------------

export interface ReadyItem {
  ticket: number | null
  title: string
  /** What it said is left (the card's reason). */
  why: string
  /** Pictures its report names (absolute paths). */
  images?: string[]
  /** "3 commits off main on feat/x", "on main". */
  git?: string
}

const name = (i: Pick<ReadyItem, 'ticket' | 'title'>): string =>
  `${i.ticket != null ? `#${i.ticket} ` : ''}"${i.title || 'Untitled'}"`

/** How Main checks a Ready agent, in its prompt and in every batch. */
export const READY_CHECK_HOW =
  'Ready to check is YOUR queue, not the person\'s: you check the work yourself and never ask the person to look at something you can look at. ' +
  'For each agent: read its report and the person\'s ask (conductor_inspect_session, conductor_recall), open every screenshot it names with Read and compare it with the ask (right screen, light and dark for UI, real-shaped data, nothing cut off or broken), ' +
  'run the done check and git (conductor_verify, conductor_check on_main / url / release), and when the change is code that nobody independent has looked at, start a reviewer (conductor_review) instead of guessing. ' +
  'Then record the result with conductor_check_result: passed true with what you checked (it becomes Done and closes, or, with commits off main, one line asking the person\'s go to land it), ' +
  'or passed false with exactly what failed (it goes back to the agent to fix and verify itself). A reviewer you started records nothing yet: call conductor_check_result after its verdict. ' +
  'Only a real physical device, a sign-in or credentials, a payment, or a release / merge / deploy go is the person\'s, and they get it as ONE line, never as "please check".'

/** The message that hands Main the next few Ready agents to check. */
export function readyCheckText(items: ReadyItem[], left: number): string {
  const blocks = items.map((i) => {
    const lines = [`${name(i)}: ${cut(i.why || 'ready to check', 220)}${i.git ? ` (${i.git})` : ''}`]
    for (const p of (i.images ?? []).slice(0, 3)) lines.push(`  screenshot: ${p}`)
    return lines.join('\n')
  })
  return [
    `[Superagent] Check ${items.length === 1 ? "this agent" : `these ${items.length} agents`} yourself now (Ready to check${left > 0 ? `; ${left} more after these, a few at a time` : ''}):`,
    blocks.join('\n'),
    READY_CHECK_HOW,
    'Tell the person only what changed for them, in one line per agent (passed and closed, sent back with what failed, or the one thing that is theirs). Nothing changed for them: reply [quiet].'
  ].join('\n\n')
}

/** What the agent is sent when the Conductor's check failed. */
export function failedCheckText(failed: string, checked?: string): string {
  return (
    `[Conductor] I checked your work and it does not pass yet: ${squash(failed)}` +
    (checked ? `\nWhat I checked: ${squash(checked)}` : '') +
    '\nFix it, verify it yourself (the tests, the real screens in light and dark with real-shaped data, git), and report again. Do not hand the check to the person.'
  )
}

/**
 * The worker's standing rule (its system prompt): verify your own work before you report, and Ready to
 * check is only for what a person must do.
 */
export const SELF_VERIFY_RULE =
  'Verify your own work before you report: run the tests for what you changed, open the real result (screens in light and dark with real-shaped data, the live URL, git) and look at it yourself. ' +
  'Never end with "nobody has looked yet", "not visually verified" or "please check" for something you could check: check it. ' +
  'ready_to_check (READY TO CHECK) is only for what truly needs a person: a real physical device, a sign-in or credentials, a payment, or a release / merge / deploy go; name that one thing. ' +
  'The Conductor checks every Ready to check report and sends it back when it fails.'
