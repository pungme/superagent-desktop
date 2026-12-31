/**
 * Verification: the Conductor does not only route work, it checks it. A REVIEWER agent, independent
 * of the author, looks at the work (or at the combined result on main) and ends with a verdict.
 * Pure rules here (when to review, caps, the brief, the verdict, how it is routed); the starting
 * and watching are in main/conductor-tools.ts.
 */

import { RUN_HEADLESS } from './headless'
import { UNSAID } from './review-check'
import type { ReviewPhase } from './review-followup'

/** What the work looked like when it was looked at: a changed signature means new work. */
export const workSignature = (unmerged: number, files: string[]): string =>
  `${unmerged}|${[...files].sort().join(',')}`

export type ReviewVerdict = 'pass' | 'pass-with-notes' | 'fail'
/** reviewing: a reviewer is at it. verified: pass / pass with notes. needs-fixes: fail. inconclusive: it ended with no verdict. */
export type ReviewState = 'reviewing' | 'verified' | 'needs-fixes' | 'inconclusive'

/** What the agent record and the overview carry. Optional everywhere: older phones ignore it. */
export interface ReviewInfo {
  state: ReviewState
  verdict?: ReviewVerdict
  /** The verdict's own words (summary and findings), trimmed. */
  summary?: string
  /** How many reviews this work has had (the cap is MAX_REVIEWS). */
  rounds: number
  /** The reviewer's chat id and number, so the row can open it. */
  reviewerChatId?: string
  reviewerTicket?: number | null
  /** `branch` = the author's branch, `main` = the combined result on main. */
  target: 'branch' | 'main'
  /** What the work looked like when the review started (landingSignature): a re-review needs it changed. */
  signature: string
  /** Times the reviewer was told to end with a verdict line. */
  asked?: number
  /** The Conductor's promise to follow this review up (conductor_promise key). */
  promise?: string
  /** A failed review whose findings somebody else checked and found gone (shared/review-check.ts). Set as it is sent, never stored. */
  resolved?: boolean
  /** With `resolved`: minor points of it that are still open. */
  minorOpen?: number
  /** The commit a review past the cap looks at: its pass counts for that version of the work only. */
  bound?: string
  /** After such a pass: what the author has that this review did not see, in words. */
  newer?: string
  /** A failed review that names no finding. Set as it is sent, never stored. */
  nothingListed?: boolean
  /** What the review could not check, in its own words (a fail's is read from its report as it is sent; a pass's is stored). */
  unverified?: string
  /**
   * No problem was found and this was never tested, in the review's own words (shared/review-check.ts `untestedIn`).
   * Set as it is sent, never stored; `state` then leaves as "inconclusive", so an older phone says "review unclear".
   * What is kept stays `needs-fixes`: a missing run holds the work back like a failed review.
   */
  untested?: string
  /** With `untested`: the minor points it found, in words. Set as it is sent. */
  points?: string
  /** Extra reviews of this work that ended without a word: after the second none starts by itself. */
  silent?: number
  /** Still `needs-fixes`, and somebody is at it (shared/review-followup.ts). Set as it is sent; older phones keep "needs fixes". */
  phase?: ReviewPhase
  at: number
}

/** One review, and at most one re-review after fixes. A reviewer is never reviewed. */
export const MAX_REVIEWS = 2

/**
 * A failed review its author has answered, as it is sent. Phones from before `resolved` read only the state:
 * with nothing left open it says "verified" there too; with minor points open they keep "needs fixes".
 */
export const clearedReview = (r: ReviewInfo, minorOpen: number): ReviewInfo => ({
  ...r,
  resolved: true,
  ...(minorOpen ? { minorOpen } : { state: 'verified' as const })
})

