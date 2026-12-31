import { orderedApps } from '../../../shared/strip-apps'
import { useStripApps, setAppAdded, moveStripApp } from '../lib/strip-apps'
import { StripReorder, type StripItem } from './StripReorder'
import { BuiltinAppIcon } from './BuiltinAppIcon'
import { buildsShown, type BuildsPage } from '../../../shared/builds'
import { AppTile } from './AppTile'
import { AppActions, AppBar, AppPane } from './AppPane'
import { AppAgentStrip } from './AppAgent'
import { MeetingsView } from './meetings/MeetingsView'
import { isMeetingsApp } from '../../../shared/meetings'
import { appFills as onFirstScreen, appOfChat, useUserApps, showApps, changeApp } from '../lib/user-apps'
import { cmdKey, ctrlKey } from '../lib/platform'
import { ArchivedChip } from './ArchivedChip'
import { AutoAllowChip } from './AutoAllow'
import {
  Activity,
  memo,
  useRef,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo
} from 'react'
import { useStore } from '../state'
import { EasyChat } from './EasyChat'
import { StartAsk } from './StartScreen'
import { BrowserTabs } from './BrowserTabs'
import { ExternalBrowserPane } from './ExternalBrowserPane'
import { useChatBrowser } from '../hooks/useChatBrowser'
import { SimulatorPane } from './SimulatorPane'
import { SimulatorFloat } from './SimulatorFloat'
import { dismissSimFloat } from '../lib/sim-float'
import { BoardPanel } from './BoardPanel'
import { AGENTS_HIDDEN } from '../lib/app-shortcuts'
import { ConductorCompactColumn } from './ConductorCompactColumn'
import { FileTree } from './FileTree'
import { ConductorPanel } from './ConductorPanel'
import { ConductorSplitHandle } from './ConductorSplitHandle'
import {
  AGENTS_FLOOR,
  AGENTS_MIN,
  CHAT_MIN,
  CHAT_WIDTH_KEY,
  VIEW_MIN,
  agentsSlim,
  compactSlim,
  readChatWidth,
  openPaneMin,
  roomFit,
  toolRoomFit,
  TOOL_MIN,
  roomNeed,
  type RoomFit
} from '../../../shared/conductor-split'
import { FileViewer } from './FileViewer'
import { TerminalPane } from './TerminalPane'
import { RoutineRunView } from './RoutineRunView'
import { BranchMenu } from './BranchMenu'
import type { Workspace, Routine } from '../../../preload'
import { onGripPointerDown } from '../lib/split-drag'
import { ProjectIcon, ProjectTile } from './ProjectIcon'
import { useProjectIcon } from '../hooks/useProjectIcon'
import './dock-big.css'
import {
  chatBasis,
  DIVIDER_W,
  paneBasis,
  settleTabs,
  shareAt,
  TAB_STRIP_W,
  type DeskTab,
  type DeskTabsOpen,
  boardViewOf,
  type BoardView
} from '../lib/desk-tabs'
import { showLocalMenu, type LocalItem } from '../lib/local-menu'
import { agentOf, doneByAgent, runsItself } from '../../../shared/app-catalog'

const BOARD_VIEWS: readonly BoardView[] = ['todo', 'contacts', 'builds']
const boardName = (v: BoardView): string =>
  v === 'contacts' ? 'Contacts' : v === 'builds' ? 'Builds' : 'Todo'
const DESK_TABS: readonly DeskTab[] = ['files', 'board', 'term', 'browser']
/** The pane a conversation has open beside its tab (⌥-click, "Open beside"), if any. */
function readBeside(key: string): DeskTab | null {
  const v = localStorage.getItem(`deskBeside:${key}`)
  return (DESK_TABS as readonly string[]).includes(v ?? '') ? (v as DeskTab) : null
}

const EXTERNAL_NAMES: Record<string, string> = { brave: 'Brave', chrome: 'Chrome', edge: 'Edge' }

const EMPTY_ROUTINES: Routine[] = []
const EMPTY_PORTS: number[] = []

/** Bare hostname (no www.) for a browser project's header title. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** Where a desk sits when several conversations share the window (split view). */
export interface DeskTile {
  index: number
  count: number
  rect: { x: number; y: number; w: number; h: number }
  focused: boolean
  zoomed: boolean
  orient: 'row' | 'col'
}

/**
 * One conversation's desk: its toolbar, its chat, and the panes beside it (the
 * page, a file, the simulator, the board). The project view keeps one of these
 * per mounted conversation in a stable keyed list, so a chat — and the agent
 * living inside its <EasyChat> — is never remounted when it moves on screen,
 * off screen, or between the windows of a split.
 *
 * `visible`: on screen. `focused`: the one keys and menu actions go to (the
 * focused window of a split; the only one otherwise). `hidden`: mounted but not
 * shown — a busy or recent conversation keeping its agent alive.
 */
/** Each project's Main chat, as last answered: a desk that mounts draws the Conductor view at once. */
const mainIds = new Map<string, string | null>()

/**
 * Memoized: WorkspaceView renders again on every frame an opened agent's slot moves (the dock's
 * rect), and every mounted desk with it, each with its whole chat; only the one whose props
 * changed needs to.
 */
