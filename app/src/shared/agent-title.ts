/**
 * Agent titles that say what the work is (2026-12-07, "sometimes the agent still not renaming the
 * agent name": wepush's "WD-470 Check ticket" kept that placeholder through 32 messages).
 *
 * Main titles an agent when it spawns it, often before anyone has read the ticket ("can you check
 * WD-470?" → "WD-470 Check ticket"). Its prompt says to rename vague titles, but that depended on
 * the model remembering, and it did not. So Superagent does it itself (main/agent-retitle.ts):
 *
 * - `placeholderReason` says whether a title is a placeholder (generic words, a bare ticket key, a
 *   raw first message). One-word titles count only for titles the Conductor gave: a connected chat's
 *   "analytics" may be the person's own name for it.
 * - `retitleDecision` is the rule: never a title the person set by hand, only a placeholder, once
 *   per topic (again only when a new brief names another ticket), a few tries at most.
 * - The new title comes from the agent itself (`agent_status` title) or, failing that, a one-shot
 *   title from its brief and first report (`titleRequest`), or the ticket's title as the text
 *   quotes it (`ticketTitleIn`). `tidyTitle` cleans it and keeps the ticket key in front.
 */

import { autoTitle, cleanTitle, ticketOfNewWork, trackerKey } from './conductor'

/** Who set an agent's current title. Absent for rows from before this (treated as not by hand). */
export type TitleBy = 'person' | 'conductor' | 'agent' | 'auto'

/** kv key prefixes (main-owned, shared/kv-owned.ts). */
export const TITLE_BY_KEY = 'agentTitle.by:'
export const TITLE_AUTO_KEY = 'agentTitle.auto:'
/** When the person last gave the title (ms). Stays when somebody else renames it or a change is undone. */
export const TITLE_BY_PERSON_AT_KEY = 'agentTitle.byPersonAt:'

/**
 * The person renamed it by hand. Every place that takes their rename calls this: the title is theirs from
 * then on, and an order they gave before it no longer renames it (main/session-fields-tools.ts).
 */
export function markTitledByPerson(
  kvSet: (key: string, value: string) => void,
  chatId: string,
  at = Date.now()
): void {
  kvSet(TITLE_BY_KEY + chatId, 'person')
  kvSet(TITLE_BY_PERSON_AT_KEY + chatId, String(at))
}

/** What is kept per agent about automatic renames. */
export interface RetitleRecord {
  /** The topic (ticket key, or '' for none) the last automatic rename was for. */
  topic: string
  /** Set when a rename for this topic happened. */
  doneAt?: number
  /** Attempts for this topic that found no usable title. */
  tries: number
}

export const MAX_TRIES = 3

const KEY_ANYWHERE = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/g
const KEY_ONE = /\b[A-Z][A-Z0-9]{1,9}-\d{1,6}\b/

/** Words that name no work on their own: the whole title (without its key) is one of these. */
const GENERIC = new RegExp(
  '^(?:' +
    [
      // "Check ticket", "Look into the issue", "Review this", "Investigate", "Fix bug"
      String.raw`(?:quick |first |a )?(?:check(?:ing)?|look(?:ing)?(?: at| into)?|review(?:ing)?|read(?:ing)?|investigat(?:e|ing|ion)|triage|handl(?:e|ing)|work(?:ing)? on|fix(?:ing)?|do|start|open|see|answer|reply(?: to)?|help(?: with)?)(?: (?:the|this|that|a|an|it|on|up|out|over))*(?: (?:ticket|tickets|issue|issues|bug|bugs|task|card|request|requests|report|status|state|it|this|that|one|item|thing|stuff|question|problem|error))?`,
      // "Follow-up", "Follow up on the ticket"
      String.raw`follow[- ]?ups?(?: (?:on|to|for))?(?: (?:the|this|that|it))?(?: (?:ticket|issue|task|request|it|this|that))?`,
      String.raw`(?:new|another|next|open|misc|generic|quick|small|general|other|untitled) (?:task|chat|agent|session|work|ticket|job|request|item|question|thing|conversation)`,
      String.raw`untitled(?: chat| task| agent)?`,
      // (Not "general", "misc", "help": a chat the person named so may be connected later.)
      String.raw`(?:the |a )?(?:ticket|issue|task|bug|card|request|job|item|todo|to-do|session|agent|conductor task|tbd|wip)`,
      // "Ticket WD-470", "Issue #42" once the key is gone
      String.raw`(?:ticket|issue|card|jira|linear|bug|task)s?(?: #?\d+)?`,
      String.raw`#?\d+`
    ].join('|') +
    ')$',
  'i'
)

