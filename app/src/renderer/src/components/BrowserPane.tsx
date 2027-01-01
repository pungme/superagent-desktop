import { namesIncognito } from '../lib/incognito-storage'
import { bareAddress } from '../../../shared/bare-address'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { BrowserBars, HeldSearch } from './BrowserBars'
import { BrowserSourceMenu } from './BrowserSourceMenu'
import { browsingHere, coverKind } from '../lib/pane-cover'
import type { BrowserState } from '../../../preload'
import { useStore } from '../state'
import { enterTarget, interpretOmnibox, topHit } from '../lib/omnibox'
import { openBrowserLibrary } from '../lib/browser-library'
import { keyLabel } from '../lib/platform'
import { NewTabPage, useTopPages } from './NewTabPage'
import { BookmarkStar, Star } from './BookmarkStar'
import { Unseen } from './Unseen'
import { markUnseen } from '../lib/agent-guard'
import { connectionOf } from '../../../shared/site-address'

interface BrowserPaneProps {
  paneId: string
  /** The workspace this pane belongs to. paneId may be workspace::chat (per-chat
      views), so workspace-level things (saved URL, sidebar badge, the browsing
      indicator) key off this, not paneId. Defaults to paneId when omitted. */
  workspaceId?: string
  partition: string
  initialUrl?: string
  visible?: boolean
  /** A code project's own page; a browser project *is* the pane. */
  closable?: boolean
  /** Code projects can dismiss the pane: its ✕, on whichever tab is on screen. */
  onClosePane?: () => void
  /**
   * Something is on top of this pane that the pane itself cannot know about —
   * on the desktop, a window stacked over the browser's. A native view paints
   * above all HTML, so the page has to stand down and let its still stand in.
   */
  occluded?: boolean
  /**
   * Changes whenever the pane may have MOVED rather than resized.
   *
   * The native view is positioned in window coordinates, and the only things
   * that re-push those coordinates are a ResizeObserver on the host and the
   * window's own resize event. Neither fires when a surface merely moves — drag
   * a desktop window and the page stayed behind at the old coordinates. There
   * is no position observer in the platform, so whoever moves the pane says so.
   */
  positionKey?: string
  /**
   * Corner radius for a pane that fills a rounded window. A native view is not
   * clipped by anything's CSS, so square corners sat inside the window's arcs
   * with a wedge of frame showing through each one. Electron's radius is
   * uniform, so the top arcs are backfilled to read square — the page meets a
   * toolbar up there, not a corner.
   */
  radius?: number
  /**
   * Fill the pane rather than simulating a desktop screen. A project preview
   * wants the simulated viewport — it is showing you a site as a visitor sees
   * it. A browser tab is not a preview of anything: it should fill its window.
   */
  fill?: boolean
  /** This tab stands for its chat (shared/chat-tabs.ts): what is opened for the chat loads here. */
  standsFor?: { basePaneId: string }
  /** Fill the pane whatever the saved viewport, for now (the big page over the Conductor). */
  forceFill?: boolean
  /** Shown as a mini inside a narrow window of a split: fitted from desktop width, no chrome. */
  mini?: boolean
}

interface Suggestion {
  kind: 'url' | 'search' | 'bookmark'
  target: string // full URL to load
  label: string // primary line
  sub?: string // secondary line (e.g. the URL under a title)
  /** From the person's history or bookmarks. */
  kept?: boolean
}

/** The address of a suggestion. Pages of one site differ in its end, so with little room the site gives way first. */
function Where({ address }: { address: string }): React.JSX.Element {
  const [, site = address, page = ''] = /^(?:https?:\/\/(?:www\.)?)?([^/?#]*)(.*)$/i.exec(address) ?? []
  return (
    <span className="omnibox-sub">
      <span>{site}</span>
      {page.length > 1 && <bdi>{page}</bdi>}
    </span>
  )
}

/** The list is as wide as the bar when that is wider than a narrow address field, up to this. */
const SUGGEST_W = 480

function holdFromAgents(input: HTMLInputElement, on: boolean): void {
  input.toggleAttribute('data-agent-off', on)
  markUnseen(input, on)
}

// Monochrome line icons for the viewport switcher (kept black/white/gray).
function DesktopIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <rect x="1.5" y="2.5" width="13" height="9" rx="1" />
      <path d="M6 14h4M8 11.5V14" strokeLinecap="round" />
    </svg>
  )
}
function MobileIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <rect x="4.5" y="1.5" width="7" height="13" rx="1.4" />
      <path d="M7 12.5h2" strokeLinecap="round" />
    </svg>
  )
}
// Desktop + phone side by side ("both"), drawn to the same weight as the others
// so it doesn't read as a dim/disabled glyph.
function BothIcon(): React.JSX.Element {
  return (
    <svg
      width="16"
      height="14"
      viewBox="0 0 18 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <rect x="1.3" y="3" width="9" height="7" rx="1" />
      <path d="M4 12.5h4M6 10v2.5" strokeLinecap="round" />
      <rect x="11.7" y="2.5" width="5" height="11" rx="1.2" />
      <path d="M13.4 11.5h1.6" strokeLinecap="round" />
    </svg>
  )
}
function FitIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <path
        d="M2 5.5V2.5h3M11 2.5h3v3M14 10.5v3h-3M5 13.5H2v-3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// Height of the omnibar when it's docked onto the desktop floating card (so the
// card reads as a self-contained browser window). Native view is pushed down by it.
const CARD_OMNIBAR_H = 40
// The omnibar floats as its own pill above the page card, with this gap between
// them — so the page is a clean rounded rectangle and the bar a separate one, no
// corner-colour masks faking a square top.
const CARD_OMNIBAR_GAP = 10
// The native view's radius is uniform (no per-corner API), HTML never paints
// over web contents, and plain native Views don't either — but sibling
// WebContentsViews DO (verified on screen: the red-box probe). So desktop mode
// rounds the page on all four corners for a real rounded bottom, and two tiny
// web-view masks painted the omnibar's colour square off the top pair — flush
// under the docked omnibar. Mobile keeps a plain radius; nothing is butted
// against a floating phone.
const PANE_RADIUS = 10

