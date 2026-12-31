/**
 * Does a new spawn belong to an agent that already exists? (2026-12-07, "superagent still bad at
 * putting it in the right session. sometimes its clearly the same session but it creates a new agent")
 *
 * The Conductor's model decided alone, and on a real week it started new agents for follow-ups:
 * "can u check wd 431 and 434" while WD-431's agent was open (#162), "create a ticket for this"
 * quoting #169's report (#170), and twice it answered "WD-79 already has one" by dropping the key
 * from the title and spawning again 10 s later (#191, #195). Superagent now checks itself, before a
 * spawn goes through, against the agents that are open or finished in the last day (a ticket key:
 * any agent, closed too):
 *
 * - strong → the spawn becomes a send to that agent (reopened if finished): the same ticket key, the
 *   person quoting a message about exactly that agent, the person's screenshot showing exactly that
 *   agent, or the same title word for word;
 * - weak → the spawn is refused with the candidates, and Main decides: send there, or spawn again
 *   with `newTopic` saying why it is different;
 * - none → a new agent, as before.
 *
 * Pure: conductor-tools.ts hands in the agents, the person's latest message, the text read from
 * their screenshot (main/screen-text.ts) and the piled counts.
 */
import type { Answered } from './answered-by'
import { PILE_SPLIT } from './conductor'

export interface RouteAgent {
  chatId: string
  ticket: number | null
  title: string
  /** Its ticket key (agentKey: from the title or the brief's opening). */
  key?: string | null
  /** Closed (finished and put away) at, or null while open. */
  closedAt: number | null
  /** Its last activity (the chat's updatedAt). */
  lastActive?: number
  /** Requests sent to it since its last finished report (PILE_SPLIT or more: Piled). */
  piled?: number
  /** An independent reviewer of another agent. */
  reviewer?: boolean
}

export interface RouteSpawn {
  title: string
  task: string
  /** The person's latest message in Main (their words, a tapped option, or a quoted reply). */
  person?: { text: string; replyTo?: string; at?: number } | null
  /** Main's own message just before the person's (what they were answering when they did not quote). */
  prevMain?: { text: string; at?: number } | null
  /** Text read from the person's screenshot(s), one string per picture. */
  screenText?: string[]
  /** Main's stated reason this is a different topic (the explicit override of a weak match). */
  newTopic?: string
  /**
   * Agents a spawn for this same message was just turned away for: spawning again under another
   * title (WD-79 → "Store apps on Discovery backend", 9 s later) still needs newTopic.
   */
  refusedFor?: string[]
  now: number
}

export type Signal = 'ticket' | 'quote' | 'screenshot' | 'title' | 'report' | 'topic' | 'refused'

export interface RouteCandidate {
  agent: RouteAgent
  signals: Signal[]
  /** Plain words for the receipt and the refusal ("same ticket WD-431"). */
  why: string[]
}

export type RouteVerdict =
  | { kind: 'none' }
  | { kind: 'strong'; agent: RouteAgent; why: string[] }
  | { kind: 'weak'; candidates: RouteCandidate[] }
  /** It belongs to an agent marked Piled: not piled on, a new agent with a note. */
  | { kind: 'piled'; agent: RouteAgent; why: string[] }

/** How far back a finished agent still counts for anything but its ticket key. */
export const RECENT_MS = 24 * 60 * 60 * 1000
/** How old Main's last message may be and still be what the person answers. */
const ANSWER_MS = 20 * 60 * 1000

// ---- words -------------------------------------------------------------------------------------

/** Words that say what kind of work it is, never which work: they never make two topics the same. */
const GENERIC = new Set(
  (
    'the a an and or of to in on for with from into onto by at as is are be it its this that these those ' +
    'fix fixes fixed bug bugs check checks checking add adds show shows make makes new update updates ' +
    'agent agents session sessions ticket tickets page pages screen screens view issue issues task tasks ' +
    'feature features work improve improvement better broken change changes small quick more less ' +
    'investigate investigation look review reviews reviewer audit research verify test tests testing ' +
    'release releases beta stable cut build builds testflight desktop version deploy ship upload submit ' +
    'mockup design redesign polish follow followup up re again still now please thanks pls next first last one two all ' +
    'out off over instagram post posts story stories reel reels tweet'
  ).split(/\s+/)
)

