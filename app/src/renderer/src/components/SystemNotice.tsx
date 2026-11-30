import { useEffect, useState } from 'react'
import { describeNotice, type NoticeView } from '../../../shared/system-notice'
import { noticeLine } from '../../../shared/quiet-turns'
import type { ConductorSession } from '../../../shared/conductor'
import './system-notice.css'

/**
 * What Superagent itself says to an agent ("[Superagent] … went idle…") shows as one quiet line
 * in the Conductor's voice ("Let me check on the agents…", "#212 finished, let me look"), not as
 * the person's bubble and never as the instruction itself. A click opens the agent it is about.
 * It is not a message of the person's, so it has no reply, pin or edit.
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

/** A quiet check folded into its line (shared/quiet-turns.ts checkedLine). */
const FOLDED = /^Checked\b.* at .+, nothing new/

function openAgent(agent: ConductorSession): void {
  window.dispatchEvent(
    new CustomEvent('cove:conductor-inspect', { detail: { chatId: agent.chatId } })
  )
}

export function SystemNoticeRow({
  text,
  line,
  workspaceId,
  at,
  timeLabel
}: {
  text: string
  /** The line to draw (shared/quiet-turns.ts); worked out from `text` when absent. */
  line?: string
  workspaceId?: string
  at: number | null
  timeLabel: string
}): React.JSX.Element {
  const v = describeNotice(text)
  const agent = agentFor(v, useProjectAgents(workspaceId))
  const words = line ?? noticeLine(text)
  // One quiet line in the Conductor's voice. The instruction behind it is the model's, never
  // drawn (2026-12-01: a whole heartbeat prompt showed on the phone).
  return (
    <div className={`sn-row sn-${v.kind}`} data-testid="system-notice" data-kind={v.kind}>
      <div className="sn-line">
        <svg className="sn-glyph" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
          <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="8" cy="8" r="2" fill="currentColor" />
        </svg>
        <span
          className={`sn-label${agent ? ' sn-open' : ''}`}
          data-testid="system-notice-label"
          title={words}
          onClick={agent ? () => openAgent(agent) : undefined}
        >
          {words}
        </span>
        {/* A folded check says its own time ("Checked … at 23:56, nothing new"). */}
        {at !== null && !FOLDED.test(words) && (
          <span className="sn-time" title={new Date(at).toLocaleString()}>
            {timeLabel}
          </span>
        )}
      </div>
    </div>
  )
}
