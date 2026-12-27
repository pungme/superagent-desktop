/**
 * Conductor keeps worker sessions going: when a session goes idle, decide from its last reply
 * whether the job is finished, needs the person, or merely stopped early (on a question it could
 * answer itself, a "want me to continue?", or halfway through its list). Pure helpers shared by
 * main and tests; the wiring (watching turns, sending the nudge) is in main/conductor-keepgoing.ts.
 *
 * Deliberately conservative: when the reply is not clearly one of these, nothing is sent.
 */

import { NO_SELF_ANSWER, openRequestIn } from './awaits-person'

export type IdleVerdict =
  | { kind: 'finished' }
  | { kind: 'needs-person'; why: string }
  | { kind: 'continue'; nudge: string }
  | { kind: 'unsure' }

/** Nudges in a row, with no message from the person in between, before Conductor stops. */
export const MAX_NUDGES_PER_RUN = 6
/** Nudged turns that did nothing (no tool, same words) before Conductor calls it a loop. */
export const MAX_IDLE_STRIKES = 2

const GUIDE =
  `Keep going until the whole task is done. Stop only if you truly need me for a decision, a permission, a payment or missing credentials, and then say exactly what you need. ${NO_SELF_ANSWER}`

function plain(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** What the person has to supply: each pattern names a kind of block no agent can get past alone. */
const NEEDS_PERSON: [RegExp, string][] = [
  [
    /\b(need|needs|require|requires|missing|waiting (?:for|on)|awaiting|provide|give me|send me|share)\b[^.?!]{0,70}\b(password|passcode|api[ -]?key|credentials?|secret|access token|auth(?:entication)? token|2fa|two-factor|one-time code|verification code|login|sign[ -]?in|captcha|ssh key|certificate)\b/i,
    'it needs credentials or a login'
  ],
  [
    /\b(?:no|missing|don'?t have|do not have|lack)\b[^.?!]{0,30}\b(credentials?|api[ -]?key|access|permissions?)\b/i,
    'it is missing access'
  ],
  [
    /\b(payment|credit card|billing|purchase|subscription|invoice|pay for|upgrade (?:the|your) plan)\b[^.?!]{0,60}\b(need|required|requires|confirm|approve|authori[sz]e|go ahead)\b|\b(need|require|requires|confirm|approve|authori[sz]e)\b[^.?!]{0,60}\b(payment|credit card|billing|purchase|subscription|invoice)\b/i,
    'it involves a payment'
  ],
  [
    /\b(need|needs|requires?|waiting (?:for|on)|awaiting|without)\b[^.?!]{0,40}\b(your (?:permission|approval|authori[sz]ation|go[- ]ahead|ok(?:ay)?|sign[- ]off)|permission from you|approval from you)\b|\bpermission denied\b|\bnot (?:allowed|permitted|authori[sz]ed) to\b/i,
    'it needs a permission'
  ],
  [
    /\b(which (?:one|option|approach|of these|do you)|do you prefer|would you prefer|your (?:call|decision|choice)|up to you|you (?:decide|choose|pick)|need(?:s)? your (?:decision|input|call|answer|confirmation|go))\b/i,
    'it needs a decision from you'
  ],
  [
    /\b(delete|drop|wipe|erase|force[- ]push|overwrite|discard|destroy|reset --hard)\b[^.?!]{0,60}\b(production|prod\b|live|database|all data|history|main branch|master)\b[^.!]{0,80}\?/i,
    'it wants to do something destructive'
  ]
]

/** A "want me to continue?" or its cousins: the work is not over, the agent is just asking. */
const CONTINUE_OFFER =
  /\b(?:want|would you like|do you want|shall|should|can|may)\s+(?:me|i|we)\b[^.?!]{0,40}\b(continue|proceed|keep going|carry on|go ahead|go on|move on|next step|the rest|remaining|finish (?:it|this|the)|start (?:on|with)|implement|apply|run|do (?:that|this|it)|fix|make|add|update)\b[^.?!]{0,80}\?|\b(?:let me know|say the word|tell me|just say) if you(?:'d| would)? (?:like|want)\b[^.?!]{0,40}\b(continue|proceed|keep going|go ahead|next)\b|\bready to (?:continue|proceed|go on)\b|\bshall i (?:continue|proceed|go ahead)\b|\bpaus(?:e|ed|ing) here\b|\bstopp(?:ing|ed) here\b|\bto be continued\b|\bi can (?:continue|proceed|keep going)\b/i

/** Words that make an offer a pure extra, after the job is reported done. */
const REAL_CONTINUE_WORD =
  /\b(continue|proceed|keep going|carry on|go on|next step|the rest|remaining|finish)\b/i

/** Unfinished business the agent states itself. */
const UNFINISHED =
  /(?:^|[.!?]\s+)(?:next(?:,| up)?\s+(?:i(?:'ll| will)|we(?:'ll| will)|step|is)|still to do|remaining|what'?s left|todo|i(?:'ll| will) (?:now|next|then) )[^.?!]{0,200}(?:[.!?]|$)|\b(?:i(?:'ll| will| am going to)|going to)\b[^.?!]{0,80}\bnext\b|\bnot (?:yet )?(?:finished|done|complete)\b|\bstill (?:need|have) to\b|\bhalf(?:way)?\b[^.?!]{0,30}\bthrough\b/i

const FINISHED =
  /\b(done|complete[d]?|finished|all (?:set|done|green|good)|implemented|shipped|pushed|merged|committed|deployed|(?:tests?|checks?|typecheck|build) (?:pass(?:es|ed|ing)?|(?:is|are) green)|nothing (?:left|more|else)|ready (?:for|to) (?:review|merge|use))\b/i

/** A question that ends the reply and is not one of the blocks above: the agent could answer it. */
function endsWithQuestion(text: string): boolean {
  return /\?\s*(?:["')\]]+)?\s*$/.test(text)
}

/**
 * Read a session's last reply and say whether it is finished, needs the person, or stopped early.
 * `hasOpenApproval` is a pending permission dialog: that is always the person's.
 */
export function judgeIdle(reply: string, opts: { hasOpenApproval?: boolean } = {}): IdleVerdict {
  if (opts.hasOpenApproval) return { kind: 'needs-person', why: 'it is waiting on a permission' }
  // Read BEFORE `plain` strips code blocks: an ask block or a NEEDS YOU line is the person's, never
  // a question to answer itself (2026-12-01, #124 picked its own "Yes, switch to DHCP").
  const open = openRequestIn(reply)
  if (open === 'an open ask block') return { kind: 'needs-person', why: 'it asks you to choose' }
  if (open) return { kind: 'needs-person', why: 'it says it needs you' }
  const text = plain(reply)
  if (!text) return { kind: 'unsure' }
  // Only the end of a reply says why it stopped.
  const tail = text.slice(-700)
  for (const [re, why] of NEEDS_PERSON) if (re.test(tail)) return { kind: 'needs-person', why }

  const end = text.slice(-400)
  const finished = FINISHED.test(end)
  const offer = CONTINUE_OFFER.test(end)
  if (offer && (!finished || REAL_CONTINUE_WORD.test(end.slice(-220))))
    return {
      kind: 'continue',
      nudge: `Yes, continue. ${GUIDE}`
    }
  if (finished) return { kind: 'finished' }
  if (UNFINISHED.test(end))
    return { kind: 'continue', nudge: `Continue with what you said comes next. ${GUIDE}` }
  if (endsWithQuestion(end))
    return {
      kind: 'continue',
      nudge: `If that question is one the task, the code or the docs settle, settle it, say what you decided, and carry on. If it is the person's to answer (their decision or go, or anything touching system or network settings, credentials, deleting, deploying, releasing or money), do NOT answer it yourself: ask it again as an \`\`\`ask block and stop. ${GUIDE}`
    }
  return { kind: 'unsure' }
}

/** Nothing but "go on": it carries no new work, so it does not start a new run (see onEvent). */
export function isBareGoOn(text: string): boolean {
  return /^\s*(?:(?:yes|ok(?:ay)?|sure|please|and|just)[,.!]?\s+)*(?:continue|carry on|keep going|go on|go ahead|proceed|resume)(?:\s+(?:please|now|then|with (?:it|that|this|your (?:work|task))|where you (?:stopped|left off)|from (?:there|where you (?:stopped|left off))))*[\s.!]*$/i.test(
    text
  )
}

/** What Conductor remembers about one session between turns (in memory only). */
export interface KeepRun {
  /** Nudges since the person, or the Conductor with new work, last wrote to the session. */
  nudges: number
  /** Nudged turns in a row that made no progress. */
  strikes: number
  /** A fingerprint of the last reply after a nudge, to see the same words again. */
  lastPrint: string
  /** Whether the last thing sent to the session was our nudge. */
  awaiting: boolean
}

export const freshRun = (): KeepRun => ({ nudges: 0, strikes: 0, lastPrint: '', awaiting: false })

/** The same words again (or nearly): a fingerprint that ignores case, spacing and numbers. */
export function printOf(reply: string): string {
  return plain(reply)
    .toLowerCase()
    .replace(/\d+/g, '#')
    .replace(/[^a-z#]+/g, ' ')
    .trim()
    .slice(-240)
}

export type KeepDecision =
  | { act: 'nudge'; text: string }
  | { act: 'stop'; reason: 'limit' | 'loop'; note: string }
  | { act: 'tell'; note: string }
  | { act: 'none' }

/**
 * The whole decision after a turn: given the verdict, whether this turn ran any tool, and the run
 * so far, send a nudge, stop and tell the person (a block, the cap, or a loop), or do nothing.
 * Mutates `run`.
 */
export function decide(
  run: KeepRun,
  verdict: IdleVerdict,
  turn: { tools: number; reply: string }
): KeepDecision {
  const print = printOf(turn.reply)
  if (run.awaiting) {
    // This turn answers our nudge: did it get anywhere?
    const stuck = turn.tools === 0 || (print !== '' && print === run.lastPrint)
    run.strikes = stuck ? run.strikes + 1 : 0
  }
  run.awaiting = false
  run.lastPrint = print
  if (verdict.kind === 'finished' || verdict.kind === 'unsure') return { act: 'none' }
  if (verdict.kind === 'needs-person') return { act: 'tell', note: verdict.why }
  if (run.strikes >= MAX_IDLE_STRIKES)
    return {
      act: 'stop',
      reason: 'loop',
      note: 'it kept stopping without getting anywhere, so Conductor stopped pushing it'
    }
  if (run.nudges >= MAX_NUDGES_PER_RUN)
    return {
      act: 'stop',
      reason: 'limit',
      note: `Conductor already sent it on ${MAX_NUDGES_PER_RUN} times and stopped there`
    }
  run.nudges += 1
  run.awaiting = true
  return { act: 'nudge', text: `[Conductor] ${verdict.nudge}` }
}
