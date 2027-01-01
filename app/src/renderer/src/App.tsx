import { reportSavedTabs } from './lib/chat-tabs'
import { useSidebarKey } from './lib/sidebar-key'
import { defaultChat } from './lib/default-chat'
import { isSidebarKeyEvent } from '../../shared/shortcuts'
import { isMac } from './lib/platform'
import { toggleSidebarState } from '../../shared/sidebar-toggle'
import { goBack, visited, type Visit } from '../../shared/visit-history'
import { applySavedFromMac } from './lib/saved-prompts'
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'

// Screens that are not the first thing on screen load when first asked for, not at start-up: the
// main bundle was 2 MB to parse before the window could show anything.
const TodayView = lazy(() =>
  import('./components/TodayView').then((m) => ({ default: m.TodayView }))
)
const ArchivedView = lazy(() =>
  import('./components/ArchivedView').then((m) => ({ default: m.ArchivedView }))
)
const RoutinesOverview = lazy(() =>
  import('./components/RoutinesOverview').then((m) => ({ default: m.RoutinesOverview }))
)
const AppsPage = lazy(() => import('./components/AppsPage').then((m) => ({ default: m.AppsPage })))
const Onboarding = lazy(() =>
  import('./components/Onboarding').then((m) => ({ default: m.Onboarding }))
)
import type { SettingsSection } from './components/Settings'
const Settings = lazy(() => import('./components/Settings').then((m) => ({ default: m.Settings })))
import { Sidebar } from './components/Sidebar'
import { WorkspaceSwitcher } from './components/WorkspaceSwitcher'
import { WorkspaceView, type WorkspaceTile } from './components/WorkspaceView'
import { SplitLayer } from './components/SplitLayer'
import { splitRects } from './lib/split'
import { HookConsent } from './components/HookConsent'
import { BulkDeleteLayer } from './components/BulkDelete'
import { PreviewToast } from './components/PreviewToast'
import { ContextMenu } from './components/ContextMenu'
import { openConductor } from './lib/open-conductor'
import { startPrewarm, forgetWarm } from './lib/prewarm'
import { projectsToKeep, MOUNT_KEEP_TICK_MS } from '../../shared/mount-keep'
import { busyKey } from './lib/use-live-store'
import { installLinkClicks } from './lib/link-clicks'
import { installKeyTips } from './lib/key-tip'
import './components/key-tip.css'
import { StartConductorModal } from './components/StartConductorModal'
import { ProjectLookSheet } from './components/ProjectLookSheet'
import { projectLookChanged } from './hooks/useProjectIcon'
import { PENDING_CONDUCTOR_KEY } from './lib/start-surface'
import { RemoveConductorLayer } from './components/RemoveConductor'
import { askRemoveConductor } from './lib/remove-conductor'
import { ShortcutSheet } from './components/ShortcutSheet'
import { OPEN_SEARCH, useAppShortcuts } from './lib/app-shortcuts'
import { UpdateBanner } from './components/UpdateBanner'
import { WhatsNew } from './components/WhatsNew'
import { markAllSeen } from './lib/whats-new'
import { IntroSplash } from './components/IntroSplash'
import { Tour } from './tour/Tour'
import { REPLAY_TOUR_EVENT } from './tour/tour-keys'
import { ComputerPanel } from './components/ComputerPanel'
import { StartScreen } from './components/StartScreen'
import { CommandPalette } from './components/CommandPalette'
import { NewAppSheet } from './components/NewAppSheet'
import { OwnTimeSheet } from './components/AppAgent'
import { MacAskSheet } from './components/AppMac'
import { ReceivedAppSheet, SendAppSheet } from './components/AppShareSheets'
import { startUserApps, useUserApps } from './lib/user-apps'
import './components/user-apps.css'
import { PromptLibraryHost } from './components/PromptLibrary'
import { BrowserLibraryHost } from './components/BrowserLibrary'
import { ArchiveToast } from './components/ArchiveToast'
import { MeetingPill } from './components/meetings/MeetingsView'
import { startMeetings } from './lib/meetings'
import { PdfModal } from './components/PdfModal'
import { setNewLoginSite } from './lib/new-login-site'
import { SECTIONS, type SettingsTarget } from './lib/settings-index'
import { keepErrorText } from '../../shared/keep-words'
import { sendFirst } from './lib/send-first'
import { useStore, spaceOnScreen, useOverlayLock, keepChatChanges, removeBranchFolder, SHOT_TTL_MS, ACCENTS, type Accent } from './state'

const SIDEBAR_MIN = 200
const SIDEBAR_MAX = 460
// Drag inside this and the gesture reads as "put it away" rather than "make it
// tiny" — a sidebar narrower than this can't show a project name anyway.
const SIDEBAR_COLLAPSE_AT = 150

/**
 * Drag handle on the sidebar's trailing edge. Long project and branch names get
 * truncated at the default width, so the width is user-set and persisted.
 * Dragging far enough left collapses it; double-click resets to the default.
 */
function SidebarResizer({ onCollapse }: { onCollapse: () => void }): React.JSX.Element {
  const apply = (px: number): void => {
    const w = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, px))
    document.documentElement.style.setProperty('--sidebar-width', `${w}px`)
    localStorage.setItem('cove.sidebarWidth', String(w))
  }

  useEffect(() => {
    const saved = Number(localStorage.getItem('cove.sidebarWidth'))
    if (saved) apply(saved)
  }, [])

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    e.preventDefault()
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
      document.documentElement.classList.remove('sidebar-resizing')
    }
    const move = (ev: PointerEvent): void => {
      if (ev.clientX < SIDEBAR_COLLAPSE_AT) {
        // End the drag first so the collapse animates instead of being pinned
        // by `sidebar-resizing`, which disables the transition.
        up()
        onCollapse()
        return
      }
      apply(ev.clientX)
    }
    document.body.style.cursor = 'col-resize'
    // The collapse animation must not apply to a live drag, or it lags the pointer.
    document.documentElement.classList.add('sidebar-resizing')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const reset = (): void => {
    document.documentElement.style.removeProperty('--sidebar-width')
    localStorage.removeItem('cove.sidebarWidth')
  }

  return (
    <div
      className="sidebar-resizer"
      onPointerDown={onPointerDown}
      onDoubleClick={reset}
      title="Drag to resize · double-click to reset"
    />
  )
}

/**
 * The sidebar laid over a narrow Conductor (App `sidebarPeek`): a page view is native and above
 * all HTML, so it holds the overlay lock; a click outside the sidebar, Esc, or opening a chat
 * from it puts it away.
 */
