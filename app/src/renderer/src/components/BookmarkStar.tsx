import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { savedAddress, type Bookmark, type BookmarkFolder, type Bookmarks } from '../../../shared/browser-library'
import { BOOKMARK_PANE } from '../lib/browser-library'
import { keyLabel } from '../lib/platform'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { Unseen } from './Unseen'
import './browser-library.css'

export const Star = (): React.JSX.Element => (
  <svg className="star-ic" viewBox="0 0 16 16" width="13" height="13" aria-hidden>
    <path d="M8 1.9l1.85 3.85 4.2.58-3.06 2.93.75 4.19L8 11.4l-3.74 2.05.75-4.19L1.95 6.33l4.2-.58L8 1.9Z" />
  </svg>
)

const NEW = '\n'
/** A bookmark's folder, with a new one made on the spot. */
export function FolderSelect({
  folders,
  value,
  onChange
}: {
  folders: BookmarkFolder[]
  value: string | null
  onChange: (id: string | null) => void
}): React.JSX.Element {
  const [naming, setNaming] = useState<string | null>(null)
  const make = (): void => {
    const name = naming?.trim()
    setNaming(null)
    if (name) void window.cove.bookmarkFolderSave(name).then((f) => f && onChange(f.id))
  }
  if (naming !== null)
    return (
      <input
        autoFocus
        aria-label="New folder’s name"
        placeholder="New folder’s name"
        value={naming}
        maxLength={60}
        onChange={(e) => setNaming(e.target.value)}
        onBlur={make}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          if (e.key === 'Enter') make()
          else setNaming(null)
        }}
      />
    )
  return (
    <select
      aria-label="Folder"
      value={value ?? ''}
      onChange={(e) => (e.target.value === NEW ? setNaming('') : onChange(e.target.value || null))}
    >
      <option value="">Not in a folder</option>
      {folders.map((f) => (
        <option key={f.id} value={f.id}>
          {f.name}
        </option>
      ))}
      <option value={NEW}>New folder…</option>
    </select>
  )
}

/**
 * The star in the address bar: one press keeps the page, and says where. A narrow bar has no room for it; there
 * ⌘D and the site button's menu open the same card. The page is a native view above all HTML, so the pane puts
 * a still of it up while the card is open (`onOpenChange`).
 */
