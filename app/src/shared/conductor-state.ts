/**
 * Where a Conductor agent honestly stands. Pure: main judges and saves it, every surface (the
 * list, the fleet strip, the sidebar counts, the phone) reads the same answer.
 *
 * - working:   its turn is running, or background work it started (a build, a deploy watch, a
 *              sub-agent) is still live.
 * - needs-you: an open approval, an ask block, a question or proposal waiting for the person's go,
 *              or Conductor flagged that it needs a decision.
 * - waiting:   its turn ended and it says it is waiting on something outside: CI, a build, a
 *              deploy, a review, someone's reply.
 * - idle:      stopped, not finished, nothing pending. The default when unsure.
 * - done:      it reported its task complete (pushed / merged / released / answered, nothing open),
 *              or the person or Conductor marked it done.
 * - closed:    closed in the Conductor.
 *
 * Structured signals win over words: approvals, ask blocks, the turn and background tasks, then the
 * status line agents are told to end with (DONE / NEEDS YOU / WAITING ON <x>), and only then the
 * text heuristics below. When the words are not clear, it is Idle, never Done.
 */

export type AgentState = 'working' | 'needs-you' | 'waiting' | 'idle' | 'done' | 'closed'

/** What the last reply says, judged when the turn ends and saved with the agent. */
export type ReplyState = 'needs-you' | 'waiting' | 'idle' | 'done'

export interface ReplyJudgement {
  state: ReplyState
  /** A few words on why ("waiting on CI", "status line: DONE", "asks for a go"). */
  why: string
  /** True when the agent's own status line said it. */
  marked?: boolean
}

/**
 * Bump when the rules below change: saved states from an older version are judged again from each
 * agent's last reply on the next start (`recomputeStates` in main).
 */
export const STATE_RULES_VERSION = 1

/** The line every worker is asked to end its report with. */
export const STATUS_LINE_RULE =
  'End every report with one status line of its own, exactly one of: "DONE" (your task is finished and checked, and nothing is left open), "NEEDS YOU: <what you need>" (a decision, a go, an answer, access), or "WAITING ON <what>" (CI, a build, a review, someone\'s reply). Never write DONE while something still runs, is unchecked or waits for a go.'

