import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpacesState } from '../../../preload'
import type { SpaceIcon } from '../../../shared/space-icon'
import './workspace-switcher.css'

/** The picture of a workspace: its projects' shared logo, else letters on a colour; Default is neutral. */
function SpaceBadge({
  icon,
  size = 16
}: {
  icon: SpaceIcon | undefined
  size?: number
}): React.JSX.Element {
  const style = { width: size, height: size }
  if (icon?.kind === 'image')
    return (
      <img
        className="ws-switch-icon"
        data-testid="space-icon"
        data-kind="image"
        src={icon.dataUri}
        alt=""
        style={style}
      />
    )
  if (icon?.kind === 'letters')
    return (
      <span
        className="ws-switch-icon ws-switch-letters"
        data-testid="space-icon"
        data-kind="letters"
        style={{
          ...style,
          background: icon.color,
          fontSize: Math.round(size * (icon.text.length > 1 ? 0.45 : 0.6))
        }}
      >
        {icon.text}
      </span>
    )
  return (
    <span
      className="ws-switch-icon ws-switch-neutral"
      data-testid="space-icon"
      data-kind="neutral"
      style={style}
    >
      <svg
        viewBox="0 0 16 16"
        width={size * 0.7}
        height={size * 0.7}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      >
        <rect x="2" y="2" width="5" height="5" rx="1.2" />
        <rect x="9" y="2" width="5" height="5" rx="1.2" />
        <rect x="2" y="9" width="5" height="5" rx="1.2" />
        <rect x="9" y="9" width="5" height="5" rx="1.2" />
      </svg>
    </span>
  )
}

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
  // The row whose ⋯ menu (Rename, Delete) is open. Never on the row's own pick button.
  const [rowMenu, setRowMenu] = useState<string | null>(null)
  const [icons, setIcons] = useState<Record<string, SpaceIcon>>({})
  const root = useRef<HTMLDivElement>(null)

  const load = useCallback(() => {
    void window.cove.spacesList().then(setSt)
  }, [])
  useEffect(() => {
    load()
    return window.cove.onSpacesChanged(load)
  }, [load])

  // The icons follow the projects: a project moved to another workspace, added, removed, or given
  // another picture changes them. Asked again a moment after the last change, not on every one.
  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | null = null
    const refresh = (): void => {
      void window.cove.spacesIcons().then((i) => alive && setIcons(i))
    }
    const soon = (): void => {
      if (timer) clearTimeout(timer)
      timer = setTimeout(refresh, 250)
    }
    refresh()
    const offs = [
      window.cove.onSpacesChanged(soon),
      window.cove.onProjectsChanged(soon),
      window.cove.onProjectLookChanged(soon)
    ]
    window.addEventListener('cove:workspace-idle', soon)
    return () => {
      alive = false
      if (timer) clearTimeout(timer)
      offs.forEach((f) => f())
      window.removeEventListener('cove:workspace-idle', soon)
    }
  }, [])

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
    setRowMenu(null)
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
        <SpaceBadge icon={current ? icons[current.id] : undefined} />
        <span className="ws-switch-name">{current?.name ?? 'Workspace'}</span>
        <svg
          viewBox="0 0 10 10"
          width="9"
          height="9"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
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
              <div
                key={s.id}
                className={`ws-switch-row ${s.id === st.active ? 'on' : ''}`}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setRowMenu(s.id)
                }}
              >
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
                  <SpaceBadge icon={icons[s.id]} size={15} />
                  <span className="ws-switch-rowname">{s.name}</span>
                </button>
                <button
                  className="ws-switch-more"
                  title="More"
                  aria-label={`More for ${s.name}`}
                  aria-haspopup="menu"
                  aria-expanded={rowMenu === s.id}
                  onClick={() => setRowMenu(rowMenu === s.id ? null : s.id)}
                >
                  ⋯
                </button>
                {rowMenu === s.id && (
                  <div className="ws-switch-sub" role="menu" data-testid="workspace-row-menu">
                    <button
                      role="menuitem"
                      onClick={() => {
                        setRowMenu(null)
                        setName(s.name)
                        setEdit(s.id)
                      }}
                    >
                      Rename…
                    </button>
                    {st.spaces.length > 1 && (
                      <>
                        <div className="ws-switch-sep" />
                        <button
                          role="menuitem"
                          className="danger"
                          onClick={async () => {
                            setRowMenu(null)
                            if (
                              window.confirm(
                                `Delete the workspace "${s.name}"? Its projects move to "${st.spaces.find((x) => x.id !== s.id)?.name}" (nothing is deleted).`
                              )
                            )
                              setSt(await window.cove.spacesDelete(s.id))
                          }}
                        >
                          Delete…
                        </button>
                      </>
                    )}
                  </div>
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