export function reviewChip(r: ReviewInfo | undefined | null): string | null {
  if (!r) return null
  if (r.newer) return 'new work since review'
  if (r.resolved) return r.minorOpen ? `${r.minorOpen} minor open` : 'fixes checked'
  if (r.state === 'reviewing') return 'reviewing'
  if (r.untested) return 'not tested yet'
  if (r.state === 'verified') return r.verdict === 'pass-with-notes' ? 'verified · notes' : 'verified'
  if (r.state !== 'needs-fixes') return 'review unclear'
  if (r.phase) return r.phase === 'fixing' ? 'being fixed' : 'checking fixes'
  return r.nothingListed && r.unverified ? 'not fully checked' : 'needs fixes'
}

/** The line under it: why it is not green when no finding says so. Null when the chip says it all. */
export function reviewNote(r: ReviewInfo | undefined | null): string | null {
  if (!r || r.resolved || r.state === 'reviewing') return null
  if (r.newer) return `Since its review: ${r.newer}`
  if (!r.untested && (r.state !== 'needs-fixes' || !r.nothingListed)) return null
  const gone = (r.silent ?? 0) >= 2 ? 'Two new reviews ended without a word, so none starts by itself. ' : ''
  if (r.untested) return `${gone}${r.points ?? 'No problem found'}. Still to test: ${r.untested}`
  if (r.unverified === UNSAID) return `${gone}The review passed it but did not say that everything was checked`
  if (r.unverified) return `${gone}The review could not check: ${r.unverified}`
  const said = /SUMMARY:\s*(.+)/i.exec(r.summary ?? '')?.[1].trim()
  return `${gone}The review failed it without naming a problem${said ? `: ${said.length > 200 ? `${said.slice(0, 197).trimEnd()}…` : said}` : ''}`
}

// ---- when to review ---------------------------------------------------------------------------

const TRIVIAL_FILE =
  /(\.test\.[jt]sx?$|\.spec\.[jt]sx?$|(^|\/)(e2e|tests?|__tests__)\/|\.mdx?$|\.txt$|(^|\/)locales?\/|\.snap$)/i
const UI_FILE = /\.(tsx|jsx|css|scss|html|svg)$|(^|\/)renderer\//i
/** Files many agents write to: a stylesheet or a schema. */
const SHARED_FILE = /\.(css|scss)$|schema|migrations?\/|\.sql$|(^|\/)store\.ts$/i

export const isTrivialChange = (files: string[]): boolean =>
  files.length > 0 && files.every((f) => TRIVIAL_FILE.test(f))
export const touchesUi = (files: string[]): boolean => files.some((f) => UI_FILE.test(f))

export interface ReviewDecisionInput {
  /** Files the work changed against main. */
  files: string[]
  unmerged: number
  /** This chat is itself a reviewer: nobody reviews a reviewer. */
  isReviewer: boolean
  /** Its current review, if any. */
  review?: ReviewInfo | null
  /** The failed review's findings cannot be checked off one by one: one review past the cap is the only way out. */
  oneMore?: boolean
  /** Somebody asked for it by its number: the cap is for what starts by itself. */
  byHand?: boolean
  /** That review named no finding: there are no fixes to wait for, an answer is enough. */
  nothingListed?: boolean
}

export type ReviewDecision =
  { review: false; why: string } | { review: true; ui: boolean; round: number }

/** Before landing a finished agent's work: does it get a reviewer now? */
export function reviewDecision(i: ReviewDecisionInput): ReviewDecision {
  const no = (why: string): ReviewDecision => ({ review: false, why })
  if (i.isReviewer) return no('a reviewer is never reviewed')
  if (i.oneMore && i.review && (i.byHand || i.review.rounds <= MAX_REVIEWS)) {
    if (i.review.state === 'needs-fixes' && i.review.rounds <= MAX_REVIEWS && !i.nothingListed && i.review.signature === workSignature(i.unmerged, i.files)) return no('waiting for the fixes')
    return { review: true, ui: touchesUi(i.files), round: i.review.rounds + 1 }
  }
  if (!i.unmerged && !i.files.length) return no('nothing to review')
  if (isTrivialChange(i.files)) return no('trivial change (copy, comments or tests only)')
  const r = i.review
  const sig = workSignature(i.unmerged, i.files)
  if (r?.state === 'reviewing') return no('a reviewer is already at it')
  if (r && r.rounds >= MAX_REVIEWS) return no('review cap reached (one review, one re-review)')
  if (r && r.signature === sig) {
    if (r.state === 'needs-fixes') return no('waiting for the fixes')
    return no('already reviewed, nothing changed')
  }
  return { review: true, ui: touchesUi(i.files), round: (r?.rounds ?? 0) + 1 }
}

