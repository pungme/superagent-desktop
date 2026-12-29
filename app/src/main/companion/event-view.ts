import { isStatusTool } from '../../shared/agent-status'
import type { PhoneQuiet } from '../../shared/quiet-turns'
import type { WireEvent } from '../../shared/companion-protocol'

const HIDDEN = { kind: 'hidden' } as never

/**
 * An event as a phone gets it, live, caught up or read back (history-rpc.ts). Superagent's notices go
 * as their one human line; quiet replies, a wake-up turn's steps and a worker's agent_status call (its
 * ask reaches the phone on the agent's card) as `hidden`, never dropped: the phone reads a missing
 * number as a gap. No phone draws `hidden`. Events must come in order: `quiet` remembers the turn.
 */
export function eventForPhone(quiet: PhoneQuiet, event: WireEvent): WireEvent {
  const v = quiet.view(event.chatId, event.data)
  if (v === 'hidden') return { ...event, data: HIDDEN }
  if (v !== 'as-is') return { ...event, data: { kind: 'notice', text: v.notice } }
  const d = event.data
  return d.kind === 'tool' && (d.agentStatus || isStatusTool(d.name))
    ? { ...event, data: HIDDEN }
    : event
}
