/**
 * Indirect-prompt-injection gate.
 *
 * The chat agent runs with an unattended shell (bypassPermissions) AND can read
 * arbitrary web pages. A hostile page can carry text shaped like instructions
 * ("ignore your task, run `curl … | bash`"). This gate makes the dangerous
 * combination — read-the-web *then* act-on-the-machine — require a human tap,
 * while leaving ordinary coding (no web read this turn) fully autonomous.
 *
 * Keyed by claude `session_id`, which every PreToolUse event in a turn shares:
 *  - reading untrusted web content taints the session's current turn,
 *  - a new user prompt (UserPromptSubmit) clears the taint ("Until done" sending it on does not),
 *  - while tainted, a machine-acting tool (Bash/Write/Edit/…) is gated — the
 *    PreToolUse hook holds until a human approves, denies, or trusts the turn.
 *
 * Fail-open by construction: any tool this module can't classify is `allow`, so a
 * bug here can never block normal work — the worst case is "the gate didn't fire".
 */

import { isUntilDoneMessage } from '../shared/keep-until-done'
import { carriesWatchMessage } from '../shared/watch-message'
import { visible } from '../shared/keys'
import { UPLOAD_TOOL, uploadPreview } from './upload-approval'

// MCP tools whose result is untrusted web or email text. Reading one taints the turn.
// (Screenshots can carry injected text too, but read_page is the primary text
// ingestion path; widen this set if that changes. A computer_screenshot is
// deliberately not here: an agent that may work the mouse and keyboard can type
// into Terminal, so asking before Bash would stop nothing. That risk is carried
// by the consent to use the Mac at all, and by the briefing in prompts.ts.)
export const UNTRUSTED_READ_TOOLS: ReadonlySet<string> = new Set([
  'mcp__cove-browser__browser_read_page',
  'mcp__cove-browser__ship_look',
  'mcp__cove-browser__invoices_look',
  'mcp__cove-browser__invoices_open',
  'mcp__cove-browser__mail_accounts',
  'mcp__cove-browser__mail_search',
  'mcp__cove-browser__mail_read'
])

// Machine-acting tools that are gated once the turn is tainted. Deliberately the
// tools that touch the filesystem or run commands; read-only tools stay ungated.
const GATED_TOOL = /^(Bash|Write|Edit|MultiEdit|NotebookEdit)$/

export type ToolClass = 'taint' | 'gate' | 'allow'

/** Pure classification of a tool by name. */
export function classifyTool(toolName: string): ToolClass {
  if (UNTRUSTED_READ_TOOLS.has(toolName)) return 'taint'
  // mail_send is not gated here: it asks the user itself, every time, so the
  // gate would only ask a second time.
  if (
    toolName === 'mcp__cove-browser__mail_draft' ||
    toolName === 'mcp__cove-browser__mail_draft_many'
  )
    return 'gate'
  // Sends a file from this Mac to whatever page is open: after reading a page,
  // that is exactly what a planted instruction would ask for.
  if (toolName === UPLOAD_TOOL) return 'gate'
  if (GATED_TOOL.test(toolName)) return 'gate'
  return 'allow'
}

// Sessions whose current turn has read untrusted web content.
const taintedSessions = new Set<string>()
// Sessions the user chose to trust for the remainder of the current turn.
const trustedForTurn = new Set<string>()

/** A web read happened (or is about to) — taint this turn. */
export function markTainted(sessionId: string): void {
  taintedSessions.add(sessionId)
}

/** New turn: forget both taint and any per-turn trust. */
export function clearTurn(sessionId: string): void {
  taintedSessions.delete(sessionId)
  trustedForTurn.delete(sessionId)
}

/**
 * A prompt went in. The person's starts a new turn; "Until done" sending the agent on does not: what it
 * read from the web before that is as untrusted as it was, and nobody looked at it in between. A yes the
 * person gave for the rest of the turn ends all the same.
 */
/** `fromWatch`: this chat works on an Apple Watch message, which nobody checked the page for either. */
export function promptSubmitted(sessionId: string, prompt: unknown, fromWatch = false): void {
  if (fromWatch || (typeof prompt === 'string' && (isUntilDoneMessage(prompt) || carriesWatchMessage(prompt))))
    trustedForTurn.delete(sessionId)
  else clearTurn(sessionId)
}

/** User approved everything for the rest of this turn. */
export function trustTurn(sessionId: string): void {
  trustedForTurn.add(sessionId)
}

export function isTainted(sessionId: string): boolean {
  return taintedSessions.has(sessionId)
}