export const ChatDesk = memo(function ChatDesk({
  ws,
  chatId,
  visible = true,
  focused = visible,
  hidden = false,
  tile,
  plain = false,
  dock
}: {
  ws: Workspace
  chatId?: string
  visible?: boolean
  focused?: boolean
  hidden?: boolean
  tile?: DeskTile
  /** A conversation that belongs to no project (Chats): no project toolbar when it fills the page. */
  plain?: boolean
  /**
   * An agent opened inside the Conductor: only its chat, placed over the Conductor panel's slot
   * (no toolbar, no panes; its page or simulator stay with its own full view).
   */
  dock?: { rect: { x: number; y: number; w: number; h: number } }
}): React.JSX.Element {
  // Which surface is open is remembered per CONVERSATION, so two chats in one
  // project can have different setups (one on a webpage, another on nothing).
  // `deskKey` is the workspace's active chat, falling back to the workspace id
  // before a chat is selected. The native browser view + its login session stay
  // keyed by ws.id, so switching chats swaps what's shown, not who you're as.
  const activeChatId = chatId
  // The Conductor's Main chat shows as the Conductor view (the mockup): Main on the left, its
  // sessions on the right, instead of a chat with a side panel.
  const [conductorMainId, setConductorMainId] = useState<string | null>(
    () => mainIds.get(ws.id) ?? null
  )
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.cove
        .conductorMainId(ws.id)
        .then((id) => {
          mainIds.set(ws.id, id)
          if (alive) setConductorMainId(id)
        })
        .catch(() => undefined)
    }
    load()
    const off = window.cove.onConductorChanged((p) => p.workspaceId === ws.id && load())
    return () => {
      alive = false
      off()
    }
  }, [ws.id])
  const isMain = !!activeChatId && activeChatId === conductorMainId
  // Where the conversation on screen actually works. A chat on its own worktree
  // writes there and nowhere else, so Files rooted on the project showed main
  // and hid everything the agent had just made.
  const chatCwd = useStore((s) => {
    const id = chatId
    if (!id) return null
    return s.chats[ws.id]?.find((c) => c.id === id)?.cwd ?? null
  })
  const filesRoot = chatCwd ?? ws.path
  const deskKey = activeChatId ?? ws.id
  // The native browser view is per CHAT (workspace::chat), so two conversations
  // in one project don't share one pane — chat A can sit on a PDF while chat B is
  // on a website. The partition (login/cookies) stays per workspace, so switching
  // chats swaps the view, not who you're logged in as. workspaceIdFromPane strips
  // the ::chat suffix wherever the workspace is what matters.
  const browserPaneId = activeChatId ? `${ws.id}::${activeChatId}` : ws.id
  // Browser projects open with the preview showing by default.
  // A browser project auto-opens its pane — but not on a cold launch, so a fresh
  // start lands on the chat instead of a reloaded (often logged-out) live page.
  // The localStorage fallbacks are read ONCE per desk, not inside the selectors:
  // selectors run on every store update, and a synchronous storage read per
  // update per mounted workspace added up. The fallback only matters while the
  // store has no entry ("untouched this run"), which is exactly when the stored
  // value can't have changed either.
  const savedDesk = useMemo(
    () => ({
      paneOpen: localStorage.getItem(`paneOpen:${deskKey}`),
      filesOpen: localStorage.getItem(`filesOpen:${deskKey}`) === '1',
      openFile: localStorage.getItem(`openFile:${deskKey}`)
    }),
    [deskKey]
  )
  const browserOpen = useStore((s) => {
    if (s.browserOpen[deskKey] !== undefined) return s.browserOpen[deskKey]
    // An explicit remembered state — open OR closed — wins for every project
    // kind: what you (or the agent) had on screen comes back after a restart.
    if (savedDesk.paneOpen !== null) return savedDesk.paneOpen === '1'
    // No record: browser projects still default open only after first
    // interaction this run, so a cold start lands on the chat.
    return ws.kind === 'browser' ? !s.coldStart : false
  })
  const toggleBrowser = useStore((s) => s.toggleBrowser)
  // The agent may browse in the user's real browser for this project; the pane
  // then streams that tab instead of hosting a page itself.
  // The browser of the conversation on screen, not the project's.
  const projectBrowser = useChatBrowser(ws.id, activeChatId)
  const external = ws.kind !== 'browser' && projectBrowser !== 'builtin'
  // The opened agent's page shown big (a click on its mini browser): this docked desk becomes a
  // modal over the Conductor, the page and the same mounted chat side by side (`dockBig`).
  const big = useStore((s) => !!dock && !!chatId && s.dockBig === chatId)
  // The modal with the agent's page beside the chat, or (opened from the header's icon on an agent
  // that has no page) the chat alone.
  const bigPageOn = useStore((s) => s.dockBigPage)
  const bigPage = big && bigPageOn
  // Main under that modal: its own page or simulator (native views, above all HTML) step off
  // screen while it shows, or they would cover it.
  const underBig = useStore(
    (s) => !dock && !!s.dockBig && s.dock?.ws === ws.id && s.dock.chatId !== chatId
  )
  const paneVisible = visible && !underBig
  // The conversation of an app the person had made: the app is its desk, always.
  const uapp = useUserApps((s) => (plain && !dock ? appOfChat(s.apps, chatId) : undefined))
  const stripApps = useStripApps()
  const appShows = useUserApps((s) => s.shows)
  const allApps = useUserApps((s) => s.apps)
  const [stripAppId, setStripAppId] = useState<string | null>(null)
  const stripApp = allApps.find((a) => a.id === stripAppId)
  const [projectBuilds, setProjectBuilds] = useState<BuildsPage | null>()
  useEffect(() => {
    if (!visible || plain || dock || ws.kind === 'browser') return
    let alive = true
    const read = (): void => { void window.cove.buildsGet(ws.id).then((b) => { if (alive) setProjectBuilds(b) }) }
    read()
    const off = window.cove.onBuildsChanged((b) => { if (b.workspaceId === ws.id) read() })
    return () => { alive = false; off() }
  }, [ws.id, ws.kind, visible, plain, dock])
  const ordered = orderedApps(stripApps, allApps)
  const stripAppAsk = useStore(
    (s) => !!stripApp && s.guardrailAsks.some((a) => a.sessionId === stripApp.chatId)
  )
  useEffect(() => {
    if (stripAppAsk && stripApp && visible) {
      setStripAppId(null)
      changeApp(stripApp.id)
    }
  }, [stripAppAsk, stripApp, visible])
  // Ours, drawn by the window itself: nothing to change in a chat, so its chat stays away.
  const meets = !!uapp && isMeetingsApp(uapp)
  const appChatOff = useUserApps((s) => !!uapp && (meets || !!s.solo[uapp.id]))
  const filesOpen = useStore((s) => s.filesOpen[deskKey] ?? savedDesk.filesOpen)
  // A text file open in the in-app viewer takes the content pane over the browser.
  // undefined = untouched this run (fall back to what was open last run);
  // null = explicitly closed.
  const openFilePath = useStore((s) =>
    s.openFile[deskKey] === undefined ? savedDesk.openFile : s.openFile[deskKey]
  )
  const closeFile = useStore((s) => s.closeFile)
  // The simulator is a card on the desk, not a replacement for what's already
  // there: open it next to the page or the file you're working on, which is how
  // you actually build an iOS app. Remembered per project.
  const [simOpen, setSimOpen] = useState(() => localStorage.getItem(`simOpen:${deskKey}`) === '1')
  /** The working surface's share of the desk when the simulator sits beside it. */
  const [deskRatio, setDeskRatio] = useState(() => {
    const saved = Number(localStorage.getItem(`desk:${ws.id}`))
    return Number.isFinite(saved) && saved > 0.2 && saved < 0.85 ? saved : 0.62
  })
  /** The Conductor chat column's width in px (null: the default share). Kept per Mac, not per project. */
  const [chatPx, setChatPx] = useState<number | null>(() =>
    readChatWidth(localStorage.getItem(CHAT_WIDTH_KEY))
  )
  const splitRef = useRef<HTMLDivElement>(null)
  const chatColRef = useRef<HTMLDivElement>(null)
  // Remembered like the other surfaces: leaving the board up and restarting
  // should put you back on the board, not silently on the chat.
  const [boardOpen, setBoardOpen] = useState(
    () => localStorage.getItem(`boardOpen:${deskKey}`) === '1'
  )
  // Todo, Contacts and Builds share the board's pane; each has its own icon in the strip. This is
  // the one place that knows which of them shows, so the icon lit is always the view on screen.
  const [boardSaved, setBoardSaved] = useState(() => localStorage.getItem(`deskTab:${ws.id}`))
  const ships =
    plain || ws.kind === 'browser'
      ? false
      : projectBuilds === undefined
        ? undefined
        : buildsShown(projectBuilds)
  const boardPicked = boardViewOf(boardSaved, ships)
  useEffect(() => {
    const on = (e: Event): void => {
      const d = (e as CustomEvent<{ workspaceId: string; tab: string }>).detail
      if (d?.workspaceId === ws.id) setBoardSaved(d.tab)
    }
    window.addEventListener('cove:desk-tab', on)
    return () => window.removeEventListener('cove:desk-tab', on)
  }, [ws.id])
  // The person's own terminal: a surface like the board, remembered per conversation. The shells
  // live in main and outlive the pane (main/terminal.ts).
  const [termOpen, setTermOpen] = useState(
    () => localStorage.getItem(`termOpen:${deskKey}`) === '1'
  )
  // The tabs show one pane at a time; ⌥-click (or "Open beside" on a tab's right-click) opens one
  // more NEXT to it, for when two are wanted ("or no its more like its add more to the split
  // view?"). `beside` is which; it plays no part in the tab switching. Per conversation.
  const [beside, setBesideState] = useState<DeskTab | null>(() => readBeside(deskKey))
  const setBeside = (t: DeskTab | null): void => {
    if (t) localStorage.setItem(`deskBeside:${deskKey}`, t)
    else localStorage.removeItem(`deskBeside:${deskKey}`)
    setBesideState(t)
  }
  // In Main the agents list is the right-hand surface. A page, To-dos, a file or the file tree
  // takes the desk like in any chat, and the agents move to a compact column right of the chat:
  // view | Conductor | agents (`cdCompact`). Closing them brings the full layout back.
  // ⌃⌘A (View → Toggle Agents Column) hides the agents for the whole app, remembered: Main then
  // has the window to itself, like any chat. lib/app-shortcuts.ts flips the value and tells us.
  const [agentsHidden, setAgentsHidden] = useState(
    () => localStorage.getItem(AGENTS_HIDDEN) === '1'
  )
  useEffect(() => {
    const on = (): void => setAgentsHidden(localStorage.getItem(AGENTS_HIDDEN) === '1')
    window.addEventListener('cove:agents-column', on)
    return () => window.removeEventListener('cove:agents-column', on)
  }, [])
  const conductorView =
    isMain &&
    !agentsHidden &&
    !browserOpen &&
    !boardOpen &&
    !termOpen &&
    !openFilePath &&
    !filesOpen &&
    !stripApp
  const cdCompact = isMain && !agentsHidden && !conductorView
  const deskSideRef = useRef<HTMLDivElement>(null)
  // The full view's agents pane, measured: narrower than its full cards need (a small window) it
  // shows the compact cards, its slim mode, instead of squeezing full cards one word per line.
  const [agentsW, setAgentsW] = useState(0)
  useEffect(() => {
    const el = deskSideRef.current
    if (!conductorView || !el) return
    const ro = new ResizeObserver(() => setAgentsW(Math.round(el.getBoundingClientRect().width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [conductorView])
  const slimAgents = conductorView && agentsSlim(agentsW)
  // A pane beside the tab, in a desk too narrow for two side by side (Main's view column, a small
  // window): it goes below the tab instead.
  const [deskW, setDeskW] = useState(0)
  const besideWanted = !!beside && !conductorView
  useEffect(() => {
    const el = deskSideRef.current
    if (!besideWanted || !el) return
    const ro = new ResizeObserver(() => setDeskW(Math.round(el.getBoundingClientRect().width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [besideWanted])
  const besideBelow = deskW > 0 && deskW < VIEW_MIN * 2
  // WorkspaceView stays mounted while you switch chats, so the local surface
  // state (sim/board) has to be re-seeded from the chat you moved to — otherwise
  // it would keep showing the previous conversation's setup. React's "adjust
  // state during render when a key changes" pattern: no effect, no flash.
  const [seededKey, setSeededKey] = useState(deskKey)
  if (seededKey !== deskKey) {
    // The agent can open the sim (or board) before activeChatId has resolved, so
    // it lands keyed to the workspace id; a beat later the key becomes the chat
    // id and this re-seed ran — reading an empty value and closing it, so it
    // flashed open then vanished. Carry an open pane across THAT first
    // workspace→chat resolution only. A real chat→chat switch still reads the new
    // chat's own state (per-chat isolation preserved), and an explicit saved
    // value for the new key always wins.
    const fromWorkspace = seededKey === ws.id
    const reseed = (kind: 'simOpen' | 'boardOpen' | 'termOpen', cur: boolean): boolean => {
      const saved = localStorage.getItem(`${kind}:${deskKey}`)
      if (saved !== null) return saved === '1'
      if (fromWorkspace && cur) {
        localStorage.setItem(`${kind}:${deskKey}`, '1')
        return true
      }
      return false
    }
    setSeededKey(deskKey)
    setSimOpen(reseed('simOpen', simOpen))
    setBoardOpen(reseed('boardOpen', boardOpen))
    setTermOpen(reseed('termOpen', termOpen))
    setBesideState(readBeside(deskKey))
  }
  /**
   * Four columns need about 620px to be worth looking at, and the pane half is
   * usually narrower than that. Opening the board widens it just enough —
   * never narrows it, and never past two thirds, so the chat stays usable and
   * the divider you drag afterwards wins.
   */

  // The desk's working surface: a file you opened wins over the page, and a
  // code project with neither simply has no surface — the simulator gets the
  // whole desk.
  // A window of a split too narrow for a pane beside the chat (see MiniPane).
  const inSplit = !!tile && tile.count > 1
  // The tabs' strip down the left edge. A window of a split keeps its tabs in its own small header,
  // and an app, a docked agent and Chats have none.
  const tabStrip = !(inSplit && tile) && !dock && !uapp && !plain
  const miniWanted = !!tile && tile.count > 1 && tile.rect.w < MINI_BELOW && !hidden
  const setBoardView = (view: BoardView): void => {
    localStorage.setItem(`deskTab:${ws.id}`, view)
    // Every conversation of the project has its own desk: they agree on the view.
    window.dispatchEvent(
      new CustomEvent('cove:desk-tab', { detail: { workspaceId: ws.id, tab: view } })
    )
  }
  const tileView: BoardView = boardOpen ? boardPicked : 'todo'
  const boardEl = (
    <BoardPanel
      workspaceId={ws.id}
      view={boardPicked}
      others={
        tabStrip
          ? undefined
          : BOARD_VIEWS.filter(
              (v) =>
                v !== boardPicked &&
                (v !== 'builds' || (ships === true && stripApps.builtins.includes('builds')))
            )
      }
      onView={setBoardView}
      onClose={() => {
        localStorage.setItem(`boardOpen:${deskKey}`, '0')
        setBoardOpen(false)
      }}
    />
  )
  // Width of the file tree, draggable at its right edge and remembered per project.
  const [filesWidth, setFilesWidth] = useState(() => {
    const saved = Number(localStorage.getItem(`filesWidth:${ws.id}`))
    return saved >= 160 && saved <= 560 ? saved : 220
  })
  const onFilesDividerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      const startX = e.clientX
      // Drawn narrower than saved when the pane is tight: drag from what is on screen.
      const startW = e.currentTarget.parentElement?.getBoundingClientRect().width ?? filesWidth
      const move = (ev: PointerEvent): void => {
        setFilesWidth(Math.min(560, Math.max(160, startW + (ev.clientX - startX))))
      }
      const up = (): void => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        setFilesWidth((w) => {
          localStorage.setItem(`filesWidth:${ws.id}`, String(w))
          return w
        })
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    },
    [ws.id, filesWidth]
  )

  const fileEl = openFilePath ? (
    <FileViewer path={openFilePath} cwd={filesRoot} onClose={() => closeFile(ws.id, chatId)} />
  ) : null
  // One panel either way, only its wrapper changes: two trees remounted the panel whenever a
  // window crossed the slim width, and an agent opened in it closed by itself.
  // The full agents list stays mounted (hidden) while a page, To-dos or Files take the desk, and the
  // compact column stays mounted (hidden) while the full list shows: switching between them only shows
  // and hides. Building one of them from scratch on every pane open and close was ~100 ms of a
  // 30-agent list (React's <Activity>: a hidden list keeps its cards, runs no effects, and takes no
  // live updates through `live`, so it costs nothing while hidden).
  const slimCls = slimAgents ? `cd-compact-col in-desk${compactSlim(agentsW) ? ' slim' : ''}` : ''
  // The same element while nothing it shows changed, so a pane opening or closing does not re-run
  // the list (hidden or shown).
  const cdPanel = useMemo(
    () =>
      isMain && !agentsHidden ? (
        <div
          className={slimAgents ? slimCls : 'cd-full-pane'}
          data-testid={slimAgents ? 'conductor-slim-pane' : 'conductor-full-pane'}
        >
          <ConductorPanel workspaceId={ws.id} mini={slimAgents} live={visible} />
        </div>
      ) : null,
    [isMain, agentsHidden, slimAgents, slimCls, ws.id, visible]
  )
  const termEl = (
    <TerminalPane
      deskKey={deskKey}
      cwd={filesRoot}
      visible={paneVisible}
      onClose={() => {
        localStorage.setItem(`termOpen:${deskKey}`, '0')
        setTermOpen(false)
      }}
    />
  )
  const browserEl = external ? (
    <ExternalBrowserPane
      paneId={browserPaneId}
      browserId={projectBrowser}
      browserName={EXTERNAL_NAMES[projectBrowser] ?? projectBrowser}
      visible={paneVisible}
      onClose={() =>
        big ? useStore.getState().setDockBig(null) : toggleBrowser(ws.id, true, chatId)
      }
    />
  ) : (
    <BrowserTabs
      basePaneId={browserPaneId}
      workspaceId={ws.id}
      // One session for the whole app, so a manual login carries everywhere —
      // main derives the same constant in partitionFor (util.ts). This used to
      // branch on ws.kind and had to agree with main's copy of the rule exactly.
      partition="persist:browser"
      initialUrl={
        ws.browserUrl ??
        (ws.kind !== 'browser'
          ? // Per-chat view, so restore THIS chat's last page (the pane writes
            // paneUrl:<workspace::chat>); falls back to undefined for a fresh chat.
            (localStorage.getItem(`paneUrl:${browserPaneId}`) ?? undefined)
          : undefined)
      }
      visible={paneVisible}
      closable={ws.kind !== 'browser'}
      mini={miniWanted}
      forceFill={bigPage}
    />
  )
  // The pane opened beside the tab is drawn in its own card (below), never as the tab.
  const besideIs = (t: DeskTab): boolean => !conductorView && !bigPage && beside === t
  // In the Conductor, Files is one pane like Todo, Terminal and Browser: the tree and the file it
  // opened share the desk card. As a column of its own the tree took a second share of the row and
  // pushed the chat past the window's edge. A narrow split window keeps the tree beside its mini.
  const treeInDesk = isMain && filesOpen && !dock && !miniWanted && ws.kind !== 'browser'
  const filesEl = treeInDesk ? (
    <div className="files-desk">
      <div className={`files-desk-in${fileEl ? ' both' : ''}`}>
        <div
          key="tree"
          className="files-side files-desk-tree"
          style={fileEl ? { flexBasis: filesWidth } : undefined}
        >
          <FileTree cwd={filesRoot} workspaceId={ws.id} />
          {fileEl && <div className="files-divider" onPointerDown={onFilesDividerDown} />}
        </div>
        {fileEl && <div className="files-desk-file">{fileEl}</div>}
      </div>
    </div>
  ) : (
    fileEl
  )
  const surface = conductorView ? (
    cdPanel
  ) : uapp ? (
    meets ? <MeetingsView key={uapp.id} app={uapp} visible={paneVisible} /> : !onFirstScreen(uapp, appShows) && <AppPane key={uapp.id} app={uapp} visible={paneVisible} />
  ) : stripApp ? (
    <div className="strip-app-surface">
      <div className="strip-app-head">
        <b>{stripApp.name}</b>
        {stripApps.removed.includes(stripApp.id) && (
          <button onClick={() => setAppAdded(stripApp.id, true)}>Keep in the bar</button>
        )}
        {!isMeetingsApp(stripApp) && (
          <button
            onClick={() => {
              setStripAppId(null)
              changeApp(stripApp.id)
            }}
          >
            Change
          </button>
        )}
        <button aria-label="Close agent" onClick={() => setStripAppId(null)}>
          ✕
        </button>
      </div>
      {isMeetingsApp(stripApp) ? (
        <div className="mt-strip"><MeetingsView app={stripApp} visible={paneVisible} /></div>
      ) : (
        <>
          {agentOf(stripApp) && <AppAgentStrip app={stripApp} />}
          {!onFirstScreen(stripApp, appShows) && <AppPane key={stripApp.id} app={stripApp} visible={paneVisible} />}
        </>
      )}
    </div>
  ) : termOpen && !bigPage && !besideIs('term') ? (
    termEl
  ) : boardOpen && !bigPage && !besideIs('board') ? (
    boardEl
  ) : filesEl && !bigPage && !besideIs('files') ? (
    filesEl
  ) : (browserOpen && !besideIs('browser')) || bigPage ? (
    browserEl
  ) : null
  // Files beside: outside the Conductor the tree is on the left, so only a file needs the card.
  const besideEl =
    beside && !conductorView && !bigPage && !uapp
      ? beside === 'term'
        ? termOpen
          ? termEl
          : null
        : beside === 'board'
          ? boardOpen
            ? boardEl
            : null
          : beside === 'files'
            ? filesEl
            : browserOpen
              ? browserEl
              : null
      : null

  // A docked agent shows no panes, except its page while that shows big.
  const paneOpen = dock
    ? bigPage
    : treeInDesk ||
      !!uapp ||
      !!stripApp ||
      conductorView ||
      browserOpen ||
      !!openFilePath ||
      simOpen ||
      boardOpen ||
      termOpen
  // Main's desk with nothing on it (only the file tree open): kept, hidden, for its agents list.
  const deskKept = !dock && !!cdPanel && !paneOpen
  // A window of a split too narrow for the pane beside the chat: the page or
  // simulator becomes a mini inside this window instead (MiniPane), the page
  // scaled from desktop width. ⤢ makes the window full size, where it docks.
  // An app has such a window to itself (its own chat beside another one would leave it a corner);
  // Change shows the chat there, with the app as the mini.
  const [tileChat, setTileChat] = useState(false)
  const changingApp = useUserApps((s) => s.changing)
  useEffect(() => {
    if (!uapp || changingApp !== uapp.id || !visible || !focused) return
    setTileChat(true)
    let next = 0
    const frame = requestAnimationFrame(() => {
      next = requestAnimationFrame(() => {
        window.dispatchEvent(new CustomEvent('cove:command-focus-composer'))
        useUserApps.setState({ changing: null })
      })
    })
    return () => {
      cancelAnimationFrame(frame)
      cancelAnimationFrame(next)
    }
  }, [changingApp, uapp?.id, visible, focused])
  // Its agent asks for something (a permission, a key, a sign-in): the chat comes out from behind the
  // app, with nothing of the app over it, until that is answered.
  const [chatAsks, setChatAsks] = useState(false)
  const appFills = !!uapp && ((miniWanted && !tileChat && !chatAsks) || meets)
  const mini = miniWanted && paneOpen && !appFills
  const [miniShows, setMiniShows] = useState<'surface' | 'sim'>('sim')

  // Snip-to-attach lives on the panes themselves now: the browser and the
  // simulator each freeze in place and draw the selection right on their own
  // picture (BrowserPane / SimulatorPane), then hand the crop to the composer.
  // The ✂ button on each pane dispatches cove:start-snip with its source; ⌘⇧S
  // does the same for whichever pane is on screen.
  const enterOverlay = useStore((s) => s.enterOverlay)
  const exitOverlay = useStore((s) => s.exitOverlay)
  useEffect(() => {
    if (!focused) return
    const onKey = (e: KeyboardEvent): void => {
      if (!(cmdKey(e) || ctrlKey(e))) return
      if (e.shiftKey && e.key.toLowerCase() === 's') {
        const source: 'browser' | 'sim' | null =
          // Snip draws on the built-in pane; a live view of an external browser has none.
          browserOpen && !external && !boardOpen && !openFilePath
            ? 'browser'
            : simOpen
              ? 'sim'
              : null
        if (!source) return
        e.preventDefault()
        window.dispatchEvent(
          new CustomEvent('cove:start-snip', { detail: { workspaceId: ws.id, source } })
        )
        return
      }
      // The command palette's two "current chat" actions, given real chords
      // too — the palette is how you discover these, not the only way to
      // reach them. Undecorated (no Shift), so they can't collide with ⌘⇧S.
      if (e.shiftKey) return
      if (e.key.toLowerCase() === 'j') {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('cove:command-focus-composer'))
      } else if (e.key === '.') {
        e.preventDefault()
        window.dispatchEvent(new CustomEvent('cove:command-stop-agent'))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [focused, browserOpen, external, boardOpen, openFilePath, simOpen, ws.id])

  // No manual toggle, same as the browser: the pane appears when the agent
  // boots or launches something on a simulator, and closes from its own ✕.
  useEffect(() => {
    return window.cove.onOpenSimulator?.((p) => {
      if (p.workspaceId !== ws.id) return
      // Open on the chat that ASKED (p.chatId), not whichever chat is on screen
      // when this async reveal lands — a background chat booting a simulator used
      // to pop it open over the conversation you'd switched to. Fall back to the
      // active desk for the desktop agent / legacy events with no chat.
      const targetDesk = p.chatId ?? deskKey
      // Claim the device the agent just launched onto BEFORE opening the pane.
      // SimulatorPane mounts in response to this open and only then subscribes to
      // onOpenSimulator — too late to catch this very event — so it relies on the
      // stored claim. Kept for the conversation that asked, the key the pane
      // reads: a claim per project handed one conversation's simulator to every
      // other conversation in the project.
      if (p.udid)
        localStorage.setItem(
          p.chatId ? `cove.simDevice:${ws.id}:${p.chatId}` : `cove.simDevice:${ws.id}`,
          p.udid
        )
      localStorage.setItem(`simOpen:${targetDesk}`, '1')
      // Only flip the visible pane if the requesting chat is the one on screen;
      // otherwise it's persisted above and appears when you switch to that chat.
      if (targetDesk === deskKey) setSimOpen(true)
    })
  }, [ws.id, deskKey])
  // Belt-and-suspenders: when neither the browser preview nor a file viewer is
  // open, make sure the pane's native WebContentsView is detached from the window.
  // Otherwise a pane opened transiently (e.g. the agent browsing) can linger,
  // floating over the chat instead of sitting closed.
  useLayoutEffect(() => {
    if (!paneOpen || hidden) window.cove.browserHide(browserPaneId)
  }, [paneOpen, hidden, browserPaneId])

  /**
   * Take down the pane we just stopped using.
   *
   * The id is `ws.id` while a project has no conversation and `ws.id::chat`
   * once it has one, so the id CHANGES underneath a mounted workspace — and a
   * native view nobody hid stays on screen. Two pages then draw over each other
   * and over the app, which is what a project that gained its first chat looked
   * like: the old workspace-level pane and the new per-chat one, both attached.
   *
   * Switching between two chats moves the same way and had the same hole; it
   * only showed up rarely because both panes usually sat in the same rectangle.
   */
  useLayoutEffect(() => {
    const stale = browserPaneId
    return () => window.cove.browserHide(stale)
  }, [browserPaneId])
  // The project's conversations, and whichever one is on screen (activeChatId is
  // read up top, where it drives deskKey).
  const chats = useStore((s) => s.chats[ws.id])
  const activeChat = chatId ? chats?.find((c) => c.id === chatId) : undefined

  const newChat = useStore((s) => s.newChat)
  const toggleFiles = useStore((s) => s.toggleFiles)
  // Dev servers the agent started (from tool output). Shown as a chip in the
  // toolbar — there's room here, unlike the cramped sidebar row.
  const ports = useStore((s) => s.ports[ws.id] ?? EMPTY_PORTS)
  const openPreview = useStore((s) => s.openPreview)
  const openUrl = useStore((s) => s.openUrl)

  // Files, Todo, Terminal and Browser are tabs: one shows at a time (lib/desk-tabs.ts). A click on
  // one shows it and closes the others; a click on the one showing closes it. Anything else that
  // opens one (the menu, ⌘K, ⌃`, an agent's app_open_view or open_file, a link) does the same
  // through the effect below, except an agent's browsing, which never takes the desk from a tab
  // the person has open.
  const tabsOpen: DeskTabsOpen = {
    files: filesOpen || !!openFilePath,
    board: boardOpen,
    term: termOpen,
    browser: browserOpen
  }
  const closeTab = (t: DeskTab): void => {
    if (t === 'board') {
      localStorage.setItem(`boardOpen:${deskKey}`, '0')
      setBoardOpen(false)
    } else if (t === 'term') {
      localStorage.setItem(`termOpen:${deskKey}`, '0')
      setTermOpen(false)
    } else if (t === 'files') {
      if (filesOpen) toggleFiles(ws.id, chatId)
      if (openFilePath) closeFile(ws.id, chatId)
    } else toggleBrowser(ws.id, true, chatId)
  }
  const previousMembership = useRef(stripApps)
  useEffect(() => {
    const before = previousMembership.current
    previousMembership.current = stripApps
    for (const t of DESK_TABS) {
      if (before.builtins.includes(t) && !stripApps.builtins.includes(t) && tabsOpen[t] && (t !== 'board' || boardPicked === 'todo')) closeTab(t)
    }
    if (
      boardOpen &&
      boardPicked !== 'todo' &&
      before.builtins.includes(boardPicked) &&
      !stripApps.builtins.includes(boardPicked)
    )
      closeTab('board')
    if (
      stripApp &&
      !before.removed.includes(stripApp.id) &&
      stripApps.removed.includes(stripApp.id)
    )
      setStripAppId(null)
    // Membership changes only; a command may open a removed tool immediately afterwards.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stripApps])
  /** A tab button or command: show `t` alone, or close it when it is the one showing. */
  const pickTab = (t: DeskTab, opts: { onlyOpen?: boolean } = {}): void => {
    setStripAppId(null)
    // The pane beside, picked plainly: it becomes the tab, alone.
    if (t === beside && tabsOpen[t]) {
      if (opts.onlyOpen) return
      setBeside(null)
      for (const o of DESK_TABS) if (o !== t && tabsOpen[o]) closeTab(o)
      return
    }
    const on = t === 'files' ? filesOpen : tabsOpen[t]
    if (on) {
      if (!opts.onlyOpen) {
        if (t === 'files') toggleFiles(ws.id, chatId)
        else closeTab(t)
      }
      return
    }
    for (const o of ['files', 'board', 'term', 'browser'] as DeskTab[]) {
      if (o !== t && tabsOpen[o]) closeTab(o)
    }
    // A plain pick never stacks: the pane beside closes with the rest.
    if (beside) setBeside(null)
    if (t === 'board') {
      localStorage.setItem(`boardOpen:${deskKey}`, '1')
      setBoardOpen(true)
    } else if (t === 'term') {
      localStorage.setItem(`termOpen:${deskKey}`, '1')
      setTermOpen(true)
    } else if (t === 'files') toggleFiles(ws.id, chatId)
    else toggleBrowser(ws.id, false, chatId)
  }
  /** Todo, Contacts or Builds, picked plainly: shown alone, or closed when it is the one showing. */
  const pickBoard = (view: BoardView): void => {
    if (!boardOpen || boardPicked === view) {
      pickTab('board')
    } else {
      // Another view of the pane that is open: it changes over in place, and like any plain pick
      // it never leaves something beside it.
      setStripAppId(null)
      for (const o of DESK_TABS) if (o !== 'board' && tabsOpen[o]) closeTab(o)
      if (beside) setBeside(null)
    }
    setBoardView(view)
  }
  /** The tab on screen: open, and not the pane beside. */
  const frontOpen = (t: DeskTab): boolean => tabsOpen[t] && t !== beside
  /**
   * ⌥-click / "Open beside": open `t` next to the tab on screen, replacing what was beside before.
   * Beside already, it closes. With no tab on screen it is a plain pick.
   */
  const pickBeside = (t: DeskTab, view: BoardView = 'todo'): void => {
    if (t === 'board') {
      setBoardView(view)
      // Open already with another view: only the view changes, wherever the pane stands.
      if (boardOpen && boardPicked !== view) return
    }
    if (t === beside && tabsOpen[t]) {
      setBeside(null)
      return closeTab(t)
    }
    if (frontOpen(t)) return
    if (!DESK_TABS.some(frontOpen)) return pickTab(t)
    if (beside && tabsOpen[beside]) closeTab(beside)
    setBeside(t)
    if (t === 'board') {
      localStorage.setItem(`boardOpen:${deskKey}`, '1')
      setBoardOpen(true)
    } else if (t === 'term') {
      localStorage.setItem(`termOpen:${deskKey}`, '1')
      setTermOpen(true)
    } else if (t === 'files') {
      if (!filesOpen) toggleFiles(ws.id, chatId)
    } else if (!browserOpen) toggleBrowser(ws.id, false, chatId)
  }
  /** Whether this button's own view is on screen (Todo, Contacts and Builds are three of one pane). */
  const showing = (t: DeskTab, view: BoardView = 'todo'): boolean =>
    tabsOpen[t] && (t !== 'board' || boardPicked === view)
  /** A tab button's look: lit when its pane shows; the pane beside is lit with an outline. */
  const tabCls = (t: DeskTab, open: boolean): string =>
    open ? (t === beside && DESK_TABS.some(frontOpen) ? 'on beside' : 'on') : ''
  /** The strip's icons on screen, in order. */
  const stripShown = ordered.filter(({ kind, app }) =>
    kind === 'own'
      ? true
      : app.id === 'builds'
        ? !!ships
        : !(ws.kind === 'browser' && (app.id === 'files' || app.id === 'browser'))
  )
  const stripIds = stripShown.map((e) => e.app.id)
  const moveInStrip = (id: string, to: number): void =>
    moveStripApp(
      allApps.map((a) => a.id),
      stripIds,
      id,
      to
    )
  /** "Move up / Move down", for an icon that has a place in the strip. */
  const moveItems = (e: React.MouseEvent): LocalItem[] => {
    const id = e.currentTarget.closest<HTMLElement>('[data-strip-slot]')?.dataset.stripSlot
    if (!id) return []
    const at = stripIds.indexOf(id)
    return [
      { label: 'Move up', enabled: at > 0, run: () => moveInStrip(id, at - 1) },
      { label: 'Move down', enabled: at < stripIds.length - 1, run: () => moveInStrip(id, at + 1) }
    ]
  }
  /** A tab button's clicks: plain switches, ⌥ opens beside; right-click offers both. */
  const tabProps = (
    t: DeskTab,
    name: string,
    view: BoardView = 'todo'
  ): {
    onClick: (e: React.MouseEvent) => void
    onContextMenu: (e: React.MouseEvent) => void
    'data-tab'?: DeskTab
    'data-board-view'?: BoardView
    'aria-label': string
  } => ({
    onClick: (e) =>
      e.altKey ? pickBeside(t, view) : t === 'board' ? pickBoard(view) : pickTab(t),
    onContextMenu: (e) => {
      e.preventDefault()
      const shows = showing(t, view)
      const front = DESK_TABS.some(frontOpen)
      const id = t === 'board' && view !== 'todo' ? view : t
      const move = moveItems(e)
      showLocalMenu(e.clientX, e.clientY, [
        shows && t === beside
          ? { label: `Close ${name} beside`, run: () => pickBeside(t, view) }
          : {
              label: 'Open beside',
              enabled: front && !frontOpen(t),
              run: () => pickBeside(t, view)
            },
        {
          label: shows && frontOpen(t) ? `Close ${name}` : `Switch to ${name}`,
          run: () => (t === 'board' ? pickBoard(view) : pickTab(t))
        },
        ...move,
        {
          label: stripApps.builtins.includes(id) ? 'Remove from the bar' : 'Keep in the bar',
          run: () => setAppAdded(id, !stripApps.builtins.includes(id), true)
        }
      ])
    },
    ...(t === 'board' && view !== 'todo' ? { 'data-board-view': view } : { 'data-tab': t }),
    // The label inside goes away on a narrow desk; the name must not.
    'aria-label': name
  })
  /** One tab's button, in the strip (or, for Chats' Browser, in the header). */
  const tabButton = (t: DeskTab): React.JSX.Element => {
    const { name, title, cls, path } = TAB_LOOK[t]
    return (
      <button
        key={t}
        className={`toolbar-btn toolbar-icon ${cls} ${tabCls(t, showing(t))}`}
        {...tabProps(t, name)}
        aria-pressed={showing(t)}
        title={t === 'browser' && browserOpen ? 'Hide the browser' : title}
      >
        <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
          <path d={path} />
        </svg>
        <span className="toolbar-label">{name}</span>
      </button>
    )
  }
  /** Contacts or Builds in the strip: the board's pane, showing that view. */
  const viewButton = (view: 'contacts' | 'builds'): React.JSX.Element => (
    <button
      key={view}
      className={`toolbar-btn toolbar-icon ${tabCls('board', showing('board', view))}`}
      {...tabProps('board', boardName(view), view)}
      aria-pressed={showing('board', view)}
      title={`${boardName(view)} · ⌥-click: open beside`}
    >
      <BuiltinAppIcon id={view} className="toolbar-ic" />
    </button>
  )
  const agentRevealAt = useStore((s) => s.agentRevealAt[deskKey] ?? 0)
  const prevTabs = useRef<{ key: string; open: DeskTabsOpen; file: string | null } | null>(null)
  useEffect(() => {
    // A docked agent shows no tabs (only its page, big): nothing to settle.
    if (dock) return
    const p = prevTabs.current
    prevTabs.current = { key: deskKey, open: tabsOpen, file: openFilePath ?? null }
    const opened: DeskTab[] = []
    if (p && p.key === deskKey) {
      for (const t of ['files', 'board', 'term', 'browser'] as DeskTab[]) {
        if (tabsOpen[t] && !p.open[t]) opened.push(t)
      }
      // A new file in the viewer is the Files tab coming forward, even with the tree already open.
      if (openFilePath && openFilePath !== p.file && !opened.includes('files')) opened.push('files')
    }
    if (opened.length) setStripAppId(null)
    // Inside the effect, not during render (the compiler can't tell once setBeside is in here).
    // eslint-disable-next-line react-hooks/purity
    const agentReveal = opened.includes('browser') && Date.now() - agentRevealAt < 3000
    // The pane beside plays no part in the switching. Closed (its own ✕, an agent), nothing is
    // beside any more; left alone on the desk (its tab closed), it becomes the tab.
    const b = beside && tabsOpen[beside] ? beside : null
    const settle: DeskTabsOpen = b ? { ...tabsOpen, [b]: false } : tabsOpen
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (beside && (!b || !DESK_TABS.some((t) => settle[t]))) setBeside(null)
    // Settling after the fact is the point: whatever opened a tab (a menu, an agent, a link), the
    // others close here, so the desk never shows one tab while another's button is lit.
    for (const t of settleTabs(
      settle,
      opened.filter((t) => t !== b),
      agentReveal
    ).close)
      closeTab(t)
    // closeTab and tabsOpen are rebuilt from exactly these values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    dock,
    deskKey,
    filesOpen,
    openFilePath,
    boardOpen,
    termOpen,
    browserOpen,
    agentRevealAt,
    beside
  ])
  /** The page this project currently has on its pane, whoever opened it. */
  const attachedUrl = useStore((s) => s.pageUrl[ws.id] ?? '')
  /** A sign-in question is up: no other site is named meanwhile. */
  const signInAsked = useStore((s) => !!s.pageAsks[ws.id])
  // The URL we last asked the pane to load — synchronous, so it's right even
  // before the pane reports back. Used to tell a document (a PDF/image opened
  // from the tree, file://) apart from a live web/localhost preview.
  const paneUrl = useStore((s) => s.previewUrls[browserPaneId] ?? '')
  // When the pane is showing a local document (a PDF/image opened from the tree),
  // its file name — so the toolbar names what you're looking at instead of a bare
  // "page". Empty for a real web/localhost page.
  // The file:// document currently bound to this project's pane, if any. Its URL
  // and display name come from the same source so the chip and what it opens can
  // never disagree (the bug where the chip named a PDF but opened localhost).
  const docUrl = ((): string => {
    const u = attachedUrl || paneUrl
    return u.startsWith('file:') ? u : ''
  })()
  const docName = ((): string => {
    if (!docUrl) return ''
    try {
      return decodeURIComponent(docUrl.split(/[?#]/)[0].split('/').pop() || '')
    } catch {
      return ''
    }
  })()
  // Current git branch, for code projects only (browser projects have no repo).
  const [branch, setBranch] = useState<string | null>(null)
  const [branchMenu, setBranchMenu] = useState(false)
  const [branchErr, setBranchErr] = useState<string | null>(null)
  const branchChipRef = useRef<HTMLButtonElement>(null)
  const refreshBranch = useCallback(() => {
    window.cove.gitBranch(ws.path).then((b) => setBranch(b))
  }, [ws.path])
  // The branch dropdown opens over the desk, where the native browser/PDF view
  // paints above ALL html — so it appeared BEHIND the page. Take the same overlay
  // lock the snip uses: it freezes and detaches the native view while the menu is
  // open, so the dropdown is on top; closing it re-attaches the pane.
  useEffect(() => {
    if (!branchMenu) return
    enterOverlay()
    return () => exitOverlay()
  }, [branchMenu, enterOverlay, exitOverlay])
  useEffect(() => {
    if (ws.kind === 'browser' || !visible) return
    let alive = true
    const refresh = (): void => {
      window.cove.gitBranch(ws.path).then((b) => {
        if (alive) setBranch(b)
      })
    }
    refresh()
    // Re-check after Claude finishes a turn — it may have switched branches.
    const onIdle = (e: Event): void => {
      if ((e as CustomEvent<{ workspaceId: string }>).detail?.workspaceId === ws.id) refresh()
    }
    window.addEventListener('cove:workspace-idle', onIdle)
    return () => {
      alive = false
      window.removeEventListener('cove:workspace-idle', onIdle)
    }
  }, [ws.kind, ws.path, ws.id, visible])
  // For a browser project, the header shows the site you're on, not the generic
  // name + scratch path. Track the live page title/URL.
  const [site, setSite] = useState<{ title: string; url: string }>({
    title: '',
    url: ws.browserUrl ?? ''
  })
  useEffect(() => {
    if (ws.kind !== 'browser') return
    return window.cove.onBrowserState(ws.id, (s) => setSite({ title: s.title, url: s.url }))
  }, [ws.kind, ws.id])

  // A routine run opened for this workspace shows in the chat column (left).
  const openRunId = useStore((s) => s.openRoutineRunId)
  const wsRoutines = useStore((s) => s.routines[ws.id] ?? EMPTY_ROUTINES)
  const activeRun = openRunId ? wsRoutines.find((r) => r.id === openRunId) : undefined

  // Only the focused desk responds to global menu actions (all opened
  // workspaces, and several chats of one, stay mounted for keep-alive).
  useEffect(() => {
    if (!focused) return
    // These are full sections now, owned by the app rather than this project.
    const onSkills = (): void => {
      window.dispatchEvent(new CustomEvent('cove:open-skills'))
    }
    const onRoutines = (): void => {
      window.dispatchEvent(new CustomEvent('cove:open-routines'))
    }
    const onToggle = (): void => pickTab('browser')
    // Cmd+R: reload the page when the browser pane is on screen; otherwise a
    // no-op rather than surprising the user with an app reload. The pane is
    // per chat (workspace::chat), so it has to be browserPaneId — reloading
    // ws.id reached nothing in any chat with its own pane. Always bypasses the
    // cache (browserReload does), so ⇧⌘R is bound to the same handler — there
    // is no meaningfully different "harder" reload to offer here.
    const onReload = (): void => {
      if (!browserOpen) return
      const paneId = useStore.getState().standIn[browserPaneId] ?? browserPaneId
      window.cove.browserReload(paneId)
      window.dispatchEvent(
        new CustomEvent('cove:browser-reload-feedback', { detail: { paneId } })
      )
    }
    // The command palette's "Open simulator" / "Toggle todo board": both
    // toggle local surface state (simOpen/boardOpen live here, not in the
    // store — see their declarations above), so they need a listener here
    // rather than a direct store call from the palette.
    const onOpenSimulator = (): void => {
      if (simOpen) return
      localStorage.setItem(`simOpen:${deskKey}`, '1')
      setSimOpen(true)
    }
    const onToggleBoard = (): void => pickBoard('todo')
    const onToggleTerm = (): void => pickTab('term')
    // Asked for by an agent (app_open_view): open one of this project's panes.
    // Opening only: asked to show the board twice, it stays shown.
    const onPane = (e: Event): void => {
      const pane = (e as CustomEvent<{ pane: string }>).detail?.pane
      if (pane === 'board' || pane === 'contacts' || pane === 'builds') {
        pickTab('board', { onlyOpen: true })
        setBoardView(pane === 'board' ? 'todo' : pane)
      } else if (pane === 'simulator') onOpenSimulator()
      else if (pane === 'browser') pickTab('browser', { onlyOpen: true })
      else if (pane === 'files') pickTab('files', { onlyOpen: true })
    }
    window.addEventListener('cove:app-pane', onPane)
    window.addEventListener('cove:menu-skills', onSkills)
    window.addEventListener('cove:menu-routines', onRoutines)
    window.addEventListener('cove:menu-toggle-preview', onToggle)
    window.addEventListener('cove:menu-toggle-terminal', onToggleTerm)
    window.addEventListener('cove:command-toggle-terminal', onToggleTerm)
    window.addEventListener('cove:menu-reload-page', onReload)
    window.addEventListener('cove:menu-reload-page-hard', onReload)
    window.addEventListener('cove:command-open-simulator', onOpenSimulator)
    window.addEventListener('cove:command-toggle-board', onToggleBoard)
    return () => {
      window.removeEventListener('cove:app-pane', onPane)
      window.removeEventListener('cove:menu-skills', onSkills)
      window.removeEventListener('cove:menu-routines', onRoutines)
      window.removeEventListener('cove:menu-toggle-preview', onToggle)
      window.removeEventListener('cove:menu-toggle-terminal', onToggleTerm)
      window.removeEventListener('cove:command-toggle-terminal', onToggleTerm)
      window.removeEventListener('cove:menu-reload-page', onReload)
      window.removeEventListener('cove:menu-reload-page-hard', onReload)
      window.removeEventListener('cove:command-open-simulator', onOpenSimulator)
      window.removeEventListener('cove:command-toggle-board', onToggleBoard)
    }
    // pickTab is rebuilt each render from the values listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ws.id,
    chatId,
    browserPaneId,
    toggleBrowser,
    toggleFiles,
    focused,
    browserOpen,
    filesOpen,
    simOpen,
    boardOpen,
    termOpen,
    deskKey,
    openFilePath,
    boardPicked,
    beside
  ])

  const containerRef = useRef<HTMLDivElement>(null)
  const focusTile = useStore((s) => s.focusTile)
  const closeTile = useStore((s) => s.closeTile)
  const zoomTile = useStore((s) => s.zoomTile)
  const setSplitOrient = useStore((s) => s.setSplitOrient)
  // An app folded to itself: its conversation is hidden, still mounted (its agent lives there).
  const appSolo = appFills || (!!uapp && appChatOff && !inSplit && !chatAsks)
  // Browser first: with the page on the desk, it takes the whole desk and the
  // chat floats over it (main/float-chat.ts). Only on the window you are in, and
  // not in a split, where each window already has its page and chat side by side.
  const browserFirst = useStore((s) => s.browserFirst)
  const setBrowserFirst = useStore((s) => s.setBrowserFirst)
  const overlayCount = useStore((s) => s.overlayCount)
  // A project that browses in the user's real browser (Brave, Chrome) shows its live tab on the desk too
  // (ExternalBrowserPane): the chat floats over that picture just the same.
  // The page is the tab on screen (a page opened beside another tab is not).
  const pageOnDesk =
    !uapp &&
    browserOpen &&
    beside !== 'browser' &&
    !(openFilePath && beside !== 'files') &&
    !(boardOpen && beside !== 'board')
  const projectIcon = useProjectIcon(ws.id, ws.path, ws.kind)
  const [ratio, setRatio] = useState(() => {
    const saved = localStorage.getItem(`split:${ws.id}`)
    // A browser project is mostly the browser — the chat is a slim "tell Claude
    // what to do" column. Code projects split more evenly.
    const fallback = ws.kind === 'browser' ? 0.22 : 0.55
    return saved ? Math.min(0.8, Math.max(0.2, Number(saved))) : fallback
  })

  // Beside an app its chat is the narrow one, the same for every app.
  const [appShare, setAppShare] = useState(() => {
    const saved = Number(localStorage.getItem('split:apps'))
    return saved >= 0.22 && saved <= 0.6 ? saved : 0.32
  })
  // Too narrow for both side by side, the chat goes under its app: the change still shows as it is made.
  const [appShareV, setAppShareV] = useState(() => {
    const saved = Number(localStorage.getItem('splitv:apps'))
    return saved >= 0.22 && saved <= 0.6 ? saved : 0.42
  })
  const [appNarrow, setAppNarrow] = useState(false)
  useLayoutEffect(() => {
    const el = splitRef.current
    if (!uapp || !el) return
    const look = (): void => {
      if (el.clientWidth) setAppNarrow(el.clientWidth < APP_SIDE_MIN)
    }
    look()
    const ro = new ResizeObserver(look)
    ro.observe(el)
    return () => ro.disconnect()
  }, [uapp?.id])
  const roomOn = isMain && !agentsHidden && visible && !inSplit && !miniWanted && !dock && !hidden
  const [fit, setFit] = useState<RoomFit>({ collapseSidebar: false, hideAgents: false })
  const toolStacked = roomOn && cdCompact && !!fit.stackTool
  // The chat's share of the height while a tool sits above it, apart from the side-by-side share.
  const [stackShare, setStackShare] = useState(() => {
    const saved = Number(localStorage.getItem(`splitv:conductor:${ws.id}`))
    return saved >= 0.3 && saved <= 0.8 ? saved : 0.55
  })
  const chatShare = uapp ? (appNarrow ? appShareV : appShare) : toolStacked ? stackShare : ratio
  const stripW = tabStrip ? TAB_STRIP_W : 0

  // `want`: 620 for To-dos' columns; two panes side by side want room for both.
  const widenForBoard = useCallback(
    (want = 620): void => {
      const wrap = containerRef.current?.querySelector('.split-main')
      const total = wrap?.getBoundingClientRect().width ?? 0
      if (!total) return
      setRatio((r) => {
        const chatNow = r * (total + stripW)
        if (total - chatNow >= want) return r
        // In a small window the pane stops at two thirds, strip included, so the chat keeps its third.
        const chatNext = total - Math.min(want, (total + stripW) * 0.66 - stripW)
        const next = Math.max(0.2, Math.min(r, shareAt(chatNext, total, stripW)))
        localStorage.setItem(`split:${ws.id}`, String(next))
        return next
      })
    },
    [ws.id, stripW]
  )
  // Conductor tools share one width. Elsewhere, To-dos or an explicit second pane
  // get extra room (never on a chat switch).
  const besideShown =
    !!beside &&
    (beside === 'board'
      ? boardOpen
      : beside === 'term'
        ? termOpen
        : beside === 'browser'
          ? browserOpen
          : filesOpen || !!openFilePath)
  const roomWas = useRef({ key: deskKey, board: boardOpen, beside: besideShown })
  useEffect(() => {
    const was = roomWas.current
    roomWas.current = { key: deskKey, board: boardOpen, beside: besideShown }
    if (was.key !== deskKey) return
    if (besideShown && !was.beside) widenForBoard(VIEW_MIN * 2 + 120)
    else if (boardOpen && !was.board && !isMain) widenForBoard()
  }, [boardOpen, besideShown, deskKey, widenForBoard, isMain])
  const [dragging, setDragging] = useState(false)
  // Where the chat sits relative to the pane: beside it (default) or below it,
  // for when a wide page matters more than a tall transcript. Per project.
  const [savedLayout, setLayout] = useState<'side' | 'bottom'>(
    () => (localStorage.getItem(`layout:${ws.id}`) as 'side' | 'bottom') || 'side'
  )
  // The Conductor's columns are fixed (view | chat | agents): it is always beside, whatever the
  // project's other chats chose, and it has no toggle to change that.
  // Only a row without room for a tool beside a readable chat puts the tool above it.
  const layout = isMain && !uapp
    ? toolStacked
      ? 'bottom'
      : 'side'
    : uapp
      ? appNarrow && !inSplit
        ? 'bottom'
        : 'side'
      : savedLayout
  const toggleLayout = (): void => {
    const next = layout === 'side' ? 'bottom' : 'side'
    localStorage.setItem(`layout:${ws.id}`, next)
    setLayout(next)
    // Each orientation keeps its own split — a good side-by-side ratio makes a
    // terrible chat height and vice versa.
    const saved = localStorage.getItem(next === 'bottom' ? `splitv:${ws.id}` : `split:${ws.id}`)
    setRatio(
      saved
        ? Math.min(0.8, Math.max(0.2, Number(saved)))
        : next === 'bottom'
          ? 0.3
          : ws.kind === 'browser'
            ? 0.22
            : 0.55
    )
  }
  // Never in the Conductor: its columns are fixed (page | chat | agents), so "browser first"
  // (a chat floating over the page) is not one of its layouts, whatever other chats chose.
  const floating =
    !dock &&
    !isMain &&
    browserFirst &&
    pageOnDesk &&
    visible &&
    focused &&
    !hidden &&
    !inSplit &&
    !miniWanted &&
    layout === 'side' &&
    !!activeChat
  // A narrow window never squeezes the Conductor chat (review #236: 230px at the 800px window,
  // "M e s s a g e" one letter per line). The agents narrow to their compact cards first (CSS
  // minimums below), then step aside (`roomFit`); a tool goes above the chat after that
  // (`toolRoomFit`). The sidebar is never folded for room: that is the person's choice.
  // An agent opened in this project's list (the inspector's docked chat): it needs a chat's room.
  const agentOpen = useStore((s) => isMain && !!s.dock && s.dock.ws === ws.id)
  // What the inspector draws round its docked chat, measured once it is there.
  const [openChrome, setOpenChrome] = useState<number | null>(null)
  useEffect(() => {
    const say = (fold: boolean): void => {
      window.dispatchEvent(
        new CustomEvent('cove:conductor-room', { detail: { key: deskKey, fold } })
      )
    }
    // Off screen or not a Conductor: a stale fit is ignored (`agentsAside` needs `roomOn`).
    if (!roomOn) {
      say(false)
      return
    }
    const row = containerRef.current
    if (!row) return
    let raf = 0
    const measure = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const app = document.querySelector('.app')
        const auto = !!app?.classList.contains('sidebar-auto')
        const byPerson = !!app?.classList.contains('sidebar-collapsed') && !auto
        const sidebar = byPerson
          ? 0
          : parseFloat(
              getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width')
            ) || 244
        // The row's width as if the sidebar were shown: what the content's left edge has now, minus
        // what it has beside a shown sidebar (its width + 3px). Constant while the sidebar animates,
        // so a fold half-way through never reads as "no room" and drops the agents for a frame
        // (that closed an opened agent).
        const left = document.querySelector('.content')?.getBoundingClientRect().left ?? 0
        const rowW = row.getBoundingClientRect().width - stripW
        const room = byPerson ? rowW : rowW + left - (sidebar + 3)
        const split = splitRef.current
        const pad =
          conductorView && split
            ? parseFloat(getComputedStyle(split).paddingLeft) +
              parseFloat(getComputedStyle(split).paddingRight)
            : 0
        const open = conductorView && agentOpen
        let chrome: number | undefined
        if (open) {
          const desk = deskSideRef.current?.getBoundingClientRect().width ?? 0
          const slot =
            deskSideRef.current?.querySelector('.oa-chat-slot')?.getBoundingClientRect().width ?? 0
          if (desk > 0 && slot > 0) {
            chrome = Math.round(desk - slot)
            setOpenChrome((c) => (c !== null && Math.abs(c - chrome!) < 2 ? c : chrome!))
          }
        }
        const layout = open ? 'open' : conductorView ? 'full' : 'compact'
        const next: RoomFit =
          layout === 'compact'
            ? toolRoomFit(room)
            : roomFit(room, roomNeed(layout, pad, chrome ?? openChrome ?? undefined))
        setFit((f) =>
          f.collapseSidebar === next.collapseSidebar &&
          f.hideAgents === next.hideAgents &&
          !!f.stackTool === !!next.stackTool
            ? f
            : next
        )
        say(next.collapseSidebar)
      })
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(row)
    window.addEventListener('resize', measure)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', measure)
      say(false)
    }
  }, [roomOn, conductorView, deskKey, agentOpen, openChrome, stripW])
  // Not even room for Main's chat and an opened agent's: Main steps aside while the agent is open
  // (kept mounted at no width, like a floating chat: its agent lives in it). Back brings it.
  const mainAside = roomOn && conductorView && agentOpen && fit.hideAgents
  const agentsAside = roomOn && fit.hideAgents && !mainAside
  // The full view's agents stepped aside: laid out but not drawn, so an agent picked in the sidebar
  // or a receipt still opens here (its inspector needs a real size to dock the chat over).
  const deskAside = conductorView && agentsAside

  // While the floating chat is open the page moves over to make room for it
  // (FloatChat sends how much); the floating chat itself stays where it is.
  const [floatInset, setFloatInset] = useState(0)
  useEffect(() => {
    if (!floating) {
      setFloatInset(0)
      return
    }
    const on = (e: Event): void => setFloatInset(Number((e as CustomEvent<number>).detail) || 0)
    window.addEventListener('cove:float-inset', on)
    return () => window.removeEventListener('cove:float-inset', on)
  }, [floating])
  // Where the page is, for the floating chat to sit in its corner; taken away
  // while something of the app is drawn over the desk (a menu, a dialog), which
  // the floating chat would otherwise cover. A native view like the page, so it leaves in a layout
  // effect too: before the next view's own effects ask main for anything (see BrowserPane).
  useLayoutEffect(() => {
    const id = activeChat?.id
    if (!floating || !id || overlayCount > 0) {
      window.cove.floatPlace(null)
      return
    }
    const el = deskSideRef.current
    if (!el) return
    let raf = 0
    const send = (): void => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        // Over the whole desk (the page, and the simulator beside it if there
        // is one), in its bottom-right corner; from below the page's address
        // bar down, so the whole chat never covers it.
        const d = el.getBoundingClientRect()
        const bar = el
          .querySelector('.browser-toolbar, .external-pane-bar')
          ?.getBoundingClientRect()
        const top = bar && bar.bottom > d.top && bar.bottom < d.bottom ? bar.bottom + 8 : d.top
        const r = { left: d.left, top, width: d.width, height: d.bottom - top }
        if (r.width < 200 || r.height < 160) window.cove.floatPlace(null)
        else
          window.cove.floatPlace({
            chatId: id,
            rect: { x: r.left, y: r.top, w: r.width, h: r.height }
          })
      })
    }
    send()
    const ro = new ResizeObserver(send)
    ro.observe(el)
    window.addEventListener('resize', send)
    window.addEventListener('cove:layout-moved', send)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', send)
      window.removeEventListener('cove:layout-moved', send)
      window.cove.floatPlace(null)
    }
  }, [floating, activeChat?.id, overlayCount])
  const onDeskDividerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      setDragging(true)
      const move = (ev: PointerEvent): void => {
        const desk = containerRef.current?.querySelector('.desk')
        if (!desk) return
        const rect = desk.getBoundingClientRect()
        const frac = (ev.clientX - rect.left) / rect.width
        if (!Number.isFinite(frac)) return
        setDeskRatio(Math.min(0.85, Math.max(0.25, frac)))
      }
      const up = (): void => {
        setDragging(false)
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        setDeskRatio((r) => {
          localStorage.setItem(`desk:${ws.id}`, String(r))
          return r
        })
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    },
    [ws.id]
  )

  const onDividerDown = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault()
      setDragging(true)
      const container = containerRef.current
      if (!container) return
      const move = (ev: PointerEvent): void => {
        // Measure the pane+chat wrapper (the file tree lives outside it), on
        // whichever axis the layout splits. `ratio` is the chat's share; the
        // chat is the second pane, hence the inversion.
        const wrap = container.querySelector('.split-main')
        if (!wrap) return
        const rect = wrap.getBoundingClientRect()
        const share =
          layout === 'bottom'
            ? (rect.bottom - ev.clientY) / rect.height
            : shareAt(rect.right - ev.clientX, rect.width, stripW)
        if (!Number.isFinite(share)) return
        if (uapp)
          (layout === 'bottom' ? setAppShareV : setAppShare)(Math.min(0.6, Math.max(0.22, share)))
        else if (toolStacked) setStackShare(Math.min(0.8, Math.max(0.3, share)))
        else setRatio(Math.min(0.8, Math.max(0.2, share)))
      }
      const up = (): void => {
        setDragging(false)
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        if (uapp) {
          const [keep, key] =
            layout === 'bottom'
              ? ([setAppShareV, 'splitv:apps'] as const)
              : ([setAppShare, 'split:apps'] as const)
          keep((r) => {
            localStorage.setItem(key, String(r))
            return r
          })
          return
        }
        if (toolStacked) {
          setStackShare((r) => {
            localStorage.setItem(`splitv:conductor:${ws.id}`, String(r))
            return r
          })
          return
        }
        setRatio((r) => {
          localStorage.setItem(
            layout === 'bottom' ? `splitv:${ws.id}` : `split:${ws.id}`,
            String(r)
          )
          return r
        })
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
    },
    [ws.id, layout, uapp, stripW, toolStacked]
  )

  return (
    <div
      className={`workspace-view${tile ? ' in-tile' : ''}${tile?.focused ? ' tile-focused' : ''}${dock ? ' docked' : ''}${big ? ' dock-big' : ''}${big && !bigPage ? ' chat-only' : ''}`}
      data-desk={chatId ?? ws.id}
      data-link-ws={ws.id}
      data-testid={dock ? 'agent-docked-chat' : undefined}
      style={
        hidden
          ? { display: 'none' }
          : big
            ? // The modal: dock-big.css places it over the Conductor (the slot's rect waits).
              undefined
            : dock
              ? {
                  position: 'absolute',
                  left: dock.rect.x,
                  top: dock.rect.y,
                  width: dock.rect.w,
                  height: dock.rect.h,
                  zIndex: 6
                }
              : tile
                ? {
                    position: 'absolute',
                    left: tile.rect.x,
                    top: tile.rect.y,
                    width: tile.rect.w,
                    height: tile.rect.h
                  }
                : undefined
      }
      onPointerDownCapture={tile && !tile.focused ? () => focusTile(tile.index) : undefined}
    >
      {inSplit && tile ? (
        // A window of a split: minimal and unmistakable — its number, the
        // project's logo, and the session's name as the headline. The tools
        // show on hover (or while one is on), so four or eight windows read as
        // four or eight conversations, not as rows of buttons.
        <div className="workspace-toolbar tile-head">
          <span
            className="tile-grip"
            title="Drag to move this window"
            onPointerDown={(e) => chatId && onGripPointerDown(e, { ws: ws.id, chat: chatId })}
          >
            <svg viewBox="0 0 8 14" aria-hidden="true">
              <circle cx="2" cy="2" r="1.1" />
              <circle cx="6" cy="2" r="1.1" />
              <circle cx="2" cy="7" r="1.1" />
              <circle cx="6" cy="7" r="1.1" />
              <circle cx="2" cy="12" r="1.1" />
              <circle cx="6" cy="12" r="1.1" />
            </svg>
          </span>
          <span className="tile-num" title={`⌘${tile.index + 1}`}>
            {tile.index + 1}
          </span>
          <span className="tile-project-icon" title={ws.name}>
            {uapp ? (
              <AppTile app={uapp} size={18} />
            ) : (
              <ProjectIcon icon={projectIcon} kind={ws.kind} size={18} />
            )}
          </span>
          <span
            className="tile-name"
            title={`${ws.name} › ${activeChat?.title || 'New chat'} · Drag to move this window`}
            onPointerDown={(e) => chatId && onGripPointerDown(e, { ws: ws.id, chat: chatId })}
          >
            <span className="tile-chat">{activeChat?.title || 'New chat'}</span>
            <span className="tile-project">{uapp ? 'Your agent' : ws.name}</span>
          </span>
          {/* Holding ⌘: which key goes here. */}
          <span className="tile-hint" aria-hidden="true">
            ⌘{tile.index + 1}
          </span>
          <span className="tile-tools">
            {/* The chat's own ⋯ menu lands here (EasyChat, through a portal). */}
            <span className="toolbar-chat-slot" data-chat-slot={chatId ?? ws.id} />
            {meets ? null : uapp ? (
              <AppActions
                app={uapp}
                chat={miniWanted ? { on: tileChat, set: setTileChat } : undefined}
              />
            ) : (
              <>
            {ws.kind !== 'browser' && (
              <button
                className={`toolbar-btn toolbar-icon ${tabCls('files', tabsOpen.files)}`}
                {...tabProps('files', 'Files')}
                aria-pressed={tabsOpen.files}
                title="Files · ⌥-click: open beside"
                aria-label="Files"
              >
                <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5H13c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z" />
                </svg>
              </button>
            )}
            {/* No room for three icons here: one stands for the pane and wears the view it shows
                (the pane's title changes it); closed, it opens Todo. */}
            <button
              className={`toolbar-btn toolbar-icon ${tabCls('board', boardOpen)}`}
              {...tabProps('board', boardName(tileView), tileView)}
              aria-pressed={boardOpen}
              title={`${boardName(tileView)} · ⌥-click: open beside`}
            >
              {tileView === 'todo' ? (
                <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                  <path d={TAB_LOOK.board.path} />
                </svg>
              ) : (
                <BuiltinAppIcon id={tileView} className="toolbar-ic" />
              )}
            </button>
            {!plain && (
              <button
                className={`toolbar-btn toolbar-icon ${tabCls('term', termOpen)}`}
                {...tabProps('term', 'Terminal')}
                aria-pressed={termOpen}
                title="Terminal (⌃`) · ⌥-click: open beside"
                aria-label="Terminal"
              >
                <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2.4 3.4h11.2c.6 0 1 .4 1 1v7.2c0 .6-.4 1-1 1H2.4c-.6 0-1-.4-1-1V4.4c0-.6.4-1 1-1zM4.6 6.6l2 1.6-2 1.6M8.2 9.9h3" />
                </svg>
              </button>
            )}
            <button
              className={`toolbar-btn toolbar-icon ${tabCls('browser', browserOpen)}`}
              {...tabProps('browser', 'Browser')}
              aria-pressed={browserOpen}
              title={browserOpen ? 'Hide the browser' : 'Browser · ⌥-click: open beside'}
              aria-label="Browser"
            >
              <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                <circle cx="8" cy="8" r="6.2" />
                <path d="M1.8 8h12.4M8 1.8c1.8 1.7 2.7 3.8 2.7 6.2S9.8 12.5 8 14.2C6.2 12.5 5.3 10.4 5.3 8S6.2 3.5 8 1.8z" />
              </svg>
            </button>
              </>
            )}
            {tile.count <= 3 && !tile.zoomed && (
              <button
                className="toolbar-btn toolbar-icon"
                title={tile.orient === 'col' ? 'Side by side' : 'Stack'}
                aria-label={
                  tile.orient === 'col' ? 'Put the windows side by side' : 'Stack the windows'
                }
                onClick={() => setSplitOrient(tile.orient === 'col' ? 'row' : 'col')}
              >
                <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="2" y="2.5" width="12" height="11" rx="1.6" />
                  {tile.orient === 'col' ? <path d="M8 2.5v11" /> : <path d="M2 8h12" />}
                </svg>
              </button>
            )}
            <button
              className="toolbar-btn toolbar-icon"
              title={tile.zoomed ? 'Back to the split (⌘⇧↩)' : 'Full size (⌘⇧↩)'}
              aria-label={tile.zoomed ? 'Back to the split' : 'Full size'}
              onClick={() => zoomTile(tile.zoomed ? null : tile.index)}
            >
              <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                {tile.zoomed ? (
                  <path d="M13.5 6.5h-4v-4M2.5 9.5h4v4M9.5 6.5l4-4M6.5 9.5l-4 4" />
                ) : (
                  <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />
                )}
              </svg>
            </button>
          </span>
          <button
            className="toolbar-btn toolbar-icon tile-close"
            title="Take off screen (⌘W) — it keeps running"
            aria-label="Take this window off screen"
            onClick={() => closeTile(tile.index)}
          >
            <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      ) : big ? (
        <DockBigHead
          title={activeChat?.title || 'Agent'}
          page={bigPage}
          onClose={() => useStore.getState().setDockBig(null)}
          onFull={() => {
            // What Open as full chat does: leave the Conductor for the normal full chat.
            useStore.getState().setDockBig(null)
            useStore.getState().selectChat(ws.id, chatId!)
          }}
        />
      ) : dock ? null : uapp ? (
        <AppBar app={uapp} />
      ) : (
        // A chat with no project (`plain`) gets the same bar, without what only a
        // project has (Files, Todo, its name, path and branch): it is where the
        // Browser button and the Side by side / Browser first switch live.
        <div className={`workspace-toolbar${plain ? ' plain-toolbar' : ''}`}>
          {/* The project's name leads; its tabs stand in the strip beside the pane (below). Chats have only
              the Browser, and one icon is not worth a strip. */}
          {plain && tabButton('browser')}
          {DESK_TABS.filter(
            (t) =>
              tabsOpen[t] &&
              (t !== 'board' || boardPicked === 'todo') &&
              !stripApps.builtins.includes(t)
          ).map((t) => (
            <button
              key={t}
              className="toolbar-btn"
              onClick={() => setAppAdded(t, true, true)}
              title={`Keep ${TAB_LOOK[t].name} in the bar`}
            >
              Keep {TAB_LOOK[t].name} in the bar
            </button>
          ))}
          {plain ? (
            <>
              <span className="workspace-title" title={activeChat?.title || 'New chat'}>
                {activeChat?.title || 'New chat'}
              </span>
              {activeChat?.archivedAt != null && <ArchivedChip chatId={activeChat.id} />}
            </>
          ) : ws.kind === 'browser' ? (
            <>
              <span className="workspace-title">{site.title || hostOf(site.url) || 'New tab'}</span>
              <span className="workspace-path">{site.url}</span>
            </>
          ) : (
            <>
              {/* Whose desk this is, at a glance — the project's own icon. */}
              <span className="tile-project-icon" title={ws.name}>
                <ProjectIcon icon={projectIcon} kind={ws.kind} size={18} />
              </span>
              <span className="workspace-title">{ws.name}</span>
              {/* Which conversation is on screen, so a glance at the top says
                where you are, not only which project. */}
              {activeChat && !isMain && (
                <>
                  <span className="workspace-crumb" aria-hidden="true">
                    ›
                  </span>
                  <span className="workspace-chat" title={activeChat.title || 'New chat'}>
                    {activeChat.title || 'New chat'}
                  </span>
                  {activeChat.archivedAt != null && <ArchivedChip chatId={activeChat.id} />}
                </>
              )}
              {/* A Conductor's own name and menu are on its chat card's header (below), not
                repeated here: the toolbar names the project like any other. */}
              <span className="workspace-path" title={ws.path}>
                {ws.path}
              </span>
              {branch && (
                <span className="workspace-branch-wrap">
                  <button
                    ref={branchChipRef}
                    className="workspace-branch"
                    title={`On git branch ${branch} — click to switch`}
                    onClick={() => {
                      setBranchErr(null)
                      setBranchMenu((v) => !v)
                    }}
                  >
                    ⎇ {branch}
                    <span className="workspace-branch-caret">▾</span>
                  </button>
                  {branchMenu && (
                    <BranchMenu
                      cwd={ws.path}
                      anchor={branchChipRef.current}
                      pickDisabledInWorktree
                      onClose={() => setBranchMenu(false)}
                      onPick={async (b) => {
                        const r = await window.cove.gitCheckout(ws.path, b)
                        if (r.ok) {
                          setBranchMenu(false)
                          setBranchErr(null)
                          refreshBranch()
                        } else {
                          setBranchErr(r.error || 'Could not switch branch')
                        }
                      }}
                    />
                  )}
                  {branchErr && <span className="workspace-branch-err">{branchErr}</span>}
                </span>
              )}
            </>
          )}
          {/* A site attached to this project that is not one of our dev servers —
            the chip was only ever about localhost, so a project sitting on a
            real site said nothing at all up here. */}
          {/* Showing a local document (PDF/image): name the file so you know what's
            in the pane, not a bare "page". Shown regardless of a dev server. */}
          {/* An opened PDF/image is a file:// page in the native pane, which paints
            OVER the pane's own ✕ — so the doc chip in the toolbar (which the native
            view can never cover) is the reliable control. The NAME opens the pane
            AND navigates it to this document (never "whatever the pane last
            showed" — that opened localhost while the chip named a PDF); the ✕
            closes the pane. */}
          {ws.kind !== 'browser' && docName && (
            <span className="workspace-server attached workspace-doc">
              <button
                className="workspace-doc-open"
                title={`Show ${docName}`}
                onClick={() => openUrl(ws.id, docUrl, false, chatId)}
              >
                <span className="workspace-doc-icon">📄</span>
                <span className="workspace-doc-name">{docName}</span>
              </button>
              {browserOpen && (
                <button
                  className="workspace-doc-close"
                  title={`Close ${docName}`}
                  onClick={() => toggleBrowser(ws.id, browserOpen, chatId)}
                >
                  ✕
                </button>
              )}
            </span>
          )}
          {ws.kind !== 'browser' && !docName && ports.length === 0 && attachedUrl && !signInAsked && (
            <span className="workspace-server attached" title={attachedUrl}>
              <span className="workspace-server-dot" />
              {hostOf(attachedUrl) || 'page'}
            </span>
          )}
          {ws.kind !== 'browser' && ports.length > 0 && (
            <button
              className="workspace-server"
              title={`Open localhost:${ports[ports.length - 1]} in the preview`}
              onClick={() => openPreview(ws.id, ports[ports.length - 1], chatId)}
            >
              <span className="workspace-server-dot" />
              localhost:{ports[ports.length - 1]}
              <span className="workspace-server-open">Open preview</span>
            </button>
          )}
          <div className="workspace-toolbar-spacer" />
          {/* What the conversation on screen puts up here: its Images button
            (EasyChat fills this through a portal). */}
          <div className="toolbar-chat-slot" data-chat-slot={chatId ?? ws.id} />
          {/* ✂ Snip lives ON the pane now (browser omnibar / simulator chrome), not
            here — closer to what you're snipping and more intuitive. */}
          {/* A code project's preview reveals itself when the agent navigates, and
            normally closes from the pane's own ✕. But the native page paints
            ABOVE all HTML, so a mis-bounded agent-opened view can cover its own
            toolbar — leaving no way to close it. This close lives up here in the
            workspace toolbar, which the native view can never reach, so there is
            always a way out. Shown only when the browser is the visible surface. */}
          {/* The preview pane's close ✕ lives ON the pane, in its own omnibar
            (BrowserPane) — where a close belongs and where you look for it. No
            duplicate up here. The omnibar always renders (web pages and PDFs
            alike), and the settle re-sync keeps the native view from ever painting
            over it, so that ✕ is always present and clickable. */}
          {ws.kind === 'browser' && (
            <button
              className={`toolbar-btn ${browserOpen ? 'on' : ''}`}
              onClick={() => toggleBrowser(ws.id, browserOpen, chatId)}
            >
              {browserOpen ? 'Hide preview' : 'Show preview'}
            </button>
          )}
          {/* Where the chat sits is a view control, so it belongs here with the
            others rather than among the New chat pills. The glyph shows the
            arrangement you would move to; no label, it is not worth a word. */}
          {/* Not in the Conductor: its columns are fixed, so neither layout applies there. */}
          {pageOnDesk && !inSplit && !mini && layout === 'side' && !isMain && (
            <div className="desk-mode-switch" role="group" aria-label="Chat layout">
              {/* Two glyphs, like the other toolbar buttons: the chat in a column
                  beside the page, or a small chat floating on a page that fills it. */}
              <button
                className={`toolbar-btn toolbar-icon ${!browserFirst ? 'on' : ''}`}
                onClick={() => setBrowserFirst(false)}
                aria-pressed={!browserFirst}
                aria-label="Side by side"
                title="Side by side: the chat beside the page (⌘⇧B)"
              >
                <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" />
                  <path d="M10 2.8v10.4" />
                </svg>
              </button>
              <button
                className={`toolbar-btn toolbar-icon ${browserFirst ? 'on' : ''}`}
                onClick={() => setBrowserFirst(true)}
                aria-pressed={browserFirst}
                aria-label="Browser first"
                title="Browser first: the page fills the window, the chat floats over it (⌘⇧B)"
              >
                <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" />
                  <rect x="9.2" y="8.6" width="3.4" height="3" rx="1" className="toolbar-ic-fill" />
                </svg>
              </button>
            </div>
          )}
          {/* Not in the Conductor (the full view or beside a page): its columns are fixed (view |
            chat | agents), so "move the chat below" does nothing there. */}
          {paneOpen && !mini && !floating && !isMain && (
            <button
              className="toolbar-btn toolbar-icon tile-layout-toggle"
              onClick={toggleLayout}
              title={
                layout === 'side'
                  ? 'Move the chat below the page (full-width preview)'
                  : 'Move the chat beside the page'
              }
            >
              {layout === 'side' ? '⬓' : '◨'}
            </button>
          )}
        </div>
      )}
      {/* The chat stays mounted (stable position) whether or not the browser is
          open, so toggling the preview never disturbs the conversation. */}
      <div ref={containerRef} className="content-split">
        {/* The tabs stand right beside the pane they open: panes open on the left. Always here, a
            pane open or not, so an icon never moves. */}
        {tabStrip && (
          <div className="desk-tabs" role="group" aria-label="Panes">
            <StripReorder
              items={stripShown.map((entry): StripItem => {
                if (entry.kind === 'own') {
                  const a = entry.app
                  return {
                    id: a.id,
                    glyph: <AppTile app={a} size={24} />,
                    button: (
                      <button
                        className={`toolbar-btn toolbar-icon ${stripAppId === a.id ? 'on' : ''}`}
                        aria-label={a.name}
                        title={a.name}
                        aria-pressed={stripAppId === a.id}
                        data-strip-app={a.id}
                        onClick={() => {
                          for (const t of DESK_TABS) if (tabsOpen[t]) closeTab(t)
                          setBeside(null)
                          setStripAppId(stripAppId === a.id ? null : a.id)
                        }}
                        onContextMenu={(e) => {
                          e.preventDefault()
                          showLocalMenu(e.clientX, e.clientY, [
                            ...moveItems(e),
                            { label: 'Remove from Your agents', run: () => setAppAdded(a.id, false) }
                          ])
                        }}
                      >
                        <AppTile app={a} size={24} />
                      </button>
                    )
                  }
                }
                const b = entry.app
                return {
                  id: b.id,
                  // The desk's tabs have their own glyphs in the strip: carry the same one.
                  glyph:
                    b.id === 'contacts' || b.id === 'builds' ? (
                      <BuiltinAppIcon id={b.id} className="toolbar-ic" />
                    ) : (
                      <svg className="toolbar-ic" viewBox="0 0 16 16" aria-hidden="true">
                        <path d={TAB_LOOK[b.id].path} />
                      </svg>
                    ),
                  button:
                    b.id === 'contacts' || b.id === 'builds' ? viewButton(b.id) : tabButton(b.id)
                }
              })}
              onMove={moveInStrip}
            />
            {/* Temporary tools are available without changing the saved ordered list. */}
            {DESK_TABS.filter(
              (t) =>
                !stripApps.builtins.includes(t) &&
                tabsOpen[t] &&
                (t !== 'board' || boardPicked === 'todo') &&
                (ws.kind !== 'browser' || (t !== 'files' && t !== 'browser'))
            ).map((t) => tabButton(t))}
            {boardOpen &&
              boardPicked !== 'todo' &&
              !stripApps.builtins.includes(boardPicked) &&
              viewButton(boardPicked)}
            <button
              className="toolbar-btn toolbar-icon"
              aria-label="Add agents and tools"
              title="Add agents and tools"
              onClick={showApps}
            >
              +
            </button>
          </div>
        )}
        {filesOpen && !treeInDesk && !dock && ws.kind !== 'browser' && (
          <div className="files-side" style={{ flexBasis: filesWidth }}>
            <FileTree cwd={filesRoot} workspaceId={ws.id} />
            <div className="files-divider" onPointerDown={onFilesDividerDown} />
          </div>
        )}
        {/* Sits between the tree and the chat: a file you click on the left opens
            next to it, rather than across the window. Chat keeps the far side. */}
        <div
          ref={splitRef}
          className={`split-main ${layout === 'bottom' && !conductorView ? 'vert' : ''} ${conductorView ? 'conductor' : ''}${uapp ? ' uapp-desk' : ''}`}
        >
          {/* A hidden desk (a busy or recent chat kept alive) shows no panes:
              its page stays in main, and its simulator is found again when it
              comes back on screen. */}
          {/* Main with nothing on its desk but the file tree: the desk stays, hidden, so the agents
              list kept in it is not built again when the tree closes (`deskKept`). */}
          {(paneOpen || deskKept) && !hidden && !mini && (
            <>
              {/* The desk. One card is the working surface — the page you're on or
                the file you opened — and the simulator is a second card beside
                it rather than something that pushes the first one out. The
                painting behind them shows wherever a card doesn't reach. */}
              <div
                className={`split-side desk${besideEl && besideBelow ? ' beside-below' : ''}`}
                ref={deskSideRef}
                inert={deskAside}
                style={
                  deskKept
                    ? { display: 'none' }
                    : deskAside
                      ? { position: 'absolute', inset: 0, visibility: 'hidden' }
                    : bigPage
                      ? // The page takes what the chat beside it leaves (dock-big.css).
                        { flexBasis: 0, flexGrow: 1, minWidth: 0 }
                      : floating
                        ? {
                            flexBasis: '100%',
                            paddingRight: floatInset,
                            transition: 'padding-right 0.45s cubic-bezier(0.32, 0.72, 0, 1)'
                          }
                        : {
                            flexBasis: conductorView
                              ? 0
                              : appSolo
                                ? '100%'
                                : paneBasis(chatShare, layout === 'side' ? stripW : 0),
                            // Beside the Conductor chat a page or To-dos keep a usable width too.
                            // `toolRoomFit` makes sure the row has room for both.
                            ...(toolStacked
                              ? { minHeight: 'min(160px, 35%)' }
                              : cdCompact
                                ? {
                                    minWidth: `min(${TOOL_MIN}px, 100%)`,
                                    maxWidth: `max(${TOOL_MIN}px, calc(100% - ${CHAT_MIN + DIVIDER_W}px))`
                                  }
                                : {}),
                            // The agents take what the chat leaves, never less than their minimum.
                            ...(conductorView
                              ? {
                                  flexGrow: 1,
                                  // 360, but in a window too small for both columns the agents give way
                                  // down to AGENTS_FLOOR, where they show the compact cards (slimAgents).
                                  // An opened agent is a chat of its own: its pane keeps a chat's room
                                  // (`openPaneMin`), and Main beside it keeps CHAT_MIN or steps aside.
                                  minWidth:
                                    agentOpen && conductorView
                                      ? `min(100%, ${openPaneMin(openChrome ?? undefined)}px)`
                                      : `max(${AGENTS_FLOOR}px, min(${AGENTS_MIN}px, calc(100% - ${CHAT_MIN}px)))`
                                }
                              : {})
                          }
                }
              >
                {conductorView && !floating && !mainAside && (
                  <ConductorSplitHandle
                    chatRef={chatColRef}
                    splitRef={splitRef}
                    onChange={setChatPx}
                  />
                )}
                {(surface || uapp || deskKept) && (
                  <div
                    className="desk-card"
                    style={
                      besideEl
                        ? { flex: '1 1 0', minWidth: 0 }
                        : {
                            flexBasis:
                              simOpen && !uapp && !boardOpen && !conductorView && !bigPage
                                ? `${deskRatio * 100}%`
                                : '100%'
                          }
                    }
                  >
                    {cdPanel && (
                      <Activity mode={conductorView ? 'visible' : 'hidden'}>{cdPanel}</Activity>
                    )}
                    {!conductorView && uapp?.agent && !meets && <AppAgentStrip app={uapp} />}
                    {!conductorView && surface}
                  </div>
                )}
                {/* A second pane, opened beside the tab with ⌥-click or "Open beside". */}
                {besideEl && (
                  <div
                    className="desk-card desk-card-beside"
                    data-beside={beside ?? undefined}
                    style={{ flex: '1 1 0', minWidth: 0 }}
                  >
                    {besideEl}
                  </div>
                )}
                {surface && simOpen && !uapp && !boardOpen && !conductorView && !bigPage && (
                  <div
                    className={`desk-divider ${dragging ? 'dragging' : ''}`}
                    onPointerDown={onDeskDividerDown}
                    role="separator"
                  />
                )}
                {/* The list takes the whole desk while it's open. Sharing it with
                  the simulator squeezed the list to ~200px, which is too narrow
                  to read an item in, let alone open one. */}
                {simOpen && !uapp && !boardOpen && !conductorView && !bigPage && (
                  <div
                    className="desk-card desk-card-sim"
                    style={{ flexBasis: surface ? `${(1 - deskRatio) * 100}%` : '100%' }}
                  >
                    <SimulatorPane
                      visible={paneVisible}
                      workspaceId={ws.id}
                      chatId={activeChatId ?? undefined}
                      onFloat={() => {
                        if (activeChatId)
                          localStorage.removeItem(`cove.simFloatOff:${activeChatId}`)
                        localStorage.setItem(`simOpen:${deskKey}`, '0')
                        setSimOpen(false)
                      }}
                      onClose={() => {
                        localStorage.setItem(`simOpen:${deskKey}`, '0')
                        setSimOpen(false)
                        // Closed means closed: the floating preview stays away too.
                        if (activeChatId)
                          void window.cove
                            .simForChat?.(activeChatId)
                            .then((u) => dismissSimFloat(activeChatId, `${u ?? ''}|`))
                        // The phone's mirror follows: closed here is closed there.
                        if (activeChatId) void window.cove.simNoteClosed?.(activeChatId)
                      }}
                      // No simulator of this project's own: forget that it ever
                      // had a pane rather than reopening it on every visit.
                      onNothingToShow={() => {
                        localStorage.setItem(`simOpen:${deskKey}`, '0')
                        setSimOpen(false)
                      }}
                    />
                  </div>
                )}
              </div>
              {!floating && !big && !deskKept && !deskAside && !appSolo && (
                <div
                  className={`split-divider ${layout === 'bottom' ? 'horiz' : ''} ${dragging ? 'dragging' : ''}`}
                  onPointerDown={onDividerDown}
                  role="separator"
                />
              )}
            </>
          )}
          <div
            ref={chatColRef}
            className={`split-side split-side-chat ${floating ? 'floating' : ''}${conductorView ? ' cd-wide' : ''}${cdCompact ? ' cd-beside' : ''}`}
            data-aside={mainAside ? 'true' : undefined}
            style={
              floating || mainAside || appSolo
                ? // Still mounted (its agent lives here), out of the way.
                  {
                    flexBasis: 0,
                    width: 0,
                    minWidth: 0,
                    minHeight: 0,
                    overflow: 'hidden',
                    ...(mainAside ? { border: 0, boxShadow: 'none', flexGrow: 0 } : {})
                  }
                : {
                    flexBasis: conductorView
                      ? agentsAside
                        ? '100%'
                        : chatPx !== null
                          ? `${chatPx}px`
                          : '42%'
                      : paneOpen && !hidden && !mini
                        ? chatBasis(chatShare, layout === 'side' ? stripW : 0)
                        : '100%',
                    // Never squeezed: the agents give way first (`roomFit`).
                    ...(conductorView || cdCompact ? { minWidth: `min(${CHAT_MIN}px, 100%)` } : {}),
                    ...(toolStacked ? { minHeight: 'min(260px, 60%)' } : {}),
                    ...(conductorView && agentsAside ? { maxWidth: 'none' } : {}),
                    // An opened agent is a chat: Main's width (dragged wide earlier, kept per
                    // Mac) gives way down to CHAT_MIN so the agent's pane keeps `openPaneMin`.
                    // The CSS cap only left the list's 360px, and the pane's own minimum then
                    // pushed it past the window's edge (2026-12-07, "why does the browser cut?").
                    ...(conductorView && agentOpen && !agentsAside
                      ? {
                          maxWidth: `max(min(${CHAT_MIN}px, 100%), calc(100% - ${openPaneMin(openChrome ?? undefined)}px))`
                        }
                      : {})
                  }
            }
          >
            {/* Each chat keeps its own mounted <EasyChat> (and its agent). Only the
              active one is shown; busy siblings stay mounted but hidden so their
              turn keeps streaming. Stable key per chat → switching never remounts,
              so it never tears down a running session. */}
            {isMain && (
              // Whose Conductor this is (2026-12-01: with several open, a bare "Conductor" said
              // nothing): the project's tile and name, then "Conductor" quieter. The title is the
              // Conductor's menu (Conductor Settings… · Remove Conductor…, #249).
              <div className="cd-mainhead" data-testid="conductor-mainhead">
                <button
                  type="button"
                  className="cd-mainhead-title"
                  data-testid="crumb-conductor"
                  title={`${ws.name} Conductor: settings, remove`}
                  aria-haspopup="menu"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect()
                    window.cove.conductorCardMenu(ws.id, 'view', { x: r.left, y: r.bottom + 4 })
                  }}
                >
                  <ProjectTile icon={projectIcon} kind={ws.kind} className="cd-mainhead-icon" />
                  <span className="cd-mainhead-name">{ws.name}</span>
                  <span className="cd-mainhead-role">
                    <span aria-hidden="true">·</span> Conductor
                  </span>
                  <svg
                    className="cd-mainhead-caret"
                    width="8"
                    height="8"
                    viewBox="0 0 8 8"
                    aria-hidden="true"
                  >
                    <path
                      d="M1.5 3l2.5 2.5L6.5 3"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.3"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                </button>
                <AutoAllowChip workspaceId={ws.id} />
              </div>
            )}
            {activeChat && (
              <div className="chat-mount" style={{ display: 'flex' }}>
                <EasyChat
                  cwd={activeChat.cwd ?? ws.path}
                  workspaceId={ws.id}
                  chatId={activeChat.id}
                  initialSessionId={activeChat.claudeSessionId}
                  browserProject={ws.kind === 'browser'}
                  visible={visible}
                  focused={focused}
                  slotKey={inSplit ? 'tile' : 'desk'}
                  floating={floating}
                  conductorMain={isMain}
                  hint={uapp ? (doneByAgent(uapp) ? 'Ask your agent…' : 'Change this agent…') : undefined}
                  hintShort={uapp && doneByAgent(uapp) ? 'Ask…' : 'Edit…'}
                  asks={uapp && runsItself(uapp) ? { says: `${uapp.name} works by itself, beside this chat. When it wants to send something, the question comes here.` } : uapp && doneByAgent(uapp) ? (agentOf(uapp)?.does[0] ?? true) : undefined}
                  working={uapp?.working}
                  onNeedsYou={uapp ? setChatAsks : undefined}
                />
              </div>
            )}
            {/* The folder has no conversation of its own (its chats are all on
                branches, or it has none): the message box, rather than a blank
                page with nothing to type into. Chats (`plain`) has App's start
                surface for this instead. */}
            {ws.kind !== 'browser' &&
              !plain &&
              chats !== undefined &&
              !activeRun &&
              !activeChat && (
                <div className="empty-state ss project-empty-ask" data-testid="project-start">
                  <div className="ss-wrap">
                    <StartAsk
                      autoFocus={visible && focused}
                      placeholder={`Ask anything in ${ws.name}…`}
                      note={`Starts a chat in ${ws.name}. It can read and write files, browse and run things on your Mac.`}
                      onSend={(text) => {
                        void newChat(ws.id).then(() =>
                          setTimeout(
                            () =>
                              window.dispatchEvent(
                                new CustomEvent('cove:work-on', {
                                  detail: { workspaceId: ws.id, text }
                                })
                              ),
                            600
                          )
                        )
                      }}
                    />
                  </div>
                </div>
              )}
            {activeRun && focused && <RoutineRunView routine={activeRun} />}
          </div>
        </div>
        {/* Stepping aside keeps the column mounted (no width): taking it out made every Files open and close
            mount or unmount the whole agent list (53 agents: Files close 190 → 480 ms). */}
        {isMain && !agentsHidden && !hidden && !dock && (
          <Activity mode={cdCompact ? 'visible' : 'hidden'}>
            <ConductorCompactColumn workspaceId={ws.id} aside={agentsAside} live={visible} />
          </Activity>
        )}
      </div>
      {!!activeChatId &&
        (dock ? true : !simOpen) &&
        !mini &&
        !hidden &&
        paneVisible &&
        (focused || !!dock) && (
          <SimulatorFloat key={activeChatId} chatId={activeChatId} workspaceId={ws.id} active />
        )}
      {mini && tile && !(uapp && chatAsks) && (
        <MiniPane
          deskId={chatId ?? ws.id}
          tile={tile}
          kind={
            simOpen && !uapp && (!surface || boardOpen || miniShows === 'sim') ? 'sim' : 'surface'
          }
          both={!!surface && simOpen && !boardOpen && !uapp}
          onlyPane={!!uapp}
          mark={(uapp || stripApp) && <AppTile app={(uapp || stripApp)!} size={16} />}
          onShow={setMiniShows}
          surfaceLabel={
            uapp
              ? uapp.name
              : stripApp
                ? stripApp.name
              : termOpen
              ? 'Terminal'
              : boardOpen
                ? boardName(boardPicked)
                : openFilePath
                  ? openFilePath.split('/').pop() || 'File'
                  : docName || (!signInAsked && hostOf(attachedUrl || paneUrl)) || 'Browser'
          }
          onBig={() => zoomTile(tile.index)}
          onClose={(which) => {
            if (which === 'sim') {
              localStorage.setItem(`simOpen:${deskKey}`, '0')
              setSimOpen(false)
              if (activeChatId) void window.cove.simNoteClosed?.(activeChatId)
            } else if (stripApp) {
              setStripAppId(null)
            } else if (termOpen) {
              localStorage.setItem(`termOpen:${deskKey}`, '0')
              setTermOpen(false)
            } else if (boardOpen) {
              localStorage.setItem(`boardOpen:${deskKey}`, '0')
              setBoardOpen(false)
            } else if (openFilePath) closeFile(ws.id, chatId)
            else toggleBrowser(ws.id, true, chatId)
          }}
          sim={
            simOpen && !boardOpen ? (
              <SimulatorPane
                mini
                visible={paneVisible}
                workspaceId={ws.id}
                chatId={activeChatId ?? undefined}
                onClose={() => {
                  localStorage.setItem(`simOpen:${deskKey}`, '0')
                  setSimOpen(false)
                  if (activeChatId) void window.cove.simNoteClosed?.(activeChatId)
                }}
                onNothingToShow={() => {
                  localStorage.setItem(`simOpen:${deskKey}`, '0')
                  setSimOpen(false)
                }}
              />
            ) : null
          }
        >
          {surface}
        </MiniPane>
      )}
    </div>
  )
})

