import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../state'
import { BrowserPane } from './BrowserPane'

interface Tab {
  /**
   * The tab's own pane id. The first tab's id is ALWAYS `basePaneId` exactly —
   * everything outside this component (reload, the ✂ freeze, the sidebar's
   * "has a page" badge, the phone's browser mirror) still keys off that one
   * id, so a chat that never opens a second tab behaves exactly as it always
   * did. Only tabs after the first get a "<basePaneId>::t<n>" id of their own.
   */
  id: string
  initialUrl?: string
}

/** What each tab's page last said about itself (title, favicon), kept for the
 *  session so a chat switch (which remounts this strip) doesn't drop every
 *  tab back to a bare hostname until its page next navigates. */
const pageLook = new Map<string, { title?: string; favicon?: string }>()

const newTabId = (basePaneId: string): string =>
  `${basePaneId}::t${Date.now()}-${Math.random().toString(36).slice(2, 5)}`

function load(basePaneId: string, initialUrl?: string): Tab[] {
  try {
    const raw = localStorage.getItem(`browserTabs:${basePaneId}`)
    const saved = raw ? (JSON.parse(raw) as Tab[]) : []
    // The first tab must be the base pane id even if storage somehow lost it
    // (an older save, a manual edit) — restoring anything else would silently
    // move the chat's one durable browser identity onto a throwaway id.
    if (saved.length && saved[0].id === basePaneId) return saved
  } catch {
    // fall through to a fresh single tab
  }
  return [{ id: basePaneId, initialUrl }]
}

/**
 * A chat's browser, as tabs: the base pane (this chat's one durable browser
 * identity) plus however many more the user or the agent opened alongside it.
 *
 * Structurally identical to DesktopBrowser — every tab is its own
 * WebContentsView, all stay mounted, only the active one is visible — but
 * scoped to one chat instead of the whole desktop, and mirrored to main
 * (browser:tabs-report) so browser_tabs/browser_open_tab/browser_switch_tab/
 * browser_close_tab know what is open and can drive it.
 */
