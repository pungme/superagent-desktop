/**
 * The send/spawn guard's matcher: does a brief from the Conductor ask a worker to change state
 * outside Superagent (ship a release, deploy, merge to main, change a ticket, send mail, delete
 * data)? Such a brief goes only when the person asked for that kind of change.
 *
 * Rewritten on 2026-11-30 after 40 briefs were refused in one day, most of them for words, not
 * requests: "-c release" builds, a "release card" in the portal, quoted UI text ("Go: / release /
 * to / prod"), "release its build slots", "a merge to main" as a noun, "Push to main, no
 * release." (the replays are in fixtures/guard-refusals-2026-11-30.json). Now only a verb aimed at
 * the act counts ("cut a beta", "release beta.84", "deploy to prod", "merge it into main"), quoted
 * text, code and negated clauses are ignored, and a refusal names the exact phrase that matched.
 *
 * "Push to main" is never a release here: agents of this project push their work to main
 * themselves, and the version bump is what releases.
 */

import { wordsLeaveOut } from './close-picks'
import { agentsIn, agentsOf, goOf, isAgent, type Answered } from './answered-by'
import { extractAsks, withoutAsk } from './ask-block'
import { isAboutOthers, isMergeQuestion, isPlainBlockText, isPlainNo, isPlainOrder, isUnderWay, mayAgree } from './plain-order'

export interface StateChange {
  /** The kind, in words: "a deploy or release". */
  what: string
  /** The exact words of the brief that matched. */
  phrase: string
}

const KEY = String.raw`[A-Z][A-Z0-9]{1,9}-\d{1,6}`
const VERSION = String.raw`v?\d+\.\d+(?:\.\d+)?(?:-[\w.]+)?`
/** Nouns that make "release" a kind of thing, not the act: a release build, card, notes… */
const RELEASE_NOUN = String.raw`(?!\s*(?:-\s*)?(?:build|builds|card|cards|notes?|page|pages|images?|pictures?|branch(?:es)?|tile|mode|config(?:uration)?|scheme|flag|profile|slots?|pipeline|run|script|scripts|steps?|channel|checklist|process|tag)\b)`

const RELEASE = 'a deploy or release'
const MERGE = 'a merge to main'
const TICKET = 'a ticket or board change'
const MAIL = 'sending mail'
const DELETE = 'deleting data'

/**
 * Where an act is asked for: the start of a sentence, line, bullet or clause, or after a word that
 * leads into an instruction ("then deploy", "please cut", "go to release", "so release"). A verb
 * in a list ("cut, tag or publish a release") or a narrative ("six agents … cut a release") is not.
 */
const LEAD = String.raw`(?:^|(?<=^\s*(?:[-*•]|\d+[.)])\s+)|(?<=[.!?:;,(]\s*)|(?<=\b(?:then|and|please|now|to|also|just|so|first|next|finally|can you|could you|you|it should|you should|you must|you'll|go ahead and)\s+))`

/** Every strict pattern starts with a word. Looked at first, or `LEAD` reads a long run of spaces again at each of them (20,000 took most of a minute). */
const STARTS = String.raw`(?=\w)`

