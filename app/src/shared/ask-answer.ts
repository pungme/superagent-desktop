/**
 * Answering an agent's open ask FOR the person, from the Conductor (`conductor_answer_ask`). Pure
 * rules; main/conductor-tools.ts does the looking-up and the delivery (main/ask-ledger.ts `answer`,
 * the same path as a click on the agent's card).
 *
 * Two modes, both refusing on any doubt:
 *  - RELAY: the person answered in their own words in Main's chat ("yes", "the second one"). The
 *    Conductor must quote them; the quote has to be in a message the person wrote in this turn and
 *    has to pick exactly one option (or, for a multiple-choice ask, one each of several).
 *  - SELF: the Conductor answers because a saved decision of the person settles it. Only low-risk,
 *    reversible questions (`askRisk` screens EVERY option), only when the saved decision names the
 *    option, and never when the person is already looking at the question.
 *
 * Background: 2026-12-01 #124 answered its own "OK to switch the Wi-Fi to DHCP?" and changed the
 * network. A permission prompt is never an ask block and is never answered through this.
 */
import { jsonWords, tooLong, type ChoiceSpec } from './ask-block'
import { norm } from './ask-link'

export type Pick = { ok: true; labels: string[] } | { ok: false; why: string }

const ORDINALS: [RegExp, number][] = [
  [/\b(?:first|1st)\b/, 1],
  [/\b(?:second|2nd)\b/, 2],
  [/\b(?:third|3rd)\b/, 3],
  [/\b(?:fourth|4th)\b/, 4]
]

/** Words that carry no choice ("I'd go with the …, please"). */
const FILLER = new Set(
  (
    'the a an i id ill we lets let us go with pick choose take use select option number one ones ' +
    'please pls thanks thank you ok okay then so just that this it is as for my me want would like ' +
    'prefer sounds good fine yes yep yeah no nope sure definitely and also too'
  ).split(' ')
)

const toks = (s: string): string[] =>
  norm(s)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)

