import { matchMemory, matchWords, type MemoryRow } from './conductor-state-block'

/**
 * What a brief to an agent must carry so the agent hears the PERSON, not Main's paraphrase
 * (2026-12-10, wepush transcripts: "put ticket number for creator discovery session!!!!!!",
 * "i want it for test ingenia for fuck sake", "I siad creator discovery and wrapped only!",
 * "FIX IT DO NOT MAKE THIS KIND OF MISTAE AGAIN": each time the brief Main wrote had softened,
 * reordered or widened what was said). Pure; conductor-tools applies it in `guardDelegation`.
 */

const MAX_EACH = 1200
const MAX_ALL = 2400
/** What each further message still gets once MAX_ALL is used up. */
const MAX_LATE = 300

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim()

/** Words with no content of their own: a bare yes/ok/go carries nothing to quote. */
const BARE = /^(?:yes+|yep|yeah|ok(?:ay)?|go|go ahead|do it|sure|alright|thanks?|please|continue|no|nope)[\s.!?]*$/i

/**
 * Is this message about the brief? 2026-12-25: the person asked the Conductor "What use so much cpu
 * right now?"; a merge note it sent #593 in the same turn arrived with that question on top as "do
 * this first", and #593 left its work to look at the CPU.
 *
 * Words are compared from three letters up ("cpu", "ios"), numbers too ("231" is WD-231), endings
 * loosely ("message" / "messages"). A word of everyday work ("main", "release", "test") is in half of
 * all briefs: alone it says nothing, unless it is all the message has.
 */
const FILLER = new Set(
  (
    'the and for are was were has had have not but you your can could would should will shall may might must did does done ' +
    'doing its this that these those with from into onto over under about after before then than when where what which who ' +
    'why how all any each every other some more most much many very just only also too still again now right here there ' +
    'out off let lets get got gets make made makes take put use used uses using want wants need needs know think see look ' +
    'looks show tell say says said ask asks give please thanks thank yes yeah okay sure great good nice well really first ' +
    'last next one two way thing things stuff they them their she her his him our ours mine someone something anything ' +
    'everything nothing superagent conductor agent agents session sessions time today soon asap urgent priority stop start ' +
    'drop forget keep going happen happens happening long little lot bit properly correctly quickly wrong better don doesn isn wasn didn won'
  ).split(' ')
)
const EVERYDAY = new Set(
  (
    'main branch branches merge merged commit commits push pushed pull release released beta stable deploy test tests tested ' +
    'testing build builds code file files fix fixed fixes bug bugs change changes changed work working works app apps check ' +
    'checked checks review reviewed report reports status ticket update updated version new old add added run running wait ' +
    'waiting ready finish finished'
  ).split(' ')
)

function topicWords(text: string): string[] {
  const out = new Set<string>()
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u))
    if (/^\d+$/.test(w) ? w.length >= 2 : w.length >= 3 && !FILLER.has(w)) out.add(w)
  return [...out]
}

const sameWord = (a: string, b: string): boolean => {
  if (a === b) return true
  const [s, l] = a.length <= b.length ? [a, b] : [b, a]
  return s.length >= 4 && !/\d/.test(l) && l.length - s.length <= 3 && l.startsWith(s)
}

/** 'yes', 'no', or 'open': it names no topic of its own ("fix it now", or a script this cannot read). */
export function isAbout(message: string, brief: string): 'yes' | 'no' | 'open' {
  const mine = topicWords(message)
  if (!mine.length) return 'open'
  const theirs = topicWords(brief)
  const shared = mine.filter((w) => theirs.some((t) => sameWord(w, t)))
  if (shared.some((w) => !EVERYDAY.has(w))) return 'yes'
  return shared.length >= 2 || (shared.length > 0 && shared.length === mine.length) ? 'yes' : 'no'
}

const ASKS =
  /^(?:(?:and|but|so|ok|hey|wait)[\s,]+)*(?:whats?|why|how|hows|who|whos|which|where|wheres|when|is|are|was|were|does|did|do|has|have|any|status)\b/i
/**
 * Only asks, orders nothing: every sentence of it opens as a question and ends in a question mark
 * ("I said focus on the go port only?" does not), and none is a request in that form ("can you revert
 * that?"). Anything unclear is not one: a question passed along costs the agent a glance, an order
 * left out is lost.
 */
const isQuestion = (m: string): boolean => {
  const parts = m.match(/[^.?!\n]+[.?!]*/g)?.map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s)) ?? []
  return (
    parts.length > 0 &&
    parts.every((s) => ASKS.test(s) && /\?[?!]*$/.test(s)) &&
    !/\b(?:can|could|would|will|won't|can't|why don't|why not)\s+(?:you|u|we|it|this|that)\b|\b(?:please|pls|plz)\b|\b(?:don't|do not|must|should|instead)\b/i.test(m)
  )
}

export interface PersonWord {
  text: string
  /** What the message answers, when the person replied to one: it says what a short answer is about. */
  replyTo?: string
}

export interface SendTo {
  /** The agent that already has work and gets this as a follow-up ("#593", "WD-231"). */
  agent?: string
}

