import type React from 'react'
import { agentRef, agentTopic, type ConductorSession } from '../../../shared/conductor'
import './agent-ref.css'

type RefOf = Pick<ConductorSession, 'title' | 'ticket' | 'key'> & Partial<ConductorSession>

/**
 * An agent's id as a small pill after its topic icon: the ticket it belongs to ("WD-299"), tinted
 * like its icon, or the Conductor's own number ("#142") in neutral grey when it has no ticket. The
 * same id the Conductor uses when it names the agent. Never cut: the title gives way.
 */
export function AgentRef({
  s,
  className = ''
}: {
  s: RefOf
  className?: string
}): React.JSX.Element | null {
  const ref = agentRef(s)
  if (!ref) return null
  const keyed = !ref.startsWith('#')
  const topic = keyed && s.chatId ? agentTopic(s as ConductorSession) : ''
  return (
    <span
      className={`ar-pill${keyed ? ` keyed ${topic}` : ' num'}${className ? ` ${className}` : ''}`}
      data-testid="agent-ref"
      title={
        keyed
          ? `Ticket ${ref}${s.ticket != null ? ` · the Conductor's #${s.ticket}` : ''}`
          : 'The number the Conductor uses for this agent'
      }
    >
      {ref}
    </span>
  )
}

/**
 * One width for every pill in a list, from its longest id, so the titles after them line up.
 * Set on the list; `.ar-pill` reads `--ar-ch`.
 */
export function refColumn(sessions: RefOf[]): React.CSSProperties {
  const longest = sessions.reduce((n, s) => Math.max(n, agentRef(s).length), 0)
  return { ['--ar-ch' as string]: String(Math.max(3, Math.min(longest, 12))) }
}
