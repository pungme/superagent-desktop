import { cmdKey, ctrlKey } from '../lib/platform'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useEscapeClose } from '../hooks/useEscapeClose'
import { useStore } from '../state'
import { DesktopWindow, WindowRect } from './DesktopWindow'
import { AppId, DESKTOP_APPS, appById, isKnownApp } from './desktopApps'
import { DesktopChat } from './DesktopChat'
import { DesktopBrowser } from './DesktopBrowser'
import { BrowserPane } from './BrowserPane'
import { FileViewer } from './FileViewer'
import { FolderView } from './FolderView'
import { announceDeskChange } from './deskEvents'
import { SkillsPanel } from './SkillsPanel'
import { RoutinesPanel } from './RoutinesPanel'
import { CalendarApp } from './CalendarApp'

interface DeskFile {
  path: string
  name: string
  /** A folder opens; a file is opened. */
  dir?: boolean
  /** Points at something living elsewhere — removing it deletes only the link. */
  link?: boolean
  /** What it actually is on disk, following a link. */
  target?: string
}

/** An open window: which app, where it sits, and where it is in the stack. */
interface OpenWindow {
  id: string
  app: AppId
  /** For a 'file' window: which file it is showing. */
  file?: string
  /** For a 'folder' window: which folder it is showing. */
  dir?: string
  rect: WindowRect
  z: number
  minimized: boolean
  maximized: boolean
}

const KEY = 'cove.computerFiles'
const WIN_KEY = 'cove.computerWindows'

function loadWindows(): OpenWindow[] {
  try {
    const raw = localStorage.getItem(WIN_KEY)
    const saved = raw ? (JSON.parse(raw) as OpenWindow[]) : []
    // A window of an app that has since left the desk (the Dashboard, now
    // Settings › Statistics) is not reopened as an empty frame.
    return Array.isArray(saved) ? saved.filter((w) => isKnownApp(w?.app)) : []
  } catch {
    return []
  }
}

/**
 * The Dashboard left the desk for Settings › Statistics. Anything that still
 * asks for it (an older agent, a remembered request) is sent there; true when
 * the request was handled that way and no window should open.
 */
function redirectRetired(app: string): boolean {
  if (isKnownApp(app)) return false
  if (app === 'dashboard') window.dispatchEvent(new CustomEvent('cove:open-dashboard'))
  return true
}

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'bmp', 'avif', 'tiff']
const isImage = (name: string): boolean =>
  IMAGE_EXT.includes(name.split('.').pop()?.toLowerCase() ?? '')

function iconFor(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'svg'].includes(ext)) return '🖼'
  if (['pdf'].includes(ext)) return '📕'
  if (['md', 'txt', 'rtf'].includes(ext)) return '📝'
  if (['zip', 'tar', 'gz', 'dmg'].includes(ext)) return '🗜'
  if (['mov', 'mp4', 'm4v'].includes(ext)) return '🎬'
  if (!ext) return '📁'
  return '📄'
}

/**
 * Your computer: a desktop that holds the things you want to hand, across
 * projects — files you drop, and the app-like views that belong to no single
 * project.
 *
 * Dashboard, Skills and Routines live here as applications in windows you can
 * move, resize and stack, rather than as full-screen sections. They were
 * sections a moment ago; a window is what they actually are — you want to read
 * the dashboard *while* editing a routine, which a section can never allow.
 */
