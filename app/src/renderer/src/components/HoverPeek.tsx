import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { loadThumb } from '../lib/thumb-load'
import { placePeek, type PeekPlace } from '../lib/peek-place'
import './hover-peek.css'

/**
 * The detail of a slim agent row, in a card of its own beside the row (lib/peek-place.ts), so the
 * list never moves. What it shows is decided by the row (ConductorPanel); this only places it,
 * follows the row while the list scrolls under a keyboard peek, and loads the first picture.
 */
export function HoverPeek({
  chatId,
  anchor,
  onEnter,
  onLeave,
  onOpen,
  children
}: {
  chatId: string
  /** The row it belongs to. */
  anchor: () => HTMLElement | null
  onEnter: () => void
  onLeave: () => void
  /** A click on the peek opens the agent, like a click on its row. */
  onOpen: () => void
  children: React.ReactNode
}): React.JSX.Element | null {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState<PeekPlace | null>(null)
  useLayoutEffect(() => {
    const measure = (): void => {
      const row = anchor()
      const el = ref.current
      if (!row || !el) return
      const p = placePeek(
        row.getBoundingClientRect(),
        { width: el.offsetWidth, height: el.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight }
      )
      setPlace((o) => (o && o.left === p.left && o.top === p.top && o.side === p.side ? o : p))
    }
    measure()
    const ro = new ResizeObserver(measure)
    if (ref.current) ro.observe(ref.current)
    window.addEventListener('scroll', measure, true)
    window.addEventListener('resize', measure)
    return () => {
      ro.disconnect()
      window.removeEventListener('scroll', measure, true)
      window.removeEventListener('resize', measure)
    }
  })
  return createPortal(
    <div
      ref={ref}
      className={`hpk${place ? ` on ${place.side}` : ''}${place?.through ? ' through' : ''}`}
      style={place ? { left: place.left, top: place.top } : undefined}
      data-testid="agent-hover-peek"
      data-chat={chatId}
      role="tooltip"
      onPointerEnter={onEnter}
      onPointerMove={onEnter}
      onPointerLeave={onLeave}
      onClick={onOpen}
      // It is the row's child in React's tree: its presses must not reach the row's handlers.
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body
  )
}

/**
 * The first picture, one tile of fixed height (the peek does not grow when it arrives). Keyed by
 * its path where it is used, so another picture starts from an empty tile.
 */
export function PeekPicture({
  src,
  more,
  onOpen
}: {
  src: string
  more: number
  onOpen: () => void
}): React.JSX.Element | null {
  const [url, setUrl] = useState<string | null>(null)
  const [gone, setGone] = useState(false)
  useEffect(() => {
    let alive = true
    void loadThumb(src, 680).then((u) => {
      if (!alive) return
      if (u) setUrl(u)
      else setGone(true)
    })
    return () => {
      alive = false
    }
  }, [src])
  if (gone) return null
  return (
    <button
      type="button"
      className={`hpk-pic${url ? ' ready' : ''}`}
      data-testid="agent-hover-peek-pic"
      onClick={(e) => {
        e.stopPropagation()
        onOpen()
      }}
    >
      {url && <img src={url} alt="" draggable={false} />}
      {more > 0 && <span className="hpk-more">+{more}</span>}
    </button>
  )
}
