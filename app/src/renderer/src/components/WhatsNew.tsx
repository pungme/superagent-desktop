import { useEffect, useLayoutEffect, useState } from 'react'
import { dotHotkeyLabel } from '../../../shared/dot-hotkey'
import {
  WHATS_NEW,
  WHATS_NEW_SEEN_KEY,
  CARD_MAX,
  isBetaVersion,
  markSeen,
  placeCard,
  readSeen,
  unseenEntries,
  type WhatsNewEntry
} from '../lib/whats-new'
import './whats-new.css'

/**
 * "What's new" after an update (entries in lib/whats-new.ts): a calm card in
 * the bottom-left corner, over the sidebar, never a modal. Each feature is
 * shown once; × or "Got it" puts it away for good, "Next" steps to the next
 * one. It waits a moment after launch so it never lands on top of start-up.
 */

/** The Dot, drawn: a Mac desktop with the menu bar icon and the tile, its box rising. */
function DotScene(): React.JSX.Element {
  return (
    <div className="wn-desk" aria-hidden="true">
      <div className="wn-menubar">
        <span className="wn-apple" />
        <span className="wn-mb-ln" style={{ width: 22 }} />
        <span className="wn-mb-ln" style={{ width: 16 }} />
        <span className="wn-mb-ln" style={{ width: 18 }} />
        <span className="wn-mb-gap" />
        <span className="wn-mb-icon">
          <i />
        </span>
        <span className="wn-mb-ln" style={{ width: 12 }} />
        <span className="wn-mb-ln" style={{ width: 26 }} />
      </div>
      <div className="wn-win">
        <div className="wn-win-top">
          <span className="tl r" />
          <span className="tl y" />
          <span className="tl g" />
        </div>
        <span className="wn-ln" style={{ width: '62%' }} />
        <span className="wn-ln" style={{ width: '48%' }} />
        <span className="wn-ln" style={{ width: '70%' }} />
        <span className="wn-ln" style={{ width: '40%' }} />
      </div>
      <div className="wn-panel">
        <span className="wn-panel-q">Summarise this page for me</span>
        <span className="wn-panel-row">
          <span className="wn-chip">Computer ▾</span>
          <span className="wn-send" />
        </span>
      </div>
      <div className="wn-tile">
        <i />
      </div>
    </div>
  )
}

const SCENES: Record<string, () => React.JSX.Element> = { dot: DotScene }

export function WhatsNew({ hidden = false }: { hidden?: boolean }): React.JSX.Element | null {
  const [list, setList] = useState<WhatsNewEntry[] | null>(null)
  const [at, setAt] = useState(0)
  const [tried, setTried] = useState<string | null>(null)
  const [place, setPlace] = useState<{ width: number; bottom: number } | null>(null)
  const showing = !!list && !hidden

  useLayoutEffect(() => {
    if (!showing) return
    const measure = (): void => {
      const sb = document.querySelector('.sidebar')?.getBoundingClientRect()
      // The message boxes' frames (the rounded box), not just the text field.
      const boxes = [...document.querySelectorAll('textarea, [contenteditable=true]')]
        .map((el) => (el.closest('form, [class*=composer]') ?? el).getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
      const next = placeCard(sb && sb.width > 0 ? sb.right : 0, boxes, window.innerHeight)
      setPlace((p) => (p && p.width === next.width && p.bottom === next.bottom ? p : next))
    }
    measure()
    const ro = new ResizeObserver(measure)
    const sb = document.querySelector('.sidebar')
    if (sb) ro.observe(sb)
    ro.observe(document.body)
    // A chat opened later brings its own box; look again now and then while the card is up.
    const t = window.setInterval(measure, 1000)
    return () => {
      ro.disconnect()
      window.clearInterval(t)
    }
  }, [showing])

  useEffect(() => {
    let alive = true
    // A moment after launch, and only what has not been shown yet.
    const t = window.setTimeout(() => {
      void (window.cove.appVersion?.() ?? Promise.resolve(''))
        .catch(() => '')
        .then((v) => {
          if (!alive) return
          const seen = readSeen(localStorage.getItem(WHATS_NEW_SEEN_KEY))
          const next = unseenEntries(WHATS_NEW, seen, isBetaVersion(v))
          if (next.length) setList(next)
        })
    }, 2500)
    return () => {
      alive = false
      window.clearTimeout(t)
    }
  }, [])

  if (!list || hidden) return null
  const entry = list[at]
  if (!entry) return null
  const Scene = SCENES[entry.scene]
  const last = at === list.length - 1

  const close = (): void => {
    // Everything in this run counts as seen: × means "not now, not again".
    markSeen(
      list.map((e) => e.id),
      localStorage
    )
    setList(null)
  }

  const tryIt = async (): Promise<void> => {
    if (entry.action !== 'try-dot') return
    const on = await window.cove.dotEnabled?.().catch(() => false)
    if (!on) await window.cove.setDotEnabled?.(true)
    const key = await window.cove.dotHotkey?.().catch(() => null)
    const label = key?.ok ? dotHotkeyLabel(key.hotkey) : ''
    setTried(
      label
        ? `It is in the corner of your screen. Press ${label} from any app, or click it.`
        : 'It is in the corner of your screen. Click it from any app.'
    )
  }

  return (
    <div
      className="whats-new"
      role="dialog"
      aria-label="What’s new"
      data-testid="whats-new"
      style={place ? { width: place.width, bottom: place.bottom } : undefined}
    >
      <div className="wn-head">
        <span className="wn-label">What’s new</span>
        {list.length > 1 && (
          <span className="wn-count">
            {at + 1} of {list.length}
          </span>
        )}
        <button className="wn-close" onClick={close} title="Close" aria-label="Close">
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2.5 2.5l5 5M7.5 2.5l-5 5" />
          </svg>
        </button>
      </div>
      <div className="wn-body" key={entry.id}>
        {Scene && (
          <div
            className="wn-picture"
            // The drawing is made at 268 x 136 and scaled as one piece to the card.
            style={{ ['--wn-zoom' as string]: ((place?.width ?? CARD_MAX) - 24) / 268 }}
          >
            <Scene />
          </div>
        )}
        <div className="wn-kicker">
          {entry.kicker}
          {entry.betaOnly && <span className="wn-beta">Beta</span>}
        </div>
        <div className="wn-title">{entry.title}</div>
        <p className="wn-text">{tried ?? entry.text}</p>
      </div>
      <div className="wn-actions">
        {entry.action && !tried && (
          <button className="wn-btn quiet" onClick={() => void tryIt()}>
            Try it
          </button>
        )}
        <span className="wn-spacer" />
        <button
          className="wn-btn"
          onClick={() => {
            if (last) close()
            else {
              setTried(null)
              setAt(at + 1)
            }
          }}
        >
          {last ? 'Got it' : 'Next'}
        </button>
      </div>
    </div>
  )
}
