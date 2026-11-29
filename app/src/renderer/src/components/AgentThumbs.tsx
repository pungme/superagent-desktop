import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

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

/**
 * A small strip of the pictures an agent sent: up to `max` thumbnails and a "+N" chip. Loads when
 * scrolled near, keeps its height while loading, and drops any picture whose file is gone.
 */
export function AgentThumbs({
  images,
  max = 3,
  onOpen
}: {
  images: string[]
  max?: number
  /** The picture clicked, and every picture of the strip (the hidden "+N" too), for the lightbox to step through. */
  onOpen: (src: string, all: string[]) => void
}): React.JSX.Element | null {
  const [gone, setGone] = useState<Set<string>>(new Set())
  const onGone = (src: string): void => setGone((g) => (g.has(src) ? g : new Set(g).add(src)))
  const alive = images.filter((s) => !gone.has(s))
  if (alive.length === 0) return null
  const shown = alive.slice(0, max)
  return (
    <span className="at-strip" data-testid="agent-thumbs">
      {shown.map((s) => (
        <Thumb key={s} src={s} onOpen={(src) => onOpen(src, alive)} onGone={onGone} />
      ))}
      {alive.length > max && <span className="at-more">+{alive.length - max}</span>}
    </span>
  )
}
