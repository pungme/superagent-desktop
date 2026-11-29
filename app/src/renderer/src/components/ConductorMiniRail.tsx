import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConductorState } from '../../../preload'
import {
  GROUP_LABEL,
  groupOf,
  ticketLabel,
  titleWithoutKey,
  trackerKey,
  type ConductorSession
} from '../../../shared/conductor'

/**
 * The sessions as a slim rail beside Main while a page, file or board takes the big surface:
 * one dot per session (green and turning while it works, amber and pulsing when it needs you),
 * its title on hover. A tap brings the full sessions back with that one inspected.
 */
export function ConductorMiniRail({
  workspaceId,
  onOpen
}: {
  workspaceId: string
  onOpen: (chatId: string) => void
}): React.JSX.Element | null {
  const [state, setState] = useState<ConductorState | null>(null)
  const last = useRef('')
  const load = useCallback(() => {
    void window.cove.conductorGet(workspaceId).then((next) => {
      const json = JSON.stringify(next)
      if (json === last.current) return
      last.current = json
      setState(next)
    })
  }, [workspaceId])
  useEffect(() => {
    load()
    const off = window.cove.onConductorChanged((p) => p.workspaceId === workspaceId && load())
    const t = setInterval(() => !document.hidden && load(), 5000)
    return () => {
      off()
      clearInterval(t)
    }
  }, [workspaceId, load])
  if (!state) return null
  const rank = (s: ConductorSession): number =>
    groupOf(s) === 'needs-you' ? 0 : groupOf(s) === 'working' ? 1 : 2
  const live = state.sessions
    .filter((s) => s.status !== 'closed')
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
  if (live.length === 0) return null
  return (
    <div className="cd-rail" data-testid="conductor-rail" aria-label="Sessions">
      <span className="cd-rail-count">{live.length}</span>
      {live.map((s) => {
        const key = trackerKey(s.title)
        const label = key ? (key.split('-').pop() ?? key) : (titleWithoutKey(s.title)[0] ?? '·')
        return (
          <button
            key={s.chatId}
            className={`cd-dot ${groupOf(s)}`}
            title={`${titleWithoutKey(s.title) || 'Untitled'}${s.ticket != null ? ' ' + ticketLabel(s.ticket) : ''} · ${GROUP_LABEL[groupOf(s)].toLowerCase()}`}
            data-testid="conductor-rail-dot"
            onClick={() => onOpen(s.chatId)}
          >
            <i />
            <span>{label}</span>
          </button>
        )
      })}
    </div>
  )
}
