/**
 * Slash commands typed into a Conductor's message box (2026-12-04: the person typed /compact and
 * Main, which only ever sees it behind its state block, answered "it is a built-in command, type
 * it yourself"). One parser for the window, the phone's sends and main:
 * - `/compact [instructions]` is real: it reaches the Claude CLI bare (no state block, no recap in
 *   front of it, or the CLI sees ordinary text) and compacts Main's conversation;
 * - the other built-ins of Claude Code get a short true answer here, and never reach the model;
 * - anything else that is not a known command (a path, "/tmp", a skill) is ordinary text.
 */

export type ConductorSlash =
  | { kind: 'compact'; instructions: string }
  | { kind: 'local'; name: string; reply: string }

/** Built-ins of Claude Code a person may type; none of them can run inside the Conductor's box. */
const BUILTINS = new Set([
  'clear', 'help', 'model', 'cost', 'context', 'resume', 'init', 'review', 'config', 'status',
  'memory', 'login', 'logout', 'doctor', 'agents', 'mcp', 'permissions', 'rewind', 'export',
  'vim', 'usage', 'exit', 'quit', 'bug', 'add-dir', 'hooks', 'ide', 'terminal-setup', 'theme',
  'todos', 'stats', 'plan', 'fast', 'rename'
])

export const COMPACT_NOTICE = 'Compacted: kept notes, open promises and the agent list'
export const COMPACTING_NOTICE = 'Compacting the conversation…'
export const COMPACT_QUEUED_NOTICE = 'Compacting as soon as this turn ends.'

export const HELP_REPLY =
  'In the Conductor’s box: /compact [instructions] compacts its conversation (notes, open promises and the agent list are kept); /help shows this. Other slash commands are not available here: /clear would wipe what it knows about your agents, so use /compact instead.'

function replyFor(name: string): string {
  if (name === 'clear')
    return '/clear is not available in the Conductor: it would wipe what it knows about your agents. /compact frees the space and keeps its notes, open promises and the agent list.'
  if (name === 'help') return HELP_REPLY
  return `/${name} is not available in the Conductor’s box. /compact [instructions] is; /help lists what works here.`
}

/** The command a message is, or null when it is ordinary text. Whole-message only. */
export function parseConductorSlash(raw: string): ConductorSlash | null {
  const t = (raw ?? '').trim()
  if (!t.startsWith('/')) return null
  const m = /^\/([A-Za-z][A-Za-z0-9-]*)(?:\s+([\s\S]*))?$/.exec(t)
  if (!m) return null
  const name = m[1].toLowerCase()
  if (name === 'compact') return { kind: 'compact', instructions: (m[2] ?? '').trim() }
  if (!BUILTINS.has(name)) return null
  return { kind: 'local', name, reply: replyFor(name) }
}

/** The text that goes to the CLI for a compact: exactly the command, nothing in front. */
export function compactText(c: { instructions: string }): string {
  return c.instructions ? `/compact ${c.instructions}` : '/compact'
}

/** True for a message the CLI must see bare (a leading /compact), so nothing is put in front. */
export function isBareCompact(text: string): boolean {
  return /^\s*\/compact(\s|$)/.test(text ?? '')
}

function k(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)
}

/** The one quiet line after a compact; sizes only when the CLI reported them. */
export function compactedLine(pre?: number, post?: number): string {
  if (typeof pre === 'number' && pre > 0 && typeof post === 'number' && post > 0)
    return `${COMPACT_NOTICE} (context ${k(pre)} → ${k(post)} tokens)`
  if (typeof pre === 'number' && pre > 0) return `${COMPACT_NOTICE} (was ${k(pre)} tokens)`
  return COMPACT_NOTICE
}