/** Strict patterns: an act asked for, not a word mentioned. */
const RAW: [RegExp, string][] = [
  // "cut a quick beta", "publish a new release", "ship the beta", "tag a release candidate"
  [
    new RegExp(
      String.raw`\b(?:cut|tag|publish|ship|push out|roll out|put out|kick off|trigger)\s+(?:a |an |the |this |that |our |it as an? )?(?:(?!(?:or|and|then)\b)[\w.-]+ ){0,3}?(?:release|beta|prerelease|stable|version|rc|hotfix)\b` +
        RELEASE_NOUN,
      'i'
    ),
    RELEASE
  ],
  // "make / do a release" (only with an article: "make release builds" is not one)
  [
    new RegExp(
      String.raw`\b(?:make|do|start)\s+(?:a|an|the)\s+(?:new |quick |next |stable |beta |prerelease )*(?:release|beta)\b` +
        RELEASE_NOUN,
      'i'
    ),
    RELEASE
  ],
  // "release beta.84", "release it", "release 2.1.3", "release to TestFlight", "release what's done"
  [
    new RegExp(
      String.raw`\brelease\s+(?:it|this|that|them|now|everything|all of it|what'?s done|${VERSION}|beta\.?\d+|rc\d*|the (?:app|desktop app|mac app|ios app|android app|fix|fixes|update|new version|beta)|an? (?:new )?(?:beta|version|update)|to (?:prod\w*|testflight|the app store|everyone|users|test))\b`,
      'i'
    ),
    RELEASE
  ],
  // a release verb close to a version number: "cut the Superagent desktop app 2.1.3-beta.80"
  [
    new RegExp(String.raw`\b(?:cut|tag|publish|ship|release)\b[^.\n]{0,40}?\b${VERSION}\b`, 'i'),
    RELEASE
  ],
  // "deploy it", "deploy the fix", "deploy to prod", "merge and deploy"
  [
    /\b(?:deploy|redeploy)\s+(?:it|this|that|them|now|everything|both|all|the (?:fix|fixes|change|changes|branch|backend|frontend|app|site|page|portal|service|api|build|update|release|film page|new \w+)|(?:all the way )?to (?:prod\w*|staging|test\w*|dev\w*|hetzner|ingenia|vercel|netlify|hosting|the server|live|firebase))\b/i,
    RELEASE
  ],
  [/\b(?:merge|build|test) and (?:re)?deploy\b/i, RELEASE],
  [/\bship it\b/i, RELEASE],
  [/\bpush\s+(?:the\s+|a\s+)?(?:release\s+|version\s+)?tags?\b/i, RELEASE],
  [/\bpush\b[^.\n]{0,20}\bto\s+(?:prod|production)\b/i, RELEASE],
  [
    new RegExp(
      String.raw`\b(?:bump|set|change)\b[^.\n]{0,30}\bversion\b[^.\n]{0,30}\bto\s+${VERSION}`,
      'i'
    ),
    RELEASE
  ],
  [
    /\b(?:upload|submit|send|push)\b[^.\n]{0,30}\b(?:to\s+)?(?:testflight|the app store|app store connect|play console|google play)\b/i,
    RELEASE
  ],
  // "merge it into main", "merge your branch to master" (never "a merge to main", the noun)
  [
    /(?<!\b(?:a|the|any|no|each|every|one|next)\s)\bmerge\s+(?:it|this|that|them|both|all|everything|the (?:branch(?:es)?|pr|mr|work|changes|fix|fixes|release mr)|your (?:branch|work|changes)|(?:pr|mr|branch) \S+|#\d+|!\d+)?\s*(?:back\s+)?(?:in)?to\s+(?:origin\/)?(?:main|master|prod)\b/i,
    MERGE
  ],
  // "move WD-231 to todo", "set the ticket's status", "reassign the issue"
  [
    new RegExp(
      String.raw`\b(?:move|set|change|update|mark|transition|put|reassign|assign|retag|re-tag|close|reopen|reschedule)\s+(?:the |this |that |its |their |each |both )?(?:(?:product |jira |linear |portal )?(?:tickets?|issues?|board items?)|${KEY})(?:'s)?(?:\s+(?:status|state|column|tags?|labels?|assignee|due date|deadline|description|title))?\b`,
      'i'
    ),
    TICKET
  ],
  [
    new RegExp(
      String.raw`\b(?:move|put|set|mark)\s+(?:it|them|the ticket|the card|the issue|${KEY})\s+(?:to|into|back to|as)\s+(?:todo|to do|to-do|in progress|doing|done|backlog|waiting for release|review)\b`,
      'i'
    ),
    TICKET
  ],
  [
    new RegExp(
      String.raw`\b(?:add|remove|set|change)\b[^.\n]{0,25}\b(?:tags?|labels?|assignee|due date)\b[^.\n]{0,15}\b(?:on|to|from|of)\s+(?:the |this )?(?:ticket|issue|${KEY})\b`,
      'i'
    ),
    TICKET
  ],
  [/\b(?:send|reply with)\b[^.\n]{0,30}\b(?:e-?mails?|mail\b|message to)/i, MAIL],
  [
    /\b(?:delete|drop|wipe|truncate|purge|erase)\s+(?:all\s+|the\s+|every\s+)?(?:(?:user|customer|production|prod|live)\s+)?(?:data|records|rows|database|db|tables?|users|accounts)\b/i,
    DELETE
  ],
  [/\b(?:delete|drop|wipe|purge)\b[^.\n]{0,30}\b(?:in|on|from)\s+(?:prod|production)\b/i, DELETE]
]

/** Every strict pattern, anchored where an instruction can start (case-insensitive, multi-line). */
const STRICT: [RegExp, string][] = [
  ...RAW.map(([re, what]): [RegExp, string] => [new RegExp(STARTS + LEAD + re.source, 'im'), what]),
  // SQL is a request wherever it stands.
  [/\bDELETE FROM\b|\bDROP (?:TABLE|DATABASE)\b|\bTRUNCATE TABLE\b/, DELETE]
]

/**
 * The words of a brief that can ask for something: code, quoted text and clauses that forbid an
 * act ("do not deploy", "no release", "ask before deploying", "stop before release") are removed,
 * each replaced by a full stop so a pattern cannot run across the gap.
 */
export function askingPart(text: string): string {
  return (
    text
      .replace(/```[\s\S]*?```/g, ' . ')
      .replace(/`[^`\n]*`/g, ' . ')
      .replace(/"[^"\n]{0,300}"/g, ' . ')
      .replace(/“[^”\n]{0,300}”/g, ' . ')
      .replace(/‘[^’\n]{0,300}’/g, ' . ')
      .replace(/«[^»\n]{0,300}»/g, ' . ')
      // A URL or path is not a request ("…/releases/…").
      .replace(/\bhttps?:\/\/\S+|(?:^|\s)\/[\w./-]+/g, ' . ')
      .replace(
        /\b(?:do not|don't|dont|never|without|must not|mustn't|no need to|not allowed to)\b[^.\n;]*/gi,
        ' . '
      )
      .replace(
        /\bno\s+(?:release|releases|deploy\w*|merge|beta|version bump|tag|publishing|mail)\b/gi,
        ' . '
      )
      .replace(
        /\b(?:ask|check with (?:me|them|the person|pung)|wait for (?:a |the |their |the person's |pung's |my )?go|stop|pause|hold)\s+(?:first\s+)?(?:before|until)\b[^.\n;]*/gi,
        ' . '
      )
  )
}

/** The state change a brief asks a worker to make, with the words that say so, or null. */
export function stateChangeMatch(text: string): StateChange | null {
  const asking = askingPart(text)
  for (const [re, what] of STRICT) {
    const m = re.exec(asking)
    if (m) return { what, phrase: m[0].replace(/\s+/g, ' ').trim() }
  }
  return null
}

/** What state change a brief asks for, in words, or null (the older one-word answer). */
export function stateChangeIn(text: string): string | null {
  return stateChangeMatch(text)?.what ?? null
}

/**
 * The person's own words, read generously: this only GRANTS, so a looser reading costs nothing
 * but a missed refusal. "cut a quick beta version please", "release what's done", "ship it",
 * "deploy all the way to test", "yes, deploy both", "move it to doing". Negations still count
 * as no ("no release", "don't deploy").
 */
const PERSON_ASKS: [RegExp, string][] = [
  [
    /\b(?:deploy\w*|release|releases|publish|ship|beta|testflight|go live|rollout|roll out)\b/i,
    RELEASE
  ],
  // "build and submit 1.0.6", "submit for review", "upload to the App Store", "build 1.0.6" (an
  // app build with a version is a release; 2026-12-04: a tapped "Yes, build and submit 1.0.6" was refused)
  [
    new RegExp(
      String.raw`\bsubmit\w*\b[^.\n]{0,40}\b(?:review|app store|testflight|play console|google play|${VERSION})|\bsubmit\b|\b(?:build|upload)\b[^.\n]{0,30}\b(?:to\s+)?(?:testflight|the app store|app store connect|play console|google play)\b|\bbuild\s+(?:and\s+\w+\s+)?${VERSION}\b`,
      'i'
    ),
    RELEASE
  ],
  [/\bmerge\w*\b|\bpush\w*\b[^.\n]{0,20}\b(?:main|master)\b/i, MERGE],
  [
    /\b(?:move|set|change|update|mark|put|tag|retag|assign|reassign|close|reopen|transition)\b[^.\n]{0,40}\b(?:ticket|issue|board|card|status|column|todo|to-do|to do|doing|done|backlog|tags?|assignee|[A-Z][A-Z0-9]{1,9}-\d+|\d{2,})\b/i,
    TICKET
  ],
  [/\b(?:e-?mail|mail)\b|\bsend\b[^.\n]{0,30}\b(?:message|reply)\b/i, MAIL],
  [
    /\b(?:delete|drop|wipe|truncate|remove|purge)\b[^.\n]{0,50}\b(?:production|prod\b|database|table|records|data|rows|users|accounts)\b/i,
    DELETE
  ]
]

/** The kinds of change the person asked for in these words (their recent messages to Main). */
export function personAsked(words: string): Set<string> {
  const out = new Set<string>()
  const t = words.replace(
    /\b(?:do not|don't|dont|never|without|must not|no need to)\b[^.\n;]*|\bno\s+(?:release|deploy\w*|merge|beta)\b/gi,
    ' . '
  )
  for (const [re, what] of PERSON_ASKS) if (re.test(t)) out.add(what)
  for (const [re, what] of STRICT) if (re.test(t)) out.add(what)
  return out
}

/**
 * The words that start a person's answer to a question: "yes", "go ahead", "do it". Such an answer
 * says nothing by itself; it means the thing the question offered, so the question it answers
 * (their quoted reply, or the ask block's) is read with it. Only for the person's own answer.
 */
const AFFIRMATION =
  /^\s*(?:yes|yep|yeah|yup|ok|okay|sure|go|go ahead|do it|go for it|approved?|confirm(?:ed)?|please do|proceed|ship it|send it|looks good|lgtm)\b/i

/** The quote at the top of a reply: "> Replying to your earlier message:\n> "…"\n\nanswer". */
const QUOTE_HEAD = /^\s*>\s*Replying to (?:my|your) earlier message[^\n]*\n((?:>[^\n]*\n?)*)\s*/i

export interface PersonMessage {
  text: string
  /** When it was written (`mergeGoAt`). */
  at?: number
  source?: string
  /** The message this one answers (a quoted reply, or the question of the ask tapped). */
  replyTo?: { role?: string; text?: string }
  /** A pick or a bare go: whose question it answers (shared/answered-by.ts). */
  answers?: Answered
  /** What the Conductor had said last when it was written. */
  heard?: { text: string; at: number }
  /** All the Conductor had said since the person's message before it (`heard` is the last of them). */
  told?: { text: string; at: number }[]
}

/** A message without the quote of a reply on top, and that quote (the message it answers). */
function answerIn(m: PersonMessage): { answer: string; quoted: string } {
  let answer = m.text ?? ''
  let quoted = m.replyTo?.text ?? ''
  const head = QUOTE_HEAD.exec(answer)
  if (head) {
    answer = answer.slice(head[0].length)
    if (!quoted) quoted = head[1].replace(/^>\s?/gm, '').replace(/^"|"\s*$/g, '')
  }
  return { answer: answer.trim(), quoted: quoted.replace(/\s+/g, ' ').trim() }
}

/**
 * What one message of the person counts as for the guard: their own words, with the quote of a
 * reply taken off the top (it is the question, not their answer). A bare "yes" / "go ahead" that
 * answers a question the Conductor or an agent asked gets that question with it, so "Yes" to
 * "Cut beta.90?" is a go for that. Anything the person did not write is not read: notices
 * (`source: 'superagent'`, `[Superagent]`, `[Conductor]`) and quotes of anything but a question.
 */
export function personWordsOf(m: PersonMessage): string | null {
  const raw = m.text ?? ''
  if (!raw.trim() || m.source === 'superagent' || /^\s*\[(?:Superagent|Conductor)\]/.test(raw))
    return null
  const { answer, quoted } = answerIn(m)
  if (answer && quoted.includes('?') && AFFIRMATION.test(answer) && answer.length <= 200)
    return `${answer}\n${quoted}`
  return answer || null
}

/** The person's last `n` messages as the guard reads them (see `personWordsOf`), oldest first. */
export function personMessages(events: PersonMessage[], n = 6): string[] {
  const out: string[] = []
  for (const e of events) {
    const w = personWordsOf(e)
    if (w) out.push(w)
  }
  return out.slice(-n)
}

/** Version numbers in some words ("1.0.6", "v2.1.3-beta.9"), without a leading v. */
export function versionsIn(text: string): string[] {
  return [...text.matchAll(new RegExp(String.raw`\b${VERSION}`, 'gi'))]
    .map((m) => m[0].replace(/^v/i, '').toLowerCase())
    .filter((v) => /^\d+\.\d+/.test(v))
}

/** Every version a brief asks to release: each release phrase and the versions listed right after it. Only a mention is none. */
function releasedVersions(text: string): string[] {
  const asking = askingPart(text)
  const list = new RegExp(String.raw`^(?:\s*(?:,|and|&|\+|then)\s*(?:then\s+)?${VERSION})+`, 'i')
  const out = new Set<string>()
  for (const [re, what] of STRICT) {
    if (what !== RELEASE) continue
    for (const m of asking.matchAll(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'))) {
      const after = list.exec(asking.slice(m.index + m[0].length))?.[0] ?? ''
      for (const v of versionsIn(m[0] + after)) out.add(v)
    }
  }
  return [...out]
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n - 1) + '…' : t
}

/**
 * The refusal Main gets: the kind, the exact phrase, what it was compared with and what to do.
 * It never tells Main to ask the person to reword: an answer to an ask block already counts, so
 * the only thing the person can still be asked for is the one missing go, as an ask option.
 */
export function refusalText(m: StateChange, compared: string[] = [], why?: string): string {
  const seen = compared.length
    ? `Compared with the person's last ${compared.length} message${compared.length === 1 ? '' : 's'}: ${compared
        .map((c, i) => `${i + 1}) "${clip(c, 120)}"`)
        .join(' ')}.`
    : "The person has no message of their own in this chat yet (replies to ask blocks count; notices do not)."
  return (
    `Not sent: "${m.phrase}" reads as asking the agent to make ${m.what}, ${why ?? 'and none of those messages asks for that'}. ` +
    seen +
    " Their answer to an ask block (a tapped option, a quoted reply) counts as their own words, so do not ask them to rewrite or repeat a request. " +
    'If the phrase was only a mention (a word in a description, a build flag, quoted UI text), quote it or reword the brief yourself and send again; ' +
    'if you meant it and they have not given that go, offer the change as an ask option to the person instead.'
  )
}

/**
 * The whole decision for one brief: refused (with the phrase) when it asks for a change of a kind
 * the person did not ask for. A release the person asked for covers landing it on main too, but
 * not another release: a brief that names a version the person's words do not (while they name
 * others) is refused.
 */
export function guardBrief(
  text: string,
  personWords: string,
  compared?: string[]
): { ok: true } | { ok: false; why: string; match: StateChange } {
  const m = stateChangeMatch(text)
  if (!m) return { ok: true }
  const cmp = compared ?? (personWords.trim() ? [personWords] : [])
  const asked = personAsked(personWords)
  if (asked.has(m.what) || (m.what === MERGE && asked.has(RELEASE))) {
    if (m.what === RELEASE) {
      const briefV = releasedVersions(text)
      const said = versionsIn(personWords)
      if (briefV.length && said.length && !briefV.every((v) => said.includes(v)))
        return {
          ok: false,
          match: m,
          why: refusalText(
            m,
            cmp,
            `and the person's go names ${said.join(', ')}, not ${briefV.join(', ')} (a go covers one release, not the next)`
          )
        }
    }
    return { ok: true }
  }
  return { ok: false, why: refusalText(m, cmp), match: m }
}

