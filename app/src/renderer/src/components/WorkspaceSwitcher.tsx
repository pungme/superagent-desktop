import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpacesState } from '../../../preload'
import type { SpaceIcon } from '../../../shared/space-icon'
import { useOverlayLock, useStore } from '../state'
import './workspace-switcher.css'

/** The round picture of a workspace: its projects' shared logo, else letters on a colour; Default is
 *  this Mac's app icon: main sends the original, the one chosen in Settings replaces it (iconOf). A
 *  neutral icon (older data) is letters on grey. */
function SpaceBadge({
  icon,
  name,
  size = 16
}: {
  icon: SpaceIcon | undefined
  name: string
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
  const text =
    icon?.kind === 'letters' || icon?.kind === 'neutral'
      ? (icon.text ?? ([...name.trim()][0] ?? '?').toUpperCase())
      : ([...name.trim()][0] ?? '?').toUpperCase()
  const letters = icon?.kind === 'letters'
  return (
    <span
      className={`ws-switch-icon ${letters ? 'ws-switch-letters' : 'ws-switch-neutral'}`}
      data-testid="space-icon"
      data-kind={letters ? 'letters' : 'neutral'}
      aria-hidden
      style={{
        ...style,
        ...(letters ? { background: icon.color } : {}),
        fontSize: Math.round(size * ([...text].length > 1 ? 0.42 : 0.5))
      }}
    >
      {text}
    </span>
  )
}

/**
 * The person's workspaces (work, hobby…), at the top left like a profile: the current one's icon, name
 * and how many projects it holds; a click opens the menu to switch, add, rename and delete. Only the
 * workspace on screen shows its projects, chats, agents and notifications. Called "workspace" in words;
 * the code says Space because a "workspace" here is already a project.
 *
 * `compact`: the sidebar is hidden, so only the icon, beside the show-sidebar arrow (App.tsx).
 */
export function WorkspaceSwitcher({
  compact = false
}: {
  compact?: boolean
}): React.JSX.Element | null {
  const [st, setSt] = useState<SpacesState | null>(null)
  const [open, setOpen] = useState(false)
  // 'new' = typing a new name; an id = renaming that one.
  const [edit, setEdit] = useState<string | 'new' | null>(null)
  const [name, setName] = useState('')
  // The row whose ⋯ actions (Rename, Delete) are open. Never on the row's own pick button.
  const [rowMenu, setRowMenu] = useState<string | null>(null)
  const [icons, setIcons] = useState<Record<string, SpaceIcon>>({})
  const appIcon = useStore((s) => s.appIconPicture)
  const iconOf = (id: string): SpaceIcon | undefined =>
    id === 'default' && appIcon ? { kind: 'image', dataUri: appIcon } : icons[id]
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  // The tree holds the workspace on screen only.
  const projects = useStore((s) =>
    s.tree.reduce((n, g) => n + g.workspaces.filter((w) => w.kind === 'app').length, 0)
  )
  // Beside a hidden sidebar the menu falls over the desk, where a browser pane would cover it.
  useOverlayLock(compact && open)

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

  const close = useCallback((): void => {
    setOpen(false)
    setEdit(null)
    setRowMenu(null)
  }, [])

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!root.current?.contains(e.target as Node)) close()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close()
      button.current?.focus()
    }
    window.addEventListener('mousedown', away, true)
    window.addEventListener('keydown', key, true)
    // The keyboard starts on the current workspace, scrolled into view in a long list.
    menu.current?.querySelector<HTMLElement>('[role=menuitemradio][aria-checked=true]')?.focus()
    return () => {
      window.removeEventListener('mousedown', away, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [open, close])

  if (!st) return null
  const current = st.spaces.find((s) => s.id === st.active) ?? st.spaces[0]
  const currentName = current?.name ?? 'Workspace'

  const commit = async (): Promise<void> => {
    const n = name.trim()
    if (edit === 'new') {
      if (n) setSt(await useStore.getState().createSpace(n))
    } else if (edit && n) {
      setSt(await window.cove.spacesRename(edit, n))
    }
    close()
  }
  const rename = (s: { id: string; name: string }): void => {
    setRowMenu(null)
    setName(s.name)
    setEdit(s.id)
  }

  /** Up and Down walk everything in the menu, Home and End jump. */
  const walk = (e: React.KeyboardEvent): void => {
    // The sidebar walks its own rows with the same keys.
    e.stopPropagation()
    if ((e.target as HTMLElement).tagName === 'INPUT') return
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    const all = [
      ...(menu.current?.querySelectorAll<HTMLElement>('[role=menuitemradio], [role=menuitem]') ??
        [])
    ]
    const at = all.indexOf(document.activeElement as HTMLElement)
    const to =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? all.length - 1
          : e.key === 'ArrowDown'
            ? (at + 1) % all.length
            : (Math.max(at, 0) + all.length - 1) % all.length
    all[to]?.focus()
  }

  const input = (placeholder?: string): React.JSX.Element => (
    <input
      key="edit"
      className="ws-switch-input"
      aria-label="Workspace name"
      autoFocus
      placeholder={placeholder}
      value={name}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setName(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') void commit()
      }}
      onBlur={() => void commit()}
    />
  )

  return (
    <div className={`ws-switch${compact ? ' compact' : ''}`} ref={root}>
      <button
        ref={button}
        className="ws-switch-btn"
        data-testid={compact ? 'workspace-switcher-compact' : 'workspace-switcher'}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Workspace: ${currentName}. Switch or manage workspaces`}
        title={compact ? `Workspace: ${currentName}` : currentName}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (open || e.key !== 'ArrowDown') return
          e.preventDefault()
          e.stopPropagation()
          setOpen(true)
        }}
      >
        <SpaceBadge
          icon={current ? iconOf(current.id) : undefined}
          name={currentName}
          size={compact ? 20 : 30}
        />
        {!compact && (
          <>
            <span className="ws-switch-text">
              <span className="ws-switch-name" data-testid="workspace-name">
                {currentName}
              </span>
              <span className="ws-switch-count">
                {projects === 0
                  ? 'No projects yet'
                  : `${projects} ${projects === 1 ? 'project' : 'projects'}`}
              </span>
            </span>
            <svg
              viewBox="0 0 10 10"
              width="9"
              height="9"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M2 3.5 5 6.5 8 3.5" />
            </svg>
          </>
        )}
      </button>
      {open && (
        <div
          className="ws-switch-menu"
          role="menu"
          aria-label="Workspaces"
          data-testid="workspace-menu"
          ref={menu}
          onKeyDown={walk}
        >
          <div className="ws-switch-label">Workspaces</div>
          <div className="ws-switch-list">
            {st.spaces.map((s) => {
              const on = s.id === st.active
              if (edit === s.id) return input()
              return (
                <div
                  key={s.id}
                  className={`ws-switch-item${rowMenu === s.id ? ' more' : ''}`}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    setRowMenu(s.id)
                  }}
                >
                  <div className={`ws-switch-row${on ? ' on' : ''}`}>
                    <button
                      className="ws-switch-pick"
                      role="menuitemradio"
                      aria-checked={on}
                      title={s.name}
                      onClick={async () => {
                        close()
                        if (!on) setSt(await useStore.getState().switchSpace(s.id))
                      }}
                    >
                      <SpaceBadge icon={iconOf(s.id)} name={s.name} size={22} />
                      <span className="ws-switch-rowname">{s.name}</span>
                      <span className="ws-switch-check" aria-hidden>
                        {on ? '✓' : ''}
                      </span>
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
                  </div>
                  {rowMenu === s.id && (
                    <div
                      className="ws-switch-sub"
                      data-testid="workspace-row-menu"
                      ref={(el) => el?.scrollIntoView({ block: 'nearest' })}
                    >
                      <button role="menuitem" onClick={() => rename(s)}>
                        Rename…
                      </button>
                      {st.spaces.length > 1 && (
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
                      )}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
          <div className="ws-switch-sep" />
          {edit === 'new' ? (
            input('Name, e.g. WePush')
          ) : (
            <button
              className="ws-switch-new"
              role="menuitem"
              onClick={() => {
                setName('')
                setEdit('new')
              }}
            >
              + New workspace…
            </button>
          )}
          {edit === null && current && (
            <button className="ws-switch-new" role="menuitem" onClick={() => rename(current)}>
              Rename “{current.name}”…
            </button>
          )}
        </div>
      )}
    </div>
  )
}