export function BookmarkStar({
  paneId,
  url,
  title,
  onOpenChange
}: {
  paneId: string
  url: string
  title: string
  onOpenChange: (open: boolean) => void
}): React.JSX.Element | null {
  const [marks, setMarks] = useState<Bookmarks>({ bookmarks: [], folders: [] })
  const [may, setMay] = useState(true)
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const address = savedAddress(url)
  const mark = marks.bookmarks.find((b) => b.url === address)

  useEffect(() => {
    const read = (): void => void window.cove.libraryBookmarks().then(setMarks)
    read()
    return window.cove.onLibraryChanged(read)
  }, [])
  // Per page: an incognito chat's agent can take over a tab of the Computer.
  useEffect(() => void window.cove.libraryMayKeep(paneId).then(setMay), [paneId, url])
  useEffect(() => {
    onOpenChange(open)
    return () => onOpenChange(false)
  }, [open, onOpenChange])
  // Another page: the card was about the last one.
  const [openFor, setOpenFor] = useState(address)
  if (openFor !== address) {
    setOpenFor(address)
    setOpen(false)
  }

  const press = async (): Promise<void> => {
    if (!address) return
    const can = await window.cove.libraryMayKeep(paneId)
    setMay(can)
    if (can && !mark) {
      const r = await window.cove.bookmarkSave({ url: address, title }, paneId)
      if (!r.ok) return
      setMarks(await window.cove.libraryBookmarks())
    }
    setOpen(true)
  }
  const pressRef = useRef(press)
  useEffect(() => {
    pressRef.current = press
  })
  useEffect(() => {
    const on = (e: Event): void => {
      if (!address || (e as CustomEvent<{ paneId: string }>).detail.paneId !== paneId) return
      e.preventDefault()
      void pressRef.current()
    }
    window.addEventListener(BOOKMARK_PANE, on)
    return () => window.removeEventListener(BOOKMARK_PANE, on)
  }, [address, paneId])

  if (!address) return null
  const say = !may ? 'Incognito: bookmarks are not saved' : mark ? 'Bookmarked. Click to change it' : 'Bookmark this page'
  return (
    <>
      <button
        ref={button}
        className={`browser-star${mark ? ' on' : ''}`}
        aria-label={say}
        aria-pressed={!!mark}
        title={keyLabel(`${say} (⌘D)`)}
        data-agent-off=""
        onMouseDown={(e) => e.stopPropagation()}
        onClick={() => (open ? setOpen(false) : void press())}
      >
        <Star />
      </button>
      {open && (
        <StarCard
          near={button}
          mark={may ? mark : undefined}
          folders={marks.folders}
          incognito={!may}
          tab={!paneId.includes('::')}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  )
}

function StarCard({
  near,
  mark,
  folders,
  incognito,
  tab,
  onClose
}: {
  near: React.RefObject<HTMLButtonElement | null>
  mark?: Bookmark
  folders: BookmarkFolder[]
  incognito: boolean
  /** A tab of the Computer's browser, not a chat's own page. */
  tab: boolean
  onClose: () => void
}): React.JSX.Element | null {
  const card = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState<{ left: number; top: number; width: number } | null>(null)
  const [title, setTitle] = useState(mark?.title ?? '')
  useEscapeClose(onClose)
  // Inside its pane, whatever its width: beside it is the chat, or another page above all HTML.
  useLayoutEffect(() => {
    const place = (): void => {
      const bar = near.current?.closest('.browser-toolbar')?.getBoundingClientRect()
      const pane = near.current?.closest('.browser-pane')?.getBoundingClientRect()
      if (!bar || !pane) return
      const star = near.current!.getBoundingClientRect()
      const width = Math.min(290, pane.width - 12)
      const right = star.width ? star.right + 6 : bar.right
      setAt({ width, top: bar.bottom + 2, left: Math.max(pane.left + 6, Math.min(right, pane.right - 6) - width) })
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('cove:layout-moved', place)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('cove:layout-moved', place)
    }
  }, [near])
  const save = (patch: Partial<Bookmark>): void => {
    if (mark) void window.cove.bookmarkSave({ ...mark, title: title.trim() || mark.title, ...patch }, null)
  }
  const done = (): void => {
    save({})
    onClose()
  }
  const doneRef = useRef(done)
  useEffect(() => {
    doneRef.current = done
  })
  useEffect(() => {
    // The page or the composer may still have the keyboard.
    window.cove.browserFocusShell()
    const t = setTimeout(() => card.current?.querySelector<HTMLElement>('input, button')?.focus(), 30)
    const away = (e: MouseEvent): void => {
      const el = e.target as Node
      if (!card.current?.contains(el) && !near.current?.contains(el)) doneRef.current()
    }
    document.addEventListener('mousedown', away)
    return () => {
      clearTimeout(t)
      document.removeEventListener('mousedown', away)
    }
  }, [near])
  if (!at || (!mark && !incognito)) return null
  return createPortal(
    <div ref={card} className="star-card" style={at} role="dialog" aria-label="Bookmark" data-agent-off="">
      <Unseen />
      {incognito || !mark ? (
        <>
          <p>
            {tab ? 'An incognito chat used this tab' : 'This chat is incognito'}, so nothing from it is saved, bookmarks
            included.
          </p>
          <div className="star-acts">
            <button onClick={onClose}>OK</button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            done()
          }}
        >
          <strong>Bookmarked</strong>
          <input aria-label="Name" value={title} onChange={(e) => setTitle(e.target.value)} onFocus={(e) => e.target.select()} />
          <FolderSelect folders={folders} value={mark.folderId} onChange={(folderId) => save({ folderId })} />
          <div className="star-acts">
            <button
              type="button"
              onClick={() => {
                void window.cove.bookmarkRemove(mark.id)
                onClose()
              }}
            >
              Remove
            </button>
            <button type="submit" className="primary">
              Done
            </button>
          </div>
        </form>
      )}
    </div>,
    document.body
  )
}
