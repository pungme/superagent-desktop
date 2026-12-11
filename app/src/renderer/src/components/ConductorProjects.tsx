import { useEffect, useRef, useState } from 'react'
import { askRemoveConductor } from '../lib/remove-conductor'
import { openConductor } from '../lib/open-conductor'
import './conductor-projects.css'

/**
 * Settings → Conductor → Your Conductors: every project with a Conductor, with its agent count and
 * an Open. A quiet ⋯ holds "Remove Conductor from <project>…" (the same confirm sheet as the sidebar
 * card's menu; it only stops the manager, the project, its chats and its agents stay). Follows
 * changes live.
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
        No project has a Conductor yet. To start one, right-click a project in the sidebar and
        choose Start Conductor.
      </p>
    )
  return (
    <>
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
            <RowMenu name={r.name} onRemove={() => askRemoveConductor(r.workspaceId)} />
          </div>
        ))}
      </div>
      <p className="cprj-note">
        Removing a Conductor only takes away the manager. The project, its chats and its agents
        stay.
      </p>
    </>
  )
}

function RowMenu({ name, onRemove }: { name: string; onRemove: () => void }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc, true)
    }
  }, [open])
  return (
    <span className={`settings-account-menu ${open ? 'open' : ''}`} ref={ref}>
      <button
        className="settings-account-more"
        aria-label={`More for ${name}`}
        title="More"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        data-testid="conductor-projects-more"
      >
        <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden>
          <circle cx="3.5" cy="8" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="12.5" cy="8" r="1.3" />
        </svg>
      </button>
      {open && (
        <div className="settings-account-popover" role="menu">
          <button
            role="menuitem"
            className="danger"
            data-testid="conductor-projects-remove"
            onClick={() => {
              setOpen(false)
              onRemove()
            }}
          >
            Remove Conductor from {name}…
          </button>
        </div>
      )}
    </span>
  )
}
