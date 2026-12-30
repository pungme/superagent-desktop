import { useEffect, useState } from 'react'
import type { PermissionAnswer, PermissionCard } from '../../../main/site-permissions'
import './browser-bars.css'

/**
 * The bars between a page's toolbar and the page: a question from the site.
 * They push the page down: a page is a native view, so nothing can be drawn over it, and it cannot draw over
 * these. What only the person may answer is marked `data-agent-off` (lib/agent-guard.ts).
 */
export function BrowserBars({ paneId }: { paneId: string }): React.JSX.Element {
  return (
    <PermissionBar paneId={paneId} />
  )
}

/** Main's word on something of this pane's: what it is now, then each change. */
function useFromMain<T>(
  paneId: string,
  first: T,
  now: (id: string) => Promise<T>,
  on: (id: string, cb: (v: T) => void) => () => void
): T {
  const [value, setValue] = useState(first)
  useEffect(() => {
    let told = false
    const off = on(paneId, (v) => {
      told = true
      setValue(v)
    })
    void now(paneId).then((v) => {
      if (!told) setValue(v)
    })
    return () => {
      told = true
      off()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId])
  return value
}

function PermissionBar({ paneId }: { paneId: string }): React.JSX.Element | null {
  const card = useFromMain<PermissionCard | null>(
    paneId,
    null,
    window.cove.browserPermissionNow,
    window.cove.onBrowserPermission
  )
  if (!card) return null
  const say = (a: PermissionAnswer): void => void window.cove.browserPermissionAnswer(card.id, a)
  return (
    <div
      className="browser-bar ask"
      role="alertdialog"
      aria-label={card.title}
      data-agent-off
      data-agent-pending
      key={card.id}
    >
      <div className="browser-bar-words">
        <strong>{card.title}</strong>
        {card.detail && <span>{card.detail}</span>}
      </div>
      <div className="browser-bar-acts">
        <button onClick={() => say(card.remember ? 'block' : 'close')}>Don’t Allow</button>
        <button onClick={() => say('once')}>{card.remember ? 'Only This Time' : 'Allow'}</button>
        {card.remember && <button onClick={() => say('allow')}>Always Allow</button>}
        {card.remember && <Close label="Not now" onClick={() => say('close')} />}
      </div>
    </div>
  )
}

function Close({ label, onClick }: { label: string; onClick: () => void }): React.JSX.Element {
  return (
    <button className="icon" aria-label={label} title={label} onClick={onClick}>
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden>
        <path d="M3 3l6 6M9 3l-6 6" />
      </svg>
    </button>
  )
}
