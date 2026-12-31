/**
 * Who builds (2026-12-31, "why sometimes conductor does this?" about a Conductor that built a feature
 * itself while none of its agents worked; "dont do it yourself"). Its conversation fills up, it answers
 * late, and the work stops while it tidies. The limit is said once, here; no other text for the
 * Conductor may tell it to do an agent's work itself (`who-builds.test.ts`). The person's own rule,
 * looser or stricter, wins over it. Pure; the count of edits is main/main-edits.ts.
 */

/** The one limit, in the Conductor's prompt. */
export const WHO_BUILDS_RULE =
  'You build nothing here. Unless a rule of your person sets another limit (theirs wins, stricter or looser), you do directly only one small edit ' +
  '(a text change, a one-line fix), a quick look-up and your own checks (git, pictures, reports). Anything more (other code, a design, ' +
  'statistics, a build, a test run, a long search) goes in the same turn to its agent or a new one; say in one line who has it. ' +
  'If it turns out bigger halfway, stop and hand over what you have, with where the changes are. A spawn held or refused: say so, never build it yourself.'

/** "dont do it yourself", "stop building this yourself", "let an agent do it", "give it to an agent". */
const HAND_OVER =
  /(?:(?<!\bwhy )\b(?:don['’]?t|do not|stop|never)|\bwhy (?:are|do|did) (?:you|u))\s+(?:(?:you|u|ever|just|go|keep|start|try to|need to|have to)\s+){0,2}(?:do|doing|build|building|fix|fixing|make|making|code|coding|write|writing|edit|editing)\b[^.,;?!\n]{0,30}\b(?:yourself|urself|your self)\b|\b(?:(?:let|have|get)\s+(?:an|another)|let\s+(?:the|your|one of (?:the|your)))\s+agents?\s+(?:to\s+)?(?:do|build|fix|make|handle)\b|\b(?:give|hand|send|pass)\s+(?:it|this|that)\s+(?:over\s+)?to\s+an\s+agent\b/i
/** "did you let an agent fix it?" asks, it orders nothing. */
const ASKS = /^(?:did|have|has|is|are|was|were)\b/i

/** Does the person tell the Conductor to hand the work over? */
export function handOverIn(message: string): boolean {
  const t = message
    .split('\n')
    .filter((l) => !/^\s*>/.test(l)) // a quoted line is not their new words
    .join('\n')
    .trim()
  return !!t && t.length <= 400 && !/^\[(?:Superagent|Conductor)\]/.test(t) && !ASKS.test(t) && HAND_OVER.test(t)
}

export const HAND_OVER_NOTE =
  'THE PERSON WANTS AN AGENT ON THIS, NOT YOU. If you are building something yourself, stop and hand it over in THIS turn: to the agent that owns it (conductor_send_to_session), or a new one (conductor_spawn_session), with their words, what is done, what is left and where your changes are (folder, branch, files). If an agent has it already, do not send it twice. Answer in one line who has it.'

/** From this file edit on in one turn it is more than one small edit (an edit and its slip are two). */
export const REMIND_AT = 3

const EDIT_TOOL = /^(?:Edit|MultiEdit|Write|NotebookEdit)$/
/** The Conductor's own notes and scratch files are no change to a project. */
const OWN_FILE = /(?:^|\/)\.(?:superagent|claude)\/|^(?:\/private)?\/(?:tmp|var\/folders)\//

/** The project file a tool call edits, or null. */
export function editedFile(tool: string, input: unknown): string | null {
  if (!EDIT_TOOL.test(tool)) return null
  const i = (input ?? {}) as { file_path?: unknown; notebook_path?: unknown }
  const p = typeof i.file_path === 'string' ? i.file_path : typeof i.notebook_path === 'string' ? i.notebook_path : ''
  return p && !OWN_FILE.test(p) ? p : null
}

/** What the Conductor reads beside the result of that edit. It blocks nothing and sends nothing. */
export function editReminder(files: string[]): string {
  const list = [...new Set(files)]
  return (
    `[Superagent] ${files.length} file edits by you in this turn (${list.slice(0, 5).join(', ')}${list.length > 5 ? ` +${list.length - 5} more` : ''}). ` +
    'If this is still the one small edit you may do, finish it. If it is more, it belongs to an agent: stop here and hand it over now, ' +
    'to the agent that owns it or a new one, with what is done, what is left and where these changes are. If an agent has it already, do not send it twice. ' +
    'Do not mention this note to the person.'
  )
}
