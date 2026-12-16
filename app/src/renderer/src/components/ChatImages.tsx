import { cmdKey, ctrlKey } from '../lib/platform'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useOverlayLock } from '../state'
import {
  baseName,
  imageName,
  imagesByDay,
  neighbours,
  type ChatImageRef
} from '../../../shared/chat-images'

/** A picture being shown large, and the file it came from when there is one. */
export interface Shown {
  src: string
  origin?: string
  /** Which of the conversation's pictures this is (ChatImageRef.key), when known. */
  key?: string
}

/** A picture the window can load by itself, rather than a file to ask the Mac for. */
const WEB = /^(https?|data|blob):/i

/** A picture's bytes, wherever it lives; null when it is gone. */
function loadImage(image: ChatImageRef, cwd?: string): Promise<string | null> {
  if (image.kind === 'data' || (image.kind === 'path' && WEB.test(image.src)))
    return Promise.resolve(image.src)
  const got = (r: { mediaType: string; data: string } | { missing: true } | null): string | null =>
    r && 'data' in r ? `data:${r.mediaType};base64,${r.data}` : null
  const asked =
    image.kind === 'remote'
      ? window.cove.chatImage(image.id, image.index)
      : window.cove.fileThumbnail(image.src, { base: cwd, width: 1600 })
  return asked.then(got, () => null)
}

/** Where the open picture sits among the conversation's, or -1 when it is not one of them. */
function placeIn(gallery: ChatImageRef[], image: Shown): number {
  if (image.key) {
    const i = gallery.findIndex((g) => g.key === image.key)
    if (i >= 0) return i
  }
  return gallery.findIndex(
    (g) =>
      (g.kind === 'data' && g.src === image.src) ||
      (g.kind === 'path' && (g.src === image.origin || g.src === image.src))
  )
}