/** The opening of a raw request typed to an agent: never a title someone chose. */
const RAW_OPENING =
  /^(?:(?:can|could|would|will|did|do|does|is|are|have|has)\s+(?:you|u|we|it)\b|(?:please|pls|plz|hey|hi|hello|ok|okay)\b|i (?:want|need|think|would like)\b|let'?s\b|why\b|what\b|how\b|where\b)/i

/** The title with every tracker key, a leading "#N" and edge punctuation removed. */
export function titleCore(title: string): string {
  return title
    .replace(KEY_ANYWHERE, ' ')
    .replace(/^\s*#\d+\b/, ' ')
    .replace(/[“”"'`*_()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:–—\-.,;!·|]+|[\s:–—\-.,;!·|]+$/g, '')
    .trim()
}

/**
 * Why a title is a placeholder, or null when it names the work. `byConductor`: the Conductor (or
 * Superagent) gave it, so a single vague word ("analytics") counts too; for a chat the person may
 * have named themselves it does not.
 */
export function placeholderReason(
  title: string | null | undefined,
  opts: { byConductor?: boolean; firstMessage?: string | null } = {}
): string | null {
  const raw = (title ?? '').trim()
  if (!raw) return 'no title'
  const core = titleCore(raw)
  if (!core) return KEY_ONE.test(raw) ? 'only a ticket key' : 'no title'
  if (GENERIC.test(core)) return 'generic words'
  // A raw first message: a question, a request opening, or cut short by autoTitle.
  if (/\?["”']?\s*$/.test(raw) || RAW_OPENING.test(core) || /…$/.test(raw))
    return 'a raw first message'
  const first = rawFirstLine(opts.firstMessage)
  const line = (opts.firstMessage ?? '').trim().split('\n')[0]
  if ((first && sameWords(core, first)) || (line && sameWords(core, line)))
    return 'a raw first message'
  if (opts.byConductor && core.split(/\s+/).length === 1) return 'one vague word'
  return null
}

/** The person's own words a brief quotes first ('Pung: "can you check WD-470?"'), else its first line. */
function rawFirstLine(text: string | null | undefined): string {
  if (!text) return ''
  const quoted = /^[^\n"“]{0,40}?:\s*["“]([^"”\n]{3,200})["”]/.exec(text.trim())
  return (quoted?.[1] ?? text.trim().split('\n')[0]).trim()
}

function words(s: string): string[] {
  return titleCore(s)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/** The title is the start of that message (autoTitle's cut), word for word. */
function sameWords(core: string, message: string): boolean {
  const a = words(core)
  const b = words(message)
  if (a.length < 2 || b.length < a.length) return false
  return a.every((w, i) => w === b[i])
}

export type RetitleDecision = { go: true; topic: string; why: string } | { go: false; why: string }

/**
 * Whether Superagent should rename an agent now. `topic` is the ticket key the work is about now
 * (the title's, else the latest brief's), '' for none.
 */
export function retitleDecision(input: {
  title: string | null | undefined
  by: TitleBy | null | undefined
  record: RetitleRecord | null | undefined
  topic: string
  firstMessage?: string | null
  closed?: boolean
}): RetitleDecision {
  if (input.closed) return { go: false, why: 'closed' }
  if (input.by === 'person') return { go: false, why: 'set by hand' }
  const reason = placeholderReason(input.title, {
    byConductor: input.by === 'conductor' || input.by === 'auto' || input.by === 'agent',
    firstMessage: input.firstMessage
  })
  const rec = input.record
  const sameTopic = !!rec && rec.topic === input.topic
  if (!reason) {
    // A good title stays, unless the work moved to another ticket than the one it was named for
    // (a title Superagent or the agent gave; the Conductor's and the person's are theirs).
    const titleKey = trackerKey(input.title ?? '')
    const moved =
      !!rec?.doneAt &&
      !sameTopic &&
      !!input.topic &&
      titleKey !== input.topic &&
      (input.by === 'auto' || input.by === 'agent')
    return moved
      ? { go: true, topic: input.topic, why: 'the work moved to another ticket' }
      : { go: false, why: 'names the work' }
  }
  if (sameTopic && rec?.doneAt) return { go: false, why: 'renamed once already for this work' }
  if (sameTopic && (rec?.tries ?? 0) >= MAX_TRIES)
    return { go: false, why: 'gave up after a few tries' }
  return { go: true, topic: input.topic, why: reason }
}

/** The record after an attempt. */
export function nextRecord(
  rec: RetitleRecord | null | undefined,
  topic: string,
  renamed: boolean,
  now = Date.now()
): RetitleRecord {
  const base: RetitleRecord = rec && rec.topic === topic ? rec : { topic, tries: 0 }
  return renamed ? { topic, tries: base.tries, doneAt: now } : { ...base, tries: base.tries + 1 }
}

export function parseRecord(raw: string | null | undefined): RetitleRecord | null {
  if (!raw) return null
  try {
    const o = JSON.parse(raw) as Partial<RetitleRecord>
    return {
      topic: typeof o.topic === 'string' ? o.topic : '',
      tries: Number(o.tries) || 0,
      ...(o.doneAt ? { doneAt: Number(o.doneAt) } : {})
    }
  } catch {
    return null
  }
}

export function parseBy(raw: string | null | undefined): TitleBy | null {
  return raw === 'person' || raw === 'conductor' || raw === 'agent' || raw === 'auto' ? raw : null
}

/**
 * A suggested title made ready: no quotes, labels or trailing stop, at most 7 words and 60
 * characters, the first letter capital, the ticket key in front. Null when what is left is still a
 * placeholder, an error or empty.
 */
export function tidyTitle(raw: string | null | undefined, key: string | null): string | null {
  if (!raw) return null
  let t =
    raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .pop() ?? ''
  if (/^(?:error|⚠|warning)\b|max turns|rate limit|usage limit|i can'?t|i cannot|sorry/i.test(t))
    return null
  t = t
    .replace(/^(?:title|name)\s*:\s*/i, '')
    .replace(/^[\s"'“”‘’`*#_\-–—]+|[\s"'“”‘’`*_.!?:;,…\-–—]+$/g, '')
  // Its own key (or any key) in front goes; ours is put back.
  t = t.replace(/^\s*(?:[A-Z][A-Z0-9]{1,9}-\d{1,6}|#\d+)[\s:–—-]*/, '').trim()
  if (key) t = t.replace(new RegExp(String.raw`\s*\(?\b${key}\b\)?\s*`, 'g'), ' ').trim()
  const w = t.split(/\s+/).filter(Boolean)
  if (!w.length) return null
  let cut = w.slice(0, 7).join(' ')
  if (cut.length > 60) cut = cut.slice(0, 60).replace(/\s+\S*$/, '')
  cut = cut.replace(/[\s,;:–—-]+$/, '')
  if (!cut) return null
  cut = cut[0].toUpperCase() + cut.slice(1)
  if (placeholderReason(cut, { byConductor: true })) return null
  return key ? `${key} ${cut}` : cut
}

/**
 * The ticket's own title when the text quotes it next to the key: 'WD-470 "Show waiting time"',
 * 'WD-470: Show waiting time', 'Ticket WD-470 (Show waiting time)', '**WD-470 — Show waiting
 * time**'. Null when it does not.
 */
export function ticketTitleIn(text: string | null | undefined, key: string | null): string | null {
  if (!text || !key) return null
  const k = key.replace(/[-]/g, '\\-')
  const pats = [
    new RegExp(String.raw`\b${k}\b\)?\s*[:–—-]?\s*["“]([^"”\n]{6,90})["”]`),
    new RegExp(String.raw`\b${k}\b\s*\(["“]?([^)"”\n]{6,90})["”]?\)`),
    new RegExp(
      String.raw`(?:^|\n)\s*(?:#+\s*|\*\*)?${k}\s*[:–—]\s*([^\n*]{6,90}?)\s*(?:\*\*)?\s*(?:\n|$)`
    ),
    new RegExp(String.raw`\b(?:title|titled|called)\s*(?:is\s*)?:?\s*["“]([^"”\n]{6,90})["”]`, 'i')
  ]
  for (const p of pats) {
    const m = p.exec(text)
    if (m && !/^#?\d+$/.test(m[1].trim())) {
      const t = tidyTitle(m[1], key)
      if (t) return t
    }
  }
  return null
}

/** What the one-shot namer reads: the brief, the latest report and the status line. */
export function titleRequest(input: {
  brief?: string | null
  report?: string | null
  summary?: string | null
}): string {
  const brief = (input.brief ?? '').trim().slice(0, 900)
  const report = (input.report ?? '').trim().slice(0, 1400)
  const summary = (input.summary ?? '').trim().slice(0, 300)
  return [
    'Name the work this agent is doing, as a title of 3 to 6 words: a noun phrase for the change or ' +
      'finding itself, like "Fix shared library build" or "Waiting time in creator review". If the ' +
      "text gives the ticket's own title, use that. No ticket id, no quotes, no trailing punctuation, " +
      'never generic words like "Check ticket" or "Follow-up". Reply with the title only.',
    brief && `Its brief:\n${brief}`,
    summary && `Its status: ${summary}`,
    report && `Its latest report:\n${report}`
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The ticket key a message to an agent opens with ("WD-480: …", 'Pung: "check WD-480"'), or null. */
export function topicOfMessage(text: string | null | undefined): string | null {
  if (!text) return null
  if (/^\s*\[(?:Superagent|Conductor)\]/.test(text)) return null
  const first = text.trim().split('\n')[0].slice(0, 200)
  return KEY_ONE.exec(first)?.[0] ?? null
}

/**
 * An agent's title at spawn: the Conductor's, unless that is a placeholder ("WD-470 Check ticket",
 * a raw first message). Then the ticket's own title when the brief quotes it, else the key alone,
 * which Superagent replaces once the agent has reported.
 */
export function spawnTitle(title: string | undefined, task: string, project: string): string {
  const given = cleanTitle((title ?? '').trim() || autoTitle(task), project)
  if (!placeholderReason(given, { byConductor: true, firstMessage: task })) return given
  const key = trackerKey(given) ?? ticketOfNewWork(title ?? '', task) ?? topicOfMessage(task)
  return ticketTitleIn(task, key) ?? key ?? given
}
