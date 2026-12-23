/**
 * Where a Conductor agent honestly stands. Pure: main judges and saves it, every surface (the
 * cards, the compact column, the fleet strip, the sidebar counts, the phone) reads the same answer.
 *
 * - working:   its turn, delegated children or background tasks are actually running.
 * - needs-you: ONLY a request with choices the card answers in one click: an open approval
 *              (Allow / Deny) or an ask block (its options, plus Other…). A question in plain text,
 *              a "NEEDS YOU:" line without an ask block, words that only sound like the person is
 *              needed ("needs your go", a proposal) and Conductor's keep-going note are never amber
 *              (2026-11-30: "just a text question would not count"): the agent is Done or Waiting
 *              ("Waiting · your answer"), its question reads as its summary, and `check` puts a
 *              quiet "Check this agent" link on cards that only sound like they need the person.
 * - waiting:   its turn ended but its work is not finished: a
 *              build slot or the load, CI, a deploy, a review, a reply, Conductor about to send it
 *              on, or it simply stopped short. Always with a short reason ("build slot", "e2e run").
 * - ready:     "Ready to check" (2026-12-01): the agent's side is finished but it needs the person's
 *              eyes (a UI to look at, a build to try on the phone, a device it could not verify).
 *              From a READY TO CHECK line, "WAITING ON you to try/check…", or a DONE report whose
 *              only open items are checks for the person.
 * - done:      done-done: nothing left at all (rules v6/v7): its own report ends with DONE and leaves
 *              nothing open, its commits are on main, nothing runs, nothing was sent to it since.
 *              Its reason says where it shipped ("in beta.87", "in TestFlight 233", "ships next
 *              beta", "live"). Commits only on its branch are "Waiting · not on main yet".
 * - idle:      "Stopped" (rules v10, 2026-12-01, the person: "why so many in waiting man?"): its turn ended
 *              with no status and nothing it waits on that anyone can check ("Not finished", "No DONE
 *              line", "Access" with no ask block, a stop on an error). Its own quiet section below
 *              Done, collapsed by default, with "Ask for a report" and "Close". Waiting is only for a
 *              real wait: a structured wait, a WAITING ON line, a build slot, CI, a reply.
 * - later:     set BY HAND (the person's card menu, or Conductor's conductor_mark_session): work is
 *              left and nothing runs. It sticks until the agent starts a new turn or it is changed
 *              again (`handMark`); the automatic rules never move it.
 * - closed:    closed in the Conductor.
 *  *
 * Structured signals win over words: approvals, ask blocks, the turn, background tasks and the
 * keeper, then the status line agents are told to end with (DONE / NEEDS YOU / WAITING ON <x>),
 * and only then the text heuristics below. When the words are not clear, it is Waiting, never Done.
 */

export type AgentState =
  'working' | 'needs-you' | 'later' | 'waiting' | 'ready' | 'idle' | 'done' | 'closed'

/** What the last reply says, judged when the turn ends and saved with the agent. */
export type ReplyState = 'needs-you' | 'waiting' | 'ready' | 'idle' | 'done' | 'later'

import { endsOnQuestion } from './ask-block'
import { NO_SELF_ANSWER_RULE } from './awaits-person'
import { parseVerdict } from './conductor-review'
import { reviewWhy } from './review-words'
import { isNotFinishedNote, NOT_FINISHED } from './close-guard'
import { pollStillWhy, pollWhy, type Poll } from './bg-poll'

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
export const STATE_RULES_VERSION = 13

/**
 * How a worker asks the person anything: as buttons on its card, never a question in prose that
 * leaves the card amber with nothing to click (2026-11-29, "it says it needs me but i cant do
 * anything").
 */
export const ASK_RULE =
  'When you need a decision, a go or an answer from the person, end your message with an ```ask block (JSON: {"question": "...", "next": "what you will do once they choose, one line", "multiple": false, "options": [{"label": "...", "hint": "..."}]}) with 2-4 clickable options, the one you recommend first; the person can always type their own answer beside them. They answer from the Conductor list or their phone without opening your chat, so the question must say exactly what you want from them. Only an ask block reaches the person as something to answer: a question in plain text is not shown to them as one, and you wait for nothing. For a permission just run the tool: the person answers it on the approval card. When nothing needs them, ask nothing. If you hold the person\'s go for a release, do NOT ask about a small fix that release needs (a syntax slip, a missing brace, a re-run, a flaky test, a setting they already okayed): make the fix, carry on, and report it afterwards. Ask only for a new or second release, a change of scope, or anything destructive, mail, tickets, payments or credentials. ' +
  NO_SELF_ANSWER_RULE

/** The line every worker is asked to end its report with. */
export const STATUS_LINE_RULE =
  'Done means nothing is left to do at all, not just that you finished the latest instruction: the work is checked, its commits are on main (or released / live when that was the task), no question, offer, follow-up or open item remains, nothing of yours still runs, and nothing waits on the person. Only then start your report with the word "Done" and end it with the line "DONE". Otherwise start with what is left, and end with one status line of its own, exactly one of: "READY TO CHECK: <the one thing only a person can do>" (your side is finished and verified by you, and what is left truly needs a person: a real physical device, a sign-in or credentials, a payment, a release / merge / deploy go; never a screen or a test you could check yourself, the Conductor checks those and sends failures back), "WAITING ON <what>" (CI, a build, a review, a deploy, someone\'s reply), or "NEEDS YOU: <what you need>" (a decision, a go, an answer, access; always with an ```ask block of its choices above it). Never write DONE while something still runs, is unchecked, unmerged or waits for a go.'

