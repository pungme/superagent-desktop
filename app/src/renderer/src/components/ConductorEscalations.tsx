import { useEffect, useState } from 'react'
import type { ConductorState } from '../../../preload'
import { ticketLabel, titleWithoutKey, trackerKey } from '../../../shared/conductor'
import { ApprovalWhat } from './ApprovalAsk'

/**
 * Inside a project's Main chat: the sessions that are waiting on you, with what they ask and
 * Approve / Deny, so a worker's question reaches you where you are already writing. Nothing
 * shows while no session waits, and nothing shows in any chat that is not a Main.
 */
export function ConductorEscalations({
  workspaceId,
  chatId
}: {
  workspaceId: string
  chatId: string
}): React.JSX.Element | null {
  const [state, setState] = useState<ConductorState | null>(null)
  useEffect(() => {
    const look = (): void => void window.cove.conductorGet(workspaceId).then(setState)
    look()
    return window.cove.onConductorChanged((p) => p.workspaceId === workspaceId && look())
  }, [workspaceId])
  if (!state || state.chatId !== chatId) return null
  const asking = state.sessions.filter((s) => s.status === 'needs-you' && s.approval)
  if (!asking.length) return null
  return (
    <div className="cd-escalations" data-testid="conductor-escalations">
      {asking.map((s) => (
        <div key={s.chatId} className="cd-esc has-what">
          <div className="cd-esc-text">
            <ApprovalWhat
              compact
              approval={s.approval!}
              lead={
                <>
                  {trackerKey(s.title) && <b className="cd-esc-key">{trackerKey(s.title)}</b>}
                  {trackerKey(s.title) ? ' ' : ''}
                  <b>{titleWithoutKey(s.title) || 'An agent'}</b>
                  {s.ticket != null && <span className="cd-num"> {ticketLabel(s.ticket)}</span>}
                </>
              }
            />
          </div>
          <span className="cd-esc-btns">
            <button
              onClick={() =>
                void window.cove.conductorAnswer(workspaceId, s.approval!.requestId, true)
              }
            >
              Approve
            </button>
            <button
              onClick={() =>
                void window.cove.conductorAnswer(workspaceId, s.approval!.requestId, false)
              }
            >
              Deny
            </button>
            <button
              className="cd-esc-inspect"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('cove:conductor-inspect', { detail: { chatId: s.chatId } })
                )
              }
            >
              Inspect
            </button>
          </span>
        </div>
      ))}
    </div>
  )
}