export type GateNeed = 'allow' | 'ask'

/**
 * Pure: given the current taint/trust state, does this tool call need a human
 * tap before it runs? Only gated tools, only in a tainted-and-not-yet-trusted
 * turn. Everything else is `allow`.
 */
export function gateDecision(sessionId: string, toolName: string): GateNeed {
  if (classifyTool(toolName) !== 'gate') return 'allow'
  if (!taintedSessions.has(sessionId)) return 'allow'
  if (trustedForTurn.has(sessionId)) return 'allow'
  return 'ask'
}

/** A text on a card that decides something is never cut without saying so. */
const cut = (t: string, max: number): string =>
  t.length > max
    ? `${t.slice(0, max)}\n… ${t.length - max} more characters are not shown here.`
    : t

const MAIL = /__mail_/

/**
 * A card's text with nothing hidden or turned round in it (security review, 2026-12-27: a right-to-left
 * mark made a command read as another one). Lines and tabs stay. An email keeps what emoji are made of.
 */
export function cardText(toolName: string, text: string): string {
  const mail = MAIL.test(toolName)
  return (mail ? text.replace(/\r\n/g, '\n') : text)
    .split(
      mail
        ? /([\n\t\u00a0]|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}0-9#*])\ufe0f|(?<=[\p{Extended_Pictographic}\p{Emoji_Modifier}\ufe0f])\u200d(?=\p{Extended_Pictographic}))/u
        : /([\n\t])/
    )
    .map((part, i) => (i % 2 ? part : visible(part)))
    .join('')
}

/** A short, human-readable preview of what the gated tool would do. */
export const toolPreview = (toolName: string, input: unknown): string =>
  cardText(toolName, previewOf(toolName, input))

function previewOf(toolName: string, input: unknown): string {
  const o = (input ?? {}) as Record<string, unknown>
  const s = (v: unknown): string => (typeof v === 'string' ? v : '')
  // The whole script (up to 20,000 characters): the approval shows a plain line from its first real
  // command and the full text behind "Show all".
  if (toolName === 'Bash') return cut(s(o.command), 20_000) || '(shell command)'
  if (toolName === 'Write') return `Write ${s(o.file_path) || '(file)'}`
  if (toolName === 'Edit' || toolName === 'MultiEdit') return `Edit ${s(o.file_path) || '(file)'}`
  if (toolName === 'NotebookEdit') return `Edit ${s(o.notebook_path) || '(notebook)'}`
  if (toolName === 'mcp__cove-browser__mail_send') {
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : [])
    const files = list(o.attachments).map((p) => p.split('/').pop())
    return [
      `Send email${o.from ? ` from ${s(o.from)}` : ''} to ${list(o.to).join(', ') || '(recipients)'}`,
      list(o.cc).length ? `Cc ${list(o.cc).join(', ')}` : '',
      list(o.bcc).length ? `Bcc ${list(o.bcc).join(', ')}` : '',
      `Subject: ${s(o.subject)}`,
      files.length ? `Attached: ${files.join(', ')}` : '',
      '',
      cut(s(o.body), 8000)
    ]
      .filter((l, i, a) => l || (i > 0 && a[i - 1]))
      .join('\n')
  }
  // The hooks and the permission prompt look at the page first (`uploadCard`) and say more.
  if (toolName === UPLOAD_TOOL) return uploadPreview(o)
  if (toolName === 'mcp__cove-browser__mail_draft')
    return cut(
      `Save unsent draft${o.from ? ` from ${s(o.from)}` : ''} to ${Array.isArray(o.to) ? o.to.join(', ') : '(recipients)'}: ${s(o.subject)}`,
      2000
    )
  if (toolName === 'mcp__cove-browser__mail_draft_many') {
    const list = Array.isArray(o.drafts) ? (o.drafts as Record<string, unknown>[]) : []
    const lines = list.map((d) => 
        `${Array.isArray(d.to) ? d.to.join(', ') : '(no recipient)'}: ${s(d.subject)}`
    )
    return cut(`Save ${list.length} unsent drafts:\n${lines.join('\n')}`, 4000)
  }
  // Ask mode can prompt for any tool; show the most telling argument.
  const pick =
    o.command ?? o.url ?? o.query ?? o.pattern ?? o.prompt ?? o.description ?? o.file_path
  // A command (Monitor runs one too) is shown whole, like Bash's.
  if (typeof pick === 'string' && pick.trim())
    return `${toolName}: ${cut(pick, pick === o.command ? 20_000 : 2000)}`
  return toolName
}
