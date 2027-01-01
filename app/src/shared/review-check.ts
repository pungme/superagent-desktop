/**
 * What became of a failed review's findings (2026-12-26, "then the agent should be able to change it no?":
 * old "problems found" cards stayed red after somebody had checked that the problems were gone). The
 * reviewer's verdict is never touched: a check is kept beside it, finding by finding, with the commit that
 * fixed it, the revision that was looked at and who looked. Pure; main/review-check.ts asks git and stores.
 */

export type FindingLevel = 'blocker' | 'major' | 'minor'
export interface Finding {
  /** 1, 2, 3…: its place in the review's own list. */
  n: number
  level: FindingLevel
  text: string
}

export const CHECK_RESULTS = ['fixed', 'not_a_problem', 'open'] as const
export type CheckResult = (typeof CHECK_RESULTS)[number]

export interface FindingCheck {
  n: number
  result: CheckResult
  /** Full hash of the commit that fixed it. */
  fixedIn?: string
  file?: string
  quote?: string
  /** The fix took the quoted line out (else it put it in). */
  gone?: boolean
  /** How the quote was compared (`Reading`); left out: with line breaks and indentation ignored. */
  reading?: Reading
  /** The repository it is in, by its folder's name: only in a project that is a folder of several. */
  repo?: string
  evidence: string
  /** Full hash of the revision the checker looked at. */
  revision: string
  /** Who looked: "#283", or "the Conductor". */
  by: string
  at: number
}

/** Kept per failed verdict; a new verdict of the same reviewer starts a new one. */
export interface ReviewCheck {
  verdictAt: number | null
  /** The revision the reviewer looked at, when known. */
  reviewed: string | null
  findings: Finding[]
  /** Every check ever recorded, oldest first; the last one of a finding counts. */
  checks: FindingCheck[]
  /** Every fix has reached main. */
  onMain: boolean
  /** The reviewed work itself is on main: only then may a settled review go away. */
  workOnMain: boolean
  /** What was checked is all the author has now, fixes included: only then is its card cleared. */
  authorHas: boolean
  /** The author's commit that was on main with everything settled: that far it owes nothing, whatever main does next. */
  authorLanded?: string
  /** Several repositories: the version that was reviewed in each one a check was recorded for. `reviewed` is null then. */
  reviewedIn?: Record<string, string>
  /** Only minor points were found, and one run is missing: checking the points off settles nothing, only a new review does. */
  runMissing?: true
}

const LEVELS = ['blocker', 'major', 'minor'] as const
const START = String.raw`^[\s>*_\`#|-]*(?:[•–]\s*)?(?:(?:finding|issue|problem|f)?\s*#?\d+\s*[.):-]*)?[\s*_\`:-]*`
/** "[major]", "[blocker, security]", "(Blocker)" in front of the text. */
const TAGGED = new RegExp(START + String.raw`[[(]([^\])]*\b(?:blocker|major|minor)\b[^\])]*)[\])][\s*_\`:–—-]*(.*)$`, 'i')
/** "**Blocker** a.ts:1 …", "Major: …", "### Minor – …". */
const LABELLED = new RegExp(START + String.raw`(blocker|major|minor)(?:\s+(?:finding|issue|problem|bug))?(?:\s*(?:\*\*|__|\`)[\s:–—-]*|\s*[:–—]\s*[*_]*\s*|\s+-\s+)(\S.*)$`, 'i')
const NUMBERS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }

/**
 * Every tagged finding of the report, also above its VERDICT line, in order. `unread` holds the lines that
 * name a blocker or a major, or carry any tag, and are not among them: with any of those the list cannot be trusted, and a
 * "resolved" made from it could hide the worst one.
 */
