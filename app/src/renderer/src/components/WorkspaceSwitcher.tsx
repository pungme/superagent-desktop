import { useCallback, useEffect, useRef, useState } from 'react'
import type { SpacesState } from '../../../preload'
import type { SpaceIcon } from '../../../shared/space-icon'
import './workspace-switcher.css'

/** The round picture of a workspace: its projects' shared logo, else letters on a colour; Default is
 *  its letters on plain grey. Older Macs send Default without letters: the first letter of its name. */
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
  const bar = useRef<HTMLDivElement>(null)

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

  // With more workspaces than fit, the row scrolls: keep the current one in view, fade the cut edge.
  const [edges, setEdges] = useState('')
  useEffect(() => {
    const el = bar.current
    if (!el) return
    const fit = (): void => {
      const l = el.scrollLeft > 2
      const r = el.scrollWidth - el.scrollLeft - el.clientWidth > 2
      setEdges(l && r ? 'fade-both' : l ? 'fade-l' : r ? 'fade-r' : '')
    }
    // Scrolled by hand inside the row only (scrollIntoView would move the sidebar too).
    const keep = (): void => {
      const on = el.querySelector<HTMLElement>('.ws-avatar.on')
      if (!on) return
      const left = on.offsetLeft - el.offsetLeft
      if (left < el.scrollLeft) el.scrollLeft = left - 4
      else if (left + on.offsetWidth > el.scrollLeft + el.clientWidth)
        el.scrollLeft = left + on.offsetWidth - el.clientWidth + 22
      fit()
    }
    keep()
    const ro = new ResizeObserver(keep)
    ro.observe(el)
    el.addEventListener('scroll', fit, { passive: true })
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', fit)
    }
  }, [st?.active, st?.spaces.length])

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
      <div className="ws-switch-bar">
        {/* One click to switch: every workspace as a circle, in the same order as the menu. */}
        <div
          className={`ws-avatars ${edges}`}
          role="radiogroup"
          aria-label="Workspaces"
          data-testid="workspace-avatars"
          ref={bar}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
            const all = [
              ...(bar.current?.querySelectorAll<HTMLButtonElement>('[role=radio]') ?? [])
            ]
            const at = all.indexOf(document.activeElement as HTMLButtonElement)
            const next = all[(at + (e.key === 'ArrowRight' ? 1 : all.length - 1)) % all.length]
            next?.focus()
            e.preventDefault()
          }}
        >
          {st.spaces.map((s) => {
            const on = s.id === current?.id
            return (
              <button
                key={s.id}
                className={`ws-avatar ${on ? 'on' : ''}`}
                role="radio"
                aria-checked={on}
                aria-label={s.name}
                title={on ? `${s.name} (current workspace)` : `Switch to ${s.name}`}
                tabIndex={on ? 0 : -1}
                data-testid="workspace-avatar"
                data-space={s.id}
                onClick={async () => {
                  close()
                  if (!on) setSt(await window.cove.spacesSwitch(s.id))
                }}
              >
                <SpaceBadge icon={icons[s.id]} name={s.name} size={24} />
              </button>
            )
          })}
        </div>
        <button
          className="ws-switch-btn"
          data-testid="workspace-switcher"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`Workspace: ${current?.name ?? 'Workspace'}. Manage workspaces`}
          title="Workspaces: switch, new, rename, delete"
          onClick={() => setOpen((o) => !o)}
        >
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
      </div>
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
                  <SpaceBadge icon={icons[s.id]} name={s.name} size={16} />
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
