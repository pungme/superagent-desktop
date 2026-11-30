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
  ...RAW.map(([re, what]): [RegExp, string] => [new RegExp(LEAD + re.source, 'im'), what]),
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

/** The refusal Main gets: the kind, the exact phrase, and how to send it in one try. */
export function refusalText(m: StateChange): string {
  return (
    `Not sent: "${m.phrase}" reads as asking the agent to make ${m.what}, and the person has not asked for that. ` +
    'If that was only a mention (a word in a description, a build flag, quoted UI text), reword or quote that part and send again; ' +
    'if you meant it, take it out and offer the change as an ask option to the person instead.'
  )
}

/**
 * The whole decision for one brief: refused (with the phrase) when it asks for a change of a kind
 * the person did not ask for. A release the person asked for covers landing it on main too.
 */
export function guardBrief(
  text: string,
  personWords: string
): { ok: true } | { ok: false; why: string; match: StateChange } {
  const m = stateChangeMatch(text)
  if (!m) return { ok: true }
  const asked = personAsked(personWords)
  if (asked.has(m.what) || (m.what === MERGE && asked.has(RELEASE))) return { ok: true }
  return { ok: false, why: refusalText(m), match: m }
}