export interface CombinedInput {
  agents: { title: string; ticket: number | null; files: string[] }[]
  /** What was last checked on main (signature), to not repeat. */
  checkedBefore: string | null
  /** A check of main is running. */
  running: boolean
}

export type CombinedDecision =
  | { check: false; why: string }
  | { check: true; signature: string; shared: string[]; titles: string[] }

/** One agent's edits for the combined check: each commit by its key, and its uncommitted files. */
export interface AgentEdits {
  title: string
  ticket: number | null
  commits: { key: string; files: string[] }[]
  dirty: string[]
}

/**
 * The files each agent changed ITSELF: a commit that sits in two or more agents' branches (both
 * merged the same branch, or one merged the other's) is nobody's own work here, so it is left out.
 * MOFF 2026-12-02: the wheel and the quiz agent "both changed" screener/README.md and remote.html
 * only through one commit (57124b5) both had merged from origin/screener; a combined check was asked.
 * An agent with no commits and no uncommitted files (a task that changes no code) has no files.
 */
export function ownFilesOf(agents: AgentEdits[]): CombinedInput['agents'] {
  const holders = new Map<string, number>()
  for (const a of agents)
    for (const k of new Set(a.commits.map((c) => c.key))) holders.set(k, (holders.get(k) ?? 0) + 1)
  return agents.map((a) => {
    const files = new Set<string>(a.dirty)
    for (const c of a.commits) if (holders.get(c.key) === 1) c.files.forEach((f) => files.add(f))
    return { title: a.title, ticket: a.ticket, files: [...files].sort() }
  })
}

/** Two or more agents changed the same files, or a shared stylesheet/schema: look at the combined result. */
export function combinedDecision(i: CombinedInput): CombinedDecision {
  const no = (why: string): CombinedDecision => ({ check: false, why })
  if (i.running) return no('a check of main is already running')
  const live = i.agents.filter((a) => a.files.length && !isTrivialChange(a.files))
  const count = new Map<string, Set<number>>()
  live.forEach((a, n) => a.files.forEach((f) => count.set(f, (count.get(f) ?? new Set()).add(n))))
  const sameFile = [...count].filter(([, s]) => s.size >= 2).map(([f]) => f)
  const sharedKind = [...count.keys()].filter((f) => SHARED_FILE.test(f))
  const sharedAgents = new Set<number>()
  for (const f of sharedKind) count.get(f)!.forEach((n) => sharedAgents.add(n))
  const shared = sameFile.length ? sameFile : sharedAgents.size >= 2 ? sharedKind : []
  if (!shared.length)
    return no('no two agents changed the same files or a shared stylesheet/schema')
  const titles = live
    .filter((a) => a.files.some((f) => shared.includes(f)))
    .map((a) => a.title || 'Untitled')
  const signature = `${[...shared].sort().join(',')}|${titles.length}`
  if (i.checkedBefore === signature) return no('already checked, nothing changed')
  return { check: true, signature, shared, titles }
}

// ---- the reviewer's brief ------------------------------------------------------------------------

export interface BriefInput {
  /** The person's own words. */
  asked: string
  /** What the author says it did (the reviewer does not take its word). */
  claims: string
  criteria: string
  /** Anything specific the Conductor wants checked. */
  how?: string
  target: 'branch' | 'main'
  branch?: string
  ui: boolean
  title: string
}