/** "after #819 is in", "not #819's work", "wait for #819": spoken of, but not what the step is for. */
const BESIDE = /\b(?:after|once|until|when|before|wait(?:ing)? for|unlike|like|as with|not|than|besides|without|except)\s+(?:the\s+)?$/i
const ALREADY = /^(?:'s)?[^.;\n]{0,40}\b(?:is|are|was|were|has been|already|just)\b[^.;\n]{0,30}\b(?:in|on (?:origin\/)?main|merged|landed|done|finished)\b/i
/** The step is aimed at the reader's own work, or at a branch or PR of its own name. */
const OWN_WORK = /\byour\s+(?:own\s+)?(?:\w+\s+)?(?:branch|work|changes?|commits?|fix(?:es)?|build|pr|mr)\b/i
const NAMED_WORK = /\bmerge\s+(?:(?:pr|mr|branch)\s+\S+|!\d+)/i

/**
 * A step another agent was given the go for, carried out by this one (a release or deploy agent does it
 * for the agent that asked): the brief names that agent as a whole ("#108", never inside "#1081"), and the
 * step it asks for is that agent's. Naming it beside a step of the reader's own ("#819 is on main. Merge
 * your branch into main") widens nothing. `granted`: every agent the person gave a go.
 */
function doesStepOf(text: string, go: { agents: string[]; words: string }, granted: Set<string>): boolean {
  const theirs = (s: string): boolean => agentsIn(s).some((x) => go.agents.includes(x))
  if (!theirs(text)) return false
  const asking = askingPart(text).split(/(?<=[.!?;])\s+|\n+/).filter((s) => s.trim())
  let merges = false
  let placed = false
  for (const [i, s] of asking.entries()) {
    const step = stateChangeMatch(s)
    if (!step) continue
    merges ||= step.what === MERGE
    const named = agentsIn(s)
    if (theirs(s)) {
      // "Merge #819 and #796 into main": the go is not #796's.
      if (named.some((x) => x.startsWith('#') && !granted.has(x)) || OWN_WORK.test(s)) return false
      if (named.some((x) => go.agents.includes(x) && !spokenBeside(s, x))) placed = true
      continue
    }
    if (named.length || OWN_WORK.test(s) || NAMED_WORK.test(s)) return false
    // "Your branch passed. Merge it into main."
    const prev = asking[i - 1] ?? ''
    if (OWN_WORK.test(prev) && !theirs(prev)) return false
  }
  if (placed) return true
  // The go itself quoted, or the agent named as the one the work is for.
  const said = go.words.toLowerCase().replace(/\s+/g, ' ').trim()
  if (said.length >= 8 && text.toLowerCase().replace(/\s+/g, ' ').includes(said)) return true
  return go.agents.some((x) => mentions(text, x).some((m) => !BESIDE.test(m.before) && !(merges && ALREADY.test(m.after))))
}
const mentions = (text: string, agent: string): { before: string; after: string }[] =>
  [...text.matchAll(new RegExp(String.raw`(?<![\w-])${agent}(?![\w-]*\d)`, 'g'))].map((m) => ({
    before: text.slice(Math.max(0, m.index - 30), m.index),
    after: text.slice(m.index + agent.length, m.index + agent.length + 90)
  }))
const spokenBeside = (s: string, agent: string): boolean => mentions(s, agent).every((m) => BESIDE.test(m.before))

/**
 * `guardBrief` over the person's last messages, for a send to one agent (`ref`: "#796 WD-231"; none for a
 * new one). A pick or a bare go is a go for the agent whose question it answered and no other
 * (2026-12-31: "Merge into main" on #720's question would have let a brief tell #796 to merge), unless the
 * brief has this agent do that very step for it (`doesStepOf`); one that could answer several agents'
 * questions is nobody's. An order in the person's own words counts for every send, as before. Only ever stricter than `guardBrief`: what
 * that refuses stays refused. `counted`: the words that count for this agent.
 */
export function guardSend(
  text: string,
  events: PersonMessage[],
  ref?: string
): { verdict: ReturnType<typeof guardBrief>; counted: string[] } {
  const last = events.flatMap((e) => {
    const words = personWordsOf(e)
    return words ? [{ words, e }] : []
  }).slice(-6)
  const all = last.map((x) => x.words)
  const granted = new Set(last.flatMap(({ e }) => (e.answers?.binds ? agentsOf(e.answers) : [])))
  const elsewhere = last.filter(({ e }) => {
    if (!e.answers) return false
    const whose = goOf(e.answers, ref)
    if (whose === 'nobody') return true
    return whose === 'another' && !!e.answers.binds && !doesStepOf(text, { agents: agentsOf(e.answers), words: e.text }, granted)
  })
  const counted = last.filter((x) => !elsewhere.includes(x)).map((x) => x.words)
  const before = guardBrief(text, all.join('\n'), all)
  if (!before.ok || !elsewhere.length) return { verdict: before, counted }
  const verdict = guardBrief(text, counted.join('\n'), counted)
  if (verdict.ok) return { verdict, counted }
  // Only the go of another agent covered it: say whose it was.
  const whose = elsewhere
    .map(({ e }) => {
      if (e.answers!.unclear) return `"${clip(e.text, 60)}" could answer more than one agent's question, so ask the person which one they mean`
      const them = agentsOf(e.answers!).join(' and ')
      return `"${clip(e.text, 60)}" answered ${them}'s question and is a go for ${them} only (if this agent does that very step for ${them}, say so in the brief)`
    })
    .join('; ')
  return { verdict: { ...verdict, why: refusalText(verdict.match, all, `and the person has given no go for that here: ${whose}`) }, counted }
}

/** "merge it", "merge #102 into main", "push that to main", "land it": an order, not the noun ("the merge", "a merge conflict"). */
const MERGE_ORDER =
  /(?<!\b(?:a|an|the|this|that|no|any|each|every|last|next|before|after|until|when|auto)[\s-])\bmerge\b(?![\s-]+(?:conflicts?|requests?|commits?|base|button|tool|queue|rules?|words?)\b)|\bpush\b[^.\n]{0,30}\b(?:main|master)\b|\bland\s+(?:it|this|that|them|these|both|all|#\d+)\b/i
const NO_MERGE =
  /\b(?:do not|don'?t|dont|never|without|must not|no need to|not|no|stop|nobody|no[ -]one|none|nothing|cannot|(?:can|won|must|should|would|need)(?:n'?t|'t))\b[^.,;\n]*?\b(?:merg\w*|land\w*|push\w*)\b[^.,;\n]*/gi
/** "stop", "wait", "hold on", "not yet", "cancel": an earlier go is off. "Stop asking" and "the cancel button" are not that. */
const HOLD =
  /\b(?:stop|wait|hold|cancel)\b(?![\s-]+(?:button|link|icon|key|label|option|dialog)s?\b)(?!\s+(?!merg|land|push|releas|ship)\w+ing\b)|\bcancel(?:led|ed)\b|\bnot\s+(?:yet|now|today|until|till|before|unless|without)\b|\bgive\s+(?:me|us)\s+(?:a|some|\d+)\s+(?:\w+\s+)?(?:time|sec|seconds?|min|minutes?|moment|hours?|days?)\b|\bnoch\s+nicht\b|\bnicht\s+merg\w*|\bwarte\w*\b|\bstopp\b|\bnever\s?mind\b|\bforget\s+(?:it|that|about)\b|^\s*(?:no|nope|nein|later)\s*[.!]*\s*$/i
const NOT_HELD =
  /\b(?:don'?t|dont|do not|no need to|can'?t|cannot|without|never)\s+(?:wait(?:ing)?|hold(?:ing)?|stop(?:ping)?|cancel(?:l?ing)?)\b/gi
/** "why did it merge?", "is #5 merged?": asking about one is no order. "can you merge it?" is. */
const ASKS_ABOUT = /^\s*(?:why|how|what|who|when|where|which|did|does|do|is|are|was|were|has|have|should)\b[^\n]*\?/i
/** "can I merge it?", "shall we merge it?": no order either, though "can I look before you merge it?" takes one back. */
const WONDERS = /^\s*(?:(?:can|could|may|might)\s+(?:i|we)|shall)\b[^\n]*\?/i

// What takes an earlier go back, and what limits an order (2027-01-02, review of a2a12741: "ask me before you merge
// #102" counted as the go). Code cannot tell when a condition is met, so a limited order is no go and the person is
// asked when the time comes. German too. These lists are never complete, so they only ever take a go away: what
// gives one is `isPlainOrder`.
/** "ask me before …", "show me first", "check with me first", "always ask me". */
const ASK_FIRST =
  /\b(?:ask|show|tell|ping|call|warn|notify|inform|wait for|(?:check|talk|speak|confirm|discuss|clear)\b[^.;\n]*?\b(?:with|to)|run\b[^.;\n]*?\bby)\s+(?:me|us)\b(?:\s+first\b|[^.;\n]*\b(?:before|beforehand|upfront|every time|each time|always)\b|[^.;\n]*\bfirst\s*(?:please|pls)?[\s.!?]*$)|\bask\s+(?:first|before)\b|\bneed(?:s)?\s+(?:my (?:ok|okay|approval|go|review)|to\b[^.;\n]*\bfirst\s*[.!]*$)|\b(?:first|always)\s+(?:ask|show|tell|check with|ping)\s+(?:me|us)\b|\b(?:frag|zeig|sag|gib)\w*\b[^.;\n]*\b(?:mich|mir|uns)\b[^.;\n]*\b(?:vorher|zuerst|erst|bevor|davor)\b/i
/** "before you merge #102", "bevor du das mergst". */
const BEFORE_MERGE = /\b(?:before|bevor)\b[^.,;\n]*\b(?:merg|land|push)\w*[^.,;\n]*/gi
/** "I'll merge it myself", "I want to look first", "let me check": the person's own step. */
const SELF =
  /\b(?:i'?ll|i will|i'?m going to|i am going to|i'?m gonna|i want to|i wanna|i'?d (?:like to|rather)|i would (?:like to|rather)|i have to|i need to|i must|i can|i should|i may|i might|we'?ll|we will|we should|we could)\b[^.;\n]*\b(?:merg\w*|land|push|first|look|check|test|review|decide|see|try|read)\b|\bi(?:'?d| would) (?:merge|land|push)\b|\bmyself\b|\blet\s+(?:me|us)\b(?!\s+know\b)|\blass\s+(?:mich|uns)\b|\bich\b[^.;\n]*\b(?:merg\w*|schau\w*|teste?|pr(?:ü|ue)f\w*|selbst|selber)\b/i
const CONDITION = String.raw`(?:when|whenever|once|after|if|unless|until|till|as soon as|as long as|provided|assuming|pending|subject to|with my (?:ok|okay|approval|go)|on my (?:ok|okay|word|go|call|signal)|wenn|sobald|falls|nachdem|bis|bevor|erst|nach(?!\s+(?:main|master)\b))\b`
const LATER = String.raw`(?:tomorrow|tmrw|later|soon|tonight|someday|eventually|this (?:evening|afternoon|weekend)|next (?:week|month|time)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|in (?:a|an|\d+) (?:few |couple of )?(?:minutes?|hours?|days?|weeks?|while)|at \d{1,2}(?::\d{2}|\s*(?:am|pm|o'clock))|(?<!guten )morgen|sp(?:ä|ae)ter|nachher|heute abend)(?![\w-])`
const LIMIT = new RegExp(String.raw`\b(?:${CONDITION}|${LATER})|\b(?:nicht|nie|niemals|keine?n?)\b`, 'i')
const OPENING = String.raw`^\s*(?:(?:but|and|only|so|ok|okay|yes|no|please|then|not|maybe|better|rather|just|let's|do|it|that|this|aber|nur)\s+)*`
/** A part that is a condition by itself: "when I say so", "but only after the beta", "maybe tomorrow". */
const ONLY_LIMIT = new RegExp(String.raw`${OPENING}(?:${CONDITION}|${LATER}[\s.!]*$)`, 'i')
/** Words that look like a limit and are none: "as soon as possible", "even if CI is red", "once again". */
const NO_LIMIT =
  /\beven\s+(?:if|though|when)\b[^.;\n]*|\b(?:as soon as|when|whenever|if)\s+(?:possible|you can|you (?:get|have) (?:time|a (?:chance|minute|moment)))\b|\bafter all\b|\bonce\s+(?:more|again)\b|\bat once\b/gi
/** What is to happen after the merge: "and tell me when it is done", "once merged start #103", "if it fails ping me". */
const REPORT_BACK =
  /(?:^|\b(?:and|then)\s+)\s*(?:(?:can|could|will) you\s+)?(?:please\s+)?(?:(?:tell|ping|notify|message|text|show|update)\s+(?:me|us)|let\s+(?:me|us)\s+know)\b(?![^.;\n]*\b(?:before|first|beforehand)\b)[^.;\n]*/gi
const unlimited = (s: string): string => s.replace(REPORT_BACK, ' ').replace(NO_LIMIT, ' ')

/** Longer than any order; it may hold one, and a limit to it, so it counts as unclear. Also keeps the reading quick. */
const TOO_LONG = 2000

/** "merge them all", "merge and release everything": plainly more than one agent. Not "merge these changes". */
const SEVERAL_ORDER =
  /\b(?:merge|land|push)\s+(?:(?:and|then|also|now|just|please|up|the|release|ship|deploy|close|push|land)\s+)*(?:(both|them both|(?:these |those |the )?two)|them|these|those|all|everything|each|every\w*)\b(?!\s+of\s+(?:it|this|that)\b)(?!\s+(?:\w+\s+)?(?:changes?|commits?|work|edits?|files?)\b)/i
const ASIDE = /\b(?:instead of|rather than)\b[^.;?\n]*/gi

/** Sentences, each in its parts: "stop, wait", "merge #102 but hold #103". A list of agents stays together. */
const partsOf = (text: string, question: boolean): string[][] =>
  text
    .split(/(?<=[.!?;])\s+|\n+/)
    .filter((s) => (question ? s.trim().endsWith('?') && !/\bor\b/i.test(s) : !ASKS_ABOUT.test(s)))
    .map((s) =>
      s
        .split(
          /,\s*(?!(?:and\s+|&\s*)?(?:#?\d|[A-Z][A-Z0-9]{1,9}-\d))|(?<!\b(?:merge|land|push|ship|release|stop|wait|hold|cancel))\s+(?:and|but|then)\s+(?=(?:then\s+|please\s+|just\s+|only\s+)?(?:merge|land|push|ship|release|wait|stop|hold|cancel|leave|keep|don't|dont|do not|ask|when|once|after|if|as soon as|not until|let me(?!\s+know)|I'll)\b)/
        )
        .filter((p) => p.trim())
    )

/** "merge #103 instead of #102", "merge them all except #102": #102 is named to be left out. */
function leavesOut(text: string, agent: string): boolean {
  if (agentsIn(text).includes(agent) && !agentsIn(text.replace(ASIDE, ' ')).includes(agent)) return true
  return agent.startsWith('#') && wordsLeaveOut(text, Number(agent.slice(1)))
}

/**
 * What some words of the person say about merging one agent (`ref`): `back` (no, or cannot be told), the
 * number of agents the go covers, or null (nothing about it). Words that are tied to this agent, by its
 * number or by the question they answer, cover it whatever else they cover (Infinity), and so does "merge
 * them all". "Merge it" that nothing ties to one agent covers one, whichever comes first; when it was said
 * of several ("#102 and #103 are ready" / "merge it") nobody can say which, so the person is asked. An order
 * with a limit ("when I say so", "tomorrow", "once the tests pass") is `back` too, and so is "ask me first".
 *
 * A go is given only by a message that is a plain order from end to end (`isPlainOrder`).
 */
function goIn(words: string, ref: string, answers: Answered | undefined, question = false): number | 'back' | null {
  if (words.length > TOO_LONG) return 'back'
  const out = readGo(words, ref, answers, question)
  if (question || out === 'back') return out
  const isOurs = (x: string): boolean => isAgent(x, ref)
  if (out !== null) return isPlainOrder(words, isOurs) ? out : 'back'
  return null
}

/** `goIn`, word by word: whom an order covers, and what plainly takes one back. */
function readGo(words: string, ref: string, answers: Answered | undefined, question: boolean): number | 'back' | null {
  // The phone types ’ for '.
  const text = words.replace(/[‘’]/g, "'")
  const isOurs = (x: string): boolean => isAgent(x, ref)
  const all = agentsIn(text)
  if (!question && all.some((x) => isOurs(x) && leavesOut(text, x))) return 'back'
  const positive = all.filter((x) => !leavesOut(text, x))
  // "Don't merge #102, and I'll merge it later?": a yes to that is no go.
  const refused = (s: string): boolean => {
    const no = s.search(new RegExp(NO_MERGE.source, 'i'))
    return no >= 0 && no < s.search(MERGE_ORDER)
  }
  if (question && text.split(/(?<=[.!?;])\s+|\n+/).some((s) => s.trim().endsWith('?') && refused(s))) return 'back'
  let out: number | 'back' | null = null
  for (const parts of partsOf(question ? text.replace(/\([^)]*\)/g, ' ') : text, question)) {
    const sentence = parts.join(', ')
    const wonders = !question && WONDERS.test(sentence)
    const inSentence = agentsIn(sentence)
    const aboutUs = !inSentence.length || inSentence.some(isOurs)
    let limited = false
    let ordered = false
    for (const part of parts) {
      const names = agentsIn(part)
      const named = names.some(isOurs)
      const beside = named && names.filter(isOurs).every((x) => spokenBeside(part, x))
      const concerns = !names.length || named
      const ofUs = (s: string): boolean => !agentsIn(s).length || agentsIn(s).some(isOurs)
      const against = question ? [] : (part.match(NO_MERGE) ?? [])
      const held =
        (HOLD.test(part.replace(NOT_HELD, ' ')) && (!names.length || (named && !beside))) ||
        against.some(ofUs) ||
        (!question &&
          concerns &&
          (ASK_FIRST.test(part) ||
            (part.match(BEFORE_MERGE) ?? []).some(ofUs) ||
            (aboutUs && SELF.test(part))))
      if (held) {
        out = 'back'
        continue
      }
      const said = part.replace(NO_MERGE, ' . ').replace(BEFORE_MERGE, ' ').replace(REPORT_BACK, ' ')
      // "Release #102" lands it first; a release that names nobody is not about this agent.
      if (!MERGE_ORDER.test(said) && !(named && personAsked(said).has(RELEASE))) {
        // "When I say so, merge it" / "merge it, but only after the beta".
        if (!ONLY_LIMIT.test(unlimited(part))) continue
        limited = true
        if (ordered || (aboutUs && sentence.trim() === text.trim() && parts.length === 1 && text.trim().split(/\s+/).length <= 6))
          out = 'back'
        continue
      }
      if (wonders) continue
      const give = (n: number): void => {
        out = limited || LIMIT.test(unlimited(said)) ? 'back' : n
        ordered = true
      }
      const others = names.filter((x) => !isOurs(x) && !leavesOut(text, x))
      if (named) {
        if (!beside) give(Infinity)
        continue
      }
      if (others.length) continue
      // "Wait … merge it": which of the two holds, and for whom, is not for code to say.
      if (out === 'back') continue
      const many = SEVERAL_ORDER.exec(said)
      if (names.length && !many) continue
      if (answers && goOf(answers, ref) === 'theirs') {
        give(Infinity)
        continue
      }
      const about = positive.length ? positive : agentsIn(answers?.question ?? '')
      if (about.length || answers?.agent) {
        if (!about.some(isOurs)) continue
        if (many || (about.every(isOurs) && !answers?.agent)) give(Infinity)
        else out = 'back'
      } else give(many ? (many[1] ? 2 : Infinity) : 1)
    }
  }
  return out
}

/** The go a merge stands on. `loose`: tied to no agent, so the first merges use it up (`spent`). */
export interface MergeGo {
  at: number
  loose: boolean
}

/**
 * When the person gave the go to merge THIS agent's work (`ref`: "#796 WD-231"), or null. Read from their last
 * messages in the Conductor: an order to merge, or a pick or a yes to a question that offered it. Stricter
 * than `guardSend`, since here it happens at once: a go for another agent, one that names only others, and a
 * question about a merge are none; and a go merges once. Anything the person writes after it takes it back, unless
 * it is plain too ("thanks", "close #102", "hold #103") or answers another agent's question: a change of mind has no
 * fixed words ("one moment", "I take that back", "only once Anna has looked", 2027-01-02). `usedAt`: the one the last merge of this agent stood on. `spent`: the loose go other agents
 * were merged on, and how many (2027-01-01, review #912: one "merge it" merged two agents). `own`: the merge tool's
 * own question for this agent, which holds its title: a yes to that is one too, whatever words the title has. Of
 * `ref` only the agent's number and ticket key count: "Review of #777" in a title is no name of its own.
 */
export function mergeGoOf(
  events: PersonMessage[],
  ref: string,
  usedAt = 0,
  spent?: { at: number; others: number },
  own?: string
): MergeGo | null {
  const me = /^\s*(?:#\d+)?(?:\s*[A-Z][A-Z0-9]{1,9}-\d+(?![\w-]))?/.exec(ref)![0]
  const ours = (x: string): boolean => isAgent(x, me)
  const sameQuestion = (q: string): string => q.replace(/\(\d+ commits?\)/, '').replace(/\s+/g, ' ').replace(/ \?$/, '?').trim()
  // The tool's question is for this agent when it names it first, or nobody.
  const named = agentsIn(own ?? '')
  const ownIsOurs = !named.length || ours(named[0])
  const last = events.filter((e) => personWordsOf(e) || isWordless(e)).slice(-6).reverse()
  // An "ok" to other words of the Conductor ("I will hold #102 until Anna has looked."): a go from before them is off.
  let doubt = 0
  for (const e of last) {
    const at = e.at ?? 0
    if (at <= usedAt || at <= doubt) return null
    // A picture, or a bare quote: nobody can say what it means for the merge.
    if (!personWordsOf(e)) return null
    const whose = e.answers ? goOf(e.answers, me) : 'unsure'
    const { answer, quoted } = answerIn(e)
    const plain = isPlainOrder(answer, ours, true)
    // Words that may hold this agent back need a fresh go, whatever the person says to them ("thanks", "hold #103").
    const told = e.told ?? (e.heard ? [e.heard] : [])
    const held = Math.max(0, ...told.filter((t) => mayHold(t.text, ours, whose === 'another' ? e.answers?.question : undefined)).map((t) => t.at))
    if (whose === 'another' && (plain || !agentsIn(answer).some(ours))) {
      // Anything but a plain answer may put the rest off: "Yes, only that one", or the button "Header waits" (also on an older card).
      if (!plain && !isPlainNo(answer)) return null
      // "Merge #777 and wait with the header agent?" / "yes", also on an older card.
      const question = e.answers?.question ?? ''
      if (plain && question && mayHold(question, ours, question)) return null
      doubt = Math.max(doubt, held)
      continue
    }
    const asked = quoted || (e.answers?.question ?? '')
    const isOwn = !!own && ownIsOurs && sameQuestion(asked) === sameQuestion(own)
    // Under the tool's own question "merge it" means its agent, whoever else the title speaks of.
    const answers = isOwn && named.length && e.answers ? { ...e.answers, question: `Merge ${named[0]}?` } : e.answers
    let covers = goIn(answer, me, answers)
    if (covers === null) {
      if (!plain) return null
      const offered = isOwn || isMergeQuestion(asked, ours)
      const agrees = mayAgree(answer, ours)
      // "Yes", typed or tapped: what the question offered. To any other words it may be a change of mind too.
      if (asked && !offered && (agrees || asked.includes('?'))) return null
      if (agrees && !quoted && e.heard && !(asked && holds(e.heard.text, asked))) {
        doubt = Math.max(doubt, e.heard.at)
        continue
      }
      if (offered && AFFIRMATION.test(answer)) {
        if (LIMIT.test(unlimited(answer)) || !agentsIn(answer).every(ours)) covers = 'back'
        else if (isOwn) covers = named.length || whose === 'theirs' ? Infinity : 1
        else covers = goIn(asked, me, e.answers, true)
      }
    }
    if (covers === 'back') return null
    if (covers === null || whose === 'nobody') {
      doubt = Math.max(doubt, held)
      continue
    }
    if (covers === Infinity) return { at, loose: false }
    if (spent && (at < spent.at || (at === spent.at && spent.others >= covers))) return null
    return { at, loose: true }
  }
  return null
}

/** A message of the person with nothing to read in it: a picture alone, or only a quote. */
const isWordless = (e: PersonMessage): boolean =>
  e.source !== 'superagent' && !/^\s*\[(?:Superagent|Conductor)\]/.test(e.text ?? '') && !answerIn(e).answer

/** Words that name only another agent and still concern the rest: "I will merge only #103 for now", "#103 first", "I wait for #103". */
const OF_THE_REST =
  /\b(?:only|just|first|rest|remaining|others?|all|both|every\w*|nothing|anything|none|nobody|no one|instead|nur|erst|zuerst|alle\w*|beide\w*|andere\w*)\b|\b(?:after|until|till|before|once|when|if|unless|for|on|behind|than|nach|bis|bevor|vor|wenn|sobald|auf)\s+(?:the\s+)?(?:agent\s+|ticket\s+)?(?:#\d|[a-z][a-z0-9]{1,9}-\d)/i

/**
 * May these words of the Conductor hold this agent's merge back? Told from whom they are about, not from how
 * they say it (2027-01-02: "I will hold #102 until Anna has looked." / "thanks" merged). Every sentence has to be
 * known as harmless: it only says it is being done ("On it."), it only reports on other agents (`isAboutOthers`), or it
 * is a plain merge question of another agent that the person answered (`answered`). An ask block is read whole, by the same rule. Anything else may mean this one too:
 * "I will merge only #777 for now." / "ok" merged #102 (check of 525e2c67). Never add a wording of a hold here.
 */
function mayHold(said: string, ours: (agent: string) => boolean, answered: string | undefined): boolean {
  const blocks = extractAsks(said).map((a) => a as typeof a & { agent?: unknown; ask?: unknown })
  const prose = withoutAsk(said)
  if (isUnderWay(prose, ours) && !blocks.length) return false
  if (agentsIn(said).some(ours)) return true
  const flat = (t: string): string => t.replace(/\s+/g, ' ').trim()
  const harmless = (s: string, theirs: boolean): boolean =>
    isUnderWay(s, ours) || (!OF_THE_REST.test(s) && (isAboutOthers(s, ours) || (theirs && isMergeQuestion(s, ours))))
  return (
    sentencesOf(prose).some((s) => !harmless(s, flat(answered ?? '').includes(flat(s)))) ||
    blocks.some((a) => {
      const { question, options, agent, ask, multiple: _multiple, ...rest } = a
      const owners = [agent, String(ask ?? '').split('/')[0]].flatMap((n) => /^#?(\d{1,6})$/.exec(String(n ?? '').trim())?.[1] ?? []).map((n) => `#${n}`)
      if (owners.some(ours) || !(owners.length || agentsIn(JSON.stringify(a)).length)) return true
      // All of it is read, as strictly as a sentence: a scope, a hint or a button can hold the rest back too.
      const more = [...Object.values(rest), ...options.flatMap((o) => Object.values(o))].filter((v) => v != null && v !== '')
      return (
        sentencesOf(question ?? '').some((s) => !harmless(s, true)) ||
        more.some((v) => typeof v !== 'string' || sentencesOf(v).some((s) => !harmless(s, true) && (OF_THE_REST.test(s) || !isPlainBlockText(s, ours))))
      )
    })
  )
}

const sentencesOf = (text: string): string[] => text.split(/(?<=[.!?;:])\s+|\n+/).filter((s) => /[\p{L}\p{N}]/u.test(s))

/** Do the Conductor's words end on this question, or hold it as an ask block? Not "Merge #102? Not today." */
function holds(said: string, question: string): boolean {
  const flat = (s: string): string => s.replace(/\s+/g, ' ').trim()
  const q = flat(question)
  return flat(said).endsWith(q) || extractAsks(said).some((a) => flat(a.question ?? '') === q)
}

/** `mergeGoOf`, as the time of the message alone. */
export const mergeGoAt = (events: PersonMessage[], ref: string, usedAt = 0): number | null =>
  mergeGoOf(events, ref, usedAt)?.at ?? null