/** A word's simple stem: plural and -ing/-ed endings off, so "creators" meets "creator". */
function stem(w: string): string {
  if (w.length > 5 && /ing$/.test(w)) return w.slice(0, -3)
  if (w.length > 4 && /ed$/.test(w)) return w.slice(0, -2)
  if (w.length > 3 && /ies$/.test(w)) return w.slice(0, -3) + 'y'
  if (w.length > 3 && /[^s]s$/.test(w)) return w.slice(0, -1)
  return w
}

/** A title's topic words: no tracker key, no version, no generic word. */
export function topicWords(text: string): Set<string> {
  const out = new Set<string>()
  const clean = text.replace(/\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g, ' ').toLowerCase()
  for (const raw of clean.match(/[a-z0-9][a-z0-9+]*/g) ?? []) {
    if (/^\d/.test(raw) || raw.length < 3 || GENERIC.has(raw)) continue
    const w = stem(raw)
    if (!GENERIC.has(w)) out.add(w)
  }
  return out
}

/** Titles of release work: each one is its own job even when the words repeat. */
const RELEASE =
  /\b(?:release|beta|stable|testflight|app ?store|play store|submit|upload|publish|cut|instagram|post)\b/i

/** Version-like marks in a title ("beta.82", "2.1.3", "318", "→ 74"): two different ones are two jobs. */
export function versionsOf(text: string): string[] {
  return [
    ...(text
      .toLowerCase()
      .match(/\b(?:beta\.?\d+|v?\d+\.\d+(?:\.\d+)*(?:-[a-z]+\.\d+)?|\d{2,})\b/g) ?? [])
  ]
}

function differentVersions(a: string, b: string): boolean {
  const va = versionsOf(a)
  const vb = versionsOf(b)
  return va.length > 0 && vb.length > 0 && !va.some((v) => vb.includes(v))
}

/**
 * Words that many of this project's agents share ("conductor" in Superagent, "discovery" nowhere
 * near as often): they name the product, not the topic, so they never make two titles one.
 */
export function commonWords(titles: readonly string[]): Set<string> {
  const df = new Map<string, number>()
  for (const t of titles) for (const w of topicWords(t)) df.set(w, (df.get(w) ?? 0) + 1)
  const limit = Math.max(4, Math.ceil(titles.length * 0.06))
  return new Set([...df].filter(([, n]) => n >= limit).map(([w]) => w))
}

/** How much of the smaller title's topic the other shares (0..1) and how many words. */
export function titleOverlap(
  a: string,
  b: string,
  common: ReadonlySet<string> = new Set()
): { score: number; shared: number } {
  const keep = (ws: Set<string>): Set<string> => new Set([...ws].filter((w) => !common.has(w)))
  const wa = keep(topicWords(a))
  const wb = keep(topicWords(b))
  if (!wa.size || !wb.size) return { score: 0, shared: 0 }
  let shared = 0
  for (const w of wa) if (wb.has(w)) shared++
  return { score: shared / Math.min(wa.size, wb.size), shared }
}

// ---- keys and refs -----------------------------------------------------------------------------

const KEY = /\b([A-Z][A-Z0-9]{1,9})-(\d{1,6})\b/g

/** Tracker keys written properly ("WD-431"). */
export function keysIn(text: string): string[] {
  return [...new Set([...text.matchAll(KEY)].map((m) => `${m[1]}-${m[2]}`))]
}

/**
 * Tracker keys as a person types them ("wd 431 and 434", "wd443", "WD-455"), for the prefixes this
 * project's agents use. "431 and 434" after one prefix counts both.
 */
export function personKeys(text: string, prefixes: Iterable<string>): string[] {
  const out = new Set<string>()
  for (const p of prefixes) {
    const re = new RegExp(
      `\\b${p}[\\s-]?(\\d{1,6})((?:\\s*(?:,|and|&|\\+|und)\\s*\\d{1,6})*)\\b`,
      'gi'
    )
    for (const m of text.matchAll(re)) {
      out.add(`${p}-${m[1]}`)
      for (const more of m[2].match(/\d{1,6}/g) ?? []) out.add(`${p}-${more}`)
    }
  }
  return [...out]
}

