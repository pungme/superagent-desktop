import { useEffect, useState } from 'react'
import { askRemoveConductor } from '../lib/remove-conductor'
import { openConductor } from '../lib/open-conductor'
import './conductor-projects.css'

/**
 * Settings → Conductor → Conductors: every project with a Conductor, with its agent count, an Open
 * and a Remove… (the same confirm sheet as the sidebar card's menu). Follows changes live.
 */
export function ConductorProjects({ onOpen }: { onOpen?: () => void }): React.JSX.Element {
  const [rows, setRows] = useState<{ workspaceId: string; name: string; total: number }[] | null>(
    null
  )
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.cove
        .conductorOverview()
        .then(
          (r) =>
            alive &&
            setRows(r.map(({ workspaceId, name, total }) => ({ workspaceId, name, total })))
        )
        .catch(() => alive && setRows([]))
    }
    load()
    const off = window.cove.onConductorChanged(load)
    return () => {
      alive = false
      off()
    }
  }, [])
  if (!rows) return <div className="cprj-loading" />
  if (rows.length === 0)
    return (
      <p className="cprj-empty" data-testid="conductor-projects-empty">
        No project has a Conductor. Start one from a project&rsquo;s right-click menu.
      </p>
    )
  return (
    <div className="cprj" data-testid="conductor-projects">
      {rows.map((r) => (
        <div key={r.workspaceId} className="cprj-row" data-ws={r.workspaceId}>
          <span className="cprj-name">{r.name}</span>
          <span className="cprj-count">
            {r.total} {r.total === 1 ? 'agent' : 'agents'}
          </span>
          <button
            className="cprj-btn"
            onClick={() => {
              onOpen?.()
              void openConductor(r.workspaceId)
            }}
          >
            Open
          </button>
          <button
            className="cprj-btn cprj-remove"
            data-testid="conductor-projects-remove"
            onClick={() => askRemoveConductor(r.workspaceId)}
          >
            Remove…
          </button>
        </div>
      ))}
    </div>
  )
}
