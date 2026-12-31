import { bareAddress } from '../../../shared/bare-address'
import { useCallback, useEffect, useRef, useState } from 'react'
import { DndContext, closestCenter, type Modifier } from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  useSortable
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useStore } from '../state'
import { showLocalMenu } from '../lib/local-menu'
import { SLIDE, still, useDragSensors } from '../lib/reorder'
import { BrowserPane, openWaits } from './BrowserPane'
import { OPEN_BESIDE } from '../lib/browser-library'
import { savedTabs, saveTabs } from '../lib/chat-tabs'
import { chatTab } from '../../../shared/chat-tabs'

interface Tab {
  /**
   * The tab's own pane id. The chat's first tab has `basePaneId` exactly (it can
   * be dragged anywhere in the row, its id stays) —
   * everything outside this component (reload, the ✂ freeze, the sidebar's
   * "has a page" badge, the phone's browser mirror) still keys off that one
   * id, so a chat that never opens a second tab behaves exactly as it always
   * did. Only tabs after the first get a "<basePaneId>::t<n>" id of their own.
   */
  id: string
  initialUrl?: string
  /** Saved while its page shut agents out: it is loaded again only when the person goes to the tab. */
  asks?: boolean
}

/** What each tab's page last said about itself (title, favicon), kept for the
 *  session so a chat switch (which remounts this strip) doesn't drop every
 *  tab back to a bare hostname until its page next navigates. */
const pageLook = new Map<string, { title?: string; favicon?: string }>()

/** Pages that shut agents out now, or did when they were closed with the pane: the site, while it has no page yet. */
const pageAsks = new Map<string, string>()
/** Tabs whose page is, or asks for, another site than their address says: the name the person sees, and only they. */
const shownNames = new Map<string, string>()
const asking = (tabs: Tab[]): ReadonlySet<string> => new Set(tabs.filter((t) => t.asks).map((t) => t.id))

/** Tabs closed in this run, per chat, newest last (⇧⌘T, or a tab's menu). */
const closedTabs = new Map<string, { url: string; after?: string }[]>()
const MAX_CLOSED = 20
/** The tab a link was opened from. */
const openedFrom = new Map<string, string>()

const newTabId = (basePaneId: string): string =>
  `${basePaneId}::t${Date.now()}-${Math.random().toString(36).slice(2, 5)}`

