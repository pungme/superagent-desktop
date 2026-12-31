/**
 * How a finished reviewer reads on every card (2026-12-23, "What do u mean done but verdict fail"): the
 * review is finished, and what it FOUND is said apart from that. "Reviewed · problems found" in the
 * review chip's red, "Reviewed · passed" and "Reviewed · passed with notes" in Done's green.
 *
 * The state stays `done` and the store keeps "verdict: fail" (grouping, auto-close and tidy read the
 * state; an older app reads the row as before). The words that leave main are `reviewWhy`: a phone app
 * that only knows "Done · <reason>" then says "Done · review found problems", which is true and plain.
 */
import type { ReviewVerdict } from './conductor-review'

/** `unclear`: a reviewer that is finished, with no verdict kept. */
export type ReviewOutcome = ReviewVerdict | 'unclear'

/**
 * A failed review whose place a later one took (2026-12-25, "it all says problem found"): its findings
 * are no longer the open question, the later review's verdict is. It does not say they were fixed.
 */
const REPLACED = /^replaced by a newer review(?: \(.+\))?$/i
export const replacedWhy = (by: string): string => `replaced by a newer review (${by})`
export const isReplaced = (why: string | undefined | null): boolean => REPLACED.test((why ?? '').trim())

/** Its blockers and majors are gone, but minor points are still open: the card says how many, never "resolved". */
export const minorOpenWhy = (n: number): string => `review has ${n} minor point${n === 1 ? '' : 's'} open`
const MINOR_OPEN = /^review has (\d+ minor points? open)$/i
export const isMinorOpen = (why: string | undefined | null): boolean => MINOR_OPEN.test((why ?? '').trim())

/**
 * A failed review whose findings somebody else checked one by one and found gone (shared/review-check.ts).
 * The verdict itself stays "fail"; the card's line says what was found and where it was fixed.
 */
export const RESOLVED_WHY = 'review problems resolved'
export const isResolved = (why: string | undefined | null): boolean =>
  (why ?? '').trim().toLowerCase() === RESOLVED_WHY

/**
 * It found no problem and could not test one part, a run on a busy iPhone simulator for one (2026-12-31). Its own calm
 * state, neither "problems found" nor a pass; the store keeps "verdict: fail", and so does everything that holds work back.
 */
export const untestedWhy = (run?: string): string => `not tested yet${run ? `: ${run}` : ''}`
const UNTESTED = /^not tested yet(?:: (.{1,40}))?$/i
export const isUntested = (why: string | undefined | null): boolean => UNTESTED.test((why ?? '').trim())

const WHY: Record<ReviewOutcome, string> = {
  pass: 'review passed',
  'pass-with-notes': 'review passed with notes',
  fail: 'review found problems',
  unclear: 'review finished'
}
const LABEL: Record<ReviewOutcome, string> = {
  pass: 'Reviewed · passed',
  'pass-with-notes': 'Reviewed · passed with notes',
  fail: 'Reviewed · problems found',
  unclear: 'Reviewed'
}

/** The outcome a reason carries: the saved form ("verdict: fail") or the sent one; null for any other reason. */
export function reviewOutcome(why: string | undefined | null): ReviewOutcome | null {
  const w = (why ?? '').trim().toLowerCase()
  const saved = /^verdict(?::\s*(pass|pass[ -]with[ -]notes|fail))?$/.exec(w)
  if (saved) return saved[1] ? (saved[1].replace(/ /g, '-') as ReviewOutcome) : 'unclear'
  return (Object.keys(WHY) as ReviewOutcome[]).find((k) => WHY[k] === w) ?? null
}

/** The reason as it leaves main: a verdict in plain words, any other reason as it is. */
export function reviewWhy(why: string): string {
  const o = reviewOutcome(why)
  return o ? WHY[o] : why
}

/** "Reviewed · problems found", or null when this is not a finished review. */
export function reviewedLabel(why: string | undefined | null): string | null {
  // Short enough for a pill; which review it was is on the card's line and in the tooltip.
  if (isReplaced(why)) return 'Replaced by a newer review'
  if (isResolved(why)) return 'Reviewed · problems resolved'
  if (isUntested(why)) return `Not tested yet${why!.trim().slice('not tested yet'.length)}`
  const minor = MINOR_OPEN.exec((why ?? '').trim())
  if (minor) return `Reviewed · ${minor[1].toLowerCase()}`
  const o = reviewOutcome(why)
  return o ? LABEL[o] : null
}

/** A finding older than this is not what a later message to the author is about. */
export const SENT_BACK_WITHIN_MS = 24 * 60 * 60 * 1000

/**
 * A Conductor's message to the author, written after the verdict, that hands the findings over: it
 * speaks of the review and of what failed or was found, and names no other review ("Re-review #369
 * failed" says nothing about #358). Unsure is no: the card then leaves the line out.
 */
export function handsOverFindings(text: string, reviewerTicket: number | null): boolean {
  if (!/\b(?:re-?)?review(?:er|ed)?(?:\b|(?=\d))/i.test(text)) return false
  if (!/\b(?:fail(?:s|ed|ure)?|findings?|found)\b/i.test(text)) return false
  const named = [...text.matchAll(/\breview(?:er)?\s*\(?#?(\d+)\b/gi)].map((m) => Number(m[1]))
  return !named.length || reviewerTicket == null || named.includes(reviewerTicket)
}

const AGAIN =
  /\bthis is (?:the|a)(?: one)? re-?review\b|\bthe one re-?review\b|(?:^|[\n:.])\s*re-?review\b|\b(?:first|failed|previous) review'?s?'?s? (?:\w+ )?findings?\b|\bfindings? (?:of|from|in) the (?:first|failed|previous) review\b/i

/**
 * Does a later reviewer's brief say it looks at a failed review's points again? "This is the one re-review,
 * after #262 returned FAIL", "All findings of review #271 are fixed". For reviews started before the
 * Conductor wrote that down (`rereview_of`). It has to name the failed one, or be a re-review that names no
 * other review and comes right after it. `earlier`: the reviews of the same work before this one. Unsure is
 * no: the failed review then keeps its red card.
 */
export function briefRereviews(brief: string, failed: number, earlier: number[]): boolean {
  const own = brief.split(/^HOW TO VERIFY/m)[0]
  const n = `#${failed}\\b`
  if (
    new RegExp(
      `${n}(?:'s findings?|[^.\\n#]{0,30}\\bfail(?:ed|s)?\\b)|\\bfail(?:ed)?\\b[^.\\n#]{0,12}${n}|\\b(?:findings?|points?) of (?:review(?:er)? )?${n}`,
      'i'
    ).test(own)
  )
    return true
  if (!AGAIN.test(own)) return false
  if (earlier.some((e) => new RegExp(`#${e}\\b`).test(own))) return new RegExp(n).test(own)
  return failed === Math.max(...earlier)
}

/** What an earlier reviewer was asked, out of its own brief (conductor-review `reviewerBrief`); null when it is not one. */
export function askInBrief(brief: string): { asked: string; criteria: string; ui: boolean } | null {
  const asked = /^WHAT THE PERSON ASKED \(their words\):\n([\s\S]*?)\n\nWHAT THE AUTHOR CLAIMS/m.exec(brief)?.[1].trim()
  const criteria = /^ACCEPTANCE CRITERIA:\n([\s\S]*?)\n\nHOW TO VERIFY/m.exec(brief)?.[1].trim()
  return asked && criteria ? { asked, criteria, ui: /in BOTH light and dark mode/.test(brief) } : null
}