/** A local PDF or picture: for reading, not a site to be looked at in a screen of some size. */
const isDocument = (url: string): boolean =>
  url.startsWith('file://') && /\.(pdf|png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i.test(url.split(/[?#]/)[0])

/** Per pane, the previewSeq already navigated for — survives remounts. */
const handledPreviewSeq = new Map<string, number>()
/** Something was opened under this id that no pane has loaded yet. */
export const openWaits = (id: string): boolean => {
  const seq = useStore.getState().previewSeq[id]
  return !!seq && handledPreviewSeq.get(id) !== seq
}

/** The width a mini's page lays itself out at (a desktop layout), scaled to fit. */
export const MINI_LAYOUT_W = 1280

/** The corner of a mini's page: the card's 12px less its 3px inset. */
const MINI_PAGE_RADIUS = 9

export function BrowserPane({
  paneId,
  workspaceId: workspaceIdProp,
  partition,
  initialUrl,
  visible = true,
  closable = false,
  onClosePane,
  fill = false,
  occluded = false,
  forceFill = false,
  standsFor,
  positionKey,
  radius = 0,
  mini = false
}: BrowserPaneProps): React.JSX.Element {
  // paneId is workspace::chat for per-chat views; the workspace is the part
  // before '::'. Used for sidebar/browsing/saved-URL, which are per project.
  const workspaceId = workspaceIdProp ?? paneId.split('::')[0]
  const openId = standsFor?.basePaneId ?? paneId
  const previewUrl = useStore((s) => s.previewUrls[openId])
  /**
   * The latest requested URL, for the create callback below. `initialUrl` is
   * whatever this pane had last run; when the pane is re-mounted (leaving the
   * file viewer, say) that value is stale, and because browserCreate resolves
   * after the previewUrl effect has already navigated, it would clobber the
   * page you just asked for with the one before it.
   */
  const previewUrlRef = useRef<string | undefined>(previewUrl)
  /**
   * Which open-request this pane has already acted on. Module-level because it
   * must survive a remount: the whole point is telling "the pane came back and
   * previewUrl is just what it said last time" (leave the page alone) from "the
   * user clicked a file while the pane was closed" (navigate, whatever the pane
   * still has loaded — this was the 'clicked a PDF, got the old PDF' bug).
   */
  const previewSeq = useStore((s) => s.previewSeq[openId] ?? 0)
  const previewSeqRef = useRef(previewSeq)
  const openIdRef = useRef(openId)
  // Auto-reload is a per-project preference (the idle-reload logic keys off the
  // workspace), so read/toggle it by workspace, not the per-chat pane id.
  const reloadOnIdle = useStore((s) => s.reloadOnIdle[workspaceId] ?? true)
  const setReloadOnIdle = useStore((s) => s.setReloadOnIdle)
  // This pane's own agent only (lib/pane-cover.ts), not any chat of the project.
  const browsing = useStore((s) => browsingHere(s.browsingPaneId, paneId))
  const stopBrowsing = useStore((s) => s.stopBrowsing)
  const hostRef = useRef<HTMLDivElement>(null)
  // The toolbar's own width: in a narrow pane (the Conductor's agents column leaves the page
  // ~240px) the less-used controls step aside so ✕ never spills over the chat beside it.
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [barW, setBarW] = useState(0)
  useEffect(() => {
    const el = toolbarRef.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setBarW(Math.round(e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // Paused for a Google sign-in (main/google-signin.ts): say so over the page.
  // The user's own browser, for the way out when Google refuses this one.
  const [yours, setYours] = useState<{ id: string; name: string } | null>(null)
  const [continueError, setContinueError] = useState<string | null>(null)
  const incognito = namesIncognito(paneId)
  useEffect(() => {
    if (!incognito) void window.cove.browsersYours?.().then(setYours)
  }, [incognito])
  const [handsOff, setHandsOff] = useState<{ on: boolean; refused: boolean }>({
    on: false,
    refused: false
  })
  useEffect(
    () =>
      window.cove.onBrowserHandsOff((s) => {
        if (s.paneId === paneId) setHandsOff({ on: s.on, refused: s.refused })
      }),
    [paneId]
  )
  const inputRef = useRef<HTMLInputElement>(null)
  const [state, setState] = useState<BrowserState>({
    url: '',
    title: '',
    canGoBack: false,
    canGoForward: false,
    loading: false
  })
  // Tell the sidebar this project has a page on screen — whoever opened it,
  // and whether or not anything of ours started a server for it.
  /** What the address bar says; everything kept or shared uses `state.url`. */
  const barUrl = state.bar ?? state.url
  const setPageUrl = useStore((s) => s.setPageUrl)
  useEffect(() => {
    setPageUrl(workspaceId, state.url || '')
    return () => setPageUrl(workspaceId, '')
  }, [workspaceId, state.url, setPageUrl])
  // And under its own id: chats of one project share the key above, and each saves its own tabs.
  useEffect(() => {
    if (workspaceId === paneId) return
    setPageUrl(paneId, state.url || '')
    return () => setPageUrl(paneId, '')
  }, [workspaceId, paneId, state.url, setPageUrl])
  // While a sign-in question is up, only the site that asks is named: the chat's header leaves its label out.
  const setPageAsks = useStore((s) => s.setPageAsks)
  const asksHere = !!visible && !!state.asking
  useEffect(() => {
    if (!asksHere) return
    const ws = paneId.split('::')[0]
    setPageAsks(ws, true)
    return () => setPageAsks(ws, false)
  }, [asksHere, paneId, setPageAsks])
  const [crashed, setCrashed] = useState(false)
  const [zoom, setZoom] = useState(1)
  // Host-relative rect of the simulated device screen, so an HTML card can sit
  // behind the native view and give it a floating, separated feel (shadow +
  // rounded corners on a distinct backdrop). null when not simulating (viewport
  // 'none' fills the pane). The native view draws on top; only the card's shadow
  // shows around it, which is the whole point.
  const [simFrame, setSimFrame] = useState<{
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  // Device simulation: 'none' fills the pane (raw); 'desktop'/'mobile' render the
  // page as a correctly-proportioned screen centered in the pane and zoomed to
  // fit — so a desktop site isn't squeezed into the narrow pane. Persisted per pane.
  const [savedViewport, setViewport] = useState<'none' | 'desktop' | 'mobile' | 'both'>(
    () =>
      (localStorage.getItem(`viewport:${paneId}`) as 'none' | 'desktop' | 'mobile' | 'both') ||
      (fill ? 'none' : 'desktop')
  )
  // `forceFill` (the page shown big over the Conductor): the page fills the pane until the person
  // picks a mode there; the saved mode is untouched and comes back when it closes.
  const [pickedWhileForced, setPickedWhileForced] = useState(false)
  if (!forceFill && pickedWhileForced) setPickedWhileForced(false)
  // A document fills the pane whatever the saved viewport (the miniature desktop is the wrong frame for it),
  // until the person picks one for it. Part of `viewport`, so the toolbar and the page go by the same thing:
  // when only the page knew, it lay over the address bar, Back and ✕.
  const [docMode, setDocMode] = useState(() => isDocument(previewUrlRef.current ?? initialUrl ?? ''))
  const pageUrlRef = useRef('')
  const pickedForRef = useRef<string | null>(null)
  const notePage = useCallback((url: string): void => {
    pageUrlRef.current = url
    if (pickedForRef.current !== url) pickedForRef.current = null
    setDocMode(isDocument(url) && pickedForRef.current === null)
  }, [])
  const pageViewport = docMode || (forceFill && !pickedWhileForced) ? 'none' : savedViewport
  // The new tab is our own screen, not a site to look at in a simulated one: it fills the pane at normal size.
  // The buttons keep showing (and setting) the mode the next page opens in.
  const viewport = state.empty ? 'none' : pageViewport
  const emptyRef = useRef(false)
  emptyRef.current = !!state.empty
  // syncBounds reads the mode through this ref so it can stay stable (deps: paneId
  // only) — otherwise recreating it on every mode change would re-run the pane's
  // setup effect and re-navigate to the initial URL.
  const viewportRef = useRef(viewport)
  // A mini (split view): the page fitted from desktop width, no chrome.
  const miniRef = useRef(mini)
  miniRef.current = mini
  // True while a device mode's fit-to-pane zoom may be applied to the page: also on mount, when the
  // page can still carry the one it had before the pane went away (main knows whose zoom it is). The
  // responsive ("Fit") mode never scales the page — its viewport is the pane's real
  // width — so on entering it (including a document forcing it) that sim zoom is
  // dropped back to 100%. A manual ⌘± zoom is the user's own and is kept.
  const simZoomedRef = useRef(true)
  const pickViewport = (v: 'none' | 'desktop' | 'mobile' | 'both'): void => {
    // An explicit choice wins over the document default, for as long as that document is open.
    pickedForRef.current = pageUrlRef.current
    setDocMode(false)
    localStorage.setItem(`viewport:${paneId}`, v)
    if (!emptyRef.current) viewportRef.current = v
    setViewport(v)
    if (forceFill) setPickedWhileForced(true)
  }
  // The agent's browser_set_viewport: the same switch as the buttons, so it
  // checks a phone layout in the real mobile viewport instead of building a
  // narrow wrapper page to imitate one.
  useEffect(
    () =>
      window.cove.onBrowserViewportCommand?.((c) => {
        if (c.paneId === paneId) pickViewport(c.viewport)
      }),
    // pickViewport only touches refs, setters and paneId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [paneId]
  )
  // Where the native view currently sits inside the host, and a still of it held
  // while an HTML overlay is up.
  const [viewRect, setViewRect] = useState<{
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  const [frozen, setFrozen] = useState<string | null>(null)
  // The freeze-frame is a blob object URL; it's revoked when replaced, but a pane
  // can unmount while still frozen (covered/away, then a chat or workspace switch)
  // — revoke the last one on unmount so it isn't leaked. (Ref, so the unmount
  // cleanup sees the current value rather than the mount-time null.)
  const frozenRef = useRef<string | null>(null)
  useEffect(() => {
    frozenRef.current = frozen
  }, [frozen])
  useEffect(
    () => () => {
      if (frozenRef.current) URL.revokeObjectURL(frozenRef.current)
    },
    []
  )

  // --- Seamless in-place snip ------------------------------------------------
  // Rather than a separate popup, freeze the page where it sits (paneCovered
  // below includes `snipping`, so the existing freeze-frame stands in at the
  // native view's exact rect) and let the user drag a crosshair selection right
  // on it, with everything else dimmed. On release, crop that region out of the
  // freeze still and drop it into the composer.
  const [snipping, setSnipping] = useState(false)
  // While the toolbar says "loading", check with main every couple of seconds: the spinner
  // only ever changes on an event, and one that was missed (the pane re-subscribing mid-load,
  // a quiet page that sends nothing more once loaded) left it spinning for good.
  useEffect(() => {
    if (!state.loading) return
    const t = setInterval(() => window.cove.browserStateRefresh(paneId), 2000)
    return () => clearInterval(t)
  }, [state.loading, paneId])
  // A reload of an already-cached local page can finish in a couple of
  // milliseconds — well under a frame — so `state.loading` can flip true and
  // false again without React ever painting the spin, and a click reads as
  // "nothing happened." Force the spin on for a minimum, actually-visible
  // stretch every time the button is pressed, regardless of how fast the real
  // load is.
  const [reloadFeedback, setReloadFeedback] = useState(false)
  const reloadFeedbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const showReloadFeedback = useCallback((): void => {
    setReloadFeedback(true)
    if (reloadFeedbackTimer.current) clearTimeout(reloadFeedbackTimer.current)
    reloadFeedbackTimer.current = setTimeout(() => setReloadFeedback(false), 600)
  }, [])
  const doReload = useCallback((): void => {
    showReloadFeedback()
    window.cove.browserReload(paneId)
  }, [paneId, showReloadFeedback])
  useEffect(
    () => () => {
      if (reloadFeedbackTimer.current) clearTimeout(reloadFeedbackTimer.current)
    },
    []
  )
  // ⌘R/⇧⌘R are handled up in WorkspaceView (it knows which pane is really on
  // screen for this chat) and call browserReload directly — this only mirrors
  // the same "you pressed it, here's the spin" feedback the button gives, so
  // the keyboard shortcut doesn't feel like it did nothing on a page that
  // reloads faster than a frame.
  useEffect(() => {
    const onFeedback = (e: Event): void => {
      const detail = (e as CustomEvent<{ paneId?: string }>).detail
      if (detail?.paneId === paneId) showReloadFeedback()
    }
    window.addEventListener('cove:browser-reload-feedback', onFeedback)
    return () => window.removeEventListener('cove:browser-reload-feedback', onFeedback)
  }, [paneId, showReloadFeedback])
  const snipStartRef = useRef<{ x: number; y: number } | null>(null)
  const [snipRect, setSnipRect] = useState<{ x: number; y: number; w: number; h: number } | null>(
    null
  )
  // Declared above the snip machinery, which reads it.
  const [twinFrame, setTwinFrame] = useState<{
    left: number
    top: number
    width: number
    height: number
  } | null>(null)
  const snipLayerRef = useRef<HTMLDivElement>(null)
  /**
   * The phone view's freeze-frame, for a side-by-side snip.
   *
   * In "both" mode the phone is a second native view, and a native view draws
   * above every scrim and crosshair this component can put up — so it either
   * comes down for the snip or it sits there, live and bright, on top of the
   * dimmed page. It comes down: photographed (browserShootTwin), replaced by
   * this still at the same rect, restored when the snip ends by the same
   * bounds sync that restores the main view. Which is also what makes the
   * phone SNIPPABLE at all: you drag on whichever picture you want.
   */
  const [twinStill, setTwinStill] = useState<string | null>(null)
  useEffect(() => {
    const onStart = (e: Event): void => {
      const d = (e as CustomEvent<{ workspaceId: string; source: string }>).detail
      if (d?.workspaceId === workspaceId && d?.source === 'browser') {
        setSnipRect(null)
        snipStartRef.current = null
        if (twinFrame) {
          void window.cove.browserShootTwin?.().then((bytes) => {
            if (!bytes || !bytes.length) return
            setTwinStill((prev) => {
              if (prev) URL.revokeObjectURL(prev)
              return URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/png' }))
            })
            window.cove.browserTwinBounds?.(paneId, null, 1)
          })
        }
        setSnipping(true)
      }
    }
    window.addEventListener('cove:start-snip', onStart)
    return () => window.removeEventListener('cove:start-snip', onStart)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, paneId, twinFrame])
  useEffect(() => {
    if (snipping || !twinStill) return
    // Snip over: the still has done its job; the bounds sync that follows
    // paneCovered flipping back puts the live phone view where it was.
    URL.revokeObjectURL(twinStill)
    setTwinStill(null)
  }, [snipping, twinStill])
  useEffect(() => {
    if (!snipping) return
    // The page view is hidden for the snip but keeps keyboard focus unless
    // told otherwise — and then Esc goes to a page nobody can see, which looks
    // like the app has locked up. Take focus first.
    window.cove.browserFocusShell?.()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setSnipping(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [snipping])
  const snipRel = (e: React.PointerEvent): { x: number; y: number } => {
    const box = snipLayerRef.current!.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(e.clientX - box.left, box.width)),
      y: Math.max(0, Math.min(e.clientY - box.top, box.height))
    }
  }
  const snipDown = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    const p = snipRel(e)
    snipStartRef.current = p
    setSnipRect({ x: p.x, y: p.y, w: 0, h: 0 })
  }
  const snipMove = (e: React.PointerEvent): void => {
    const s = snipStartRef.current
    if (!s) return
    const p = snipRel(e)
    setSnipRect({
      x: Math.min(s.x, p.x),
      y: Math.min(s.y, p.y),
      w: Math.abs(p.x - s.x),
      h: Math.abs(p.y - s.y)
    })
  }
  /** Where the crosshair lives: the page alone, or page + phone together. */
  const snipLayerRect = (() => {
    if (!viewRect) return null
    if (!twinStill || !twinFrame) return viewRect
    const left = Math.min(viewRect.left, twinFrame.left)
    const top = Math.min(viewRect.top, twinFrame.top)
    return {
      left,
      top,
      width: Math.max(viewRect.left + viewRect.width, twinFrame.left + twinFrame.width) - left,
      height: Math.max(viewRect.top + viewRect.height, twinFrame.top + twinFrame.height) - top
    }
  })()

  const snipUp = (): void => {
    const s = snipStartRef.current
    snipStartRef.current = null
    const rect = snipRect
    const layer = snipLayerRef.current
    // Which picture the drag started on decides what is being snipped: the
    // page, or the phone beside it. Coordinates are layer-relative and the
    // layer sits at viewRect, so the twin's box is translated into that space.
    const lr = snipLayerRect
    const twinBox =
      twinStill && twinFrame && lr
        ? {
            x: twinFrame.left - lr.left,
            y: twinFrame.top - lr.top,
            w: twinFrame.width,
            h: twinFrame.height
          }
        : null
    const mainBox =
      viewRect && lr
        ? {
            x: viewRect.left - lr.left,
            y: viewRect.top - lr.top,
            w: viewRect.width,
            h: viewRect.height
          }
        : null
    const fromTwin =
      !!twinBox &&
      !!s &&
      s.x >= twinBox.x &&
      s.x <= twinBox.x + twinBox.w &&
      s.y >= twinBox.y &&
      s.y <= twinBox.y + twinBox.h
    const source = fromTwin ? twinStill : frozen
    if (!s || !rect || rect.w < 6 || rect.h < 6 || !source || !layer || !mainBox) {
      setSnipping(false)
      return
    }
    // Clamp to the chosen picture and re-origin the selection inside it, so a
    // drag that strays past the phone's edge crops the phone, not the void.
    const box = fromTwin ? twinBox! : mainBox
    const cx = Math.max(rect.x, box.x)
    const cy = Math.max(rect.y, box.y)
    const clamped = {
      x: cx - box.x,
      y: cy - box.y,
      w: Math.min(rect.x + rect.w, box.x + box.w) - cx,
      h: Math.min(rect.y + rect.h, box.y + box.h) - cy
    }
    if (clamped.w < 6 || clamped.h < 6) {
      setSnipping(false)
      return
    }
    const layerW = box.w
    const layerH = box.h
    const img = new Image()
    img.onload = (): void => {
      // The still fills its box; scale selection → the still's own pixels.
      const sx = img.naturalWidth / layerW
      const sy = img.naturalHeight / layerH
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(clamped.w * sx))
      canvas.height = Math.max(1, Math.round(clamped.h * sy))
      const ctx = canvas.getContext('2d')
      if (ctx) {
        ctx.drawImage(
          img,
          clamped.x * sx,
          clamped.y * sy,
          clamped.w * sx,
          clamped.h * sy,
          0,
          0,
          canvas.width,
          canvas.height
        )
        window.dispatchEvent(
          new CustomEvent('cove:attach-image', { detail: { url: canvas.toDataURL('image/png') } })
        )
      }
      setSnipping(false)
    }
    img.onerror = (): void => setSnipping(false)
    img.src = source
  }
  // Page-coloured DOM backfills for the top corners (desktop mode): the rounded
  // top arcs reveal these instead of the grey card, so the top reads square.
  const [cornerFill, setCornerFill] = useState<{
    left: string
    right: string
    bottom: string
  } | null>(null)
  // Phone card of the side-by-side mode.
  const [addressInput, setAddressInput] = useState('')
  const [suggestions, setSuggestions] = useState<Suggestion[]>([])
  const [suggestIndex, setSuggestIndex] = useState(-1)
  const [showSuggest, setShowSuggest] = useState(false)
  const focusedRef = useRef(false)
  const suggestSeqRef = useRef(0)
  /** What the bar said when the suggestions on show were made. */
  const suggestForRef = useRef('')
  const pendingNavRef = useRef<string | null>(null)
  // The refs syncBounds reads are set in layout effects: the show/hide below runs in one, and must
  // see this render's values.
  const visibleRef = useRef(visible)
  useLayoutEffect(() => {
    visibleRef.current = visible
  }, [visible])

  // An open slide-over/modal must not be covered by the native browser view.
  const overlayOpen = useStore((s) => s.overlayCount > 0)
  const overlayRef = useRef(overlayOpen)
  useLayoutEffect(() => {
    overlayRef.current = overlayOpen
  }, [overlayOpen])

  // Read through a ref: syncBounds is a dependency of half the effects in here,
  // and rebuilding it on a prop that only ever changes once is not worth it.
  const radiusRef = useRef(radius)
  useEffect(() => {
    radiusRef.current = radius
  }, [radius])

  /**
   * Whether something is covering this pane. Declared here because syncBounds
   * reads it, and kept in step with paneCovered further down.
   */
  const coveredRef = useRef(false)
  /** The new tab is drawn by the window: the page is placed (viewRect) but not put up. */
  const newTabRef = useRef(false)

  const syncBounds = useCallback((): void => {
    // Don't position the native view while this workspace is hidden (it would
    // overlay the active one), while an HTML overlay is open (it would cover
    // it), or while the pane is covered by something else.
    //
    // That last one is what made every stacking fix temporary. Pushing bounds
    // re-attaches a detached view — that is how a pane comes back when you
    // return to it — so a covered pane that pushed bounds for any reason (a
    // resize tick, a window being dragged, a resync) undid its own freeze and
    // reappeared on top, at whatever bounds it last worked out. The freeze
    // must therefore hold the position too, not just the picture.
    if (!visibleRef.current || overlayRef.current || coveredRef.current) return
    const host = hostRef.current
    if (!host) return
    const r = host.getBoundingClientRect()
    const x0 = Math.round(r.x)
    const y0 = Math.round(r.y)
    const W = Math.round(r.width)
    const H = Math.round(r.height)
    const emit = (b: { x: number; y: number; width: number; height: number }): void => {
      // Host-relative copy for the freeze-frame still (see the overlay effect).
      const next = { left: b.x - x0, top: b.y - y0, width: b.width, height: b.height }
      setViewRect((v) =>
        v &&
        v.left === next.left &&
        v.top === next.top &&
        v.width === next.width &&
        v.height === next.height
          ? v
          : next
      )
      // What the pane is actually pinned to, for the reconciler below.
      sentRectRef.current = { x: x0, y: y0, width: W, height: H }
      if (!newTabRef.current) window.cove.browserSetBounds(paneId, b)
    }
    // WebContentsView bounds are window-relative CSS pixels.
    const mode = miniRef.current ? 'none' : viewportRef.current
    if (mode !== 'both') {
      setTwinFrame(null)
      window.cove.browserTwinBounds?.(paneId, null, 1)
    }
    if (miniRef.current) {
      // A mini shows the DESKTOP layout scaled down: the page lays itself out
      // at MINI_LAYOUT_W (zoom = pane width / that), never at the mini's own
      // narrow width (that gave a site its mobile layout, e.g. GitLab's hamburger).
      setSimFrame(null)
      const scale = Math.min(1, W / MINI_LAYOUT_W)
      window.cove.browserSetZoom?.(paneId, scale)
      simZoomedRef.current = true
      window.cove.browserSetRadius?.(paneId, MINI_PAGE_RADIUS)
      emit({ x: x0, y: y0, width: W, height: H })
      return
    }
    if (mode === 'none') {
      setSimFrame(null)
      // Responsive: the page's viewport IS the pane — it lays itself out for this
      // width (media queries fire as the pane resizes) at its real text size. No
      // zoom-to-width scaling; only the user's own ⌘± zoom applies.
      if (simZoomedRef.current) {
        simZoomedRef.current = false
        void window.cove.browserLeaveFrameZoom?.(paneId).then(setZoom)
      }
      // The page fills the pane edge to edge: square (Electron can't reliably
      // round a WebContentsView's bottom) and to the full height — no radius, and
      // no bottom inset, which used to leave a strip of backdrop under the page.
      // A mini's page is inset inside its rounded card: round it to match, or
      // its square corners paint over the card's edge (the native view sits above).
      window.cove.browserSetRadius?.(paneId, miniRef.current ? MINI_PAGE_RADIUS : 0)
      emit({ x: x0, y: y0, width: W, height: H })
      return
    }
    // Zooming out widens the page's layout viewport (window.innerWidth = px / zoom).
    // Optional-chained: during a preload/renderer hot-reload desync browserSetZoom
    // may be missing, and a throw here (inside an effect) would unmount the app.
    if (mode === 'desktop') {
      // Simulate a real 16:10 desktop screen (1440×900), scaled to fit INSIDE a
      // margin so the backdrop + shadow wrap it on every side — it reads as a
      // separate, floating screen rather than a page flush to the pane edges.
      const PAD = 22
      const [dw, dh] = [1440, 900]
      const scale = Math.min((W - PAD * 2) / dw, (H - PAD * 2) / dh)
      const sw = Math.round(dw * scale)
      const sh = Math.round(dh * scale)
      const left = Math.round((W - sw) / 2)
      const top = Math.round((H - sh) / 2)
      window.cove.browserSetZoom?.(paneId, scale)
      simZoomedRef.current = true
      setSimFrame({ left, top, width: sw, height: sh })
      // The omnibar floats as a separate pill above; the page card starts below
      // it plus the gap, and is rounded on all four corners (no top masks).
      window.cove.browserSetRadius?.(paneId, PANE_RADIUS)
      emit({
        x: x0 + left,
        y: y0 + top + CARD_OMNIBAR_H + CARD_OMNIBAR_GAP,
        width: sw,
        height: sh - CARD_OMNIBAR_H - CARD_OMNIBAR_GAP
      })
      return
    }
    if (mode === 'both') {
      // Desktop card on the left (with its docked omnibar), phone on the right —
      // one page, two engines, URL-synced from the desktop side.
      const PAD = 18
      const GAP = 16
      const [dw, dh] = [1440, 900]
      const [lw, lh] = [390, 844]
      // Phone gets its natural share of the width at equal height scale.
      const usableH = H - PAD * 2
      const phoneScale = Math.min(usableH / lh, ((W - PAD * 2 - GAP) * 0.24) / lw)
      const pw = Math.round(lw * phoneScale)
      const ph = Math.round(lh * phoneScale)
      const deskW = W - PAD * 2 - GAP - pw
      const scale = Math.min(deskW / dw, usableH / dh)
      const sw = Math.round(dw * scale)
      const sh = Math.round(dh * scale)
      const left = PAD
      const top = Math.round((H - sh) / 2)
      const ptop = Math.round((H - ph) / 2)
      const pleft = left + sw + GAP
      window.cove.browserSetZoom?.(paneId, scale)
      simZoomedRef.current = true
      window.cove.browserSetRadius?.(paneId, PANE_RADIUS)
      setSimFrame({ left, top, width: sw, height: sh })
      setTwinFrame({ left: pleft, top: ptop, width: pw, height: ph })
      emit({
        x: x0 + left,
        y: y0 + top + CARD_OMNIBAR_H + CARD_OMNIBAR_GAP,
        width: sw,
        height: sh - CARD_OMNIBAR_H - CARD_OMNIBAR_GAP
      })
      window.cove.browserTwinBounds?.(
        paneId,
        { x: x0 + pleft, y: y0 + ptop, width: pw, height: ph },
        phoneScale
      )
      return
    }
    // Mobile: a phone has a fixed tall aspect ratio, so it stays a centered device
    // scaled to fit inside a margin — so it floats with breathing room top/bottom
    // like the desktop card, not flush to the pane edges.
    const PAD = 22
    const [lw, lh] = [390, 844]
    const scale = Math.min((W - PAD * 2) / lw, (H - PAD * 2) / lh)
    const dw = Math.round(lw * scale)
    const dh = Math.round(lh * scale)
    const left = Math.round((W - dw) / 2)
    const top = Math.round((H - dh) / 2)
    window.cove.browserSetZoom?.(paneId, scale)
    simZoomedRef.current = true
    setSimFrame({ left, top, width: dw, height: dh })
    window.cove.browserSetRadius?.(paneId, PANE_RADIUS)
    // The omnibar floats above the phone card too (added when mobile got its own
    // address bar); the page starts below the bar plus the gap.
    emit({
      x: x0 + left,
      y: y0 + top + CARD_OMNIBAR_H + CARD_OMNIBAR_GAP,
      width: dw,
      height: dh - CARD_OMNIBAR_H - CARD_OMNIBAR_GAP
    })
  }, [paneId])

  // Layout keeps settling for a frame or two after a trigger — the toolbar
  // reflowing, a font landing, the entrance easing. A single sync can land
  // mid-settle and pin the native view a few px off its final spot, with nothing
  // to correct it: a ResizeObserver fires on the host's SIZE changing, not when
  // the host merely SHIFTS (the toolbar above it growing/shrinking moves it
  // without resizing it). Re-measure across the next frames and a short delay so
  // the settled position always wins. syncBounds early-returns when hidden or
  // covered, so a late tick after unmount is harmless.
  /**
   * The host rect the last push was computed from.
   *
   * Everything above corrects a KNOWN trigger — a resize, a resync, a settle.
   * The reconciler below needs to know what the truth was last time so it can
   * see when it stops being true for a reason nobody listed.
   */
  const sentRectRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null)

  const syncBoundsSettled = useCallback((): void => {
    syncBounds()
    requestAnimationFrame(() => {
      syncBounds()
      requestAnimationFrame(syncBounds)
    })
    window.setTimeout(syncBounds, 220)
  }, [syncBounds])

  // The effective mode changed without a pick (forceFill on or off, a new tab opened or left): follow it, and place the page.
  useEffect(() => {
    if (viewportRef.current === viewport) return
    viewportRef.current = viewport
    syncBoundsSettled()
  }, [viewport, syncBoundsSettled])

  // The omnibox dropdown is HTML and nothing renders above the native view, so
  // while it's open the pane freezes (same trick as modals): the dropdown floats
  // over a still of the page instead of shoving the live page down.
  const suggestOpen = showSuggest && suggestions.length > 0
  const suggestRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = suggestRef.current
    const bar = toolbarRef.current?.getBoundingClientRect()
    const field = list?.parentElement?.getBoundingClientRect()
    if (!list || !bar || !field) return
    const width = Math.max(field.width, Math.min(SUGGEST_W, bar.width - 8))
    // From the field's start, moved back only as far as the bar's end asks.
    const left = Math.min(0, bar.right - 4 - field.left - width)
    list.style.left = `${left}px`
    list.style.width = `${width}px`
  }, [suggestOpen, suggestions, barW])

  /**
   * While the user is in another app the live view is taken out of the window
   * (an attached view asks for focus when a page loads, and macOS then pulls the
   * whole app forward). Rather than leave a hole, freeze: the same capture the
   * overlays use stands in, so the pane still looks like the page from across
   * the desk, and the live view returns the moment the window is focused again.
   */
  const [away, setAway] = useState(false)
  useEffect(() => {
    return window.cove.onAppFocus?.((focused) => setAway(!focused))
  }, [])

  // The browser picker's menu (BrowserSourceMenu): the pane's own, so it freezes gently.
  const [menuOpen, setMenuOpen] = useState(false)
  const [starOpen, setStarOpen] = useState(false)
  // The person's own pages on a new tab: an agent can read the page itself, so the window draws them over it.
  const topPages = useTopPages(!!state.empty && !mini && !incognito)
  const newTab = topPages.length > 0
  const covers = { overlay: overlayOpen, away, occluded, snipping, menu: suggestOpen || menuOpen || starOpen }
  const cover = coverKind({ ...covers, newTab })
  const paneCovered = cover !== 'none'
  /** By something besides the new tab, which still follows the pane's size. */
  const coveredOver = coverKind(covers) !== 'none'
  useLayoutEffect(() => {
    coveredRef.current = coveredOver
    newTabRef.current = newTab
  }, [coveredOver, newTab])

  // Follow the page's corner colour: once immediately, then a lazy tick — catches
  // navigations, theme flips and repaints without chasing every frame.
  useEffect(() => {
    if (!visible || paneCovered || (viewport === 'none' && !radius)) return
    let alive = true
    const tick = async (): Promise<void> => {
      const c = await window.cove.browserSampleCorners?.(paneId)
      if (alive && c) setCornerFill(c)
    }
    void tick()
    // Each sample is a full capture of the page (main crops a thumbnail; the
    // rect capture is unreliable on zoomed views) — a GPU readback of a Retina
    // pane. Every 1.2 s per visible pane, that was a steady cost for a colour
    // that changes on navigation and theme flips, both covered by the burst
    // below. Five seconds is a safety net, not the mechanism.
    const t = window.setInterval(() => void tick(), 5000)
    // Navigations shouldn't wait for the next lazy tick — burst a few quick
    // samples so the corners match the new page almost immediately.
    const offState = window.cove.onBrowserState?.(paneId, () => {
      for (const ms of [120, 450, 1000]) window.setTimeout(() => void tick(), ms)
    })
    return () => {
      alive = false
      window.clearInterval(t)
      offState?.()
    }
  }, [visible, paneCovered, viewport, paneId, radius])

  // Show/hide the native view as this workspace becomes active/inactive or as an
  // HTML overlay opens/closes over it; re-sync when the dropdown opens/closes so
  // its top-clip is applied or removed.
  //
  // In a layout effect, not a plain one: the page is a native view above all HTML and comes down by
  // a message to main, which answers in order. Sent before anything the new view's own effects ask
  // main for, it is not queued behind their reads (it was, and the last Conductor's page stood over
  // the next one for as long as main took: "it show as ghost for a second"). The pane being left and
  // the one being shown are in the same commit, so one page replaces the other.
  useLayoutEffect(() => {
    if (visible && !coveredOver) syncBoundsSettled()
    else if (!visible) window.cove.browserHide(paneId)
    // The covered case is handled below, so the page can be frozen before it goes.
    // `paneCovered` too: the page comes back when the new tab drawn over it goes.
  }, [visible, coveredOver, paneCovered, paneId, syncBoundsSettled, positionKey])
  // Closed, or another pane in its place: the same, before the next frame.
  useLayoutEffect(() => () => window.cove.browserHide(paneId), [paneId])

  // Overlay opening: one IPC — main photographs the page and detaches the view
  // in the same handler, then the still stands in (~20 ms later). Detaching must
  // never wait on a renderer round-trip: the native view composites above ALL
  // HTML, so every frame it lingers is a frame the modal sits invisible under it.
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    if (cover === 'gentle' && window.cove.browserStill) {
      // Only the pane's own menu: picture first, view down after, so the page never blinks
      // out (it did: the view went and the still landed a few frames later, a white flash).
      const putUp = async (): Promise<void> => {
        const shot = await Promise.race([
          window.cove.browserStill(paneId).catch(() => null),
          new Promise<null>((r) => setTimeout(() => r(null), 400))
        ])
        if (cancelled) return
        if (shot && shot.length) {
          const url = URL.createObjectURL(new Blob([new Uint8Array(shot)], { type: 'image/jpeg' }))
          const img = new Image()
          img.src = url
          await img.decode().catch(() => undefined)
          if (cancelled) {
            URL.revokeObjectURL(url)
            return
          }
          setFrozen((prev) => {
            if (prev) URL.revokeObjectURL(prev)
            return url
          })
          // Two frames: the still is painted before the view leaves.
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          if (cancelled) return
        }
        // Detach (its own fresh still is not needed: the one above is up).
        await window.cove.browserFreeze?.(paneId).catch(() => window.cove.browserHide(paneId))
      }
      void putUp()
    } else if (paneCovered) {
      window.cove
        .browserFreeze?.(paneId)
        .then((shot) => {
          if (cancelled || !shot || !shot.length) return
          setFrozen((prev) => {
            if (prev) URL.revokeObjectURL(prev)
            return URL.createObjectURL(new Blob([new Uint8Array(shot)], { type: 'image/jpeg' }))
          })
        })
        .catch(() => window.cove.browserHide(paneId))
    } else if (frozen) {
      // Drop the still a frame after the live view is back, never before.
      requestAnimationFrame(() => {
        if (cancelled) return
        setFrozen((prev) => {
          if (prev) URL.revokeObjectURL(prev)
          return null
        })
      })
    }
    return () => {
      cancelled = true
    }
    // `frozen` is deliberately out of the deps: it's an output of this effect.
    // `cover`, not just paneCovered: a modal opening over the picker's menu (gentle → hard)
    // takes the page down at once instead of waiting for the gentle still.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cover, visible, paneId])

  // Re-apply on mode change: reposition/zoom for the newly selected mode (leaving
  // a device mode drops its fit-to-pane zoom — see simZoomedRef in syncBounds).
  useEffect(() => {
    syncBoundsSettled()
  }, [viewport, paneId, syncBoundsSettled])

  /** What the history was last told of this page. */
  const notedRef = useRef({ url: '', title: '' })
  /** An address on its way, or one that did not load: a visit when it is there. */
  const awaitedRef = useRef('')
  useEffect(() => {
    let alive = true
    const offState = window.cove.onBrowserState(paneId, (s) => {
      setState(s)
      // Remember where this pane is, so a code project's preview can come back
      // after an app restart (browser projects use workspace.browserUrl instead).
      if (/^(https?|file):/.test(s.url)) {
        // Where this pane already stood is no visit: a chat shown again, a start with yesterday's tabs.
        const got = localStorage.getItem(`paneUrl:${paneId}`) !== s.url || awaitedRef.current === s.url
        // A visit once the page is there: one on its way may never come.
        awaitedRef.current = got && !s.arrived ? s.url : ''
        const last = notedRef.current
        if (!s.arrived) {
          // Nothing to write down, nor its title: that is the address, or our "Couldn't load".
        } else if (got || last.url !== s.url || last.title !== s.title) {
          notedRef.current = { url: s.url, title: s.title }
          window.cove.historyRecord(s.url, s.title, paneId, got)
        }
        localStorage.setItem(`paneUrl:${paneId}`, s.url)
      }
      notePage(s.url)
      // A fresh load means the page recovered — drop any stale crash overlay.
      if (s.loading) setCrashed(false)
      // Re-assert the simulated size/zoom once a navigation settles (a page load
      // can reset the native view's zoom factor).
      else syncBounds()
    })
    const offCrash = window.cove.onBrowserCrashed(paneId, () => setCrashed(true))
    // Keep the zoom label in sync when the ⌘+/-/0 keys zoom the native pane.
    const offZoom = window.cove.onBrowserZoom(paneId, setZoom)

    window.cove.browserCreate(paneId, partition).then((currentUrl) => {
      if (!alive) return
      syncBoundsSettled()
      // A pane that already has a page loaded is one that was merely hidden (e.g.
      // when you switched to a chat with the browser closed) and is now back.
      // Leave it exactly as it was — re-navigating would reload it and throw away
      // any manual browsing. Only a genuinely fresh pane ('') gets navigated.
      // But DO seed the URL state: an already-loaded page emits no browser:state
      // event on re-show, so the omnibar sat empty over a visible website until
      // the next navigation.
      if (currentUrl) {
        setState((prev) => (prev.url || prev.empty ? prev : { ...prev, url: currentUrl }))
        notePage(currentUrl)
        // …unless an explicit open request arrived while this pane was down.
        // Without this, clicking a PDF with the pane closed remounted it, the
        // old page was "left exactly as it was", and the click did nothing —
        // the old PDF, not the one you clicked.
        const seq = previewSeqRef.current
        if (seq && handledPreviewSeq.get(openIdRef.current) !== seq && previewUrlRef.current) {
          handledPreviewSeq.set(openIdRef.current, seq)
          window.cove.browserNavigate(paneId, previewUrlRef.current)
        }
        return
      }
      // A URL to load, or the themed "new tab" empty state — but only for browser
      // projects. A code preview with no URL stays blank (as before) so it never
      // renders an out-of-place "type a URL" page floating over the chat.
      // What another tab already loaded for the chat is not this new tab's page.
      const asked =
        openIdRef.current === paneId || handledPreviewSeq.get(openIdRef.current) !== previewSeqRef.current
      const target = (asked ? previewUrlRef.current : undefined) ?? initialUrl
      if (target) {
        // Opened just now, or only where this pane was last time?
        const seq = previewSeqRef.current
        const restore = !(seq && previewUrlRef.current && handledPreviewSeq.get(openIdRef.current) !== seq)
        if (asked && previewSeqRef.current) handledPreviewSeq.set(openIdRef.current, previewSeqRef.current)
        window.cove.browserNavigate(paneId, target, restore)
      } else if (!closable) window.cove.browserShowEmpty(paneId)
    })

    const host = hostRef.current
    const ro = new ResizeObserver(syncBounds)
    if (host) ro.observe(host)
    window.addEventListener('resize', syncBounds)

    return () => {
      alive = false
      ro.disconnect()
      window.removeEventListener('resize', syncBounds)
      offState()
      offCrash()
      offZoom()
    }
  }, [paneId, partition, initialUrl, closable, syncBounds, syncBoundsSettled, notePage])

  // Main detaches panes while the user is in another app (so a loading page
  // can't pull the window forward). When they come back it asks for a re-sync;
  // pushing bounds re-attaches this pane — and only panes still mounted here.
  useEffect(() => {
    return window.cove.onBrowserResync(() => syncBoundsSettled())
  }, [syncBoundsSettled])
  // Split view moves windows without resizing them (a reorder, a window
  // closing beside this one); it says so every frame while they glide.
  // Into or out of a mini: refit (desktop width, scaled) where it now sits.
  useEffect(() => {
    syncBoundsSettled()
  }, [mini, syncBoundsSettled])
  useEffect(() => {
    window.addEventListener('cove:layout-moved', syncBounds)
    return () => window.removeEventListener('cove:layout-moved', syncBounds)
  }, [syncBounds])

  /**
   * The backstop: check that the page is still where the pane is, and put it
   * back if it is not.
   *
   * Every other correction here is tied to a trigger someone thought of — a
   * resize, a resync, an entrance animation settling. A native view lives above
   * the HTML rather than inside it, so anything that moves its slot WITHOUT one
   * of those triggers leaves the page sitting somewhere else on screen, and
   * nothing ever puts it back: the window zoomed, an ancestor transitioned, a
   * display changed under it. Users send screenshots of exactly this.
   *
   * Rather than keep adding triggers, this compares where the pane is with
   * where it was last pinned, four times a second, and corrects any drift. One
   * getBoundingClientRect per tick, and it heals causes nobody has met yet.
   */
  useEffect(() => {
    const check = (): void => {
      const host = hostRef.current
      const last = sentRectRef.current
      if (!host || !last) return
      if (!visibleRef.current || overlayRef.current || coveredRef.current) return
      const r = host.getBoundingClientRect()
      const moved =
        Math.abs(Math.round(r.x) - last.x) >= 1 ||
        Math.abs(Math.round(r.y) - last.y) >= 1 ||
        Math.abs(Math.round(r.width) - last.width) >= 1 ||
        Math.abs(Math.round(r.height) - last.height) >= 1
      if (moved) syncBounds()
      else if (Date.now() - lastBeat >= 1000) {
        // Main detaches a visible pane it has not heard from in a few seconds
        // (a hide that never fired must not leave the page over the app).
        lastBeat = Date.now()
        window.cove.browserAlive?.(paneId)
      }
    }
    let lastBeat = 0
    const t = window.setInterval(check, 250)
    return () => window.clearInterval(t)
  }, [syncBounds, paneId])

  // The pane's entrance animation (pane-in / browser-frame-in) transforms an
  // ancestor of the host. getBoundingClientRect includes transforms, so any
  // bounds sync during those ~0.24s measures a shifted, scaled rect and pins the
  // native view off-position — and nothing re-measures once the transform clears,
  // so it stays misaligned (a page sitting a few px low, slightly inset). Re-sync
  // the instant the entrance finishes, when the ancestor is back at its real spot.
  useEffect(() => {
    const onEnd = (e: AnimationEvent): void => {
      if (e.animationName !== 'pane-in' && e.animationName !== 'browser-frame-in') return
      const host = hostRef.current
      if (host && e.target instanceof Node && e.target.contains(host)) syncBoundsSettled()
    }
    document.addEventListener('animationend', onEnd)
    return () => document.removeEventListener('animationend', onEnd)
  }, [syncBoundsSettled])

  // Navigate when a preview URL is requested (e.g. clicking a port chip, opening
  // a file). The INITIAL page is loaded by the create effect, which leaves an
  // already-loaded page untouched — so this effect must not re-fire the stored
  // preview URL on mount. Otherwise a pane that was merely hidden and restored
  // (now common, since each chat shows its own surface) snaps back to whatever
  // was last opened here — e.g. a PDF you opened once reappearing every time the
  // pane remounts, yanking you off the page you were actually browsing.
  const previewNavReady = useRef(false)
  useEffect(() => {
    if (!previewNavReady.current) {
      previewNavReady.current = true
      return
    }
    // Not again when only the tab that stands for the chat changed.
    if (previewUrl && !(previewSeq && handledPreviewSeq.get(openId) === previewSeq)) {
      if (previewSeq) handledPreviewSeq.set(openId, previewSeq)
      window.cove.browserNavigate(paneId, previewUrl)
    }
    // previewSeq is a dependency so clicking the SAME file again still
    // navigates — "already showing that URL" is not the same as showing it,
    // if manual browsing has since moved the page.
  }, [paneId, openId, previewUrl, previewSeq])

  useEffect(() => {
    previewUrlRef.current = previewUrl
    previewSeqRef.current = previewSeq
    openIdRef.current = openId
  })

  // Mirror the real page URL into the bar — but only on an actual URL change and
  // only while the user isn't editing, so typed text never flickers to a stale value.
  useEffect(() => {
    pendingNavRef.current = null
    if (!focusedRef.current) setAddressInput(barUrl)
  }, [barUrl, state.asks, state.asking])

  // Remember the last page so the preview restores it next launch. Debounced.
  // Only for BROWSER projects: their pane is the workspace, so one workspace-level
  // browserUrl is right. A code project's pane is per-chat (paneId = ws::chat) and
  // each chat keeps its own page in paneUrl:<paneId> above — writing a single
  // workspace-level browserUrl here would clobber every chat's page with whichever
  // one navigated last, and restore them all to it on a cold start.
  useEffect(() => {
    if (closable) return // closable === true means a code project (not browser)
    if (incognito) return // the project's next chat would open an incognito chat's page
    if (!/^https?:\/\//i.test(state.url)) return
    const t = setTimeout(() => {
      // Main says so too, and refuses it.
      void window.cove.libraryMayKeep(paneId).then((may) => {
        if (may) void window.cove.updateWorkspace(workspaceId, { browserUrl: state.url }, paneId)
      })
    }, 1000)
    return () => clearTimeout(t)
  }, [state.url, paneId, closable, workspaceId, incognito])

  const doZoom = async (action: 'in' | 'out' | 'reset'): Promise<void> => {
    setZoom(await window.cove.browserZoom(paneId, action))
  }

  /** Typed and gone nowhere, because it may hold a login (lib/omnibox.ts). */
  const [held, setHeld] = useState<string | null>(null)

  const go = (target: string): void => {
    // Show the destination immediately and hold it until the page actually loads
    // (the state.url effect clears pendingNav), so the bar doesn't blink backwards.
    // A list still on its way must not open over the page we are going to.
    suggestSeqRef.current++
    setHeld(null)
    // A name and password typed in it are used once, not left on screen.
    pendingNavRef.current = bareAddress(target)
    setAddressInput(pendingNavRef.current)
    window.cove.browserNavigate(paneId, target)
    setShowSuggest(false)
    setSuggestIndex(-1)
    inputRef.current?.blur()
  }

  /**
   * `complete`: the user is typing forwards, so the site they most likely mean is
   * put first and chosen (Enter goes there), and when what they typed starts its
   * address the bar fills in the rest, selected, as every browser does. Deleting
   * turns both off, so Backspace then Enter searches for exactly what is typed.
   */
  const refreshSuggestions = async (text: string, complete = false): Promise<void> => {
    const seq = ++suggestSeqRef.current
    setHeld(null)
    const primary = interpretOmnibox(text)
    const out: Suggestion[] = []
    // An incognito chat reads neither: what is typed there is matched with nothing the person keeps.
    const [hist, marks] = text.trim() && !incognito
      ? await Promise.all([
          window.cove.historySearch(text.trim()).catch(() => []),
          window.cove.bookmarkSearch(text.trim()).catch(() => [])
        ])
      : [[], []]
    // Drop results from a superseded keystroke so suggestions can't flicker back.
    if (seq !== suggestSeqRef.current) return
    const hit = complete ? topHit(text, hist) : null
    if (hit)
      out.push({ kind: 'url', target: hit.target, label: hit.title || hit.host, sub: hit.host, kept: true })
    if (primary && primary.kind !== 'held') {
      out.push(
        primary.kind === 'search'
          ? { kind: 'search', target: primary.target, label: `Search Google for “${text.trim()}”` }
          : { kind: 'url', target: primary.target, label: text.trim() }
      )
    }
    // What the person kept, before what they only passed by.
    for (const b of marks)
      if (!out.some((s) => s.target === b.url))
        out.push({ kind: 'bookmark', target: b.url, label: b.title, sub: b.url, kept: true })
    for (const h of hist) {
      if (out.some((s) => s.target === h.url)) continue
      out.push({ kind: 'url', target: h.url, label: h.title || h.url, sub: h.url, kept: true })
      if (out.length >= 7) break
    }
    suggestForRef.current = text
    setSuggestions(out)
    setSuggestIndex(hit ? 0 : -1)
    setShowSuggest(out.length > 0)
    // Fill in the rest of the address, selected: typing on replaces it, Enter takes it.
    const input = inputRef.current
    if (
      hit?.kind === 'inline' &&
      input &&
      document.activeElement === input &&
      input.value === text &&
      hit.host.startsWith(text.toLowerCase())
    ) {
      const full = text + hit.host.slice(text.length)
      // At once, not a frame later: the next key must find the rest selected, or
      // fast typing lands after it ("appstoreconnect.apple.comps").
      holdFromAgents(input, true)
      input.value = full
      input.setSelectionRange(text.length, full.length)
      suggestForRef.current = full
      setAddressInput(full)
    }
  }

  // While the bar offers or holds what the person visited, an agent neither reads, pictures nor uses it.
  // (An agent's own typing is offered nothing: main/browser-library.ts.)
  const offersKept = showSuggest && suggestions.some((s) => s.kept)
  useLayoutEffect(() => {
    const input = inputRef.current
    if (!input || !offersKept) return
    holdFromAgents(input, true)
    return () => holdFromAgents(input, false)
  }, [offersKept])

  const onAddressKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (showSuggest && suggestions.length) {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setSuggestIndex((i) => (i + 1) % suggestions.length)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setSuggestIndex((i) => (i - 1 + suggestions.length) % suggestions.length)
        return
      }
    }
    if (e.key === 'Enter') {
      const target = enterTarget(e.currentTarget.value, {
        forValue: suggestForRef.current,
        targets: suggestions.map((s) => s.target),
        index: showSuggest ? suggestIndex : -1
      })
      if (target) go(target)
      else {
        const to = interpretOmnibox(e.currentTarget.value)
        setShowSuggest(false)
        setHeld(to?.kind === 'held' ? e.currentTarget.value : null)
      }
    } else if (e.key === 'Escape') {
      // Claim it, so dismissing the omnibox does not also close a panel behind.
      e.preventDefault()
      setShowSuggest(false)
      inputRef.current?.blur()
    }
  }

  // Desktop viewport docks the omnibar onto the floating card's top strip, so the
  // card reads as a self-contained browser window (the letterbox space sits above).
  // Absolute for the whole desktop mode (not just once simFrame is known) so the
  // host stays full-height when syncBounds measures it — otherwise the omnibar
  // flipping out of flow would resize the host and misplace the card by one frame.
  const onCard = !mini && (viewport === 'desktop' || viewport === 'both' || viewport === 'mobile')
  const toolbarStyle: React.CSSProperties | undefined = onCard
    ? simFrame
      ? {
          position: 'absolute',
          left: simFrame.left,
          // The card is placed inside the host, which a bar above it moves down.
          top: simFrame.top + (hostRef.current?.offsetTop ?? 0),
          width: simFrame.width,
          height: CARD_OMNIBAR_H
        }
      : { position: 'absolute', left: 0, top: 0, width: '100%', height: CARD_OMNIBAR_H }
    : undefined

  // Whether the below-card ✂ dock has the ~40px it needs between the card's
  // bottom edge and the pane's — a height-constrained card leaves only its 22px
  // pad, and the pill then hung out of the pane over the content underneath.
  const dockFits =
    !!simFrame &&
    !!hostRef.current &&
    simFrame.top + simFrame.height + 40 <= hostRef.current.clientHeight

  /** Plain http to a real site: others on the way can read it. This Mac's own pages are not that. */
  const connection = connectionOf(barUrl)
  const open = connection === 'open'

  return (
    <div className={`browser-pane${mini ? ' mini' : ''}`}>
      <div
        ref={toolbarRef}
        className={`browser-toolbar ${onCard ? 'on-card' : ''}${docMode || state.empty ? ' document' : ''}${barW > 0 && barW < 720 ? ' narrow' : ''}${barW > 0 && barW < 560 ? ' snug' : ''}${barW > 0 && barW < 460 ? ' tight' : ''}${barW > 0 && barW < 360 ? ' tighter' : ''}${barW > 0 && barW < 300 ? ' tiny' : ''}`}
        style={toolbarStyle}
        data-testid="browser-toolbar"
      >
        {state.loading && <span className="browser-loadbar" />}
        <BrowserSourceMenu paneId={paneId} live={false} onOpenChange={setMenuOpen} />
        <button
          className="browser-nav-btn"
          disabled={!state.canGoBack}
          onClick={() => window.cove.browserBack(paneId)}
          title="Back"
        >
          <svg className="browser-nav-ic" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M10 3.2 5.4 8l4.6 4.8" />
          </svg>
        </button>
        <button
          className="browser-nav-btn browser-fwd"
          disabled={!state.canGoForward}
          onClick={() => window.cove.browserForward(paneId)}
          title="Forward"
        >
          <svg className="browser-nav-ic" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M6 3.2 10.6 8 6 12.8" />
          </svg>
        </button>
        <button
          className={`browser-nav-btn browser-reload-btn ${state.loading || reloadFeedback ? 'loading' : ''}`}
          onClick={() => doReload()}
          onContextMenu={(e) => {
            e.preventDefault()
            setReloadOnIdle(workspaceId, !reloadOnIdle)
          }}
          title={
            'Reload — always fetches fresh, never the cache (⌘R)\n' +
            (reloadOnIdle
              ? 'Reloads itself when Claude finishes a turn. Right-click to stop that.'
              : 'Right-click to reload it automatically when Claude finishes a turn.')
          }
        >
          {/* The glyph spins while the page loads. It used to turn into × and
              STOP the load when clicked mid-load — and a page with one request
              that never finishes is mid-load forever, so the reload button read
              as broken. Now a click always reloads. */}
          <span className="browser-reload-glyph">
            <svg className="browser-nav-ic" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.75" />
              <path d="M13.4 2.4v3.1h-3.1" />
            </svg>
          </span>
        </button>
        <div className="browser-omnibox">
          {connection && (
            <button
              className={`browser-lock${open ? ' open' : ''}`}
              aria-label={open ? 'About this site, not secure' : 'About this site'}
              title={`${open ? 'Not secure. ' : ''}This site: connection, permissions, clear its data`}
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect()
                window.cove.browserSiteMenu(paneId, { x: r.left, y: r.bottom + 4 })
              }}
            >
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden>
                <rect x="3.2" y="7" width="9.6" height="6.4" rx="1.6" />
                <path d={open ? 'M5.4 7V4.8a2.6 2.6 0 0 1 5-1' : 'M5.4 7V4.8a2.6 2.6 0 0 1 5.2 0V7'} />
              </svg>
              {open && <span>Not secure</span>}
            </button>
          )}
          <input
            ref={inputRef}
            className={`browser-address${browsing ? ' with-browsing' : ''}`}
            value={addressInput}
            placeholder="Search or enter a URL"
            spellCheck={false}
            autoComplete="off"
            onFocus={(e) => {
              focusedRef.current = true
              // A new edit starts fresh — don't let a stale in-flight target linger.
              pendingNavRef.current = null
              e.target.select()
              refreshSuggestions(addressInput)
            }}
            onBlur={() => {
              focusedRef.current = false
              // Delay so a mousedown on a suggestion still registers.
              setTimeout(() => setShowSuggest(false), 120)
              // Revert to the current URL, unless a navigation is in flight (then
              // keep showing where we're headed until it loads).
              setAddressInput(pendingNavRef.current ?? barUrl)
            }}
            onChange={(e) => {
              setAddressInput(e.target.value)
              const kind = (e.nativeEvent as InputEvent).inputType ?? ''
              // Completing while deleting would put back what was just removed.
              void refreshSuggestions(e.target.value, !kind.startsWith('delete'))
            }}
            onKeyDown={onAddressKeyDown}
          />
          {/* In the bar, not over the page: the page is a native view above all HTML, so a pill
              over it only ever showed when something took the page down (opening the browser
              picker), looking as if the click had started an agent (2026-12-19). */}
          {browsing && (
            <div className="browsing-indicator" data-testid="browsing-indicator">
              <span className="browsing-pulse" />
              <span className="browsing-label">Claude is browsing…</span>
              <button className="browsing-stop" onClick={stopBrowsing}>
                Stop
              </button>
            </div>
          )}
          {/* Reached through a sign-in: `url` is the site signed in to, not the page on screen. */}
          <BookmarkStar paneId={paneId} url={state.closed === 'page' || state.asking ? '' : state.url} title={state.failed ? '' : state.title} onOpenChange={setStarOpen} />
          {showSuggest && suggestions.length > 0 && (
            <div className="omnibox-suggest" ref={suggestRef} data-agent-off="">
              {suggestions.some((s) => s.kept) && <Unseen />}
              {suggestions.map((s, idx) => (
                <button
                  key={s.target}
                  className={`omnibox-item ${idx === suggestIndex ? 'active' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    go(s.target)
                  }}
                >
                  <span className="omnibox-icon">{s.kind === 'search' ? '🔍' : s.kind === 'bookmark' ? <Star /> : '🌐'}</span>
                  <span className="omnibox-label">{s.label}</span>
                  {s.sub && <Where address={s.sub} />}
                </button>
              ))}
            </div>
          )}
        </div>
        <button
          className={`browser-nav-btn browser-library-btn${connection ? '' : ' alone'}`}
          aria-label="History and bookmarks"
          title={keyLabel('History (⌘Y) and bookmarks (⌥⌘B)')}
          data-agent-off=""
          onClick={() => openBrowserLibrary('history', paneId)}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden>
            <path d="M2.6 8a5.4 5.4 0 1 0 1.7-3.9L2.6 5.6M2.6 2.7v2.9h2.9M8 5v3.2l2.2 1.3" />
          </svg>
        </button>
        {/* Simulated screen sizes are for looking at a site you are building.
            A browser window is not previewing anything — it fills, and the
            switcher there is four buttons that only ever undo themselves. */}
        {!fill && (
          <div className="browser-viewport" role="group" title="Simulated screen size">
            <button
              className={`browser-vp-btn ${pageViewport === 'desktop' ? 'on' : ''}`}
              onClick={() => pickViewport('desktop')}
              title="Desktop — simulate a 1440-wide screen"
            >
              <DesktopIcon />
            </button>
            <button
              className={`browser-vp-btn ${pageViewport === 'both' ? 'on' : ''}`}
              onClick={() => pickViewport('both')}
              title="Both — desktop and phone side by side"
            >
              <BothIcon />
            </button>
            <button
              className={`browser-vp-btn ${pageViewport === 'mobile' ? 'on' : ''}`}
              onClick={() => pickViewport('mobile')}
              title="Mobile — simulate a 390-wide phone"
            >
              <MobileIcon />
            </button>
            <button
              className={`browser-vp-btn ${pageViewport === 'none' ? 'on' : ''}`}
              onClick={() => pickViewport('none')}
              title="Responsive — the page lays out for the pane's own width"
            >
              <FitIcon />
            </button>
          </div>
        )}
        {/* Manual zoom only applies when not simulating a device (the sim owns zoom).
            On a new tab it says something only when the person zoomed: the address has that room. */}
        {viewport === 'none' && state.pdf !== 'plain' && !(state.empty && zoom === 1) && (
          <div className="browser-zoom">
            <button className="browser-nav-btn" onClick={() => doZoom('out')} title="Zoom out (⌘−)">
              −
            </button>
            <button
              className="browser-zoom-level"
              onClick={() => doZoom('reset')}
              title={state.pdf ? 'Fit the PDF to the width (⌘0)' : 'Reset zoom (⌘0)'}
            >
              {/* No number for a PDF: its viewer has its own zoom, also changed inside it. */}
              {state.pdf ? 'Fit' : `${Math.round(zoom * 100)}%`}
            </button>
            <button className="browser-nav-btn" onClick={() => doZoom('in')} title="Zoom in (⌘+)">
              +
            </button>
          </div>
        )}
        <button
          className="browser-nav-btn browser-extra"
          onClick={() => window.cove.browserOpenExternal(paneId)}
          title="Open in your browser"
        >
          ↗
        </button>
        {/* Fit mode fills edge-to-edge — no margin outside the page for a floating
            dock — so keep ✂ in the omnibar there. Card modes use the outside dock
            when the card leaves room for it; a height-constrained card keeps only
            ~22px below itself, so the pill hung out of the pane over whatever sat
            underneath — in that case ✂ comes back into the omnibar too. */}
        {(!onCard || !dockFits) && (
          <button
            className="browser-nav-btn browser-extra"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent('cove:start-snip', { detail: { workspaceId, source: 'browser' } })
              )
            }
            title="Snip a region of this page into your message (⌘⇧S)"
          >
            ✂
          </button>
        )}
        {onClosePane && (
          <button
            // The close for the middle pane, on the pane itself — where a close
            // belongs. Set apart from the nav buttons so it reads as the way out.
            className="browser-nav-btn browser-close-btn"
            onClick={onClosePane}
            title="Close this preview pane"
          >
            ✕
          </button>
        )}
      </div>
      {handsOff.on && (
        <div className="browser-handsoff">
          {handsOff.refused ? (
            <>
              <span>
                Google still won’t sign in here, even with the agent paused.{' '}
                {yours
                  ? `Carry on in ${yours.name} instead: you sign in there once, and this chat uses it from then on.`
                  : incognito
                    ? 'An incognito chat only uses its own browser: sign in to Google from an ordinary chat.'
                    : 'Install Brave, Chrome or Edge to sign in to Google from Superagent.'}
                {continueError ? ` ${continueError}` : ''}
              </span>
              {yours && (
                <button
                  className="browser-handsoff-btn"
                  onClick={() => {
                    setContinueError(null)
                    void window.cove.browsersContinueInYours(paneId, state.url).then((r) => {
                      if (!r.ok) setContinueError(r.error ?? 'Could not switch browsers.')
                    })
                  }}
                >
                  Continue in {yours.name}
                </button>
              )}
            </>
          ) : (
            'Google won’t sign in while the agent drives the browser, so the agent is paused. Sign in here; it carries on once you’re through.'
          )}
        </div>
      )}
      {held && <HeldSearch typed={held} onGo={go} onClose={() => setHeld(null)} />}
      <BrowserBars paneId={paneId} visible={!!visible} closed={state.asking ? undefined : state.closed} />
      <div
        ref={hostRef}
        className={`browser-host ${!mini && viewport !== 'none' ? 'sim' : ''}`}
        data-pane-id={paneId}
      >
        {simFrame && visible && (
          <div
            // Keyed by mode so switching desktop/mobile/both replays the frame's
            // ease-in (see .browser-sim-frame). Pure HTML — never touches the
            // native view.
            key={`simframe-${viewport}`}
            className="browser-sim-frame"
            style={{
              // The page card sits below the floating omnibar pill + the gap; the
              // omnibar pill (toolbarStyle) occupies the strip above it.
              left: simFrame.left,
              top: simFrame.top + CARD_OMNIBAR_H + CARD_OMNIBAR_GAP,
              width: simFrame.width,
              height: simFrame.height - CARD_OMNIBAR_H - CARD_OMNIBAR_GAP
            }}
          />
        )}
        {twinFrame && visible && (
          <div
            key={`twinframe-${viewport}`}
            className="browser-sim-frame"
            style={{
              left: twinFrame.left,
              top: twinFrame.top,
              width: twinFrame.width,
              height: twinFrame.height
            }}
          />
        )}
        {/* No corner-colour masks anymore: the omnibar floats as its own pill
            above a gap, so the page card's rounded top corners are wanted, not
            faked square. */}
        {viewport === 'none' && radius > 0 && visible && viewRect && (
          /* The page's rounded bottom: the strip the view was held back from,
             filled with the colour of the page's own bottom edge. */
          <div
            className="browser-bottom-round"
            style={{
              left: viewRect.left,
              top: viewRect.top + viewRect.height,
              width: viewRect.width,
              height: radius,
              borderRadius: `0 0 ${radius}px ${radius}px`,
              background: cornerFill?.bottom ?? 'var(--bg-content)'
            }}
          />
        )}
        {frozen && viewRect && (
          // Stand-in for the native view while an overlay is up. Corners match
          // what the compositor draws: square under the docked omnibar, rounded
          // at the bottom; a simulated phone is rounded all round.
          <img
            className="browser-frozen"
            src={frozen}
            alt=""
            style={{
              left: viewRect.left,
              top: viewRect.top,
              width: viewRect.width,
              height: viewRect.height,
              // Square in fill mode: the still stops where the view does, and
              // the strip below it is what carries the curve.
              borderRadius:
                viewport === 'desktop' ? '0 0 10px 10px' : viewport === 'mobile' ? '10px' : '0'
            }}
          />
        )}
        {newTab && viewRect && (
          <NewTabPage
            pages={topPages}
            paneId={paneId}
            at={viewRect}
            zoom={zoom}
          />
        )}
        {snipping && twinStill && twinFrame && (
          // The phone, photographed: its native view is down for the snip (a
          // native view would draw over the crosshair), so this stands in at
          // the same rect — and is what a drag over the phone crops from.
          <img className="browser-frozen" src={twinStill} alt="" style={twinFrame} />
        )}
        {snipping && snipLayerRect && (
          // In-place snip: a crosshair layer over the frozen page — and over
          // the phone beside it when there is one, so you drag on whichever
          // picture you want to snip.
          <div
            className="browser-snip"
            ref={snipLayerRef}
            style={{
              left: snipLayerRect.left,
              top: snipLayerRect.top,
              width: snipLayerRect.width,
              height: snipLayerRect.height
            }}
            onPointerDown={snipDown}
            onPointerMove={snipMove}
            onPointerUp={snipUp}
          >
            {snipRect ? (
              <div
                className="browser-snip-rect"
                style={{
                  left: snipRect.x,
                  top: snipRect.y,
                  width: snipRect.w,
                  height: snipRect.h
                }}
              />
            ) : (
              <div className="browser-snip-scrim" />
            )}
            {!snipRect && <div className="browser-snip-hint">Drag to snip · Esc to cancel</div>}
            {/* A way out that needs no keyboard: focus can be anywhere. */}
            <button
              className="browser-snip-cancel"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => setSnipping(false)}
              title="Cancel (Esc)"
            >
              ✕ Cancel
            </button>
          </div>
        )}
        {crashed && (
          <div className="browser-crashed">
            <p>This page crashed.</p>
            <button
              onClick={() => {
                setCrashed(false)
                window.cove.browserReload(paneId)
              }}
            >
              Reload
            </button>
          </div>
        )}
      </div>
      {/* Floating tool dock, just BELOW the page card (anchored to its rect, so it
          hugs the browser rather than floating off in the pane corner). Card modes
          only — fit mode is edge-to-edge, so ✂ stays in the omnibar there. Never
          over the native view. Row layout so more tools can sit alongside later. */}
      {/* Not over the suggestions, which reach down here in a low page. */}
      {onCard && simFrame && dockFits && !suggestOpen && (
        <div
          className="pane-dock"
          style={{
            left: simFrame.left + simFrame.width / 2,
            top: simFrame.top + (hostRef.current?.offsetTop ?? 0) + simFrame.height + 8,
            transform: 'translateX(-50%)'
          }}
        >
          <button
            className="pane-dock-btn"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent('cove:start-snip', { detail: { workspaceId, source: 'browser' } })
              )
            }
            title="Snip a region of this page into your message (⌘⇧S)"
          >
            <span className="pane-dock-icon">✂</span>
            <span>Snip</span>
            <span className="pane-dock-shortcut">⌘⇧S</span>
          </button>
        </div>
      )}
    </div>
  )
}
