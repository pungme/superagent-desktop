/**
 * An agent card dropped onto the Conductor's message box becomes an attachment above the box, like
 * a dropped picture or file: its icon, id, title and state dot, with an ×. What is sent names each
 * attached agent the way the Conductor itself does, one line each at the top of the message
 * (`withAgents`), so "tell this one to stop" reaches the right agent and the bubble (and the phone)
 * can draw them as chips again. A saved draft keeps them the same way (`takeAgents` reads them back).
 */
import { agentName, agentRef, titleWithoutKey } from '../../../shared/conductor'

/** The drag's own type, beside the list's `application/x-superagent-agent` (groups). */
export const AGENT_REF_MIME = 'application/x-superagent-agent-ref'

export interface AgentChip {
  /** What the message box shows: id and title, on one line, never longer than ~56 characters. */
  label: string
  /** What the Conductor receives in its place. */
  sent: string
  /** The agent's number, key and whole title, so the attachment can find it live (state, icon). */
  ticket?: number | null
  key?: string | null
  title?: string
}

type AgentLike = { title: string; ticket: number | null; key?: string | null }

const MAX_TITLE = 44

/** The chip for an agent, or null when it has no id to name it by. */
export function agentChip(s: AgentLike): AgentChip | null {
  const ref = agentRef(s)
  const name = agentName(s)
  if (!ref || !name) return null
  const full = titleWithoutKey(s.title).replace(/\s+/g, ' ').trim()
  let title = full
  if (title.length > MAX_TITLE) {
    const cut = title.slice(0, MAX_TITLE).replace(/\s+\S*$/, '')
    title = (cut || title.slice(0, MAX_TITLE)).replace(/[.,;:!?\s]+$/, '') + '…'
  }
  // Always a space inside, which is what tells a chip from an @file token (lib/mention-pills).
  const label = title ? `${ref} ${title}` : `agent ${ref}`
  const sent = full ? `agent ${name} "${full.replace(/"/g, "'")}"` : `agent ${name}`
  return { label, sent, ticket: s.ticket, key: s.key || null, title: full }
}

/** Add a chip to the attached agents, once: the same agent dropped twice stays one chip. */
export function attachAgent(list: AgentChip[], chip: AgentChip): AgentChip[] {
  return list.some((c) => c.sent === chip.sent) ? list : [...list, chip]
}

/** The message that is sent: each attached agent on its own line, then what was typed. */
export function withAgents(text: string, agents: AgentChip[]): string {
  if (agents.length === 0) return text
  const head = agents.map((a) => a.sent).join('\n')
  return text.trim() ? `${head}\n${text}` : head
}

/**
 * The other way round, for a draft coming back: agent lines at the top become chips again, the
 * rest is the text. A message that does not start with one is left whole.
 */
export function takeAgents(text: string): { agents: AgentChip[]; text: string } {
  const lines = text.split('\n')
  const agents: AgentChip[] = []
  let i = 0
  for (; i < lines.length; i++) {
    const line = lines[i].trim()
    const parts = splitAgentRefs(line)
    if (parts.length !== 1 || typeof parts[0] === 'string') break
    const { key, ticket, title } = parts[0].ref
    const chip = agentChip({ title, ticket, key })
    if (!chip) break
    agents.push({ ...chip, sent: line })
  }
  if (agents.length === 0) return { agents, text }
  return {
    agents,
    text: lines
      .slice(i)
      .join('\n')
      .replace(/^\s*\n/, '')
  }
}

/**
 * A sent message's agent lines at the top, apart from the rest, so the bubble shows them as a row
 * of attachments above the words. `lead` is empty when the message does not start with one.
 */
export function leadingAgentRefs(text: string): { lead: AgentRefMatch[]; rest: string } {
  const lines = text.split('\n')
  const lead: AgentRefMatch[] = []
  let i = 0
  for (; i < lines.length; i++) {
    const parts = splitAgentRefs(lines[i].trim())
    if (parts.length !== 1 || typeof parts[0] === 'string') break
    lead.push(parts[0].ref)
  }
  return {
    lead,
    rest: lead.length
      ? lines
          .slice(i)
          .join('\n')
          .replace(/^\s*\n/, '')
      : text
  }
}

/** The agent being dragged right now, so a drop target can name it while it hovers. */
let dragged: AgentChip | null = null
export const draggedAgent = (): AgentChip | null => dragged
export function setDraggedAgent(chip: AgentChip | null): void {
  dragged = chip
}

/**
 * Put a chip into the text at the caret, with a space on each side where there is none, and say
 * where the caret goes after it.
 */
export function insertChip(
  text: string,
  at: number,
  label: string
): { text: string; caret: number } {
  const pos = Math.max(0, Math.min(at, text.length))
  const before = text.slice(0, pos)
  const after = text.slice(pos)
  const lead = before === '' || /\s$/.test(before) ? '' : ' '
  const trail = /^\s/.test(after) ? '' : ' '
  const out = before + lead + label + trail + after
  return { text: out, caret: before.length + lead.length + label.length + 1 }
}

/** An `agent WD-516 (#251) "title"` reference found in a sent message (what `agentChip().sent` writes). */
export interface AgentRefPart {
  ref: AgentRefMatch
}
export interface AgentRefMatch {
  /** The tracker key ("WD-516"), when the reference has one. */
  key: string | null
  /** The Conductor's number (251), when the reference has one. */
  ticket: number | null
  /** The title as it was written, quotes and all removed; '' when there is none. */
  title: string
}

const AGENT_REF_RE =
  /(^|[\s(])agent ([A-Z][A-Z0-9]{1,9}-\d{1,6})(?: \(#(\d{1,6})\))?(?: "([^"\n]*)")?|(^|[\s(])agent #(\d{1,6})(?: "([^"\n]*)")?/g

/**
 * Split a sent message into plain text and the agent references the drop wrote into it, so the
 * bubble can draw them as chips. The text itself is untouched (the model gets all of it).
 */
export function splitAgentRefs(text: string): Array<string | AgentRefPart> {
  const out: Array<string | AgentRefPart> = []
  let last = 0
  for (const m of text.matchAll(AGENT_REF_RE)) {
    const lead = (m[1] ?? m[5] ?? '').length
    const start = (m.index ?? 0) + lead
    if (start > last) out.push(text.slice(last, start))
    const key = m[2] ?? null
    const num = m[3] ?? m[6]
    out.push({
      ref: { key, ticket: num ? Number(num) : null, title: m[4] ?? m[7] ?? '' }
    })
    last = (m.index ?? 0) + m[0].length
  }
  if (last === 0 && out.length === 0) return [text]
  if (last < text.length) out.push(text.slice(last))
  return out
}