const DownloadIcon = (): React.JSX.Element => (
  <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
    <path
      d="M8 2.5v7.2m0 0L5.2 7m2.8 2.7L10.8 7M3 12.5h10"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

/**
 * Saving a picture to Downloads, and saying where it went. One per button:
 * the note belongs to the picture that was saved.
 */
function useSave(
  image: Shown | null,
  cwd?: string
): {
  saving: boolean
  saved: { path: string; name: string } | null
  error: string
  save: () => void
} {
  const [saving, setSaving] = useState(false)
  // What happened is kept with the picture it happened to, so the note does
  // not carry over when another picture takes its place.
  const key = image ? image.src.slice(0, 80) + (image.origin ?? '') : ''
  const [done, setDone] = useState<{
    key: string
    saved?: { path: string; name: string }
    error?: string
  } | null>(null)
  const save = (): void => {
    if (!image || saving) return
    setSaving(true)
    setDone(null)
    void window.cove
      .imageSave({ src: image.src, origin: image.origin, base: cwd })
      .then((r) =>
        setDone(r.ok ? { key, saved: { path: r.path, name: r.name } } : { key, error: r.error })
      )
      .catch(() => setDone({ key, error: 'That picture could not be saved.' }))
      .finally(() => setSaving(false))
  }
  const mine = done?.key === key ? done : null
  return { saving, saved: mine?.saved ?? null, error: mine?.error ?? '', save }
}

/**
 * The small Download that shows in a picture's corner when the pointer is
 * over it, in the conversation itself. Its parent is the frame it sits in.
 */
export function SaveCorner({ image, cwd }: { image: Shown; cwd?: string }): React.JSX.Element {
  const { saving, saved, error, save } = useSave(image, cwd)
  return (
    <button
      className={`img-save-corner ${saved ? 'done' : ''}`}
      onClick={(e) => {
        e.stopPropagation()
        save()
      }}
      disabled={saving}
      aria-label={saved ? `Saved as ${saved.name}` : 'Download picture'}
      title={saved ? `Saved to Downloads as ${saved.name}` : error || 'Save to Downloads'}
    >
      {saved ? '✓' : <DownloadIcon />}
    </button>
  )
}

/** A horizontal two-finger swipe this long (px of wheel delta) steps one picture. */
const SWIPE_WHEEL = 80
/** A drag (finger or pointer) this long steps one picture. */
const SWIPE_DRAG = 50

/**
 * A picture, full size, over the chat: click outside or Esc to close, and a way
 * to keep it. Given the pictures around it (the conversation's, an agent's),
 * the side arrows, ← / →, a two-finger swipe or a drag step through them; it
 * stops at either end. Only the picture on screen and its two neighbours are
 * read and decoded, so a chat of a hundred screenshots costs three.
 */
export function Lightbox({
  image: opened,
  gallery = [],
  cwd,
  onClose
}: {
  image: Shown
  gallery?: ChatImageRef[]
  cwd?: string
  onClose: () => void
}): React.JSX.Element {
  const [image, setImage] = useState(opened)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const [at, setAt] = useState(() => placeIn(gallery, opened))
  // Pictures found missing (their file deleted): left out of the count and skipped.
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set())
  // Only a newly opened picture starts over; the gallery growing does not.
  const [openedWas, setOpenedWas] = useState(opened)
  if (openedWas !== opened) {
    setOpenedWas(opened)
    setImage(opened)
    setAt(placeIn(gallery, opened))
    setGone(new Set())
  }
  const { saving, saved, error, save } = useSave(image, cwd)
  // Pictures read (and decoded) ahead of time, by key: the one on screen and
  // its neighbours. Anything further away is let go.
  const cache = useRef(new Map<string, Promise<string | null>>())
  const fetchAt = useCallback(
    (i: number): Promise<string | null> => {
      const g = gallery[i]
      let got = cache.current.get(g.key)
      if (!got) {
        got = loadImage(g, cwd).then(async (src) => {
          if (!src) setGone((was) => (was.has(g.key) ? was : new Set(was).add(g.key)))
          if (src) {
            // Decoded off the main thread now, so the step itself does not stutter.
            const pre = new Image()
            pre.src = src
            await pre.decode().catch(() => undefined)
          }
          return src
        })
        cache.current.set(g.key, got)
      }
      return got
    },
    [gallery, cwd]
  )
  useEffect(() => {
    if (at < 0 || at >= gallery.length) return
    const keep = new Set(neighbours(at, gallery.length).map((i) => gallery[i].key))
    for (const k of cache.current.keys()) if (!keep.has(k)) cache.current.delete(k)
    const here = gallery[at].key
    if (!cache.current.has(here)) {
      const g = gallery[at]
      // A picture from a file was opened from its small copy in the chat (Markdown reads replies'
      // pictures at INLINE_IMAGE_WIDTH): read it again at full size and swap it in.
      if (g.kind === 'path' && !WEB.test(g.src))
        void fetchAt(at).then((src) => {
          if (src)
            setImage((was) =>
              was.src !== src && (was.key === here || was.origin === g.src) ? { ...was, src } : was
            )
        })
      else cache.current.set(here, Promise.resolve(image.src))
    }
    for (const i of neighbours(at, gallery.length)) if (i !== at) void fetchAt(i)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at, gallery, fetchAt])
  // Step to the next picture that still exists, skipping any whose file is gone.
  const step = useRef(0)
  const go = useCallback(
    (by: 1 | -1): void => {
      if (at < 0) return
      const ticket = ++step.current
      void (async () => {
        for (let i = at + by; i >= 0 && i < gallery.length; i += by) {
          if (gone.has(gallery[i].key)) continue
          const src = await fetchAt(i)
          if (ticket !== step.current) return
          if (!src) continue
          const g = gallery[i]
          setImage({ src, origin: g.kind === 'path' ? g.src : undefined, key: g.key })
          setAt(i)
          return
        }
      })()
    },
    [at, gallery, fetchAt, gone]
  )
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Esc closes the picture wherever it was opened (a chat, an agent's card, a question), and
      // only the picture: other Esc handlers stand back while it is open (`overlayOpen`).
      if (e.key === 'Escape') {
        if (e.isComposing) return
        e.preventDefault()
        e.stopImmediatePropagation()
        closeRef.current()
        return
      }
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (cmdKey(e) || ctrlKey(e) || e.altKey) return
      // Caught before the composer, where the arrows would move its cursor.
      e.preventDefault()
      e.stopPropagation()
      go(e.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [go])
  // Where it sits among the pictures that still exist, and whether any lie either way.
  const live = (i: number): boolean => !gone.has(gallery[i].key)
  const total = gallery.length - gallery.filter((g) => gone.has(g.key)).length
  const position = at < 0 ? -1 : gallery.slice(0, at).filter((g) => !gone.has(g.key)).length
  const anyBefore = at > 0 && gallery.slice(0, at).some((_, i) => live(i))
  const anyAfter = at >= 0 && gallery.slice(at + 1).some((_, i) => live(at + 1 + i))
  const many = at >= 0 && total > 1
  // A two-finger swipe on the trackpad arrives as a run of sideways wheel
  // events, momentum included: one run steps once. A pinch (ctrl + wheel) is
  // left alone.
  const wheel = useRef({ sum: 0, fired: false, quiet: 0 })
  const onWheel = (e: React.WheelEvent): void => {
    if (!many || ctrlKey(e) || Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
    const w = wheel.current
    window.clearTimeout(w.quiet)
    w.quiet = window.setTimeout(() => {
      w.sum = 0
      w.fired = false
    }, 200)
    if (w.fired) return
    w.sum += e.deltaX
    if (Math.abs(w.sum) >= SWIPE_WHEEL) {
      w.fired = true
      go(w.sum > 0 ? 1 : -1)
    }
  }
  // A drag across the picture (a finger, or the mouse held down) steps too;
  // the click that ends it does not close the view.
  const drag = useRef<{ x: number; y: number } | null>(null)
  const dragged = useRef(false)
  const onPointerDown = (e: React.PointerEvent): void => {
    dragged.current = false
    if ((e.target as HTMLElement).closest('button')) return
    drag.current = { x: e.clientX, y: e.clientY }
  }
  const onPointerUp = (e: React.PointerEvent): void => {
    const d = drag.current
    drag.current = null
    if (!d || !many) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (Math.abs(dx) >= SWIPE_DRAG && Math.abs(dx) > Math.abs(dy) * 1.5) {
      dragged.current = true
      go(dx < 0 ? 1 : -1)
    }
  }
  const name =
    at >= 0 && gallery[at] ? imageName(gallery[at]) : image.origin ? baseName(image.origin) : ''
  // On document.body: inside a chat desk it sat in the desk's stacking context, so a docked
  // agent's "↓" button (and anything else the desk layers) drew over the open picture.
  return createPortal(
    <div
      className={`easy-lightbox${many ? ' gallery' : ''}`}
      data-testid="lightbox"
      role="dialog"
      aria-label={name ? `Picture: ${name}` : 'Picture'}
      onClick={() => {
        if (dragged.current) dragged.current = false
        else onClose()
      }}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
    >
      {many && (
        <>
          <button
            className="easy-lightbox-nav prev"
            data-testid="lightbox-prev"
            onClick={(e) => {
              e.stopPropagation()
              go(-1)
            }}
            disabled={!anyBefore}
            aria-label="Previous picture"
            title="Previous (←)"
          >
            <Chevron dir="left" />
          </button>
          <button
            className="easy-lightbox-nav next"
            data-testid="lightbox-next"
            onClick={(e) => {
              e.stopPropagation()
              go(1)
            }}
            disabled={!anyAfter}
            aria-label="Next picture"
            title="Next (→)"
          >
            <Chevron dir="right" />
          </button>
        </>
      )}
      {(many || name) && (
        <div className="easy-lightbox-caption" onClick={(e) => e.stopPropagation()}>
          {many && (
            <span className="easy-lightbox-count" data-testid="lightbox-count">
              {position + 1} / {total}
            </span>
          )}
          {name && (
            <span className="easy-lightbox-name" data-testid="lightbox-name" title={name}>
              {name}
            </span>
          )}
        </div>
      )}
      <div className="easy-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        {saved ? (
          <span className="easy-lightbox-note" role="status">
            Saved to Downloads as {saved.name}
            <button onClick={() => window.cove.imageReveal(saved.path)}>Show in Finder</button>
          </span>
        ) : error ? (
          <span className="easy-lightbox-note" role="alert">
            {error}
          </span>
        ) : null}
        <button
          className="easy-lightbox-btn"
          onClick={save}
          disabled={saving}
          title="Save to Downloads"
        >
          <DownloadIcon />
          {saving ? 'Saving…' : 'Download'}
        </button>
        <button
          className="easy-lightbox-btn icon"
          onClick={onClose}
          aria-label="Close"
          title="Close (Esc)"
        >
          ×
        </button>
      </div>
      <img src={image.src} alt={name || 'attachment'} draggable={false} decoding="async" />
    </div>,
    document.body
  )
}

