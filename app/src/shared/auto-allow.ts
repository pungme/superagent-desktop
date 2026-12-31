/**
 * Auto-allow (2026-12-15, "can we have a mode where it automatic accepts all please this is so
 * annoying"): a per-Conductor switch that answers Allow for every permission prompt of that
 * project's agents, at once, with one quiet line in Main's chat. The rules and words; no Electron.
 *
 * Only Claude Code's own permission prompts (a command, an edit, a tool the agent's mode asks
 * about) are answered. Superagent's own asks (turning on computer use, a saved login, mail,
 * deleting a chat, the prompt-injection gate, moving to the person's browser) never come here,
 * and the tools below stay the person's even when they arrive as a plain permission prompt.
 */

/** Tools a yes is never given to automatically: the Mac's mouse and keys, saved logins, the phone
 *  as a remote, and mail that leaves the Mac. */
const FLOOR = [
  /^mcp__cove-browser__computer_/,
  /^mcp__cove-browser__sign_in$/,
  /^mcp__cove-browser__logins_/,
  /^mcp__cove-browser__(run_with_key|ask_for_key)$/,
  /^mcp__cove-browser__mail_send$/,
  /^mcp__cove-browser__browser_ask_user$/,
  /^mcp__cove-browser__app_(delete_chat|send_message|stop_chat)$/,
  /^mcp__cove-browser__apps_(create|delete|check|undo|change)$/,
  /remote/i
]

/** Why this request is never auto-allowed, or null when the switch may answer it. */
export function autoAllowFloor(
  toolName: string,
  opts: { macOnly?: boolean; login?: boolean } = {}
): string | null {
  if (/run_with_key|ask_for_key/.test(toolName)) return 'a key'
  if (opts.login) return 'a saved login'
  if (opts.macOnly) return 'only at the Mac'
  if (/^mcp__cove-browser__computer_/.test(toolName)) return 'computer use'
  if (/sign_in|logins_/.test(toolName)) return 'a saved login'
  if (/remote/i.test(toolName)) return 'phone remote control'
  if (FLOOR.some((r) => r.test(toolName))) return 'asks you every time'
  return null
}

/**
 * Why a card is still on screen while Auto-allow is on, in the person's words, or null when the
 * switch would have answered it. `kind` is the gate's kind (hooks.ts ApprovalKind): the
 * prompt-injection check ('guardrail') fires when the turn read web or email content, and is never
 * skipped, since a page may have planted the command.
 */
export function heldReason(
  kind: string,
  toolName: string,
  opts: { macOnly?: boolean; login?: boolean } = {}
): string | null {
  if (kind === 'guardrail')
    return 'This agent just read web or email content, or an agent’s page, so Superagent checks what it does next. Auto-allow never skips that check.'
  if (kind !== 'permission' && kind !== 'login')
    return "This is Superagent's own question, not a command prompt. Auto-allow does not answer it."
  const f = autoAllowFloor(toolName, { ...opts, login: opts.login || kind === 'login' })
  return f ? `Auto-allow never answers this one (${f}).` : null
}

/** The quiet line in Main's chat: "Auto-allowed: #255 cat server.ini and …". */
export function autoAllowLine(who: string, preview: string): string {
  const one = preview.replace(/\s+/g, ' ').trim()
  const cut = one.length > 90 ? one.slice(0, 89).trimEnd() + '…' : one
  return `Auto-allowed${who ? ` for ${who}` : ''}: ${cut || 'a permission request'}`
}

/** A chat line this switch wrote: drawn as a quiet notice row, never a bubble. */
export function isAutoAllowLine(text: string | undefined): boolean {
  return !!text && /^Auto-allowed( for [^:]{1,40})?: /.test(text)
}

/** The kv key listing the projects whose switch stays on across a restart (main-owned). */
export const AUTO_ALLOW_KEEP_KEY = 'conductor.autoAllowKeep'

/** Parse the kept list; anything odd is an empty list (the switch starts off). */
export function parseKept(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const v = JSON.parse(raw) as unknown
    return Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string' && x.length > 0)
      : []
  } catch {
    return []
  }
}
