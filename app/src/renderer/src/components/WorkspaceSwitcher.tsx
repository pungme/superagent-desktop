import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpacesState } from '../../../preload'
import './workspace-switcher.css'

/**
 * The person's workspaces (work, hobby…), at the top of the sidebar. Only the one on screen shows
 * its projects, chats, agents and notifications. Called "workspace" in words; the code says Space
 * because a "workspace" here is already a project.
 */
export function WorkspaceSwitcher(): React.JSX.Element | null {
  const [st, setSt] = useState<SpacesState | null>(null)
  const [open, setOpen] = useState(false)
  // 'new' = typing a new name; an id = renaming that one.
  const [edit, setEdit] = useState<string | 'new' | null>(null)
  const [name, setName] = useState('')
  const root = useRef<HTMLDivElement>(null)

  const load = useCallback(() => {
    void window.cove.spacesList().then(setSt)
  }, [])
  useEffect(() => {
    load()
    return window.cove.onSpacesChanged(load)
  }, [load])

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('mousedown', away, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('mousedown', away, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [open])

  function close(): void {
    setOpen(false)
    setEdit(null)
  }

  if (!st) return null
  const current = st.spaces.find((s) => s.id === st.active) ?? st.spaces[0]

  const commit = async (): Promise<void> => {
    const n = name.trim()
    if (edit === 'new') {
      if (n) setSt(await window.cove.spacesCreate(n, true))
    } else if (edit && n) {
      setSt(await window.cove.spacesRename(edit, n))
    }
    close()
  }

  return (
    <div className="ws-switch" ref={root}>
      <button
        className="ws-switch-btn"
        data-testid="workspace-switcher"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Switch workspace"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="ws-switch-name">{current?.name ?? 'Workspace'}</span>
        <svg viewBox="0 0 10 10" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 3.5 5 6.5 8 3.5" />
        </svg>
      </button>
      {open && (
        <div className="ws-switch-menu" role="menu" data-testid="workspace-menu">
          <div className="ws-switch-label">Workspaces</div>
          {st.spaces.map((s) =>
            edit === s.id ? (
              <input
                key={s.id}
                className="ws-switch-input"
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void commit()
                  if (e.key === 'Escape') setEdit(null)
                }}
                onBlur={() => void commit()}
              />
            ) : (
              <div key={s.id} className={`ws-switch-row ${s.id === st.active ? 'on' : ''}`}>
                <button
                  className="ws-switch-pick"
                  role="menuitemradio"
                  aria-checked={s.id === st.active}
                  onClick={async () => {
                    if (s.id !== st.active) setSt(await window.cove.spacesSwitch(s.id))
                    close()
                  }}
                >
                  <span className="ws-switch-check">{s.id === st.active ? '✓' : ''}</span>
                  <span className="ws-switch-rowname">{s.name}</span>
                </button>
                <button
                  className="ws-switch-mini"
                  title="Rename"
                  aria-label={`Rename ${s.name}`}
                  onClick={() => {
                    setName(s.name)
                    setEdit(s.id)
                  }}
                >
                  Rename
                </button>
                {st.spaces.length > 1 && (
                  <button
                    className="ws-switch-mini"
                    title="Delete"
                    aria-label={`Delete ${s.name}`}
                    onClick={async () => {
                      if (
                        window.confirm(
                          `Delete the workspace "${s.name}"? Its projects move to "${st.spaces.find((x) => x.id !== s.id)?.name}" (nothing is deleted).`
                        )
                      )
                        setSt(await window.cove.spacesDelete(s.id))
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
            )
          )}
          {edit === 'new' ? (
            <input
              className="ws-switch-input"
              autoFocus
              placeholder="Name, e.g. WePush"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void commit()
                if (e.key === 'Escape') setEdit(null)
              }}
              onBlur={() => void commit()}
            />
          ) : (
            <button
              className="ws-switch-new"
              onClick={() => {
                setName('')
                setEdit('new')
              }}
            >
              + New workspace…
            </button>
          )}
        </div>
      )}
    </div>
  )
}
