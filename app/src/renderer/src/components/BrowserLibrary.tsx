import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CLEAR_RANGES,
  byDay,
  dayLabel,
  hostOf,
  type Bookmark,
  type BookmarkFolder,
  type Bookmarks,
  type ClearRange,
  type VisitRow
} from '../../../shared/browser-library'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { useOverlayLock } from '../state'
import { OPEN_BROWSER_LIBRARY, bookmarkPage, goTo, openBrowserLibrary, type LibraryView } from '../lib/browser-library'
import { cmdKey, keyLabel } from '../lib/platform'
import { holdPaletteFocus } from '../lib/palette-focus'
import { FolderSelect, Star } from './BookmarkStar'
import { Unseen } from './Unseen'
import './browser-library.css'

/** The history and bookmarks panel, once in App: ⌘Y, ⌥⌘B, a page's menus, the toolbar's button, ⌘K. */
export function BrowserLibraryHost({
  onOpen,
  onGo
}: {
  /** Another panel in the way (⌘K) steps aside. */
  onOpen: () => void
  /** A page is on its way: show it (closes Settings). */
  onGo: () => void
}): React.JSX.Element | null {
  const [open, setOpen] = useState<{ view: LibraryView; paneId: string | null } | null>(null)
  const onOpenRef = useRef(onOpen)
  useEffect(() => {
    onOpenRef.current = onOpen
  })
  useEffect(() => {
    const show = (e: Event): void => {
      const d = (e as CustomEvent<{ view: LibraryView; paneId: string | null }>).detail
      onOpenRef.current()
      // The same key again puts it away.
      setOpen((o) => (o?.view === d.view ? null : { view: d.view, paneId: o ? o.paneId : d.paneId }))
    }
    const history = (): void => openBrowserLibrary('history')
    const bookmarks = (): void => openBrowserLibrary('bookmarks')
    const add = (): void => bookmarkPage()
    window.addEventListener(OPEN_BROWSER_LIBRARY, show)
    window.addEventListener('cove:menu-browser-history', history)
    window.addEventListener('cove:menu-browser-bookmarks', bookmarks)
    window.addEventListener('cove:menu-bookmark-page', add)
    const off = window.cove.onLibraryOpen(({ what, paneId }) =>
      what === 'add' ? bookmarkPage(paneId) : openBrowserLibrary(what, paneId)
    )
    return () => {
      window.removeEventListener(OPEN_BROWSER_LIBRARY, show)
      window.removeEventListener('cove:menu-browser-history', history)
      window.removeEventListener('cove:menu-browser-bookmarks', bookmarks)
      window.removeEventListener('cove:menu-bookmark-page', add)
      off()
    }
  }, [])
  if (!open) return null
  return (
    <Panel
      view={open.view}
      paneId={open.paneId}
      onView={(view) => setOpen({ ...open, view })}
      onClose={() => setOpen(null)}
      onGo={(url, beside) => {
        if (!beside) {
          setOpen(null)
          onGo()
        }
        goTo(url, open.paneId, beside)
      }}
    />
  )
}

