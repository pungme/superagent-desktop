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
  /** Every fix was on main when last looked at. */
  onMain: boolean
}

const FINDING = /^[\s>*_`]*(?:[-•]|\d+[.)])?[\s*_`]*\[(blocker|major|minor)\][\s*_`]*(.*)$/i

/** The tagged findings after the last VERDICT line, in order. None when the review listed none that way. */
export function parseFindings(report: string): Finding[] {
  const at = [...report.matchAll(/^[\s>*_`#-]*VERDICT\s*:/gim)].pop()?.index ?? 0
  const out: Finding[] = []
  for (const line of report.slice(at).split('\n')) {
    const m = FINDING.exec(line)
    if (m) out.push({ n: out.length + 1, level: m[1].toLowerCase() as FindingLevel, text: m[2].trim() })
  }
  return out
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