export interface SortedWords {
  /** About this send: quoted on top, and they win over the brief. */
  own: string[]
  /** Looks to be about something else, but it may be an order for this agent: passed along as just that. */
  also: string[]
  /** Not passed along; Main is told each one. */
  out: string[]
}

/**
 * What the person wrote this turn, sorted for one send. The words cannot always tell what an order is
 * about ("no, revert that please", "do NOT touch the database!!"), so on a follow-up only a question
 * that is not about the send stays out. A new agent gets its own job's words, not those of the jobs
 * named before it; when none match (the brief may say it in other words) it gets the latest order.
 * What was written after a message about this send may take it back ("actually no, cancel that") and is
 * never left out. Bare acknowledgements count for nothing. Oldest first.
 */
export function sortPersonWords(messages: (string | PersonWord)[], brief: string, to: SendTo = {}): SortedWords {
  const about = `${brief}\n${to.agent ?? ''}`
  const all = messages
    .map((m) => (typeof m === 'string' ? { text: m } : m))
    .map((m) => ({ text: m.text.trim(), replyTo: m.replyTo }))
    .filter((m) => m.text && !BARE.test(m.text))
    .map((m) => {
      const a = isAbout(m.text, about)
      return { text: m.text, a: a !== 'yes' && m.replyTo && isAbout(m.replyTo, about) === 'yes' ? 'yes' : a }
    })
  const first = all.findIndex((x) => x.a === 'yes')
  // Nothing names another topic: all of it is about the one thing they are talking about.
  const noTopic = all.every((x) => x.a === 'open')
  const latestOrder = all.map((x) => !isQuestion(x.text)).lastIndexOf(true)
  const res: SortedWords = { own: [], also: [], out: [] }
  all.forEach((x, i) => {
    const after = first >= 0 && i > first
    if (x.a === 'yes' || noTopic || (after && x.a === 'open')) res.own.push(x.text)
    else if (after) res.also.push(x.text)
    else if (to.agent !== undefined) (x.a === 'no' && isQuestion(x.text) ? res.out : res.also).push(x.text)
    else (first < 0 && i === latestOrder ? res.own : res.out).push(x.text)
  })
  return res
}

/** The messages that are about this send (`sortPersonWords`). */
export function pickPersonWords(messages: (string | PersonWord)[], brief: string, to: SendTo = {}): string[] {
  return sortPersonWords(messages, brief, to).own
}

/**
 * A priority change in the person's own words: "PRIORITY", "drop X", "do this first", "stop doing
 * X", "instead", "right now", "before anything else". Returns the matching words, or null.
 */
export function priorityChange(words: string): string | null {
  const m =
    /\b(priority|drop (?:the |that |this |everything|all)|drop it|stop (?:doing|working|the)|forget (?:about )?(?:the|that|this)|do (?:this|that|it) first|first of all|before anything|right now|urgent(?:ly)?|asap|instead of|not now)\b/i.exec(
      words
    )
  // "What uses so much CPU right now?" asks about this moment; it does not put anything first.
  if (m && /^(?:right|not) now$/i.test(m[0]) && isQuestion(words)) return null
  return m ? m[0] : null
}

/** One message's words, trimmed to a block quote. */
function quoted(m: string, max: number): string {
  const t = m.length > max ? `${m.slice(0, max)}…` : m
  return t
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n')
}

/**
 * The brief with the person's own words at the top (verbatim, block-quoted), and a priority change
 * as its very first line. Nothing is added when the person's words are already in the brief
 * (quoted whole), or when they wrote nothing this turn (a notice, a heartbeat).
 */
export function withPersonWords(brief: string, personMessages: (string | PersonWord)[], to: SendTo = {}): string {
  const { own, also } = sortPersonWords(personMessages, brief, to)
  const have = norm(brief)
  const fresh = (ms: string[]): string[] => ms.filter((m) => m.length < 12 || !have.includes(norm(m).slice(0, 200)))
  let used = 0
  // Past the budget a message is cut short, never left out.
  const block = (ms: string[]): string =>
    ms
      .map((m) => {
        const max = used >= MAX_ALL ? MAX_LATE : MAX_EACH
        used += Math.min(m.length, max)
        return quoted(m, max)
      })
      .join('\n')
  const top: string[] = []
  const mine = fresh(own)
  const others = fresh(also)
  if (mine.length)
    top.push(
      `The person's own words (verbatim). If this brief and their words differ, their words win:\n${block(mine)}`
    )
  if (others.length) top.push(`${ALSO_WROTE}\n${block(others)}`)
  return withPriority([...top, brief].join('\n\n'), own)
}

/** Over messages that may be meant for another agent: no "their words win", no priority. */
export const ALSO_WROTE = 'The person also wrote this turn; follow it if it is about your work:'