function plain(text: string): string {
  return text
    .replace(/```(?:ask|json)?[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/[`*_>#]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

/**
 * The agent's own status line, when its reply ends with one: "DONE", "Status: done",
 * "NEEDS YOU: pick a threshold", "WAITING ON CI". Bare words count only in capitals, so a closing
 * "Done." in a sentence is not taken for the marker; "Status:" may be any case.
 */
export function statusLine(reply: string): ReplyJudgement | null {
  const lines = reply
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .map((l) => l.replace(/[*_`>#]+/g, '').trim())
    .filter(Boolean)
  for (const raw of lines.slice(-3).reverse()) {
    const prefixed = /^(?:status|state)\s*[:-]\s*(.+)$/i.exec(raw)
    const body = prefixed ? prefixed[1].trim() : raw
    const word = prefixed ? body.toUpperCase() : body
    let m: RegExpExecArray | null
    if (/^DONE\b\.?\s*(?:[-:—–]|$)/.test(word))
      return { state: 'done', why: 'status line: DONE', marked: true }
    if ((m = /^NEEDS YOU\b\s*[:\-—–]?\s*(.*)$/.exec(word)))
      return {
        state: 'needs-you',
        why: body.slice(body.length - m[1].length).trim() || 'status line: NEEDS YOU',
        marked: true
      }
    if ((m = /^WAITING(?: ON| FOR)?\b\s*[:\-—–]?\s*(.*)$/.exec(word)))
      return {
        state: 'waiting',
        why: `waiting on ${body.slice(body.length - m[1].length).trim() || 'something'}`,
        marked: true
      }
    if (/^(?:IDLE|STOPPED|BLOCKED)\b/.test(word))
      return { state: 'idle', why: `status line: ${word.split(/\s/)[0]}`, marked: true }
  }
  return null
}

/** The person has to answer, decide or give a go. */
const NEEDS_YOU: [RegExp, string][] = [
  [
    /\b(need|needs|require|requires|missing|waiting (?:for|on)|awaiting)\b[^.?!]{0,70}\b(password|passcode|api[ -]?key|credentials?|secret|access token|2fa|one-time code|verification code|login|sign[ -]?in|captcha)\b/i,
    'needs access'
  ],
  [
    /\b(need|needs|requires?|waiting (?:for|on)|awaiting|without)\b[^.?!]{0,40}\b(your (?:permission|approval|go[- ]ahead|go|ok(?:ay)?|sign[- ]off|decision|input|call|answer|confirmation|reply)|a go from you)\b/i,
    'waits for your go'
  ],
  [
    /\b(which (?:one|option|approach|of these|do you)|do you (?:prefer|want)|would you (?:prefer|like)|your (?:call|decision|choice)|up to you|you (?:decide|choose|pick))\b/i,
    'needs a decision'
  ],
  [
    /\b(tell me|let me know|say)\b[^.?!]{0,30}\b(if|whether|which|when|once)\b[^.?!]{0,30}\b(you|want|go|ok|okay|agree|approve|prefer|start|proceed)\b/i,
    'asks for a go'
  ],
  [
    /\b(?:want|would you like|do you want|shall|should|can|may) (?:me|i|we)\b[^.?!]{0,140}\?/i,
    'asks for a go'
  ],
  [
    /\b(?:i(?:'d| would) (?:use|suggest|propose|recommend|go with)|my (?:proposal|suggestion|recommendation) is|i propose|i suggest|i recommend|proposed (?:plan|thresholds?|values?|change))\b/i,
    'a proposal waiting for your go'
  ],
  [
    /\b(?:once|when|after|if) you (?:approve|agree|confirm|say (?:go|yes|ok)|give the go|decide|pick|choose)\b/i,
    'waits for your go'
  ],
  [
    /\b(?:you can run|run (?:it|this|that|the (?:check|script|command)) yourself|(?:please|could you|can you) (?:run|try|check|test|look|open|sign in|log in|confirm))\b/i,
    'asks you to do something'
  ],
  [/\?\s*["')\]]*\s*$/, 'asks you a question']
]

/** Something outside the agent is still running or has to answer. */
const WAITING: [RegExp, string][] = [
  [
    /\b(builds?|ci|pipelines?|deploy(?:ment)?s?|workflows?|jobs?|checks?|tests?|test suite|release|notari[sz]ation|rollout|migration|review(?:er)?|run)\b[^.?!]{0,50}\b(?:is|are|still|now)\s+(?:still\s+)?(running|in progress|queued|pending|building|deploying|underway|going)\b/i,
    'waiting on a build or deploy'
  ],
  [
    /\b(?:usually|typically|normally|should) takes?\b[^.?!]{0,30}\b(?:minutes?|mins?|hours?|seconds?)\b/i,
    'waiting on a build or deploy'
  ],
  [
    /\b(?:waiting|wait) (?:for|on)\b[^.?!]{0,60}\b(ci|build|deploy|pipeline|checks?|tests?|review|reply|answer|response|approval|merge|release|notari[sz]ation|them|him|her|zoltan|laci|ceren|apple|github)\b/i,
    'waiting on someone else'
  ],
  [
    /\b(?:i(?:'ll| will)|will) (?:check|report|come back|follow up|let you know|look again|verify|confirm)\b[^.?!]{0,60}\b(?:when|once|after|as soon as)\b/i,
    'will report back when it finishes'
  ],
  [
    /\b(?:once|when|after|as soon as) (?:it|they|the (?:build|ci|deploy|pipeline|checks?|tests?|run|release|review)s?) (?:finish(?:es)?|pass(?:es)?|completes?|lands?|is done|are done|goes green|go green)\b/i,
    'waiting for it to finish'
  ],
  [
    /\b(?:started|kicked off|triggered|queued)\b[^.?!]{0,40}\b(build|ci|deploy|pipeline|release|workflow|run)\b/i,
    'waiting on a build or deploy'
  ],
  [/\b(?:waiting for|awaiting) (?:a |the )?(?:reply|answer|response)\b/i, 'waiting on a reply']
]

/** The task is reported complete. */
const DONE_WORDS =
  /\b(pushed|merged|released|deployed|shipped|landed|published|is (?:now )?live|are (?:now )?live|(?:is|are) (?:all )?(?:done|complete|finished|fixed)|all (?:done|set)|(?:task|work|job|fix) (?:is )?(?:done|complete|finished)|nothing (?:left|more|else|open)|answered|(?:tests?|checks?|ci) (?:pass(?:es|ed)?|(?:is|are) green))\b/i

/** It says itself the job is not over. */
const NOT_DONE =
  /\b(?:not (?:yet|done|finished|complete|verified|tested|seen)|haven'?t (?:yet )?(?:seen|tested|verified|checked|finished|run|pushed|merged)|has(?:n'?t| not) (?:yet )?(?:been )?(?:seen|tested|verified|merged|deployed)|still (?:need|have) to|next,? i(?:'ll| will)|remaining|to do:|todo|left to do|half(?:way)?|blocked|could(?:n'?t| not)|unable to|didn'?t work|(?:still|now|is|are) (?:failing|broken|red)|(?:ci|build|tests?|deploy|checks?|pipeline)\b[^.?!]{0,20}\bfailed)\b/i

/**
 * A reply that stops mid-work: it ends on what it is doing now ("Checking which file…", "Adding a
 * test for…", "Running vitest:"), or on the next step it means to take ("Then I'd go straight to…").
 */
function endsMidWork(text: string): boolean {
  if (/[:…]\s*$/.test(text)) return true
  const last =
    text
      .split(/(?<=[.!?])\s+/)
      .filter(Boolean)
      .pop() ?? ''
  return (
    /^(?:now,? |next,? |then,? )?(?:checking|running|building|adding|fixing|looking|writing|testing|re-?running|re-?rendering|re-?building|reading|trying|updating|waiting|starting|moving|doing|making|switching|wiring|measuring|capturing|taking)\b/i.test(
      last
    ) || /\b(?:then|next|after that),? i(?:'d| would|'ll| will)\b/i.test(last)
  )
}

/**
 * Judge an agent's last reply. Order: its own status line; then needs-you (a question or proposal
 * at the end outranks the work report above it); then waiting; then done only on a clear
 * completion with nothing contradicting it; else idle.
 */
export function judgeReply(reply: string): ReplyJudgement {
  const line = statusLine(reply)
  if (line) return line
  if (/```ask\b/.test(reply)) return { state: 'needs-you', why: 'asks you to choose' }
  const text = plain(reply)
  if (!text) return { state: 'idle', why: 'no report' }
  // A go asked for anywhere near the end ("Prod: waiting for your go." above the notes) counts.
  const tail = text.slice(-600)
  const wide = text.slice(-1500)
  for (const [re, why] of NEEDS_YOU)
    if (re.test(re.source.endsWith('$') ? tail : wide)) return { state: 'needs-you', why }
  for (const [re, why] of WAITING) if (re.test(tail)) return { state: 'waiting', why }
  if (DONE_WORDS.test(tail) && !NOT_DONE.test(tail) && !endsMidWork(text))
    return { state: 'done', why: 'reported finished' }
  return { state: 'idle', why: 'stopped without a clear finish' }
}

export interface StateInput {
  closed: boolean
  /** An approval (permission dialog) of its is open. */
  approval: boolean
  /** Its last message ends with an unanswered ask block. */
  ask: boolean
  /** Its turn is running. */
  generating: boolean
  /** Background tasks or sub-agents of its still live. */
  background: number
  /** Conductor's keep-going note ("Needs you: …" / "Stopped: …"), cleared when it works again. */
  keepNote?: string
  /** The saved state: judged from its last reply, or marked by the person / Conductor. */
  saved?: { state: ReplyState; by?: 'agent' | 'person' | 'conductor' } | null
  /** Its review: one running is a wait, a failed one is not done. */
  review?: 'reviewing' | 'verified' | 'needs-fixes' | 'inconclusive' | null
}

/** The one place that says which state an agent is in. */
export function agentState(i: StateInput): AgentState {
  if (i.closed) return 'closed'
  if (i.approval) return 'needs-you'
  if (i.generating) return 'working'
  if (i.ask) return 'needs-you'
  if (i.background > 0) return 'working'
  const saved = i.saved?.state
  const marked = i.saved?.by === 'person' || i.saved?.by === 'conductor'
  if (marked && saved === 'done') return 'done'
  if (i.keepNote && /^needs you\b/i.test(i.keepNote)) return 'needs-you'
  if (!saved) return 'idle'
  if (saved === 'done') {
    if (i.review === 'reviewing') return 'waiting'
    if (i.review === 'needs-fixes') return 'idle'
  }
  return saved
}

/** The legacy four-value status older phones decode: waiting and done read as idle there. */
export function legacyStatus(s: AgentState): 'working' | 'needs-you' | 'idle' | 'closed' {
  return s === 'waiting' || s === 'done' ? 'idle' : s
}

export const STATE_WORD: Record<AgentState, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  waiting: 'Waiting',
  idle: 'Idle',
  done: 'Done',
  closed: 'Closed'
}
