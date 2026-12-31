/**
 * Which agent's question a message of the person answers. A pick ("Merge into main") or a bare go
 * ("merge it") says nothing about its subject, and is stored bare when it answers the newest message (the
 * window and the iPhone quote only an older question). 2026-12-31: a pick on #720's question went on top
 * of sends to six other agents as "their words win", two of them told not to merge. So it is read together
 * with the question, and belongs to that question's agent alone. When nobody can say whose it is, it is
 * nobody's and the Conductor asks. Pure; main/pending-person-messages.ts applies it,
 * shared/person-words.ts sorts by it, shared/conductor-guard.ts refuses by it.
 */
import { extractAsk, type ChoiceSpec } from './ask-block'
import { norm, optionPick, parseAskRef, stripRelayLead } from './ask-link'

export interface Answered {
  /** The agent whose question it was ("#720", "WD-231"); null when that cannot be told for sure. */
  agent: string | null
  /** More agents it is a go for ("yes, merge both"; words relayed to two agents). */
  also?: string[]
  /** The question, or Main's words the go came after. */
  question: string
  /**
   * Certain enough to refuse on: a pick, or a bare go to a question that names its agent. The send guard
   * (conductor-guard.ts `guardSend`) counts such a go for these agents alone.
   */
  binds?: true
  /** It could answer several agents' questions: a go for nobody until the person says which. */
  unclear?: true
  /** The person typed the number ("merge 231"): it may be the agent's or its ticket's (WD-231). */
  typed?: true
  /** Other agents the question names too: whether it was theirs as well, nobody can say. */
  others?: string[]
}

/** An ask block Main posted. */
export interface PostedAsk {
  spec: ChoiceSpec
  /** Main's newest message when the person wrote. */
  newest: boolean
  /** When it was posted. */
  at?: number
  /** A message of the person already answered it. */
  used?: boolean
  /** The person's latest message answered it: the next one may say the same again. */
  just?: boolean
  /** The person wrote since it was posted. */
  seen?: boolean
  /** When it was closed outside this chat (on the agent's card, on the phone, by the agent). */
  closedAt?: () => number | undefined
}

const YES = /^(?:yes+|yep|yeah|ja|ok|okay|sure|approved?|confirm(?:ed)?|proceed|accept|lgtm)$/
const GO_VERB = /^(?:go|do|merge|release|ship|deploy|land|push|publish|submit|send|delete|remove|close|upload|install)$/
const IT = /^(?:it|that|this|them|these|those)$/
const GO_WORDS = new Set(
  (
    'ahead please pls plz now then and the a to into on in main master branch commit thanks thank you u can lets let s us ' +
    'just also with for me fine good looks mach das los'
  ).split(' ')
)
/** More than one. With "it" or a "yes" they point at what was asked; alone they are an order. */
const PLURAL = /\b(?:all|both|everything|branches|beide|alle|them|these|those)\b/i
/** What an order is about ("yes release a beta"), unless the question named it. */
const OBJECTS = new Set('beta stable testflight live prod production app store version build'.split(' '))
/** Versions are no agent numbers: "release 2.1.38-beta.15". */
const VERSION = /\bv?\d+(?:\.\d+)+(?:-[a-z]+\.?\d*)?\b/gi

/**
 * A go with no subject of its own ("yes", "merge it", "yes, merge both"), or with an agent's number only.
 * "Release a beta" says what it wants: an order, also behind a "yes", unless `question` asked just that.
 */