/** The agent numbers a text names ("#169", "(#109)"). */
export function numbersIn(text: string): number[] {
  return [...new Set([...text.matchAll(/(?:^|[^\w&])#(\d{2,5})\b/g)].map((m) => Number(m[1])))]
}

/** The keys a spawn is for: its title's leading keys, else its brief's opening, else the person's. */
export function spawnKeys(s: RouteSpawn, prefixes: Iterable<string>): string[] {
  const lead = /^\s*((?:[A-Z][A-Z0-9]{1,9}-\d{1,6}[\s,&+/]*(?:and\s+)?)+)/.exec(s.title)
  if (lead) return keysIn(lead[1])
  const head =
    /^\W*(?:(?:ticket|issue|jira|linear|card|task|bug)\b[\s:#-]*)?([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/i.exec(
      s.task
    )
  if (head) return [head[1].toUpperCase()]
  // The person's keys, for a spawn that carries that number: one turn may also spawn other work.
  const own = `${s.title}\n${s.task}`
  return s.person
    ? personKeys(s.person.text, prefixes).filter((k) =>
        new RegExp(`(?:^|\\D)${k.split('-')[1]}(?!\\d)`).test(own)
      )
    : []
}

/** A spawn of an independent reviewer: a fresh pair of eyes is a new agent on purpose. */
export function isReviewSpawn(title: string, task: string): boolean {
  const t = `${title}\n${task.slice(0, 400)}`
  return /\b(?:independent(?:ly)?|second opinion|fresh (?:eyes|reviewer|agent)|re-?review(?:er)?|reviewer)\b/i.test(
    t
  )
}

/**
 * A question that proposes a NEW agent ("Start a separate reviewer for #123?"): naming an old one
 * there is context, not the target. A report that says how it was done ("I had a fresh agent,
 * #169, check…") is not a proposal.
 */
function proposesNew(text: string): boolean {
  return (
    /\?/.test(text) &&
    /\b(?:start|spin up|open|create|make)\s+(?:a|an|one|another)\s+(?:new\s+|fresh\s+|separate\s+|second\s+)?(?:agent|session|reviewer)\b/i.test(
      text
    )
  )
}

/**
 * A person's message that continues the last thing rather than opening a new one: it says the
 * work is not right yet ("still", "again", "doesn't work"), or it is a bare reaction ("why?", "wtf").
 */
export function soundsLikeFollowUp(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 280) return false
  if (
    /\b(?:still|again|anymore|not (?:working|fixed|done|showing|there|right)|(?:does|did|is|was|has|ca|wo)n'?t\b|(?:does|did) not\b|cannot|broken|same (?:problem|issue|bug|thing)|wtf|fuck\w*)\b/i.test(
      t
    )
  )
    return true
  const words = t.split(/\s+/).filter(Boolean)
  return words.length <= 6 && /^(?:why|but|and|so|what|how come|are you sure)\b/i.test(t)
}

/** Where a text names an agent: by number, key or its whole title. */
function names(text: string, a: RouteAgent): boolean {
  if (!text) return false
  if (a.ticket != null && numbersIn(text).includes(a.ticket)) return true
  if (a.key && new RegExp(`\\b${a.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text))
    return true
  const title = a.title.trim()
  return topicWords(title).size >= 2 && normalize(text).includes(normalize(title))
}

function normalize(s: string): string {
  return ` ${s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `
}

const label = (a: RouteAgent): string =>
  `${a.key ? `${a.key} ` : ''}${a.ticket != null ? `#${a.ticket}` : ''}`.trim() || a.title

// ---- the decision -------------------------------------------------------------------------------

/** Whether an agent still counts for a follow-up: open, or finished in the last day. */
export function isRecent(a: RouteAgent, now: number): boolean {
  if (a.closedAt == null) return true
  return now - Math.max(a.closedAt, a.lastActive ?? 0) <= RECENT_MS
}

export function matchRoute(spawn: RouteSpawn, agents: readonly RouteAgent[]): RouteVerdict {
  const prefixes = new Set(
    agents
      .flatMap((a) => (a.key ? [a.key.split('-')[0]] : []))
      .concat(keysIn(spawn.title).map((k) => k.split('-')[0]))
  )
  const recent = agents.filter((a) => isRecent(a, spawn.now))
  const cands = new Map<string, RouteCandidate>()
  const add = (a: RouteAgent, sig: Signal, why: string): void => {
    const c = cands.get(a.chatId) ?? { agent: a, signals: [], why: [] }
    if (!c.signals.includes(sig)) {
      c.signals.push(sig)
      c.why.push(why)
    }
    cands.set(a.chatId, c)
  }
  const review = isReviewSpawn(spawn.title, spawn.task)

  // 1. The same ticket key: any agent, closed too (its ticket is its home).
  const keys = spawnKeys(spawn, prefixes)
  const keyed = keys.flatMap((k) => agents.filter((a) => a.key === k).map((a) => ({ k, a })))
  for (const { k, a } of keyed) add(a, 'ticket', `same ticket ${k}`)

  // 2. The person quotes a message about exactly one agent (a report, a question about it).
  const person = spawn.person
  if (person?.replyTo && !proposesNew(person.replyTo)) {
    // A message naming several agents is a summary ("beta.92 would carry #268–#274"): no target.
    const named = recent.filter((a) => names(person.replyTo!, a))
    if (named.length === 1) add(named[0], 'quote', `you quoted a message about ${label(named[0])}`)
  }

  // 3. Their screenshot shows exactly one agent's card or pane (its number, key or title), and
  //    they say its work is not right yet. A screenshot of the agents list pointing at a part of
  //    the UI is not about one agent's work ("show thumbnails here" next to #210's card).
  const complains = !!person && soundsLikeFollowUp(person.text)
  for (const text of spawn.screenText ?? []) {
    const shown = recent.filter((a) => names(text, a))
    if (shown.length === 1 && complains)
      add(shown[0], 'screenshot', `your screenshot shows ${label(shown[0])}`)
  }

  // 4. A short follow-up right after Main told them about exactly one agent.
  if (
    person &&
    !person.replyTo &&
    spawn.prevMain?.text &&
    !proposesNew(spawn.prevMain.text) &&
    soundsLikeFollowUp(person.text) &&
    (person.at == null || spawn.prevMain.at == null || person.at - spawn.prevMain.at <= ANSWER_MS)
  ) {
    // Only when their words touch that agent's topic, or are a bare reaction ("fuck you").
    const named = recent.filter((a) => names(spawn.prevMain!.text, a))
    const bare = person.text.trim().split(/\s+/).length <= 4
    if (named.length === 1 && (bare || titleOverlap(person.text, named[0].title).shared >= 1))
      add(named[0], 'report', `it answers the message about ${label(named[0])}`)
  }

  // 5. The same or a close title (versions apart are two jobs: beta.82 is not beta.80).
  const common = commonWords(agents.map((a) => a.title))
  const size = (t: string): number => [...topicWords(t)].filter((w) => !common.has(w)).length
  for (const a of recent) {
    if (differentVersions(spawn.title, a.title)) continue
    const aKey = a.key
    if (aKey && keys.length && !keys.includes(aKey)) continue // two different tickets
    const { score, shared } = titleOverlap(spawn.title, a.title, common)
    // Release work repeats its words every time (another beta, another App Store submission).
    const shipping = RELEASE.test(spawn.title) || RELEASE.test(a.title)
    if (score >= 1 && shared >= 2 && size(spawn.title) === size(a.title))
      add(a, shipping ? 'topic' : 'title', `the same title as ${label(a)} "${a.title}"`)
    else if (score >= 0.6 && shared >= 2)
      add(a, 'topic', `a close title to ${label(a)} "${a.title}"`)
    else if (score >= 0.5 && shared === 1 && person && soundsLikeFollowUp(person.text)) {
      // One shared word is a topic only when the person says the work is not right yet.
      if (titleOverlap(person.text, a.title, common).shared >= 1)
        add(a, 'topic', `"${person.text.slice(0, 60)}" reads as more of ${label(a)} "${a.title}"`)
    }
  }

  // 6. Main was just told this may belong to an agent, and spawns again under another title.
  for (const id of spawn.refusedFor ?? []) {
    const a = agents.find((x) => x.chatId === id)
    if (a) add(a, 'refused', `a spawn for this same message was just turned away for ${label(a)}`)
  }

  if (!cands.size) return { kind: 'none' }
  const list = [...cands.values()]
  // A strong candidate: exactly one agent by a strong signal.
  const strongBy = (sig: Signal): RouteCandidate[] => list.filter((c) => c.signals.includes(sig))
  const ticket = strongBy('ticket')
  const pick = (): RouteCandidate | null => {
    if (ticket.length === 1 && keys.length === 1) return ticket[0]
    if (ticket.length) return null // several tickets or several owners: Main decides
    for (const sig of ['quote', 'screenshot', 'title'] as Signal[]) {
      const c = strongBy(sig)
      if (c.length === 1) return c[0]
      if (c.length > 1) return null
    }
    return null
  }
  const strong = pick()
  const ranked = list.sort((a, b) => weight(b) - weight(a))
  if (strong) {
    const overridable = !strong.signals.includes('ticket')
    if (review || (overridable && spawn.newTopic?.trim())) {
      // A reviewer is new on purpose; Main said it is a different topic: decide, do not redirect.
      if (spawn.newTopic?.trim()) return { kind: 'none' }
      return { kind: 'weak', candidates: ranked.slice(0, 3) }
    }
    if ((strong.agent.piled ?? 0) >= PILE_SPLIT)
      return { kind: 'piled', agent: strong.agent, why: strong.why }
    return { kind: 'strong', agent: strong.agent, why: strong.why }
  }
  if (spawn.newTopic?.trim()) return { kind: 'none' }
  // Weak: only candidates worth a question (a lone close title needs the person's words on it).
  return { kind: 'weak', candidates: ranked.slice(0, 3) }
}

function weight(c: RouteCandidate): number {
  const w: Record<Signal, number> = {
    ticket: 8,
    quote: 6,
    screenshot: 5,
    title: 5,
    refused: 4,
    report: 3,
    topic: 2
  }
  return c.signals.reduce((n, s) => n + w[s], 0) + (c.agent.closedAt == null ? 0.5 : 0)
}

// ---- the words Main gets back --------------------------------------------------------------------

function ago(ms: number): string {
  const m = Math.round(ms / 60000)
  if (m < 60) return `${Math.max(1, m)} min ago`
  const h = Math.round(m / 60)
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`
}

/** How an agent is named in a receipt: key/number, title, and whether it was finished. */
export function describe(a: RouteAgent, now: number): string {
  const id = label(a)
  const state = a.closedAt != null ? `, finished ${ago(now - a.closedAt)}` : ''
  return `${id} "${a.title}"${state}`
}

/** The refusal of a weak match: the candidates, and the two ways on. */
export function weakRefusal(candidates: RouteCandidate[], now: number): string {
  const lines = candidates.map((c) => `- ${describe(c.agent, now)}: ${c.why.join('; ')}`)
  return (
    'Not started: this may belong to an agent that already has it:\n' +
    lines.join('\n') +
    '\nDecide: if it is the same work (a follow-up, a correction, more of the same), send it there with conductor_send_to_session ' +
    '(a finished agent is reopened). If it really is a different topic, call conductor_spawn_session again with the same brief and ' +
    'newTopic: one line on why it is different. Never do the work yourself instead. Say in one line which you chose.'
  )
}

/** The note on a spawn that belonged to a Piled agent. */
export function piledNote(a: RouteAgent, now: number): string {
  return ` It belongs with ${describe(a, now)}, but that agent is Piled (${a.piled} requests since its last report), so it got its own agent; mention ${label(a)} in your reply.`
}

// ---- which message a spawn serves ----------------------------------------------------------------

export interface PersonMessage {
  text: string
  replyTo?: string
  at?: number
  /** Main's message just before this one. */
  prevMain?: { text: string; at?: number } | null
  /** The question it answers, for a pick or a bare go (shared/answered-by.ts). */
  answers?: Answered
}

/**
 * The person's message a spawn is for, among those Main has not answered yet. One turn can carry
 * two ("whats this?" with a screenshot, then "create a ticket for this" quoting #169's report):
 * the spawn for the screenshot must not be routed by the other message's quote. With several, the
 * one the brief quotes, else the one whose words its title shares; none when it cannot tell.
 */
export function servedMessage(
  pending: readonly PersonMessage[],
  spawn: { title: string; task: string }
): PersonMessage | null {
  const msgs = pending.filter((m) => m.text.trim() || m.replyTo)
  if (msgs.length <= 1) return msgs[0] ?? null
  const brief = normalize(spawn.task)
  const quoted = msgs.filter((m) => {
    const head = normalize(m.text.slice(0, 80)).trim()
    return head.split(' ').length >= 2 && brief.includes(` ${head} `)
  })
  if (quoted.length) return quoted[quoted.length - 1]
  const scored = msgs
    .map((m) => ({
      m,
      n: titleOverlap(m.text, `${spawn.title} ${spawn.task.slice(0, 300)}`).shared
    }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n)
  return scored.length && (scored.length === 1 || scored[0].n > scored[1].n) ? scored[0].m : null
}