const useDelayed = (value: string, ms: number): string => {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

function Panel({
  view,
  paneId,
  onView,
  onClose,
  onGo
}: {
  view: LibraryView
  paneId: string | null
  onView: (v: LibraryView) => void
  onClose: () => void
  onGo: (url: string, beside: boolean) => void
}): React.JSX.Element {
  useOverlayLock()
  const [query, setQuery] = useState('')
  const asked = useDelayed(query, 120)
  const [clearing, setClearing] = useState(false)
  const [marks, setMarks] = useState<Bookmarks>({ bookmarks: [], folders: [] })
  const [incognito, setIncognito] = useState(false)
  const [note, setNote] = useState<{ text: string; undo?: () => void } | null>(null)
  const search = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEscapeClose(() => (clearing ? setClearing(false) : query ? setQuery('') : onClose()))

  useEffect(() => {
    const read = (): void => void window.cove.libraryBookmarks().then(setMarks)
    read()
    return window.cove.onLibraryChanged(read)
  }, [])
  useEffect(() => {
    if (paneId) void window.cove.libraryMayKeep(paneId).then((may) => setIncognito(!may))
  }, [paneId])
  useEffect(
    () =>
      holdPaletteFocus({
        field: () => search.current,
        active: () => document.activeElement,
        inside: (el) => !!el && !!panel.current?.contains(el),
        focusShell: () => window.cove.browserFocusShell(),
        later: (fn, ms) => {
          const id = window.setTimeout(fn, ms)
          return () => window.clearTimeout(id)
        }
      }),
    []
  )

  const remove = useCallback((b: Bookmark): void => {
    void window.cove.bookmarkRemove(b.id)
    setNote({
      text: `Removed “${b.title}”`,
      undo: () => {
        void window.cove.bookmarkSave({ ...b, restore: true }, null)
        setNote(null)
      }
    })
  }, [])
  const star = (v: VisitRow): void => {
    const b = marks.bookmarks.find((x) => x.url === v.url)
    if (b) return remove(b)
    void window.cove.bookmarkSave({ url: v.url, title: v.title || hostOf(v.url) }, paneId).then((r) => {
      setNote({ text: r.ok ? `Bookmarked “${r.bookmark.title}”` : r.error })
    })
  }

  // ↑ ↓ walk the pages from the search field, ↩ opens (⌘↩ beside), as in ⌘K.
  const rows = (): HTMLElement[] => [...(panel.current?.querySelectorAll<HTMLElement>('.blib-open') ?? [])]
  const onKeyDown = (e: React.KeyboardEvent): void => {
    const field = e.target as HTMLElement
    const all = rows()
    const at = all.indexOf(field)
    if (field !== search.current && at < 0) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const to = at + (e.key === 'ArrowDown' ? 1 : -1)
      if (to < 0) search.current?.focus()
      else all[Math.min(to, all.length - 1)]?.focus()
    } else if (e.key === 'Enter' && field === search.current && query.trim() && asked === query) {
      e.preventDefault()
      all[0]?.click()
    }
  }

  return (
    <div className="cmdk-backdrop blib-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={panel}
        className="cmdk-panel blib-panel"
        role="dialog"
        aria-modal="true"
        aria-label={view === 'history' ? 'Browser history' : 'Bookmarks'}
        // The person's own: an agent working the screen does not press, fill or open anything here.
        // Nor is it in an agent's picture of the screen.
        data-agent-off=""
        data-testid="browser-library"
        onKeyDown={onKeyDown}
      >
        <Unseen />
        <div className="blib-head">
          <div className="blib-views" role="tablist" aria-label="History or bookmarks">
            {(['history', 'bookmarks'] as const).map((v) => (
              <button key={v} role="tab" aria-selected={view === v} onClick={() => onView(v)}>
                {v === 'history' ? 'History' : 'Bookmarks'}
              </button>
            ))}
          </div>
          <input
            ref={search}
            className="blib-search"
            type="text"
            value={query}
            placeholder={view === 'history' ? 'Search history' : 'Search bookmarks'}
            aria-label={view === 'history' ? 'Search history' : 'Search bookmarks'}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
          />
          <button className="blib-x" aria-label="Close" title="Close (Esc)" onClick={onClose}>
            <Cross />
          </button>
        </div>
        {view === 'history' ? (
          <History
            query={asked}
            marked={marks.bookmarks}
            onStar={incognito ? undefined : star}
            onGo={onGo}
            clearing={clearing}
            onClearing={setClearing}
            onNote={(text) => setNote({ text })}
          />
        ) : (
          <BookmarkList query={asked} marks={marks} onGo={onGo} onRemove={remove} />
        )}
        <div className="blib-foot" role="status">
          {note ? (
            <>
              <span className="blib-note">{note.text}</span>
              {note.undo && <button onClick={note.undo}>Undo</button>}
            </>
          ) : (
            <span className="blib-note">
              <Pointed panel={panel}>
                {incognito
                  ? `Incognito: pages you open in this ${paneId?.includes('::') ? 'chat' : 'tab'} are not saved here.`
                  : keyLabel('↩ opens a page, ⌘-click opens it in a new tab.')}
              </Pointed>
            </span>
          )}
          {view === 'history' && !clearing && <button onClick={() => setClearing(true)}>Clear…</button>}
        </div>
      </div>
    </div>
  )
}

