import { useEffect, useState } from 'react'
import { describeNotice, type NoticeView } from '../../../shared/system-notice'
import type { ConductorSession } from '../../../shared/conductor'
import { AgentName } from './ConductorReceipt'
import './system-notice.css'

/**
 * What Superagent itself says to an agent ("[Superagent] … went idle…") shows as a quiet line,
 * not as the person's bubble: a small glyph, what happened, the agent as a chip that opens it,
 * the time, and the raw instruction behind "Details". It is not a message of the person's, so
 * it has no reply, pin or edit.
 */

// One lookup per project for every notice on screen, not one per row.
const agentsOf = new Map<
  string,
  { list: ConductorSession[]; subs: Set<() => void>; off?: () => void }
>()

function useProjectAgents(workspaceId?: string): ConductorSession[] {
  const [, bump] = useState(0)
  useEffect(() => {
    if (!workspaceId) return
    let entry = agentsOf.get(workspaceId)
    if (!entry) {
      const made = { list: [] as ConductorSession[], subs: new Set<() => void>() } as NonNullable<
        ReturnType<typeof agentsOf.get>
      >
      const load = (): void => {
        void window.cove
          .conductorGet(workspaceId)
          .then((c) => {
            if (!c) return
            made.list = c.sessions
            made.subs.forEach((f) => f())
          })
          .catch(() => undefined)
      }
      load()
      made.off = window.cove.onConductorChanged?.((p) => p.workspaceId === workspaceId && load())
      agentsOf.set(workspaceId, made)
      entry = made
    }
    const sub = (): void => bump((n) => n + 1)
    entry.subs.add(sub)
    sub()
    return () => {
      entry!.subs.delete(sub)
      if (!entry!.subs.size) {
        entry!.off?.()
        agentsOf.delete(workspaceId)
      }
    }
  }, [workspaceId])
  return (workspaceId && agentsOf.get(workspaceId)?.list) || []
}

/** The agent a notice is about: by its number when the text has one, else by its title. */
function agentFor(v: NoticeView, list: ConductorSession[]): ConductorSession | undefined {
  return (
    (v.ticket != null ? list.find((s) => s.ticket === v.ticket) : undefined) ??
    (v.title ? list.find((s) => s.title === v.title) : undefined)
  )
}

export function SystemNoticeRow({
  text,
  workspaceId,
  at,
  timeLabel
}: {
  text: string
  workspaceId?: string
  at: number | null
  timeLabel: string
}): React.JSX.Element {
  const v = describeNotice(text)
  const agent = agentFor(v, useProjectAgents(workspaceId))
  const quiet = v.kind === 'keep-going'
  return (
    <div className={`sn-row sn-${v.kind}`} data-testid="system-notice" data-kind={v.kind}>
      <div className="sn-line">
        <svg className="sn-glyph" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="8" cy="8" r="2" fill="currentColor" />
        </svg>
        <span className="sn-text">
          <span className="sn-who">{quiet ? 'Conductor' : 'Superagent noticed:'}</span>
          {v.title && !quiet && <AgentName agent={agent} fallback={v.title} />}
          <span className="sn-label" data-testid="system-notice-label">
            {v.label}
          </span>
        </span>
        {at !== null && (
          <span className="sn-time" title={new Date(at).toLocaleString()}>
            {timeLabel}
          </span>
        )}
      </div>
      <details className="sn-details">
        <summary>Details</summary>
        <pre className="sn-raw">{v.detail}</pre>
      </details>
    </div>
  )
}
