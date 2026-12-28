/**
 * A quick review, only when the person asks for one (2026-12-23, "If user ask to do it quicker we can
 * switch to quick review?"). A person's four-eyes review took 15 minutes with a separate agent and 3 in
 * a terminal: the agent ran every test, built, and wrote its own stress scripts. The full review stays
 * the default. Asked for "quick", Main reads the diff itself; asked while a review agent runs, that agent
 * is stopped and reports from reading alone.
 *
 * Superagent decides from the person's own words, never the model: "make the page load faster" is work,
 * not a review. A quick review is never the check before landing (conductor-review.ts): that one is not
 * switched, and nothing here writes a review state. Pure; the tool is in main/conductor-tools.ts.
 */

const NOT =
  /\b(?:no|not|never|don'?t|do not|without|instead of|isn'?t|rather than)\b[^.,;!?\n]{0,24}$/i

/** What a review is called when it is the thing to hurry: no other noun, or it is about the code. */
const TARGET =
  '(?:it|this|that|them|(?:(?:the|this|that|my|our|your)\\s+)?(?:pr|mr|pull request|merge request|branch|diff|change|changes|code|commit|commits)|(?:pr\\s*)?#?\\d+|[a-z]{2,6}-\\d+)'
const REVIEW = '(?:re-?)?reviews?'
const FAST = '(?:quick|quickly|quicker|fast|faster|short|shorter)'

/** Unmistakable on their own: they name the review and how to do it. */
const NAMED: RegExp[] = [
  // "a quick review", "quick four-eyes review", "quicker code review", "fast PR review"
  /\b(?:quick|quicker|fast|faster|short|shorter|light|lightweight)\s+(?:(?:four|4)[- ]eyes?\s+|(?:code|pr|mr|diff|branch|read-only|second)\s+)*(?:re-?)?reviews?\b/i,
  // "review this PR quickly", "review it fast"
  new RegExp(
    `\\b(?:re-?)?review\\s+${TARGET}\\s+(?:please\\s+)?(?:real(?:ly)?\\s+)?${FAST}\\b`,
    'i'
  ),
  // "quickly review the branch"
  new RegExp(`\\bquickly\\s+(?:re-?)?review\\s+${TARGET}\\b`, 'i'),
  // "make the review faster", "do the review quicker", "speed up the review"
  new RegExp(
    `\\b(?:make|do|finish|get|run|keep)\\s+(?:the|this|that|your|my)?\\s*${REVIEW}\\s+(?:go\\s+|be\\s+|done\\s+)?(?:a bit\\s+|much\\s+)?${FAST}\\b`,
    'i'
  ),
  new RegExp(`\\b(?:speed up|hurry up with)\\s+(?:the|this|that|your)?\\s*${REVIEW}\\b`, 'i'),
  // "the review is too slow", "this review takes too long"
  /\breview\s+(?:is|takes|is taking|has taken)\s+(?:way\s+|much\s+)?(?:too|so)\s+(?:slow|long)\b/i
]
/** "only read the diff", "just look at the diff": how a quick review is done, in a message about a review. */
const DIFF_ONLY =
  /\b(?:just|only)\s+(?:read|look at|check)\s+(?:through\s+)?the\s+(?:diff|changes?)\b|\b(?:read|check)\s+the\s+diff\s+only\b/i

/** The whole message only says "faster": it can mean a running review, and nothing else is named. */
const BARE = new RegExp(
  '^(?:(?:ok|hey|please|pls|can|could|you|just|this|it|that|is|the|agent|a|bit|way|much|too|so|and|now|then|why|taking|takes)[\\s,]+)*' +
    '(?:(?:make|do|get|finish)\\s+(?:it|this|that)\\s+(?:go\\s+|done\\s+)?|go\\s+|be\\s+)?(?:a bit\\s+|much\\s+)?' +
    '(?:quick|quickly|quicker|fast|faster|slow|long|speed (?:it|this) up|hurry(?: up)?|(?:just|only) read the diff)' +
    '(?:[\\s,]+(?:please|pls|now|man|thanks|then))*$',
  'i'
)

/** Hits that are not told off: "not a quick review", "no quick reviews please" are the opposite. */
function hit(text: string, re: RegExp): boolean {
  const m = re.exec(text)
  return !!m && !NOT.test(text.slice(0, m.index))
}

/**
 * Do these words ask for a quick review? `running`: a review the person can mean is running now, so a
 * message that says only "faster please" is about it.
 */
export function asksQuickReview(message: string, running: boolean): boolean {
  const text = message
    .split('\n')
    .filter((l) => !/^\s*>/.test(l)) // a quoted reply is not the person's new words
    .join('\n')
    .replace(/[’‘]/g, "'")
    .trim()
  if (!text || /^\[(?:Superagent|Conductor)\]/.test(text)) return false
  if (NAMED.some((re) => hit(text, re))) return true
  if (hit(text, DIFF_ONLY) && (running || /\breview/i.test(text))) return true
  return (
    running &&
    text.length <= 80 &&
    BARE.test(
      text
        .replace(/[.!?…]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
  )
}

const METHOD =
  'Read the whole diff and the code it touches, and think each change through. Run no tests, type checks, builds, installs or scripts, ' +
  'and start no agent for it: git and reading files only.'
const REPORT =
  'Say in the first line: "Quick review: code read, tests not run." Give each finding with its file and line, say which ones need a run to be sure, and never call the change tested, verified or ready to merge.'

/** What Main is told, in the message that asks. `running`: review agents the person can mean, by name. */
export function quickReviewNote(running: string[]): string {
  return (
    '[Superagent] The person asked for a QUICK review. ' +
    (running.length
      ? `Running now: ${running.join(', ')}. If they mean ${running.length === 1 ? 'it' : 'one of these'}, call conductor_quick_review for it (it stops the agent's current command and has it report from reading alone), and tell them in one line. If their words are about something else, not a review, ignore this note. If they mean a new review, do it yourself, now: `
      : 'Do it yourself, now, in this turn: ') +
    `${METHOD} ${REPORT} It never replaces the full check before landing (conductor_review), which runs as always.`
  )
}

/** What the stopped review agent is sent. */
export const QUICK_SWITCH_TEXT =
  'The person wants this review quicker: switch to a quick review now. Your current command was stopped; do not start it again. ' +
  'Use what you already found and the results you already have, and finish from reading: ' +
  `${METHOD} ` +
  'Then report. Say in the first line: "Quick review: code read, tests not finished." Name what you did run and its result, give each finding with its file and line, and say which ones need a run to be sure. ' +
  'End with VERDICT: pass with notes, or VERDICT: fail, then SUMMARY:, a line `NOT VERIFIED:` with what was not run, and FINDINGS:. Never a plain pass: what was not run is not passed.'

/** Added to the receipt of a review agent's start, so the person hears once that there is a faster way. */
export const FULL_REVIEW_HINT =
  ' When you tell the person it started, say in one short line that this is a full review with tests, and that they can say "quick" for a faster one.'