/** The desk's tabs as they look in the strip. A new pane is one more entry here (and in DeskTab). */
const TAB_LOOK: Record<DeskTab, { name: string; title: string; cls: string; path: string }> = {
  files: {
    name: 'Files',
    title: 'Files · ⌥-click: open beside',
    cls: 'tile-files-btn',
    path: 'M1.8 4.2c0-.7.5-1.2 1.2-1.2h3l1.4 1.5H13c.7 0 1.2.5 1.2 1.2v6.1c0 .7-.5 1.2-1.2 1.2H3c-.7 0-1.2-.5-1.2-1.2z'
  },
  board: {
    name: 'Todo',
    title: "Todo: what's left, and what the agent finished · ⌥-click: open beside",
    cls: 'tile-todo-btn',
    path: 'M2.2 4.3l1.3 1.3 2.2-2.4M8 4.5h5.8M2.2 10.3l1.3 1.3 2.2-2.4M8 10.5h5.8'
  },
  term: {
    name: 'Terminal',
    title: "Terminal: your own shell in this chat's folder (⌃`) · ⌥-click: open beside",
    cls: 'tile-term-btn',
    path: 'M2.4 3.4h11.2c.6 0 1 .4 1 1v7.2c0 .6-.4 1-1 1H2.4c-.6 0-1-.4-1-1V4.4c0-.6.4-1 1-1zM4.6 6.6l2 1.6-2 1.6M8.2 9.9h3'
  },
  browser: {
    name: 'Browser',
    title: 'Browser · ⌥-click: open beside',
    cls: 'tile-browser-btn',
    path: 'M14.2 8A6.2 6.2 0 1 1 1.8 8a6.2 6.2 0 0 1 12.4 0zM1.8 8h12.4M8 1.8c1.8 1.7 2.7 3.8 2.7 6.2S9.8 12.5 8 14.2C6.2 12.5 5.3 10.4 5.3 8S6.2 3.5 8 1.8z'
  }
}