function load(basePaneId: string, initialUrl?: string): Tab[] {
  const saved = savedTabs(basePaneId)
  return saved.length ? saved : [{ id: basePaneId, initialUrl }]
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
  // Something was opened for this chat while its browser was not up: in front, in the tab that takes it.
  const [chosenId, setChosenId] = useState<string | null>(() => (openWaits(basePaneId) ? chatTab(tabs, basePaneId) : null))
  const activeId = chosenId && tabs.some((t) => t.id === chosenId) ? chosenId : tabs[0].id
  /** What is meant for the chat, not for one tab, happens here. */
  const standId = chatTab(tabs.map((t) => ({ id: t.id, active: t.id === activeId })), basePaneId)
  const setStandIn = useStore((s) => s.setStandIn)
  useEffect(() => setStandIn(basePaneId, standId), [basePaneId, standId, setStandIn])
  // An opened file or address: its tab comes to the front.
  const openSeq = useStore((s) => s.previewSeq[basePaneId] ?? 0)
  const [seenSeq, setSeenSeq] = useState(openSeq)
  if (seenSeq !== openSeq) {
    setSeenSeq(openSeq)
    if (activeId !== standId) setChosenId(standId)
  }
  const pageUrls = useStore((s) => s.pageUrl)
  /**
   * Tabs brought back that would ask for a sign-in: loaded behind the page the person looks at, one shut agents
   * out of the browser, and computer use in every chat, with nothing on screen to say why.
   */
  const [waiting, setWaiting] = useState(() => asking(tabs))
  const onScreen = visible ? activeId : null
  useEffect(() => {
    setWaiting((cur) => (onScreen && cur.has(onScreen) ? new Set([...cur].filter((id) => id !== onScreen)) : cur))
  }, [onScreen])
  // By the tab's own id, never the project's: chats of one project share that one,
  // so a page opened in one chat (an incognito one too) was saved as another's.
  const urlOf = useCallback(
    (t: Tab): string => pageUrls[t.id] || pageAsks.get(t.id) || (waiting.has(t.id) ? (t.initialUrl ?? '') : ''),
    [pageUrls, waiting]
  )

  // The project's page (the file's chip, the sidebar's badge) is the first tab's; without one, its stand-in's.
  const standUrl = standId === basePaneId ? null : (pageUrls[standId] ?? '')
  const setPageUrl = useStore((s) => s.setPageUrl)
  useEffect(() => {
    if (standUrl === null || !workspaceId) return
    setPageUrl(workspaceId, standUrl)
    return () => setPageUrl(workspaceId, '')
  }, [standUrl, workspaceId, setPageUrl])

  // Each tab's page title and favicon, straight from its pane's own state
  // events (the same ones BrowserPane's toolbar listens to).
  const [looks, bumpLook] = useState(0)
  // Sorted: a reorder changes neither who is listened to nor where a page sits in the DOM.
  const tabIds = tabs
    .map((t) => t.id)
    .sort()
    .join('|')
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
        const asked = pageAsks.get(id)
        const named = shownNames.get(id)
        if (s.tabName) shownNames.set(id, s.tabName)
        else shownNames.delete(id)
        if (s.asks) pageAsks.set(id, s.asksAt ?? '')
        else pageAsks.delete(id)
        if (prev?.title === next.title && prev?.favicon === next.favicon && asked === pageAsks.get(id) && named === shownNames.get(id)) return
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
    const saved = load(basePaneId, initialUrl)
    setTabs(saved)
    setWaiting(asking(saved))
    setChosenId(openWaits(basePaneId) ? chatTab(saved, basePaneId) : null)
    setSeenSeq(openSeq)
  }

  useEffect(() => {
    saveTabs(
      basePaneId,
      tabs.map((t) => ({
        id: t.id,
        initialUrl: urlOf(t) || (t.initialUrl && bareAddress(t.initialUrl)),
        ...(waiting.has(t.id) || pageAsks.has(t.id) ? { asks: true } : {})
      }))
    )
  }, [basePaneId, tabs, urlOf, waiting, looks])
  const toggleBrowser = useStore((s) => s.toggleBrowser)
  const closePane = (): void => {
    window.cove.browserPaneClosed(basePaneId)
    toggleBrowser(workspaceId ?? basePaneId.split('::')[0], true)
  }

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

  // `to`: the tab's new place. The page on screen stays the same one.
  const moveTab = (id: string, to: number): void => {
    const from = tabs.findIndex((t) => t.id === id)
    if (from < 0 || to < 0 || to >= tabs.length || to === from) return
    setChosenId(activeId)
    setTabs(arrayMove(tabs, from, to))
  }
  // By key or menu the tab can land out of sight: bring the row to it. (A dragged one is
  // dropped where the person is looking, so the row stays put.)
  const stepTab = (id: string, to: number): void => {
    moveTab(id, to)
    requestAnimationFrame(() =>
      stripRef.current
        ?.querySelector(`[data-tab-id="${id}"]`)
        ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    )
  }
  const sensors = useDragSensors()
  const [dragging, setDragging] = useState(false)
  // The release after a drag (or after Esc) must not count as a click on the tab.
  const dragged = useRef(false)

  const openTab = (
    url?: string,
    { id, after, background }: { id?: string; after?: string; background?: boolean } = {}
  ): void => {
    const t: Tab = { id: id ?? newTabId(basePaneId), initialUrl: url }
    // `chosenId` null means "the first one": pin it, or a tab put before it would come to the front.
    setChosenId(background ? activeId : t.id)
    setTabs((cur) => {
      const at = cur.findIndex((x) => x.id === after)
      if (at < 0) return [...cur, t]
      // After the ones the same page already opened, so three ⌘-clicks read left to right.
      let to = at + 1
      while (to < cur.length && openedFrom.get(cur[to].id) === after) to++
      openedFrom.set(t.id, after!)
      return [...cur.slice(0, to), t, ...cur.slice(to)]
    })
  }

  const reopenTab = (): void => {
    const last = closedTabs.get(basePaneId)?.pop()
    if (last) openTab(last.url, { after: last.after })
  }

  const stepActive = (by: 1 | -1): void => {
    const i = tabs.findIndex((t) => t.id === activeId)
    setChosenId(tabs[(i + by + tabs.length) % tabs.length].id)
  }

  const closeTab = (id: string): void => {
    // The base pane is this chat's one durable browser — closing "the tab"
    // when there is only one means closing the whole pane, which the ✕ in the
    // toolbar already does; the tab strip's own ✕ only ever removes an EXTRA
    // tab, never the last one.
    if (tabs.length <= 1) return
    const gone = tabs.findIndex((t) => t.id === id)
    const url = gone >= 0 ? urlOf(tabs[gone]) : ''
    if (url)
      closedTabs.set(basePaneId, [
        ...(closedTabs.get(basePaneId) ?? []).slice(1 - MAX_CLOSED),
        { url, after: tabs[gone - 1]?.id }
      ])
    setTabs((cur) => {
      const i = cur.findIndex((t) => t.id === id)
      const next = cur.filter((t) => t.id !== id)
      // Back to the page a link was opened from, as every browser does; else its neighbour.
      const from = next.find((t) => t.id === openedFrom.get(id))
      if (id === activeId) setChosenId((from ?? next[Math.min(i, next.length - 1)] ?? next[0]).id)
      return next
    })
    // The page itself too: left alive out of sight, it could go on starting downloads nobody can answer.
    window.cove.browserDestroy(id)
  }

  // A page picked in the history or bookmarks with ⌘ held: beside the tab the panel was opened from.
  useEffect(() => {
    const on = (e: Event): void => {
      const { paneId, url } = (e as CustomEvent<{ paneId: string; url: string }>).detail
      if (!tabs.some((t) => t.id === paneId)) return
      e.preventDefault()
      openTab(url, { after: paneId, background: true })
    }
    window.addEventListener(OPEN_BESIDE, on)
    return () => window.removeEventListener(OPEN_BESIDE, on)
  })

  // browser_open_tab / browser_switch_tab / browser_close_tab, from this
  // chat's own agent — filtered to OUR basePaneId, since every open chat with
  // a browser has one of these mounted at once.
  useEffect(() => {
    return window.cove.onBrowserTabsCommand(({ basePaneId: forId, op, url, tabId, background, after }) => {
      if (forId !== basePaneId) return
      if (op === 'open') openTab(url, { id: tabId, background, after })
      else if (op === 'reopen') reopenTab()
      else if (op === 'next' || op === 'prev') stepActive(op === 'next' ? 1 : -1)
      else if (tabs.some((t) => t.id === tabId)) {
        if (op === 'switch') setChosenId(tabId!)
        else closeTab(tabId!)
      }
    })
  })

  return (
    <div className={`chat-browser-tabs${mini ? ' mini' : ''}`}>
      <div
        className={`cbt-strip${dragging ? ' dragging' : ''}`}
        role="tablist"
        ref={stripRef}
        onPointerDownCapture={() => (dragged.current = false)}
      >
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          modifiers={[alongTheRow]}
          autoScroll={{ threshold: { x: 0.15, y: 0 } }}
          onDragStart={() => {
            dragged.current = true
            setDragging(true)
          }}
          onDragCancel={() => setDragging(false)}
          onDragEnd={({ active, over }) => {
            setDragging(false)
            if (over)
              moveTab(
                String(active.id),
                tabs.findIndex((t) => t.id === over.id)
              )
          }}
        >
          <SortableContext items={tabs.map((t) => t.id)} strategy={horizontalListSortingStrategy}>
            {tabs.map((t, i) => {
              const url = urlOf(t)
              // One that is not loaded has its site's name, not what the page before said.
              const look = url && !waiting.has(t.id) ? pageLook.get(t.id) : undefined
              const name = waiting.has(t.id) ? undefined : shownNames.get(t.id)
              const label = name ?? tabLabel(url, look?.title)
              const on = t.id === activeId
              return (
                <TabButton
                  key={t.id}
                  id={t.id}
                  url={url}
                  label={label}
                  tip={name || !url ? label : `${label}\n${url}`}
                  favicon={name ? undefined : look?.favicon}
                  on={on}
                  // Safari's hairline between two quiet tabs; never beside the raised one.
                  sep={i > 0 && !on && tabs[i - 1].id !== activeId}
                  place={i}
                  count={tabs.length}
                  onSelect={(byKey) => {
                    if (byKey || !dragged.current) setChosenId(t.id)
                  }}
                  onClose={() => closeTab(t.id)}
                  onMove={(to) => stepTab(t.id, to)}
                  onDuplicate={url ? () => openTab(url, { after: t.id }) : undefined}
                  onCloseOthers={() => {
                    for (const o of tabs) if (o.id !== t.id) closeTab(o.id)
                    setChosenId(t.id)
                  }}
                  onReopen={closedTabs.get(basePaneId)?.length ? reopenTab : undefined}
                />
              )
            })}
          </SortableContext>
        </DndContext>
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
        {/* In id order, not tab order: moving a tab never moves or reloads a page. */}
        {[...tabs]
          .sort((a, b) => a.id.localeCompare(b.id))
          .filter((t) => t.id === onScreen || !waiting.has(t.id))
          .map((t) => (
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
                closable={t.id === basePaneId && closable}
                // "Close this preview pane" closes the whole browser surface for the chat, from any
                // tab: the last one has no ✕ in the strip, and it need not be the first.
                onClosePane={closable ? closePane : undefined}
                standsFor={t.id === standId ? { basePaneId } : undefined}
              />
            </div>
          ))}
      </div>
    </div>
  )
}