function plain(text: string): string {
  return (
    text
      .replace(/```(?:ask|json)?[\s\S]*?```/g, ' ')
      // Quoted words are someone else's ("its last message says \"Prod: waiting for your go\""),
      // not where this agent stands.
      .replace(/"[^"\n]{1,200}"|“[^”\n]{1,200}”/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/[`*_>#]+/g, '')
      .replace(/[ \t]+/g, ' ')
      .trim()
  )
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
    if (/^DONE\b\.?\s*(?:[-:—–,(]|$)/.test(word))
      return { state: 'done', why: 'status line: DONE', marked: true }
    if ((m = /^READY (?:TO|FOR) (?:CHECK|REVIEW|TESTING|TEST|YOU)\b\s*[:\-—–]?\s*(.*)$/.exec(word)))
      return {
        state: 'ready',
        why: body.slice(body.length - m[1].length).trim() || 'your check',
        marked: true
      }
    if ((m = /^NEEDS YOU\b\s*[:\-—–]?\s*(.*)$/.exec(word)))
      return {
        state: 'needs-you',
        why: body.slice(body.length - m[1].length).trim() || 'status line: NEEDS YOU',
        marked: true
      }
    if ((m = /^WAITING(?: ON| FOR)?\b\s*[:\-—–]?\s*(.*)$/.exec(word))) {
      const rest = body.slice(body.length - m[1].length).trim()
      // "WAITING ON you to install the build and confirm the pill": its side is done, it needs
      // the person's eyes.
      const check =
        /^(?:you|pung|the person)(?: to)? ((?:install|try|test|check|confirm|look at|look|open|review|verify|see)\b.*)$/i.exec(
          rest
        )
      if (check) return { state: 'ready', why: check[1], marked: true }
      return {
        state: 'waiting',
        why: rest || 'not finished',
        marked: true
      }
    }
    if (/^(?:IDLE|STOPPED|BLOCKED)\b/.test(word))
      return { state: 'idle', why: `status line: ${word.split(/\s/)[0]}`, marked: true }
  }
  return null
}

/** Reasons that say the person may be needed: an agent waiting with one of them gets the "Check this agent" link. */
export const CHECK_WHYS = new Set(['access', 'your go', 'your decision', 'your check'])

/**
 * Reasons that are not a wait on anything: the turn ended and nothing is pending that anyone could
 * check. An agent with one of these is Stopped, not Waiting (rules v10).
 */
const STOPPED_WHYS = new Set([
  'not finished',
  'no done line',
  'no report',
  'no report yet',
  'no verdict',
  'stopped',
  'stopped on an error',
  'later',
  'access',
  'your go',
  'your decision',
  'status line: idle',
  'status line: stopped',
  'status line: blocked'
])

export function isStoppedWhy(why: string | undefined): boolean {
  const w = (why ?? '').trim().replace(/[.\s]+$/, '').toLowerCase()
  return !w || STOPPED_WHYS.has(w)
}

/** A reviewer's reply that carries its VERDICT: its job is done (rules v10). */
export function judgeReviewer(reply: string): ReplyJudgement | null {
  const v = parseVerdict(reply)
  return v ? { state: 'done', why: `verdict: ${v.verdict.replace(/-/g, ' ')}`, marked: true } : null
}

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

/** The opening of a report that says its work is on main. */
const ON_MAIN =
  /\b(?:pushed|merged|landed|committed)\b[^.!?]{0,60}\b(?:to|on|into|in)\s+(?:origin\/)?(?:main|master)\b/i

/** It says itself the job is not over. */
const NOT_DONE =
  /\b(?:not (?:yet|done|finished|complete|verified|tested|seen)|haven'?t (?:yet )?(?:seen|tested|verified|checked|finished|run|pushed|merged)|has(?:n'?t| not) (?:yet )?(?:been )?(?:seen|tested|verified|merged|deployed)|still (?:need|have) to|next,? i(?:'ll| will)|remaining|to do:|todo|left to do|half(?:way)?|blocked|could(?:n'?t| not)|unable to|didn'?t work|(?:still|now|is|are) (?:failing|broken|red)|(?:ci|build|tests?|deploy|checks?|pipeline)\b[^.?!]{0,20}\bfailed)\b/i

/**
 * A reply that stops mid-work: it ends on what it is doing now ("Checking which file…", "Adding a
 * test for…", "Running vitest:"), or on the next step it means to take ("Then I'd go straight to…").
 */
