import { useCallback, useEffect, useRef, useState } from 'react'
import { isTall, type AskImage } from '../../../shared/agent-images'
import { askImageGone, askImageUrl, askTilePlan, askWasGone, noteAskGone } from '../lib/ask-images'
import { noteSettling } from '../lib/picture-memory'
import './ask-images.css'

function Tile({
  im,
  label,
  base,
  onOpen,
  onGone
}: {
  im: AskImage
  /** Its name where no caption is drawn. */
  label?: string
  base?: string
  onOpen: (src: string) => void
  /** It cannot be shown, and may leave its place. Without: the tile stays as large as it is and says so. */
  onGone?: (src: string) => void
}): React.JSX.Element {
  const ref = useRef<HTMLButtonElement>(null)
  const [url, setUrl] = useState<string | null>(null)
  const [missing, setMissing] = useState(false)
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
      else if (onGone) {
        noteSettling(ref.current)
        onGone(im.src)
      } else setMissing(true)
    })
    return () => {
      alive = false
    }
  }, [near, im.src, base, onGone])
  const name = im.alt || label || im.src.split('/').pop() || 'Picture'
  if (missing)
    return (
      <figure className="ask-img">
        {/* No button: a click meant for the picture does nothing, and nothing takes its place. */}
        <div
          className="ask-img-frame missing"
          role="img"
          aria-label={`Picture not available: ${name}`}
          title={name}
          data-testid="ask-image-missing"
          data-src={im.src}
        >
          Picture not available
        </div>
        {im.alt && <figcaption title={im.alt}>{im.alt}</figcaption>}
      </figure>
    )
  return (
    <figure className="ask-img">
      <button
        ref={ref}
        type="button"
        className={`ask-img-frame${url ? ' ready' : ''}${isTall(im) ? ' tall' : ''}`}
        data-testid="ask-image"
        data-src={im.src}
        title={`${name} — click to enlarge`}
        aria-label={`Open ${name}`}
        onClick={(e) => {
          e.stopPropagation()
          onOpen(im.src)
        }}
      >
        {url && <img src={url} alt={im.alt ?? ''} draggable={false} onError={() => setMissing(true)} />}
        {url && isTall(im) && <span className="ask-img-all">Click to see all of it</span>}
      </button>
      {im.alt && <figcaption title={im.alt}>{im.alt}</figcaption>}
    </figure>
  )
}

/** One option's own picture, over its button. One that cannot be shown keeps its place: left out, the button that
 *  answers would jump to where the person was about to click. */
export function AskOptionImage({ im, onOpen }: { im: AskImage; onOpen: (src: string) => void }): React.JSX.Element {
  // The caption only says which option it is, and that is written on the button.
  return <Tile im={{ ...im, alt: undefined }} label={im.alt} onOpen={onOpen} />
}

/**
 * The pictures an agent showed with its question (a mockup, before / after), large enough to judge
 * while answering: inside the question, above it. A row of up to four tiles 220-320 px wide (a
 * "+N more" tile for the rest); in a narrow column (container query) the first one full width and
 * a "+N more" line. Each tile keeps its size while it loads (no jump), loads when scrolled near, and
 * a picture whose file is gone drops out, unless `hold`. A click opens the viewer at that picture.
 */
export function AskImages({
  images,
  base,
  hold = false,
  onOpen
}: {
  images: AskImage[]
  /** In the decision card: every picture keeps its place, shown or not, so no answer moves under the pointer. */
  hold?: boolean
  /** The chat's folder, for a relative path. */
  base?: string
  /** The picture clicked (its src as the agent wrote it). */
  onOpen: (src: string) => void
}): React.JSX.Element | null {
  // What was gone the last time this question was drawn is left out from the first frame.
  const [gone, setGone] = useState<Set<string>>(
    () => new Set(hold ? [] : images.filter((im) => askWasGone(im.src, base)).map((im) => im.src))
  )
  const onGone = useCallback(
    (src: string): void => {
      noteAskGone(src, base, true)
      setGone((g) => (g.has(src) ? g : new Set(g).add(src)))
    },
    [base]
  )
  // All looked for at once as soon as the question is on the page, which is well before it is in view: found
  // missing one by one as they came near, each took its room from under the text being read. One that was
  // gone and is back shows again.
  const root = useRef<HTMLDivElement>(null)
  const srcs = images.map((im) => im.src).join('\n')
  useEffect(() => {
    if (hold) return
    let alive = true
    const all = srcs.split('\n').filter(Boolean)
    const known = new Set(all.filter((src) => askWasGone(src, base)))
    void Promise.all(all.map((src) => askImageGone(src, base))).then((isGone) => {
      // `known`: gone when this was drawn, and maybe back.
      const lost = all.filter((_, i) => isGone[i])
      const back = all.filter((src, i) => !isGone[i] && known.has(src))
      for (const src of lost) noteAskGone(src, base, true)
      for (const src of back) noteAskGone(src, base, false)
      if (!alive || (!back.length && lost.every((src) => known.has(src)))) return
      noteSettling(root.current)
      setGone((g) => new Set([...g, ...lost].filter((src) => !back.includes(src))))
    })
    return () => {
      alive = false
    }
  }, [srcs, base, hold])
  const alive = images.filter((im) => !gone.has(im.src))
  if (!alive.length) return null
  const { shown, more } = askTilePlan(alive.length)
  const captions = alive.some((im) => im.alt)
  const tall = alive.some(isTall)
  return (
    <div
      ref={root}
      className={`ask-imgs${captions ? ' captions' : ''}${tall ? ' tall' : ''}`}
      data-testid="ask-images"
      data-count={alive.length}
    >
      <div className="ask-imgs-grid">
        {alive.slice(0, shown).map((im) => (
          <Tile key={im.src} im={im} base={base} onOpen={onOpen} onGone={hold ? undefined : onGone} />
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