/** Sideways only, and never out of the row (a long one scrolls under the carried tab). */
const alongTheRow: Modifier = ({ transform, draggingNodeRect, containerNodeRect }) => {
  let x = transform.x
  if (draggingNodeRect && containerNodeRect)
    x = Math.min(
      Math.max(x, containerNodeRect.left - draggingNodeRect.left),
      containerNodeRect.right - draggingNodeRect.right
    )
  return { ...transform, x, y: 0 }
}

/** One tab: click to show it, drag or ⌥← / ⌥→ to move it, right-click for Move left / right. */
function TabButton({
  id,
  url,
  label,
  tip,
  favicon,
  on,
  sep,
  place,
  count,
  onSelect,
  onClose,
  onMove,
  onDuplicate,
  onCloseOthers,
  onReopen
}: {
  id: string
  url: string
  label: string
  /** What the pointer over it says. */
  tip: string
  favicon?: string
  on: boolean
  sep: boolean
  place: number
  count: number
  onSelect: (byKey?: boolean) => void
  onClose: () => void
  onMove: (to: number) => void
  /** Not for an empty tab. */
  onDuplicate?: () => void
  onCloseOthers: () => void
  /** Only when a closed tab can come back. */
  onReopen?: () => void
}): React.JSX.Element {
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({
    id,
    transition: still() ? null : SLIDE,
    disabled: count < 2
  })
  return (
    <div
      ref={setNodeRef}
      role="tab"
      tabIndex={0}
      aria-selected={on}
      aria-label={`${label}, tab ${place + 1} of ${count}`}
      aria-keyshortcuts={count > 1 ? 'Alt+ArrowLeft Alt+ArrowRight' : undefined}
      data-tab-id={id}
      className={`cbt-tab${on ? ' on' : ''}${sep ? ' sep' : ''}${isDragging ? ' carried' : ''}`}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...listeners}
      onClick={() => onSelect()}
      onAuxClick={(e) => {
        if (e.button === 1 && count > 1) onClose()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        showLocalMenu(e.clientX, e.clientY, [
          { label: 'Move Tab Left', enabled: place > 0, run: () => onMove(place - 1) },
          { label: 'Move Tab Right', enabled: place < count - 1, run: () => onMove(place + 1) },
          { label: 'Duplicate Tab', enabled: !!onDuplicate, run: () => onDuplicate?.() },
          { label: 'Reopen Closed Tab', enabled: !!onReopen, run: () => onReopen?.() },
          { label: 'Close Tab', enabled: count > 1, run: onClose },
          { label: 'Close Other Tabs', enabled: count > 1, run: onCloseOthers }
        ])
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.shiftKey) return
        const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
        if (e.altKey && by) {
          e.preventDefault()
          e.stopPropagation()
          const tab = e.currentTarget
          onMove(place + by)
          // Moving a node can drop its focus.
          requestAnimationFrame(() => tab.focus())
        } else if (!e.altKey && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault()
          onSelect(true)
        }
      }}
      title={tip}
    >
      {favicon ? (
        <img className="cbt-tab-icon" src={favicon} alt="" draggable={false} />
      ) : (
        <GlobeIcon />
      )}
      <span className="cbt-tab-label">
        {label}
        {!url && <span className="cbt-tab-hint">Type an address</span>}
      </span>
      {count > 1 && (
        <button
          className="cbt-tab-x"
          title="Close tab"
          aria-label="Close tab"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            onClose()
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
