import { useCallback, useEffect, useRef, useState } from 'react'
import type { AskImage } from '../../../shared/agent-images'
import { askImageUrl, askTilePlan } from '../lib/ask-images'
import './ask-images.css'

function Tile({
  im,
  base,
  onOpen,
  onGone
}: {
  im: AskImage
  base?: string
  onOpen: (src: string) => void
  onGone: (src: string) => void
}): React.JSX.Element {
  const ref = useRef<HTMLButtonElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [near, setNear] = useState(false)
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
      { rootMargin: '200px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  useEffect(() => {
    if (!near) return
    let alive = true
    // 2× the widest tile (320 px), so it is sharp on a Retina screen.
    void askImageUrl(im.src, 720, base).then((u) => {
      if (!alive) return
      if (u) setUrl(u)
      else onGone(im.src)
    })
    return () => {
      alive = false
    }
  }, [near, im.src, base, onGone])
  const name = im.alt || im.src.split('/').pop() || 'Picture'
  return (
    <figure className="ask-img">
      <button
        ref={ref}
        type="button"
        className={`ask-img-frame${url ? ' ready' : ''}`}
        data-testid="ask-image"
        data-src={im.src}
        title={`${name} — click to enlarge`}
        aria-label={`Open ${name}`}
        onClick={(e) => {
          e.stopPropagation()
          onOpen(im.src)
        }}
      >
        {url && <img src={url} alt={im.alt ?? ''} draggable={false} />}
      </button>
      {im.alt && <figcaption title={im.alt}>{im.alt}</figcaption>}
    </figure>
  )
}

/**
 * The pictures an agent showed with its question (a mockup, before / after), large enough to judge
 * while answering: inside the question, above it. A row of up to four tiles 220-320 px wide (a
 * "+N more" tile for the rest); in a narrow column (container query) the first one full width and
 * a "+N more" line. Each tile keeps its size while it loads (no jump), loads when scrolled near, and
 * a picture whose file is gone drops out. A click opens the viewer at that picture.
 */
export function AskImages({
  images,
  base,
  onOpen
}: {
  images: AskImage[]
  /** The chat's folder, for a relative path. */
  base?: string
  /** The picture clicked (its src as the agent wrote it). */
  onOpen: (src: string) => void
}): React.JSX.Element | null {
  const [gone, setGone] = useState<Set<string>>(new Set())
  const onGone = useCallback(
    (src: string): void => setGone((g) => (g.has(src) ? g : new Set(g).add(src))),
    []
  )
  const alive = images.filter((im) => !gone.has(im.src))
  if (!alive.length) return null
  const { shown, more } = askTilePlan(alive.length)
  const captions = alive.some((im) => im.alt)
  return (
    <div
      className={`ask-imgs${captions ? ' captions' : ''}`}
      data-testid="ask-images"
      data-count={alive.length}
    >
      <div className="ask-imgs-grid">
        {alive.slice(0, shown).map((im) => (
          <Tile key={im.src} im={im} base={base} onOpen={onOpen} onGone={onGone} />
        ))}
        {more > 0 && (
          <button
            type="button"
            className="ask-img-more"
            data-testid="ask-images-more"
            title={`${more} more picture${more === 1 ? '' : 's'}`}
            onClick={(e) => {
              e.stopPropagation()
              onOpen(alive[shown].src)
            }}
          >
            +{more} more
          </button>
        )}
      </div>
      {alive.length > 1 && (
        // Only in a narrow column, where the row is the first picture alone.
        <button
          type="button"
          className="ask-imgs-moreline"
          data-testid="ask-images-moreline"
          onClick={(e) => {
            e.stopPropagation()
            onOpen(alive[1].src)
          }}
        >
          +{alive.length - 1} more
        </button>
      )}
    </div>
  )
}
