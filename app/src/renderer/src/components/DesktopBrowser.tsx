import { bareAddress } from '../../../shared/bare-address'
import { useEffect, useRef, useState } from 'react'
import { useStore } from '../state'
import { BrowserPane } from './BrowserPane'
import { OPEN_BESIDE } from '../lib/browser-library'

interface Tab {
  id: string
  /**
   * Where the tab goes when its pane is created — the page it was asked to
   * open, and afterwards the page it was last on, so quitting and coming back
   * finds the tabs where you left them rather than a row of blank ones.
   */
  initialUrl?: string
}

const KEY = 'cove.desktopTabs'
const newId = (): string => `dtab-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`

function load(): Tab[] {
  try {
    const raw = localStorage.getItem(KEY)
    const list = raw ? (JSON.parse(raw) as Tab[]) : []
    return list.length ? list : [{ id: newId() }]
  } catch {
    return [{ id: newId() }]
  }
}

/** Bare hostname, which is what a tab is actually called. */
function labelFor(url: string): string {
  if (!url) return 'New tab'
  try {
    const u = new URL(url)
    return u.protocol === 'file:' ? (u.pathname.split('/').pop() ?? 'File') : u.hostname.replace(/^www\./, '')
  } catch {
    return 'New tab'
  }
}

/**
 * The Browser, as an application on the desktop: real tabs over real Chromium.
 *
 * Every tab is its own pane, and all of them stay mounted — only the active
 * one is visible. That is what makes switching tabs instant and keeps a page's
 * scroll position, form state and video where you left them, rather than
 * reloading the world each time you come back to it.
 *
 * It shares the browser projects' session, so a login done in one is a login
 * everywhere.
 */
export function DesktopBrowser({
  visible = true,
  occluded,
  positionKey
}: {
  /** False while the Computer is mounted but not on screen. */
  visible?: boolean
  occluded?: boolean
  positionKey?: string
}): React.JSX.Element {
  const [tabs, setTabs] = useState<Tab[]>(load)
  /**
   * Derived, not stored: load() mints a fresh id when there is nothing saved,
   * so initialising this from a second load() produced an id belonging to no
   * tab — and every pane was therefore inactive. Falling back to the first tab
   * also covers the active one being closed.
   */
  const [chosenId, setActiveId] = useState<string | null>(null)
  const activeId = chosenId && tabs.some((t) => t.id === chosenId) ? chosenId : (tabs[0]?.id ?? '')
  const pageUrls = useStore((s) => s.pageUrl)

  // Saved with each tab's current page rather than the one it opened at: the
  // pane's live url lives in the store, and it is what should come back.
  useEffect(() => {
    localStorage.setItem(
      KEY,
      JSON.stringify(
        tabs.map((t) => ({
          id: t.id,
          initialUrl: pageUrls[t.id] || (t.initialUrl && bareAddress(t.initialUrl))
        }))
      )
    )
  }, [tabs, pageUrls])

  /**
   * Tell the main process which tabs exist and which one is in front — that is
   * how the desktop chat's browser_* tools know which page to drive, and how
   * computer_state can say what the user is looking at.
   */
  const reportedRef = useRef('')
  const idsRef = useRef<string[]>([])
  useEffect(() => {
    const list = tabs.map((t) => ({ id: t.id, url: pageUrls[t.id] ?? '', active: t.id === activeId }))
    const key = JSON.stringify(list)
    if (key === reportedRef.current) return
    reportedRef.current = key
    window.cove.desktopReport?.({ tabs: list })
    // After the report, so a closed tab is unknown before it is no longer private.
    const closed = idsRef.current.filter((id) => !tabs.some((t) => t.id === id))
    idsRef.current = tabs.map((t) => t.id)
    if (closed.length) window.cove.libraryTabsClosed?.(closed)
  })
  // Closing the Browser window leaves no tab to drive.
  useEffect(() => () => window.cove.desktopReport?.({ tabs: [] }), [])

  const openTab = (url?: string, incognito?: boolean): void => {
    const t: Tab = { id: newId(), initialUrl: url }
    // Before its page can load.
    if (incognito) window.cove.libraryPrivateTab(t.id)
    setTabs((cur) => [...cur, t])
    setActiveId(t.id)
  }

  const closeTab = (id: string): void => {
    setTabs((cur) => {
      const next = cur.filter((t) => t.id !== id)
      // A browser with no tabs is not a browser — the last close opens a fresh
      // one rather than leaving an empty window.
      const list = next.length ? next : [{ id: newId() }]
      if (id === activeId) {
        const i = cur.findIndex((t) => t.id === id)
        // The neighbour that took its place, the way a browser does it.
        setActiveId((list[Math.min(i, list.length - 1)] ?? list[0]).id)
      }
      return list
    })
    window.cove.browserDestroy(id)
  }

  // The agent asks for a page by name; the browser decides which tab gets it.
  useEffect(() => {
    const onOpen = (e: Event): void => {
      const d = (e as CustomEvent<{ url?: string; newTab?: boolean; incognito?: boolean }>).detail
      if (!d?.url) return
      if (d.newTab) return openTab(d.url, d.incognito)
      if (d.incognito) window.cove.libraryPrivateTab(activeId)
      window.cove.browserNavigate(activeId, d.url)
    }
    const onBeside = (e: Event): void => {
      const d = (e as CustomEvent<{ paneId: string; url: string }>).detail
      if (!tabs.some((t) => t.id === d.paneId)) return
      e.preventDefault()
      setActiveId(activeId)
      setTabs((cur) => [...cur, { id: newId(), initialUrl: d.url }])
    }
    window.addEventListener('cove:desktop-browser-open', onOpen)
    window.addEventListener(OPEN_BESIDE, onBeside)
    return () => {
      window.removeEventListener('cove:desktop-browser-open', onOpen)
      window.removeEventListener(OPEN_BESIDE, onBeside)
    }
  })

  return (
    <div className="dbrowser">
      <div className="dbrowser-tabs">
        {tabs.map((t) => (
          <div
            key={t.id}
            className={`dbrowser-tab ${t.id === activeId ? 'on' : ''}`}
            onClick={() => setActiveId(t.id)}
            title={pageUrls[t.id] || 'New tab'}
          >
            <span className="dbrowser-tab-label">{labelFor(pageUrls[t.id] ?? '')}</span>
            <button
              className="dbrowser-tab-x"
              title="Close tab"
              onClick={(e) => {
                e.stopPropagation()
                closeTab(t.id)
              }}
            >
              ✕
            </button>
          </div>
        ))}
        <button className="dbrowser-new" title="New tab" onClick={() => openTab()}>
          +
        </button>
      </div>

      {/* Every tab stays mounted; only the active one is on screen. Unmounting
          would tear the page down and reload it on the way back. */}
      <div className="dbrowser-panes">
        {tabs.map((t) => (
          <div key={t.id} className={`dbrowser-pane ${t.id === activeId ? 'on' : ''}`}>
            <BrowserPane
              paneId={t.id}
              partition="persist:browser"
              initialUrl={t.initialUrl}
              visible={visible && t.id === activeId}
              fill
              occluded={occluded}
              positionKey={positionKey}
            />
          </div>
        ))}
      </div>
    </div>
  )
}