export function readFindings(report: string): { findings: Finding[]; unread: string[] } {
  const findings: Finding[] = []
  const rest: string[] = []
  for (const line of report.split('\n')) {
    const m = TAGGED.exec(line) ?? LABELLED.exec(line)
    const text = m?.[2].trim()
    if (m && text) findings.push({ n: findings.length + 1, level: LEVELS.find((l) => m[1].toLowerCase().includes(l))!, text })
    else rest.push(line)
  }
  const count = (l: string): number => findings.filter((f) => f.level === l).length
  const unread = rest.filter((line) => {
    // "found no blocker or major" names none.
    const said = line.replace(/\b(?:no|zero|0|without(?: any)?)\s+(?:(?:new|other|more|further|open)\s+)?(?:blockers?|majors?)(?:\s*(?:,|\/|or|nor|and)\s*(?:(?:no|other)\s+)?(?:blockers?|majors?))*\b/gi, '')
    // A tag inside a line, or a heading with its findings below it untagged.
    if (/\[[^\]]*\b(?:blocker|major|minor)\b[^\]]*\]/i.test(said) || /^[\s>*_`#-]*(?:blocker|major)s?(?:\s+(?:findings?|issues?|problems?))?[\s*_`:]*$/i.test(said)) return true
    // Prose ("fails on one major problem"): fine when the list has as many of them.
    for (const m of said.matchAll(/(?:\b(two|three|four|five|six|seven|eight|nine|ten|\d+)\s+(?:\w+\s+){0,2}?)?\b(blocker|major)s?\b/gi))
      if (count(m[2].toLowerCase()) < Math.max(1, NUMBERS[m[1]?.toLowerCase()] ?? (Number(m[1]) || 1))) return true
    return false
  })
  return { findings, unread: unread.map((l) => l.trim()) }
}