/** Words that turn a pick around or hedge it: never taken as a pick ("not the first one"). */
const NEGATION =
  /\b(?:not|don'?t|dont|never|except|instead|rather|neither|nor|but|wait|actually|unless|however)\b/i

const optionToks = (label: string): string[] => toks(label)

/** One option that a piece of the person's words picks, or why not. */
function pickOne(piece: string, spec: ChoiceSpec): { label?: string; why?: string } {
  const labels = spec.options.map((o) => o.label)
  const t = norm(piece)
  if (!t) return { why: 'empty' }
  // 1. The whole piece is a label.
  const exact = labels.filter((l) => norm(l) === t)
  if (exact.length === 1) return { label: exact[0] }
  if (exact.length > 1) return { why: 'two options have that label' }
  // 2. "option 2", "the second one", "3rd".
  const ord = /\b(?:option|number|choice)\s*(\d)\b/.exec(t)
  if (ord) {
    const n = Number(ord[1])
    return n >= 1 && n <= labels.length
      ? { label: labels[n - 1] }
      : { why: `there is no option ${n}` }
  }
  const named = ORDINALS.filter(([re]) => re.test(t)).map(([, n]) => n)
  if (named.length) {
    if (named.length > 1) return { why: 'it names more than one position' }
    const n = named[0]
    return n <= labels.length ? { label: labels[n - 1] } : { why: `there is no option ${n}` }
  }
  // 3. A label inside the words, the longest one ("go with Re-run the tests").
  const inside = labels.filter((l) => norm(l).length >= 3 && t.includes(norm(l)))
  if (inside.length) {
    const longest = [...inside].sort((a, b) => b.length - a.length)[0]
    if (inside.every((l) => norm(longest).includes(norm(l)))) return { label: longest }
    return { why: 'it names several options' }
  }
  // 4. Short words that begin one label and no other ("yes" → "Yes, re-run", "no" → "No, skip").
  const words = toks(t)
  const core = words.filter((w) => !FILLER.has(w) || w === 'yes' || w === 'no')
  if (core.length && core.length <= 3) {
    const starts = labels.filter((l) => {
      const lt = optionToks(l)
      return core.every((w, i) => lt[i] === w)
    })
    if (starts.length === 1) return { label: starts[0] }
    if (starts.length > 1) return { why: `"${piece.trim()}" fits ${starts.length} options` }
  }
  return { why: `"${piece.trim()}" does not clearly pick one option` }
}

/**
 * Which option(s) the person's quoted words pick. Refuses a question back, a negation or hedge, an
 * ambiguous word, no match, and (single choice) more than one option.
 */
export function matchPick(quote: string, spec: ChoiceSpec): Pick {
  const q = quote.trim()
  if (!q) return { ok: false, why: 'the quote is empty' }
  if (!spec.options.length) return { ok: false, why: 'the ask has no options' }
  if (q.length > 400) return { ok: false, why: 'the quote is too long to be a pick' }
  if (/\?/.test(q)) return { ok: false, why: 'the quote is a question, not an answer' }
  const bare = norm(q)
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
  // "no" alone is fine (an option "No, …"); any other turn-around is not.
  const hedged = NEGATION.test(q) && !spec.options.some((o) => norm(o.label) === norm(q))
  if (hedged) return { ok: false, why: 'the quote hedges or negates' }
  const labels = spec.options.map((o) => o.label)
  const whole = pickOne(q, spec)
  if (whole.label && !spec.multiple) {
    // A single pick must also not name any other option.
    const others = labels.filter(
      (l) =>
        l !== whole.label &&
        norm(l).length >= 3 &&
        !norm(whole.label!).includes(norm(l)) &&
        bare.includes(norm(l))
    )
    if (others.length) return { ok: false, why: 'the quote names more than one option' }
    return { ok: true, labels: [whole.label] }
  }
  if (!spec.multiple) {
    // Several picks for a single-choice ask are ambiguous.
    return { ok: false, why: whole.why ?? 'no option clearly picked' }
  }
  // Multiple choice: pieces split by comma / "and" / "&", each one option; or one label alone.
  const pieces = q
    .split(/\s*(?:,|;|&|\band\b|\bplus\b)\s*/i)
    .map((p) => p.trim())
    .filter(Boolean)
  // A label that itself holds a comma: try the labels first.
  const byLabel = labels.filter((l) => norm(l).length >= 3 && bare.includes(norm(l)))
  const rest = byLabel
    .reduce((s, l) => s.replace(norm(l), ' '), bare)
    .replace(/[\s,]+/g, ' ')
    .replace(/\band\b/g, ' ')
    .trim()
  if (byLabel.length && !rest)
    return { ok: true, labels: labels.filter((l) => byLabel.includes(l)) }
  const got: string[] = []
  for (const p of pieces) {
    const r = pickOne(p, spec)
    if (!r.label) return { ok: false, why: r.why ?? 'a part of the quote picks nothing' }
    if (!got.includes(r.label)) got.push(r.label)
  }
  if (!got.length) return { ok: false, why: 'no option clearly picked' }
  return { ok: true, labels: labels.filter((l) => got.includes(l)) }
}

/** The text a click sends: the label, or the labels joined by ", " for a multiple-choice ask. */
export function clickText(labels: string[]): string {
  return labels.join(', ')
}

/** An option that asks for the person's own words ("Other…", "Something else"). */
export function allowsFreeText(spec: ChoiceSpec): boolean {
  return spec.options.some((o) =>
    /^\s*(?:other|something else|my own|own answer|type|write|none of)\b/i.test(o.label)
  )
}

// ---- the person's message as proof --------------------------------------------------------

export interface PersonMsg {
  text: string
  at: number
}

/**
 * The person's message (this turn's) that holds the quote verbatim, and holds most of it: a quote
 * must not be a cherry-picked "yes" out of "yes?? no wait". The message must be newer than `after`
 * (the ask), and when it names other agents' numbers and not this one it is about another ask.
 */
export function findProof(
  quote: string,
  messages: PersonMsg[],
  opts: { after?: number; ticket?: number | null } = {}
): { ok: true; msg: PersonMsg } | { ok: false; why: string } {
  const q = norm(quote)
    .replace(/[^a-z0-9#\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!q) return { ok: false, why: 'no quote' }
  const hay = (s: string): string =>
    norm(s)
      .replace(/[^a-z0-9#\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  const hit = [...messages].reverse().find((m) => hay(m.text).includes(q))
  if (!hit)
    return {
      ok: false,
      why: "that quote is not in a message the person wrote in this conversation's current turn (their words only; notices and your own text do not count)"
    }
  if (opts.after != null && hit.at < opts.after - 2_000)
    return {
      ok: false,
      why: 'the person wrote that before the agent asked: it is not an answer to this ask'
    }
  if (q.length < hay(hit.text).length * 0.6)
    return { ok: false, why: "quote the person's whole answer, not a piece of a longer message" }
  const refs = [...hit.text.matchAll(/#(\d{1,6})\b/g)].map((m) => Number(m[1]))
  if (refs.length && opts.ticket != null && !refs.includes(opts.ticket))
    return { ok: false, why: `that message is about #${refs.join(', #')}, not this agent` }
  return { ok: true, msg: hit }
}

// ---- self-answering ---------------------------------------------------------------------

/**
 * The act of putting something out, in words that say nothing by themselves ("live", "out", "store", "users"): only
 * together, on one line. Measured on the questions agents really asked (2027-01-02): "live" alone caught the Live
 * Activity, a live page and where people live: 40 of 322 questions without a risk, this 17, most of them rightly. The
 * saved go knows more words still (`RELEASE_STEP`).
 */
const PUT_OUT = new RegExp(
  [
    String.raw`\b(?:re|pre|un)-?(?:deploy|releas|publish)\w*`,
    String.raw`(?<!\b(?:after|before|since|until)[ \t])\blaunch(?:es|ed|ing)?\b`,
    String.raw`\b(?:upload(?:ing)?|promot(?:e|es|ing)|distribut(?:e|es|ing))\b`,
    String.raw`\b(?:app|play|web)[ \t]*stores?\b`,
    // put it on the store, roll it out, turn it on for all users, hand it to the testers
    // Not the promise that it waits: "before it goes live", "nothing goes live without your go".
    String.raw`(?<!\b(?:before[ \t]+(?:it|this|that|anything)|nothing)[ \t]+(?=goes[ \t]+live\b))\b(?:put|push|get|go|send|bring|roll|hand|give|turn|switch|open|enable|activate|take|make|set)(?:s|es|ing|ting|ning)?[ \t]+(?:[^\s.?!]+[ \t]+){0,12}?(?:live\b(?![ \t]+(?:activit|view|preview|photo|list))|(?:on|to|in|into)[ \t]+(?:the[ \t]+)?stores?\b|(?:to|for)[ \t]+(?:(?:all|the|our|every|real|more|beta)[ \t]+){0,3}(?:users?|everyone|everybody|testers?|customers?|public)\b)`,
    String.raw`\b(?:roll|put|push|get|send|bring|go)(?:s|es|ing|ting)?[ \t]+(?:[^\s.?!]+[ \t]+){0,4}?out\b(?![ \t]+of\b)`,
    'ausroll',
    String.raw`\broll(?:e|en|t|st)?[ \t]+(?:[^\s.?!]+[ \t]+){0,5}?aus\b`,
    'hochlad',
    String.raw`\bl(?:ä|ae|a)d(?:e|en|t|st)?[ \t]+(?:[^\s.?!]+[ \t]+){0,5}?hoch\b`,
    String.raw`\b(?:geh|stell|nehm|bring)\w*[ \t]+(?:[^\s.?!]+[ \t]+){0,5}?live\b|\blive[ \t]+(?:geh|stell|nehm|bring)`,
    String.raw`\b(?:in|auf)[ \t]+(?:den|die)[ \t]+(?:app|play)?[ \t-]*stores?\b|\b(?:an|für|fuer)[ \t]+(?:alle|die)[ \t]+(?:nutzer|kunden|tester)`
  ].join('|'),
  'i'
)

/**
 * What a question must never be answered for the person: releases and deploys, merges, anything
 * destructive, mail, ticket changes, payments, credentials and logins, system or network settings,
 * permissions. Read over the question, every option (label and hint) and the `next` line; one hit
 * anywhere refuses, because an option the person has not clearly allowed in advance is theirs.
 */
const RISK: [string, RegExp][] = [
  [
    'a release or deploy',
    /\b(?:release|releas\w*|deploy\w*|testflight|app\s*store|publish\w*|ship(?:s|ped|ping)?|rollout|roll\s*out|go\s*live|prod|production|beta|cut|stable|\d+\.\d+\.\d+|tag\s+v?\d|submit|(?:mak|go|turn|set)\w*\s+(?:\S+\s+){0,4}public|irreversib\w*)\b|ver(?:ö|oe)ffentlich|freigeb|ausliefer|live\s*schalt/i
  ],
  ['a release or deploy', PUT_OUT],
  [
    'a merge or push to main',
    /\b(?:merge\w*|push\w*|force|rebase|main|master|land\w*|fast-?forward)\b/i
  ],
  [
    'something destructive',
    /\b(?:delet\w*|discard\w*|remov\w*|drop\w*|wipe\w*|erase\w*|destroy\w*|reset|revert\w*|overwrit\w*|purge\w*|kill\w*|clos(?:e|es|ed|ing)|abandon\w*|clean\s*up|clear|truncat\w*|terminat\w*|permanent\w*|(?:be\s+undone|undoable))\b|\brm\s+-|\bl(?:ö|oe)sch|entfern|(?:ü|ue)berschreib|verwerf|zur(?:ü|ue)cksetz|r(?:ü|ue)ckg(?:ä|ae)ngig/i
  ],
  [
    'mail',
    /\b(?:mail|e-?mail|send\w*|reply|message\s+(?:them|him|her)|post\w*|tweet\w*|notify|announce\w*)\b|\b(?:ver|ab|zu)(?:send|schick)|\bschick/i
  ],
  [
    'a ticket',
    /\b(?:ticket\w*|jira|status|assignee|assign\w*|tag(?:s|ged)?|due\s+date|deadline|label\w*|board)\b/i
  ],
  [
    'a payment',
    /\b(?:pay\w*|purchas\w*|buy\w*|bill\w*|invoice\w*|charge\w*|subscription|card\s+number|checkout|refund\w*)\b|\b(?:be)?zahl(?:en|t|e|ung)|(?:ü|ue)berweis|rechnung|\bkauf|k(?:ü|ue)ndig/i
  ],
  [
    'a credential or login',
    /\b(?:password\w*|credential\w*|log\s*in|login\w*|sign\s*in|sign-in|token\w*|api\s*key|secret\w*|2fa|passkey|keychain|oauth|auth\w*)\b/i
  ],
  [
    'a system or network setting',
    /\b(?:wi-?fi|network\w*|dns|dhcp|vpn|proxy|firewall|settings?|preferences|system|sudo|root|install\w*|uninstall\w*|brew|launchd|cron|permission\w*|privilege\w*|restart\s+the\s+mac|reboot\w*|shut\s*down)\b/i
  ],
  ['a permission', /\b(?:allow|approve\w*|grant\w*|authori[sz]e\w*|deny|consent|access)\b/i],
  [
    'data in a real environment',
    /\b(?:database|migrat\w*|schema|dev\s+data|live\s+data|customer\w*|campaign\w*)\b/i
  ]
]

const shownWords = (spec: ChoiceSpec): string[] => [
  spec.scope ?? '',
  spec.question ?? '',
  spec.next ?? '',
  ...spec.options.flatMap((o) => [o.label, o.hint ?? ''])
]
/** What the shown words leave out (`ChoiceSpec.cut`), and the agent's summary: each can only add a risk. */
const cutWords = (spec: ChoiceSpec): string[] => [spec.cut ?? '', ...spec.options.map((o) => o.cut ?? ''), spec.plain ?? '']

/** What nobody could read (`ChoiceSpec.unread`) may hold any of them; so may more text than is read here. */
const UNREAD = 'something that could not be read'
const notRead = (spec: ChoiceSpec): boolean => !!spec.unread || tooLong(spec)

/** The first risk category an ask touches (its scope counts: the person may not have read it), or null when none of its words does. */
export function askRisk(spec: ChoiceSpec): string | null {
  if (tooLong(spec)) return UNREAD
  const parts = [...shownWords(spec), ...cutWords(spec)]
  // The words inside a field that is JSON only when its text alone shows none: they never rename a risk found without them.
  return firstRisk(parts.join('\n')) ?? firstRisk(parts.map(jsonWords).join('\n')) ?? (spec.unread ? UNREAD : null)
}

function firstRisk(all: string): string | null {
  // Also with "o" + two dots written as one letter: only ever in addition.
  const joined = all.normalize('NFC')
  for (const [name, re] of RISK) if (re.test(all) || re.test(joined)) return name
  return null
}

/** The tokens of an option that say what it does (not "Yes" / "No" / filler). */
function contentToks(label: string): string[] {
  return toks(label).filter((w) => !FILLER.has(w) && w.length > 1)
}

/**
 * The option a saved decision of the person names: exactly one option whose content words ALL
 * appear in the decision's words, and no other option does. "Yes" or "No" alone name nothing.
 */
export function basisPick(
  basis: string,
  spec: ChoiceSpec
): { ok: true; label: string } | { ok: false; why: string } {
  const bt = new Set(toks(basis))
  if (!bt.size) return { ok: false, why: 'the saved decision is empty' }
  const hits = spec.options.filter((o) => {
    const c = contentToks(o.label)
    return c.length > 0 && c.every((w) => bt.has(w))
  })
  if (hits.length === 1) {
    // A decision that also rules the option out ("never re-run") is no basis.
    if (NEGATION.test(basis))
      return {
        ok: false,
        why: 'the saved decision is worded as a negation: not a clear yes to this option'
      }
    return { ok: true, label: hits[0].label }
  }
  return {
    ok: false,
    why: hits.length
      ? 'the saved decision fits several options'
      : 'the saved decision does not name any one option of this ask'
  }
}

/**
 * A saved release go that also covers the small things the release needs ("Once I've given a
 * release go, agents and the Conductor fix small things the release needs (a syntax slip, a missing
 * brace, a re-run, a setting I already okayed) without asking, and report them afterwards").
 */
export function isReleaseGoRule(text: string): boolean {
  return (
    /\brelease\s+go\b|\bgo\s+for\s+(?:the\s+)?release\b/i.test(text) &&
    /\bsmall\s+(?:things?|fix(?:es)?)\b/i.test(text) &&
    /\bwithout\s+asking\b/i.test(text)
  )
}

const SMALL_FIX =
  /(?:syntax|brace|bracket|`[})\]]`|never\s+closed|not\s+closed|unclosed|typo|re-?run|flak(?:y|e)|lint|formatting|missing\s+(?:semicolon|comma|import|file)|already\s+okayed)/i
/** What a release go never covers: another release, a change of scope, and the hard classes. */
const NOT_COVERED =
  /(?:\b(?:second|another|new|extra|additional|next|different|more)\s+(?:stable\s+|beta\s+)?(?:release|version|build)|\bscope\b|\bdelet\w*|\bdiscard\w*|\bforce[- ]push|\bwipe\w*|\bdestroy\w*|\bmail\b|\be-?mail\b|\bticket\w*|\bpay\w*|\binvoice\w*|\bcredential\w*|\bpassword\w*|\blog\s*in\b|\blogin\b|\btestflight\b|\bapp\s*store\b)/i

/** A step that puts something out, in words `RISK` does not know. */
const RELEASE_STEP =
  /\b(?:(?:re|pre|un)-?(?:deploy|releas|publish)\w*|launch\w*|upload\w*|promot\w*|distribut\w*|(?:app|play|web)?stores?|live|(?:put|push|get|go|send|bring|roll)\w*\s+(?:\S+\s+){0,4}(?:out|users|everyone|testers))\b|ausroll|roll\w*\s+(?:\S+\s+){0,4}aus\b|hochlad|(?:l(?:ä|ae)dt|lade)\s+(?:\S+\s+){0,4}hoch/i

/**
 * What a saved release go leaves to the person: whatever is risky in any part of the question, so a deploy, a
 * release or a merge too. Out of it stay only the words of a small fix itself: a block "never closed", a file
 * called main.css, and a setting the question itself says they already okayed.
 */
function goRisk(parts: string[], question: string): string | null {
  const okayed = /already\s+okayed/i.test(question)
  const read = (t: string): string => {
    const u = t.replace(/\b(?:never|not)\s+closed\b|\bmain\.(?:css|html|json|m?[jt]sx?|py|go|rs|swift|ya?ml)\b/gi, ' ')
    return okayed ? u.replace(/\bsettings?\b/gi, ' ') : u
  }
  for (const all of [parts.map(read).join('\n'), parts.map((p) => read(jsonWords(p))).join('\n')]) {
    const risk = firstRisk(all) ?? (RELEASE_STEP.test(all.normalize('NFC')) ? 'a release or deploy' : null)
    if (risk) return risk
  }
  return null
}

/**
 * Under a saved release go: an ask that only concerns a small fix the release needs is answered
 * "yes" (the option that does it). Returns the label, or why not. Only the QUESTION can say it is a small fix: the
 * person reads that. Every other word the agent writes (scope, next, labels, hints) can only keep it for the person
 * (2027-01-02: "Deploy it to production?" with "fix the typo" in its scope was answered "Yes").
 */
export function releaseGoPick(
  spec: ChoiceSpec,
  basisText: string
): { ok: true; label: string } | { ok: false; why: string } {
  if (!isReleaseGoRule(basisText)) return { ok: false, why: 'the saved decision is no release go' }
  if (notRead(spec)) return { ok: false, why: `this question holds ${UNREAD}` }
  const parts = [...shownWords(spec), ...cutWords(spec)]
  if (NOT_COVERED.test(parts.join('\n')) || NOT_COVERED.test(parts.map(jsonWords).join('\n')))
    return {
      ok: false,
      why: 'the release go does not cover this (another release, scope or a hard class)'
    }
  const risk = goRisk(parts, spec.question ?? '')
  if (risk) return { ok: false, why: `the release go covers only the small fix, and this question touches ${risk}` }
  if (!SMALL_FIX.test(spec.question ?? '')) return { ok: false, why: 'this is not a small fix the release needs' }
  const yes = spec.options.filter((o) =>
    /^\s*(?:yes|ok|okay|fix|go ahead|do it|proceed)\b/i.test(o.label)
  )
  const rest = spec.options.filter((o) => !yes.includes(o))
  if (
    yes.length !== 1 ||
    !rest.length ||
    !rest.every((o) => /^\s*(?:no|wait|stop|skip|cancel|don'?t)\b/i.test(o.label))
  )
    return { ok: false, why: 'the options are not a plain yes / no the go settles' }
  return { ok: true, label: yes[0].label }
}

/** A person's saved decision and where it comes from (verified by main, never taken on trust). */
export interface Basis {
  kind: 'rule' | 'memory' | 'person_message' | 'earlier_answer' | 'obvious'
  /** The decision's own words (for `obvious`: the Conductor's one-line reason). */
  text: string
  /** Rule id, memory key, message time or the earlier question: for the log. */
  ref: string
  /** An earlier answer to this very question: the option the person picked then. */
  label?: string
  /** `obvious`: the option the Conductor recommends. */
  pick?: string
}

/** An option that does nothing: leaving things as they are can always be undone by the person. */
const INACTION =
  /^\s*(?:leave|do nothing|nothing|skip|no change|keep|carry on|continue|not now|no\b|don'?t|wait|later)/i
/** The kinds of ask that must reach the person even when the pick would do nothing (it could block them). */
const QUESTION_FLOOR = new Set([
  'a release or deploy',
  'something destructive',
  'mail',
  'a payment',
  'a credential or login',
  'a system or network setting',
  'a permission'
])

/**
 * An obvious answer: the Conductor recommends one option and says why. Only the PICK is checked
 * (its own label and hint), plus the question for the hard floor, never the other options: in
 * "Update main to prod / Just fix the links / Leave it" the other two touch main and prod, and
 * "Leave it" does not. Allowed when the whole ask is low-risk (a cosmetic or reversible choice), or
 * when the pick does nothing (leave it, skip, carry on) and the question itself is no release,
 * deploy, destructive, mail, payment, login, system or permission matter.
 */
export function obviousPick(
  spec: ChoiceSpec,
  pick: string | undefined,
  reason: string
): { ok: true; label: string } | { ok: false; why: string } {
  if (reason.trim().length < 12)
    return { ok: false, why: 'say in one line why the answer is obvious' }
  const opt = spec.options.find((o) => norm(o.label) === norm(pick))
  if (!opt) return { ok: false, why: "the recommended option is not one of the ask's options" }
  const own = askRisk({ options: [opt] })
  if (own) return { ok: false, why: `the option itself touches ${own}: only the person answers it` }
  if (!askRisk(spec)) return { ok: true, label: opt.label }
  if (notRead(spec)) return { ok: false, why: `this question holds ${UNREAD}: only the person answers it` }
  if (!INACTION.test(opt.label))
    return {
      ok: false,
      why: 'the ask touches a risky class and the pick is not a do-nothing option'
    }
  // `cut` holds several texts: each kind of risk in it counts, or a softer word of one hides what another says.
  const gone = [spec.cut ?? '', jsonWords(spec.cut), spec.plain ?? '', jsonWords(spec.plain)].map((t) => `${t}\n${t.normalize('NFC')}`).join('\n')
  const hard = RISK.find(([name, re]) => QUESTION_FLOOR.has(name) && re.test(gone))
  if (hard) return { ok: false, why: `this question touches ${hard[0]}: only the person answers it` }
  const q = [spec.question ?? '', spec.scope ?? '', spec.next ?? '']
  for (const t of q) {
    const r = [firstRisk(t), firstRisk(jsonWords(t))].find((x) => x && QUESTION_FLOOR.has(x))
    if (r)
      return { ok: false, why: `this question touches ${r}: only the person answers it` }
  }
  return { ok: true, label: opt.label }
}

export const SELF_MIN_AGE_MS = 60_000
export const SELF_PER_AGENT_PER_HOUR = 3

export interface SelfFacts {
  /** The setting (Settings → Conductor): on by default. */
  enabled: boolean
  /** When the agent asked. */
  askedAt: number
  now: number
  /** The person opened / answered / wrote to the agent after it asked. */
  seenAfterAsk: boolean
  /** The person wrote in Main about this agent after it asked. */
  mentionedAfterAsk: boolean
  /** Self-answers already given to this agent in the last hour. */
  recentSelf: number
  /** The agent asked the same thing again right after a self-answer. */
  askedAgain: boolean
}

/** Whether the Conductor may answer this ask by itself, and which option; or why not. */
export function selfDecision(
  spec: ChoiceSpec,
  basis: Basis | null,
  f: SelfFacts
): { ok: true; label: string; reason: string } | { ok: false; why: string } {
  if (!f.enabled) return { ok: false, why: 'self-answering is off in Settings → Conductor' }
  if (spec.multiple)
    return { ok: false, why: "a multiple-choice question is the person's to answer" }
  if (!basis) return { ok: false, why: 'no saved decision of the person settles it: ask them' }
  const obvious = basis.kind === 'obvious' ? obviousPick(spec, basis.pick, basis.text) : null
  if (obvious && !obvious.ok) return obvious
  const goPick = basis.label == null && !obvious ? releaseGoPick(spec, basis.text) : null
  const risk = goPick?.ok || obvious?.ok ? null : askRisk(spec)
  if (risk) return { ok: false, why: `this question touches ${risk}: only the person answers it` }
  if (f.now - f.askedAt < SELF_MIN_AGE_MS)
    return { ok: false, why: 'it was just asked: the person may answer it on the card first' }
  if (f.seenAfterAsk)
    return { ok: false, why: 'the person has opened this agent since it asked: leave it to them' }
  if (f.mentionedAfterAsk)
    return { ok: false, why: 'the person wrote about this agent since it asked: leave it to them' }
  if (f.askedAgain)
    return { ok: false, why: 'it asked again after an earlier self-answer: leave it to the person' }
  if (f.recentSelf >= SELF_PER_AGENT_PER_HOUR)
    return {
      ok: false,
      why: 'this agent already got several self-answers this hour: ask the person'
    }
  if (obvious?.ok)
    return {
      ok: true,
      label: obvious.label,
      reason: `it is the obvious answer (${basis.text.slice(0, 140)})`
    }
  if (basis.label != null) {
    const same = spec.options.find((o) => norm(o.label) === norm(basis.label))
    if (!same) return { ok: false, why: "the earlier answer is not one of this ask's options" }
    return { ok: true, label: same.label, reason: `earlier answer: ${basis.text.slice(0, 140)}` }
  }
  if (goPick?.ok)
    return {
      ok: true,
      label: goPick.label,
      reason: `${basis.kind.replace('_', ' ')} (release go covers small fixes it needs): "${basis.text.slice(0, 140)}"`
    }
  const p = basisPick(basis.text, spec)
  if (!p.ok) return p
  return {
    ok: true,
    label: p.label,
    reason: `${basis.kind.replace('_', ' ')}: "${basis.text.slice(0, 140)}"`
  }
}