type Go = (url: string, beside: boolean) => void

/**
 * The address of the page the pointer or the keyboard is on, as a browser says it at the bottom. Not a tooltip:
 * the system draws those outside the panel, where an agent's picture of the screen is not covered.
 */
function Pointed({ panel, children }: { panel: React.RefObject<HTMLElement | null>; children: string }): string {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const el = panel.current
    if (!el) return
    const on = (e: Event): void =>
      setUrl((e.target as Element).closest<HTMLElement>('.blib-open')?.dataset.url ?? '')
    const off = (): void => setUrl('')
    el.addEventListener('mouseover', on)
    el.addEventListener('focusin', on)
    el.addEventListener('mouseleave', off)
    return () => {
      el.removeEventListener('mouseover', on)
      el.removeEventListener('focusin', on)
      el.removeEventListener('mouseleave', off)
    }
  }, [panel])
  return url || children
}

function Page({ url, title, sub, onGo }: { url: string; title: string; sub?: string; onGo: Go }): React.JSX.Element {
  const host = hostOf(url)
  return (
    <button
      className="blib-open"
      data-url={url}
      onClick={(e) => onGo(url, cmdKey(e))}
      onAuxClick={(e) => e.button === 1 && onGo(url, true)}
    >
      <span className="blib-letter" aria-hidden>
        {(host[0] ?? '•').toUpperCase()}
      </span>
      <span className="blib-title">{title || host}</span>
      <span className="blib-host">{sub ?? host}</span>
    </button>
  )
}