export function ComputerPanel({
  visible = true,
  onClose
}: {
  /** False while the Computer is mounted but not on screen. */
  visible?: boolean
  onClose: () => void
}): React.JSX.Element {
  const [files, setFiles] = useState<DeskFile[]>([])
  /** Which folder is on screen, and the way back up. */
  // The desk surface always shows the desk root; a folder opens as its own
  // window rather than replacing what is under you.
  const [root, setRoot] = useState<string>('')

  const refreshDesk = useCallback(async (): Promise<void> => {
    const entries = await window.cove.deskList?.()
    if (!entries) return
    setFiles(
      entries.map((e) => ({
        path: e.path,
        name: e.name,
        dir: e.dir,
        link: e.link,
        target: e.target
      }))
    )
  }, [])

  // Any window that changes the desk (a folder window moving something out to
  // the root, say) tells the desk to redraw.
  useEffect(() => {
    const onChange = (): void => void refreshDesk()
    window.addEventListener('cove:desk-changed', onChange)
    return () => window.removeEventListener('cove:desk-changed', onChange)
  }, [refreshDesk])

  // The desk is a real folder now. Whatever the old list remembered becomes a
  // link inside it, once, so nothing anybody put there is lost.
  useEffect(() => {
    let alive = true
    void (async () => {
      const r = await window.cove.deskRoot?.()
      if (!alive || !r) return
      setRoot(r)
      try {
        const remembered = JSON.parse(localStorage.getItem(KEY) || '[]') as DeskFile[]
        if (remembered.length) {
          for (const f of remembered) await window.cove.deskLink?.(f.path)
          localStorage.removeItem(KEY)
        }
      } catch {
        localStorage.removeItem(KEY)
      }
      await refreshDesk()
    })()
    return () => {
      alive = false
    }
  }, [refreshDesk])
  const [over, setOver] = useState(false)
  /** Which menu-bar title is open, if any. */
  const [menu, setMenu] = useState<string | null>(null)
  const [sort, setSort] = useState<'name' | 'kind'>('name')
  const [windows, setWindows] = useState<OpenWindow[]>(loadWindows)
  /**
   * Which icons are picked. A desktop that can only hold one selection is not
   * one — you pick several to drag, to clear, to open together.
   */
  const [selected, setSelected] = useState<string[]>([])
  /** Where a shift-range starts: the last icon picked on its own. */
  const anchorRef = useRef<string | null>(null)
  /** The rubber band, in desk coordinates, while one is being dragged. */
  const [band, setBand] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  /**
   * Thumbnails for the pictures on the desk, by path. A screenshot should look
   * like the screenshot — a generic frame emoji tells you nothing about which
   * of five screenshots you are about to open.
   */
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  /** The icon being renamed inline, and the text so far. */
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')

  const startRename = (path: string, name: string): void => {
    setRenameDraft(name)
    setRenaming(path)
  }
  const commitRename = (): void => {
    const path = renaming
    const name = renameDraft.trim()
    setRenaming(null)
    if (!path || !name) return
    void window.cove.deskRename?.(path, name).then(() => {
      announceDeskChange()
      void refreshDesk()
    })
  }
  // Keyboard on the desk, the way a desktop behaves: Enter renames the one
  // selected icon, Backspace/Delete removes whatever's selected (links come off
  // the desk, real files go to the Trash — same as each icon's ✕). Guarded so
  // neither fires while a field is being typed into (including the rename box).
  useEffect(() => {
    if (!visible) return
    const onKey = (e: KeyboardEvent): void => {
      if (renaming) return
      const el = document.activeElement
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return
      if (e.key === 'Enter') {
        if (selected.length !== 1) return
        const f = files.find((x) => x.path === selected[0])
        if (f) {
          e.preventDefault()
          startRename(f.path, f.name)
        }
        return
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (selected.length === 0) return
        e.preventDefault()
        const paths = [...selected]
        setSelected([])
        void Promise.all(paths.map((p) => window.cove.deskRemove?.(p))).then(() => {
          announceDeskChange()
          void refreshDesk()
        })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible, renaming, selected, files, refreshDesk])
  /**
   * The dock gets out of the way of a window that fills the desk.
   *
   * While something is maximised the strip it holds is the difference between
   * "nearly full screen" and full screen, so it hides and the window takes the
   * height — then comes back when the pointer goes looking for it near the
   * bottom edge, which is where you would reach for it anyway.
   */
  const [nearBottom, setNearBottom] = useState(false)
  /**
   * Where the dock is, in desk coordinates. Measured rather than assumed: it
   * is centred and only as wide as the apps in it, and a window it does not
   * actually overlap should not be disturbed.
   */
  const dockRef = useRef<HTMLDivElement>(null)
  const [dockRect, setDockRect] = useState<WindowRect | null>(null)
  const surfaceRef = useRef<HTMLDivElement>(null)
  const [bounds, setBounds] = useState({ w: 1200, h: 800 })
  /**
   * The desktop's own chat: a conversation that belongs to no project.
   *
   * It runs in a folder of ours rather than a project, so it starts with no
   * repository, no dev server and nothing to be careful about — a plain chat.
   */
  const [chatHome, setChatHome] = useState<{ workspaceId: string; cwd: string } | null>(null)
  const loadChats = useStore((s) => s.loadChats)
  const activeWorkspace = useStore((s) => {
    const id = s.activeWorkspaceId
    return id ? s.tree.flatMap((g) => g.workspaces).find((w) => w.id === id) : undefined
  })

  const top = windows.filter((w) => !w.minimized).sort((a, b) => b.z - a.z)[0]
  const dockAuto = windows.some((w) => w.maximized && !w.minimized)
  // Escape peels one layer at a time: a menu, then the front window, then the
  // desktop itself — never closing more than you were looking at.
  useEscapeClose(
    menu
      ? () => setMenu(null)
      : top
        ? () => setWindows((ws) => ws.filter((w) => w.id !== top.id))
        : onClose
  )

  // The chat reads the desktop through a symlink to the desk folder (set up in
  // desktop:chat-home), so there is nothing to push here — what is on the desk
  // is what the agent sees, folders and all, whichever folder is on screen.

  // Prepare the chat's home the first time the desktop is opened.
  useEffect(() => {
    let alive = true
    void window.cove.desktopChatHome?.().then((home) => {
      if (!alive || !home) return
      setChatHome(home)
      void loadChats(home.workspaceId)
    })
    return () => {
      alive = false
    }
  }, [loadChats])
  useEffect(() => {
    localStorage.setItem(WIN_KEY, JSON.stringify(windows))
  }, [windows])

  // The desktop's own size bounds every window, so none can be dragged out of
  // reach or left hanging off the edge when the app window changes size.
  useEffect(() => {
    const el = surfaceRef.current
    if (!el) return
    const measure = (): void => {
      const r = el.getBoundingClientRect()
      // A hidden desktop measures 0x0, and laying windows out against that
      // would leave them clamped to nothing when it comes back.
      if (r.width < 1 || r.height < 1) return
      setBounds({ w: Math.round(r.width), h: Math.round(r.height) })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  useEffect(() => {
    const el = dockRef.current
    const desk = surfaceRef.current
    if (!el || !desk) return
    const measure = (): void => {
      const d = el.getBoundingClientRect()
      const s = desk.getBoundingClientRect()
      if (!d.width) return
      setDockRect({ x: d.left - s.left, y: d.top - s.top, w: d.width, h: d.height })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    ro.observe(desk)
    return () => ro.disconnect()
  }, [])

  const focus = useCallback((id: string): void => {
    setWindows((ws) => {
      const maxZ = Math.max(0, ...ws.map((w) => w.z))
      const w = ws.find((x) => x.id === id)
      if (!w || w.z === maxZ) return ws
      return ws.map((x) => (x.id === id ? { ...x, z: maxZ + 1 } : x))
    })
  }, [])

  const openApp = useCallback(
    (app: AppId): void => {
      setWindows((ws) => {
        const maxZ = Math.max(0, ...ws.map((w) => w.z))
        const existing = ws.find((w) => w.app === app)
        // Opening something already open brings it forward rather than piling a
        // second copy on top — the same as clicking an app in the Dock.
        if (existing) {
          return ws.map((w) => (w.id === existing.id ? { ...w, minimized: false, z: maxZ + 1 } : w))
        }
        const { w: iw, h: ih } = appById(app).initial
        const width = Math.min(iw, Math.max(360, bounds.w - 80))
        const height = Math.min(ih, Math.max(260, bounds.h - 80))
        // Cascade, so a second window never lands exactly on the first.
        const step = ws.length * 28
        return [
          ...ws,
          {
            id: `${app}-${Date.now()}`,
            app,
            rect: {
              x: Math.max(20, Math.round((bounds.w - width) / 2) - 60 + step),
              y: Math.max(16, Math.round((bounds.h - height) / 2) - 40 + step),
              w: width,
              h: height
            },
            z: maxZ + 1,
            minimized: false,
            maximized: false
          }
        ]
      })
    },
    [bounds.w, bounds.h]
  )

  /**
   * Open a file in a window on the desktop.
   *
   * Double-clicking used to hand the file to macOS, which is the one thing a
   * desktop should not do with its own icons — you asked for it here, so it
   * opens here. Keyed by path rather than by app, so two files are two windows
   * and the same file twice is the one you already have.
   */
  const openFile = useCallback(
    (path: string): void => {
      setWindows((ws) => {
        const maxZ = Math.max(0, ...ws.map((w) => w.z))
        const existing = ws.find((w) => w.file === path)
        if (existing) {
          return ws.map((w) => (w.id === existing.id ? { ...w, minimized: false, z: maxZ + 1 } : w))
        }
        const { w: iw, h: ih } = appById('file').initial
        const width = Math.min(iw, Math.max(360, bounds.w - 80))
        const height = Math.min(ih, Math.max(260, bounds.h - 80))
        const step = ws.length * 28
        return [
          ...ws,
          {
            id: `file-${path}`,
            app: 'file' as AppId,
            file: path,
            rect: {
              x: Math.max(20, Math.round((bounds.w - width) / 2) - 60 + step),
              y: Math.max(16, Math.round((bounds.h - height) / 2) - 40 + step),
              w: width,
              h: height
            },
            z: maxZ + 1,
            minimized: false,
            maximized: false
          }
        ]
      })
    },
    [bounds.w, bounds.h]
  )

  /**
   * Open a folder in a window, the way a desktop does — rather than replacing
   * the desk under you. Keyed by path, so a folder opens once and re-opening
   * brings its window forward.
   */
  const openFolder = useCallback(
    (path: string): void => {
      setWindows((ws) => {
        const maxZ = Math.max(0, ...ws.map((w) => w.z))
        const existing = ws.find((w) => w.dir === path)
        if (existing) {
          return ws.map((w) => (w.id === existing.id ? { ...w, minimized: false, z: maxZ + 1 } : w))
        }
        const width = Math.min(560, Math.max(360, bounds.w - 80))
        const height = Math.min(460, Math.max(260, bounds.h - 80))
        const step = ws.length * 28
        return [
          ...ws,
          {
            id: `folder-${path}`,
            app: 'folder' as AppId,
            dir: path,
            rect: {
              x: Math.max(20, Math.round((bounds.w - width) / 2) - 60 + step),
              y: Math.max(16, Math.round((bounds.h - height) / 2) - 40 + step),
              w: width,
              h: height
            },
            z: maxZ + 1,
            minimized: false,
            maximized: false
          }
        ]
      })
    },
    [bounds.w, bounds.h]
  )

  // Right-click menu actions (menu built natively in main; see desk:menu).
  useEffect(() => {
    return window.cove.onDeskMenuAction?.(({ action, paths }) => {
      const first = paths[0]
      const f = files.find((x) => x.path === first)
      if (action === 'open' && f) {
        if (f.dir) openFolder(f.path)
        else openFile(f.target || f.path)
      } else if (action === 'rename' && f) {
        startRename(f.path, f.name)
      } else if (action === 'reveal' && first) {
        void window.cove.deskReveal?.(first)
      } else if (action === 'delete') {
        setSelected([])
        void Promise.all(paths.map((p) => window.cove.deskRemove?.(p))).then(() => {
          announceDeskChange()
          void refreshDesk()
        })
      }
    })
  }, [files, openFolder, openFile, refreshDesk])

  useEffect(() => {
    let alive = true
    const wanted = files.filter((f) => !f.dir && isImage(f.name) && !(f.path in thumbs))
    if (!wanted.length) return
    void Promise.all(
      wanted.map(async (f) => [f.path, await window.cove.filesThumb?.(f.target || f.path)] as const)
    ).then((pairs) => {
      if (!alive) return
      const next: Record<string, string> = {}
      // A file that has no thumbnail is remembered as empty, so it is asked
      // for once rather than on every render.
      for (const [path, uri] of pairs) next[path] = uri ?? ''
      setThumbs((cur) => ({ ...cur, ...next }))
    })
    return () => {
      alive = false
    }
  }, [files, thumbs])

  const add = useCallback(
    (paths: string[]): void => {
      void (async () => {
        for (const p of paths) if (p) await window.cove.deskLink?.(p, root || undefined)
        announceDeskChange()
        await refreshDesk()
      })()
    },
    [root, refreshDesk]
  )

  /**
   * Keep a window inside the desktop it is being drawn on.
   *
   * Geometry is remembered, so a window saved on a large desktop could come
   * back onto a small one — 900x620 at (700,420) on a 421x448 desktop, with its
   * title bar off the edge and no way to drag it back. The drag itself clamps,
   * but nothing did on restore or when the app window shrank. Clamping here
   * rather than rewriting the stored rect means growing the window back returns
   * it to the size you left it at.
   */
  const clampToDesk = (r: WindowRect): WindowRect => {
    const w = Math.min(r.w, Math.max(320, bounds.w - 16))
    const h = Math.min(r.h, Math.max(220, bounds.h - 16))
    return {
      w,
      h,
      x: Math.min(Math.max(r.x, -w + 90), Math.max(0, bounds.w - 90)),
      y: Math.min(Math.max(r.y, 0), Math.max(0, bounds.h - 34))
    }
  }

  /**
   * Is anything stacked on top of this window?
   *
   * Only the Browser cares, and it cares a great deal: its page is a real
   * Chromium view, a native layer that paints above every piece of HTML in the
   * app. Stack the Chat window over it and the page carries on covering the
   * chat — the window is in front by every rule the DOM knows and behind by the
   * only one the screen obeys. So the browser is told when it is covered, and
   * stands its page down in favour of a still of itself.
   *
   * An open menu counts too: the drop-down is HTML, and the desktop's menu bar
   * sits exactly where a window's top-left corner tends to be.
   */
  const coveredBy = (win: OpenWindow): boolean => {
    if (menu) return true
    // The dock is HTML and the page in a Browser window is not, so a revealed
    // dock comes up *underneath* the page unless the page stands down for it.
    if (dockAuto && nearBottom && dockRect) {
      const r = win.maximized ? { x: 0, y: 0, w: bounds.w, h: bounds.h } : clampToDesk(win.rect)
      // Where it sits once revealed. Measuring it as-is would read the hidden
      // position, which is translated off the desk and intersects nothing —
      // its width and centre are what the measurement is for. The 14 matches
      // the gap it floats above the bottom edge.
      const d = { x: dockRect.x, w: dockRect.w, h: dockRect.h + 14, y: bounds.h - dockRect.h - 14 }
      if (r.x < d.x + d.w && d.x < r.x + r.w && r.y < d.y + d.h && d.y < r.y + r.h) return true
    }
    const rect = (w: OpenWindow): WindowRect =>
      w.maximized ? { x: 0, y: 0, w: bounds.w, h: bounds.h } : clampToDesk(w.rect)
    const a = rect(win)
    return windows.some((o) => {
      if (o.id === win.id || o.minimized || o.z <= win.z) return false
      const b = rect(o)
      return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
    })
  }

  /**
   * Tell the main process what the desktop looks like.
   *
   * The desktop chat's agent runs out there, and "which window is in front" is
   * something only this component knows. Reporting on every change keeps the
   * computer_state tool honest without it having to ask the renderer and wait.
   */
  const reportedRef = useRef('')
  useEffect(() => {
    const snapshot = {
      windows: windows.map((w) => {
        const r = clampToDesk(w.rect)
        return {
          app: w.app,
          x: r.x,
          y: r.y,
          w: r.w,
          h: r.h,
          minimized: w.minimized,
          maximized: w.maximized,
          focused: top?.id === w.id
        }
      }),
      files: files.map((f) => ({ name: f.name, path: f.path })),
      bounds,
      open: visible
    }
    // Dragging a window renders on every pointer move; sending an identical
    // snapshot down the wire sixty times a second helps nobody.
    const key = JSON.stringify(snapshot)
    if (key === reportedRef.current) return
    reportedRef.current = key
    window.cove.desktopReport?.(snapshot)
  })
  // Closing the Computer takes the desktop off screen; the agent should not go
  // on describing windows that are not there.
  useEffect(() => () => window.cove.desktopGone?.(), [])

  /** The agent driving the desktop: open, close, arrange, put a file on it. */
  useEffect(() => {
    return window.cove.onDesktopCommand?.((c) => {
      const app = c.app as AppId | undefined
      if (c.kind === 'open' && app && !redirectRetired(app)) openApp(app)
      if (c.kind === 'browser') {
        openApp('browser')
        // The Browser app has to be mounted before it can be told where to go.
        setTimeout(
          () =>
            window.dispatchEvent(
              new CustomEvent('cove:desktop-browser-open', {
                detail: { url: c.url, newTab: c.newTab, incognito: c.incognito }
              })
            ),
          80
        )
      }
      if (c.kind === 'close' && app) setWindows((ws) => ws.filter((w) => w.app !== app))
      if (c.kind === 'add-file' && c.path) add([c.path])
      if (c.kind === 'remove-file' && c.path)
        setFiles((cur) => cur.filter((f) => f.path !== c.path))
      if (c.kind === 'arrange' && app) {
        setWindows((ws) => {
          const maxZ = Math.max(0, ...ws.map((w) => w.z))
          return ws.map((w) => {
            if (w.app !== app) return w
            const half = { w: Math.round(bounds.w / 2), h: Math.round(bounds.h / 2) }
            const preset: Record<string, WindowRect> = {
              left: { x: 0, y: 0, w: half.w, h: bounds.h },
              right: { x: half.w, y: 0, w: bounds.w - half.w, h: bounds.h },
              top: { x: 0, y: 0, w: bounds.w, h: half.h },
              bottom: { x: 0, y: half.h, w: bounds.w, h: bounds.h - half.h },
              center: {
                x: Math.round((bounds.w - w.rect.w) / 2),
                y: Math.round((bounds.h - w.rect.h) / 2),
                w: w.rect.w,
                h: w.rect.h
              }
            }
            if (c.position === 'minimize') return { ...w, minimized: true }
            if (c.position === 'full')
              return { ...w, minimized: false, maximized: true, z: maxZ + 1 }
            const rect =
              (c.position && preset[c.position]) ||
              // An explicit rectangle: whatever it does not say keeps its
              // current value, so "make it wider" need not restate the origin.
              ({
                x: c.x ?? w.rect.x,
                y: c.y ?? w.rect.y,
                w: c.width ?? w.rect.w,
                h: c.height ?? w.rect.h
              } as WindowRect)
            return { ...w, rect, minimized: false, maximized: false, z: maxZ + 1 }
          })
        })
      }
    })
  }, [openApp, add, bounds.w, bounds.h])

  // The sidebar's Computer row can ask for a particular app — while this is on
  // screen, as an event; before it is, as a note left for mount (the sidebar's
  // Chats list opens the Computer and its Chat window in one click).
  useEffect(() => {
    const onOpen = (e: Event): void => {
      const app = (e as CustomEvent<{ app?: AppId }>).detail?.app
      if (app && !redirectRetired(app)) openApp(app)
    }
    window.addEventListener('cove:open-desktop-app', onOpen)
    const pending = sessionStorage.getItem('cove.openDesktopApp') as AppId | null
    if (pending) {
      sessionStorage.removeItem('cove.openDesktopApp')
      openApp(pending)
    }
    return () => window.removeEventListener('cove:open-desktop-app', onOpen)
  }, [openApp])

  const onDrop = (e: React.DragEvent): void => {
    // A file dropped into a window, a chat, or a text field is THAT thing's —
    // it must not also be left on the desktop. This bubble-out was landing an
    // image both in the chat AND as a desk icon. Guard every surface that owns
    // its own drop, not just windows.
    if ((e.target as HTMLElement).closest('.dw, .dchat, .easy-chat, input, textarea')) return
    e.preventDefault()
    setOver(false)
    // Electron gives the real filesystem path via webUtils, not File.path.
    const paths = [...e.dataTransfer.files]
      .map((f) => window.cove.getPathForFile?.(f) ?? '')
      .filter(Boolean)
    add(paths)
  }

  const sorted = [...files].sort((a, b) =>
    sort === 'name'
      ? a.name.localeCompare(b.name)
      : (a.name.split('.').pop() ?? '').localeCompare(b.name.split('.').pop() ?? '') ||
        a.name.localeCompare(b.name)
  )

  /**
   * Clicking an icon. Plain picks it alone, cmd (or ctrl) adds and removes one
   * at a time, and shift takes everything between the last plain pick and this
   * one — in the order they are shown, which is the order the eye reads.
   */
  const pickIcon = (path: string, e: React.MouseEvent): void => {
    const order = sorted.map((f) => f.path)
    if (cmdKey(e) || ctrlKey(e)) {
      setSelected((cur) => (cur.includes(path) ? cur.filter((p) => p !== path) : [...cur, path]))
      anchorRef.current = path
      return
    }
    if (e.shiftKey && anchorRef.current) {
      const a = order.indexOf(anchorRef.current)
      const b = order.indexOf(path)
      if (a >= 0 && b >= 0) {
        setSelected(order.slice(Math.min(a, b), Math.max(a, b) + 1))
        return
      }
    }
    setSelected([path])
    anchorRef.current = path
  }

  /** Icons the band touches, by their real positions on screen. */
  const withinBand = (b: { x0: number; y0: number; x1: number; y1: number }): string[] => {
    const desk = surfaceRef.current?.getBoundingClientRect()
    if (!desk) return []
    const left = Math.min(b.x0, b.x1) + desk.left
    const right = Math.max(b.x0, b.x1) + desk.left
    const top = Math.min(b.y0, b.y1) + desk.top
    const bottom = Math.max(b.y0, b.y1) + desk.top
    const hit: string[] = []
    document.querySelectorAll<HTMLElement>('.computer-file[data-path]').forEach((el) => {
      const r = el.getBoundingClientRect()
      if (r.left < right && left < r.right && r.top < bottom && top < r.bottom) {
        hit.push(el.dataset.path as string)
      }
    })
    return hit
  }

  const renderApp = (win: OpenWindow): React.JSX.Element => {
    const app = win.app
    if (app === 'folder' && win.dir) {
      return <FolderView dir={win.dir} onOpenFolder={openFolder} onOpenFile={openFile} />
    }
    if (app === 'file' && win.file) {
      // Text opens in the in-app viewer; a picture or a PDF is not text, and
      // goes to the same real Chromium pane the browser window uses — a
      // desktop that hands its own icons to Preview is not a desktop.
      const ext = win.file.slice(win.file.lastIndexOf('.') + 1).toLowerCase()
      const previewable = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico', 'pdf']
      if (previewable.includes(ext)) {
        return (
          <BrowserPane
            key={win.file}
            paneId={`dfile-${win.id}`}
            partition="persist:browser"
            initialUrl={`file://${encodeURI(win.file)}`}
            visible={visible}
            fill
            radius={4}
            occluded={coveredBy(win)}
            positionKey={`${clampToDesk(win.rect).x},${clampToDesk(win.rect).y},${clampToDesk(win.rect).w},${clampToDesk(win.rect).h},${win.maximized}`}
          />
        )
      }
      // The frame carries the filename and the close button, so the viewer
      // shows neither — and closing still closes, rather than a dead ✕.
      return (
        <FileViewer
          key={win.file}
          path={win.file}
          embedded
          onClose={() => setWindows((ws) => ws.filter((x) => x.id !== win.id))}
        />
      )
    }
    if (app === 'chat') {
      if (!chatHome) return <div className="desktop-app-empty">Starting…</div>
      return <DesktopChat workspaceId={chatHome.workspaceId} cwd={chatHome.cwd} />
    }
    if (app === 'browser') {
      const r = win.maximized ? { x: 0, y: 0, w: bounds.w, h: bounds.h } : clampToDesk(win.rect)
      return (
        <DesktopBrowser
          visible={visible}
          occluded={coveredBy(win)}
          // Moving a window does not resize its contents, so nothing else tells
          // the native view its coordinates changed.
          positionKey={`${r.x},${r.y},${r.w},${r.h}`}
        />
      )
    }
    if (app === 'calendar') return <CalendarApp />
    if (app === 'skills') {
      return activeWorkspace ? (
        <SkillsPanel
          embedded
          workspaceId={activeWorkspace.id}
          projectPath={activeWorkspace.path}
          onClose={() => {}}
        />
      ) : (
        <div className="desktop-app-empty">Open a project first — skills install into one.</div>
      )
    }
    return activeWorkspace ? (
      <RoutinesPanel embedded ws={activeWorkspace} onClose={() => {}} />
    ) : (
      <div className="desktop-app-empty">Open a project first — routines belong to one.</div>
    )
  }

  return (
    <div
      className={`computer-view ${over ? 'over' : ''} ${dockAuto ? 'dock-auto' : ''} ${
        dockAuto && nearBottom ? 'dock-peek' : ''
      }`}
      onPointerMove={(e) => {
        if (!dockAuto) return
        // A slim reveal band right at the bottom edge — 96px popped the dock up
        // whenever the pointer wandered anywhere near the lower quarter, which read
        // as far too twitchy. Keep it close to the edge so it's a deliberate reach.
        const near = e.clientY > e.currentTarget.getBoundingClientRect().bottom - 40
        setNearBottom((cur) => (cur === near ? cur : near))
      }}
      onPointerLeave={() => setNearBottom(false)}
      onDragOver={(e) => {
        if ((e.target as HTMLElement).closest('.dw')) return
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
    >
      {/* A menu bar, the way a desktop has one. Click a title to open it;
          clicking anywhere else puts it away. */}
      <div className="computer-menubar" onClick={(e) => e.stopPropagation()}>
        {/* The app's own mark, the same rounded square the splash uses — a
            desktop's top-left corner is where you look to know whose it is. */}
        <span className="computer-brand" title="Superagent">
          <span className="computer-brand-mark">
            <span className="computer-brand-inner" />
          </span>
          Superagent
        </span>
        <div className="computer-menu">
          <button
            className={`computer-menu-title ${menu === 'file' ? 'on' : ''}`}
            onClick={() => setMenu((m) => (m === 'file' ? null : 'file'))}
          >
            File
          </button>
          {menu === 'file' && (
            <div className="computer-menu-drop">
              <button
                onClick={() => {
                  setMenu(null)
                  void window.cove.deskNewFolder?.(root || undefined).then(async (path) => {
                    await refreshDesk()
                    // Created selected and ready to name, the way a desktop does.
                    if (path) {
                      setSelected([path])
                      startRename(path, path.split('/').pop() || 'New folder')
                    }
                  })
                }}
              >
                New folder
              </button>
              <button
                onClick={() => {
                  setMenu(null)
                  void window.cove.deskReveal?.(root)
                }}
              >
                Reveal in Finder
              </button>
            </div>
          )}
        </div>
        <div className="computer-menu">
          <button
            className={`computer-menu-title ${menu === 'apps' ? 'on' : ''}`}
            onClick={() => setMenu((m) => (m === 'apps' ? null : 'apps'))}
          >
            Apps
          </button>
          {menu === 'apps' && (
            <div className="computer-menu-drop">
              {DESKTOP_APPS.map((a) => (
                <button
                  key={a.id}
                  onClick={() => {
                    setMenu(null)
                    openApp(a.id)
                  }}
                >
                  {a.name}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="computer-menu">
          <button
            className={`computer-menu-title ${menu === 'view' ? 'on' : ''}`}
            onClick={() => setMenu((m) => (m === 'view' ? null : 'view'))}
          >
            View
          </button>
          {menu === 'view' && (
            <div className="computer-menu-drop">
              <button
                onClick={() => {
                  setSort('name')
                  setMenu(null)
                }}
              >
                {sort === 'name' ? '✓ ' : '  '}Sort by name
              </button>
              <button
                onClick={() => {
                  setSort('kind')
                  setMenu(null)
                }}
              >
                {sort === 'kind' ? '✓ ' : '  '}Sort by kind
              </button>
            </div>
          )}
        </div>
        <div className="computer-head-spacer" />
        <span className="computer-sub">
          {files.length === 0
            ? 'Drop files here'
            : `${files.length} item${files.length === 1 ? '' : 's'}`}
        </span>
        <button className="computer-close" onClick={onClose} title="Close">
          ✕
        </button>
      </div>

      <div
        className="computer-surface"
        onPointerDown={(e) => {
          // Only from bare desk: a drag that starts on an icon or a window is
          // that thing's drag, not a selection.
          if (e.button !== 0 || (e.target as HTMLElement).closest('.computer-file, .dw')) return
          // Stop the drag becoming a text selection before it starts.
          e.preventDefault()
          setMenu(null)
          if (!e.shiftKey && !cmdKey(e) && !ctrlKey(e)) setSelected([])
          const desk = surfaceRef.current?.getBoundingClientRect()
          if (!desk) return
          const x = e.clientX - desk.left
          const y = e.clientY - desk.top
          setBand({ x0: x, y0: y, x1: x, y1: y })
          e.currentTarget.setPointerCapture?.(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (!band) return
          const desk = surfaceRef.current?.getBoundingClientRect()
          if (!desk) return
          const next = { ...band, x1: e.clientX - desk.left, y1: e.clientY - desk.top }
          setBand(next)
          // Live, so you can see what you are about to get.
          const hit = withinBand(next)
          setSelected((cur) =>
            e.shiftKey || cmdKey(e) || ctrlKey(e) ? [...new Set([...cur, ...hit])] : hit
          )
        }}
        onPointerUp={(e) => {
          if (band) {
            setBand(null)
            e.currentTarget.releasePointerCapture?.(e.pointerId)
          }
        }}
        onPointerCancel={() => setBand(null)}
      >
        <div className="computer-icons">
          {sorted.map((f) => (
            <button
              key={f.path}
              className={`computer-icon computer-file ${
                selected.includes(f.path) ? 'selected' : ''
              }`}
              data-path={f.path}
              title={f.path}
              onClick={(e) => {
                e.stopPropagation()
                pickIcon(f.path, e)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                e.stopPropagation()
                // Operate on the selection if this icon is part of it; otherwise
                // select just this one first, the way a desktop does.
                const targets = selected.includes(f.path) ? selected : [f.path]
                if (!selected.includes(f.path)) setSelected([f.path])
                window.cove.deskMenu?.({
                  paths: targets,
                  single: targets.length === 1,
                  isLink: !!f.link,
                  isDir: !!f.dir
                })
              }}
              onDoubleClick={() => {
                // A folder opens as its own window, the way a desktop does; a
                // file opens the real thing behind the link, not the link.
                if (f.dir) openFolder(f.path)
                else openFile(f.target || f.path)
              }}
              // Dropping an icon on a folder moves it in. A link moves as a
              // link, so nothing on disk leaves where it lives.
              onDragOver={(e) => {
                if (f.dir) {
                  e.preventDefault()
                  e.stopPropagation()
                }
              }}
              onDrop={(e) => {
                if (!f.dir) return
                e.preventDefault()
                e.stopPropagation()
                const moving = e.dataTransfer.getData('text/desk-path')
                if (!moving) return
                void (async () => {
                  const others = selected.includes(moving) ? selected : [moving]
                  for (const src of others) await window.cove.deskMove?.(src, f.path)
                  setSelected([])
                  announceDeskChange()
                  await refreshDesk()
                })()
              }}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData('text/desk-path', f.path)
                e.dataTransfer.effectAllowed = 'move'
              }}
            >
              <span className="computer-file-icon">
                {f.dir ? (
                  '📁'
                ) : thumbs[f.path] ? (
                  <img className="computer-file-thumb" src={thumbs[f.path]} alt="" />
                ) : (
                  iconFor(f.name)
                )}
              </span>
              {renaming === f.path ? (
                <input
                  className="computer-icon-rename"
                  value={renameDraft}
                  autoFocus
                  onClick={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') setRenaming(null)
                  }}
                />
              ) : (
                <span
                  className="computer-icon-name"
                  // A second, deliberate click on the name renames it, the way a
                  // desktop does — distinct from the double-click that opens it.
                  onClick={(e) => {
                    if (selected.length === 1 && selected[0] === f.path) {
                      e.stopPropagation()
                      startRename(f.path, f.name)
                    }
                  }}
                >
                  {f.name}
                </span>
              )}
              <span
                className="computer-file-x"
                title={
                  f.link
                    ? 'Take it off the desktop — the file itself stays where it is'
                    : 'Move it to the Trash'
                }
                onClick={(e) => {
                  e.stopPropagation()
                  void window.cove.deskRemove?.(f.path).then(() => {
                    announceDeskChange()
                    void refreshDesk()
                  })
                }}
              >
                ✕
              </span>
            </button>
          ))}
        </div>

        {band && (
          <div
            className="computer-band"
            style={{
              left: Math.min(band.x0, band.x1),
              top: Math.min(band.y0, band.y1),
              width: Math.abs(band.x1 - band.x0),
              height: Math.abs(band.y1 - band.y0)
            }}
          />
        )}

        {files.length === 0 && windows.length === 0 && (
          <div className="computer-empty">
            Open an app from the dock, or drag a file in from Finder.
          </div>
        )}

        <div className="computer-windows" ref={surfaceRef}>
          {windows
            .filter((w) => !w.minimized)
            .map((w) => (
              <DesktopWindow
                key={w.id}
                title={(w.file || w.dir)?.split('/').pop() || appById(w.app).name}
                icon={<span className="dw-title-icon">{appById(w.app).icon}</span>}
                rect={clampToDesk(w.rect)}
                z={w.z}
                active={top?.id === w.id}
                maximized={w.maximized}
                bounds={bounds}
                onFocus={() => focus(w.id)}
                onChange={(rect) =>
                  setWindows((ws) => ws.map((x) => (x.id === w.id ? { ...x, rect } : x)))
                }
                onClose={() => setWindows((ws) => ws.filter((x) => x.id !== w.id))}
                onMinimize={() =>
                  setWindows((ws) => ws.map((x) => (x.id === w.id ? { ...x, minimized: true } : x)))
                }
                onToggleMaximize={() =>
                  setWindows((ws) =>
                    ws.map((x) => (x.id === w.id ? { ...x, maximized: !x.maximized } : x))
                  )
                }
              >
                {renderApp(w)}
              </DesktopWindow>
            ))}
        </div>
      </div>

      {/* The dock: every app, always there, with a light under the ones that
          are open — the way a desktop tells you what is running without you
          having to go looking for the window. */}
      <div className="dock">
        <div className="dock-inner" ref={dockRef}>
          {DESKTOP_APPS.map((a) => {
            const win = windows.find((w) => w.app === a.id)
            return (
              <button
                key={a.id}
                className={`dock-app ${win ? 'open' : ''} ${win?.minimized ? 'hidden' : ''}`}
                title={win ? (win.minimized ? `${a.name} — minimised` : a.name) : `Open ${a.name}`}
                onClick={() => openApp(a.id)}
              >
                <span className="dock-glyph">{a.icon}</span>
                <span className="dock-name">{a.name}</span>
                <span className="dock-light" />
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
