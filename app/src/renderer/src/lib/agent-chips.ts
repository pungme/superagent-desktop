/**
 * An agent card dropped onto the Conductor's message box becomes a chip there: "#232 Reference
 * video stats everywhere". The chip is plain text in the textarea (drawn as a pill by the
 * mention layer, lib/mention-pills), and the message that is sent names the agent the way the
 * Conductor itself does, so "tell this one to stop" reaches the right agent.
 */
import { agentName, agentRef, titleWithoutKey } from '../../../shared/conductor'

/** The drag's own type, beside the list's `application/x-superagent-agent` (groups). */
export const AGENT_REF_MIME = 'application/x-superagent-agent-ref'

export interface AgentChip {
  /** What the message box shows: id and title, on one line, never longer than ~56 characters. */
  label: string
  /** What the Conductor receives in its place. */
  sent: string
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
  return { label, sent }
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
