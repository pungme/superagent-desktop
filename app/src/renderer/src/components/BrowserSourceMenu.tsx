import { namesIncognito } from '../lib/incognito-storage'
import { bareAddress } from '../../../shared/bare-address'
import { useEffect, useRef, useState } from 'react'
import { useChatBrowser } from '../hooks/useChatBrowser'
import { useOverlayLock } from '../state'
import type { BrowserChoice } from '../../../preload'

/**
 * The label in a browser pane's bar ("In app" / "Brave") as a switch: the same
 * choice Browser behind the settings button makes (browsersSet, per
 * conversation), so there's one code path. With no other browser installed it
 * stays a plain label.
 */
export function BrowserSourceMenu({
  paneId,
  url,
  live,
  onOpenChange
}: {
  paneId: string
  /** The page on show now, carried over to the built-in browser when leaving a real one. */
  url?: string
  live: boolean
  /**
   * The built-in pane covers its own page for this menu (a still goes up before the page comes
   * down, so it does not flash). Without it (the person's own browser's pane) the menu takes the
   * window's overlay lock like any other overlay.
   */
  onOpenChange?: (open: boolean) => void
}): React.JSX.Element {
  const scope = paneId.split('::').slice(0, 2).join('::')
  const [workspaceId, chatId] = scope.split('::')
  const current = useChatBrowser(workspaceId, chatId)
  const [options, setOptions] = useState<{ id: BrowserChoice; name: string; icon?: string }[]>([])
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
  // The page is a native view above all HTML: without the lock it paints over
  // this menu and the list shows as a blank white box.
  useOverlayLock(open && !onOpenChange)
  useEffect(() => {
    onOpenChange?.(open)
  }, [open, onOpenChange])
  // Closed when the bar goes away with the menu open.
  useEffect(() => () => onOpenChange?.(false), [onOpenChange])
  useEffect(() => {
    void window.cove.browsersList?.().then(setOptions)
  }, [])
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  const name = options.find((o) => o.id === current)?.name
  const label = current === 'builtin' ? 'Superagent' : name || 'Browser'
  const icon = options.find((o) => o.id === current)?.icon
  const pick = async (id: BrowserChoice): Promise<void> => {
    setOpen(false)
    setError(null)
    if (id === current) return
    // Leaving a real browser: the built-in pane opens on the page you were on.
    if (id === 'builtin' && url && /^https?:/.test(url)) {
      try {
        localStorage.setItem(`paneUrl:${paneId}`, bareAddress(url))
      } catch {
        /* ignore */
      }
    }
    const res = await window.cove.browsersSet(scope, id)
    if (!res.ok) setError(res.error ?? 'Could not switch browsers')
  }
  // An incognito chat has its own browser and no other (main refuses it too).
  const canSwitch = options.length >= 2 && !namesIncognito(scope)
  return (
    <span className="pane-source-wrap" ref={ref}>
      <button
        className={`pane-source ${live ? 'live' : ''} ${canSwitch ? 'switchable' : ''}`}
        disabled={!canSwitch}
        onClick={() => setOpen((o) => !o)}
        title={error ?? `Browser: ${label}${canSwitch ? '. Click to switch' : ''}`}
        aria-label={`Browser: ${label}${canSwitch ? '. Switch browser' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        <span className="pane-source-icon">
          {icon ? (
            <img src={icon} alt="" width={16} height={16} />
          ) : (
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
              <path
                d="M1.9 8h12.2M8 1.8c1.9 1.7 2.9 3.8 2.9 6.2S9.9 12.5 8 14.2C6.1 12.5 5.1 10.4 5.1 8S6.1 3.5 8 1.8Z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.1"
              />
            </svg>
          )}
          {live && <span className="pane-source-dot" />}
        </span>
        {canSwitch && (
          <svg width="8" height="8" viewBox="0 0 10 10" aria-hidden="true">
            <path
              d="M2 3.5L5 6.5L8 3.5"
              stroke="currentColor"
              strokeWidth="1.4"
              fill="none"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </button>
      {open && (
        <div className="easy-control-menu pane-source-menu">
          {options.map((o) => (
            <button
              key={o.id}
              className={`easy-control-item ${o.id === current ? 'on' : ''}`}
              onClick={() => void pick(o.id)}
            >
              {o.icon ? (
                <img className="easy-browser-icon" src={o.icon} alt="" />
              ) : (
                <span className="easy-browser-icon" />
              )}
              <span className="easy-control-item-text">
                <span className="easy-control-item-label">
                  {o.id === 'builtin' ? 'Superagent' : o.name}
                </span>
                <span className="easy-control-item-hint">
                  {o.id === 'builtin'
                    ? current === 'builtin'
                      ? 'Built in, beside the chat'
                      : 'Built in. Opens the page you are on'
                    : `Your ${o.name}, with its own sign-ins. The agent opens its next page there`}
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </span>
  )
}