function History({
  query,
  marked,
  onStar,
  onGo,
  clearing,
  onClearing,
  onNote
}: {
  query: string
  marked: Bookmark[]
  onStar?: (v: VisitRow) => void
  onGo: Go
  clearing: boolean
  onClearing: (on: boolean) => void
  onNote: (text: string) => void
}): React.JSX.Element {
  const [list, setList] = useState<{ query: string; visits: VisitRow[]; more: boolean } | null>(null)
  const seq = useRef(0)
  const loading = useRef(false)
  const read = useCallback(async (q: string, after?: VisitRow): Promise<void> => {
    const n = ++seq.current
    loading.current = true
    const got = await window.cove.libraryVisits(q, after && { at: after.at, id: after.id })
    if (n !== seq.current) return
    loading.current = false
    setList((cur) => ({ query: q, visits: after && cur ? [...cur.visits, ...got] : got, more: got.length > 0 }))
  }, [])
  useEffect(() => void read(query), [read, query])

  // The next stretch, before the end of this one is in sight.
  const end = useRef<HTMLDivElement>(null)
  const last = list?.visits[list.visits.length - 1]
  const more = !!list?.more
  useEffect(() => {
    const el = end.current
    if (!el || !last || !more) return
    const watch = new IntersectionObserver(
      (seen) => seen.some((s) => s.isIntersecting) && !loading.current && void read(query, last),
      { root: el.closest('.blib-list'), rootMargin: '600px' }
    )
    watch.observe(el)
    return () => watch.disconnect()
  }, [last, more, query, read])

  const days = useMemo(() => byDay(list?.visits ?? []), [list])
  const stars = useMemo(() => new Set(marked.map((b) => b.url)), [marked])
  const removeOne = async (day: number, v: VisitRow): Promise<void> => {
    await window.cove.libraryRemoveVisit(v.url, v.at)
    setList((cur) => cur && { ...cur, visits: cur.visits.filter((x) => x.url !== v.url || byDay([x])[0].day !== day) })
  }

  return (
    <>
      {clearing && (
        <ClearBar
          onDone={(words) => {
            onClearing(false)
            if (!words) return
            onNote(words)
            void read(query)
          }}
        />
      )}
      <div className="blib-list" data-testid="history-list">
        {days.map((d) => (
          <section key={d.day} aria-label={dayLabel(d.day)}>
            <h3>{dayLabel(d.day)}</h3>
            {d.rows.map((v) => (
              <div className="blib-row" key={v.id}>
                <time dateTime={new Date(v.at).toISOString()}>
                  {new Date(v.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                </time>
                <Page url={v.url} title={v.title} onGo={onGo} />
                {onStar && (
                  <button
                    className={`blib-act${stars.has(v.url) ? ' on' : ''}`}
                    aria-pressed={stars.has(v.url)}
                    aria-label={stars.has(v.url) ? 'Remove bookmark' : 'Bookmark'}
                    title={stars.has(v.url) ? 'Remove bookmark' : 'Bookmark'}
                    onClick={() => onStar(v)}
                  >
                    <Star />
                  </button>
                )}
                <button
                  className="blib-act"
                  aria-label="Remove from history"
                  title="Remove from history"
                  onClick={() => void removeOne(d.day, v)}
                >
                  <Cross />
                </button>
              </div>
            ))}
          </section>
        ))}
        {list && !days.length && (
          <div className="cmdk-empty">
            {list.query.trim()
              ? `No page in your history matches “${list.query.trim()}”.`
              : 'No history. Pages you open in Superagent’s browser show up here, by day.'}
          </div>
        )}
        <div ref={end} />
      </div>
    </>
  )
}

function ClearBar({ onDone }: { onDone: (words?: string) => void }): React.JSX.Element {
  const [pick, setPick] = useState<{ range: ClearRange; count: number } | null>(null)
  const range = CLEAR_RANGES.find((r) => r.id === pick?.range)
  const pages = pick ? `${pick.count.toLocaleString()} ${pick.count === 1 ? 'page' : 'pages'}` : ''
  return (
    <div className="blib-clear" role="group" aria-label="Clear history">
      {!pick || !range ? (
        <>
          <span>Clear history from</span>
          {CLEAR_RANGES.map((r) => (
            <button
              key={r.id}
              onClick={() => void window.cove.libraryCount(r.id).then((count) => setPick({ range: r.id, count }))}
            >
              {r.label}
            </button>
          ))}
          <button className="quiet" onClick={() => onDone()}>
            Cancel
          </button>
        </>
      ) : pick.count === 0 ? (
        <>
          <span>There are no pages {range.said}.</span>
          <button onClick={() => setPick(null)}>Another time</button>
          <button className="quiet" onClick={() => onDone()}>
            Cancel
          </button>
        </>
      ) : (
        <>
          <span>
            Remove {pages} {range.said}? This cannot be undone. Bookmarks and sign-ins stay.
          </span>
          <button
            className="danger"
            onClick={() => void window.cove.libraryClear(pick.range).then(() => onDone(`Removed ${pages}`))}
          >
            Remove
          </button>
          <button className="quiet" onClick={() => onDone()}>
            Cancel
          </button>
        </>
      )}
    </div>
  )
}

function BookmarkList({
  query,
  marks,
  onGo,
  onRemove
}: {
  query: string
  marks: Bookmarks
  onGo: Go
  onRemove: (b: Bookmark) => void
}): React.JSX.Element {
  const [editing, setEditing] = useState<string | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  const q = query.trim().toLowerCase()
  const nameOf = (id: string | null): string => marks.folders.find((f) => f.id === id)?.name ?? ''
  const match = (b: Bookmark): boolean =>
    !q || [b.title, b.url, nameOf(b.folderId)].some((t) => t.toLowerCase().includes(q))
  const found = marks.bookmarks.filter(match)
  const groups: { folder: BookmarkFolder | null; items: Bookmark[] }[] = [
    { folder: null, items: found.filter((b) => !nameOf(b.folderId)) },
    ...marks.folders.map((folder) => ({ folder, items: found.filter((b) => b.folderId === folder.id) }))
  ].filter((g) => g.items.length || (!q && g.folder))

  return (
    <div className="blib-list" data-testid="bookmark-list">
      {groups.map(({ folder, items }) => (
        <section key={folder?.id ?? ''} aria-label={folder?.name ?? 'Bookmarks'}>
          {folder && naming === folder.id ? (
            <NameForm
              start={folder.name}
              label="Folder name"
              onDone={async (name) => {
                if (name && name !== folder.name && !(await window.cove.bookmarkFolderSave(name, folder.id)))
                  return 'There is already a folder with that name.'
                setNaming(null)
                return null
              }}
            />
          ) : (
            <h3>
              <span>{folder?.name ?? 'Not in a folder'}</span>
              {folder && (
                <>
                  <button className="blib-act" onClick={() => setNaming(folder.id)}>
                    Rename
                  </button>
                  <button
                    className="blib-act"
                    title="Its bookmarks stay, outside the folder"
                    onClick={() => void window.cove.bookmarkFolderRemove(folder.id)}
                  >
                    Remove folder
                  </button>
                </>
              )}
            </h3>
          )}
          {items.map((b) =>
            editing === b.id ? (
              <EditForm key={b.id} b={b} folders={marks.folders} onDone={() => setEditing(null)} />
            ) : (
              <div className="blib-row" key={b.id}>
                <Page url={b.url} title={b.title} onGo={onGo} />
                <button className="blib-act" aria-label="Edit bookmark" title="Edit: name, address, folder" onClick={() => setEditing(b.id)}>
                  <Pencil />
                </button>
                <button className="blib-act" aria-label="Remove bookmark" title="Remove bookmark" onClick={() => onRemove(b)}>
                  <Cross />
                </button>
              </div>
            )
          )}
          {folder && !items.length && <p className="blib-hint">Empty. Edit a bookmark to move it here.</p>}
        </section>
      ))}
      {!found.length && (q || !marks.folders.length) && (
        <div className="cmdk-empty">
          {q
            ? `No bookmark matches “${query.trim()}”.`
            : keyLabel('No bookmarks yet. Press ⌘D on a page, or the star in its address bar.')}
        </div>
      )}
      {!q &&
        (naming === 'new' ? (
          <NameForm
            start=""
            label="New folder’s name"
            onDone={async (name) => {
              if (name) await window.cove.bookmarkFolderSave(name)
              setNaming(null)
              return null
            }}
          />
        ) : (
          <button className="blib-new" onClick={() => setNaming('new')}>
            New Folder
          </button>
        ))}
    </div>
  )
}

function NameForm({
  start,
  label,
  onDone
}: {
  start: string
  label: string
  /** Null name: leave it as it is. Gives back what is wrong, if anything. */
  onDone: (name: string | null) => Promise<string | null>
}): React.JSX.Element {
  const [name, setName] = useState(start)
  const [error, setError] = useState<string | null>(null)
  return (
    <form
      className="blib-form"
      onSubmit={(e) => {
        e.preventDefault()
        void onDone(name.trim() || null).then(setError)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        void onDone(null)
      }}
    >
      <input autoFocus aria-label={label} placeholder={label} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
      <button type="submit">Save</button>
      <button type="button" className="quiet" onClick={() => void onDone(null)}>
        Cancel
      </button>
      {error && <span className="blib-error" role="alert">{error}</span>}
    </form>
  )
}

function EditForm({ b, folders, onDone }: { b: Bookmark; folders: BookmarkFolder[]; onDone: () => void }): React.JSX.Element {
  const [title, setTitle] = useState(b.title)
  const [url, setUrl] = useState(b.url)
  const [folderId, setFolderId] = useState(b.folderId)
  const [error, setError] = useState<string | null>(null)
  return (
    <form
      className="blib-form"
      onSubmit={(e) => {
        e.preventDefault()
        void window.cove.bookmarkSave({ id: b.id, title, url: url.trim(), folderId }, null).then((r) => {
          if (r.ok) onDone()
          else setError(r.error)
        })
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        onDone()
      }}
    >
      <input autoFocus aria-label="Name" value={title} onChange={(e) => setTitle(e.target.value)} />
      <input aria-label="Address" value={url} spellCheck={false} onChange={(e) => setUrl(e.target.value)} />
      <FolderSelect folders={folders} value={folderId} onChange={setFolderId} />
      <button type="submit">Save</button>
      <button type="button" className="quiet" onClick={onDone}>
        Cancel
      </button>
      {error && <span className="blib-error" role="alert">{error}</span>}
    </form>
  )
}

const Cross = (): React.JSX.Element => (
  <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden>
    <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
  </svg>
)
const Pencil = (): React.JSX.Element => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden>
    <path d="M3 13l.6-2.9 7-7a1.4 1.4 0 0 1 2 0l.3.3a1.4 1.4 0 0 1 0 2l-7 7L3 13Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
  </svg>
)