export function BrowserTabs({
  basePaneId,
  workspaceId,
  partition,
  initialUrl,
  visible,
  closable,
  mini = false,
  forceFill = false
}: {
  basePaneId: string
  workspaceId?: string
  partition: string
  initialUrl?: string
  visible?: boolean
  closable?: boolean
  /** A mini inside a narrow window of a split: no tab strip, the page fitted. */
  mini?: boolean
  /** Every tab fills its pane for now (the page shown big over the Conductor). */
  forceFill?: boolean
}): React.JSX.Element {
  const [tabs, setTabs] = useState<Tab[]>(() => load(basePaneId, initialUrl))
  const [chosenId, setChosenId] = useState<string | null>(null)
  const activeId = chosenId && tabs.some((t) => t.id === chosenId) ? chosenId : tabs[0].id
  const pageUrls = useStore((s) => s.pageUrl)
  // pageUrl is keyed by whatever BrowserPane's own workspaceId resolved to —
  // the real workspaceId for the base tab (so the sidebar's "has a page"
  // badge etc. still key off it, same as before tabs existed), the tab's own
  // id for every other tab (BrowserPane's default when workspaceId is
  // omitted). Matches the same split in the JSX below.
  const pageUrlKey = useCallback(
    (t: Tab): string => (t.id === basePaneId && workspaceId ? workspaceId : t.id),
    [basePaneId, workspaceId]
  )
  const urlOf = useCallback(
    (t: Tab): string => pageUrls[pageUrlKey(t)] ?? '',
    [pageUrls, pageUrlKey]
  )

  // Each tab's page title and favicon, straight from its pane's own state
  // events (the same ones BrowserPane's toolbar listens to).
  const [, bumpLook] = useState(0)
  const tabIds = tabs.map((t) => t.id).join('|')
  useEffect(() => {
    const offs = tabIds.split('|').map((id) =>
      window.cove.onBrowserState(id, (s) => {
        const prev = pageLook.get(id)
        const next = s.url
          ? {
              title: s.title || undefined,
              favicon: s.favicon ?? (s.loading ? prev?.favicon : undefined)
            }
          : {}
        if (prev?.title === next.title && prev?.favicon === next.favicon) return
        pageLook.set(id, next)
        bumpLook((n) => n + 1)
      })
    )
    return () => offs.forEach((off) => off())
  }, [tabIds])

  // A chat switch (this component keys by basePaneId, but WorkspaceView keeps
  // one mounted per chat and only shows the active one) can hand us a brand
  // new basePaneId — reload that chat's own saved tabs rather than keep
  // showing the previous chat's.
  const [seededFor, setSeededFor] = useState(basePaneId)
  if (seededFor !== basePaneId) {
    setSeededFor(basePaneId)
    setTabs(load(basePaneId, initialUrl))
    setChosenId(null)
  }

  useEffect(() => {
    localStorage.setItem(
      `browserTabs:${basePaneId}`,
      JSON.stringify(tabs.map((t) => ({ id: t.id, initialUrl: urlOf(t) || t.initialUrl })))
    )
  }, [basePaneId, tabs, urlOf])

  // Mirror the tab set to main so browser_tabs and friends (which run in the
  // main process, not this window) can see and drive it.
  const reportedRef = useRef('')
  useEffect(() => {
    const list = tabs.map((t) => ({
      id: t.id,
      url: urlOf(t),
      title: pageLook.get(t.id)?.title || urlOf(t),
      active: t.id === activeId
    }))
    const key = JSON.stringify(list)
    if (key === reportedRef.current) return
    reportedRef.current = key
    window.cove.browserTabsReport(basePaneId, list)
  })
  useEffect(() => {
    return () => window.cove.browserTabsReport(basePaneId, [])
  }, [basePaneId])

  // So many tabs that even icon-only they overflow: keep the selected one in view.
  const stripRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    stripRef.current
      ?.querySelector('.cbt-tab.on')
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeId, tabs.length])

  const openTab = (url?: string): void => {
    const t: Tab = { id: newTabId(basePaneId), initialUrl: url }
    setTabs((cur) => [...cur, t])
    setChosenId(t.id)
  }

  const closeTab = (id: string): void => {
    // The base pane is this chat's one durable browser — closing "the tab"
    // when there is only one means closing the whole pane, which the ✕ in the
    // toolbar already does; the tab strip's own ✕ only ever removes an EXTRA
    // tab, never the last one.
    if (tabs.length <= 1) return
    setTabs((cur) => {
      const i = cur.findIndex((t) => t.id === id)
      const next = cur.filter((t) => t.id !== id)
      if (id === activeId) setChosenId((next[Math.min(i, next.length - 1)] ?? next[0]).id)
      return next
    })
  }

  // browser_open_tab / browser_switch_tab / browser_close_tab, from this
  // chat's own agent — filtered to OUR basePaneId, since every open chat with
  // a browser has one of these mounted at once.
  useEffect(() => {
    return window.cove.onBrowserTabsCommand(({ basePaneId: forId, op, url, index }) => {
      if (forId !== basePaneId) return
      if (op === 'open') openTab(url)
      else if (op === 'switch') {
        const t = tabs[index ?? -1]
        if (t) setChosenId(t.id)
      } else if (op === 'close') {
        const t = tabs[index ?? -1]
        if (t) closeTab(t.id)
      }
    })
  })

  return (
    <div className={`chat-browser-tabs${mini ? ' mini' : ''}`}>
      <div className="cbt-strip" role="tablist" ref={stripRef}>
        {tabs.map((t, i) => {
          const url = urlOf(t)
          const look = url ? pageLook.get(t.id) : undefined
          const on = t.id === activeId
          const label = tabLabel(url, look?.title)
          return (
            <div
              key={t.id}
              role="tab"
              aria-selected={on}
              className={`cbt-tab${on ? ' on' : ''}${
                // Safari's hairline between two quiet tabs; never beside the raised one.
                i > 0 && !on && tabs[i - 1].id !== activeId ? ' sep' : ''
              }`}
              onClick={() => setChosenId(t.id)}
              onAuxClick={(e) => {
                if (e.button === 1 && tabs.length > 1) closeTab(t.id)
              }}
              title={url ? `${label}\n${url}` : 'New tab'}
            >
              {look?.favicon ? (
                <img className="cbt-tab-icon" src={look.favicon} alt="" draggable={false} />
              ) : (
                <GlobeIcon />
              )}
              <span className="cbt-tab-label">
                {label}
                {!url && <span className="cbt-tab-hint">Type an address</span>}
              </span>
              {tabs.length > 1 && (
                <button
                  className="cbt-tab-x"
                  title="Close tab"
                  aria-label="Close tab"
                  onClick={(e) => {
                    e.stopPropagation()
                    closeTab(t.id)
                  }}
                >
                  <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden>
                    <path
                      d="M1.5 1.5l7 7M8.5 1.5l-7 7"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              )}
            </div>
          )
        })}
        <button className="cbt-new" title="New tab" aria-label="New tab" onClick={() => openTab()}>
          <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden>
            <path
              d="M6 1.5v9M1.5 6h9"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
      <div className="cbt-panes">
        {tabs.map((t) => (
          <div key={t.id} className={`cbt-pane ${t.id === activeId ? 'on' : ''}`}>
            <BrowserPane
              paneId={t.id}
              // workspaceId scopes workspace-level things (pageUrl → this tab's
              // own label, the sidebar's "has a page" badge, reload-on-idle) —
              // only the base tab should drive those, exactly as it always
              // did. An extra tab gets its OWN id as its "workspaceId" instead
              // — BrowserPane defaults an omitted one to paneId.split('::')[0],
              // which for an id shaped like "<ws>::<chat>::t<n>" is just the
              // bare workspace id, not this tab's own id, so every extra tab
              // in the same project still collided (which was why a second
              // tab was stuck reading "New tab": its navigation kept landing
              // under the shared workspace key, not its own).
              workspaceId={t.id === basePaneId ? workspaceId : t.id}
              partition={partition}
              initialUrl={t.initialUrl}
              visible={visible && t.id === activeId}
              mini={mini}
              forceFill={forceFill}
              // "Close this preview pane" (closable's own ✕) closes the whole
              // browser surface for the chat — only the base tab should ever
              // offer that. An extra tab's own ✕ lives in the tab strip above
              // and just drops that one tab via closeTab.
              closable={t.id === basePaneId && closable}
            />
          </div>
        ))}
      </div>
    </div>
  )
}

function GlobeIcon(): React.JSX.Element {
  return (
    <svg className="cbt-tab-icon globe" viewBox="0 0 16 16" aria-hidden>
      <g fill="none" stroke="currentColor" strokeWidth="1.2">
        <circle cx="8" cy="8" r="6.2" />
        <ellipse cx="8" cy="8" rx="2.6" ry="6.2" />
        <path d="M2 8h12M3 4.8h10M3 11.2h10" />
      </g>
    </svg>
  )
}

/** The page's own title when it has one, else its hostname, else "New tab". */
export function tabLabel(url: string, title?: string): string {
  if (!url) return 'New tab'
  const t = title?.trim()
  // A title that is just the URL (a page with no <title>) reads worse than the host.
  if (t && t !== url && t !== url.replace(/^https?:\/\//, '')) return t
  return labelFor(url)
}

/** Bare hostname, which is what a tab is actually called. Same rule as the
 *  desktop Browser's tab strip. */
function labelFor(url: string): string {
  if (!url) return 'New tab'
  try {
    const u = new URL(url)
    return u.protocol === 'file:'
      ? (u.pathname.split('/').pop() ?? 'File')
      : u.hostname.replace(/^www\./, '')
  } catch {
    return 'New tab'
  }
}
