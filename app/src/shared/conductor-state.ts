/**
 * Where a Conductor agent honestly stands. Pure: main judges and saves it, every surface (the
 * cards, the compact column, the fleet strip, the sidebar counts, the phone) reads the same answer.
 *
 * - working:   its turn is running.
 * - needs-you: an open approval, an ask block, a question or proposal waiting for the person's go,
 *              or Conductor flagged that it needs a decision.
 * - waiting:   its turn ended but its work is not finished: a live background task or Monitor, a
 *              build slot or the load, CI, a deploy, a review, a reply, Conductor about to send it
 *              on, or it simply stopped short. Always with a short reason ("build slot", "e2e run").
 * - done:      a finished report with no task still alive (or marked done); "not on main yet" when
 *              its commits are only on its branch.
 * - closed:    closed in the Conductor.
 * (`idle` is kept only as a saved judgement and for older Macs; it shows as Waiting.)
 *
 * Structured signals win over words: approvals, ask blocks, the turn, background tasks and the
 * keeper, then the status line agents are told to end with (DONE / NEEDS YOU / WAITING ON <x>),
 * and only then the text heuristics below. When the words are not clear, it is Waiting, never Done.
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
export const STATE_RULES_VERSION = 2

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
        why: body.slice(body.length - m[1].length).trim() || 'not finished',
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

/** Its turn ended but its work goes on somewhere, or it will pick it up later. */
const WAITING: RegExp[] = [
  /\b(builds?|ci|pipelines?|deploy(?:ment)?s?|workflows?|jobs?|checks?|tests?|test suite|e2e(?: run)?|release|notari[sz]ation|rollout|migration|review(?:er)?|run|waiter|watcher|monitor|poller)\b[^.?!]{0,50}\b(?:is|are|still|now)\s+(?:still\s+)?(running|in progress|queued|pending|building|deploying|underway|going)\b/i,
  /\b(?:usually|typically|normally|should) takes?\b[^.?!]{0,30}\b(?:minutes?|mins?|hours?|seconds?)\b/i,
  /\b(?:waiting|wait) (?:for|on|until)\b/i,
  /\b(?:i(?:'ll| will)|will) (?:check|report|come back|follow up|let you know|look again|verify|confirm|pick (?:it|this|that) up|continue|resume|carry on)\b[^.?!]{0,60}\b(?:when|once|after|as soon as|later)\b/i,
  /\b(?:will|'ll) (?:tell|notify|ping|wake|alert) (?:me|us)\b/i,
  /\b(?:once|when|after|as soon as|until) (?:it|they|the [\w -]{1,30}?) (?:finish(?:es)?|ends?|pass(?:es)?|completes?|lands?|is done|are done|goes green|go green|falls?|drops?|frees? up)\b/i,
  /\b(?:started|kicked off|triggered|queued|scheduled)\b[^.?!]{0,40}\b(build|ci|deploy|pipeline|release|workflow|run|checks?|tests?|e2e)\b/i,
  /\bqueued\b|\bin the queue\b|\bbehind the (?:load )?gate\b|\bbuild slot\b/i,
  /\b(?:pick (?:it|this|that) up|continue|resume) later\b/i
]

/** What it waits on, in a word or two: "build slot", "CPU", "e2e run", "CI", "a reply". */
const WAIT_REASONS: [RegExp, string][] = [
  [/\b(?:build slot|load gate|gate'?s queue|queued behind)\b/i, 'build slot'],
  [/\b(?:load (?:average )?(?:to )?(?:fall|drop|is|below|under)|cpu|the load\b)/i, 'CPU'],
  [/\b(?:e2e|playwright|end-to-end)\b/i, 'e2e run'],
  [/\bnotari[sz]ation\b/i, 'notarization'],
  [/\b(?:vitest|test suite|tests? (?:run|are running|is running))\b/i, 'tests'],
  [/\b(?:ci|pipelines?|workflow|github actions|checks)\b/i, 'CI'],
  [/\b(?:deploy(?:ment)?s?|roll-?out|release)\b/i, 'deploy'],
  [/\bbuilds?\b/i, 'build'],
  [/\breview(?:er)?\b/i, 'review'],
  [/\b(?:reply|answer|response|hear back|zoltan|laci|ceren)\b/i, 'a reply'],
  [/\b(?:monitor|waiter|watcher|poller|background)\b/i, 'background task']
]

/** The short reason for a wait, from what the agent said (and the fallback). */
export function waitReason(text: string, fallback = 'not finished'): string {
  const t = plain(text).slice(-600)
  for (const [re, word] of WAIT_REASONS) if (re.test(t)) return word
  return fallback
}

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
  if (WAITING.some((re) => re.test(tail)))
    return { state: 'waiting', why: waitReason(text, 'later') }
  if (DONE_WORDS.test(tail) && !NOT_DONE.test(tail) && !endsMidWork(text))
    return { state: 'done', why: 'reported finished' }
  return { state: 'idle', why: 'not finished' }
}

export interface StateInput {
  closed: boolean
  /** An approval (permission dialog) of its is open. */
  approval: boolean
  /** Its last message ends with an unanswered ask block. */
  ask: boolean
  /** Its turn is running. */
  generating: boolean
  /** Background tasks, Monitors or sub-agents of its still live. */
  background: number
  /** Conductor is about to look at its idle turn and may send it on (or just did). */
  keeperPending?: boolean
  /** Conductor's keep-going note ("Needs you: …" / "Stopped: …"), cleared when it works again. */
  keepNote?: string
  /** The saved state: judged from its last reply, or marked by the person / Conductor. */
  saved?: { state: ReplyState; why?: string; by?: 'agent' | 'person' | 'conductor' } | null
  /** Its review: one running is a wait, a failed one is not done. */
  review?: 'reviewing' | 'verified' | 'needs-fixes' | 'inconclusive' | null
  /** Commits on its branch not yet on main. */
  unmerged?: number
  /** Its last reply, for the reason of a wait that only a live task shows. */
  reply?: string
}

export interface AgentStatus {
  state: AgentState
  /** One short reason: "build slot", "e2e run", "not on main yet", "asks for a go". */
  why?: string
}

/**
 * The one place that says which state an agent is in, and why. Waiting is anything whose turn
 * ended while its work is not finished; Done is a finished report with no task still alive.
 */
export function agentStatus(i: StateInput): AgentStatus {
  const saved = i.saved?.state
  const savedWhy = i.saved?.why || undefined
  if (i.closed) return { state: 'closed' }
  if (i.approval) return { state: 'needs-you', why: 'waiting for a permission' }
  if (i.generating) return { state: 'working' }
  if (i.ask) return { state: 'needs-you', why: 'asks you to choose' }
  const marked = i.saved?.by === 'person' || i.saved?.by === 'conductor'
  if (marked && saved === 'done') return { state: 'done' }
  if (i.keepNote && /^needs you\b/i.test(i.keepNote))
    return { state: 'needs-you', why: i.keepNote.replace(/^needs you:?\s*/i, '') || undefined }
  if (saved === 'needs-you') return { state: 'needs-you', why: savedWhy }
  // Something of its is still alive or about to happen: not done, whatever the words say.
  if (i.background > 0) {
    const r =
      saved === 'waiting' && savedWhy && savedWhy !== 'later'
        ? savedWhy
        : waitReason(i.reply ?? '', 'background task')
    return { state: 'waiting', why: r }
  }
  if (i.keeperPending) return { state: 'waiting', why: 'Conductor nudge' }
  if (i.review === 'reviewing') return { state: 'waiting', why: 'review' }
  if (saved === 'done') {
    if (i.review === 'needs-fixes') return { state: 'waiting', why: 'review fixes' }
    if ((i.unmerged ?? 0) > 0) return { state: 'done', why: 'not on main yet' }
    return { state: 'done' }
  }
  if (saved === 'waiting')
    return { state: 'waiting', why: savedWhy === 'later' ? 'later' : savedWhy }
  if (i.keepNote && /^stopped\b/i.test(i.keepNote)) return { state: 'waiting', why: 'stopped' }
  // Stopped without a finished report (or never judged): its work is not over.
  return { state: 'waiting', why: saved === 'idle' ? savedWhy || 'not finished' : 'not finished' }
}

export function agentState(i: StateInput): AgentState {
  return agentStatus(i).state
}

/** The legacy four-value status older phones decode: waiting and done read as idle there. */
export function legacyStatus(s: AgentState): 'working' | 'needs-you' | 'idle' | 'closed' {
  return s === 'waiting' || s === 'done' ? 'idle' : s
}

export const STATE_WORD: Record<AgentState, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  waiting: 'Waiting',
  idle: 'Waiting',
  done: 'Done',
  closed: 'Closed'
}