export function isBareGo(text: string, question = ''): boolean {
  if (text.includes('?') || text.search(VERSION) >= 0) return false
  const words = (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !/^\d+$/.test(w))
  const asked = new Set(question.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
  const points = YES.test(words[0] ?? '') || words.some((w) => IT.test(w))
  return (
    words.length > 0 &&
    words.length <= 14 &&
    words.some((w) => YES.test(w) || GO_VERB.test(w)) &&
    words.every(
      (w) =>
        YES.test(w) || GO_VERB.test(w) || IT.test(w) || GO_WORDS.has(w) ||
        (points && (PLURAL.test(w) || (OBJECTS.has(w) && asked.has(w))))
    )
  )
}

const STEP =
  /\b(?:merg(?:e|es|ed|ing)|releas(?:e|es|ed|ing)|deploy\w*|ship(?:s|ped|ping)?|land(?:s|ed|ing)?|publish\w*|push(?:es|ed|ing)?|submit\w*|upload\w*|delet(?:e|es|ed|ing|ion)|remov(?:e|es|ed|ing)|clos(?:e|es|ed|ing)|send|mail|e-?mail|testflight|go(?:es)? live|live on|put [^?]* live|prod(?:uction)?)\b/i

/** The answer, or what it answered, is a step that needs the person's go. */
export const isStep = (text: string, answered?: Answered): boolean => STEP.test(`${text}\n${answered?.question ?? ''}`)

/** The brief says not to do such a step ("Nothing onto main", "do not release"). */
export function forbidsStep(brief: string): boolean {
  return brief
    .split(/[.;\n]/)
    .some((s) => /\b(?:no|not|never|nothing|don'?t|without|neither|nor)\b[^.;\n]{0,60}\b(?:main|master|merg\w*|releas\w*|deploy\w*|push\w*|publish\w*|submit\w*|delet\w*|mail\w*|e-?mails?|testflight)\b/i.test(s))
}

/** The agents some words name: "#720", "WD-231". */
export function agentsIn(text: string): string[] {
  return [...new Set(text.match(/#\d{1,6}\b|\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g) ?? [])]
}
/** One agent, or its number with its own ticket key right behind it ("#123 WD-231 Badge: …"). */
function oneAgent(text: string): string | null {
  const named = agentsIn(text)
  if (named.length === 1) return named[0]
  const lead = /^\s*(#\d{1,6})\s+([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/.exec(text)
  return lead && named.length === 2 ? lead[1] : null
}

/** The agent an ask block of Main's is about: its hidden reference, else the one its question names. */
function ownerOf(spec: ChoiceSpec & { agent?: unknown; ask?: unknown }): string | null {
  const own = /^#?(\d{1,6})$/.exec(String(spec.agent ?? '').trim())
  if (own) return `#${own[1]}`
  const ref = parseAskRef(spec.ask)
  return ref ? `#${ref.ticket}` : oneAgent(spec.question ?? '')
}
const answered = (agent: string | null, question: string, binds = true): Answered => ({
  agent,
  question,
  ...(agent && binds ? { binds: true as const } : {})
})
const forSeveral = (agents: string[], question: string): Answered => ({
  ...answered(agents[0], question),
  ...(agents.length > 1 ? { also: agents.slice(1) } : {})
})
const unclear = (question: string): Answered => ({ agent: null, question, unclear: true })

/** Every agent it is a go for. */
export const agentsOf = (a: Answered): string[] => (a.agent ? [a.agent, ...(a.also ?? [])] : [])
/**
 * "Merge + deploy all four" under a question that carries one agent's number (2026-12-18, #294 and three
 * more): the go is not that one's alone.
 */
const SEVERAL = /\b(?:all|both|everything|each)\b/i
/** "merge and deploy all four?", not "all of the tests pass. Merge?". */
const SEVERAL_ASKED = /\b(?:all|both)\s*(?:\?|of (?:them|these|those)\b|(?:in)?to\b|(?:the\s+)?(?:\d+|two|three|four|five|six|seven|eight|nine|ten|agents|branches|fixes)\b)/i
/** The agents a button says to do it for: "Merge #756 instead" (not "Merge once #756 is in"). */
function namedByButton(labels: string[]): string[] {
  const out = new Set<string>()
  for (const l of labels)
    for (const m of l.matchAll(/\b(?:merge|release|ship|deploy|land|push|publish|submit|upload|close|delete|take|use|start)\s+(?:only |just |both |first )?(#\d{1,6}(?:\s*(?:,|and|&|\+)+\s*#\d{1,6})*)/gi))
      for (const n of agentsIn(m[1])) out.add(n)
  return [...out]
}
function askAnswered(a: PostedAsk, picked: string[] = []): Answered {
  const question = a.spec.question ?? ''
  const button = namedByButton(picked)
  if (button.length) return forSeveral(button, question)
  const agent = ownerOf(a.spec)
  if (picked.some((l) => SEVERAL.test(l)) || SEVERAL_ASKED.test(questionIn(stripRelayLead(question)))) return answered(null, question)
  const others = agent?.startsWith('#') ? agentsIn(question).filter((x) => x.startsWith('#') && x !== agent) : []
  return { ...answered(agent, question), ...(others.length ? { others } : {}) }
}

/** The last question in some words, else the words. */
const questionIn = (text: string): string => text.match(/[^.?!\n]+\?/g)?.pop()?.trim() ?? text

/** "them all" reaches back this far. */
const LATELY_MS = 2 * 3600_000
const ownersOf = (asks: PostedAsk[]): string[] => [...new Set(asks.flatMap((a) => ownerOf(a.spec) ?? []))]

/**
 * What a message answers, or undefined when it is an order of its own. `asks`: Main's ask blocks so far,
 * oldest first (the ones it answers are marked used). `before`: Main's newest message.
 */
export function answeredBy(
  m: { text: string; replyTo?: string; at?: number },
  asks: PostedAsk[],
  before: string | undefined
): Answered | undefined {
  const again = asks.find((a) => a.just)
  if (again) again.just = false
  const out = read(m, asks, before, again)
  for (const a of asks) a.seen = true
  return out
}

function read(
  m: { text: string; replyTo?: string; at?: number },
  asks: PostedAsk[],
  before: string | undefined,
  again: PostedAsk | undefined
): Answered | undefined {
  const text = m.text.trim()
  if (!text) return undefined
  const quote = norm(m.replyTo && (extractAsk(m.replyTo)?.question ?? m.replyTo)).slice(0, 200)
  const quoted = (a: PostedAsk): boolean => {
    const q = norm(a.spec.question)
    return !!q && !!quote && (q.startsWith(quote) || quote.includes(q.slice(0, 200)))
  }
  const isOpen = (a: PostedAsk): boolean => !a.used && !((a.closedAt?.() ?? Infinity) < (m.at ?? Infinity))
  const take = (a: PostedAsk, picked: string[] = []): Answered => {
    a.used = a.just = true
    return askAnswered(a, picked)
  }

  // A button's own words.
  let fits = asks.filter((a) => optionPick(text, a.spec).length && (!quote || quoted(a)))
  // Typed words that happen to be an older question's button ("merge into main"), while Main has just asked
  // about another agent: they answer that. When it only spoke of another one, nobody can say.
  const old = fits[fits.length - 1]
  if (old && !quote && !old.newest && isBareGo(text)) {
    const owner = ownerOf(old.spec) ?? ''
    const said = questionIn(before ?? '')
    const about = agentsIn(said).length ? agentsIn(said) : agentsIn(before ?? '')
    const another = !about.includes(owner)
    if (asks.some((a) => a.newest) || (another && said.endsWith('?') && isStep(said))) fits = []
    else if (another && about.length && owner) {
      if (isOpen(old)) return unclear(old.spec.question ?? '')
      fits = []
    }
  }
  if (fits.length) {
    const hit = fits[fits.length - 1]
    const labels = optionPick(text, hit.spec)
    // Unquoted it answers the newest such question, or repeats the answer to it, never an older one's.
    const rivals = quote ? [] : fits.filter((a) => a !== hit && isOpen(a) && ownerOf(a.spec) !== ownerOf(hit.spec))
    const sure = hit.newest ? !rivals.some((a) => a.newest) : !rivals.length
    return sure ? take(hit, labels) : unclear(hit.spec.question ?? '')
  }

  const reply = m.replyTo?.trim()
  const newest = asks.filter((a) => a.newest)
  const last = asks[asks.length - 1]
  const quotedAsk = reply ? asks.filter(quoted).pop() : undefined
  const context = reply ? (quotedAsk?.spec.question ?? reply) : newest.length ? newest.map((a) => a.spec.question ?? '').join('\n') : (before ?? '')
  const offered = (quotedAsk ? [quotedAsk] : reply ? [] : newest).flatMap((a) => a.spec.options.map((o) => o.label)).join('\n')
  if (!isBareGo(text, `${context}\n${offered}`)) return undefined

  // "merge 819 into main" names its agent itself; "merge 132" may be the PR the question spoke of.
  const numbers = [...new Set(text.replace(VERSION, ' ').match(/[A-Z][A-Z0-9]{1,9}-\d+|#?\d{2,6}/g) ?? [])].filter(
    (n) => !/^\d/.test(n) || !new RegExp(String.raw`(?<![#\d-])${n}\b`).test(context)
  )
  if (numbers.length) {
    const typed = numbers.length === 1 && /^\d/.test(numbers[0])
    return { agent: numbers.length > 1 ? null : typed ? `#${numbers[0]}` : numbers[0], question: m.replyTo ?? '', ...(typed ? { typed: true as const } : {}) }
  }
  if (quotedAsk) return take(quotedAsk)
  if (reply) return answered(oneAgent(reply), reply, questionIn(reply).endsWith('?') && !!oneAgent(questionIn(reply)))

  const asked = newest.length ? (newest[newest.length - 1].spec.question ?? '') : questionIn(before ?? '')
  const isAsked = newest.length > 0 || asked.endsWith('?')
  if (isAsked && PLURAL.test(text)) {
    // "yes, merge both": the agents the question names, else those whose questions came since the person
    // last wrote, else those that wait since lately ("Yes to all" is no answer to last week's questions).
    const named = agentsIn(asked).filter((x) => x.startsWith('#'))
    // Only questions that ask for the same step ("yes delete them" merges nothing), and when the question
    // says "them" itself, that is what it speaks of.
    const itself = /\b(?:them|these|those)\b/i.test(asked)
    const asksFor = (a: PostedAsk): string => questionIn(a.spec.question ?? '')
    const open = asks.filter(
      (a) => isOpen(a) && (m.at ?? 0) - (a.at ?? 0) <= LATELY_MS && (a.newest || (!itself && sameStep(questionIn(asked), asksFor(a))))
    )
    const meant = open.filter((a) => sameStep(text, asksFor(a)))
    const waiting = meant.length ? meant : open
    const fresh = waiting.filter((a) => !a.seen)
    const group = ownersOf(fresh).length > 1 ? fresh : waiting
    const several = named.length > 1 ? named : ownersOf(group)
    if (several.length > 1) {
      if (/\b(?:both|beide)\b/i.test(text) && several.length !== 2) return unclear(asked)
      if (named.length <= 1) for (const a of group) a.used = true
      return forSeveral(several, asked)
    }
    if (newest.length === 1 || waiting.length === 1) {
      const one = take(newest.length === 1 ? newest[0] : waiting[0])
      // "Everything", with one agent waiting: more than its question, so it is not held to that agent.
      if (/\b(?:all|both|everything|beide|alle)\b/i.test(text)) delete one.binds
      return one
    }
  }
  if (newest.length === 1) return take(newest[0])
  if (newest.length > 1) return ownersOf(newest).length > 1 ? unclear(asked) : take(last)
  // The same go once more ("Merge into main", "merge it"): still the question it answered.
  if (again && isStep(text) && sameStep(text, `${again.spec.question ?? ''}\n${again.spec.options.map((o) => o.label).join('\n')}`)) return take(again)
  if (before && (before.includes('?') || agentsIn(before).length)) {
    const named = oneAgent(asked)
    const agent = named ?? (agentsIn(asked).length ? null : oneAgent(before))
    // Spoken of while other agents' questions wait: it may be about any of them.
    if (!isAsked && ownersOf(asks.filter(isOpen)).some((x) => x !== agent)) return answered(null, asked)
    return answered(agent, asked, !!named && isAsked)
  }
  // Nothing was asked just before it: the person's own order, whose subject only they know.
  return last && !last.used ? answered(null, last.spec.question ?? '') : undefined
}
/** Both speak of the same kind of step ("merge it", "Merge into main"). */
function sameStep(a: string, b: string): boolean {
  const verbs = (s: string): string[] => (s.toLowerCase().match(/\b(?:merg|releas|deploy|ship|land|publish|push|submit|upload|delet|remov|clos|send)/g) ?? [])
  const other = new Set(verbs(b))
  return verbs(a).some((v) => other.has(v))
}

/**
 * Is it the agent this goes to (`ref`: "#593 WD-231")? `loose`: a number the person typed may be the
 * agent's or its ticket's ("231" is WD-231); a number known from a question is the agent's only.
 */
export function isAgent(agent: string, ref: string, loose = false): boolean {
  const n = agent.toLowerCase()
  const names = ref.toLowerCase().match(/#\d+|[a-z][a-z0-9]*-\d+/g) ?? []
  return names.some((x) => x === n || (loose && x.endsWith(`-${n.replace(/^#/, '')}`)))
}

/** Words the Conductor passed to an agent as the answer to its question (`conductor_answer_ask`, mode relay). */
export interface RelayedWords {
  quote: string
  agent: string
  question: string
  at: number
}

/**
 * The person's messages, with those that were nothing but a relayed answer tied to every agent they went
 * to: for each relay the newest such message before it (an older "merge it" answered something else). An
 * order of its own ("release a beta") stays an order, also when it was relayed.
 */
export function withRelayed<T extends { text: string; at?: number; answers?: Answered }>(messages: T[], relayed: readonly RelayedWords[]): T[] {
  const plain = (s: string): string => norm(s).replace(/[.!\s]+$/, '')
  const out = [...messages]
  for (const r of relayed) {
    const i = messages.findLastIndex((m) => plain(m.text) === plain(r.quote) && (m.at ?? 0) <= r.at)
    if (i < 0) continue
    const had = out[i].answers
    if (isStep(out[i].text) && !had?.binds && !had?.unclear && !isBareGo(out[i].text, r.question)) continue
    const agents = [...new Set([...(had?.binds ? agentsOf(had) : []), r.agent])]
    out[i] = { ...out[i], answers: forSeveral(agents, had?.binds ? had.question : r.question) }
  }
  return out
}

/** Whose go it is, seen from the agent a send goes to (`ref`; none for a new agent). */
export function goOf(a: Answered, ref?: string): 'theirs' | 'another' | 'unsure' | 'nobody' {
  if (a.unclear) return 'nobody'
  if (!a.agent) return 'unsure'
  if (ref === undefined) return 'another'
  if (agentsOf(a).some((x) => isAgent(x, ref, a.typed))) return 'theirs'
  return a.others?.some((x) => isAgent(x, ref)) ? 'unsure' : 'another'
}
