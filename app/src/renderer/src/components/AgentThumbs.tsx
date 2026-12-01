import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fitStrip, stripPlan } from '../lib/thumb-strip'

const WEB = /^(https?|data|blob):/i

/** A picture's bytes as something an <img> can show, through the same route chat images use. */
async function load(src: string, width: number): Promise<string | null> {
  if (WEB.test(src)) return src
  try {
    const r = await window.cove.fileThumbnail(src, { width })
    return r ? `data:${r.mediaType};base64,${r.data}` : null
  } catch {
    return null
  }
}

/** Opens a picture full size: reads it large, then hands it to the lightbox. */
export async function openAgentImage(
  src: string,
  show: (image: { src: string; origin?: string }) => void
): Promise<void> {
  const big = await load(src, 1600)
  if (big) show({ src: big, origin: WEB.test(src) ? undefined : src })
}

function Thumb({
  src,
  onOpen,
  onGone
}: {
  src: string
  onOpen: (src: string) => void
  onGone: (src: string) => void
}): React.JSX.Element | null {
  const ref = useRef<HTMLButtonElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [near, setNear] = useState(false)
  const [big, setBig] = useState<{ url: string; x: number; y: number } | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(
      (es) => {
        if (es.some((e) => e.isIntersecting)) {
          setNear(true)
          io.disconnect()
        }
      },
      { rootMargin: '120px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  useEffect(() => {
    if (!near) return
    let alive = true
    void load(src, 240).then((u) => {
      if (!alive) return
      if (u) setUrl(u)
      else onGone(src)
    })
    return () => {
      alive = false
    }
  }, [near, src, onGone])
  const hover = useRef<number | null>(null)
  const enter = (): void => {
    hover.current = window.setTimeout(() => {
      const r = ref.current?.getBoundingClientRect()
      if (!r) return
      void load(src, 900).then((u) => {
        if (u && hover.current !== null)
          setBig({
            url: u,
            x: Math.min(r.left, window.innerWidth - 340),
            y: r.bottom + 8 + 240 > window.innerHeight ? Math.max(8, r.top - 248) : r.bottom + 8
          })
      })
    }, 250)
  }
  const leave = (): void => {
    if (hover.current !== null) window.clearTimeout(hover.current)
    hover.current = null
    setBig(null)
  }
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={`at-thumb${url ? ' ready' : ''}`}
        data-testid="agent-thumb"
        data-src={src}
        title={src.split('/').pop() || 'Picture'}
        onClick={(e) => {
          e.stopPropagation()
          leave()
          onOpen(src)
        }}
        onMouseEnter={enter}
        onMouseLeave={leave}
      >
        {url && <img src={url} alt="" draggable={false} />}
      </button>
      {big &&
        createPortal(
          <div className="at-big" style={{ left: big.x, top: big.y }} data-testid="agent-thumb-big">
            <img src={big.url} alt="" />
          </div>,
          document.body
        )}
    </>
  )
}

function cssPx(el: Element, name: string, fallback: number): number {
  const v = parseFloat(getComputedStyle(el).getPropertyValue(name))
  return Number.isFinite(v) && v > 0 ? v : fallback
}

/**
 * A strip of the pictures an agent sent, newest first: as many tiles as the strip's width holds
 * (at least `--at-w` wide, sharing the row up to `--at-max`, `--at-gap` apart; the width it
 * picks is `--at-tile`) and a "+N" tile for the rest, which
 * opens the first hidden one. Loads when scrolled near, keeps its height while
 * loading, and drops any picture whose file is gone.
 */
export function AgentThumbs({
  images,
  onOpen
}: {
  images: string[]
  /** The picture clicked, and every picture of the strip (the hidden "+N" too), for the lightbox to step through. */
  onOpen: (src: string, all: string[]) => void
}): React.JSX.Element | null {
  const [gone, setGone] = useState<Set<string>>(new Set())
  // Stable, so a re-render does not make every Thumb read its picture again.
  const onGone = useCallback(
    (src: string): void => setGone((g) => (g.has(src) ? g : new Set(g).add(src))),
    []
  )
  const strip = useRef<HTMLSpanElement>(null)
  const [fit, setFit] = useState<{ room: number; tile: number }>({ room: 0, tile: 0 })
  const alive = images.filter((s) => !gone.has(s))
  const any = alive.length > 0
  const count = alive.length
  useLayoutEffect(() => {
    const el = strip.current
    if (!el) return
    const measure = (): void => {
      const w = el.clientWidth
      const min = cssPx(el, '--at-w', 64)
      const gap = cssPx(el, '--at-gap', 6)
      const { room, tile } = fitStrip(w, min, cssPx(el, '--at-max', 104), gap, count)
      setFit((f) => (f.room === room && f.tile === tile ? f : { room, tile }))
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [any, count])
  if (!any) return null
  // Before the first measure (same frame, before paint) nothing is drawn but the strip's box.
  const { shown, more } = fit.room ? stripPlan(alive.length, fit.room) : { shown: 0, more: 0 }
  const rest = alive.slice(shown)
  return (
    <span
      ref={strip}
      className="at-strip"
      data-testid="agent-thumbs"
      style={fit.tile ? ({ '--at-tile': `${fit.tile}px` } as React.CSSProperties) : undefined}
    >
      {alive.slice(0, shown).map((s) => (
        <Thumb key={s} src={s} onOpen={(src) => onOpen(src, alive)} onGone={onGone} />
      ))}
      {more > 0 && (
        <button
          type="button"
          className="at-more tile"
          data-testid="agent-thumbs-more"
          title={`${more} more picture${more === 1 ? '' : 's'}`}
          onClick={(e) => {
            e.stopPropagation()
            onOpen(rest[0], alive)
          }}
        >
          +{more}
        </button>
      )}
    </span>
  )
}