const Chevron = ({ dir }: { dir: 'left' | 'right' }): React.JSX.Element => (
  <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true">
    <path
      d={dir === 'left' ? 'M10 3.5 5.5 8l4.5 4.5' : 'M6 3.5 10.5 8 6 12.5'}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

/** One picture of the grid: found where it lives, then shown. */
function Tile({
  image,
  cwd,
  onOpen,
  onShowInChat
}: {
  image: ChatImageRef
  cwd: string
  onOpen: (shown: Shown) => void
  onShowInChat?: (image: ChatImageRef) => void
}): React.JSX.Element | null {
  // undefined while it is being fetched, null when it is gone.
  const ready =
    image.kind === 'data' || (image.kind === 'path' && WEB.test(image.src)) ? image.src : undefined
  const [src, setSrc] = useState<string | null | undefined>(ready)
  useEffect(() => {
    if (ready !== undefined) return
    let alive = true
    void loadImage(image, cwd).then((got) => {
      if (alive) setSrc(got)
    })
    return () => {
      alive = false
    }
  }, [image, cwd, ready])
  const shown: Shown | null = src
    ? { src, origin: image.kind === 'path' ? image.src : undefined, key: image.key }
    : null
  const { saving, saved, save } = useSave(shown, cwd)
  // A picture whose file has since been deleted is left out rather than shown broken.
  if (src === null) return null
  const label = image.kind === 'path' && image.alt ? image.alt : 'Picture'
  return (
    <div className="chat-images-tile" data-from={image.from}>
      {shown ? (
        <button
          className="chat-images-open"
          onClick={() => onOpen(shown)}
          title={`${label} — click to enlarge`}
        >
          <img src={shown.src} alt={label} loading="lazy" />
        </button>
      ) : (
        <span className="chat-images-loading" aria-hidden="true" />
      )}
      {onShowInChat ? (
        <button
          className="chat-images-who as-link"
          onClick={() => onShowInChat(image)}
          title="Show where this is in the chat"
        >
          {image.from === 'you' ? 'You' : 'Agent'} · show in chat
        </button>
      ) : (
        <span className="chat-images-who">{image.from === 'you' ? 'You' : 'Agent'}</span>
      )}
      {shown && (
        <button
          className={`chat-images-save ${saved ? 'done' : ''}`}
          onClick={save}
          disabled={saving}
          aria-label={saved ? `Saved as ${saved.name}` : `Download ${label}`}
          title={saved ? `Saved to Downloads as ${saved.name}` : 'Save to Downloads'}
        >
          {saved ? '✓' : <DownloadIcon />}
        </button>
      )}
    </div>
  )
}

/**
 * Every picture in the conversation, newest first: what was attached, what the
 * agent captured and what it showed. Click one to see it large; each can be
 * saved to Downloads.
 */
export function ChatImagesView({
  images,
  cwd,
  covered,
  onOpen,
  onClose,
  onShowInChat
}: {
  images: ChatImageRef[]
  cwd: string
  /** A picture is open on top of this: Esc is that one's to take. */
  covered: boolean
  onOpen: (shown: Shown) => void
  onClose: () => void
  /** Close this and go to the message a picture came from. */
  onShowInChat?: (image: ChatImageRef) => void
}): React.JSX.Element {
  useOverlayLock(true)
  useEffect(() => {
    if (covered) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [covered, onClose])
  const days = imagesByDay(images)
  // Pictures with no date at all (an older chat): a heading would say nothing.
  const headed = days.some((g) => g.day !== 'Earlier')
  return (
    <div className="chat-images" role="dialog" aria-label="Images in this chat" onClick={onClose}>
      <div className="chat-images-panel" onClick={(e) => e.stopPropagation()}>
        <div className="chat-images-head">
          <span>
            Images in this chat <em>{images.length}</em>
          </span>
          <button className="chat-images-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <div className="chat-images-scroll">
          {days.map((g) => (
            <section key={g.day + g.images[0].key}>
              {headed && <h3 className="chat-images-day">{g.day}</h3>}
              <div className="chat-images-grid">
                {g.images.map((im) => (
                  <Tile
                    key={im.key}
                    image={im}
                    cwd={cwd}
                    onOpen={onOpen}
                    onShowInChat={onShowInChat}
                  />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  )
}
