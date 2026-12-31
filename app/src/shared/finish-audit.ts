import { hasRealDataEvidence, isUiWork } from './conductor'
import { IN_DECISION_CARD } from './decisions'
import { cantNote, cantsIn, handoffNote, handoffsIn } from './do-it-yourself'

/**
 * What Main checks on a finished agent before it tells the person (2026-12-10, the person: "conductor
 * should also check work and screenshot that agent sent back"). The facts that can be read from the
 * report and the picture files are read here, so the `[Superagent] Finished:` message hands Main a
 * checklist with the findings already in it; Main then LOOKS at each picture and runs the checks that
 * need tools (conductor_verify, git). Pure.
 */

export interface ImageFact {
  path: string
  /** File size in bytes; null when the file is not on disk (or it is a URL). */
  bytes: number | null
}

/** Under this a PNG/JPG is a stub or a blank, not a screenshot of a screen. */
export const TINY_IMAGE_BYTES = 6_000

/** Sentences in which the agent says it did not (or could not) check something. */
const NOT_DONE =
  /\b(?:not (?:verified|tested|checked|run|measured|proven|confirmed)|unverified|untested|(?:could not|couldn['’]t|can(?:not|['’]t)|did not|didn['’]t|was(?:n['’]t| not) able to|unable to) (?:run|test|verify|check|reproduce|open|build|measure|see|confirm|screenshot)|skipped|no real[- ]data|not tested with real data|left open|still open)\b/i

/** "Tests pass", "42 passed", "typecheck clean": claims Main can check against the run. */
const TEST_CLAIM =
  /\b(?:all )?(?:tests?|specs?|vitest|e2e|typecheck|lint|build)\b[^.\n]{0,40}\b(?:pass(?:es|ed|ing)?|green|clean|ok|succeed(?:s|ed)?)\b|\b\d[\d,]* (?:tests? )?pass(?:ed|ing)?\b/i

const DARK = /\b(?:dark(?: mode)?|light and dark|light\/dark)\b/i

const plainSentences = (t: string): string[] =>
  t
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, '').replace(/\*\*/g, '').trim())
    .filter((s) => s.length > 6)

export interface FinishAudit {
  /** Lines of the report that admit a gap: repeat them to the person plainly, never softened. */
  notVerified: string[]
  testClaims: string[]
  /** Problems found without opening a picture (missing file, stub, none for a visible change, no dark, no real data). */
  problems: string[]
  /** Sentences that hand a step to the person with no attempt in the transcript: send it back to try. */
  handoffs: string[]
  /** Sentences in which the agent says it cannot do the job: route to the owner, never relay. */
  cants?: string[]
  /** Pictures Main must open with Read, one by one. */
  toView: string[]
}

export function auditFinish(reply: string, images: string[], facts: ImageFact[] = [], tools?: string[]): FinishAudit {
  const sentences = plainSentences(reply)
  const notVerified = [...new Set(sentences.filter((s) => NOT_DONE.test(s)))].slice(0, 6).map((s) => s.slice(0, 240))
  const testClaims = [...new Set(sentences.filter((s) => TEST_CLAIM.test(s)))].slice(0, 3).map((s) => s.slice(0, 200))
  const problems: string[] = []
  const ui = isUiWork(reply)
  const local = images.filter((p) => !/^https?:/i.test(p))
  if (ui && images.length === 0)
    problems.push('The report describes a visible change but attaches no screenshot.')
  for (const f of facts) {
    if (f.bytes === null && !/^https?:/i.test(f.path)) problems.push(`${f.path} is named in the report but is not on disk.`)
    else if (f.bytes !== null && f.bytes < TINY_IMAGE_BYTES)
      problems.push(`${f.path} is only ${f.bytes} bytes: a blank or a stub, not a screenshot of a screen.`)
  }
  if (ui || images.length > 0) {
    // Pictures mean a visible result: light and dark, and real data, are expected of them.
    if (!DARK.test(reply)) problems.push('A visible change with no mention of dark mode: ask for light AND dark pictures.')
    if (!hasRealDataEvidence(reply)) problems.push('A visible change with no real-data evidence (fixtures prove little).')
  }
  // Only judged when the turn's tool calls are known (an unknown transcript proves nothing).
  const handoffs = tools ? handoffsIn(reply, tools) : []
  const cants = cantsIn(reply)
  return { notVerified, testClaims, problems, handoffs, cants, toView: local.slice(0, 6) }
}

