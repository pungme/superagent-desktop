import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from '../state'
import {
  ACTIVE_WINDOW_MS,
  FADE_MS,
  browseAction,
  browserLabel,
  browsingEndsIn,
  hostOf,
  isActingNow,
  isBrowsing,
  pageLine,
  peekDelay,
  PEEK_QUIET_MS,
  readFolded,
  writeFolded
} from '../../../shared/mini-browser'
import './mini-browser.css'

const FOLD_KEY = 'cove.miniBrowser.folded'
/** The picture's width in CSS px (mini-browser.css `.mb` width); main renders it at the screen's scale. */
const SHOT_CSS_W = 248

/**
 * The mini browser (2026-12-07, "show mini browser version floating when agent is browsing"): in
 * an agent opened in the Conductor, a small live picture of the page its agent is using, floating
 * at the bottom right of its chat, just above the message box. Its page is never shown docked
 * (the inspector has no panes), so this is how the person sees it without leaving the Conductor.
 *
 * Appears with the agent's first browser call, refreshes about every 1.5 s while it acts (5 s
 * while it reads or thinks), and fades out a few seconds after it stops (shared/mini-browser.ts).
 * A click shows its page big over the Conductor, beside this same chat (the store's `dockBig`,
 * ChatDesk's `big`); Esc or ✕ brings the Conductor back. It folds to a one-line pill, kept per
 * agent. Pictures are taken only while it is unfolded and the window is in front; the chat keeps
 * room under its newest message so the mini never covers it.
 */