/** The standing rules of an independent review, around the brief the Conductor wrote. */
export function reviewerBrief(b: BriefInput): string {
  return [
    `You are an independent REVIEWER of "${b.title}". You are in your own worktree, on ${
      b.target === 'main'
        ? 'a copy of the current main branch (the combined result of everyone’s pushes)'
        : `a copy of the author's branch${b.branch ? ` (${b.branch})` : ''}`
    }. You did not write this work and you do not trust its summary.`,
    `WHAT THE PERSON ASKED (their words):\n${b.asked.trim()}`,
    `WHAT THE AUTHOR CLAIMS (verify it, do not repeat it):\n${b.claims.trim() || '(nothing stated)'}`,
    `ACCEPTANCE CRITERIA:\n${b.criteria.trim()}`,
    'HOW TO VERIFY. Do all that apply and record the evidence:\n' +
      '1. Typecheck and run the tests; say the commands and the result.\n' +
      `2. Build the real PRODUCTION app (not a dev server) and run it ${RUN_HEADLESS}.\n` +
      '3. For anything visible: take pictures of the built app that way, headless, and LOOK at them' +
      `${b.ui ? ', in BOTH light and dark mode, and read them back: unstyled, overlapping, clipped, empty or broken screens are a fail even when tests are green' : ' where something is visible'}. What cannot be seen headless you do not open: report it as NOT VERIFIED. Save the pictures under .superagent/review/ in your worktree and show them as markdown images with absolute paths.\n` +
      '4. Exercise the flows the criteria name, as a person would, headless too, including the failure paths.\n' +
      '5. Read the diff against main for the risky parts (data loss, security, shared files, migrations, removed behaviour).\n' +
      '6. Check conflicts and interactions with what other agents pushed to main recently (git fetch, git log origin/main, then merge-tree or a trial merge in your worktree).' +
      (b.how ? `\nAlso: ${b.how.trim()}` : ''),
    REVIEW_SCOPE_RULE,
    'RULES. You never edit the author’s code and never push: you report. ' +
      REVIEWER_CLEAN_RULE +
      ' ' +
      'Do not change tickets, deploy, release or message anyone. If something cannot be verified, say so; unverified is not passed. ' +
      WAIT_FOR_DEVICE_RULE,
    'END with exactly this, and nothing after it:\n' +
      'VERDICT: pass | pass with notes | not tested | fail\n' +
      'SUMMARY: two sentences.\n' +
      'NOT VERIFIED: what the criteria ask for and you could not check, and why, on one line; exactly `none` when you checked all of it. It is shown on the card as you write it, and a pass without `NOT VERIFIED: none` settles nothing. When this is all that is wrong, the verdict is `not tested`, never `fail`: begin the line with the missing run in two or three words and a colon (`iPhone run: no simulator was free`). `fail` is for a problem you found.\n' +
      `FINDINGS: one per line as \`[blocker|major|minor] path/file.ts:123 what is wrong — evidence (the line, command output, screenshot path) — suggested fix\`; at most ${NIT_CAP} [minor] lines. Write \`none\` when there are none.`
  ].join('\n\n')
}

/**
 * Review limits (2026-12-19, after "Rethinking Claude Code best practices": without a cap one PR went
 * through 50+ rounds of review and fixes overnight, because every nit gets fixed and every fix gets
 * reviewed). At most NIT_CAP minor points, each with file:line evidence; nothing CI or the tests
 * already check; minor points never fail a review. Blockers and majors are never capped.
 */
export const NIT_CAP = 5

/** Three reviews in one evening gave up on a busy simulator and failed work nothing was wrong with (2026-12-31). */
export const WAIT_FOR_DEVICE_RULE =
  'A busy simulator is no reason to end the review: ask for it, do the rest meanwhile, and end your turn WITHOUT a VERDICT line while you are in line; Superagent wakes you when it is yours.'

/**
 * For the review after one that listed nothing and lacked a run. It never takes that one's word for the rest: a report
 * can tell of a problem outside its findings list, and this one's pass settles the card.
 */