/** For Main: every message of the person that did not go along with a send, so it can pass one on. */
export function leftOutNote(personMessages: (string | PersonWord)[], brief: string, to: SendTo): string {
  const out = sortPersonWords(personMessages, brief, to).out.map((m) => m.replace(/\s+/g, ' '))
  if (!out.length) return ''
  const list = out.map((m) => `"${m.length > 80 ? `${m.slice(0, 79)}…` : m}"`).join(', ')
  return out.length === 1
    ? ` The person's message ${list} was not passed along: it does not look to be about this. If it is, send their words on.`
    : ` These messages of the person were not passed along, they do not look to be about this: ${list}. If one is, send their words on.`
}

/** A priority change goes first: "PRIORITY from the person: …. Do this before anything else." */
function withPriority(text: string, picked: string[]): string {
  const hit = picked.map((m) => ({ m, p: priorityChange(m) })).find((x) => x.p)
  if (!hit) return text
  const first = hit.m.replace(/\s+/g, ' ').trim()
  const line = `PRIORITY CHANGE from the person: "${first.length > 300 ? first.slice(0, 300) + '…' : first}". Do this first: set aside whatever else you were doing, and say in your first reply what you set aside.`
  return text.startsWith('PRIORITY CHANGE from the person') ? text : `${line}\n\n${text}`
}

// ---- the acceptance check ----------------------------------------------------------------------

/** A release, deploy, submit or merge to a live branch: the brief must carry how success is read. */
export function isReleaseWork(text: string): boolean {
  return /\b(release|releas(?:e|ing)d?|deploy(?:ed|ing|ment)?|ship(?:ped|ping)?|go live|goes live|rollout|roll out|testflight|app store|submit(?:ted)? (?:to|for)|tag(?:ged)?\b.*\b(?:rc|v\d)|\brc\d+\b|merge (?:it |this |that )?(?:to|into) main|prod(?:uction)?\b)/i.test(
    text
  )
}

export const ACCEPTANCE_BRIEF =
  "Acceptance check (required before you report success): from the person's own words above, name the observable result they expect (a count, a number on the live page, a screen, a flow), run that check on the environment you changed, and put its actual result FIRST in your report as \"Check: <what> = <result>\". If the result does not match what the person said they expect, do not release further: report the gap. If you cannot derive a check from their words, ask before releasing. Before a release or submission, list what it carries beyond the scope the person named (commits since the last release, other features in the build) and ask about every extra; never ship something they did not ask for."

// ---- saved decisions on the topic --------------------------------------------------------------

const when = (t: number): string => {
  try {
    return new Date(t).toISOString().slice(0, 10)
  } catch {
    return ''
  }
}

/**
 * The person's saved decisions and preferences on the brief's topic, newest first, for the agent:
 * "re-read before acting". Two decisions that disagree are both shown with their dates, so the
 * agent (and Main) see the conflict instead of acting on whichever was found first.
 */
export function decisionsOnTopic(rows: MemoryRow[], brief: string, max = 4): string {
  const decisions = rows.filter((r) => r.kind === 'decision' || r.kind === 'preference')
  const hit = matchMemory(decisions, brief, max + 2)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, max)
  if (!hit.length) return ''
  const lines = hit.map(
    (r) => `- ${when(r.updatedAt)} ${r.key}: ${r.text.replace(/\s+/g, ' ').trim().slice(0, 420)}`
  )
  return (
    "Saved decisions of the person on this topic (newest first). Follow them. If this brief or your plan contradicts one, or two of them disagree, say so in your first reply instead of picking:\n" +
    lines.join('\n')
  )
}

/**
 * When Main saves a decision, the older entries of the topic it may overlap (a shared key word, or
 * 3+ shared content words): the answer to `conductor_remember` names them so a contradiction is
 * seen the moment it is written (wepush 2026-12-07 "list only creators with covers" vs 2026-12-04
 * "show all Harvester creators": both stood, and v8.13.16 shipped the older reading).
 */
export function overlappingDecisions(
  rows: MemoryRow[],
  key: string,
  text: string,
  max = 3
): MemoryRow[] {
  const mine = new Set(matchWords(`${key} ${text}`))
  const keyWords = new Set(matchWords(key))
  const scored: { r: MemoryRow; n: number }[] = []
  for (const r of rows) {
    if (r.key.toLowerCase() === key.toLowerCase()) continue
    if (r.kind !== 'decision' && r.kind !== 'preference') continue
    const theirs = matchWords(`${r.key} ${r.text}`)
    const n = theirs.filter((w) => mine.has(w)).length
    const shareKey = matchWords(r.key).some((w) => keyWords.has(w))
    if (n >= 3 || (shareKey && n >= 2)) scored.push({ r, n })
  }
  return scored
    .sort((a, b) => b.n - a.n || b.r.updatedAt - a.r.updatedAt)
    .slice(0, max)
    .map((s) => s.r)
}

export function overlapNote(rows: MemoryRow[]): string {
  if (!rows.length) return ''
  return (
    ' Check these saved decisions on the same topic. If the new one contradicts an older one, conductor_forget the older one or write down how they fit (the newest word of the person wins), and never let both stand:\n' +
    rows.map((r) => `- ${when(r.updatedAt)} ${r.key}: ${r.text.replace(/\s+/g, ' ').slice(0, 240)}`).join('\n')
  )
}