/** Narrower than this, a window of a split shows its page or simulator as a mini. */
export const MINI_BELOW = 900

/** Narrower than this, an app and its chat stand one above the other. */
const APP_SIDE_MIN = 780

type Corner = 0 | 1 | 2 | 3
interface MiniGeom {
  corner: Corner
  w: number
  h: number
  small: boolean
}
const MINI_TOP = 56 // below the window's header
const MINI_BOTTOM = 132 // above the composer
const MINI_MARGIN = 12

/**
 * The page or simulator of a narrow window, as a mini inside that window — like
 * picture-in-picture, but it never leaves the chat it belongs to, so whose it
 * is cannot be in doubt. Snaps to the window's corners, resizes from its inner
 * corner, shrinks to a chip, and ⤢ shows it big (the window goes full size and
 * the pane docks beside the chat). The page inside is the desktop layout scaled
 * down (BrowserPane fits 1280px to whatever width it has).
 */
function MiniPane({
  deskId,
  tile,
  kind,
  both,
  onlyPane = false,
  mark,
  onShow,
  surfaceLabel,
  onBig,
  onClose,
  sim,
  children
}: {
  deskId: string
  tile: DeskTile
  kind: 'surface' | 'sim'
  both: boolean
  /** The pane is what this window is for: it can be made small, not closed. */
  onlyPane?: boolean
  /** The surface's own icon, instead of the browser's globe (an app). */
  mark?: React.ReactNode
  onShow: (k: 'surface' | 'sim') => void
  surfaceLabel: string
  onBig: () => void
  onClose: (which: 'surface' | 'sim') => void
  sim: React.ReactNode
  children: React.ReactNode
}): React.JSX.Element {
  const key = `mini:${deskId}:${kind}`
  const fallback = (): MiniGeom =>
    kind === 'sim'
      ? { corner: 1, w: 210, h: 430, small: false }
      : { corner: 1, w: 380, h: 270, small: false }
  const [geom, setGeom] = useState<MiniGeom>(() => {
    try {
      const g = JSON.parse(localStorage.getItem(key) || 'null') as MiniGeom | null
      return g && typeof g.w === 'number' ? g : fallback()
    } catch {
      return fallback()
    }
  })
  const [seenKey, setSeenKey] = useState(key)
  if (seenKey !== key) {
    setSeenKey(key)
    try {
      const g = JSON.parse(localStorage.getItem(key) || 'null') as MiniGeom | null
      setGeom(g && typeof g.w === 'number' ? g : fallback())
    } catch {
      setGeom(fallback())
    }
  }
  const save = (g: MiniGeom): void => {
    setGeom(g)
    localStorage.setItem(key, JSON.stringify(g))
  }
  const enterOverlay = useStore((s) => s.enterOverlay)
  const exitOverlay = useStore((s) => s.exitOverlay)
  const [drag, setDrag] = useState<{ x: number; y: number; near: Corner } | null>(null)

  const W = tile.rect.w
  const H = tile.rect.h
  const w = Math.max(160, Math.min(geom.w, W - MINI_MARGIN * 2))
  const h = Math.max(140, Math.min(geom.h, H - MINI_TOP - MINI_BOTTOM + 40))
  const at = (c: Corner, ww: number, hh: number): { x: number; y: number } => ({
    x: c % 2 ? W - ww - MINI_MARGIN : MINI_MARGIN,
    y: c < 2 ? MINI_TOP : Math.max(MINI_TOP, H - hh - MINI_BOTTOM)
  })
  const home = at(geom.corner, w, h)

  const onHeadDown = (e: React.PointerEvent): void => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return
    e.preventDefault()
    const dx = e.clientX - home.x
    const dy = e.clientY - home.y
    enterOverlay()
    let last = { x: home.x, y: home.y, near: geom.corner }
    const move = (ev: PointerEvent): void => {
      const x = Math.max(4, Math.min(W - w - 4, ev.clientX - dx))
      const y = Math.max(MINI_TOP - 10, Math.min(H - h - 4, ev.clientY - dy))
      const near = ((x + w / 2 > W / 2 ? 1 : 0) + (y + h / 2 > H / 2 ? 2 : 0)) as Corner
      last = { x, y, near }
      setDrag(last)
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      setDrag(null)
      exitOverlay()
      save({ ...geom, corner: last.near })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  // The handle sits on the corner facing the middle of the window.
  const onGrowDown = (e: React.PointerEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    const sx = e.clientX
    const sy = e.clientY
    const w0 = w
    const h0 = h
    const kx = geom.corner % 2 ? -1 : 1
    const ky = geom.corner < 2 ? 1 : -1
    enterOverlay()
    let g = geom
    const move = (ev: PointerEvent): void => {
      g = { ...geom, w: w0 + kx * (ev.clientX - sx), h: h0 + ky * (ev.clientY - sy) }
      setGeom(g)
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      exitOverlay()
      save({ ...g, w: Math.max(160, Math.min(g.w, W - MINI_MARGIN * 2)), h: Math.max(140, g.h) })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const label = kind === 'sim' ? 'Simulator' : surfaceLabel
  const icon =
    kind === 'sim' ? (
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <rect x="4.2" y="1.5" width="7.6" height="13" rx="1.8" />
        <path d="M7 12.6h2" />
      </svg>
    ) : (
      mark || (
        <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6.2" />
        <path d="M1.8 8h12.4M8 1.8c1.8 1.7 2.7 3.8 2.7 6.2S9.8 12.5 8 14.2C6.2 12.5 5.3 10.4 5.3 8S6.2 3.5 8 1.8z" />
      </svg>
      )
    )

  if (geom.small) {
    const p = at(geom.corner, 150, 30)
    return (
      <button
        className="mini-chip"
        style={{ left: geom.corner % 2 ? W - MINI_MARGIN - 150 : p.x, top: p.y }}
        title={`Show the ${label.toLowerCase()} again`}
        onClick={() => save({ ...geom, small: false })}
      >
        {icon}
        <span>{label}</span>
      </button>
    )
  }

  const pos = drag ?? home
  return (
    <>
      {drag &&
        ([0, 1, 2, 3] as Corner[]).map((c) => {
          const q = at(c, w, h)
          return (
            <div
              key={c}
              className={`mini-snap ${c === drag.near ? 'hot' : ''}`}
              style={{ left: q.x, top: q.y, width: w, height: h }}
            />
          )
        })}
      <div
        className={`mini-pane ${drag ? 'dragging' : ''} ${tile.focused ? 'own' : ''}`}
        style={{ left: pos.x, top: pos.y, width: w, height: h }}
        data-mini={kind}
      >
        <div className="mini-head" onPointerDown={onHeadDown}>
          {!both && <span className="mini-icon">{icon}</span>}
          {both ? (
            <span className="mini-switch" role="tablist">
              <button
                role="tab"
                aria-selected={kind === 'surface'}
                aria-label={surfaceLabel}
                title={surfaceLabel}
                className={kind === 'surface' ? 'on' : ''}
                onClick={() => onShow('surface')}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.2" />
                  <path d="M1.8 8h12.4M8 1.8c1.8 1.7 2.7 3.8 2.7 6.2S9.8 12.5 8 14.2C6.2 12.5 5.3 10.4 5.3 8S6.2 3.5 8 1.8z" />
                </svg>
              </button>
              <button
                role="tab"
                aria-selected={kind === 'sim'}
                aria-label="Simulator"
                title="Simulator"
                className={kind === 'sim' ? 'on' : ''}
                onClick={() => onShow('sim')}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <rect x="4.2" y="1.5" width="7.6" height="13" rx="1.8" />
                  <path d="M7 12.6h2" />
                </svg>
              </button>
              <span className="mini-label">{kind === 'sim' ? 'Simulator' : surfaceLabel}</span>
            </span>
          ) : (
            <span className="mini-label">{label}</span>
          )}
          <span className="mini-actions">
            <button title="See it big" aria-label="See it big" onClick={onBig}>
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9" />
              </svg>
            </button>
            <button
              title="Make it small"
              aria-label="Make it small"
              onClick={() => save({ ...geom, small: true })}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <path d="M3.5 8h9" />
              </svg>
            </button>
            {!onlyPane && (
              <button
                title="Close"
                aria-label={`Close the ${label.toLowerCase()}`}
                onClick={() => onClose(kind)}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            )}
          </span>
        </div>
        <div className="mini-body">{kind === 'sim' ? sim : children}</div>
        <div
          className="mini-grow"
          onPointerDown={onGrowDown}
          style={{
            left: geom.corner % 2 ? 0 : undefined,
            right: geom.corner % 2 ? undefined : 0,
            top: geom.corner < 2 ? undefined : 0,
            bottom: geom.corner < 2 ? 0 : undefined,
            cursor: geom.corner === 0 || geom.corner === 3 ? 'nwse-resize' : 'nesw-resize'
          }}
        />
      </div>
    </>
  )
}

/** The big browser modal's header: whose page it is and the way back (Esc too, WorkspaceView). */
function DockBigHead({
  title,
  page,
  onClose,
  onFull
}: {
  title: string
  page: boolean
  onClose: () => void
  onFull: () => void
}): React.JSX.Element {
  return (
    <div className="dock-big-head" data-testid="dock-big-head">
      {page && (
        <svg
          className="dock-big-globe"
          viewBox="0 0 16 16"
          width="14"
          height="14"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
          <path
            d="M1.8 8h12.4M8 1.8c1.9 1.8 2.8 3.9 2.8 6.2S9.9 12.4 8 14.2C6.1 12.4 5.2 10.3 5.2 8S6.1 3.6 8 1.8Z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.1"
          />
        </svg>
      )}
      <span className="dock-big-title" title={title}>
        {title}
      </span>
      <span className="dock-big-hint" aria-hidden="true">
        esc
      </span>
      <button
        type="button"
        className="dock-big-close dock-big-full"
        onClick={onFull}
        title="Full screen: open it as a full chat"
        aria-label="Full screen"
        data-testid="dock-big-full"
      >
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <path
            d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <button
        type="button"
        className="dock-big-close"
        onClick={onClose}
        title="Back to the Conductor (Esc)"
        aria-label="Close the big browser"
        data-testid="dock-big-close"
      >
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path
            d="M4 4l8 8M12 4l-8 8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      </button>
    </div>
  )
}
