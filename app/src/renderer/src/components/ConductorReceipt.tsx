import { ReviewChip } from './ReviewChip'
import { useEffect, useState } from 'react'
import { AgentIcon } from './AgentIcon'
import {
  agentTopic,
  ticketLabel,
  titleWithoutKey,
  trackerKey,
  type ConductorSession
} from '../../../shared/conductor'

/** What a Conductor routing call pointed at, read from its input and its result. */
export interface ReceiptRef {
  chatId?: string
  ticket?: number
  /** The title given in the call (a new agent's, or a rename's new one). */
  title?: string
  /** What an agent was called before a rename (from the result). */
  from?: string
  how?: string
}

/** The agent a receipt names, looked up by id so a later rename or close shows. */
export function findAgent(
  sessions: ConductorSession[],
  ref: ReceiptRef
): ConductorSession | undefined {
  return (
    (ref.chatId ? sessions.find((x) => x.chatId === ref.chatId) : undefined) ??
    (ref.ticket != null ? sessions.find((x) => x.ticket === ref.ticket) : undefined)
  )
}

export function useAgents(workspaceId: string): ConductorSession[] | null {
  const [sessions, setSessions] = useState<ConductorSession[] | null>(null)
  useEffect(() => {
    let live = true
    const load = (): void => {
      void window.cove.conductorGet(workspaceId).then((c) => {
        if (live && c) setSessions(c.sessions)
      })
    }
    load()
    const off = window.cove.onConductorChanged((p) => p.workspaceId === workspaceId && load())
    return () => {
      live = false
      off?.()
    }
  }, [workspaceId])
  return sessions
}

/** The agent's name in a receipt: its icon, its title and its number chip; opens it on click. */
export function AgentName({
  agent,
  fallback
}: {
  agent?: ConductorSession
  fallback?: string
}): React.JSX.Element {
  if (!agent)
    return (
      <span className="easy-receipt-agent plain" data-testid="receipt-agent">
        <span className="easy-receipt-title">{fallback || 'an agent'}</span>
      </span>
    )
  const key = trackerKey(agent.title)
  const closed = agent.status === 'closed'
  return (
    <button
      type="button"
      className="easy-receipt-agent"
      data-testid="receipt-agent"
      data-chat={agent.chatId}
      title={agent.title}
      onClick={() =>
        window.dispatchEvent(
          new CustomEvent('cove:conductor-inspect', { detail: { chatId: agent.chatId } })
        )
      }
    >
      <AgentIcon topic={agentTopic(agent)} size={16} />
      <span className="easy-receipt-title">{titleWithoutKey(agent.title) || 'Untitled'}</span>
      {(key || agent.ticket != null) && (
        <span className="easy-receipt-chip">
          {key ?? (agent.ticket != null ? ticketLabel(agent.ticket) : '')}
          {key && agent.ticket != null ? ` · ${ticketLabel(agent.ticket)}` : ''}
        </span>
      )}
      {closed && <span className="easy-receipt-closed">closed</span>}
      <ReviewChip review={agent.review} />
    </button>
  )
}

/** The message under the header: one quiet line, the whole text on a click. */
export function ReceiptPreview({ text }: { text: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <button
      type="button"
      className={`easy-receipt-preview${open ? ' open' : ''}`}
      data-testid="receipt-preview"
      onClick={() => setOpen((v) => !v)}
      title={open ? 'Show less' : 'Show all'}
    >
      {text}
    </button>
  )
}