function SidebarPeekCloser({ onClose }: { onClose: () => void }): null {
  useOverlayLock(true)
  // The chat on screen in each project, by content: the store rebuilds this map (same entries) on
  // any refresh, and comparing the object closed the peek a moment after it opened.
  const active = useStore((s) => JSON.stringify(Object.entries(s.activeChatId).sort()))
  const first = useRef(active)
  useEffect(() => {
    if (active !== first.current) onClose()
  }, [active, onClose])
  useEffect(() => {
    const down = (e: PointerEvent): void => {
      const t = e.target as Element | null
      if (t?.closest('.sidebar, .sidebar-show')) return
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', down, true)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('pointerdown', down, true)
      window.removeEventListener('keydown', key)
    }
  }, [onClose])
  return null
}

/** The start surface's box with a project: a new chat in it, sent the words once it is up. */
async function startInProject(workspaceId: string, prompt: string): Promise<void> {
  const st = useStore.getState()
  st.setActive(workspaceId)
  await st.newChat(workspaceId)
  setTimeout(
    () =>
      window.dispatchEvent(
        new CustomEvent('cove:work-on', { detail: { workspaceId, text: prompt } })
      ),
    600
  )
}

function App(): React.JSX.Element {
  // The project a Conductor is being started for (the right-click menu's Start Conductor…).
  const [startConductorFor, setStartConductorFor] = useState<string | null>(null)
  // A project's Name and Icon sheet (its right-click / ⋯ menu, the Conductor's card and header menus).
  const [lookFor, setLookFor] = useState<string | null>(null)
  useEffect(() => {
    const open = (e: Event): void => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id
      if (id) setLookFor(id)
    }
    window.addEventListener('cove:project-look', open)
    // Changed anywhere (this sheet, an agent, the phone): every tile of it follows at once.
    const off = window.cove.onProjectLookChanged(({ workspaceId, path, icon }) =>
      projectLookChanged(workspaceId, path, icon)
    )
    return () => {
      window.removeEventListener('cove:project-look', open)
      off()
    }
  }, [])
  // Asked for elsewhere (the start surface, the sidebar's empty Conductor section, setting up).
  useEffect(() => {
    const on = (e: Event): void => {
      const id = (e as CustomEvent<{ workspaceId?: string }>).detail?.workspaceId
      if (id) setStartConductorFor(id)
    }
    window.addEventListener('cove:start-conductor', on)
    return () => window.removeEventListener('cove:start-conductor', on)
  }, [])
  const tree = useStore((s) => s.tree)
  const activeId = useStore((s) => s.activeWorkspaceId)
  const startHookListener = useStore((s) => s.startHookListener)
  const startBrowsingListener = useStore((s) => s.startBrowsingListener)
  const startRoutinesListener = useStore((s) => s.startRoutinesListener)
  const startGuardrailListener = useStore((s) => s.startGuardrailListener)
  const allWorkspaces = tree.flatMap((g) => g.workspaces)
  // Projects of the other workspaces: an opened one stays mounted (hidden) through a switch, so its
  // agents keep running and switching back shows it at once instead of rebuilding it.
  const parked = useStore((s) => s.parked)
  const [settingsInitialSection, setSettingsInitialSection] = useState<SettingsSection>('general')
  // Where the quick search sends Settings, open already or not: a fresh object each time.
  const [settingsTarget, setSettingsTarget] = useState<SettingsTarget | null>(null)
  const [connectionsOffered, setConnectionsOffered] = useState(
    () => localStorage.getItem('cove.connectionsOffered') === '1'
  )
  const [onboarded, setOnboarded] = useState(() => localStorage.getItem('cove.onboarded') === '1')
  // Screenshots macOS saves, collected once for the whole window: whichever
  // chat is on screen offers them (state.ts shots). Stale ones are swept here.
  useEffect(() => {
    const off = window.cove.onScreenshot?.((s) =>
      useStore.getState().addShot({ ...s, url: `data:${s.mediaType};base64,${s.data}` })
    )
    const sweep = window.setInterval(() => {
      const { shots, dropShots } = useStore.getState()
      const stale = shots.filter((p) => Date.now() - p.at >= SHOT_TTL_MS).map((p) => p.name)
      if (stale.length) dropShots(stale)
    }, 30_000)
    return () => {
      off?.()
      window.clearInterval(sweep)
    }
  }, [])
  // "How it works", shown again from Settings (it is part of setting up the first time).
  const [tourOpen, setTourOpen] = useState(false)
  useEffect(() => {
    const replay = (): void => setTourOpen(true)
    window.addEventListener(REPLAY_TOUR_EVENT, replay)
    return () => window.removeEventListener(REPLAY_TOUR_EVENT, replay)
  }, [])

  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem('cove.sidebarCollapsed') === '1'
  )
  // A Conductor in a window too narrow for its chat and agents folds the sidebar away for now
  // (ChatDesk sends `cove:conductor-room`; shared/conductor-split.ts `roomFit`). Not the person's
  // setting: it comes back by itself with the room. Showing it meanwhile lays it over the content
  // (`sidebarPeek`) rather than squeezing the chat again.
  const [roomFolds, setRoomFolds] = useState<Record<string, boolean>>({})
  const [sidebarPeek, setSidebarPeek] = useState(false)
  useEffect(() => {
    const on = (e: Event): void => {
      const { key, fold } = (e as CustomEvent<{ key: string; fold: boolean }>).detail
      setRoomFolds((m) => {
        if (!!m[key] === fold) return m
        const next = { ...m }
        if (fold) next[key] = true
        else delete next[key]
        return next
      })
    }
    window.addEventListener('cove:conductor-room', on)
    return () => window.removeEventListener('cove:conductor-room', on)
  }, [])
  const folded = Object.keys(roomFolds).length > 0
  const autoFold = !sidebarCollapsed && folded
  // The room fold is the app's doing, not the person's: it snaps (no width animation). Animating it
  // re-laid the chat out on every frame for 220 ms, so opening and closing Files took 2-3 times as
  // long as any other pane.
  const firstFold = useRef(true)
  useLayoutEffect(() => {
    if (firstFold.current) {
      firstFold.current = false
      return
    }
    const root = document.documentElement
    root.classList.add('sidebar-snap')
    const t = window.setTimeout(() => root.classList.remove('sidebar-snap'), 600)
    return () => window.clearTimeout(t)
  }, [folded])
  // Room came back everywhere: a sidebar laid over the content goes away with the fold. (Not on
  // any desk's "no fold": every Conductor desk reports its own, and one with room would wipe a
  // peek another one's narrow window still needs.)
  useEffect(() => {
    if (!folded) setSidebarPeek(false)
  }, [folded])
  const toggleSidebar = useCallback(() => {
    const next = toggleSidebarState({ collapsed: sidebarCollapsed, peek: sidebarPeek }, folded)
    if (next.collapsed !== sidebarCollapsed) {
      localStorage.setItem('cove.sidebarCollapsed', next.collapsed ? '1' : '0')
      setSidebarCollapsed(next.collapsed)
    }
    setSidebarPeek(next.peek)
  }, [sidebarCollapsed, sidebarPeek, folded])
  const collapseSidebar = useCallback(() => {
    localStorage.setItem('cove.sidebarCollapsed', '1')
    setSidebarCollapsed(true)
  }, [])

  const sidebarKey = useSidebarKey()
  // The sidebar key (⌃⌘S unless rebound; ⌘\ also works) from anywhere, plus the buttons in the sidebar footer and the titlebar.
  useEffect(() => {
    // The key is the View menu's Toggle Sidebar (main/menu.ts), which works whichever view has focus.
    window.addEventListener('cove:toggle-sidebar', toggleSidebar)
    return () => {
      window.removeEventListener('cove:toggle-sidebar', toggleSidebar)
    }
  }, [toggleSidebar])
  // ...but on a Mac the page hears a key before the menu does, and any handler that calls
  // preventDefault on it keeps it from the menu: the composer's ⌘S (Save for later) matched ⌃⌘S, so
  // the sidebar key did nothing while the message box had the keyboard. The sidebar key belongs to the
  // menu: stop it here, before React's handlers (document capture runs before the root's), without
  // preventDefault so the accelerator still fires. Settings' key recorder listens on window in the
  // capture phase, earlier still, so recording the same chord again keeps working.
  const sidebarKeyRef = useRef(sidebarKey.key)
  sidebarKeyRef.current = sidebarKey.key
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing) return
      if (isSidebarKeyEvent(e, sidebarKeyRef.current, isMac)) e.stopPropagation()
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [])

  // The agent's open_file tool asks the app to display a file in-app (viewer for
  // text/markdown, pane for PDFs/images) instead of the OS default.
  useEffect(() => {
    return window.cove.onOpenFile(({ workspaceId, path, chatId }) => {
      // Agent-originated: open in that project WITHOUT switching the user to it,
      // and on the chat that ASKED (chatId), not whichever chat is on screen when
      // this async reveal lands — otherwise a background chat's file opened over
      // the conversation you'd switched to.
      useStore.getState().openPath(workspaceId, path, false, chatId ?? undefined)
    })
  }, [])

  // The agent added a project (e.g. cloned a repo) — pull in the new tree and,
  // if it named one to activate, jump to it so it's ready to use.
  useEffect(() => {
    return window.cove.onProjectsChanged(async ({ activate }) => {
      await useStore.getState().refresh()
      if (activate) useStore.getState().setActive(activate)
      // The Pinned quick-list and Activity tab read a separately polled
      // snapshot (useAllChats), not this store — without this nudge a pin
      // toggled from a chat's own context menu wouldn't show there for up to
      // 5s, so unpinning from the pinned section itself looked like it failed.
      window.dispatchEvent(new CustomEvent('cove:workspace-idle'))
    })
  }, [])

  // A branch row's right-click menu. Works whether or not the branch still has
  // a chat, which is the point: an orphaned worktree could be seen but not acted
  // on. A conflict is offered to the agent, in a chat opened on that branch.
  useEffect(() => {
    return window.cove.onWorktreeMenuAction(
      async ({ action, projectPath, wtPath, branch, base }) => {
        const s = useStore.getState()
        const ws = s.tree.flatMap((g) => g.workspaces).find((w) => w.path === projectPath)
        if (action === 'delete') {
          const name = branch ?? wtPath
          await removeBranchFolder(
            projectPath,
            wtPath,
            name,
            `Delete "${name}" and everything on it?\n\nThis cannot be undone.`
          )
          return
        }
        const res = await window.cove.worktreeMerge(projectPath, wtPath, branch ?? 'Merge branch')
        if (res.ok) {
          window.dispatchEvent(new CustomEvent('cove:workspace-idle'))
          if (res.stays) window.alert(`"${branch ?? wtPath}" is merged.\n\n${res.stays}`)
          return
        }
        if (res.reason !== 'conflict' || !ws) {
          window.alert(keepErrorText(res.reason, res.detail, res))
          return
        }
        if (
          !window.confirm(
            `"${branch}" clashes with what is already on ${base ?? 'the branch it came from'}` +
              `${res.repo ? ` in ${res.repo}` : ''}.\n\n` +
              'Nothing has been changed. Shall the agent sort it out on that branch?'
          )
        )
          return
        await s.openBranch(ws.id, wtPath)
        s.sendToClaude(
          ws.id,
          `Merging this branch into ${base ?? 'its base branch'} failed on a conflict` +
            `${res.repo ? ` in ${res.repo}` : ''}. Please merge ` +
            'that branch into this one, resolve every conflict, check the project still builds, and ' +
            'commit. Tell me when it is ready to merge again.'
        )
      }
    )
  }, [])

  // Keep was confirmed in the native dialog: squash the chat's changes into the
  // branch it was cut from, then remove the chat (keepWorktreeChat does both).
  useEffect(() => {
    return window.cove.onChatMergeWorktree(async ({ chatId, workspaceId, told }) => {
      await keepChatChanges(workspaceId, chatId, told)
    })
  }, [])

  // Throw away was confirmed in the native dialog — delete without the unkept
  // guard asking again.
  useEffect(() => {
    return window.cove.onChatThrowAway(async ({ chatId, workspaceId, told }) => {
      const stays = await useStore.getState().removeChat(workspaceId, chatId, true, told)
      // Another chat came to work in its copy after the dialog said it would go.
      if (stays && !told) window.alert(`The chat is deleted. ${stays}`)
    })
  }, [])

  // Right-click actions on a project row (native menu built in main).
  useEffect(() => {
    return window.cove.onWorkspaceMenuAction(async ({ action, id }) => {
      const s = useStore.getState()
      // New Chat isolates itself on a repo now (a chat is a checkout) — the
      // separate new-worktree action and its alert are gone.
      if (action === 'new-chat') {
        s.setActive(id)
        await s.newChat(id)
      }
      // Takes it off the list; the folder and its files are untouched.
      // Conductor: show the project, then its Sessions tab (main has started or found the Main chat).
      if (action === 'open-sessions') void openConductor(id)
      if (action === 'start-conductor') setStartConductorFor(id)
      if (action === 'look') setLookFor(id)
      if (action === 'remove-conductor') askRemoveConductor(id)
      if (action === 'conductor-settings')
        window.dispatchEvent(
          new CustomEvent('cove:open-settings', { detail: { section: 'conductor' } })
        )
      if (action === 'remove') s.removeWorkspace(id)
      if (action === 'rename')
        window.dispatchEvent(new CustomEvent('cove:rename-project', { detail: { id } }))
    })
  }, [])

  // Keep every opened workspace mounted so switching tabs never restarts its
  // session — only the active one is shown; the rest run hidden in the background.
  const [opened, setOpened] = useState<string[]>([])
  if (activeId && !opened.includes(activeId)) {
    // Adjust state during render (the documented React pattern) when a new
    // workspace becomes active — it's re-rendered immediately.
    setOpened([...opened, activeId])
  }
  // When each opened project was last on screen (or warmed): old hidden ones are let go
  // (shared/mount-keep.ts), the recent ones stay for a quick switch back.
  const shownAtRef = useRef<Record<string, number>>({})
  useEffect(() => {
    if (activeId) shownAtRef.current[activeId] = Date.now()
  }, [activeId])
  useEffect(() => {
    // Shorter in a test run (e2e/revisit-theme-real.spec.ts sets these before reloading).
    const keepMs = Number(localStorage.getItem('cove.mountKeepMs')) || undefined
    const keepRecent = localStorage.getItem('cove.mountKeepRecent')
    const t = window.setInterval(() => {
      const st = useStore.getState()
      const active = st.activeWorkspaceId ?? undefined
      if (active) shownAtRef.current[active] = Date.now()
      const pinned = new Set<string>(st.split?.tiles.map((x) => x.ws) ?? [])
      const busy = new Set(busyKey(st).split(',').filter(Boolean))
      if (busy.size)
        for (const [ws, list] of Object.entries(st.chats))
          if (list?.some((c) => busy.has(c.id))) pinned.add(ws)
      setOpened((o) => {
        const keep = projectsToKeep(o, {
          active,
          pinned,
          shownAt: shownAtRef.current,
          now: Date.now(),
          keepMs,
          keepRecent: keepRecent === null ? undefined : Number(keepRecent)
        })
        if (keep.length === o.length) return o
        for (const id of o) if (!keep.includes(id)) forgetWarm(id)
        return keep
      })
    }, Math.min(MOUNT_KEEP_TICK_MS, keepMs ?? MOUNT_KEEP_TICK_MS))
    return () => window.clearInterval(t)
  }, [])
  // Projects the sidebar warms (lib/prewarm.ts): mounted hidden so a first click is a warm switch.
  useEffect(() => {
    const on = (e: Event): void => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id
      if (id) shownAtRef.current[id] = Date.now()
      if (id) setOpened((o) => (o.includes(id) ? o : [...o, id]))
    }
    window.addEventListener('cove:warm-workspace', on)
    const stop = startPrewarm()
    return () => {
      window.removeEventListener('cove:warm-workspace', on)
      stop()
    }
  }, [])
  // Every project with a window in the split is on screen too.
  const split = useStore((s) => s.split)
  const missing = split?.tiles
    .map((t) => t.ws)
    .filter((id, i, a) => !opened.includes(id) && a.indexOf(id) === i)
  if (missing && missing.length) setOpened([...opened, ...missing])
  // Conversations that belong to no project live in a workspace of their own
  // that is not in the project list. It is hosted like a project, so a loose
  // chat is mounted once whether it fills the page (Chats) or is a window of a
  // split.
  const [homeWs, setHomeWs] = useState<(typeof allWorkspaces)[number] | null>(null)
  useEffect(() => {
    let alive = true
    void window.cove.desktopChatHome?.().then((h) => {
      if (!alive || !h) return
      setHomeWs({
        id: h.workspaceId,
        groupId: '',
        name: 'Chats',
        path: h.cwd,
        position: 0,
        browserUrl: null,
        lastSessionId: null,
        kind: 'app'
      })
    })
    return () => {
      alive = false
    }
  }, [])
  const openedWorkspaces = opened
    .map((id) => allWorkspaces.find((w) => w.id === id) ?? parked.find((w) => w.id === id))
    .filter((w): w is (typeof allWorkspaces)[number] => Boolean(w))
  const chatsOpen0 = useStore((s) => s.overlay === 'chats')
  const homeInSplit = !!homeWs && !!split?.tiles.some((t) => t.ws === homeWs.id)
  const [homeEverOpened, setHomeEverOpened] = useState(false)
  if (!homeEverOpened && homeWs && (chatsOpen0 || homeInSplit)) setHomeEverOpened(true)
  if (homeWs && homeEverOpened) openedWorkspaces.push(homeWs)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  // Apps people made (Apps in the sidebar).
  const askingApp = useUserApps((s) => s.asking)
  const sendingApp = useUserApps((s) => s.send)
  const ownTimeApp = useUserApps((s) => s.ownTime)
  useEffect(() => startUserApps(), [])
  useEffect(() => startMeetings(), [])
  // A search icon anywhere opens what ⌘K opens.
  useEffect(() => {
    const open = (): void => setPaletteOpen(true)
    window.addEventListener(OPEN_SEARCH, open)
    return () => window.removeEventListener(OPEN_SEARCH, open)
  }, [])
  // Keyboard Shortcuts (⌘/, ?, Help menu): the cheat sheet.
  const [sheetOpen, setSheetOpen] = useState(false)
  useAppShortcuts({
    openPalette: () => setPaletteOpen(true),
    openShortcuts: () => setSheetOpen((v) => !v),
    startConductor: (id) => setStartConductorFor(id)
  })
  // One source of truth: the sidebar highlights whichever of these is showing.
  const overlay = useStore((s) => s.overlay)
  const setOverlay = useStore((s) => s.setOverlay)
  const computerOpen = overlay === 'computer'
  const chatsOpen = overlay === 'chats'
  // Once opened it stays in the tree; before that there is nothing to keep.
  const [computerEverOpened, setComputerEverOpened] = useState(false)
  if (computerOpen && !computerEverOpened) setComputerEverOpened(true)
  /** Any full-window section — all four cover the projects the same way. */
  const sectionOpen = overlay !== null
  // Settings is a full page too: like a section it must hide the workspace (and
  // with it the native browser panes, which paint above HTML and would otherwise
  // punch through the page).
  const contentCovered = sectionOpen || settingsOpen
  // Chats open with no chat in it (none yet, or the open one was closed): it drew nothing at all,
  // a blank white page. The start surface takes its place. Unknown until the list has loaded.
  const homeChats = useStore((s) => (homeWs ? s.chats[homeWs.id] : undefined))
  const homeActive = useStore((s) => (homeWs ? s.activeChatId[homeWs.id] : undefined))
  useEffect(() => {
    if (homeWs && chatsOpen && !homeChats) void useStore.getState().loadChats(homeWs.id)
  }, [homeWs, chatsOpen, homeChats])
  const chatsEmpty =
    chatsOpen && !settingsOpen && !!homeChats && !homeChats.some((c) => c.id === homeActive)

  // Split view: the windows share the content area below its top strip. Where
  // that is, measured, so each project's desks can be placed on it.
  const mainRef = useRef<HTMLElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const [canvas, setCanvas] = useState({ x: 0, y: 0, w: 0, h: 0 })
  const setSplitCanvas = useStore((s) => s.setSplitCanvas)
  const measure = useCallback((): void => {
    const main = mainRef.current
    const top = sentinelRef.current?.offsetTop ?? 0
    if (!main) return
    const next = { x: 0, y: top, w: main.clientWidth, h: Math.max(0, main.clientHeight - top) }
    setCanvas((c) =>
      c.x === next.x && c.y === next.y && c.w === next.w && c.h === next.h ? c : next
    )
    setSplitCanvas(next.w, next.h)
  }, [setSplitCanvas])
  useLayoutEffect(measure)
  useEffect(() => {
    const main = mainRef.current
    if (!main) return
    // The window resizing, and anything above the windows coming, going or
    // changing height (a notice, the setup banner) without this re-rendering.
    const ro = new ResizeObserver(measure)
    const watch = (): void => {
      ro.disconnect()
      ro.observe(main)
      for (let el = sentinelRef.current?.previousElementSibling; el; el = el.previousElementSibling)
        ro.observe(el)
      measure()
    }
    const mo = new MutationObserver(watch)
    mo.observe(main, { childList: true })
    watch()
    return () => {
      ro.disconnect()
      mo.disconnect()
    }
  }, [measure])
  const splitOn = !!split && !contentCovered
  // Native pages and simulators sit above the HTML and follow it by measuring;
  // while windows glide to new places (0.2s) tell them every frame.
  const layoutKey = split
    ? `${split.tiles.map((t) => t.chat).join()}|${split.orient}|${split.fr?.join() ?? ''}|${split.zoom}|${split.focus}`
    : 'single'
  useEffect(() => {
    let raf = 0
    const until = performance.now() + 320
    const tick = (): void => {
      window.dispatchEvent(new CustomEvent('cove:layout-moved'))
      if (performance.now() < until) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [layoutKey, splitOn, canvas.w, canvas.h])
  const tilesByWs = useMemo(() => {
    const out = new Map<string, WorkspaceTile[]>()
    if (!split) return out
    const rects = splitRects(split, canvas.w, canvas.h)
    split.tiles.forEach((t, i) => {
      const r = rects[i]
      if (!r) return
      const list = out.get(t.ws) ?? []
      list.push({
        chatId: t.chat,
        index: i,
        count: split.tiles.length,
        rect: r,
        focused: i === split.focus,
        zoomed: split.zoom === i,
        orient: split.orient
      })
      out.set(t.ws, list)
    })
    return out
  }, [split, canvas.w, canvas.h])
  useEffect(() => {
    // One value, so opening either inherently closes the other. Settings is
    // its own state and covers them both, so going to one leaves it too:
    // clicking a chat in the sidebar's Chats list with Settings open used to
    // open the chat behind Settings, and nothing appeared to happen.
    const show = (o: 'today' | 'computer' | 'chats' | 'routines' | 'archived'): void => {
      setOverlay(o)
      setSettingsOpen(false)
    }
    const openComputer = (): void => show('computer')
    const openToday = (): void => show('today')
    const openChats = (): void => show('chats')
    // A conversation that belongs to no project: straight into Chats with a
    // fresh one open, rather than open Chats, then find its + New chat.
    const newChatInChats = async (incognito = false, prompt?: string): Promise<void> => {
      // The workspace it was asked for in, read before anything is waited for: a switch in that
      // moment must not take the chat along ("it create a new chat in another workspace").
      const space = spaceOnScreen()
      const home = await window.cove.desktopChatHome?.()
      if (!home) return
      // Switched away already: the chat is made where it was asked for, this page stays as it is.
      if (spaceOnScreen() === space) show('chats')
      const chatId = await useStore.getState().newChat(home.workspaceId, { incognito, space })
      // A starter from the start screen: it goes to this chat, also when the person has moved on.
      if (prompt) sendFirst(chatId, prompt)
    }
    const onNewChat = (e: Event): void => {
      const d = (e as CustomEvent<{ incognito?: boolean; prompt?: string } | undefined>).detail
      void newChatInChats(d?.incognito, d?.prompt)
    }
    window.addEventListener('cove:new-chat', onNewChat)
    // "Open in Superagent" on the dot: straight to that conversation, whether
    // it is a project's or one of the Computer's own.
    const goTo = async ({
      workspaceId,
      chatId
    }: {
      workspaceId: string
      chatId: string
    }): Promise<void> => {
      const home = await window.cove.desktopChatHome?.()
      const s = useStore.getState()
      await s.refresh()
      // main may have just switched workspace for this request (open-request.ts)
      await s.refreshChats()
      if (home && home.workspaceId === workspaceId) show('chats')
      else {
        setOverlay(null)
        setSettingsOpen(false)
        s.setActive(workspaceId)
      }
      // No chat named: the agent was asked for the project, not a conversation.
      if (chatId) useStore.getState().selectChat(workspaceId, chatId)
    }
    const offDotOpen = window.cove.onDotOpenChat?.((p) => {
      window.cove.openDelivered?.()
      void goTo(p)
    })
    // Asked for while there was no window (it had been closed; the dot and the
    // agents go on without it): this one was opened to show it.
    void window.cove.pendingOpen?.().then((p) => {
      if (p) void goTo(p)
    })
    // Where the user has been, so "go back" (app_go_back) has somewhere to go.
    let history: Visit[] = []
    let goingBack = false
    const place = (): Visit => {
      const s = useStore.getState()
      const workspaceId = s.activeWorkspaceId ?? ''
      return { workspaceId, chatId: s.activeChatId[workspaceId] ?? '' }
    }
    history = visited(history, place())
    const offVisits = useStore.subscribe(() => {
      if (!goingBack) history = visited(history, place())
    })
    const offBack = window.cove.onAppGoBack?.(() => {
      const back = goBack(history)
      if (!back) return
      goingBack = true
      history = back.history
      setSettingsOpen(false)
      useStore.getState().setActive(back.to.workspaceId)
      if (back.to.chatId) useStore.getState().selectChat(back.to.workspaceId, back.to.chatId)
      goingBack = false
    })
    // Asked for by an agent, by name (app_open_view).
    // Asked for by an agent (app_set_setting theme): the store's own setTheme, as Settings does.
    const offTheme = window.cove.onAppSetTheme?.(({ theme }) => useStore.getState().setTheme(theme))
    const offAccent = window.cove.onAppSetAccent?.(({ accent }) => {
      if ((ACCENTS as readonly string[]).includes(accent)) useStore.getState().setAccent(accent as Accent)
    })
    // Only these preferences, as Settings writes them (localStorage mirrors to kv).
    const offPref = window.cove.onAppSetPref?.(({ key, value }) => {
      if (key === 'cove.linkTarget' && (value === 'pane' || value === 'system'))
        localStorage.setItem(key, value)
      if (key === 'cove.cliAutoUpdate' && (value === '0' || value === '1'))
        localStorage.setItem(key, value)
    })
    const offSplit = window.cove.onAppSplit?.(({ workspaceId, chatId }) =>
      useStore.getState().openBeside(workspaceId, chatId)
    )
    const offView = window.cove.onAppOpenView?.(({ view, section }) => {
      if (view === 'settings') {
        // A page of Settings: the same path as the app's own links to one (cove:open-settings).
        if (section)
          window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section } }))
        else setSettingsOpen(true)
      } else if (
        view === 'computer' ||
        view === 'chats' ||
        view === 'today' ||
        view === 'routines' ||
        view === 'archived'
      )
        show(view)
      else {
        // A pane of the project on screen: its own view opens it.
        setOverlay(null)
        setSettingsOpen(false)
        window.dispatchEvent(new CustomEvent('cove:app-pane', { detail: { pane: view } }))
      }
    })
    // These live on the desktop now. Show it, then let it raise the window —
    // after a tick, so a freshly mounted desktop is listening by then.
    // The Dashboard was an app on the Computer's desk, which the sidebar no
    // longer opens; its statistics live in Settings › Statistics now.
    const open = (): void => {
      setSettingsInitialSection('statistics')
      setSettingsOpen(true)
    }
    // Skills live in Settings.
    const openSkills = (): void => {
      setSettingsInitialSection('skills')
      setSettingsOpen(true)
    }
    // All routines of all projects on one page (the per-project panel stays
    // reachable from the project's Computer).
    const openRoutines = (): void => show('routines')
    const openArchived = (): void => show('archived')
    // Picking anything in the sidebar leaves every full-window surface — the
    // dashboard/computer overlays AND the Settings page (which is its own state,
    // so it wasn't closing before: you'd click a project and Settings stayed up).
    const close = (): void => {
      setOverlay(null)
      setSettingsOpen(false)
    }
    window.addEventListener('cove:open-dashboard', open)
    window.addEventListener('cove:open-computer', openComputer)
    window.addEventListener('cove:open-today', openToday)
    window.addEventListener('cove:open-chats', openChats)
    window.addEventListener('cove:open-skills', openSkills)
    window.addEventListener('cove:open-routines', openRoutines)
    window.addEventListener('cove:open-archived', openArchived)
    window.addEventListener('cove:close-dashboard', close)
    return () => {
      window.removeEventListener('cove:open-skills', openSkills)
      window.removeEventListener('cove:open-routines', openRoutines)
      window.removeEventListener('cove:open-archived', openArchived)
      window.removeEventListener('cove:open-dashboard', open)
      window.removeEventListener('cove:open-computer', openComputer)
      window.removeEventListener('cove:open-today', openToday)
      window.removeEventListener('cove:open-chats', openChats)
      window.removeEventListener('cove:new-chat', onNewChat)
      offDotOpen?.()
      offView?.()
      offTheme?.()
      offAccent?.()
      offPref?.()
      offSplit?.()
      offVisits()
      offBack?.()
      window.removeEventListener('cove:close-dashboard', close)
    }
  }, [])

  // The chat menu's "Mark as unread" / "Mark as read".
  useEffect(() => {
    return window.cove.onChatMoveRequest?.(({ chatId, workspaceId }) => {
      void useStore.getState().moveChatOut(chatId, workspaceId, true)
    })
  }, [])
  // Moved to another workspace from the chat menu: it left this one's list, so the list is read
  // again and a window that had it open falls back to another chat.
  useEffect(() => {
    return window.cove.onChatLeftWorkspace?.(async ({ chatId, workspaceId }) => {
      await useStore.getState().loadChats(workspaceId)
      useStore.setState((s) => {
        if (s.activeChatId[workspaceId] !== chatId) return s
        const rest = (s.chats[workspaceId] ?? []).filter((c) => c.id !== chatId)
        return { activeChatId: { ...s.activeChatId, [workspaceId]: defaultChat(rest) ?? '' } }
      })
    })
  }, [])
  // Archived (menu, ⋯, ⌘K, the phone): the lists reload (projects:changed), and a project showing
  // that chat moves on to its next one, as Mail does, unless the Archived view opened it.
  useEffect(() => {
    return window.cove.onChatArchived?.(({ chatIds, archived }) => {
      if (!archived) return
      const gone = new Set(chatIds)
      useStore.setState((s) => {
        const chats = { ...s.chats }
        const active = { ...s.activeChatId }
        let moved = false
        for (const [ws, list] of Object.entries(s.chats)) {
          if (!list.some((c) => gone.has(c.id))) continue
          chats[ws] = list.map((c) => (gone.has(c.id) ? { ...c, archivedAt: Date.now() } : c))
          if (gone.has(active[ws] ?? '')) {
            active[ws] = defaultChat(chats[ws]) ?? ''
            moved = true
          }
        }
        return moved ? { chats, activeChatId: active } : { chats }
      })
    })
  }, [])
  useEffect(() => {
    return window.cove.onChatOpenBeside?.(({ chatId, workspaceId }) => {
      useStore.getState().openBeside(workspaceId, chatId)
    })
  }, [])
  useEffect(() => {
    return window.cove.onChatMark(({ chatId, unread }) => {
      const s = useStore.getState()
      if (unread) s.flagUnread(chatId)
      else s.markRead(chatId)
    })
  }, [])

  // Chat row context-menu actions, confirmed in main where the native menu lives.
  useEffect(() => {
    const offClear = window.cove.onChatCleared(({ chatId, workspaceId }) => {
      // Main does the wiping, because a conversation is stored twice and only
      // main can reach both: the blob this window reads AND the event log the
      // phone replays from. Emptying the blob alone left the transcript to come
      // back the moment a phone subscribed, and left the 4,000 rows that were
      // actually taking the space untouched.
      window.cove.chatClear(chatId)
      window.dispatchEvent(
        new CustomEvent('cove:chat-cleared', { detail: { chatId, workspaceId } })
      )
    })
    const offDelete = window.cove.onChatDeleteRequest(({ chatId, workspaceId }) => {
      void useStore.getState().removeChat(workspaceId, chatId)
    })
    return () => {
      offClear()
      offDelete()
    }
  }, [])
  const addGroup = useStore((s) => s.addGroup)
  const addWorkspace = useStore((s) => s.addWorkspace)

  const applyTheme = useStore((s) => s.applyTheme)

  useEffect(() => {
    startHookListener()
    startGuardrailListener()
    startBrowsingListener()
    reportSavedTabs()
    startRoutinesListener()
    // Dev-server chips: keep the ones still listening, drop the rest. On a
    // timer, not just at startup — a server that dies mid-session used to keep
    // a green chip that opened onto a connection-refused page.
    useStore.getState().verifyPorts()
    const portTimer = window.setInterval(() => void useStore.getState().verifyPorts(), 20000)
    const onFocusCheckPorts = (): void => void useStore.getState().verifyPorts()
    window.addEventListener('focus', onFocusCheckPorts)
    applyTheme()
    // Re-apply when the OS light/dark preference changes (matters for "System").
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = (): void => applyTheme()
    mq.addEventListener('change', onChange)
    // Web links open in the Superagent browser pane beside the chat (⌘-click: the Mac's browser).
    const offLinks = installLinkClicks()
    // The message box's buttons show their name and key on hover.
    const offKeyTips = installKeyTips()
    return () => {
      offLinks()
      offKeyTips()
      mq.removeEventListener('change', onChange)
      window.clearInterval(portTimer)
      window.removeEventListener('focus', onFocusCheckPorts)
    }
  }, [
    startHookListener,
    startGuardrailListener,
    startBrowsingListener,
    startRoutinesListener,
    applyTheme
  ])

  useEffect(() => {
    // `detail.section` opens it at that section (the Conductor's Mac status links to Advanced,
    // anything that opened the old Dashboard to Statistics). The quick search adds `find`: the
    // search box cleared and, with `setting`, that row scrolled to and marked.
    const openSettings = (e: Event): void => {
      const detail = (e as CustomEvent<Partial<SettingsTarget> & { find?: boolean } | null>).detail
      const section = SECTIONS.find((s) => s.id === detail?.section)?.id
      if (section) {
        setSettingsInitialSection(section)
        if (detail?.find) setSettingsTarget({ section, setting: detail.setting })
      }
      setSettingsOpen(true)
    }
    window.addEventListener('cove:open-settings', openSettings)
    // "Add login…" / "Manage" at a sign-in field in the browser (main/login-hand.ts).
    const off = window.cove.onLoginsOpenSettings?.(({ site }) => {
      setNewLoginSite(site ?? null)
      setSettingsInitialSection('logins')
      setSettingsOpen(true)
    })
    return () => {
      off?.()
      window.removeEventListener('cove:open-settings', openSettings)
    }
  }, [])

  // A file dropped anywhere but the chat's drop zone would otherwise navigate the
  // shell to that file. Swallow those drags so only the chat handles files.
  useEffect(() => {
    const prevent = (e: DragEvent): void => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    window.addEventListener('dragover', prevent)
    window.addEventListener('drop', prevent)
    return () => {
      window.removeEventListener('dragover', prevent)
      window.removeEventListener('drop', prevent)
    }
  }, [])

  useEffect(() => {
    return window.cove.onMenu((action) => {
      if (action === 'settings') setSettingsOpen(true)
      else if (action === 'settings:dot') {
        // The menu bar's "Let Superagent Control use this Mac" / Settings…: open the Dot group.
        sessionStorage.setItem('cove.settingsScrollTo', 'dot')
        setSettingsOpen(true)
        window.dispatchEvent(new CustomEvent('cove:settings-scroll', { detail: 'dot' }))
      } else if (action === 'command-palette') setPaletteOpen((v) => !v)
      else if (action === 'toggle-sidebar')
        window.dispatchEvent(new CustomEvent('cove:toggle-sidebar'))
      else if (action === 'new-group') addGroup()
      else if (action === 'new-chat') window.dispatchEvent(new CustomEvent('cove:new-chat'))
      else if (action === 'new-incognito-chat')
        window.dispatchEvent(new CustomEvent('cove:new-chat', { detail: { incognito: true } }))
      else if (action === 'new-project') {
        const firstGroup = useStore.getState().tree[0]
        if (firstGroup) addWorkspace(firstGroup.id)
      } else if (action === 'close-tab') {
        // Cmd+W. Closes the active browser tab — that's what it means in a
        // browser. On anything else it does nothing: it must never close the
        // window (which is what the old `close` role did, losing the whole app).
        const s = useStore.getState()
        const id = s.activeWorkspaceId
        const ws = id ? s.tree.flatMap((g) => g.workspaces).find((w) => w.id === id) : undefined
        // In a split, ⌘W takes the focused window off screen (its chat keeps running).
        if (s.split) s.closeTile(s.split.focus)
        else if (ws?.kind === 'browser') void s.removeWorkspace(ws.id)
      } else if (action === 'browser-first') {
        const st = useStore.getState()
        st.setBrowserFirst(!st.browserFirst)
      } else {
        // skills / routines / toggle-preview are workspace-scoped; forward via window event
        window.dispatchEvent(new CustomEvent(`cove:menu-${action}`))
      }
    })
  }, [addGroup, addWorkspace])

  // Save for later, changed on a phone: the composer and ⌘K show it at once.
  useEffect(
    () =>
      window.cove.onSavedPromptsChanged?.(({ chatId, json }) => applySavedFromMac(chatId, json)),
    []
  )

  // Browser first: what the floating chat asks for (main/float-chat.ts), and
  // ⌘J pressed while there is none on screen, which turns it on.
  useEffect(() => {
    const offAction = window.cove.onFloatAction((a) => {
      if (a.type === 'send')
        window.dispatchEvent(
          new CustomEvent('cove:float-send', { detail: { chatId: a.chatId, text: a.text } })
        )
      else if (a.type === 'side') useStore.getState().setBrowserFirst(false)
      else if (a.type === 'inset')
        window.dispatchEvent(new CustomEvent('cove:float-inset', { detail: a.px }))
    })
    const offCmd = window.cove.onMenuFloatCommand(() => useStore.getState().setBrowserFirst(true))
    return () => {
      offAction()
      offCmd()
    }
  }, [])

  const intro = tourOpen && <Tour onDone={() => setTourOpen(false)} />

  if (!onboarded) {
    return (
      <>
        {intro}
        <IntroSplash />
        <Suspense fallback={null}>
          <Onboarding
            onDone={() => {
              // Apple Mail is not a setup step: the app offers it in place, in a
              // dismissible line over the first screen (connections-offer).
              localStorage.setItem('cove.onboarded', '1')
              // Everything there is today is not "new" to someone who just set it up.
              markAllSeen(localStorage)
              setOnboarded(true)
              // "Start a Conductor for …" in setting up: its sheet, now the app is on screen.
              const pending = localStorage.getItem(PENDING_CONDUCTOR_KEY)
              if (pending) {
                localStorage.removeItem(PENDING_CONDUCTOR_KEY)
                setStartConductorFor(pending)
              }
            }}
          />
        </Suspense>
      </>
    )
  }

  return (
    <div
      className={`app${sidebarCollapsed || autoFold ? ' sidebar-collapsed' : ''}${autoFold ? ' sidebar-auto' : ''}${autoFold && sidebarPeek ? ' sidebar-peek' : ''}${splitOn ? ' split-on' : ''}`}
    >
      {autoFold && sidebarPeek && <SidebarPeekCloser onClose={() => setSidebarPeek(false)} />}
      {/* Kept mounted while collapsed so the width can animate (and so the tree
          doesn't rebuild its expansion state on every toggle). */}
      <Sidebar pagesCovered={settingsOpen} />
      <SidebarResizer onCollapse={collapseSidebar} />
      {/* The Computer's own menubar is its top chrome and takes the drag
          region with it, so the 8px title strip would read as a gap above it. */}
      <main
        ref={mainRef}
        className={`content ${computerOpen ? 'computer' : ''}${splitOn ? ' split' : ''}`}
      >
        {!connectionsOffered && (
          <div className="connections-offer">
            <span>
              <strong>Connect Apple Mail</strong> · Let your agent help with messages and drafts.
            </span>
            <button
              onClick={() => {
                setSettingsInitialSection('connections')
                setSettingsOpen(true)
                localStorage.setItem('cove.connectionsOffered', '1')
                setConnectionsOffered(true)
              }}
            >
              Open Settings → Connections
            </button>
            <button
              aria-label="Skip Apple Mail connection"
              onClick={() => {
                localStorage.setItem('cove.connectionsOffered', '1')
                setConnectionsOffered(true)
              }}
            >
              Not now
            </button>
          </div>
        )}
        {/* When the sidebar is hidden this strip grows to clear the traffic
            lights, which would otherwise sit on top of the content. */}
        <div className="content-titlebar">
          {(sidebarCollapsed || autoFold) && (
            <button
              className="sidebar-show"
              onClick={toggleSidebar}
              title={`Show sidebar (${sidebarKey.label})`}
            >
              ⇥
            </button>
          )}
          {/* Which workspace this is, and the way to another, without the sidebar. */}
          {(sidebarCollapsed || autoFold) && <WorkspaceSwitcher compact />}
        </div>
        <HookConsent />
        {/* Where the windows of a split start: just below whatever sits above them. */}
        <div ref={sentinelRef} className="split-sentinel" />
        {/* Nothing on screen (no project yet, or none open): the start surface. The opened
            projects stay mounted beside it, hidden, so their agents keep running. */}
        {!splitOn &&
          (chatsEmpty || (!contentCovered && !openedWorkspaces.some((w) => w.id === activeId))) && (
            <StartScreen
              // In Chats it starts a chat there; anywhere else it uses the last project, if any.
              inChats={chatsEmpty}
              onChat={(prompt, projectId) => {
                if (projectId) {
                  void startInProject(projectId, prompt)
                  return
                }
                window.dispatchEvent(new CustomEvent('cove:new-chat', { detail: { prompt } }))
              }}
            />
          )}
        {openedWorkspaces.map((ws) => {
          // Split view: every project with a window in it is on screen, its
          // desks placed on the shared canvas. Same element either way, so a
          // project (and its chats' agents) never remounts entering or leaving it.
          const tiles = splitOn ? (tilesByWs.get(ws.id) ?? []) : undefined
          const isHome = ws.id === homeWs?.id
          const shown = splitOn
            ? tiles!.length > 0
            : isHome
              ? chatsOpen && !settingsOpen && !chatsEmpty
              : ws.id === activeId && !contentCovered
          return (
            <div
              key={ws.id}
              data-ws={ws.id}
              className={`workspace-host${splitOn ? ' in-split' : ''}${isHome ? ' chats-host' : ''}`}
              style={
                splitOn
                  ? {
                      display: shown ? 'block' : 'none',
                      left: canvas.x,
                      top: canvas.y,
                      width: canvas.w,
                      height: canvas.h
                    }
                  : { display: shown ? 'flex' : 'none' }
              }
            >
              {/* visible also detaches the native browser view — it would
                    composite above the dashboard otherwise. */}
              <WorkspaceView ws={ws} visible={shown} tiles={tiles} plain={isHome} />
            </div>
          )
        })}
        {/* Over a loose chat in Chats too: ⌘-click already opened beside it, but a drag found no
            drop target there, so a project carried out of the sidebar did nothing. */}
        {(!contentCovered || (chatsOpen && !settingsOpen && !chatsEmpty)) && (
          <SplitLayer canvas={canvas} />
        )}
        {/* Mounted from the first time it is opened and hidden thereafter, the
            same as a workspace: unmounting it stopped the desktop chat's agent
            and tore down its browser tabs, so stepping out of the Computer for
            a moment threw away whatever was running in it. */}
        {computerEverOpened && (
          <div
            className="computer-host"
            style={{ display: computerOpen && !settingsOpen ? 'flex' : 'none' }}
          >
            <ComputerPanel
              visible={computerOpen && !settingsOpen}
              onClose={() => setOverlay(null)}
            />
          </div>
        )}
        {/* Today: the day on one screen (calendar, to-dos, agents). */}
        {overlay === 'today' && !settingsOpen && (
          <div className="today-host">
            <Suspense fallback={null}>
              <TodayView visible />
            </Suspense>
          </div>
        )}
        {/* Archived chats: kept whole, out of the lists, opened or brought back from here. */}
        {overlay === 'archived' && !settingsOpen && (
          <div className="today-host">
            <Suspense fallback={null}>
              <ArchivedView visible />
            </Suspense>
          </div>
        )}
        {/* Apps: ours to add, and your own. */}
        {overlay === 'apps' && !settingsOpen && (
          <div className="today-host">
            <Suspense fallback={null}>
              <AppsPage />
            </Suspense>
          </div>
        )}
        {/* Routines: every project's scheduled runs on one page. */}
        {overlay === 'routines' && !settingsOpen && (
          <div className="today-host">
            <Suspense fallback={null}>
              <RoutinesOverview visible />
            </Suspense>
          </div>
        )}
        {/* A full page (not a modal): covers the content area, above the hosts,
            with the native panes already detached via contentCovered. */}
        {/* Chats, plain: the Computer's conversations without the desktop. They
            are hosted with the projects above (homeWs), so they can also be
            windows of a split. */}
        {settingsOpen && (
          <Suspense fallback={null}>
            <Settings
              initialSection={settingsInitialSection}
              target={settingsTarget}
              onClose={() => {
                setSettingsOpen(false)
                setSettingsInitialSection('general')
              }}
            />
          </Suspense>
        )}
      </main>
      <PreviewToast />
      <BulkDeleteLayer />
      <RemoveConductorLayer />
      <UpdateBanner />
      <WhatsNew hidden={tourOpen || settingsOpen} />
      <ContextMenu />
      {lookFor && <ProjectLookSheet workspaceId={lookFor} onClose={() => setLookFor(null)} />}
      {startConductorFor && (
        <StartConductorModal
          workspaceId={startConductorFor}
          onClose={() => setStartConductorFor(null)}
        />
      )}
      <IntroSplash />
      {intro}
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      {askingApp && <NewAppSheet />}
      {ownTimeApp && <OwnTimeSheet key={ownTimeApp} id={ownTimeApp} />}
      {sendingApp && <SendAppSheet key={sendingApp} id={sendingApp} />}
      <ReceivedAppSheet />
      <MacAskSheet />
      <PromptLibraryHost
        onOpen={() => setPaletteOpen(false)}
        onInsert={() => setSettingsOpen(false)}
      />
      <BrowserLibraryHost
        onOpen={() => setPaletteOpen(false)}
        onGo={() => setSettingsOpen(false)}
      />
      <ArchiveToast />
      <MeetingPill />
      <PdfModal />
      {sheetOpen && <ShortcutSheet onClose={() => setSheetOpen(false)} />}
    </div>
  )
}

export default App
