import { useEffect, useState } from 'react'
import { hostOf } from '../../../shared/browser-library'
import { goTo } from '../lib/browser-library'
import { cmdKey } from '../lib/platform'
import { Unseen } from './Unseen'
import './new-tab-page.css'

type Site = { url: string; title: string }
const NONE: Site[] = []

/** The pages opened most while a new tab shows; read again when the history was cleared. */
export function useTopPages(on: boolean): Site[] {
  const [pages, setPages] = useState(NONE)
  useEffect(() => {
    if (!on) return
    let alive = true
    const read = (): void =>
      void window.cove.historySearch('').then((p) => {
        if (alive) setPages(p)
      })
    read()
    const off = window.cove.onLibraryChanged(read)
    return () => {
      alive = false
      off()
      setPages(NONE)
    }
  }, [on])
  return pages
}

/**
 * The new tab with the person's most visited pages, in the look of the page it covers (EMPTY_PAGE, main/browser.ts).
 * Always at normal size, whatever screen the websites are shown on; `zoom` is only the person's own ⌘+ and ⌘−.
 * Drawn by the window, not in the page: an agent reads, scripts and photographs any page it can open.
 * The list is left out of its pictures of the screen too (Unseen).
 */
export function NewTabPage({
  pages,
  paneId,
  at,
  zoom
}: {
  pages: Site[]
  paneId: string
  at: { left: number; top: number; width: number; height: number }
  zoom: number
}): React.JSX.Element {
  return (
    <div className="newtab" style={at} data-agent-off="" data-testid="new-tab">
      <div className="newtab-wrap" style={{ zoom }}>
        <div className="newtab-mark">
          <svg viewBox="0 0 24 24" aria-hidden>
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18M12 3c2.6 2.7 2.6 15.3 0 18M12 3c-2.6 2.7-2.6 15.3 0 18" />
          </svg>
        </div>
        <h1>New tab</h1>
        <p>Type a URL in the bar above — or ask the agent to open a page for you.</p>
        <h2>Most visited</h2>
        <div>
          <Unseen />
          {pages.map((p) => (
            <button
              key={p.url}
              onClick={(e) => goTo(p.url, paneId, cmdKey(e))}
              onAuxClick={(e) => e.button === 1 && goTo(p.url, paneId, true)}
            >
              <span className="newtab-letter" aria-hidden>
                {(hostOf(p.url)[0] ?? '•').toUpperCase()}
              </span>
              <span className="newtab-title">{p.title || hostOf(p.url)}</span>
              <span className="newtab-host">{hostOf(p.url)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