export const missingRunBrief = (review: number, words: string, sameCommit: boolean): string =>
  `Review #${review} listed no finding for this work, and is no pass. It could not check: ${words}\n` +
  `The work has ${sameCommit ? 'not ' : ''}changed since. Do that part first. Then read its whole report below, every line and not only its findings list, ` +
  'and check every problem it describes anywhere against the work yourself. Then give your own verdict on ALL of the work: ' +
  `a pass needs every criterion checked by you, nothing counts as checked because #${review} says so, and what you cannot check goes on the NOT VERIFIED line. ` +
  'A problem that is still there goes in FINDINGS like any other.'

/** What the Conductor asks for when it starts that review by hand. */
export const MISSING_RUN_ASK = 'asking for that run first, then every problem the earlier report describes anywhere, and a verdict on all of the work'

const REPORT_MAX = 20_000
/** An earlier report for the next reviewer: whole, or its start and its end with what is missing said. */
export function reportForNext(report: string): string {
  const t = report.trim()
  if (t.length <= REPORT_MAX) return t
  const half = REPORT_MAX / 2
  return `${t.slice(0, half)}\n[… ${t.length - REPORT_MAX} characters of it are left out here: they may name a problem too, so look at the work as if nobody had …]\n${t.slice(-half)}`
}

export const REVIEW_SCOPE_RULE =
  `WHAT TO REPORT. Blockers and majors (wrong behaviour, data loss, security, broken flows, a change to tests the author is judged by): report every one. ` +
  `Minor points (style, naming, wording, small polish): at most ${NIT_CAP}, the ones that matter most; leave the rest out, an author fixes every nit and each fix costs another review round. ` +
  'Every finding needs evidence: a file and line (path/file.ts:123), plus the output or screenshot that shows it; a claim without it is left out. ' +
  'Skip what CI, the typecheck, the linter or the tests already check, lockfiles and generated code. ' +
  'Minor points alone never make a fail: they are "pass with notes".'

