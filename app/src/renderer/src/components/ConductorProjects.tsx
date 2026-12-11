import { useEffect, useRef, useState } from 'react'

/**
 * The ⋯ beside a Conductor's name in Settings → Conductor: Remove Conductor from <project>…, the same
 * confirm sheet as the sidebar card's menu. It only stops the manager; the project, its chats and its
 * agents stay.
 */
export function RowMenu({
  name,
  onRemove
}: {
  name: string
  onRemove: () => void
}): React.JSX.Element {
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
            <span>Remove Conductor from {name}…</span>
            <small>The project, its chats and its agents stay.</small>
          </button>
        </div>
      )}
    </span>
  )
}
