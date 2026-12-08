import { useEffect, useRef, useState } from 'react'
import { useChatBrowser } from '../hooks/useChatBrowser'
import type { BrowserChoice } from '../../../preload'

/**
 * The label in a browser pane's bar ("In app" / "Brave") as a switch: the same
 * choice the Browser pill under the composer makes (browsersSet, per
 * conversation), so there's one code path. With no other browser installed it
 * stays a plain label.
 */
export function BrowserSourceMenu({
  paneId,
  url,
  live
}: {
  paneId: string
  /** The page on show now, carried over to the built-in browser when leaving a real one. */
  url?: string
  live: boolean
}): React.JSX.Element {
  const scope = paneId.split('::').slice(0, 2).join('::')
  const [workspaceId, chatId] = scope.split('::')
  const current = useChatBrowser(workspaceId, chatId)
  const [options, setOptions] = useState<{ id: BrowserChoice; name: string; icon?: string }[]>([])
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ref = useRef<HTMLSpanElement>(null)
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
  const label = current === 'builtin' ? 'In app' : name || 'Browser'
  const pick = async (id: BrowserChoice): Promise<void> => {
    setOpen(false)
    setError(null)
    if (id === current) return
    // Leaving a real browser: the built-in pane opens on the page you were on.
    if (id === 'builtin' && url && /^https?:/.test(url)) {
      try {
        localStorage.setItem(`paneUrl:${paneId}`, url)
      } catch {
        /* ignore */
      }
    }
    const res = await window.cove.browsersSet(scope, id)
    if (!res.ok) setError(res.error ?? 'Could not switch browsers')
  }
  const canSwitch = options.length >= 2
  return (
    <span className="pane-source-wrap" ref={ref}>
      <button
        className={`pane-source ${live ? 'live' : ''} ${canSwitch ? 'switchable' : ''}`}
        disabled={!canSwitch}
        onClick={() => setOpen((o) => !o)}
        title={error ?? 'Switch which browser the agent uses in this chat'}
      >
        <span className="pane-source-dot" />
        <span className="external-pane-badge">{label}</span>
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
