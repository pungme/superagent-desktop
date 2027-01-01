/**
 * The Conductor as boss, second round (2026-12-11, after #379). Findings from the last 24 h of
 * the superagent Main chat (127 of 291 "user" turns were Superagent notices, 164 the person; see
 * .superagent/conductor-research/FINDINGS.md):
 *   - the same order came back unchanged: "stable release" three times in 85 min, "how far is
 *     the windows version" three times, "did you fix this" / "is it really fixed now" in a row;
 *   - "went idle and Conductor did not send it on" for the same agent 5 times (twice for two
 *     agents) with the same text, each one handed to the person again;
 *   - finish reports answered after one glance, a claim ("on main", a commit) never looked at, a
 *     gap the agent admitted left out, pictures listed and not opened.
 * Pure rules; the wiring is in main/conductor-tools.ts (turn prefix, turn end) and
 * main/conductor-keepgoing.ts (the idle notice).
 */

import { isActTool } from './act-now'
import { extractAsk } from './ask-block'
import { askRisk } from './ask-answer'
import { IN_DECISION_CARD } from './decisions'
import { PERSON_ONLY, isStepMenu } from './settle-first'

const STOP = new Set(
  'a an the and or to of in on for it is are was be do does did you your i me my we us this that these those can could please pls plz just now again so at as with from by but not no yes ok okay what why how when where who which there here have has had will would should lets let me u r'.split(
    ' '
  )
)

