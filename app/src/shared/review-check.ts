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

/** The one entry of a failed review that lists nothing: what the checker has to answer for. */
export const wholeFinding = (report: string): Finding => ({
  n: 1,
  level: 'major',
  text: `The review failed this work without listing findings. Its report:\n${report.trim().slice(0, 4000) || '(not kept)'}`
})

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
  /** Failed without a list of findings: `findings` holds one entry of ours, answered by one check of all of the work. */
  whole?: true
  /** The author's commit that was on main with everything settled: that far it owes nothing, whatever main does next. */
  authorLanded?: string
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
    resolved: answered > 0 && (severe ? openSevere === 0 : open.length === 0),
    settled: answered > 0 && open.length === 0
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
  if (c.whole) return `The review listed no findings · ${t.settled ? 'the whole work' : 'still open,'} checked by ${by.join(' and ')}${t.settled ? ` at ${latestChecks(c).get(1)!.revision.slice(0, 8)}` : ''}`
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

/** The same code whatever its indentation and line breaks. */
export const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim()

/** A check of a whole work has no finding to point at: its evidence says in full what was run. */
export const WHOLE_REASON = 200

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
    }),
    ...(c.whole && !checkTotals(c).settled
      ? [
          `It can be settled with ONE check of the whole work: read all of it and run what the report says was missing, then record finding 1 as not_a_problem with the revision, a file of this work, a quote of its code, and as evidence (at least ${WHOLE_REASON} characters) what you ran and what it showed. Anything wrong, or not possible to check: record it as open. Not by the author, nor by anybody who changed these files.`
        ]
      : [])
  ].join('\n')
}
