import type { ConductorSession } from '../../../shared/conductor'
import { deleteAgent, deleteTip } from '../lib/delete-agent'
import './delete-agent.css'

/**
 * The trash on a card's hover toolbar (full list) and beside a compact card's ⋯ (compact column). A running agent's stays
 * visible but off, with the reason as its tooltip (aria-disabled, so the tooltip still shows).
 */
export function DeleteAgentButton({
  workspaceId,
  s,
  running,
  variant = 'bar'
}: {
  workspaceId: string
  s: ConductorSession
  running: boolean
  /** 'bar': in the full card's hover toolbar; 'card': a compact card's own, beside its ⋯. */
  variant?: 'bar' | 'card'
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={`cr-act quiet-danger${variant === 'card' ? ' cr-del' : ''}`}
      data-tip={deleteTip(running)}
      aria-label={running ? 'Delete agent (stop it first)' : 'Delete agent'}
      aria-disabled={running || undefined}
      data-testid="conductor-delete"
      onClick={(e) => {
        e.stopPropagation()
        if (running) return
        void deleteAgent(workspaceId, s.chatId, s.title)
      }}
    >
      <svg
        viewBox="0 0 16 16"
        width="13"
        height="13"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M2.5 4.5h11M6 4.5V3h4v1.5M4 4.5l.6 8a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8M6.8 7v4M9.2 7v4" />
      </svg>
    </button>
  )
}