/** Content words of a message, lower case, letters and digits, light stemming (plaese ~ please is not fixed: edit distance 1 counts below). */
export function contentWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .split(/[^a-z0-9#.]+/)
    .map((w) => w.replace(/^[.#]+|[.]+$/g, ''))
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w))
}

/** One typo (a missing, extra or swapped letter) counts as the same word: "plaese", "plaesee". */
function near(a: string, b: string): boolean {
  if (a === b) return true
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false
  if (a.length === b.length) {
    let d = 0
    for (let i = 0; i < a.length && d < 3; i++) if (a[i] !== b[i]) d++
    if (d <= 1) return true
    // one swap of neighbours
    for (let i = 0; i < a.length - 1; i++)
      if (a[i] !== b[i]) return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)
    return false
  }
  const [s, l] = a.length < b.length ? [a, b] : [b, a]
  for (let i = 0; i < l.length; i++) if (l.slice(0, i) + l.slice(i + 1) === s) return true
  return false
}

/** Share of the smaller message's words found (typos allowed) in the other one. */
export function overlap(a: string, b: string): number {
  const wa = [...new Set(contentWords(a))]
  const wb = [...new Set(contentWords(b))]
  if (!wa.length || !wb.length) return 0
  const [s, l] = wa.length <= wb.length ? [wa, wb] : [wb, wa]
  const hit = s.filter((w) => l.some((x) => near(w, x))).length
  return hit / s.length
}

export interface PersonLine {
  text: string
  /** ms since epoch */
  at: number
}

export const REPEAT_WINDOW_MS = 8 * 3_600_000

const isNotice = (t: string): boolean => /^\s*\[(?:Superagent|Conductor)\]/.test(t)

export interface Repeat {
  times: number
  firstAt: number
  first: string
}

/**
 * The person said this before and it is still open: the same words (2+ content words, 60%+ of the
 * shorter message found in the earlier one) within `REPEAT_WINDOW_MS`. Messages of under 2 content
 * words ("ok", "?") never count, nor does anything longer than 600 characters (a pasted log).
 */
export function repeatedAsk(message: string, earlier: PersonLine[], now: number): Repeat | null {
  if (isNotice(message) || message.length > 600) return null
  const w = contentWords(message)
  if (w.length < 2) return null
  const same = earlier.filter(
    (e) =>
      !isNotice(e.text) &&
      e.text.length <= 600 &&
      now - e.at <= REPEAT_WINDOW_MS &&
      e.at < now &&
      contentWords(e.text).length >= 2 &&
      overlap(message, e.text) >= 0.6
  )
  if (!same.length) return null
  const first = same.reduce((a, b) => (a.at <= b.at ? a : b))
  return { times: same.length + 1, firstAt: first.at, first: first.text.slice(0, 120) }
}

const ago = (ms: number): string => {
  const m = Math.max(1, Math.round(ms / 60_000))
  return m < 90 ? `${m} min` : `${Math.round(m / 60)} h`
}

export const repeatNote = (r: Repeat, now: number): string =>
  `THE PERSON IS ASKING THIS AGAIN (${r.times} times in ${ago(now - r.firstAt)}; first time: "${r.first}"). Your earlier answers did not give them what they want, and the order is still open. This turn: find what became of it (the agent that owns it, the commits on main, the release run) with ONE lookup, then either get the missing step started now (its agent, or a new one) or answer with what you found in two lines: where it stands, what is checked, the next step and when. Never repeat your last answer, never "I'm on it" without a start or send in this same turn, never ask them to confirm something they already said.`

/**
 * A question about where things stand ("how far is the windows version?", "did you fix this?",
 * "is the beta there?", "what's the status"): 11 of the person's 164 messages in a day, and each
 * was answered after a round of tool calls, or not at all.
 */
const STATUS_Q =
  /\b(?:how far|how(?:'s| is| are) (?:it|that|this|the \w+(?: \w+)?) (?:going|coming)|(?:what(?:'s| is) the )?status|where (?:are we|is it|do we stand)|any (?:news|update|progress)|(?:did|have|has|do|does|is|are|was) (?:you|u|we|it|they|the|that|this|#?\d+)\b[^?]{0,60}\b(?:fix(?:ed)?|done|finish(?:ed)?|ready|live|release[ds]?|submit(?:ted)?|ship(?:ped)?|merge[ds]?|work(?:ing)?|there|out|start(?:ed)?|push(?:ed)?)\b|is (?:it|that|this) (?:really )?(?:fix(?:ed)?|done|live|there|out|working)(?: now)?\b|\b\w+ (?:is|are) (?:there|out|live|ready)\b)/i

export function statusQuestionIn(message: string): boolean {
  const t = message.trim()
  if (!t || isNotice(t) || t.length > 240) return false
  return /\?|^(?:how far|status|any (?:news|update)|is |did |are |have )/i.test(t) && STATUS_Q.test(t)
}

export const STATUS_NOTE =
  'THE PERSON ASKS WHERE SOMETHING STANDS. Answer in this turn, in at most three lines: what is done (checked how), what runs now, the next step. Start from the agent list above and look at the EVIDENCE for the one thing they mean (the agent\'s last report, the commit on main, the release run). An agent that is mid-turn is asked with conductor_ask_agent (a read-only side question that does not interrupt it) instead of being messaged or waited for. Never answer "I\'ll check", never list agents they did not ask about, never reply from memory alone. If the answer shows the thing is not moving, move it now and say so.'

/** The idle notice for an agent already reported N times without the situation changing. */
export function idleRepeatNote(times: number): string {
  if (times < 2) return ''
  return ` THIS IS THE ${times === 2 ? 'SECOND' : times === 3 ? 'THIRD' : times + 'TH'} TIME the same agent stopped on the same thing and you passed it on. Do not relay it again. Settle it yourself now: answer it with what the person's saved rules and decisions say (conductor_answer_ask), or tell it to carry on / send it back with the person's words, or close it if it no longer matters. Tell the person in ONE line what you decided. Only a real choice that is the person's (release, deploy, merge to main, delete, mail, tickets, money) still goes to them, once; an ask block of the agent's ${IN_DECISION_CARD}.`
}

export interface FinishFacts {
  /** Picture paths the finish notice told Main to open with Read. */
  pictures: string[]
  /** Lines of the report that admit a gap ("not verified", "could not run"). */
  gaps: string[]
}

/** Reads the facts out of a `[Superagent] Finished:` message (the audit's Check list). */
export function finishFactsIn(notice: string): FinishFacts {
  const pictures = [...notice.matchAll(/Open with Read before you answer:\s*([^\n]+)/g)]
    .flatMap((m) => m[1].split(/\s+/))
    .filter((p) => /\.(?:png|jpe?g|gif|webp)$/i.test(p))
  const gaps = [...notice.matchAll(/Repeat it to the person plainly, word for word, never softened:\s*([^\n]+)/g)].flatMap(
    (m) => [...m[1].matchAll(/"([^"]{6,240})"/g)].map((x) => x[1])
  )
  return { pictures: [...new Set(pictures)], gaps: [...new Set(gaps)] }
}

const READ = /(?:^|__)Read$/
const CHECK = /conductor_verify$|(?:^|__)Bash$|conductor_inspect_session$/
const CLAIM_LANDED = /\b(?:on (?:origin\/)?main|pushed (?:to|as)|merged|commit [0-9a-f]{7,}|[0-9a-f]{8} on main)\b/i
const NOT_ON_MAIN_WORD = /\bnot (?:on main|merged|pushed)\b/i

/**
 * What a boss checks before it signs off a finished agent, beyond "looked at something"
 * (`unjudgedNote`): (1) the pictures the notice listed were opened (a Read per picture, at most 3
 * asked for), (2) a claim that it landed was checked with the done check or git, (3) a gap the
 * agent admitted reaches the person. Returns '' when the turn passes, else the note for Main's
 * next turn. `tools` are every tool name of the turn, `reply` everything Main said to the person.
 */
export function finishGateNote(notice: string, reply: string, tools: string[]): string {
  const f = finishFactsIn(notice)
  const said = reply.replace(/```[\s\S]*?```/g, ' ').trim()
  if (!said || /^\[quiet\]/.test(said)) return ''
  const out: string[] = []
  const reads = tools.filter((t) => READ.test(t)).length
  const need = Math.min(f.pictures.length, 3)
  if (need > 0 && reads < need)
    out.push(
      `You opened ${reads} of the ${f.pictures.length} pictures this agent made (${f.pictures.slice(0, 3).join(' ')}). Open them, compare them with the person's own words (right screen, light AND dark, real data, no cut-off text), and only then say it is good. If one is wrong, send the agent back with the person's words.`
    )
  if (CLAIM_LANDED.test(said) && !NOT_ON_MAIN_WORD.test(said) && !tools.some((t) => CHECK.test(t)))
    out.push(
      'You told the person the work is on main (or merged / pushed) without checking: run the done check or git for it now (the commit on origin/main, the changed files against the ask) and correct the report if it is not so.'
    )
  const missing = f.gaps.filter((g) => overlap(g, said) < 0.5)
  if (missing.length)
    out.push(
      `The agent's report admits what it did not do and your report left it out: ${missing
        .slice(0, 3)
        .map((g) => `"${g.slice(0, 140)}"`)
        .join(' ')}. Tell the person plainly, word for word, or send the agent back to do it.`
    )
  if (!out.length) return ''
  return `YOUR SIGN-OFF OF A FINISHED AGENT HAD GAPS:\n- ${out.join('\n- ')}\nA corrected message goes to the person only if something you said was wrong or missing; otherwise [quiet].`
}

/**
 * "conductor should generally be super concise" (2026-12-11): 28 of 53 finish relays in a day were
 * over 900 characters. A reply to the person over `MAX_CHARS` characters or `MAX_LINES` lines, or
 * with headers, bullets or a table, gets a note on Main's next turn. The ask block, code and
 * picture lines do not count (a question needs its options; pictures are shown).
 */
export const MAX_CHARS = 420
export const MAX_LINES = 3

export function plainReply(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/^\s*\/[^\s]+\.(?:png|jpe?g|gif|webp|pdf)\s*$/gim, ' ')
    .trim()
}

export function tooLong(text: string): { chars: number; lines: number; formatted: boolean } | null {
  const t = plainReply(text)
  if (!t || /^\[quiet\]/.test(t)) return null
  const lines = t.split(/\n+/).filter((l) => l.trim()).length
  const formatted = /^\s*(?:#{1,6}\s|[-*•]\s|\d+[.)]\s|\|.*\|)/m.test(t)
  if (t.length > MAX_CHARS || lines > MAX_LINES + 1 || formatted) return { chars: t.length, lines, formatted }
  return null
}

export function conciseNote(text: string): string {
  const l = tooLong(text)
  if (!l) return ''
  return `YOUR LAST REPLY WAS TOO LONG (${l.chars} characters, ${l.lines} lines${l.formatted ? ', with a list or headers' : ''}). The person asked you to be super concise: agents are verbose, you are not. From now on every reply is 1 to 3 short plain lines: the verdict or the one thing you need, then stop. No recap, no checklist of what you did, no bullets, no ids or hashes unless asked.`
}

/**
 * "conductor should not always just pass stuff to the user. it should act on user goal!" (2026-12-11).
 * A turn that answers an agent's own event (it went idle, it stalled) must END on a step the
 * Conductor took (send, answer, close, review, start) or on an ask that is really the person's. A
 * reply that only forwards the agent's words, or that puts a low-risk question (nothing about a
 * release, deploy, merge, destructive step, mail, tickets, payments, credentials, settings) to the
 * person as buttons, gets a note on Main's next turn. `Finished:` has its own checks (pushForwardNote).
 */
export const AGENT_EVENT_RE = /^\s*\[Superagent\] (?:stalled:|The session ".*" went idle)/

export const isAgentEvent = (notice: string): boolean => AGENT_EVENT_RE.test(notice)

const SETTLED_WORDS = /\b(?:carried on|carrying on|working again|still working|no change|nothing (?:is |else |more )?(?:left|to do|pending)|no longer matters)\b/i

/**
 * `selfAnswer`: the person's switch "Let the Conductor answer obvious questions for you" (off by
 * default). Off, relaying an agent's question to them is right, so it is never pushed back.
 */
export function relayOnlyNote(
  text: string,
  tools: string[],
  wasEvent: boolean,
  selfAnswer = false
): string {
  if (!wasEvent) return ''
  const said = text.replace(/```[\s\S]*?```/g, ' ').trim()
  const spec = extractAsk(text)
  const acted = tools.some((t) => isActTool(t))
  if (acted) return ''
  if (!said && !spec) return ''
  if (/^\[quiet\]/.test(said)) return ''
  if (spec) {
    if (!selfAnswer) return ''
    if (askRisk(spec)) return ''
    if (PERSON_ONLY.test([spec.question, ...spec.options.map((o) => `${o.label} ${o.hint ?? ''}`)].join(' '))) return ''
    return 'YOU PASSED A LOW-RISK QUESTION ON TO THE PERSON: that turn answered an agent that stopped, and put its question to them as buttons without answering it. Nothing in it is a release, deploy, merge to main, destructive step, mail, ticket change, payment, credential or setting, so it is yours: if you would write "I\'d leave it" or recommend one option yourself, answer it now with conductor_answer_ask (mode "self", basis "obvious" or the saved decision) and tell the person in ONE line what you decided. Keep the buttons only if it is a real choice of taste or scope that only they can make.'
  }
  if (SETTLED_WORDS.test(said)) return ''
  return (
    'YOU ONLY RELAYED: that turn answered an agent that stopped or stalled and ended with no step taken (nothing sent, answered, closed, reviewed or started) and no ask for something that is the person\'s. You act on their goal, you do not forward status. Now: read what it waits for, then take the next step now (tell it to carry on with the person\'s own words, ' +
    (selfAnswer ? 'answer its question from their saved decisions, ' : '') +
    'restart or close it, route the fix) and report ONE line of what you did. Only ' +
    
    'a release, deploy, merge to main, destructive step, mail, ticket change, payment, credential or real ambiguity goes to them, as an ask block.'
  )
}

/** Looks that settle a question with facts: git, files, the agent's own log, release state. */
const FACT_TOOLS = /(?:conductor_(?:check|inspect_session|verify)|(?:^|__)(?:Read|Grep|Glob|Bash))$/

/**
 * Settle before you relay (2026-12-11, the person: "Conductor is so passive and ask everything all the
 * time"; #390's iOS agent asked "build a Conductor view?" from a stale checkout and Main relayed it).
 * A turn that puts an AGENT's question to the person (an ask block carrying an "agent" field) as a menu
 * of low-risk next steps, without a single fact look (conductor_check, inspect, git, files) and without
 * answering anything, gets a note: check the facts, then answer the agent (correcting a wrong premise)
 * or decide. Risky asks (release, deploy, merge, delete, mail, tickets...) and ones that need the
 * person there are never touched: they stay theirs.
 */
export function settleFirstNote(text: string, tools: string[], selfAnswer = false): string {
  if (!/"agent"\s*:/.test(text)) return ''
  const spec = extractAsk(text)
  if (!spec || !isStepMenu(spec)) return ''
  if (tools.some((t) => isActTool(t) || FACT_TOOLS.test(t))) return ''
  return "YOU RELAYED AN AGENT'S QUESTION WITHOUT CHECKING THE FACTS: that turn put a low-risk question of an agent to the person and looked at nothing. Before you relay any agent question, settle it with what is checkable: conductor_check (is it on origin/main, what is released, does the page answer), git fetch and grep in the repo, the files, the agent's own log (conductor_inspect_session). A question built on a stale checkout or a wrong premise (\"build X?\" when X is already on origin/main) is CORRECTED: send the agent the facts with conductor_send_to_session and tell it to carry on. " +
    (selfAnswer
      ? 'A step that is plainly the next one is decided: send it. Keep the buttons only for a real decision of the person (taste, money, or a release, deploy, merge, delete, mail or ticket step), and then say in the ask what you checked.'
      : 'Otherwise leave it: the choice is the person\'s, and the question already stands in their decision card. Say in one line what you checked.')
}
