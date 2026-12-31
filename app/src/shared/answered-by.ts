/**
 * Which agent's question a message of the person answers. A pick ("Merge into main") or a bare go
 * ("merge it") says nothing about its subject, and is stored bare when it answers the newest message
 * (EasyChat quotes only an older question; the phone never does). 2026-12-31: a pick on #720's question
 * went on top of sends to six other agents as "their words win", two of them told not to merge. So it is
 * read together with the question, and belongs to that question's agent alone. Pure;
 * main/pending-person-messages.ts applies it, shared/person-words.ts sorts by it.
 */
import { extractAsk, type ChoiceSpec } from './ask-block'
import { norm, optionPick, parseAskRef } from './ask-link'

export interface Answered {
  /** The agent whose question it was ("#720", "WD-231"); null when that cannot be told for sure. */
  agent: string | null
  /** The question, or Main's words the go came after. */
  question: string
}

/** An ask block Main posted. */
export interface PostedAsk {
  spec: ChoiceSpec
  /** Main's newest message when the person wrote. */
  newest: boolean
  /** A pick already answered it. */
  used?: boolean
}

const GO_VERB =
  /^(?:yes+|yep|yeah|ja|ok|okay|sure|go|do|approved?|confirm(?:ed)?|proceed|accept|lgtm|merge|release|ship|deploy|land|push|publish|submit|send|delete|remove|close|upload|install)$/
const GO_WORDS = new Set(
  (
    'ahead it that this them these those please pls plz now then and the a to into on in main master branch branches commit ' +
    'beta stable testflight live prod production app store version build both all everything thanks thank you u can lets let s ' +
    'us just also with for me fine good looks mach das los'
  ).split(' ')
)
/** Versions are no agent numbers: "release 2.1.38-beta.15". */
const VERSION = /\bv?\d+(?:\.\d+)+(?:-[a-z]+\.?\d*)?\b/gi

/** A go with no subject of its own ("yes", "merge it", "release a beta now"), or with an agent's number only. */
export function isBareGo(text: string): boolean {
  if (text.includes('?')) return false
  const words = text.replace(VERSION, ' ').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const own = words.filter((w) => !/^\d+$/.test(w))
  return own.length > 0 && own.length <= 14 && own.some((w) => GO_VERB.test(w)) && own.every((w) => GO_VERB.test(w) || GO_WORDS.has(w))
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
function agentsIn(text: string): string[] {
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
const askAnswered = (a: PostedAsk): Answered => ({ agent: ownerOf(a.spec), question: a.spec.question ?? '' })

/** The last question in some words, else the words. */
const questionIn = (text: string): string => text.match(/[^.?!\n]+\?/g)?.pop()?.trim() ?? text

/**
 * What a message answers, or undefined when it is an order of its own. `asks`: Main's ask blocks so far,
 * oldest first (the one a pick answers is marked used). `before`: Main's newest message.
 */
export function answeredBy(
  m: { text: string; replyTo?: string },
  asks: PostedAsk[],
  before: string | undefined
): Answered | undefined {
  const text = m.text.trim()
  if (!text) return undefined
  const quote = norm(m.replyTo && (extractAsk(m.replyTo)?.question ?? m.replyTo)).slice(0, 200)
  const quoted = (a: PostedAsk): boolean => {
    const q = norm(a.spec.question)
    return !!q && !!quote && (q.startsWith(quote) || quote.includes(q.slice(0, 200)))
  }
  const fits = asks.filter((a) => optionPick(text, a.spec).length && (!quote || quoted(a)))
  if (fits.length) {
    const open = fits.filter((a) => !a.used)
    const pool = open.length ? open : fits
    const hit = pool[pool.length - 1]
    hit.used = true
    const found = askAnswered(hit)
    // The same button under two open questions, and neither quoted nor newest: nobody can say which.
    const sure = !!quote || hit.newest || pool.every((a) => ownerOf(a.spec) === found.agent)
    return sure ? found : { ...found, agent: null }
  }
  if (!isBareGo(text)) return undefined
  // "merge 819 into main" names its agent itself.
  const own = [...new Set(text.replace(VERSION, ' ').match(/[A-Z][A-Z0-9]{1,9}-\d+|\d{2,6}/g) ?? [])]
  if (own.length)
    return { agent: own.length > 1 ? null : /^\d/.test(own[0]) ? `#${own[0]}` : own[0], question: m.replyTo ?? '' }
  if (m.replyTo?.trim()) {
    const hit = asks.filter(quoted).pop()
    return hit ? askAnswered(hit) : { agent: oneAgent(m.replyTo), question: m.replyTo }
  }
  const last = asks[asks.length - 1]
  if (last?.newest) return askAnswered(last)
  if (before && (before.includes('?') || agentsIn(before).length)) {
    const q = questionIn(before)
    return { agent: oneAgent(q) ?? (agentsIn(q).length ? null : oneAgent(before)), question: q }
  }
  return last && !last.used ? { ...askAnswered(last), agent: null } : undefined
}

/** Is the agent it answered the one this goes to (`ref`: "#593 WD-231")? */
export function isAgent(agent: string, ref: string): boolean {
  const n = agent.replace(/^#/, '').toLowerCase()
  const names = ref.toLowerCase().match(/#\d+|[a-z][a-z0-9]*-\d+/g) ?? []
  // A bare number may be the agent's or its ticket's ("231" is WD-231).
  return names.some((x) => x === n || x === `#${n}` || (/^\d+$/.test(n) && x.endsWith(`-${n}`)))
}

/** Words the Conductor passed to an agent as the answer to its question (`conductor_answer_ask`, mode relay). */
export interface RelayedWords extends Answered {
  quote: string
  at: number
}

/** The person's messages, with those that were nothing but a relayed answer tied to the agent they went to. */
export function withRelayed<T extends { text: string; at?: number; answers?: Answered }>(messages: T[], relayed: readonly RelayedWords[]): T[] {
  const plain = (s: string): string => norm(s).replace(/[.!\s]+$/, '')
  return messages.map((m) => {
    const r = relayed.filter((x) => plain(x.quote) === plain(m.text) && (m.at ?? 0) <= x.at).pop()
    return r ? { ...m, answers: { agent: r.agent, question: r.question } } : m
  })
}