export function MiniBrowser({
  chatId,
  toolName
}: {
  /** The agent's project (kept for callers; the big page needs only the docked chat). */
  workspaceId?: string
  chatId: string
  /** The agent's latest tool call, for the live line ("Clicking"). */
  toolName?: string
}): React.JSX.Element | null {
  const rec = useStore((s) => s.browsingAt[chatId])
  // Its turn runs, or it waits on a permission mid-browse (the web-content guard pauses right
  // after a page was read): the page stays in view while the person decides.
  const working = useStore((s) => {
    const b = s.busy[chatId]
    return !!(b?.generating || b?.turnActive) || s.guardrailAsks.some((a) => a.sessionId === chatId)
  })
  const [now, setNow] = useState(() => Date.now())
  // Its page already shows big beside this chat: no mini over it.
  const big = useStore((s) => s.dockBig === chatId)
  const browsing = isBrowsing(rec?.at, now, working) && !big

  // One timer to the moment browsing ends (no poll); a new call or the turn's end re-arms it.
  useEffect(() => {
    // A new clock only when it changes what shows (browsing or not): every card has one of these,
    // and a list shown again re-runs this effect.
    const tick = (): void => {
      const t = Date.now()
      setNow((p) => (isBrowsing(rec?.at, p, working) === isBrowsing(rec?.at, t, working) ? p : t))
    }
    const t0 = setTimeout(tick, 0)
    if (!rec) return () => clearTimeout(t0)
    const t = setTimeout(tick, browsingEndsIn(rec.at, Date.now(), working) + 20)
    return () => {
      clearTimeout(t0)
      clearTimeout(t)
    }
  }, [rec, working])

  // The live signal ends on its own a few seconds after the last call: one more timer for it.
  useEffect(() => {
    if (!rec || !working) return
    const left = rec.at + ACTIVE_WINDOW_MS - Date.now()
    if (left <= 0) return
    const t = setTimeout(() => setNow(Date.now()), left + 20)
    return () => clearTimeout(t)
  }, [rec, working])

  // Drawn while browsing and for the fade after it.
  const [mounted, setMounted] = useState(browsing)
  const [on, setOn] = useState(false)
  useEffect(() => {
    // Mounted closed first, opened on the next frame, so it fades in; closed, then gone.
    let f2 = 0
    const f = requestAnimationFrame(() => {
      if (browsing) {
        setMounted(true)
        f2 = requestAnimationFrame(() => setOn(true))
      } else setOn(false)
    })
    const t = browsing ? undefined : setTimeout(() => setMounted(false), FADE_MS)
    return () => {
      cancelAnimationFrame(f)
      cancelAnimationFrame(f2)
      if (t) clearTimeout(t)
    }
  }, [browsing])

  // One mini per chat (each docked chat is its own EasyChat), so chatId never changes here.
  const [folded, setFolded] = useState(() => readFolded(localStorage.getItem(FOLD_KEY)).has(chatId))
  const fold = (v: boolean): void => {
    localStorage.setItem(
      FOLD_KEY,
      writeFolded(readFolded(localStorage.getItem(FOLD_KEY)), chatId, v)
    )
    setFolded(v)
  }

  // The window on screen: no looks at all while it is hidden. Whether it is in front is main's
  // call (a picture only then).
  const [shown, setShown] = useState(() => document.visibilityState === 'visible')
  useEffect(() => {
    const upd = (): void => setShown(document.visibilityState === 'visible')
    document.addEventListener('visibilitychange', upd)
    return () => document.removeEventListener('visibilitychange', upd)
  }, [])

  const [page, setPage] = useState<{ url: string; title: string; external?: string } | null>(null)
  const [shot, setShot] = useState<string | null>(null)
  const shotRef = useRef<string | null>(null)
  useEffect(
    () => () => {
      if (shotRef.current) URL.revokeObjectURL(shotRef.current)
    },
    []
  )
  const paneId = rec?.paneId
  const look = useCallback(
    async (picture: boolean): Promise<void> => {
      if (!paneId) return
      const p = await window.cove
        .browserPeek(paneId, picture ? Math.round(SHOT_CSS_W * (window.devicePixelRatio || 1)) : 0)
        .catch(() => null)
      if (!p) return
      setPage((was) =>
        was && was.url === p.url && was.title === p.title && was.external === p.external
          ? was
          : { url: p.url, title: p.title, external: p.external }
      )
      if (p.jpeg && p.jpeg.length) {
        const url = URL.createObjectURL(new Blob([p.jpeg as BlobPart], { type: 'image/jpeg' }))
        if (shotRef.current) URL.revokeObjectURL(shotRef.current)
        shotRef.current = url
        setShot(url)
      }
    },
    [paneId]
  )

  // The refresh loop: one look at a time, the next scheduled after the last came back.
  const lastLook = useRef(0)
  useEffect(() => {
    if (!mounted || !paneId) return
    let stop = false
    let t: ReturnType<typeof setTimeout> | undefined
    const run = async (): Promise<void> => {
      lastLook.current = Date.now()
      const st = useStore.getState()
      const r = st.browsingAt[chatId]
      const b = st.busy[chatId]
      const w =
        !!(b?.generating || b?.turnActive) || st.guardrailAsks.some((a) => a.sessionId === chatId)
      const delay = peekDelay({
        at: r?.at,
        now: Date.now(),
        working: w,
        folded,
        windowShown: shown
      })
      // Folded: only the address and title, slowly; the picture waits. Main takes no picture
      // while the window is not in front (one cheap look at the address then).
      await look(delay != null)
      if (stop) return
      const next = delay ?? (shown && isBrowsing(r?.at, Date.now(), w) ? PEEK_QUIET_MS : null)
      if (next != null) t = setTimeout(() => void run(), next)
    }
    // A new browser call looks at once, but never closer than a second to the last look.
    t = setTimeout(() => void run(), Math.max(0, 1000 - (Date.now() - lastLook.current)))
    return () => {
      stop = true
      if (t) clearTimeout(t)
    }
  }, [mounted, paneId, chatId, folded, shown, look, rec])

  // Room under the newest message, the mini's own height (mini-browser.css pads the chat by
  // --mb-room), and a smaller mini in a narrow chat. A chat that was at its bottom stays there.
  const rootRef = useRef<HTMLDivElement>(null)
  const [small, setSmall] = useState(false)
  useLayoutEffect(() => {
    const el = rootRef.current
    const host = el?.parentElement
    if (!el || !host) return
    const scroll = host.querySelector<HTMLElement>('.easy-scroll')
    const fit = (): void => {
      setSmall(host.clientWidth < 480)
      const nearBottom =
        !!scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 48
      host.style.setProperty('--mb-room', `${Math.ceil(el.offsetHeight) + 16}px`)
      if (scroll && nearBottom) scroll.scrollTop = scroll.scrollHeight
    }
    const ro = new ResizeObserver(fit)
    ro.observe(el)
    ro.observe(host)
    return () => {
      ro.disconnect()
      host.style.removeProperty('--mb-room')
    }
  }, [mounted, folded])

  if (!mounted) return null
  const url = page?.url ?? ''
  const host = hostOf(url)
  const title = page ? pageLine(page.title, url) : 'Opening the page…'
  const where = browserLabel(page?.external)
  const acting = isActingNow(rec?.at, now, working)
  const doing = browseAction(toolName)
  // The page big, over the Conductor, beside this same chat (2026-12-14: "it should not go to
  // the single agent view, it should just open big browser instead"). The Conductor stays.
  const openBig = (): void => useStore.getState().setDockBig(chatId)

  if (folded) {
    return (
      <div
        ref={rootRef}
        className={`mb mb-folded${on ? ' on' : ''}${small ? ' mb-small' : ''}`}
        data-testid="mini-browser"
        data-folded=""
      >
        <button
          className="mb-pill"
          onClick={() => fold(false)}
          title={`Browsing ${host || 'a page'} in ${where}. Click to show the page`}
          data-testid="mini-browser-unfold"
        >
          <GlobeIcon />
          <span className="mb-pill-t">{host || title}</span>
          <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true">
            <path
              d="M2 6.5 5 3.5l3 3"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      className={`mb${on ? ' on' : ''}${small ? ' mb-small' : ''}`}
      data-testid="mini-browser"
      data-working={working ? '' : undefined}
      data-acting={acting ? '' : undefined}
    >
      <button
        className="mb-open"
        onClick={openBig}
        title={`${title}\n${url}\nShow the page big (${where})`}
        aria-label={`Show the page big: ${title}`}
        data-testid="mini-browser-open"
      >
        <span className="mb-shot">
          {shot ? (
            <img src={shot} alt="" draggable={false} data-testid="mini-browser-shot" />
          ) : (
            <span className="mb-wait">{host || 'Loading'}</span>
          )}
          {acting && (
            <span className="mb-live" data-testid="mini-browser-live" role="status">
              <i className="mb-live-dot" />
              <span className="mb-live-t">{doing}…</span>
            </span>
          )}
        </span>
        <span className="mb-meta">
          <span className="mb-title" data-testid="mini-browser-title">
            {title}
          </span>
          <span className="mb-host">
            <GlobeIcon />
            <span className="mb-host-t">{host || where}</span>
            {page?.external && <span className="mb-where">· {where}</span>}
          </span>
        </span>
      </button>
      <button
        className="mb-fold"
        onClick={() => fold(true)}
        title="Minimise (kept for this agent)"
        aria-label="Minimise the mini browser"
        data-testid="mini-browser-fold"
      >
        <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true">
          <path
            d="M2 5h6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  )
}

function GlobeIcon(): React.JSX.Element {
  return (
    <svg className="mb-globe" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true">
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M1.8 8h12.4M8 1.8c1.9 1.8 2.8 3.9 2.8 6.2S9.9 12.4 8 14.2C6.1 12.4 5.2 10.3 5.2 8S6.1 3.6 8 1.8Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
      />
    </svg>
  )
}

/**
 * The card's hint while the agent uses a browser: a small globe beside the title on a one-line
 * row, and "Browsing" at the start of the live line on an open card (`word`).
 */
export function BrowsingHint({
  chatId,
  working,
  word = false
}: {
  chatId: string
  working: boolean
  word?: boolean
}): React.JSX.Element | null {
  const rec = useStore((s) => s.browsingAt[chatId])
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    // A new clock only when it changes what shows (browsing or not): every card has one of these,
    // and a list shown again re-runs this effect.
    const tick = (): void => {
      const t = Date.now()
      setNow((p) => (isBrowsing(rec?.at, p, working) === isBrowsing(rec?.at, t, working) ? p : t))
    }
    const t0 = setTimeout(tick, 0)
    if (!rec) return () => clearTimeout(t0)
    const t = setTimeout(tick, browsingEndsIn(rec.at, Date.now(), working) + 20)
    return () => {
      clearTimeout(t0)
      clearTimeout(t)
    }
  }, [rec, working])
  if (!isBrowsing(rec?.at, now, working)) return null
  return (
    <span
      className={`mb-hint${word ? ' mb-hint-word' : ''}`}
      data-testid="browsing-hint"
      title="Browsing: open the agent to watch its page"
    >
      <GlobeIcon />
      {word && <span>Browsing</span>}
    </span>
  )
}