export function endsMidWork(text: string): boolean {
  if (/[:…]\s*$/.test(text)) return true
  const last =
    text
      .split(/(?<=[.!?])\s+/)
      .filter(Boolean)
      .pop() ?? ''
  return (
    /^(?:now,? |next,? |then,? )?(?:checking|running|building|adding|fixing|looking|writing|testing|re-?running|re-?rendering|re-?building|re-?booting|rebooting|retrying|reading|trying|updating|waiting|starting|moving|doing|making|switching|wiring|measuring|capturing|taking)\b/i.test(
      last
    ) ||
    /\b(?:then|next|after that),? i(?:'d| would|'ll| will)\b/i.test(last) ||
    // "Now the UI tests." / "Next, the iPad layout." / "Then let me…": it says what comes next.
    /^(?:and |so |ok(?:ay)?,? )?(?:now|next|then)\b,?\s+(?:the|i(?:'ll| will|'m)?|let(?:'s| me)|to|on|for|a|an|re\w+|\w+ing)\b/i.test(
      last
    )
  )
}

/** "asks you: Shall I cut a beta?": a wait for the person's answer, with the question itself. */
export function asksWhy(question: string): string {
  const q = question.replace(/\s+/g, ' ').trim()
  if (!q) return 'your answer'
  return `asks you: ${q.length > 90 ? q.slice(0, 89).trimEnd() + '…' : q}`
}

/**
 * Waits on the person (an answer, a go, a decision, a next step, access): the stall watcher never
 * pushes these and the finish reporter tells Main about them.
 */
export function waitsOnPerson(why: string | undefined): boolean {
  const w = (why ?? '').trim()
  return (
    w === 'your answer' || w === 'your next step' || /^asks you\b/i.test(w) || CHECK_WHYS.has(w)
  )
}

/** The report above its closing status line (and a "Progress: n/m" line), plus that line. */
function splitReport(reply: string): { body: string; line: string } {
  const lines = reply.replace(/\s+$/, '').split('\n')
  let line = ''
  for (let n = 0; n < 4 && lines.length; n++) {
    const raw = lines[lines.length - 1]
    const t = raw.replace(/[*_`>#]+/g, '').trim()
    if (!t) {
      lines.pop()
      continue
    }
    if (/^progress\s*:/i.test(t)) {
      lines.pop()
      continue
    }
    if (!line && statusLine(raw)) {
      line = t
      lines.pop()
      continue
    }
    break
  }
  return { body: lines.join('\n'), line }
}

/** Words after "DONE" that take it back: "DONE, except the iPad check", "DONE — pending deploy". */
const QUALIFIED_DONE =
  /^(?:status\s*[:-]\s*)?done\b[^a-z0-9]*(.*\b(?:except|but|pending|apart from|other than|once|after|until|waiting|not yet|left|to ?do|remaining|partly|partial(?:ly)?|mostly|unverified|untested)\b.*)$/i

/** It offers or announces a next step, which is the person's to give ("Want me to …?", "Next I'll …"). */
const OFFERS: RegExp[] = [
  /\b(?:want|would you like|do you want|shall|should) (?:me|i|us|we) to\b/i,
  /\b(?:want|would you like|do you want) me\b/i,
  /\bif you (?:want|like|'d like|would like|prefer)\b[^.?!]{0,100}\b(?:i(?:'ll| will| can| could)|i'd)\b/i,
  /\bi (?:can|could) (?:also |then )?[a-z]+\b[^.?!]{0,100}\bif you\b/i,
  /\b(?:next|then|after that),? i(?:'ll| will| would|'d| am going to|'m going to)\b/i,
  /\bi(?:'ll| will) (?:next|then)\b/i,
  /\blet me know (?:if|whether|when|which|what|how)\b/i,
  /\bsay (?:the word|go|yes)\b/i
]

/** A sentence that says part of the task is still open: unchecked, unfinished, left for later. */
const OPEN_ITEM: RegExp[] = [
  /^(?:what(?:'s| is) (?:left|open|still open|not (?:done|verified|checked|tested))|still open|open (?:items?|questions?|points?|issues?)|left to do|remaining|to ?do|not (?:yet )?(?:verified|tested|checked|seen|done|fixed)(?: on screen)?|what i (?:could(?:n'?t| not)|did(?:n'?t| not)) (?:fully )?(?:check|verify|test|do|finish))\b/i,
  /\bnot (?:yet )?(?:been )?(?:verified|tested|checked|seen on screen|confirmed|reproduced|finished|fixed|pushed|merged|deployed|released)\b/i,
  // Not "isn't finished / done": reports describe states in those words ("Waiting: the work isn't finished").
  /\b(?:is|are|was|were)(?:n'?t| not) (?:yet )?(?:verified|tested|checked|fixed|pushed|merged|deployed)\b/i,
  /\b(?:could(?:n'?t| not)|was(?:n'?t| not) able to|were(?:n'?t| not) able to|unable to)\b[^.?!;]{0,30}?\b(?:check|verify|test|see|confirm|run|reproduce|finish|fix|get)\b/i,
  /\bdid(?:n'?t| not) get to\b/i,
  /\b(?:untested|unverified)\b/i,
  /\bstill (?:open|to do|failing|broken|missing|needs?|has to|have to|on the board|unchecked|unverified)\b/i,
  /\b(?:left to do|work left|what'?s left|still left)\b/i
]

/** A sentence that keeps an item outside this task, or explains it was there before. */
const OUT_OF_SCOPE =
  /\b(?:not part of (?:this|the|my|your) (?:task|brief|change)|(?:were|was)(?:n'?t| not) part of|out of scope|(?:already|was|were) (?:broken|failing|red) before|(?:fails?|failed|broken) the same way|same way (?:on|with) (?:the )?(?:unchanged |old |current )?main|pre-?existing|before (?:this|my) (?:work|change)|not (?:from|caused by|related to) (?:this|my) change|as you asked|(?:nothing|none|no work|no items?|no tasks?)(?: (?:is|was|were|are|remains?|remained|has been|had been))? (?:left|open|remaining|outstanding|more to do)|no (?:visible|screen|ui) change|has no (?:dark mode|app data|screen|ui)|not needed|no need)\b/i

/** The sentences of a report, as plain text (headings and list items each their own). */
function sentencesOf(text: string): string[] {
  return (
    text
      .replace(/```[\s\S]*?```/g, '\n')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      // Quoted words and code are labels or someone else's ("Waiting · not finished"), not its own.
      .replace(/`[^`\n]*`|"[^"\n]{0,300}"|“[^”\n]{0,300}”/g, ' ')
      .replace(/\|/g, '\n')
      .split('\n')
      .map((l) =>
        l
          .replace(/[`*_>#]+/g, '')
          .replace(/^\s*(?:[-•]|\d+[.)])\s+/, '')
          .trim()
      )
      .filter(Boolean)
      .flatMap((l) => l.split(/(?<=[.!?])\s+(?=[A-Z"“(])/))
      .map((l) => l.trim())
      .filter(Boolean)
  )
}

function short(s: string, n = 70): string {
  const t = s
    .replace(/\s+/g, ' ')
    .replace(/[.:;,\s]+$/, '')
    .trim()
  return t.length > n ? t.slice(0, n - 1).trimEnd() + '…' : t
}

/**
 * Why a reply that ends with DONE is not done after all, or null when it is (rules v6): DONE with
 * a "but"; the report ends on a question to the person; it offers or announces a next step; it
 * lists something of the task still open (unchecked, unfinished, on the board). Items it keeps out
 * of the task ("not part of this task", "fails the same way on main") do not count.
 */
export function doneContradiction(reply: string): string | null {
  return doneVerdict(reply)?.why ?? null
}

/** A sentence about a check only the person can make: a device, a build to try, a screen to see. */
const CHECK_ITEM =
  /\b(?:verif(?:y|ied)|check(?:ed)?|test(?:ed|ing)?|seen|see|confirm(?:ed)?|tr(?:y|ied)|look(?:ed)? at|on screen|layouts?|devices?|postures?|simulators?|testflight|phone|ipad|iphone|duo|landscape|portrait|dark mode|light mode)\b/i
/** …but not one that says work is left ("didn't get to", "what's left", "still to do"). */
const WORK_LEFT =
  /\b(?:did(?:n'?t| not) get to|what'?s left|left to do|work left|still (?:to do|failing|broken|missing|needs?|has to|have to)|not (?:yet )?(?:finished|fixed|pushed|merged|deployed|released)|(?:is|are|was|were)(?:n'?t| not) (?:yet )?(?:fixed|pushed|merged|deployed)|could(?:n'?t| not) (?:fix|finish))\b/i

/**
 * The strict verdict on a DONE report: null when it is done-done; else Waiting (it asks, offers, or
 * work is left) or Ready to check (its only open items are checks for the person).
 */
export function doneVerdict(reply: string): { state: 'waiting' | 'ready'; why: string } | null {
  const { body, line } = splitReport(reply)
  const q = QUALIFIED_DONE.exec(line)
  if (q) return { state: 'waiting', why: `left open: ${short(q[1])}` }
  const question = endsOnQuestion(body)
  if (question) return { state: 'waiting', why: asksWhy(question) }
  const tail = plain(body).slice(-400)
  const lastPara = tail.split(/\n\s*\n/).pop() ?? tail
  if (OFFERS.some((re) => re.test(lastPara))) return { state: 'waiting', why: 'your next step' }
  let check: string | null = null
  const all = sentencesOf(body)
  // A heading ("Not verified", "What I couldn't fully check") says more with its first item.
  const withItem = (n: number): string => {
    const s = all[n]
    const next = all[n + 1]
    return s.length < 40 && !/[.!?]$/.test(s) && next ? `${s.replace(/:$/, '')}: ${next}` : s
  }
  for (let n = 0; n < all.length; n++) {
    const s = all[n]
    if (OUT_OF_SCOPE.test(s)) continue
    // A line that defines a state ("Needs you: an approval or a question waiting for your go") is
    // a description of the product, not where this agent stands.
    if (/^(?:needs you|waiting|working|done|later|ready to check|idle|closed)\s*:/i.test(s))
      continue
    // Words that only mention the person ("until you pick an answer", "your decision") are never
    // read as a wait on them (2026-12-01, #253: release notes saying "Questions stay open until you
    // pick an answer" made a finished release "Waiting · your decision"). A real question ends the
    // report (endsOnQuestion above) or comes as an ask block / NEEDS YOU line.
    if (!OPEN_ITEM.some((re) => re.test(s))) continue
    if (WORK_LEFT.test(s) || !CHECK_ITEM.test(s))
      return { state: 'waiting', why: `left open: ${short(withItem(n), 90)}` }
    check ??= withItem(n)
  }
  return check ? { state: 'ready', why: short(check, 90) } : null
}

/**
 * Judge an agent's last reply. Order: its own status line; then needs-you (a question or proposal
 * at the end outranks the work report above it); then waiting; then done only on a clear
 * completion with nothing contradicting it; else idle.
 */
/**
 * The DONE line Superagent writes for an agent's own `agent_status` done call (shared/agent-status.ts):
 * the agent said it in a structured call, so no word of its report takes it back.
 */
export const DONE_BY_TOOL = 'DONE (agent_status)'

function doneByTool(reply: string): boolean {
  return /(?:^|\n)DONE \(agent_status\)\s*$/.test(reply)
}

export function judgeReply(reply: string): ReplyJudgement {
  const asks = /```ask\b/.test(reply)
  const line = statusLine(reply)
  // "NEEDS YOU: …" with no choices to click is a wait for the person's answer, not Needs you.
  if (line?.state === 'needs-you' && !asks)
    return {
      state: 'waiting',
      why:
        line.why === 'status line: NEEDS YOU'
          ? 'your answer'
          : /^(?:your|a|an|the)\b/i.test(line.why)
            ? `asks you for ${short(line.why, 90)}`
            : asksWhy(line.why),
      marked: true
    }
  // An ask block is a question with choices, whatever line follows it: never Done (rules v6).
  if (asks && line?.state !== 'needs-you') return { state: 'needs-you', why: 'asks you to choose' }
  // DONE is strict (rules v6, 2026-12-01: "a lot of things say Done but they're actually not
  // done"): a DONE line whose own report asks something, offers a next step or lists what is
  // still open is a wait, with that reason.
  if (line?.state === 'done' && doneByTool(reply)) return { state: 'done', why: 'agent_status: done', marked: true }
  if (line?.state === 'done') {
    const c = doneVerdict(reply)
    if (c) return { ...c, marked: true }
  }
  // READY TO CHECK that ends on a question is a wait for the answer.
  if (line?.state === 'ready') {
    const q = endsOnQuestion(splitReport(reply).body)
    if (q) return { state: 'waiting', why: asksWhy(q), marked: true }
  }
  if (line) return line
  const text = plain(reply)
  if (!text) return { state: 'idle', why: 'no report' }
  // A question in plain words it ended on: not Needs you (nothing to click). Done if the report
  // above it is finished, else Waiting for the person's answer.
  const question = endsOnQuestion(reply)
  const tail = text.slice(-600)
  // Narration of what comes next ("…Now the UI tests…", "Rebooting and retrying:") with no status
  // line: the agent is mid-work, not finished and not asking (2026-12-01, #218 was reported as
  // needing the person four times). Never "your go" from a sentence earlier in the text.
  if (!question && endsMidWork(text))
    return WAITING.some((re) => re.test(tail))
      ? { state: 'waiting', why: waitReason(text, 'later') }
      : { state: 'idle', why: 'not finished' }
  // No status line: the state never comes from words in the body that only sound like the person
  // ("your decision", "your go": 2026-12-01, #253). A question it ENDS on is the one exception.
  const waits = WAITING.some((re) => re.test(tail))
  if (waits && !question) return { state: 'waiting', why: waitReason(text, 'later') }
  // Done is honest (rules v5, 2026-11-30): only the agent's own DONE status line says it. Words
  // that sound finished are not enough.
  const soundsDone =
    (DONE_WORDS.test(tail) || ON_MAIN.test(text.slice(0, 500))) &&
    !NOT_DONE.test(tail) &&
    !endsMidWork(text)
  if (question) return { state: 'waiting', why: asksWhy(question) }
  if (soundsDone) return { state: 'idle', why: 'no DONE line' }
  return { state: 'idle', why: 'not finished' }
}

export interface StateInput {
  closed: boolean
  /** An approval (permission dialog) of its is open. */
  approval: boolean
  /**
   * It stopped because its account's sign-in expired and no other account could take it: the card
   * has a Sign in button (main/auth-waits.ts). A real pending request, like an approval.
   */
  signIn?: boolean
  /** Its last message ends with an unanswered ask block. */
  ask: boolean
  /** Its turn is running. */
  generating: boolean
  /** Background tasks, Monitors or sub-agents of its still live. */
  background: number
  /**
   * Of those, the sub-agents running in the background. Its own turn has ended, but they are
   * doing its work right now (2026-11-30, #133: nine audit agents running, the card said
   * Waiting): that is Working, not a wait.
   */
  subAgents?: number
  /**
   * Of `background`, the tasks that only wait on something outside: a timed poll of Apple's
   * review, a CI watch (shared/bg-poll.ts). No work of its own runs in them, so they make the card
   * Waiting with their reason, never Working, and never undo a Done mark (2026-12-16, WD-549).
   */
  polls?: Poll[]
  /** Conductor is about to look at its idle turn and may send it on (or just did). */
  keeperPending?: boolean
  /**
   * Superagent restarted under its turn and is sending it on (queued behind the stagger or
   * just sent, main/restart-resume.ts): it works again, the card says so.
   */
  resuming?: boolean
  /** Conductor's keep-going note ("Needs you: …" / "Stopped: …"), cleared when it works again. */
  keepNote?: string
  /** The saved state: judged from its last reply, or marked by the person / Conductor. */
  saved?: {
    state: ReplyState
    why?: string
    by?: 'agent' | 'person' | 'conductor'
    /** A hand mark's one-line note ("still need the iPad check"). */
    note?: string
  } | null
  /**
   * What its last turn waited on already happened (or can no longer happen as written):
   * main/conductor-waits.ts checks it. Its card says so instead of the stale wait.
   */
  waitOver?: string
  /** A reviewer's row (started by conductor_review, or titled "Review: …"). With a verdict saved it is Done. */
  reviewer?: boolean
  /** Its review: one running is a wait, a failed one is not done. */
  review?: 'reviewing' | 'verified' | 'needs-fixes' | 'inconclusive' | null
  /** Commits on its branch not yet on main. */
  unmerged?: number
  /** Which repo and commit keep it off main ("iOS: 1 commit off main (a1b2c3d Bump build 243)"). */
  offMain?: string
  /** Where its work shipped, from git ("in beta.87", "in TestFlight 233", "ships next beta", "live"). */
  shipped?: string
  /** Its last reply, for the reason of a wait that only a live task shows. */
  reply?: string
  /** Messages sent to it after its last words that it has not taken up (queued or unanswered). */
  unread?: number
}

export interface AgentStatus {
  state: AgentState
  /** One short reason: "build slot", "e2e run", "not on main yet", "asks for a go". */
  why?: string
  /**
   * Something says the person may be needed (Conductor's "Needs you" note, words like "your go"),
   * but the card has nothing to act on: it shows a quiet "Check this agent" link, never amber.
   */
  check?: string
}

/**
 * The one place that says which state an agent is in, and why. Waiting is anything whose turn
 * ended while its work is not finished; Done is a finished report with no task still alive.
 */
/**
 * Is anything of the agent's actually running? Its turn, or live children / background tasks doing its work after the
 * turn ended. THE one definition: the card state, the stall detector, the watches, the Active
 * count, the honest-Done check and the phone's list all ask this (2026-11-30: each asked
 * `isGenerating` alone and called an agent with nine running sub-agents Waiting / not working).
 */
export function isActive(i: {
  generating: boolean
  subAgents?: number
  background?: number
}): boolean {
  return i.generating || (i.subAgents ?? 0) > 0 || (i.background ?? 0) > 0
}

/** "not on main yet", with the repo and commit that cause it when known (the card names them). */
export const notOnMain = (offMain?: string): string =>
  offMain ? `not on main yet: ${offMain}` : 'not on main yet'

/**
 * Is its own work running, beyond polls that only wait on something outside? What makes a card
 * Working. `isActive` (anything at all alive) still decides sleeping, closing and the honest-Done
 * check: a poll must not be stopped or called finished.
 */
export function isWorking(i: {
  generating: boolean
  subAgents?: number
  background?: number
  polls?: unknown[]
}): boolean {
  return (
    i.generating ||
    (i.subAgents ?? 0) > 0 ||
    (i.background ?? 0) - (i.subAgents ?? 0) - (i.polls?.length ?? 0) > 0
  )
}

export function agentStatus(i: StateInput): AgentStatus {
  const saved = i.saved?.state
  const savedWhy = i.saved?.why || undefined
  if (i.closed) return { state: 'closed' }
  if (i.approval) return { state: 'needs-you', why: 'waiting for a permission' }
  if (i.signIn && !i.generating) return { state: 'needs-you', why: 'sign in' }
  if (i.generating) return { state: 'working' }
  if (i.resuming) return { state: 'working', why: 'resuming' }
  const working = isWorking(i)
  const polls = !working ? (i.polls ?? []) : []
  // A hand mark controls idle work; it cannot contradict actual activity. A poll is not activity:
  // a Done mark stays Done and says the check goes on.
  const hand = !working ? handStatus(i) : null
  if (hand)
    return hand.state === 'done' && polls.length ? { ...hand, why: pollStillWhy(polls) } : hand
  // `ask` is an open ask block: its choices are on the card. Nothing else asks the person.
  if (i.ask)
    return {
      state: 'needs-you',
      why: saved === 'needs-you' && savedWhy ? savedWhy : 'asks you to choose'
    }
  // Its turn is over but its sub-agents are mid-task: the work goes on, the card says so.
  if (working) {
    const tasks = i.background - (i.polls?.length ?? 0)
    return {
      state: 'working',
      why:
        (i.subAgents ?? 0) > 0
          ? `${i.subAgents} sub-agent${i.subAgents === 1 ? '' : 's'} running`
          : `${tasks} background task${tasks === 1 ? '' : 's'} running`
    }
  }
  // Only a timed poll runs: it waits on Apple, CI, a deploy. Waiting, with that in plain words.
  if (polls.length) return { state: 'waiting', why: pollWhy(polls) }
  const s0 = agentStatusQuiet(i, saved, savedWhy)
  // Waiting is for a real wait. A turn that ended with nothing pending (no status, "Access" with no
  // ask block, a stop) is Stopped, with its reason (rules v10).
  const s: AgentStatus =
    s0.state === 'waiting' && isStoppedWhy(s0.why)
      ? { state: 'idle', why: s0.why && s0.why.trim() ? s0.why : 'not finished' }
      : s0
  // Nothing on the card to act on: never Needs you. Say "check it" quietly instead.
  const note =
    i.keepNote && /^needs you\b/i.test(i.keepNote)
      ? i.keepNote.replace(/^needs you:?\s*/i, '') || 'Conductor thinks it needs you'
      : undefined
  // A finished agent is just Done: an old note or a word in its report does not hang on it.
  const check =
    s.state !== 'waiting'
      ? undefined
      : s.why?.startsWith('already happened')
        ? 'Waiting on something that already happened'
        : (note ??
        (saved === 'needs-you' ? savedWhy || 'it said it needs you' : undefined) ??
        (s.why && CHECK_WHYS.has(s.why) ? s.why : undefined))
  return check ? { ...s, check } : s
}

/** Whether the saved state was set by a person or the Conductor (not judged from a reply). */
export function handMark(saved: StateInput['saved']): boolean {
  return saved?.by === 'person' || saved?.by === 'conductor'
}

/**
 * What a hand mark says, or null when it leaves the automatic logic in charge (a "needs-you" mark
 * is only a note: it needs the card's action to be amber). Done, Later and Not finished (waiting /
 * idle) hold against the keeper, a review and the words of its last report, once work is idle.
 */
function handStatus(i: StateInput): AgentStatus | null {
  const sv = i.saved
  if (!sv || !handMark(sv)) return null
  // The note is its own line on the card (`ConductorSession.hand.note`), never part of the pill.
  if (sv.state === 'later') return { state: 'later' }
  // New work outranks a Done mark: a message waiting for it, or Conductor about to send it on.
  if (sv.state === 'done') return (i.unread ?? 0) > 0 || i.keeperPending ? null : { state: 'done' }
  // The close gate's note (shared/close-guard.ts) is not a wait. Unsaved edits: nothing runs and nothing
  // is awaited, so it is Stopped with its reason (Conductor tells the agent to save or discard, and a
  // message to it ends the mark). Commits not on main: the same real wait a Done report gets.
  if (sv.by === 'conductor' && isNotFinishedNote(sv.note))
    return (sv.note ?? '').startsWith(NOT_FINISHED + 'unmerged work')
      ? { state: 'waiting', why: notOnMain(i.offMain) }
      : { state: 'idle', why: 'unsaved work' }
  if (sv.state === 'idle') return { state: 'waiting', why: 'not finished' } // the person's own "Not finished" mark
  // Conductor's "waiting on CI": its words are the reason.
  if (sv.state === 'waiting') return { state: 'waiting', why: sv.why?.trim() || 'not finished' }
  return null
}

function agentStatusQuiet(
  i: StateInput,
  saved: ReplyState | undefined,
  savedWhy: string | undefined
): AgentStatus {
  // A reviewer's job is its verdict: once it has reported one it is Done, whatever its branch holds.
  // The saved "verdict: fail" leaves in plain words (shared/review-words.ts), old rows too.
  if (i.reviewer && saved === 'done') return { state: 'done', why: reviewWhy(savedWhy || 'verdict') }
  // It picked an option of its own question without the person (2026-12-01, #124): the row says
  // so until the next message, whatever its report claims.
  if (i.keepNote && /^answered its own question\b/i.test(i.keepNote))
    return { state: 'waiting', why: 'answered its own question' }
  // Something of its is still alive or about to happen: not done, whatever the words say.
  if (i.keeperPending) return { state: 'waiting', why: 'Conductor nudge' }
  // A follow-up it has not taken up yet: its last report is not the end of its work.
  if ((i.unread ?? 0) > 0) {
    // Its report said what it waits on (a build, CI, a review): the card keeps saying THAT, never
    // "a new message" (2026-12-15, #268: "why is it in waiting?").
    if (saved === 'waiting' && savedWhy && !/^(?:a new message|\d+ new messages)$/i.test(savedWhy.trim()))
      return { state: 'waiting', why: savedWhy }
    return { state: 'waiting', why: i.unread === 1 ? 'a new message' : `${i.unread} new messages` }
  }
  if (i.review === 'reviewing') return { state: 'waiting', why: 'review' }
  if (saved === 'done') {
    if (i.review === 'needs-fixes') return { state: 'waiting', why: 'review fixes' }
    // A review that could not tell is not a verified finish.
    if (i.review === 'inconclusive') return { state: 'waiting', why: 'review unclear' }
    // Done-done means on main: commits only on its branch are not finished (rules v7).
    if ((i.unmerged ?? 0) > 0) return { state: 'waiting', why: notOnMain(i.offMain) }
    return i.shipped ? { state: 'done', why: i.shipped } : { state: 'done' }
  }
  if (saved === 'ready') return { state: 'ready', why: savedWhy || 'your check' }
  // A wait that already happened is never shown as one (2026-12-01, #233: "waiting on beta.89"
  // hours after beta.89 and beta.90 shipped). Superagent told the agent; the card says so.
  if ((saved === 'waiting' || saved === 'needs-you' || saved === 'idle') && i.waitOver)
    return { state: 'waiting', why: `already happened: ${i.waitOver}` }
  if (saved === 'idle') return { state: 'idle', why: savedWhy || 'not finished' }
  if (saved === 'waiting')
    return { state: 'waiting', why: savedWhy === 'later' ? 'later' : savedWhy }
  // Saved as needs-you, but its question is gone (answered, or words only): not amber.
  if (saved === 'needs-you')
    return { state: 'waiting', why: savedWhy && savedWhy.length <= 40 ? savedWhy : 'your answer' }
  if (i.keepNote && /^stopped\b/i.test(i.keepNote)) return { state: 'idle', why: 'stopped' }
  // Stopped without a finished report (or never judged): its work is not over.
  return { state: 'idle', why: 'not finished' }
}

/**
 * What a wait is on, in plain words after "Waiting": "for a build slot", "for your reply". The
 * short reasons the judges save ("build slot", "a reply", "your go") are nouns; the agent's own
 * "WAITING ON <x>" words are used as they are.
 */
const WAIT_PHRASES: Record<string, string> = {
  'build slot': 'for a build slot',
  cpu: 'for the Mac to calm down',
  'e2e run': 'for the e2e run',
  notarization: 'for notarization',
  tests: 'for the tests',
  ci: 'for CI',
  deploy: 'for the deploy',
  build: 'for the build',
  review: 'for the review',
  'a reply': 'for a reply',
  'background task': 'for a background task',
  'your answer': 'for your reply',
  'your go': 'for your go',
  'your decision': 'for your decision',
  'your check': 'for you to check it',
  access: 'for access from you',
  'conductor nudge': 'for Conductor to send it on',
  'a new message': 'for it to pick up a new message',
  'usage limit': 'for the usage limit to reset',
  'no done line': "it hasn't said it is done",
  'your next step': 'for your next step',
  'review unclear': 'for a clear review',
  'review fixes': 'for its review fixes'
}
/**
 * An agent often writes the wait's kind into its words ("person_action: Pung picks what to
 * release…", "external: CI run 123"): internal words, never shown on a card.
 */
export function withoutWaitKind(why: string): string {
  return why.replace(/^\s*(?:person[_ ]?action|external|release|agent|time|other)\s*:\s*/i, '')
}

export function waitPhrase(why?: string): string {
  const w = withoutWaitKind((why ?? '').trim()).replace(/[.\s]+$/, '')
  const key = w.toLowerCase()
  if (!w || key === 'not finished' || key === 'later' || key === 'stopped' || key === 'no report')
    return 'stopped before finishing'
  if (key === 'access') return 'it stopped on an access problem'
  if (WAIT_PHRASES[key]) return WAIT_PHRASES[key]
  // Already a sentence ("stopped on an error"): not a thing to wait for.
  if (/^already happened\b/i.test(w)) return `on something that ${w.replace(/^already happened:?\s*/i, 'already happened: ')}`
  if (/^(?:stopped|paused|ended|failed|held|blocked|no|not|it|its|asks|left|offers)\b/i.test(w))
    return w
  if (/^\d+ new messages$/.test(key)) return 'for it to pick up the new messages'
  if (/^(?:for|on|until)\s/i.test(w)) return 'for ' + w.replace(/^(?:for|on|until)\s+/i, '')
  return `for ${w}`
}

export function agentState(i: StateInput): AgentState {
  return agentStatus(i).state
}

/** The legacy four-value status older phones decode: waiting and done read as idle there. */
export function legacyStatus(s: AgentState): 'working' | 'needs-you' | 'idle' | 'closed' {
  return s === 'waiting' || s === 'done' || s === 'later' || s === 'ready' ? 'idle' : s
}

export const STATE_WORD: Record<AgentState, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  later: 'Later',
  waiting: 'Waiting',
  ready: 'Ready to check',
  idle: 'Stopped',
  done: 'Done',
  closed: 'Closed'
}

/**
 * Is this agent honestly done? (2026-11-30, the person: "sometimes something is not done but
 * then still the agent is marked as done".) All of these must hold, else the first reason that
 * fails is given: its latest report ends with a DONE status line; nothing was sent to it after
 * that report that it has not taken up; nothing of it is still running (its turn, a background
 * task, a test run or a build); its last turn did not stop on an error or a usage limit. Used by
 * the card state (judgeReply + agentStatus) and by the Conductor's conductor_verify, so the
 * Conductor never says "done" about an agent its card would not call Done.
 */
export function honestDone(i: {
  reply: string
  /** Messages sent after its report and not taken up (queued, or no words of its since). */
  unread: number
  generating: boolean
  background: number
  /** How its last turn ended. */
  lastTurn: 'ok' | 'error' | 'limit' | 'stopped'
  /** Commits on its branch not on main (done-done means on main). */
  unmerged?: number
}): { done: true } | { done: false; why: string } {
  if (i.generating) return { done: false, why: 'it is working' }
  if (i.lastTurn === 'limit') return { done: false, why: 'its last turn stopped on a usage limit' }
  if (i.lastTurn === 'error') return { done: false, why: 'its last turn stopped on an error' }
  if (i.lastTurn === 'stopped') return { done: false, why: 'it was stopped before finishing' }
  if (i.background > 0)
    return {
      done: false,
      why: `${i.background} background task${i.background === 1 ? ' is' : 's are'} still running`
    }
  if (i.unread > 0)
    return {
      done: false,
      why: `${i.unread} message${i.unread === 1 ? '' : 's'} sent to it after its report ${i.unread === 1 ? 'is' : 'are'} not taken up yet`
    }
  const j = judgeReply(i.reply)
  if (j.state === 'needs-you') return { done: false, why: 'it asks the person to choose' }
  const line = statusLine(i.reply)
  if (line?.state !== 'done') return { done: false, why: 'its latest report has no DONE line' }
  if (j.state === 'ready')
    return { done: false, why: `it is ready for the person to check: ${j.why}` }
  if (j.state !== 'done') return { done: false, why: `its report says DONE but ${j.why}` }
  if ((i.unmerged ?? 0) > 0)
    return {
      done: false,
      why: `${i.unmerged} commit${i.unmerged === 1 ? ' is' : 's are'} not on main yet`
    }
  return { done: true }
}

/**
 * What came after an agent's last words, from its newest chat events (oldest first): a message it
 * has not answered, or a turn that failed. Used when a saved state is judged again (after a
 * restart, or new rules), so a DONE from an earlier turn never outlives the turn that followed it.
 */
export function afterLastReply(events: { kind: string; data: string }[]): {
  reply: string | null
  after: 'nothing' | 'a new message' | 'stopped on an error'
} {
  let reply: string | null = null
  let at = -1
  for (let n = events.length - 1; n >= 0; n--) {
    if (events[n].kind !== 'assistant') continue
    try {
      const t = (JSON.parse(events[n].data) as { text?: string }).text
      if (t?.trim()) {
        reply = t
        at = n
        break
      }
    } catch {
      // skip
    }
  }
  let after: 'nothing' | 'a new message' | 'stopped on an error' = 'nothing'
  for (let n = at + 1; n < events.length; n++) {
    const e = events[n]
    if (e.kind === 'user') return { reply, after: 'a new message' }
    if (e.kind === 'turn_end') {
      try {
        if ((JSON.parse(e.data) as { ok?: boolean }).ok === false) after = 'stopped on an error'
      } catch {
        // skip
      }
    }
  }
  return { reply, after }
}