/** The checklist block for one agent in the finish message (empty only when there is nothing to check). */
export function auditText(a: FinishAudit): string {
  const lines: string[] = []
  if (a.handoffs.length) lines.push(handoffNote(a.handoffs))
  if (a.cants?.length) lines.push(cantNote(a.cants))
  if (a.problems.length) lines.push('Found before you look: ' + a.problems.join(' '))
  if (a.notVerified.length)
    lines.push(
      'The report itself says this was not done or not checked. Repeat it to the person plainly, word for word, never softened: ' +
        a.notVerified.map((s) => `"${s}"`).join(' ')
    )
  if (a.testClaims.length)
    lines.push('It claims checks passed: ' + a.testClaims.map((s) => `"${s}"`).join(' ') + ' (say you did not re-run them unless you did).')
  if (a.toView.length) lines.push('Open with Read before you answer: ' + a.toView.join(' '))
  return lines.length ? `Check list:\n${lines.join('\n')}` : ''
}

/** The same order again in a conversation that has the whole one: every rule still in it, no explanation. */
export const CHECK_BEFORE_REPORTING_SHORT =
  'Same steps as with the last finish, for each agent, BEFORE you tell the person: open every screenshot listed (right screen, light and dark, real data, no error, against what was asked); conductor_verify, the changed files, and what the report says it did not check. ' +
  'On main with nothing open: mark it done, do not close it. Start or send the next step now; a release, merge or deploy is asked for with an ask block. ' +
  'A failed check or an untried step goes back to the agent, not to the person as a success. ' +
  'Then one short message on your own: per agent one or two plain sentences with what it delivered or needs, its screenshots inline (copy the image lines), what you checked and what not, its gaps plainly, no tool names. ' +
  `An open ask block of its own ${IN_DECISION_CARD}. Rename it if its work changed.`

/** What Main is told to do with a finish, ahead of the per-agent blocks. */
export const CHECK_BEFORE_REPORTING =
  'Check the work BEFORE you tell the person, for each agent: ' +
  '(1) Open every screenshot listed with Read and compare it with the person\'s original ask (conductor_recall or conductor_inspect_session) and the agent\'s own claims: the right screen and state, light AND dark when the UI changed, real-shaped data not an empty fixture, no error dialog, no cut-off text, the number or word the person cares about. ' +
  '(2) Check the work itself: conductor_verify (honest Done, commit on main), the changed files against the ask, the tests it says passed, and the "not verified / could not run" lines of its report. ' +
  '(3) Tell the person in each report what you checked and what you did not ("Checked: its 4 screenshots (light and dark), the done check and git. Not checked: the tests, I did not re-run them."). Plain words only: never write a tool name (conductor_verify, inspect, recall) to the person, not even in code formatting, and one line on what the pictures show. ' +
  '(4) End the turn with the NEXT step done or asked, not a recap: route the fix, merge or review what is yours to do, or ask the person for the go to land or release it now with an ask block (those stay ask-first, but you ask immediately); a Ready to check agent is yours to check now (its screenshots, git, the live URL, or a reviewer) and to settle with conductor_check_result; never ask the person to check what you can. ' +
  '(5) If the agent\'s work grew or changed since it got its title, rename it now (conductor_rename_session) and say so in one line. ' +
  'A gap the agent admits goes to the person plainly, never softened. ' +
  'A report that hands the person a step the agent never tried ("you\'ll need to log in", "please delete it") is sent back to try it itself, never relayed. ' +
  'If a check fails (a picture that does not show what it says, a missing picture for a visible change, a picture that proves nothing, work not on main, something unmet from the ask): do NOT report success. Send the finding back to that agent with conductor_send_to_session as a correction in the person\'s own words, and tell the person in two lines what is wrong and that you sent it back. No ask for permission to do that.'