/** "NOT VERIFIED: …", also as a heading of its own with the words below it. */
const NOT_VERIFIED = /^[\s>#*_`•–|-]*(?:not verified|unverified|could not (?:be )?verif(?:y|ied))[\s*_`]*(?::(.*))?$/i
const NEXT_PART = /^[\s>#*_`-]*(?:verdict|summary|findings)\b/i
const bare = (l: string): string => l.replace(/[*_`]+/g, '').replace(/^[\s>#•–|-]+/, '').trim()
/** After "none" and a stop: only words that say it was all looked at. Anything else might be an exception. */
const ALL_CHECKED = /^(?:(?:all|everything|every|each|of|it|the|them|criterion|criteria|point|points|was|were|is|are|i|have|has|been|checked|verified|tested)[\s.,;:)]*)*$/i

/** Each NOT VERIFIED statement of a report, in order: `none`, `unclear` ("none, except…", nothing behind the label), or its words. */
type Stated = { is: 'none' | 'unclear' } | { is: 'open'; words: string }
function statedUnverified(report: string): Stated[] {
  const lines = report.split('\n')
  return lines.flatMap((l, n): Stated[] => {
    const m = NOT_VERIFIED.exec(l)
    if (!m) return []
    let next = n + 1
    while (next < lines.length && !lines[next].trim()) next++
    const below = next < lines.length && !NEXT_PART.test(lines[next]) ? bare(lines[next]) : ''
    const said = bare(m[1] ?? '') || below
    if (!said) return [{ is: 'unclear' as const }]
    const none = /^(?:none|nothing|n\/a|-+)(?:\s*$|\s*[.,;:(–—-]+\s*(.*)$)/i.exec(said)
    // "nothing left unchecked", "none that matters": no gap to show, and no plain none either.
    if (!none && /^(?:none|nothing)\b(?! of\b)/i.test(said)) return [{ is: 'unclear' as const }]
    if (!none) return [{ is: 'open' as const, words: said.length > 220 ? `${said.slice(0, 217).trimEnd()}…` : said }]
    return [{ is: ALL_CHECKED.test(none[1] ?? '') ? ('none' as const) : ('unclear' as const) }]
  })
}

/** What a review says it could not check ("NOT VERIFIED: saving on the live server"), in its own words; undefined when nothing. */
export function unverifiedIn(report: string): string | undefined {
  const last = statedUnverified(report).at(-1)
  return last?.is === 'open' ? last.words : undefined
}

/** Kept as the words of a pass that never said it checked everything, also when asked. */
export const UNSAID = 'It did not say that everything was checked.'
/**
 * What a pass leaves open. It settles a card only with a readable "NOT VERIFIED: none" and no blocker or major, read
 * from the whole reply (#708, round 4: a real report said "Unverified: …" above its verdict and cleared a card).
 * `unclear`: the reviewer is asked once. `severe`: it lists one below its verdict, so it is a fail whatever it calls itself.
 */
export function passLeaves(reply: string): { severe?: true; unverified?: string; unclear?: true } | null {
  const at = [...reply.matchAll(/^[\s>*_`#-]*VERDICT\s*:/gim)].at(-1)?.index ?? 0
  const severe = (t: string): boolean => readFindings(t).findings.some((f) => f.level !== 'minor')
  if (severe(reply.slice(at))) return { severe: true }
  const stated = statedUnverified(reply)
  const open = stated.findLast((x) => x.is === 'open')
  if (open?.is === 'open') return { unverified: open.words }
  return !stated.length || stated.some((x) => x.is === 'unclear') || severe(reply.slice(0, at)) ? { unclear: true } : null
}

/** A word that says something is wrong with the work. Failing itself is not one: a review "fails" for a missing run too. */
const TROUBLE = String.raw`(?:bugs?|defects?|problems?|issues?|regressions?|errors?|blockers?|majors?|findings?)`
const NONE_OF = new RegExp(
  String.raw`\b(?:no|zero|0|without(?: any)?|not (?:a|any)|nor)\s+(?:(?:supported|new|other|more|real|further|open|known|confirmed|actual|remaining|product|code|functional|visible|single|severe|serious|or|nor|and|any|${TROUBLE})[\s,/]+)*${TROUBLE}\b`,
  'gi'
)
/** "It fails only because the iPhone tests could not be checked": the review's own fail, not the work's. */
const FAILS_FOR_THAT = /\b(?:it|this|(?:the|this) (?:review|verdict))(?: is a)? fails? (?:only|solely|just) (?:because|for|since)\b/gi
/** A test's own error is not one of the work. */
const MADE_UP = /\b(?:synthetic|simulated|mock(?:ed)?|fake|made-up|injected)\s+(?:errors?|failures?|crash\w*|bugs?)\b/gi
const SAYS_TROUBLE = new RegExp(
  String.raw`\b(?:${TROUBLE}|broken|breaks?|crash\w*|los(?:es?|t|ing)|wrong\w*|incorrect\w*|contradict\w*|violat\w*|jumps?|freez\w*|hangs?|leaks?|fail(?:s|ed|ing|ures?)?|(?:does|do|did|is|are|was|were)(?:n't| not) (?:work|save|show|appear|open|load|start|fixed|correct|right|implemented|done))\b`,
  'i'
)
const saysTrouble = (t: string): boolean => SAYS_TROUBLE.test(t.replace(NONE_OF, ' ').replace(FAILS_FOR_THAT, ' ').replace(MADE_UP, ' '))

const NOT_TESTED_VERDICT = /^not[ -]tested\b/i
/** What its last VERDICT line says, in its own words. */
const verdictWord = (report: string): string =>
  [...report.matchAll(/^[\s>*_`#-]*VERDICT\s*:[\s*_`]*([^\n]*)/gim)].at(-1)?.[1] ?? ''
/** The SUMMARY line, up to the next part. */
const summaryIn = (report: string): string => {
  const lines = report.split('\n')
  const n = lines.findLastIndex((l) => /^[\s>#*_`-]*summary[\s*_`]*:/i.test(l))
  if (n < 0) return ''
  const end = lines.findIndex((l, i) => i > n && (NEXT_PART.test(l) || NOT_VERIFIED.test(l)))
  return bare([lines[n].replace(/^[^:]*:/, ''), ...lines.slice(n + 1, end < 0 ? undefined : end)].join(' '))
}

/** The run in two or three words: what the reviewer put before a colon or a dash, else the device it names. */
export function runName(words: string): string | undefined {
  const own = /^([A-Za-z][\w /+-]{2,30}?\b(?:run|runs|test|tests|check))\s*(?::|\s[–—-]\s)/.exec(words)?.[1]
  if (own) return own.trim()
  if (/\b(?:iphones?|ipads?|ios|(?:phone |ios )?simulators?)\b/i.test(words)) return 'iPhone run'
  return /\bandroid\b|\bemulators?\b/i.test(words) ? 'Android run' : undefined
}

/** The same for the gap a pass left, which names no problem by itself. */
export const untestedGap = (words: string): { untested?: string } => (words === UNSAID || saysTrouble(words) ? {} : { untested: words })

/**
 * A review that found nothing wrong and could not do one part of its job ("how do we fix this", 2026-12-31: three
 * cards said "problems found" because the iPhone simulator was busy). `words`: what is missing, as written; `run`:
 * the same in two or three words, when it is a run on a device or named so. Null for everything else, and whenever
 * the words leave any doubt: a finding, a problem named outside the list, a summary that says something is wrong.
 * It settles nothing: such a card holds its work back exactly like a failed one.
 */
export function untestedIn(report: string): { words: string; run?: string } | null {
  const said = NOT_TESTED_VERDICT.test(verdictWord(report))
  const summary = summaryIn(report)
  const words = unverifiedIn(report) ?? (said ? summary : undefined)
  if (!words) return null
  const { findings, unread } = readFindings(report)
  // Minor points beside a missing run fail nothing; without the verdict of its own nobody can tell which it was.
  if (unread.length || findings.some((f) => f.level !== 'minor') || (findings.length && !said)) return null
  // "FINDINGS: none" has to stand there: nothing said about findings is not the same.
  if (!said && !(/^[\s>#*_`-]*findings[\s*_`]*:?/im.test(report) && listsNothing(report))) return null
  if (saysTrouble(summary) || saysTrouble(words)) return null
  const run = runName(words)
  return { words, ...(run ? { run } : {}) }
}

/** It failed the work and names no finding at all: nothing can be checked off, only another review can tell. */
export function listsNothing(report: string): boolean {
  const { findings, unread } = readFindings(report)
  if (findings.length || unread.length) return false
  // Findings without a level ("1. a.txt:2 …", "[P1] …") are findings too.
  const lines = report.split('\n')
  const n = lines.findLastIndex((l) => /^[\s>#*_`-]*findings[\s*_`]*(?::|$)/i.test(l))
  if (n < 0) return true
  const first = [lines[n].replace(/^[^:]*:?/, ''), ...lines.slice(n + 1)].map(bare).find(Boolean)
  return !first || /^(?:none(?! of)|nothing|n\/a|no (?:\w+ )?(?:findings?|defects?|problems?|issues?)|-+)(?!\w)/i.test(first)
}

/** The check that counts for each finding. */
export function latestChecks(c: Pick<ReviewCheck, 'checks'>): Map<number, FindingCheck> {
  return new Map(c.checks.map((x) => [x.n, x]))
}

export interface CheckTotals {
  total: number
  fixed: FindingCheck[]
  dismissed: number
  /** Blockers and majors nobody has shown to be gone. */
  openSevere: number
  openMinor: number
  /** Nothing that failed the review is left: no blocker or major. Minor points may still be open. */
  resolved: boolean
  /** Every finding has an answer: only then may a card say "problems resolved". */
  settled: boolean
}

export function checkTotals(c: ReviewCheck): CheckTotals {
  const last = latestChecks(c)
  const open = c.findings.filter((f) => (last.get(f.n)?.result ?? 'open') === 'open')
  const severe = c.findings.some((f) => f.level !== 'minor')
  const openSevere = open.filter((f) => f.level !== 'minor').length
  const answered = c.findings.length - open.length
  return {
    total: c.findings.length,
    fixed: c.findings.flatMap((f) => (last.get(f.n)?.result === 'fixed' ? [last.get(f.n)!] : [])),
    dismissed: c.findings.filter((f) => last.get(f.n)?.result === 'not_a_problem').length,
    openSevere,
    openMinor: open.length - openSevere,
    // A fail that lists only minor points: all of them have to be settled.
    // With a run still missing nothing is, whatever is checked off.
    resolved: !c.runMissing && answered > 0 && (severe ? openSevere === 0 : open.length === 0),
    settled: !c.runMissing && answered > 0 && open.length === 0
  }
}

/**
 * The card's own line, what is open first: "1 of 2 still open · 1 fixed in 75f2779f · checked by #283", or
 * "2 of 2 fixed in 75f2779f, not on main yet · checked by #283".
 */
export function checkLine(c: ReviewCheck): string | undefined {
  if (!c.checks.length) return undefined
  const t = checkTotals(c)
  const shas = [...new Set(t.fixed.map((f) => f.fixedIn!.slice(0, 8)))]
  const by = [...new Set([...latestChecks(c).values()].map((x) => x.by))]
  return [
    t.openSevere ? `${t.openSevere} of ${t.total} still open` : '',
    t.fixed.length
      ? `${t.openSevere ? `${t.fixed.length} fixed` : t.total === 1 ? 'fixed' : `${t.fixed.length} of ${t.total} fixed`} in ${shas.length > 2 ? `${shas.length} commits` : shas.join(' and ')}${c.onMain ? '' : ', not on main yet'}`
      : '',
    t.dismissed ? `${t.dismissed} not a problem` : '',
    // With only minor points left the label itself says how many.
    t.openMinor && !t.resolved ? `${t.openMinor} minor still open` : '',
    `checked by ${by.join(' and ')}`
  ]
    .filter(Boolean)
    .join(' · ')
    .replace(/^fixed/, 'Fixed')
}

/** What a review that lacks a run found: its minor points and where they stand, else no problem. */
export function besideMissingRun(report: string, check?: ReviewCheck | null): string {
  if (check?.checks.length) return checkLine(check)!
  const n = readFindings(report).findings.length
  return n ? `${n} minor point${n === 1 ? '' : 's'} open` : 'No problem found'
}

/** The same code whatever its indentation and line breaks. */
export const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim()

/**
 * How a quote is looked for in a file. Ignoring line breaks is right for code that was only laid out anew, and blind
 * to a fix that IS a line break: code a `//` comment had swallowed, back on a line of its own (2026-12-31, a fixed
 * point refused three times). So when a commit makes no difference to a quote that way, its line breaks count
 * (`breaks`), and then it has to be whole lines (`lines`).
 */
export const READINGS = [undefined, 'breaks', 'lines'] as const
export type Reading = 'breaks' | 'lines'
export function quoteIn(text: string, quote: string, reading?: Reading): boolean {
  if (!reading) return squeeze(text).includes(squeeze(quote))
  const byLine = (s: string): string => s.trim().split(/\r?\n/).map(squeeze).join('\n')
  return reading === 'breaks' ? byLine(text).includes(byLine(quote)) : `\n${byLine(text)}\n`.includes(`\n${byLine(quote)}\n`)
}

/** The findings with what is recorded about each, for the agent that checks them. */
export function describeCheck(name: string, c: ReviewCheck): string {
  const last = latestChecks(c)
  return [
    `${name} found ${c.findings.length} problem${c.findings.length === 1 ? '' : 's'}${c.reviewed ? ` in ${c.reviewed.slice(0, 8)}` : ''}:`,
    ...c.findings.map((f) => {
      const x = last.get(f.n)
      const now = !x
        ? 'not checked'
        : `${x.result.replace(/_/g, ' ')}${x.fixedIn ? ` in ${x.fixedIn.slice(0, 8)}` : ''}, by ${x.by} at ${x.revision.slice(0, 8)}: ${x.evidence}`
      return `${f.n}. [${f.level}] ${f.text}\n   ${now}`
    })
  ].join('\n')
}