const MINOR_LINE = /^[\s>*_`-]*\[(minor|nit|nitpick)\]/i
const SEVERE_LINE = /^[\s>*_`-]*\[(blocker|major)\]/i
/** file:line (or file#L12) somewhere on the line. */
const FILE_LINE = /[\w./-]+\.[a-z0-9]{1,8}(?::|#L)\d+/i

/**
 * Hold a reviewer's findings to the limits before they reach Main: minor points without file:line
 * evidence are dropped, at most NIT_CAP minor points are kept, severe ones pass untouched. A line
 * says what was left out.
 */
export function capFindings(summary: string): string {
  const lines = summary.split('\n')
  let minors = 0
  let noEvidence = 0
  let overCap = 0
  const out: string[] = []
  for (const l of lines) {
    if (SEVERE_LINE.test(l) || !MINOR_LINE.test(l)) {
      out.push(l)
      continue
    }
    if (!FILE_LINE.test(l)) {
      noEvidence++
      continue
    }
    if (minors >= NIT_CAP) {
      overCap++
      continue
    }
    minors++
    out.push(l)
  }
  const left = [
    overCap ? `${overCap} more minor point${overCap === 1 ? '' : 's'} (over the cap of ${NIT_CAP})` : '',
    noEvidence ? `${noEvidence} minor point${noEvidence === 1 ? '' : 's'} without file:line evidence` : ''
  ].filter(Boolean)
  if (left.length) out.push(`(Superagent left out ${left.join(' and ')}: not worth another round.)`)
  return out.join('\n')
}

// ---- the verdict ----------------------------------------------------------------------------------

export interface ParsedVerdict {
  verdict: ReviewVerdict
  summary: string
}

/**
 * A reviewer leaves its folder as it found it (2026-12-06: reviewer #230 ran the screener server,
 * which wrote an ignored PIN file; its folder read "unsaved work" for good). Scratch files,
 * screenshots and notes go under .superagent/review/; whatever running the app or tests wrote is
 * deleted before the verdict.
 */
export const REVIEWER_CLEAN_RULE =
  'Keep your worktree as you found it: throwaway test files, screenshots and notes go ONLY under .superagent/review/. ' +
  'Before your VERDICT, delete everything else that running the app or the tests wrote (logs, PIN / state / database files, test output, servers you started), ' +
  'and check that `git status --short --ignored` shows nothing new outside .superagent/ and the build folders.'

/** The last "VERDICT: …" in a reviewer's reply, with what follows it; null when there is none. */
export function parseVerdict(text: string): ParsedVerdict | null {
  const all = [
    ...text.matchAll(
      /^[\s>*_`#-]*VERDICT\s*:\s*\**\s*(pass with notes|pass-with-notes|pass|not[ -]tested|fail)\b/gim
    )
  ]
  const m = all[all.length - 1]
  if (!m) return null
  const word = m[1].toLowerCase()
  // "not tested" is kept as a fail, so everything that holds failed work back holds this back too, in every
  // version; what the cards say comes from the report itself (review-check.ts `untestedIn`).
  const verdict: ReviewVerdict =
    word === 'fail' || word.startsWith('not')
      ? 'fail'
      : word.startsWith('pass with') || word === 'pass-with-notes'
        ? 'pass-with-notes'
        : 'pass'
  const rest = text
    .slice(m.index! + m[0].length)
    .replace(/^[\s*_`]*/, '')
    .trim()
  return { verdict, summary: capFindings(rest).slice(0, 3000) }
}

export const stateOfVerdict = (v: ReviewVerdict): ReviewState =>
  v === 'fail' ? 'needs-fixes' : 'verified'

export interface VerdictRouteInput {
  title: string
  ticket: number | null
  verdict: ReviewVerdict
  summary: string
  round: number
  target: 'branch' | 'main'
  /** The author is still a live agent of the project. */
  authorAlive: boolean
  /** No problem was found; this was not tested. */
  untested?: string
  /** The reviewer's number, to look again. */
  review?: number | null
  /** It found minor points beside it. */
  points?: boolean
  /** Superagent starts the missing run itself. */
  startsItself?: boolean
}

const who = (title: string, ticket: number | null): string =>
  `"${title || 'Untitled'}"${ticket != null ? ` (#${ticket})` : ''}`

/** What Main is told when a review ends: continue, or fix and re-review. Never lands on a fail. */
export function verdictMessage(i: VerdictRouteInput): string {
  if (i.untested)
    return (
      `[Superagent] The review of ${who(i.title, i.ticket)}${i.target === 'main' ? ' (the combined result on main)' : ''} is NOT TESTED YET: it found ${i.points ? 'only minor points' : 'no problem'}, and could not test this: ${i.untested}\n${i.summary}\n\n` +
      'This is not a fail: send nothing to the author and do not call it a problem. It is not a pass either: do not propose landing it, and never call that part tested. ' +
      (i.startsItself
        ? 'Superagent starts one more review for the missing run by itself; do not start another. '
        : `Get that run done: conductor_review ${i.target === 'main' ? "with target 'main' and " : 'for that agent with '}rereview_of: ${i.review ?? "the review's number"}, ${MISSING_RUN_ASK}. `) +
      (i.points ? 'The minor points stay on the card and that review gets them too. ' : '') +
      'The card says "not tested yet" and settles by itself when that review passes. Tell the person at most one line.'
    )
  const head = `[Superagent] The reviewer's verdict on ${who(i.title, i.ticket)}${i.target === 'main' ? ' (the combined result on main)' : ''}: ${i.verdict.replace(/-/g, ' ').toUpperCase()}.\n${i.summary}\n\n`
  if (i.verdict === 'fail') {
    const next =
      i.target === 'main'
        ? 'Start ONE fixer agent (conductor_spawn_session) with these findings, naming the agents whose pushes collided.'
        : i.authorAlive
          ? `Send the findings to that agent now (conductor_send_to_session, same topic) so it fixes them, then when it reports back call conductor_review ONE more time on it.`
          : 'The author agent is gone: start ONE fixer agent (conductor_spawn_session) on the branch with these findings, then review once more.'
    return (
      head +
      `This is a FAIL. Do not propose landing it. ${next} ${i.round >= MAX_REVIEWS ? 'This was already the re-review: the cap is reached, so tell the person plainly that it still fails and show the findings; do not review again: once the agent has answered, check each finding yourself and record it with conductor_check_review, or its card says "needs fixes" for good. ' : ''}Tell the person in two lines that the review failed and what is wrong (never hide a fail), and keep the promise open until it is fixed.`
    )
  }
  return (
    head +
    (i.verdict === 'pass-with-notes'
      ? 'Passed with notes: mention the notes to the person. '
      : '') +
    'Close the review promise (conductor_close_promise). ' +
    (i.target === 'main'
      ? 'Tell the person the combined result is verified (with the verdict and any screenshots inline as markdown images).'
      : "Now continue: the landing proposal (if the work has commits to land) must include this verdict summary and the reviewer's screenshots inline as markdown images, above the ask block.")
  )
}

/** The line the landing proposal carries after a pass, so the person sees the verdict next to the merge options. */
export function verifiedLine(r: ReviewInfo): string {
  return `Reviewed by an independent reviewer: ${r.verdict === 'pass-with-notes' ? 'PASS WITH NOTES' : 'PASS'}. ${(r.summary ?? '').slice(0, 600)} Put this verdict summary and the reviewer's screenshots (markdown images, absolute paths) above the ask block. `
}

/** Main is told, once per state of the work, to have it verified before it proposes landing. */
export function reviewRequestText(i: {
  title: string
  ticket: number | null
  unmerged: number
  files: string[]
  ui: boolean
  round: number
}): string {
  return (
    `[Superagent] ${who(i.title, i.ticket)} finished (${i.unmerged} commit${i.unmerged === 1 ? '' : 's'}, ${i.files.length} file${i.files.length === 1 ? '' : 's'}). ` +
    `Before you propose landing it, have it VERIFIED by an independent reviewer: call conductor_review now${i.ticket != null ? ` with ticket ${i.ticket}` : ''}, no asking the person. ` +
    `Write the brief yourself: the person's own words for this work (conductor_recall / conductor_inspect_session find them), what the agent claims in its last reply, concrete acceptance criteria, and how to verify. ` +
    (i.ui
      ? 'It changes what people see: the reviewer must build the real production app, run it headless and look at pictures of the screens in light and dark. '
      : '') +
    (i.round > 1 ? 'This is the one re-review after fixes: there is no third. ' : '') +
    'Then carry on with other work; the verdict comes back to you as a [Superagent] message.'
  )
}

/** Main is told to check the combined result on main when agents collided on shared files. */
export function combinedRequestText(i: { titles: string[]; shared: string[] }): string {
  return (
    `[Superagent] ${i.titles.map((t) => `"${t}"`).join(' and ')} all changed ${i.shared.slice(0, 4).join(', ')}${i.shared.length > 4 ? ` +${i.shared.length - 4} more` : ''}, ` +
    'a place where agents overwrite each other. Nobody has looked at the combined result. Call conductor_review now with target "main" (no asking the person): ' +
    'brief the reviewer with what each of those agents was asked to do, so it checks that ALL of it still works together on current origin/main. ' +
    'It must build the real production app, run it headless and look at pictures of the screens in light and dark when anything visible is involved.'
  )
}

/**
 * A title that names a reviewer's job: "Review: …", "Audit: …", or an independent / second review or
 * audit anywhere in it ("WD-479 Wrapped independent review"). 2026-12-15: that agent ended with
 * "Verdict: pass with notes" but was not taken for a reviewer, so its card read "Ready to check 78%"
 * and the person asked "this is also done right? wtf". With a VERDICT line a reviewer is Done.
 */
export const titledReviewer = (title: string | null | undefined): boolean =>
  /^(?:review|audit)\s*:/i.test(title ?? '') ||
  /\b(?:independent|second)\s+(?:review|audit)\b/i.test(title ?? '')
