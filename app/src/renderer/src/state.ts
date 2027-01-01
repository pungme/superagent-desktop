import { create } from 'zustand'
import {
  type Split,
  type SplitTile,
  type SplitOrient,
  SPLIT_MAX,
  fits,
  newSplitId,
  parseSplits,
  splitFrom,
  prunedSplits,
  tileIndex,
  withTile,
  withoutTile
} from './lib/split'
import { useEffect } from 'react'
import { defaultChat } from './lib/default-chat'
import { namesIncognito, noteIncognito } from './lib/incognito-storage'
import type { TreeGroup, Routine, Chat, GuardrailAsk, SpacesState, Workspace } from '../../preload'
import { clashWords, keepErrorText } from '../../shared/keep-words'
import { toProvider, type AgentProvider } from '../../shared/agent-provider'
import { announceAnswered, announceUnanswered, onAnswered, onUnanswered } from './lib/permission-answered'
import { endedAsks } from './lib/ended-asks'
import { withWaiting } from './lib/guard-asks'
import { inWorktree, worktreeProject } from '../../shared/worktree-path'

export type WorkspaceStatus = 'idle' | 'working' | 'needs-you'

// How the app opens a file by extension. Text/code/markdown render in the in-app
// viewer/editor; these binary types preview inline in the browser pane; anything
// else goes to the OS. Shared by the file tree and the agent's open_file tool.
export const FILE_TEXT_EXTS = new Set([
  'txt',
  'md',
  'markdown',
  'json',
  'xml',
  'csv',
  'log',
  'yml',
  'yaml',
  'toml',
  'ini',
  'env',
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'css',
  'scss',
  'html',
  'htm',
  'py',
  'go',
  'rs',
  'java',
  'c',
  'h',
  'cpp',
  'rb',
  'php',
  'swift',
  'kt',
  'sql',
  'sh',
  'bash',
  'zsh'
])
export const FILE_PREVIEW_EXTS = new Set([
  'pdf',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'svg',
  'ico',
  'bmp',
  'avif'
])

// Detected dev-server ports persist across restarts so the "Open preview" chip
// survives; verifyPorts() prunes any that are no longer listening on startup.
const PORTS_KEY = 'cove.ports'
function loadPorts(): Record<string, number[]> {
  try {
    return JSON.parse(localStorage.getItem(PORTS_KEY) || '{}')
  } catch {
    return {}
  }
}
function savePorts(p: Record<string, number[]>): void {
  try {
    localStorage.setItem(PORTS_KEY, JSON.stringify(p))
  } catch {
    /* ignore quota/serialization errors */
  }
}

/**
 * The key a workspace's pane-visibility state lives under. Which surface is open
 * (browser / files / board / a file) is remembered per CONVERSATION, so two
 * chats in one project can have different setups — one on a webpage, another on
 * nothing. So it keys off the workspace's active chat, falling back to the
 * workspace id when there's no chat yet (or when handed an id that is itself a
 * chat). The native browser view and its login session stay per-workspace
 * (paneId = ws.id), so switching chats swaps what's shown, not who you're
 * logged in as.
 */
function deskKey(s: { activeChatId: Record<string, string> }, id: string): string {
  return s.activeChatId[id] ?? id
}

/**
 * The key of a workspace's browser VIEW — `workspace::chat`, so each conversation
 * drives its own native pane (chat A on a PDF, chat B on a website) while sharing
 * the workspace's login. Matches the paneId WorkspaceView renders and the agent's
 * MCP PANE_ID. Falls back to the workspace id before a chat is selected.
 */
function browserKey(s: { activeChatId: Record<string, string> }, workspaceId: string): string {
  const c = s.activeChatId[workspaceId]
  return c ? `${workspaceId}::${c}` : workspaceId
}

// Whether the browser pane is open per workspace. Kept only in memory: a cold
// app start always lands on the chat with the pane closed, so we never reopen a
// logged-out site as a floating login card. Within a session the map persists as
// normal zustand state.

/**
 * Why a Keep failed, in words a user can act on — no branch/worktree/merge
 * jargon. Shared by the menu flow (App.tsx) and the delete guard.
 */
/**
 * Two paths mean the same working copy. git and the app build these strings
 * separately, so a trailing slash on one side was enough to make a branch look
 * like it had no chat — and clicking it then made a duplicate.
 */
/**
 * A branch name from a sentence. Used both when a chat's title changes and when
 * its branch is first cut from the opening message, so the two agree.
 */
export function branchSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
}

/** A chat that has not been given a branch yet — it has sent nothing. */
/**
 * When you last had a conversation open, per chat.
 *
 * The in-memory `unread` flag only ever covered a narrow case: it is set by the
 * chat component noticing a turn finish while you were elsewhere, so it needs
 * that component mounted — which it is only for the project you are in — and it
 * is gone the moment the app quits. A conversation that moved in another
 * project, or overnight, left no mark at all.
 *
 * So the mark is also kept here, against the conversation's own updatedAt: it
 * survives a restart, it covers every project, and it is the same rule the
 * phone uses.
 */
const SEEN_KEY = 'cove.chatSeen'

// Parsed once and kept: `movedSinceSeen` runs in store selectors and on every sidebar row's
// render, and parsing the whole map each time was 99 ms of a 108 ms click (opening an agent).
// Another window of the app writing it arrives as a `storage` event.
let seenCache: Record<string, number> | null = null
if (typeof window !== 'undefined')
  window.addEventListener('storage', (e) => {
    if (e.key === SEEN_KEY || e.key === null) seenCache = null
  })

function readSeen(): Record<string, number> {
  if (seenCache) return seenCache
  try {
    seenCache = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') as Record<string, number>
  } catch {
    seenCache = {}
  }
  return seenCache
}

function writeSeen(seen: Record<string, number>): void {
  seenCache = seen
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify(seen))
  } catch {
    /* no storage: unread falls back to the in-memory flag */
  }
}

function seenNow(chatId: string): void {
  const seen = readSeen()
  seen[chatId] = Date.now()
  writeSeen(seen)
  // Main closes a done-done Conductor agent only once its report was seen (conductor-autoclose.ts).
  try {
    window.cove?.conductorSeen?.(chatId)
  } catch {
    /* an older preload */
  }
}

/**
 * Anything never seen before is recorded as read where it stands — otherwise
 * every conversation on the machine lights up the first time this ships.
 */
export function noteChatsSeen(chats: { id: string; updatedAt?: number }[]): void {
  const seen = readSeen()
  let changed = false
  for (const c of chats) {
    if (seen[c.id] === undefined) {
      seen[c.id] = c.updatedAt ?? Date.now()
      changed = true
    }
  }
  if (changed) writeSeen(seen)
}

/**
 * Mark a conversation unread by hand, so it stays that way across a restart:
 * wind its "last seen" back to the beginning, and anything in it counts as new.
 * Opening it again reads it (markRead → seenNow), like any other.
 */
function unseen(chatId: string): void {
  const seen = readSeen()
  seen[chatId] = 0
  writeSeen(seen)
}

/** Unread by either mark: the in-memory flag, or moved since you last saw it. */
export function chatIsUnread(chat: { id: string; updatedAt?: number }): boolean {
  return Boolean(useStore.getState().unread[chat.id]) || movedSinceSeen(chat)
}

/** Has this conversation moved since you last had it open? */
export function movedSinceSeen(chat: { id: string; updatedAt?: number }): boolean {
  const at = readSeen()[chat.id]
  if (at === undefined || !chat.updatedAt) return false
  return chat.updatedAt > at
}

/**
 * Leave whatever full-window surface is up.
 *
 * The Computer, Chats, the dashboard and Settings all cover the projects
 * completely, and the ONLY thing that dismisses them is this event — which the
 * sidebar fires when you click a project row. Creating a project set it as
 * active and never fired it, so a folder added while any of those was on screen
 * became the active project behind a full-window surface and nothing appeared
 * to happen. Adding it again looked like the fix; clicking the row it had
 * already made was the actual fix.
 */
function leaveFullWindowSurfaces(): void {
  window.dispatchEvent(new CustomEvent('cove:close-dashboard'))
}

export function isPendingBranch(chatId: string): boolean {
  try {
    return localStorage.getItem(`pendingBranch:${chatId}`) === '1'
  } catch {
    return false
  }
}

export function normalizeCwd(p: string | null | undefined): string {
  if (!p) return ''
  // macOS resolves /var, /tmp and /etc through /private. main re-roots git's
  // answers onto the app's spelling, but strip it here too so a path that
  // arrives from anywhere else still compares equal.
  return p.replace(/^\/private(?=\/(var|tmp|etc)\/)/, '').replace(/\/+$/, '')
}

/**
 * Only modes that need no prompt: Superagent drives `claude -p`, where there is
 * nowhere to answer a permission request, so an asking mode would silently deny
 * and the tool would just fail.
 */
export type PermissionMode = 'bypassPermissions' | 'acceptEdits' | 'plan' | 'ask'

/** A task from Claude's TodoWrite tool, surfaced live in the chat. */
export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
}

interface CoveState {
  tree: TreeGroup[]
  /**
   * The projects of the other workspaces (Spaces). Not in the sidebar, but the ones the window has
   * open stay mounted, hidden, through a switch (App), with their chat lists kept (refreshChats):
   * unmounting a chat view stops its agent, and a switch used to stop every agent it left behind.
   */
  parked: Workspace[]
  /** The workspace (Space) on screen; each remembers the project it was on. */
  space: string | null
  activeWorkspaceId: string | null
  /**
   * Split view (lib/split.ts): the conversations on screen together, or null
   * for one at a time. The focused window's chat IS the active chat — showing
   * any chat that is not in the split leaves it (see the subscription at the
   * bottom), and the split waits in `splits` to come back to.
   */
  split: Split | null
  /** Every saved split, newest first: the Splits rows in the sidebar. */
  splits: Split[]
  /** The size of the area the windows share, so a new split knows if it fits side by side. */
  splitCanvas: { w: number; h: number }
  setSplitCanvas: (w: number, h: number) => void
  /** Put a chat in a window beside the focused one (making a split if there is none). False when there is no room. */
  openBeside: (workspaceId: string, chatId: string, at?: number) => boolean
  /**
   * An agent opened inside the Conductor: its OWN desk (the real, mounted EasyChat) placed over a
   * slot of the Conductor panel. `rect` is in the coordinates of the desks' container, as a split's
   * tiles are; `focused` says keys and paste go to it rather than to Main.
   */
  /** A project's Conductor chat kept mounted, hidden, before it is ever opened (lib/prewarm.ts). */
  warmChat: Record<string, string>
  dock: {
    ws: string
    chatId: string
    rect: { x: number; y: number; w: number; h: number }
    focused: boolean
  } | null
  setDock: (
    d: { ws: string; chatId: string; rect: { x: number; y: number; w: number; h: number } } | null
  ) => void
  setDockFocused: (focused: boolean) => void
  /**
   * The opened agent whose page shows big (2026-12-14, "when i click on the mini browser … just
   * open big browser"): its docked desk becomes a modal over the Conductor, the page big and its
   * chat beside it. Cleared with the dock (another agent, closed).
   */
  dockBig: string | null
  /** The big modal shows the agent's page beside its chat (false: the chat alone, no page to show). */
  dockBigPage: boolean
  setDockBig: (chatId: string | null, page?: boolean) => void
  /** Make window `i` the focused one: its chat becomes the active chat. */
  focusTile: (i: number) => void
  /** Take window `i` off screen (its chat keeps running). One left ends the split. */
  closeTile: (i: number) => void
  /** Replace the current split's windows (a drop, a reorder). */
  arrangeSplit: (tiles: SplitTile[], focus: number, orient?: SplitOrient) => void
  setSplitOrient: (orient: SplitOrient) => void
  setSplitFr: (fr: number[] | null) => void
  /** Show window `i` full size for a moment, or null to put it back. */
  zoomTile: (i: number | null) => void
  /** A short line about the split (why something could not be done), shown for a moment. */
  splitNotice: string | null
  /** A chat being dragged (from the sidebar or a window's header) toward the split, and where the pointer is. */
  splitDrag: { tile: SplitTile; x: number; y: number } | null
  setSplitDrag: (d: { tile: SplitTile; x: number; y: number } | null) => void
  /** Come back to a saved split. */
  openSplit: (id: string) => void
  /** Undo a split: its chats are on their own again. */
  separateSplit: (id: string) => void
  /** Name a split (empty clears the name). */
  renameSplit: (id: string, name: string) => void
  /**
   * The full-window view sitting over the projects, if any — just Computer
   * now that Dashboard, Skills and Routines are applications inside it. The
   * sidebar marks it, and a project row must not keep looking selected while
   * it is covered up.
   */
  /**
   * Projects whose pane currently has a page on it, reported by the pane
   * itself. previewUrls only records navigations *we* asked for, so a pane
   * restored at startup has none — and the sidebar could not tell a project
   * sitting on a live site from one with nothing open.
   */
  pageUrl: Record<string, string>
  setPageUrl: (workspaceId: string, url: string) => void
  /** Projects whose pane on screen has a sign-in question over its page. */
  pageAsks: Record<string, boolean>
  setPageAsks: (workspaceId: string, asks: boolean) => void
  /** Projects with the simulator pane open, so the sidebar can say so. */
  simOpen: Record<string, boolean>
  setSimOpen: (workspaceId: string, open: boolean) => void
  overlay: 'today' | 'computer' | 'chats' | 'routines' | 'archived' | 'apps' | null
  setOverlay: (o: 'today' | 'computer' | 'chats' | 'routines' | 'archived' | 'apps' | null) => void
  // Routines grouped by workspace id, shown nested under each project in the sidebar.
  routines: Record<string, Routine[]>
  refreshRoutines: () => Promise<void>
  startRoutinesListener: () => void
  // The routine whose last-run transcript is open in the viewer (null = closed).
  openRoutineRunId: string | null
  openRoutineRun: (id: string) => void
  /** The PDF open in the in-app modal viewer (a file the chat sent), if any. */
  pdfModal: { path: string; base?: string } | null
  openPdfModal: (path: string, base?: string) => void
  closePdfModal: () => void
  closeRoutineRun: () => void
  statuses: Record<string, WorkspaceStatus>
  // A pending guardrail/permission ask, per requestId — a chat renders its own
  // inline, prominently, instead of one global modal blocking every other chat.
  guardrailAsks: GuardrailAsk[]
  /** Main was asked for all that waits, and answered. */
  guardrailAsksKnown: boolean
  /** Ask main again what waits: for a request this window has no card of. */
  refreshGuardrailAsks: () => void
  startGuardrailListener: () => void
  resolveGuardrailAsk: (requestId: string, approve: boolean, trustRest: boolean) => void
  /** The person's answer to the use of a key, from any copy of its card. */
  answerKeyUse: (ask: GuardrailAsk, yes: boolean, how?: 'always' | 'hour') => void
  // Claude's current task list from TodoWrite (live in the chat), keyed by chat
  // id — each conversation keeps its own list, so two chats in one project don't
  // overwrite each other's checklist.
  todos: Record<string, TodoItem[]>
  setTodos: (chatId: string, todos: TodoItem[]) => void
  clearTodos: (chatId: string) => void
  ports: Record<string, number[]>
  browserOpen: Record<string, boolean>
  coldStart: boolean
  /** Browser first: with a page open, it fills the desk and the chat floats over it (FloatChat). */
  browserFirst: boolean
  setBrowserFirst: (on: boolean) => void
  filesOpen: Record<string, boolean>
  // Absolute path of the text file open in the in-app viewer/editor, per workspace.
  openFile: Record<string, string | null>
  // deskId targets a SPECIFIC chat's desk (an agent reveal for a background
  // chat), instead of the workspace's currently-active chat. Omit for user
  // actions, which always mean "the chat I'm looking at".
  openFileInViewer: (
    workspaceId: string,
    path: string,
    focus?: boolean,
    deskId?: string | null
  ) => void
  closeFile: (workspaceId: string, deskId?: string | null) => void
  // Open an absolute file path the right way: text/code/markdown in the in-app
  // viewer, PDFs/images in the preview pane, everything else in the OS default.
  // Shared by the file tree and the agent's open_file tool.
  openPath: (workspaceId: string, absPath: string, focus?: boolean, deskId?: string | null) => void

  // Count of open HTML overlays (slide-overs, modals). While > 0 the native
  // browser view is hidden so it can't cover them.
  overlayCount: number
  /**
   * Screenshots just taken, offered above the composer of whichever chat is
   * on screen — one list for the whole window, not one per chat. Kept per chat,
   * a shot taken while the wrong chat was open stayed with that chat, and the
   * one you then switched to never offered it.
   */
  shots: Shot[]
  addShot: (s: Shot) => void
  dropShots: (names: string[]) => void
  enterOverlay: () => void
  exitOverlay: () => void

  refresh: () => Promise<void>
  setActive: (id: string) => void
  /**
   * Map a desk id (which may be a chat id, now that each chat has its own desk)
   * back to the workspace that owns it. Returns the id unchanged if it's already
   * a workspace, the owning workspace if it's a chat, or null if neither — so
   * `activeWorkspaceId` is NEVER set to a chat id (which would select a
   * non-existent project and blank the screen).
   */
  resolveWorkspace: (deskId: string) => string | null
  setStatus: (workspaceId: string, status: WorkspaceStatus) => void
  addPort: (workspaceId: string, port: number) => void
  removePort: (workspaceId: string, port: number) => void
  verifyPorts: () => Promise<void>
  /**
   * `current` is the pane's *effective* open state, which the component has
   * already resolved. Without it this toggled `browserOpen[id]` raw — and a
   * pane restored from localStorage has no entry there, so `!undefined` was
   * `true` and the first click on ✕ re-opened what was already open.
   */
  toggleBrowser: (workspaceId: string, current?: boolean, deskId?: string | null) => void
  toggleFiles: (workspaceId: string, deskId?: string | null) => void
  hooksEnabled: boolean
  setHooksEnabled: (v: boolean) => void
  startHookListener: () => void

  previewUrls: Record<string, string>
  /** By chat pane id: the tab that stands for the chat while its first tab is closed (shared/chat-tabs.ts). */
  standIn: Record<string, string>
  setStandIn: (basePaneId: string, tabId: string) => void
  /**
   * Bumped by openUrl for each explicit "show me this" request. The pane keeps
   * its last page when merely re-shown; this is how it tells a fresh request
   * (which must navigate, even on mount) from a leftover previewUrl (which
   * must not).
   */
  previewSeq: Record<string, number>
  reloadOnIdle: Record<string, boolean>
  /** Set when a turn edited files, so idle-reload only fires when the page could
      have actually changed — asking a question no longer reloads the preview. */
  previewDirty: Record<string, boolean>
  markPreviewDirty: (workspaceId: string) => void
  toast: { workspaceId: string; port: number } | null
  openPreview: (workspaceId: string, port: number, deskId?: string | null) => void
  /** Reveal the browser pane on an arbitrary URL (e.g. a file:// from the tree). */
  openUrl: (workspaceId: string, url: string, focus?: boolean, deskId?: string | null) => void
  dismissToast: () => void
  setReloadOnIdle: (workspaceId: string, v: boolean) => void

  browsingWorkspaceId: string | null
  /**
   * Desks whose pane the USER closed while an agent was browsing, by desk key →
   * when. While an entry exists, automation activity must not auto-reveal that
   * pane again — the user's close outranks the agent's "look at this". Cleared
   * when the workspace's turn goes idle or the pane is reopened.
   */
  userClosedPaneAt: Record<string, number>
  /** Desks whose browser an agent's browsing opened by itself, by desk key → when. The desk's tabs
      (lib/desk-tabs.ts) let such a reveal yield to the tab the person has open. */
  agentRevealAt: Record<string, number>
  /** The full pane id (workspace::chat) the agent is browsing — what the Stop
      button must target, since automation is keyed by pane, not workspace. */
  browsingPaneId: string | null
  /**
   * Per chat, the agent's latest browser call: when and on which pane (its tab). Drives the mini
   * browser in an opened agent and the card's browsing hint (shared/mini-browser.ts). Updated at
   * most once a second per chat, so a burst of tool calls is one render.
   */
  browsingAt: Record<string, { at: number; paneId: string }>
  stopBrowsing: () => void
  startBrowsingListener: () => void

  // Chats belonging to each project, and which one is on screen. A project can
  // hold many conversations; only the active one keeps a live claude process.
  chats: Record<string, Chat[]>
  activeChatId: Record<string, string>
  refreshChats: () => Promise<void>
  loadChats: (workspaceId: string) => Promise<Chat[]>
  /**
   * New conversation. On a git repo this ALSO creates a private worktree —
   * a chat is a checkout — falling back to a plain chat if git refuses.
   */
  /** `space`: the workspace it was asked for in, when something was awaited since. Returns the chat's id. */
  newChat: (
    workspaceId: string,
    opts?: { incognito?: boolean; space?: string | null }
  ) => Promise<string>
  /** Show another workspace (Space). */
  switchSpace: (spaceId: string) => Promise<SpacesState>
  /** Make a workspace (Space) and show it. */
  createSpace: (name: string) => Promise<SpacesState>
  /**
   * Cut the branch a pending chat has been waiting for, named from its opening
   * message, and return the directory the agent must run in. null when there is
   * nothing to do — the chat already has a copy, or the project is not a repo.
   */
  materializeBranch: (workspaceId: string, chatId: string, hint: string) => Promise<string | null>
  /** Open a branch's conversation, creating one if that branch has none. null = the project folder. */
  openBranch: (workspaceId: string, cwd: string | null) => Promise<void>
  /**
   * A named branch: its own checkout, its own conversation, running alongside
   * whatever else is open. This is the only thing that makes a worktree now.
   */
  newBranch: (
    workspaceId: string,
    name: string
  ) => Promise<
    | { ok: true; branch: string; path: string }
    | { ok: false; reason: 'not-a-project' | 'not-a-repo' | 'git-refused' }
  >
  selectChat: (workspaceId: string, chatId: string) => void
  /**
   * Delete a conversation. A worktree chat with unkept changes gets the native
   * Keep / Throw away / Cancel dialog first; `force` skips it (the user already
   * confirmed a Throw away, or Keep just merged). Its copy stays while another
   * chat works in it; the answer is why, in words.
   */
  /** `folderStays`: the person was told its folder stays, so only the conversation goes. */
  removeChat: (workspaceId: string, chatId: string, force?: boolean, folderStays?: boolean) => Promise<string | undefined>
  /**
   * Keep a worktree chat's changes: squash them into the branch it was cut
   * from, then remove the chat. Returns worktree:merge's result verbatim.
   */
  keepWorktreeChat: (
    workspaceId: string,
    chatId: string,
    folderStays?: boolean
  ) => Promise<
    | { ok: true; committed: boolean; repos?: string[]; stays?: string }
    | {
        ok: false
        reason:
          | 'not-worktree'
          | 'base-dirty'
          | 'nothing'
          | 'conflict'
          | 'error'
          | 'nested'
          | 'late'
        detail?: string
        repo?: string
        kept?: string[]
      }
  >
  renameChat: (
    workspaceId: string,
    chatId: string,
    title: string,
    opts?: { auto?: boolean }
  ) => Promise<void>
  touchChat: (workspaceId: string, chatId: string, patch: Partial<Chat>) => void

  agentIds: Record<string, string>
  registerAgent: (workspaceId: string, agentId: string) => void
  sendToClaude: (workspaceId: string, text: string) => void

  /**
   * What each chat currently has in flight, keyed by chat id. Only the chats know
   * this, but quitting is app-wide — installing an update kills every agent — so
   * the banner needs to be able to ask before it throws work away.
   */
  busy: Record<
    string,
    {
      generating: boolean
      /** A turn still owns resources, including while an approval pauses its visible work. */
      turnActive?: boolean
      background: number
      /** What the background work is, in the words its pills use. */
      what?: string[]
      /** What the agent is at right now, in a line: its current step, or the reply so far. */
      doing?: string
      /** Only the current step (a tool, Thinking), never the reply's words: the cards' live line. */
      step?: string
    }
  >
  /**
   * Conversations that finished a turn while you were looking elsewhere.
   * Keyed by chat id; cleared the moment you actually read it.
   */
  unread: Record<string, boolean>
  markUnread: (chatId: string) => void
  /** "Mark as unread" from the menu: kept across a restart, until it is opened. */
  flagUnread: (chatId: string) => void
  /**
   * Chats marked unread by hand in this run. The chat on screen reads itself
   * whenever the window comes back into focus; a mark you set on purpose must
   * outlast that, until you open the chat again or mark it read.
   */
  heldUnread: Record<string, boolean>
  markRead: (chatId: string) => void
  setBusy: (
    chatId: string,
    state: {
      generating: boolean
      /** A turn still owns resources, including while an approval pauses its visible work. */
      turnActive?: boolean
      background: number
      what?: string[]
      doing?: string
      step?: string
    }
  ) => void
  clearBusy: (chatId: string) => void

  /**
   * Workspaces with a live claude process right now. Absent/false covers both
   * "never opened this session" and "reaped after sitting idle" — in each case
   * there is no session, which is what the half-dot means. A workspace only lands
   * here once its chat's agent is actually up.
   */
  agentLive: Record<string, boolean>
  /** Which chats are live right now, per chat id → its workspace. A workspace can
      have several chats mounted at once (busy siblings kept alive in the
      background), so its dot has to be the union — one finishing chat must not
      clear it while another is still running. */
  agentLiveChats: Record<string, string>
  setAgentLive: (workspaceId: string, chatId: string, value: boolean) => void

  /** An update downloading in the background: version + percent. Store-backed so
      Settings shows it even when reopened mid-download. */
  updateProgress: { version: string | null; percent: number } | null
  /** Last updater failure, cleared by progress/ready. Settings shows it. */
  updateError: string | null

  /**
   * Which agent new chats start on. A chat records its own once it runs, so this
   * is the default rather than the answer — see chatProvider below.
   */
  provider: AgentProvider
  setProvider: (p: AgentProvider) => void
  /** The backend a specific chat runs on: its own if it has one, else the default. */
  chatProvider: (workspaceId: string, chatId: string) => AgentProvider
  /**
   * Move a chat to another agent. The session id it holds belongs to the old
   * one, so it is dropped: the new agent cannot resume the other's thread, and
   * the recap hands it the conversation instead.
   */
  setChatProvider: (workspaceId: string, chatId: string, p: AgentProvider, rememberDefault?: boolean) => Promise<void>

  /** How much the agent may do without asking. Applies to newly started chats. */
  permissionMode: PermissionMode
  setPermissionMode: (m: PermissionMode) => void
  // Model to run agents on ('' = Claude's default). Passed as --model at spawn.
  model: string
  setModel: (m: string) => void

  theme: 'system' | 'light' | 'dark'
  setTheme: (t: 'system' | 'light' | 'dark') => void
  applyTheme: () => void
  accent: Accent
  /** This Mac's own app icon as a small picture, which the Default workspace wears; null = the original. */
  appIconPicture: string | null
  setAccent: (a: Accent) => void

  addGroup: (name?: string) => Promise<void>
  renameGroup: (id: string, name: string) => Promise<void>
  deleteGroup: (id: string) => Promise<void>
  moveGroup: (groupId: string, toIndex: number) => Promise<void>
  renameWorkspace: (id: string, name: string) => Promise<void>
  toggleCollapse: (id: string, collapsed: boolean) => Promise<void>
  addWorkspace: (groupId: string) => Promise<void>
  removeWorkspace: (id: string) => Promise<void>
  moveWorkspace: (workspaceId: string, toGroupId: string, toIndex: number) => Promise<void>

  // New-project chooser (Code vs Browser project).
  newProjectGroupId: string | null
  closeNewProject: () => void
  createCodeProject: (groupId: string) => Promise<void>
  createBrowserProject: (groupId: string) => Promise<void>
  openFolderAsProject: (groupId: string, name: string, path: string) => Promise<void>
  /** Give a project its first conversation, if it has none. */
  startFirstChat: (workspaceId: string) => Promise<void>
  /** Put a conversation where you dropped it, within its project. */
  moveChat: (chatId: string, beforeChatId: string) => Promise<void>
  /** Take a conversation out of its project, into Chats. */
  /** `follow`: the chat stays on screen, now under its new project. */
  moveChatOut: (chatId: string, toWorkspaceId: string, follow?: boolean) => Promise<boolean>
}

// Dedupe concurrent loadChats() calls per workspace. Without this, React
// StrictMode's double-invoked mount effect fires two loads at once; both see an
// empty project and each creates a default chat, so a new project gets two.
const chatLoadInflight = new Map<string, Promise<Chat[]>>()

/**
 * The accent is the only colour the app insists on — it marks what you sent,
 * what is selected, what is live — so it is the one worth offering to change.
 * 'default' means the monochrome accent the stylesheet already defines, which
 * is why it removes the attribute rather than setting one.
 */
export const ACCENTS = ['default', 'pink', 'violet', 'blue', 'teal', 'green', 'amber'] as const
export type Accent = (typeof ACCENTS)[number]

/** The dark of the shipped icon, and the colours offered in its place. */
export const ICON_COLOURS: Record<Accent, string> = {
  default: '#212227',
  pink: '#e0568c',
  violet: '#7c6cf0',
  blue: '#3d82e8',
  teal: '#12a594',
  green: '#3fa163',
  amber: '#d8873a'
}

/**
 * Put the chosen icon back after a restart: in the Dock, and on the Default workspace, which wears it.
 *
 * A custom photo is kept as a data URL because it has to survive a relaunch and
 * there is nowhere better for a few hundred KB that belongs to this machine's
 * preferences. A colour is just the name.
 */
export async function applySavedIcon(): Promise<void> {
  const custom = localStorage.getItem('cove.iconPhoto')
  const colour = localStorage.getItem('cove.iconColour')
  const { renderAppIcon, iconThumb, clampPlace } = await import('./app-icon')
  if (custom) {
    const img = new Image()
    img.src = custom
    const read = await new Promise<boolean>((r) => {
      img.onload = () => r(true)
      img.onerror = () => r(false)
    })
    if (!read) return
    const place = savedIconPlace(clampPlace)
    useStore.setState({ appIconPicture: iconThumb(img, place) || null })
    const png = await renderAppIcon(img, place)
    if (png) void window.cove.setAppIcon?.(png)
    return
  }
  const fill = iconFill(colour)
  if (fill) {
    useStore.setState({ appIconPicture: iconThumb(fill) || null })
    const png = await renderAppIcon(fill)
    if (png) void window.cove.setAppIcon?.(png)
  }
}

/** A saved icon colour as a fill: one of the named ones, or any #rrggbb. Null for the original. */
export function iconFill(saved: string | null): string | null {
  if (!saved || saved === 'default') return null
  if (/^#[0-9a-f]{6}$/i.test(saved)) return saved
  return ICON_COLOURS[saved as Accent] ?? null
}

function savedIconPlace<T>(clamp: (p: never) => T): T {
  try {
    return clamp(JSON.parse(localStorage.getItem('cove.iconPlace') ?? 'null') as never)
  } catch {
    return clamp(null as never)
  }
}

/** Black or white, whichever reads on this colour. */
export function readableOn(hex: string): '#ffffff' | '#17181d' {
  const n = parseInt(hex.slice(1), 16)
  const lin = (v: number): number => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const l = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255)
  // The contrast of white on it against the contrast of near-black on it.
  return 1.05 / (l + 0.05) >= (l + 0.05) / 0.06 ? '#ffffff' : '#17181d'
}

/**
 * The accent: one of the named ones, or a colour of your own
 * (cove.accentCustom), which is set straight onto the root since no
 * stylesheet rule can know it ahead of time.
 */
export function applyAccent(a: Accent): void {
  const root = document.documentElement
  const custom = localStorage.getItem('cove.accentCustom')
  for (const v of ['--accent', '--accent-soft', '--accent-fg']) root.style.removeProperty(v)
  if (custom && /^#[0-9a-f]{6}$/i.test(custom)) {
    const n = parseInt(custom.slice(1), 16)
    root.setAttribute('data-accent', 'custom')
    root.style.setProperty('--accent', custom)
    root.style.setProperty(
      '--accent-soft',
      `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, 0.16)`
    )
    root.style.setProperty('--accent-fg', readableOn(custom))
    return
  }
  if (a === 'default') root.removeAttribute('data-accent')
  else root.setAttribute('data-accent', a)
}

/** A screenshot on offer: the composer's image shape, its file name and when it came. */
export interface Shot {
  mediaType: string
  data: string
  url: string
  name: string
  at: number
}
/** Gone after this long unattached: a screenshot from earlier is not "just taken". */
export const SHOT_TTL_MS = 5 * 60_000
const SHOTS_MAX = 6

/** The full-window view open when the app last ran, if any. */
function savedOverlay(): 'today' | 'computer' | 'chats' | 'routines' | 'apps' | null {
  try {
    const o = localStorage.getItem('cove.overlay')
    // Computer was the home screen until Today took its place.
    if (o === 'computer' || o === 'today') return 'today'
    return o === 'chats' || o === 'routines' || o === 'apps' ? o : null
  } catch {
    return null
  }
}

let splitRestored = false
const SPLITS_KEY = 'cove.splits'
const SPLIT_KEY = 'cove.split'
const savedSplits = (): Split[] =>
  typeof localStorage === 'undefined' ? [] : parseSplits(localStorage.getItem(SPLITS_KEY))
function persistSplits(list: Split[], current: Split | null): void {
  try {
    localStorage.setItem(SPLITS_KEY, JSON.stringify(list))
    localStorage.setItem(SPLIT_KEY, current?.id ?? '')
  } catch {
    /* storage unavailable: the split lasts this session */
  }
}
const initialSplits = savedSplits()

// Loose chats live in a workspace that is not a project, so it is not in the
// tree: it must not count as "gone" when projects are pruned, and while the
// Chats page is open it is the workspace on screen.
let chatHomeId: string | null = null

/**
 * The workspace (Space) picked last, until the window has read something newer than the switch (main
 * can switch too). `done`: main has switched to it.
 */
let chosenSpace: { id: string; done: boolean } | null = null
/**
 * The workspace a click belongs to: the one just picked, even while the window still draws the one
 * before (its projects and chats take a moment), else the one drawn.
 */
export const spaceOnScreen = (): string | null => chosenSpace?.id ?? useStore.getState().space

/** Every switch the window asks for goes through here, so `spaceOnScreen` knows it from the click on. */
async function choose(id: string, go: () => Promise<SpacesState>): Promise<SpacesState> {
  const mine = { id, done: false }
  chosenSpace = mine
  try {
    const st = await go()
    mine.done = true
    if (chosenSpace === mine && st.active !== id) chosenSpace = null
    return st
  } catch (e) {
    if (chosenSpace === mine) chosenSpace = null
    throw e
  }
}

if (typeof window !== 'undefined')
  void window.cove?.desktopChatHome?.().then((h) => {
    if (h) chatHomeId = h.workspaceId
  })

/** The workspace loose chats live in (not a project: it is not in the tree). */
export const isChatHomeWorkspace = (id: string | null | undefined): boolean =>
  !!id && id === chatHomeId

/**
 * The workspace whose chat is on screen. Chats and the Computer show loose chats,
 * which live in the chat home, never the active project: asking only
 * `activeWorkspaceId` left them without the screenshot strip, image paste, ⌘⇧A
 * and the snip tool.
 */
export function onScreenWorkspace(
  s: Pick<CoveState, 'overlay' | 'activeWorkspaceId'>
): string | null {
  return (s.overlay === 'chats' || s.overlay === 'computer') && chatHomeId
    ? chatHomeId
    : s.activeWorkspaceId
}

/**
 * The chat to bring back in a project: the one last open there in this workspace (Space), else the
 * one last open there at all. The loose chats' home is one project shared by every workspace, each
 * showing its own chats, so a memory without the workspace pointed at the other one's chat and a
 * switch fell back to the newest ("it goes to a random session").
 */
function savedChat(space: string | null, wsId: string, list: { id: string }[]): string | null {
  const keys = [space ? `activeChat:${space}:${wsId}` : null, `activeChat:${wsId}`]
  for (const k of keys) {
    const id = k ? localStorage.getItem(k) : null
    if (id && list.some((c) => c.id === id)) return id
  }
  return null
}

/**
 * The chat on screen as a split window, when there is no split yet: the project's open chat, or a
 * loose chat while the Chats page shows. ⌘-click (openBeside) and a drag (lib/split-drag) start
 * the split from it; the drag used to read only the active project, so carrying a project out of
 * the sidebar over an open loose chat did nothing (2026-12-15).
 */
export function screenTile(
  s: Pick<CoveState, 'overlay' | 'activeWorkspaceId' | 'activeChatId'>
): { ws: string; chat: string } | null {
  const ws = s.overlay === 'chats' && chatHomeId ? chatHomeId : s.activeWorkspaceId
  const chat = ws ? s.activeChatId[ws] : undefined
  return ws && chat ? { ws, chat } : null
}

/** Same data by value (IPC answers are plain JSON): a refresh that found nothing new keeps its objects. */
function sameData(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b)
}

export const useStore = create<CoveState>((set, get) => ({
  tree: [],
  parked: [],
  space: null,
  activeWorkspaceId: null,
  splits: initialSplits,
  // Restored for real once the projects are known (refresh → focusTile), so the
  // active chat and the split agree from the first frame.
  split: null,
  splitCanvas: { w: 0, h: 0 },
  splitDrag: null,
  splitNotice: null,
  setSplitDrag: (d) => set({ splitDrag: d }),
  setSplitCanvas: (w, h) => {
    const c = get().splitCanvas
    if (c.w !== w || c.h !== h) set({ splitCanvas: { w, h } })
  },
  warmChat: {},
  dock: null,
  setDock: (d) => {
    const cur = get().dock
    if (!d) {
      if (cur) set({ dock: null, dockBig: null, dockBigPage: false })
      return
    }
    if (
      cur &&
      cur.ws === d.ws &&
      cur.chatId === d.chatId &&
      cur.rect.x === d.rect.x &&
      cur.rect.y === d.rect.y &&
      cur.rect.w === d.rect.w &&
      cur.rect.h === d.rect.h
    )
      return
    // A different agent starts with the keys where they were (Main) until it is clicked.
    const same = cur?.chatId === d.chatId && cur.ws === d.ws
    set({
      dock: { ...d, focused: same ? cur.focused : false },
      ...(same ? {} : { dockBig: null, dockBigPage: false })
    })
  },
  dockBig: null,
  dockBigPage: false,
  setDockBig: (chatId, page = true) => {
    const d = get().dock
    const on = !!chatId && d?.chatId === chatId
    set({ dockBig: on ? chatId : null, dockBigPage: on && page })
  },
  setDockFocused: (focused) => {
    const cur = get().dock
    if (cur && cur.focused !== focused) set({ dock: { ...cur, focused } })
  },
  openBeside: (workspaceId, chatId, at) => {
    const s = get()
    let sp = s.split
    if (!sp) {
      const on = screenTile(s)
      // Nothing to put it beside (start screen, a project with no chat open): it just opens.
      if (!on) {
        if (isChatHomeWorkspace(workspaceId)) {
          get().selectChat(workspaceId, chatId)
          window.dispatchEvent(new CustomEvent('cove:open-chats'))
        } else {
          get().setActive(workspaceId)
          get().selectChat(workspaceId, chatId)
        }
        return true
      }
      if (on.ws === workspaceId && on.chat === chatId) return false
      const aw = on.ws
      const ac = on.chat
      const { w, h } = s.splitCanvas
      sp = {
        id: newSplitId(),
        tiles: [{ ws: aw, chat: ac }],
        focus: 0,
        orient: w && h && !fits(2, w, h, 'row') ? 'col' : 'row',
        fr: null,
        zoom: null
      }
    }
    const have = tileIndex(sp, workspaceId, chatId)
    if (have >= 0) {
      if (s.split) get().focusTile(have)
      return true
    }
    const next = withTile(sp, { ws: workspaceId, chat: chatId }, at ?? sp.focus + 1)
    if (!next) {
      set({ splitNotice: 'Eight is the most · take one off screen first (⌘W)' })
      return false
    }
    const splits = [next, ...s.splits.filter((x) => x.id !== next.id)]
    persistSplits(splits, next)
    set({ split: next, splits })
    get().focusTile(next.focus)
    return true
  },
  focusTile: (i) => {
    const s = get()
    const sp = s.split
    const t = sp?.tiles[i]
    if (!sp || !t) return
    localStorage.setItem('activeWorkspace', t.ws)
    localStorage.setItem(`activeChat:${t.ws}`, t.chat)
    const split = { ...sp, focus: i, zoom: sp.zoom !== null && sp.zoom !== i ? i : sp.zoom }
    const splits = s.splits.map((x) => (x.id === split.id ? split : x))
    persistSplits(splits, split)
    set({
      split,
      splits,
      activeWorkspaceId: t.ws,
      activeChatId: { ...s.activeChatId, [t.ws]: t.chat },
      overlay: null,
      coldStart: false
    })
    get().markRead(t.chat)
  },
  closeTile: (i) => {
    const s = get()
    const sp = s.split
    if (!sp || !sp.tiles[i]) return
    const next = withoutTile(sp, i)
    if (next.tiles.length < 2) {
      const left = next.tiles[0]
      const splits = s.splits.filter((x) => x.id !== sp.id)
      persistSplits(splits, null)
      set({ split: null, splits })
      if (left) {
        localStorage.setItem('activeWorkspace', left.ws)
        localStorage.setItem(`activeChat:${left.ws}`, left.chat)
        set((st) => ({
          activeWorkspaceId: left.ws,
          activeChatId: { ...st.activeChatId, [left.ws]: left.chat }
        }))
      }
      return
    }
    const splits = s.splits.map((x) => (x.id === next.id ? next : x))
    persistSplits(splits, next)
    set({ split: next, splits })
    get().focusTile(next.focus)
  },
  arrangeSplit: (tiles, focus, orient) => {
    const s = get()
    const sp = s.split
    if (tiles.length < 2) return
    const next: Split = {
      id: sp?.id ?? newSplitId(),
      tiles: tiles.slice(0, SPLIT_MAX),
      focus: Math.min(focus, tiles.length - 1),
      orient: orient ?? sp?.orient ?? 'row',
      fr:
        sp && sp.tiles.length === tiles.length && (orient ?? sp.orient) === sp.orient
          ? sp.fr
          : null,
      zoom: null,
      ...(sp?.name ? { name: sp.name } : {})
    }
    const splits = [next, ...s.splits.filter((x) => x.id !== next.id)]
    persistSplits(splits, next)
    set({ split: next, splits })
    get().focusTile(next.focus)
  },
  setSplitOrient: (orient) => {
    const s = get()
    if (!s.split) return
    const split = { ...s.split, orient, fr: null }
    const splits = s.splits.map((x) => (x.id === split.id ? split : x))
    persistSplits(splits, split)
    set({ split, splits })
  },
  setSplitFr: (fr) => {
    const s = get()
    if (!s.split) return
    const split = { ...s.split, fr }
    const splits = s.splits.map((x) => (x.id === split.id ? split : x))
    persistSplits(splits, split)
    set({ split, splits })
  },
  zoomTile: (i) => {
    const s = get()
    if (!s.split) return
    set({ split: { ...s.split, zoom: i } })
    if (i !== null) get().focusTile(i)
  },
  openSplit: (id) => {
    const s = get()
    const g = s.splits.find((x) => x.id === id)
    if (!g) return
    set({ split: { ...g, zoom: null } })
    get().focusTile(g.focus)
  },
  renameSplit: (id, name) => {
    const s = get()
    const clean = name.trim().slice(0, 80)
    const apply = (x: Split): Split => {
      if (x.id !== id) return x
      const next = { ...x }
      if (clean) next.name = clean
      else delete next.name
      return next
    }
    const splits = s.splits.map(apply)
    const split = s.split ? apply(s.split) : null
    persistSplits(splits, split)
    set({ splits, split })
  },
  separateSplit: (id) => {
    const s = get()
    const splits = s.splits.filter((x) => x.id !== id)
    const current = s.split?.id === id ? null : s.split
    persistSplits(splits, current)
    set({ splits, split: current })
  },
  pageUrl: {},
  setPageUrl: (workspaceId, url) =>
    set((s) =>
      s.pageUrl[workspaceId] === url ? s : { pageUrl: { ...s.pageUrl, [workspaceId]: url } }
    ),
  pageAsks: {},
  setPageAsks: (workspaceId, asks) =>
    set((s) => ({ pageAsks: { ...s.pageAsks, [workspaceId]: asks } })),
  simOpen: {},
  setSimOpen: (workspaceId, open) =>
    set((s) => ({ simOpen: { ...s.simOpen, [workspaceId]: open } })),
  // Where you were: Chats and Computer cover the projects, and a restart (an
  // update, most often) should land you back in the one you were reading.
  overlay: savedOverlay(),
  setOverlay: (o) => set({ overlay: o }),
  pdfModal: null,
  openPdfModal: (path, base) => set({ pdfModal: { path, base } }),
  closePdfModal: () => set({ pdfModal: null }),
  routines: {},
  openRoutineRunId: null,
  statuses: {},
  guardrailAsks: [],
  guardrailAsksKnown: false,
  refreshGuardrailAsks: () => {
    const add = (open: GuardrailAsk[]): void =>
      set((s) => ({ guardrailAsks: withWaiting(s.guardrailAsks, open, endedAsks, Date.now()) }))
    const ask = (f?: () => Promise<GuardrailAsk[]>): Promise<void> =>
      (f?.() ?? Promise.resolve([])).then(add).catch(() => undefined)
    void Promise.all([ask(window.cove.keysPending), ask(window.cove.guardrailPending)]).then(() =>
      set({ guardrailAsksKnown: true })
    )
  },
  startGuardrailListener: () => {
    window.cove.onGuardrailAsk((a) =>
      set((s) =>
        s.guardrailAsks.some((x) => x.requestId === a.requestId)
          ? {}
          : { guardrailAsks: [...s.guardrailAsks, a] }
      )
    )
    // What waited before this window was loaded: key boxes, keys, sign-ins, permissions.
    get().refreshGuardrailAsks()
    // Someone/something else settled it (e.g. the main-side timeout) — drop it.
    // Answered on the Conductor's strip or the agent's card: the chat's own card goes at once.
    onUnanswered((id) => endedAsks.delete(id))
    onAnswered(({ requestId }) => {
      endedAsks.add(requestId)
      set((s) =>
        s.guardrailAsks.some((a) => a.requestId === requestId)
          ? { guardrailAsks: s.guardrailAsks.filter((a) => a.requestId !== requestId) }
          : {}
      )
    })
    window.cove.onGuardrailResolved((requestId, end) => {
      endedAsks.add(requestId)
      if (end?.by === 'desktop' && end.outcome && end.outcome !== 'denied' && end.how !== 'auto')
        announceAnswered(requestId, end.outcome === 'approved', end.how)
      set((s) => ({ guardrailAsks: s.guardrailAsks.filter((a) => a.requestId !== requestId) }))
    })
  },
  resolveGuardrailAsk: (requestId, approve, trustRest) => {
    // The same request may show on the Conductor's strip and the agent's card: settle them too.
    const login = useStore.getState().guardrailAsks.find((a) => a.requestId === requestId)?.kind === 'login'
    announceAnswered(requestId, approve, trustRest ? (login ? 'always' : 'turn') : undefined)
    window.cove.guardrailResolve(requestId, approve, trustRest)
    set((s) => ({ guardrailAsks: s.guardrailAsks.filter((a) => a.requestId !== requestId) }))
  },
  answerKeyUse: (ask, yes, how) => {
    const id = ask.requestId
    // The hour has a way of its own to main, with the text this card drew: no other yes can become one. For every
    // yes main looks at the code first: nothing says "Allowed" before `onGuardrailResolved` tells the result.
    if (yes) {
      void (
        how === 'hour'
          ? window.cove.keysAllowHour(id, ask.preview)
          : window.cove.keyUseAnswer(id, ask.preview, true, how === 'always')
      )
        .catch(() => 'no' as const)
        .then((r) => {
          if (r === 'gone') set((s) => ({ guardrailAsks: s.guardrailAsks.filter((a) => a.requestId !== id) }))
        })
      return
    }
    announceAnswered(id, false)
    set((s) => ({ guardrailAsks: s.guardrailAsks.filter((a) => a.requestId !== id) }))
    void window.cove
      .keyUseAnswer(id, ask.preview, false, false)
      .catch(() => 'no' as const)
      .then((r) => {
        if (r !== 'no') return
        // Not taken, and it still waits: every copy shows it again.
        announceUnanswered(id)
        set((s) =>
          s.guardrailAsks.some((a) => a.requestId === id)
            ? s
            : { guardrailAsks: [...s.guardrailAsks, ask] }
        )
      })
  },
  todos: {},
  setTodos: (chatId, todos) => set((s) => ({ todos: { ...s.todos, [chatId]: todos } })),
  clearTodos: (chatId) =>
    set((s) => {
      if (!s.todos[chatId]) return s
      const next = { ...s.todos }
      delete next[chatId]
      return { todos: next }
    }),
  ports: loadPorts(),
  browserOpen: {},
  // True until the user first selects a workspace this session. While true, a
  // browser-kind project shows its chat (not the auto-opened pane) so a fresh
  // launch never lands on a reloaded live page.
  coldStart: true,
  browserFirst: localStorage.getItem('cove.browserFirst') === '1',
  setBrowserFirst: (on) => {
    localStorage.setItem('cove.browserFirst', on ? '1' : '0')
    set({ browserFirst: on })
  },
  filesOpen: {},
  openFile: {},
  // A text file replaces the browser pane's slot; hide the native view so it can't
  // cover the viewer, and remember which file is showing.
  openFileInViewer: (workspaceId, path, focus = true, deskId) => {
    // Which surface is open is per CHAT (each conversation has its own setup),
    // so the visibility maps are keyed by the workspace's active chat. Focus
    // still follows the workspace. deskKey() resolves ws → its active chat;
    // deskId overrides it to reveal on a specific (background) chat's desk.
    const key = deskId ?? deskKey(get(), workspaceId)
    localStorage.setItem(`openFile:${key}`, path)
    const focusWs = focus ? get().resolveWorkspace(workspaceId) : null
    set((s) => ({
      // Only a USER action may move the user. The agent opening its results must
      // land in its own project quietly — yanking the active workspace mid-typing
      // is the "app hijacks my work" bug.
      ...(focusWs ? { activeWorkspaceId: focusWs } : {}),
      openFile: { ...s.openFile, [key]: path }
    }))
  },
  closeFile: (workspaceId, deskId) => {
    const key = deskId ?? deskKey(get(), workspaceId)
    localStorage.removeItem(`openFile:${key}`)
    set((s) => ({ openFile: { ...s.openFile, [key]: null } }))
  },
  openPath: (workspaceId, absPath, focus = true, deskId) => {
    const ext = absPath.slice(absPath.lastIndexOf('.') + 1).toLowerCase()
    if (FILE_TEXT_EXTS.has(ext)) {
      get().openFileInViewer(workspaceId, absPath, focus, deskId)
    } else if (FILE_PREVIEW_EXTS.has(ext)) {
      // encodeURI (not encodeURIComponent) so path separators survive.
      get().openUrl(workspaceId, `file://${encodeURI(absPath)}`, focus, deskId)
    } else {
      // .docx, .xlsx, archives, unknown types → hand off to the OS.
      window.cove.filesOpenExternal(absPath)
    }
  },
  overlayCount: 0,
  shots: [],
  addShot: (s) =>
    set((st) =>
      st.shots.some((p) => p.name === s.name)
        ? st
        : {
            shots: [...st.shots.filter((p) => Date.now() - p.at < SHOT_TTL_MS), s].slice(-SHOTS_MAX)
          }
    ),
  dropShots: (names) => set((st) => ({ shots: st.shots.filter((p) => !names.includes(p.name)) })),
  enterOverlay: () => set((s) => ({ overlayCount: s.overlayCount + 1 })),
  exitOverlay: () => set((s) => ({ overlayCount: Math.max(0, s.overlayCount - 1) })),
  hooksEnabled: false,
  previewUrls: {},
  standIn: {},
  setStandIn: (base, tab) =>
    set((s) => ((s.standIn[base] ?? base) === tab ? s : { standIn: { ...s.standIn, [base]: tab } })),
  previewSeq: {},
  reloadOnIdle: {},
  previewDirty: {},
  toast: null,
  browsingWorkspaceId: null,
  browsingPaneId: null,
  browsingAt: {},
  userClosedPaneAt: {},
  agentRevealAt: {},
  chats: {},
  activeChatId: {},
  agentIds: {},
  busy: {},
  unread: {},
  agentLive: {},
  agentLiveChats: {},
  updateProgress: null,
  updateError: null,
  theme: (localStorage.getItem('cove.theme') as 'system' | 'light' | 'dark') || 'system',
  accent: (localStorage.getItem('cove.accent') as Accent) || 'default',
  appIconPicture: null, // drawn by applySavedIcon at start, then by Settings
  provider: toProvider(localStorage.getItem('cove.provider')),
  setProvider: (p) => {
    localStorage.setItem('cove.provider', p)
    set({ provider: p })
  },
  chatProvider: (workspaceId, chatId) => {
    const chat = (get().chats[workspaceId] ?? []).find((c) => c.id === chatId)
    // Match store.ts's getChatProvider: a legacy chat with a Claude session id and no
    // recorded provider is on Claude, not whatever another chat last switched the default to.
    if (chat?.provider) return chat.provider
    if (chat?.claudeSessionId) return 'claude'
    return get().provider
  },
  setChatProvider: async (workspaceId, chatId, p, rememberDefault = true) => {
    const chat = (get().chats[workspaceId] ?? []).find((c) => c.id === chatId)
    if (get().chatProvider(workspaceId, chatId) === p && (!chat || chat.provider === p)) return
    // Both in one write: a session id kept without its backend is a Codex thread
    // that a later `claude --resume` looks for and never finds.
    await window.cove.chatUpdate(chatId, { provider: p, claudeSessionId: null })
    get().touchChat(workspaceId, chatId, { provider: p, claudeSessionId: null })
    if (!rememberDefault) return
    // The default follows the last explicit choice, so the next new chat lands
    // where they just were rather than back on whatever they started with.
    localStorage.setItem('cove.provider', p)
    set({ provider: p })
  },
  permissionMode:
    (localStorage.getItem('cove.permissionMode') as PermissionMode) || 'bypassPermissions',
  setPermissionMode: (m) => {
    localStorage.setItem('cove.permissionMode', m)
    set({ permissionMode: m })
  },
  // A preference saved before the picker moved to the 1M variants would name a
  // model the menu no longer lists — it would still run, but the pill would
  // label it "Default" and it would quietly be the 200K window.
  model: ((): string => {
    const saved = localStorage.getItem('cove.model') || ''
    const moved: Record<string, string> = { opus: 'opus[1m]', sonnet: 'sonnet[1m]' }
    return moved[saved] ?? saved
  })(),
  setModel: (m) => {
    localStorage.setItem('cove.model', m)
    set({ model: m })
  },

  switchSpace: (spaceId) => choose(spaceId, () => window.cove.spacesSwitch(spaceId)),
  createSpace: (name) => {
    // Its id is chosen here: a New chat pressed before main has answered already belongs to it.
    const id = crypto.randomUUID()
    return choose(id, () => window.cove.spacesCreate(name, true, id))
  },
  refresh: async () => {
    // A choice main already knows of: what this read answers is newer than it.
    const known = chosenSpace?.done ? chosenSpace : null
    const [fresh, parkedNow] = await Promise.all([
      window.cove.storeTree(),
      window.cove.storeParked?.().catch(() => null) ?? Promise.resolve(null)
    ])
    // The same projects again (an event came, nothing changed): keep the old object, so nothing
    // that reads the tree draws again. A new array on every event kept the whole window re-rendering.
    const tree = sameData(get().tree, fresh) ? get().tree : fresh
    // In one set with the tree: a frame with the new tree and the old parked list would unmount
    // the projects the switch just left.
    const parked = sameData(get().parked, parkedNow?.workspaces ?? [])
      ? get().parked
      : (parkedNow?.workspaces ?? [])
    const space = parkedNow?.space ?? null
    if (tree !== get().tree || parked !== get().parked || space !== get().space)
      set({ tree, parked, space })
    if (known && chosenSpace === known) chosenSpace = null
    const active = get().activeWorkspaceId
    const allIds = tree.flatMap((g) => g.workspaces.map((w) => w.id))
    if (!active || !allIds.includes(active)) {
      // Land where you left off in this workspace, else where you last were, else the first project.
      const mine = space ? localStorage.getItem(`activeWorkspace:${space}`) : null
      const saved = localStorage.getItem('activeWorkspace')
      const back = [mine, saved].find((id) => id && allIds.includes(id))
      set({ activeWorkspaceId: back ?? allIds[0] ?? null })
    }
    await get().refreshChats()
    // The split you were in comes back with its windows, once the projects and
    // their chats are known (a chat deleted meanwhile drops out of it).
    if (!splitRestored) {
      splitRestored = true
      const known = new Set(allIds)
      const splits = prunedSplits(get().splits, (t) => {
        if (!known.has(t.ws)) return false
        const list = get().chats[t.ws]
        return !list || list.some((c) => c.id === t.chat)
      })
      const current = splits.find((x) => x.id === localStorage.getItem(SPLIT_KEY)) ?? null
      persistSplits(splits, current)
      set({ splits, split: current })
      if (current) get().focusTile(current.focus)
    }
  },

  refreshChats: async () => {
    const all = await window.cove.chatListAll()
    const byWs: Record<string, Chat[]> = {}
    for (const c of all) (byWs[c.workspaceId] ??= []).push(c)
    set((s) => {
      // The chat list holds the workspace on screen only. A project of another workspace keeps the
      // list it had, so its views (and their agents) stay mounted while it is out of sight.
      for (const w of s.parked) if (!byWs[w.id] && s.chats[w.id]?.length) byWs[w.id] = s.chats[w.id]
      // Nothing changed in the list: no new `chats` / `activeChatId` objects, no redraw.
      if (
        sameData(s.chats, byWs) &&
        Object.entries(byWs).every(([w, l]) => l.some((c) => c.id === s.activeChatId[w]))
      )
        return s
      const active = { ...s.activeChatId }
      for (const [wsId, list] of Object.entries(byWs)) {
        // Keep the open conversation selected. Failing that, the one that was
        // on screen when the app last ran — this runs first at start, and
        // falling straight to the newest here is what reopened every project
        // on its latest chat after an update, not the one you were reading.
        if (list.some((c) => c.id === active[wsId])) continue
        active[wsId] = savedChat(s.space, wsId, list) ?? defaultChat(list) ?? ''
      }
      return { chats: byWs, activeChatId: active }
    })
  },

  refreshRoutines: async () => {
    // One call returns every routine (no workspace filter); group them by workspace.
    const all = await window.cove.routinesList()
    const byWs: Record<string, Routine[]> = {}
    for (const r of all) (byWs[r.workspaceId] ??= []).push(r)
    set({ routines: byWs })
  },
  startRoutinesListener: () => {
    get().refreshRoutines()
    window.cove.onRoutinesChanged(() => get().refreshRoutines())
  },
  openRoutineRun: (id) => set({ openRoutineRunId: id }),
  closeRoutineRun: () => set({ openRoutineRunId: null }),

  setActive: (id) => {
    localStorage.setItem('activeWorkspace', id)
    const space = get().space
    if (space && get().tree.some((g) => g.workspaces.some((w) => w.id === id)))
      localStorage.setItem(`activeWorkspace:${space}`, id)
    // Showing a workspace MEANS leaving whatever is covering it. Computer,
    // Chats, Dashboard, Skills, Routines and Settings all cover the workspace
    // entirely, so activating one underneath a surface changes nothing you can
    // see — the click looks broken.
    //
    // This used to be a line each caller wrote immediately above this one, and
    // half of the twelve callers didn't: the project row did, the New Chat
    // context menu didn't, and neither did opening a branch, keeping a
    // worktree, or a new browser tab. Every one of those is a "nothing
    // happens" report waiting to be filed, and the thirteenth caller would
    // have been a coin toss. There is no caller that wants a workspace
    // activated while something else stays on screen, so the rule lives here.
    //
    // The overlay is store state, so it is cleared directly rather than by
    // asking a listener to do it; Settings is React state in App, which is why
    // the event is still sent.
    set({ activeWorkspaceId: id, coldStart: false, overlay: null })
    window.dispatchEvent(new CustomEvent('cove:close-dashboard'))
  },
  resolveWorkspace: (deskId) => {
    const s = get()
    if (s.tree.some((g) => g.workspaces.some((w) => w.id === deskId))) return deskId
    for (const [wsId, chats] of Object.entries(s.chats)) {
      if (chats.some((c) => c.id === deskId)) return wsId
    }
    return null
  },
  setStatus: (workspaceId, status) =>
    set((s) => ({ statuses: { ...s.statuses, [workspaceId]: status } })),
  addPort: (workspaceId, port) =>
    set((s) => {
      const cur = s.ports[workspaceId] ?? []
      if (cur.includes(port)) return s
      // First time we see this port → surface a toast offering to open the preview.
      const ports = { ...s.ports, [workspaceId]: [...cur, port].slice(-5) }
      savePorts(ports) // persist so the chip survives an app restart
      // A server takes a moment to bind, so the chip goes up on the agent's
      // word and is checked shortly after — a port merely mentioned in passing
      // then drops out rather than sitting there green forever.
      window.setTimeout(() => void get().verifyPorts(), 4000)
      return { ports, toast: { workspaceId, port } }
    }),
  // Drop a port from the chip (e.g. after "Stop the server" kills it).
  removePort: (workspaceId, port) =>
    set((s) => {
      const ports = {
        ...s.ports,
        [workspaceId]: (s.ports[workspaceId] ?? []).filter((p) => p !== port)
      }
      savePorts(ports)
      return { ports }
    }),
  // After a restart, drop any persisted server that isn't actually listening
  // anymore (its process may not have survived) — keep the ones that did.
  verifyPorts: async () => {
    const current = get().ports
    const alive: Record<string, number[]> = {}
    for (const [ws, list] of Object.entries(current)) {
      const kept: number[] = []
      for (const p of list) if (await window.cove.checkPort(p)) kept.push(p)
      if (kept.length) alive[ws] = kept
    }
    savePorts(alive)
    set({ ports: alive })
  },
  toggleFiles: (workspaceId, deskId) =>
    set((s) => {
      const key = deskId ?? deskKey(s, workspaceId)
      // The saved state counts while the store has no entry (the desk reads it the same way):
      // without it the first Files click after a restart with the tree open did nothing.
      const next = !(s.filesOpen[key] ?? localStorage.getItem(`filesOpen:${key}`) === '1')
      localStorage.setItem(`filesOpen:${key}`, next ? '1' : '0')
      return { filesOpen: { ...s.filesOpen, [key]: next } }
    }),

  toggleBrowser: (workspaceId, current, deskId) =>
    set((s) => {
      const key = deskId ?? deskKey(s, workspaceId)
      const saved = localStorage.getItem(`paneOpen:${key}`)
      const effective = current ?? s.browserOpen[key] ?? (saved !== null ? saved === '1' : false)
      const next = !effective
      // Remembered so a code project's preview survives an app restart. Browser
      // projects deliberately don't restore (a cold start must not land on a
      // reloaded, often logged-out live page) — see the coldStart flag.
      localStorage.setItem(`paneOpen:${key}`, next ? '1' : '0')
      const browserOpen = { ...s.browserOpen, [key]: next }
      // Closing while the agent is browsing must STICK: without this record the
      // very next automation event auto-revealed the pane again, so during a
      // long agent-driven browse the card kept popping back over whatever the
      // user was doing ("it blocks every other action"). Cleared when the turn
      // goes idle, or when the pane is opened again.
      const userClosedPaneAt = { ...s.userClosedPaneAt }
      if (next) delete userClosedPaneAt[key]
      else userClosedPaneAt[key] = Date.now()
      return { browserOpen, coldStart: false, userClosedPaneAt }
    }),
  setHooksEnabled: (v) => set({ hooksEnabled: v }),

  openPreview: (workspaceId, port, deskId) => {
    // Check before opening: the chip is scraped from the agent's output, so it
    // can name a server that has since stopped. Showing ERR_CONNECTION_REFUSED
    // and leaving a green dot claiming it is running cannot both be right.
    void window.cove.checkPort(port).then((alive) => {
      if (!alive) void get().verifyPorts()
    })
    const focusWs = get().resolveWorkspace(workspaceId)
    set((s) => {
      // Visibility (browserOpen) is per chat; the URL to load is per chat's VIEW
      // (workspace::chat), so opening a preview in one chat doesn't change another.
      // deskId targets a specific (background) chat's desk/view; without it the
      // preview lands on the active chat, which was the "wrong session" bug.
      const key = deskId ?? deskKey(s, workspaceId)
      const view = deskId ? `${workspaceId}::${deskId}` : browserKey(s, workspaceId)
      localStorage.setItem(`paneOpen:${key}`, '1')
      const browserOpen = { ...s.browserOpen, [key]: true }
      return {
        ...(focusWs ? { activeWorkspaceId: focusWs } : {}),
        browserOpen,
        coldStart: false,
        previewUrls: { ...s.previewUrls, [view]: `http://localhost:${port}` },
        previewSeq: { ...s.previewSeq, [view]: (s.previewSeq[view] ?? 0) + 1 },
        toast: null
      }
    })
  },
  openUrl: (workspaceId, url, focus = true, deskId) => {
    const focusWs = focus ? get().resolveWorkspace(workspaceId) : null
    set((s) => {
      // deskId reveals on a specific (background) chat's desk/view; without it a
      // PDF/URL opened by a background chat's agent landed on the active chat.
      const key = deskId ?? deskKey(s, workspaceId)
      const view = deskId ? `${workspaceId}::${deskId}` : browserKey(s, workspaceId)
      localStorage.setItem(`paneOpen:${key}`, '1')
      const browserOpen = { ...s.browserOpen, [key]: true }
      // The viewer and the pane are the same slot, and the viewer wins it. A
      // text file left open therefore swallowed every PDF and image opened
      // afterwards: the row highlighted, the page loaded, and nothing changed
      // on screen. Whatever was asked for last is what you want to see.
      localStorage.removeItem(`openFile:${key}`)
      return {
        ...(focusWs ? { activeWorkspaceId: focusWs } : {}),
        browserOpen,
        coldStart: false,
        openFile: { ...s.openFile, [key]: null },
        previewUrls: { ...s.previewUrls, [view]: url },
        previewSeq: { ...s.previewSeq, [view]: (s.previewSeq[view] ?? 0) + 1 },
        toast: null
      }
    })
  },
  dismissToast: () => set({ toast: null }),
  setReloadOnIdle: (workspaceId, v) =>
    set((s) => ({ reloadOnIdle: { ...s.reloadOnIdle, [workspaceId]: v } })),
  markPreviewDirty: (workspaceId) =>
    set((s) =>
      s.previewDirty[workspaceId] ? s : { previewDirty: { ...s.previewDirty, [workspaceId]: true } }
    ),

  stopBrowsing: () => {
    // Stop the exact pane the agent is driving (workspace::chat) — stopping by
    // workspace id would miss a per-chat pane and the automation would carry on.
    const id = get().browsingPaneId
    if (id) window.cove.browserStopAutomation(id)
    set({ browsingWorkspaceId: null, browsingPaneId: null })
  },
  startBrowsingListener: () => {
    let timer: ReturnType<typeof setTimeout> | null = null
    window.cove.onBrowserActivity((paneId) => {
      // Routine runs drive an offscreen pane ("<workspaceId>::routine") — ignore
      // those; they must never steal the viewport or flip a panel open. Note the
      // suffix check is ::routine specifically: a per-chat pane is also
      // "<workspace>::<chatId>", and that one we DO want to reveal.
      if (paneId.endsWith('::routine')) return
      // paneId is "<workspace>::<chatId>" for a per-chat view (or bare workspace).
      const workspaceId = paneId.split('::')[0]
      const chatId = paneId.split('::')[1]
      const prevAt = chatId ? get().browsingAt[chatId] : undefined
      const nowAt = Date.now()
      const browsingAt =
        chatId && (!prevAt || prevAt.paneId !== paneId || nowAt - prevAt.at > 1000)
          ? { ...get().browsingAt, [chatId]: { at: nowAt, paneId } }
          : get().browsingAt
      set({ browsingWorkspaceId: workspaceId, browsingPaneId: paneId, browsingAt })
      // The agent is driving the in-app browser — reveal the preview pane if it's
      // hidden (e.g. a code project) so the user can watch what it's doing.
      const s = get()
      const known = namesIncognito(paneId) || s.tree.some((g) => g.workspaces.some((w) => w.id === workspaceId))
      // Reveal for the SPECIFIC chat whose agent is browsing (its own view), not
      // whichever chat happens to be active.
      const key = chatId ?? workspaceId
      // The user closed this pane mid-browse: that decision STICKS for the rest
      // of the turn. Re-revealing on every tool call made the card pop back over
      // whatever they were doing, endlessly, until the agent finished.
      if (known && !s.browserOpen[key] && !s.userClosedPaneAt[key]) {
        // Persist too — an agent-opened pane must survive restarts exactly like
        // a user-opened one (this was the hole: agent panes vanished on update).
        localStorage.setItem(`paneOpen:${key}`, '1')
        set({
          browserOpen: { ...s.browserOpen, [key]: true },
          agentRevealAt: { ...s.agentRevealAt, [key]: Date.now() }
        })
      }
      if (timer) clearTimeout(timer)
      // Auto-clear the indicator a few seconds after the last tool call.
      timer = setTimeout(() => set({ browsingWorkspaceId: null, browsingPaneId: null }), 4000)
    })
    // A turn finished: the user's "keep it closed" veto expires with the turn
    // that provoked it — the NEXT turn's browsing may reveal again.
    window.addEventListener('cove:workspace-idle', (e) => {
      const wsId = (e as CustomEvent<{ workspaceId: string }>).detail?.workspaceId
      if (!wsId) return
      const s = get()
      const keep: Record<string, number> = {}
      for (const [k, at] of Object.entries(s.userClosedPaneAt)) {
        if (s.resolveWorkspace(k) !== wsId && k !== wsId) keep[k] = at
      }
      if (Object.keys(keep).length !== Object.keys(s.userClosedPaneAt).length) {
        set({ userClosedPaneAt: keep })
      }
    })
    // Cold start: the agent navigated the browser before the preview was open.
    // Reveal it (and focus the project) so the pane gets created and the page shows.
    window.cove.onBrowserRequestOpen((paneId) => {
      // The broadcast carries the agent's pane id — "<workspace>::<chatId>" for a
      // per-chat view (or a bare workspace). Split it: the workspace is what the
      // tree and activeWorkspaceId want; the chat is what browserOpen keys on.
      const workspaceId = paneId.split('::')[0]
      const chatId = paneId.split('::')[1]
      const s = get()
      // Chats is in no group of the tree; only an incognito chat there has a pane of its own to open.
      if (!namesIncognito(paneId) && !s.tree.some((g) => g.workspaces.some((w) => w.id === workspaceId))) return
      // Reveal the pane in ITS OWN session so the page is ready when the user
      // looks — but never switch the active session for them. A background
      // session's agent opening a page must not yank you off the session you're
      // working in (it did, whenever the app was frontmost). You'll see the page
      // when you choose to go to that session; the agent drives it in the
      // meantime through the main process regardless of what's on screen.
      const key = chatId ?? workspaceId
      // Same veto as the activity path: a pane the user closed this turn stays
      // closed even for an explicit navigate — their close outranks the agent.
      if (s.userClosedPaneAt[key]) return
      // Persist here too. This handler runs BEFORE any browser:activity event
      // and marks the pane open in memory — which made the activity listener's
      // "not open yet" persist guard skip, so agent-opened panes still vanished
      // on restart (seen live: levantto-shop).
      localStorage.setItem(`paneOpen:${key}`, '1')
      set({
        browserOpen: { ...s.browserOpen, [key]: true },
        coldStart: false,
        agentRevealAt: { ...s.agentRevealAt, [key]: Date.now() }
      })
    })
  },

  setAccent: (a) => {
    // Choosing a named accent lets go of a colour of your own.
    localStorage.removeItem('cove.accentCustom')
    localStorage.setItem('cove.accent', a)
    set({ accent: a })
    applyAccent(a)
  },
  setTheme: (t) => {
    localStorage.setItem('cove.theme', t)
    set({ theme: t })
    get().applyTheme()
  },
  applyTheme: () => {
    const { theme } = get()
    const resolved =
      theme === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : theme
    document.documentElement.setAttribute('data-theme', resolved)
    window.cove.setTheme?.(theme)
  },
  loadChats: async (workspaceId) => {
    // Reuse an in-flight load so two concurrent callers can't each create a chat.
    const pending = chatLoadInflight.get(workspaceId)
    if (pending) return pending
    const run = (async (): Promise<Chat[]> => {
      const list = await window.cove.chatList(workspaceId)
      noteChatsSeen(list)
      for (const c of list) if (c.incognito === 1) noteIncognito(c.id)
      // A chat that has its copy is not waiting for one. The phone can cut the
      // branch now, and it clears the flag in main — this clears the window's
      // copy, which is otherwise mirrored straight back and the chat would sit
      // under "no branch yet" for ever with its branch row showing no chat.
      for (const c of list) {
        if (!c.cwd) continue
        try {
          localStorage.removeItem(`pendingBranch:${c.id}`)
        } catch {
          /* no storage: the flag was never set either */
        }
      }
      // Every project has at least one chat, so the UI never has an empty state
      // to special-case (pre-existing projects get theirs from the migration).
      // A project with no conversations stays that way. This used to make one
      // on the spot so the UI never had an empty state — but the sidebar reloads
      // chats whenever anything changes, so deleting your only chat recreated it
      // instantly and delete looked like it had done nothing. Clicking the
      // project row opens one when you actually want it.
      set((s) => {
        // The same list again (every project row reads its chats when it mounts, 34 of them at a
        // workspace switch): keep the objects, or each read redraws everything that reads chats.
        if (sameData(s.chats[workspaceId], list) && s.activeChatId[workspaceId]) return s
        // chat:list answers for the workspace on screen only: a project of another workspace keeps
        // the list it had, or its views (and their agents) would be unmounted while it is hidden.
        if (s.parked.some((w) => w.id === workspaceId) && s.chats[workspaceId]?.length) return s
        return {
          chats: { ...s.chats, [workspaceId]: list },
          activeChatId: {
            ...s.activeChatId,
            [workspaceId]:
            // `||`, not `??`: removeChat writes '' when it deletes the last
            // chat, and ?? kept that empty string — so the replacement chat was
            // created and then never selected, leaving the pane on "Starting…"
            // with no way back.
            // The loose chats' home is shared by every workspace: the chat it had open may
            // belong to the workspace just left, and is then not in this list.
              (s.activeChatId[workspaceId] &&
              (list.length === 0 || list.some((c) => c.id === s.activeChatId[workspaceId]))
                ? s.activeChatId[workspaceId]
                : '') ||
              // Prefer the chat that was on screen last run, if it still exists.
              (() => {
                if (list.length === 0) return ''
                return savedChat(s.space, workspaceId, list) ?? defaultChat(list) ?? ''
              })()
          }
        }
      })
      return list
    })()
    chatLoadInflight.set(workspaceId, run)
    try {
      return await run
    } finally {
      chatLoadInflight.delete(workspaceId)
    }
  },
  newChat: async (workspaceId, opts) => {
    const space = opts?.space !== undefined ? opts.space : spaceOnScreen()
    // A branch costs a directory, a git ref and a row in your sidebar, and until
    // you have said anything there is nothing to name it after. So a new chat is
    // only a conversation; the branch is cut on the first message, named from
    // what you actually asked for. A chat you open and never use leaves nothing
    // behind, which is where every stray wt-… branch came from.
    const ws = get()
      .tree.flatMap((g) => g.workspaces)
      .find((w) => w.id === workspaceId)
    const incognito = opts?.incognito === true
    const id = await window.cove.chatCreate(workspaceId, undefined, incognito, space ?? undefined)
    if (incognito) noteIncognito(id)
    // A repo, or a folder of them: either way there is something to cut a copy
    // of, and main decides which (chat-copy.ts). Not for an incognito chat: it
    // is meant to leave nothing behind, and a branch is something left behind.
    if (
      !incognito &&
      ws &&
      ws.kind !== 'browser' &&
      (await window.cove.projectCopyKind(ws.path)) !== null
    ) {
      try {
        localStorage.setItem(`pendingBranch:${id}`, '1')
      } catch {
        // no storage: the chat simply works in the folder, as it used to
      }
    }
    const list = await window.cove.chatList(workspaceId)
    if (spaceOnScreen() === space && list.some((c) => c.id === id)) {
      set((s) => ({
        chats: { ...s.chats, [workspaceId]: list },
        activeChatId: { ...s.activeChatId, [workspaceId]: id }
      }))
    } else {
      // Another workspace came on screen meanwhile: its list and its open chat stay as they are.
      // This one is the chat to come back to where it was started.
      try {
        if (space) localStorage.setItem(`activeChat:${space}:${workspaceId}`, id)
      } catch {
        /* no storage: the newest chat opens there instead */
      }
      // Away and back again: the list read above may be the other workspace's.
      if (spaceOnScreen() === space) {
        await get().refreshChats()
        if (get().space === space && get().chats[workspaceId]?.some((c) => c.id === id))
          get().selectChat(workspaceId, id)
      }
    }
    window.dispatchEvent(new CustomEvent('cove:workspace-idle', { detail: { workspaceId } }))
    return id
  },
  materializeBranch: async (workspaceId, chatId, hint) => {
    // Called once, immediately before the agent starts. Claim the flag FIRST:
    // two starts racing must not both cut a branch for one chat.
    // The chat row's `pending` is main's kv flag — without it, a chat created
    // on the PHONE and first used here read as not-pending (localStorage never
    // had it) and quietly worked in the project folder instead of branching.
    const known = get().chats[workspaceId]?.find((c) => c.id === chatId)
    if (known?.pending !== 1 && !isPendingBranch(chatId)) return null
    try {
      localStorage.removeItem(`pendingBranch:${chatId}`)
    } catch {
      /* claimed anyway */
    }
    const ws = get()
      .tree.flatMap((g) => g.workspaces)
      .find((w) => w.id === workspaceId)
    if (!ws || ws.kind === 'browser') return null
    // The rule itself lives in main: when a chat gets its own copy, and what
    // the branch is called. The phone's send path calls the same one, so a
    // conversation started there is not left running in the project folder.
    // git refusing (a name taken, an empty repo) comes back as null, and the
    // folder itself is a working answer — losing the message would not be.
    const cwd = await window.cove.chatEnsureBranch(chatId, ws.path, hint ?? '')
    if (!cwd) return null
    const list = await window.cove.chatList(workspaceId)
    set((s) => ({ chats: { ...s.chats, [workspaceId]: list } }))
    window.dispatchEvent(new CustomEvent('cove:workspace-idle', { detail: { workspaceId } }))
    return cwd
  },
  newBranch: async (workspaceId, name) => {
    // A branch is a second checkout of the project, on its own branch, with its
    // own conversation — the thing you make when you want the agent kept off
    // your files, or two of them running at once. The name is the user's, so
    // renameChat's auto-rename (superagent/* only) will not touch it later.
    const ws = get()
      .tree.flatMap((g) => g.workspaces)
      .find((w) => w.id === workspaceId)
    if (!ws || ws.kind === 'browser')
      return { ok: false as const, reason: 'not-a-project' as const }
    if ((await window.cove.projectCopyKind(ws.path)) === null) {
      return { ok: false as const, reason: 'not-a-repo' as const }
    }
    const wt = await window.cove.worktreeCreate(ws.path, { newBranch: name })
    // git refuses on a repo with no commits yet, or a name already taken.
    if (!wt) return { ok: false as const, reason: 'git-refused' as const }
    const id = await window.cove.chatCreate(workspaceId, wt.path)
    await window.cove.chatUpdate(id, { title: name })
    const list = await window.cove.chatList(workspaceId)
    set((s) => ({
      chats: { ...s.chats, [workspaceId]: list },
      activeChatId: { ...s.activeChatId, [workspaceId]: id }
    }))
    window.dispatchEvent(new CustomEvent('cove:workspace-idle', { detail: { workspaceId } }))
    return { ok: true as const, branch: wt.branch, path: wt.path }
  },
  openBranch: async (workspaceId, cwd) => {
    // Clicking a branch opens its conversation, and makes one only if it truly
    // has none. The check used to read the store's chat list, which can lag the
    // database by a tick — so a branch whose chat had just been created looked
    // empty, and clicking it made a SECOND chat on the same worktree. Ask the
    // database, not the cache. `cwd === null` is the project folder itself.
    const want = normalizeCwd(cwd)
    get().setActive(workspaceId)
    const list = await window.cove.chatList(workspaceId)
    set((s) => ({ chats: { ...s.chats, [workspaceId]: list } }))
    // Never a SECOND conversation in the project folder itself. A chat on a
    // branch has a copy of its own and cannot be disturbed; a chat on the folder
    // has no copy at all, so two of them are two agents editing one set of files
    // — which is precisely how two sessions trampled each other. main is a place
    // you visit, not a place a second agent can sit down in.
    if (cwd === null) {
      // The folder's own chat — not a New chat still waiting to cut its branch,
      // which has no cwd yet either and so looked the same: clicking the project
      // row opened that new chat instead of the project (the sidebar's rule, see
      // isFolderRoot).
      const onFolder = list.find(
        (c) => !c.cwd && (!(c.pending === 1 || isPendingBranch(c.id)) || list.length === 1)
      )
      if (onFolder) {
        get().selectChat(workspaceId, onFolder.id)
        return
      }
      // And never a FIRST one either. Clicking the project row opens the
      // conversation in the folder; if there is none it opens the project with
      // none, and the empty state offers + New chat. A chat appears when you
      // ask for one and at no other time — clicking a project to look at it
      // used to leave a new empty conversation behind every time.
      set((s) => ({ activeChatId: { ...s.activeChatId, [workspaceId]: '' } }))
      return
    }
    const existing = list.find((c) => normalizeCwd(c.cwd ?? null) === want)
    if (existing) {
      get().selectChat(workspaceId, existing.id)
      return
    }
    const id = await window.cove.chatCreate(workspaceId, cwd ?? undefined)
    const fresh = await window.cove.chatList(workspaceId)
    set((s) => ({
      chats: { ...s.chats, [workspaceId]: fresh },
      activeChatId: { ...s.activeChatId, [workspaceId]: id }
    }))
  },
  selectChat: (workspaceId, chatId) => {
    // Opening a conversation is reading it.
    get().markRead(chatId)
    localStorage.setItem(`activeChat:${workspaceId}`, chatId)
    set((s) => ({ activeChatId: { ...s.activeChatId, [workspaceId]: chatId } }))
  },
  keepWorktreeChat: async (workspaceId, chatId, folderStays = false) => {
    const chat = get().chats[workspaceId]?.find((c) => c.id === chatId)
    if (!chat?.cwd || !inWorktree(chat.cwd)) {
      return { ok: false as const, reason: 'not-worktree' as const }
    }
    const projectPath = worktreeProject(chat.cwd)
    const title = chat.title?.trim()
    const message = title && title !== 'New chat' ? title : 'Keep chat changes'
    let res = await window.cove.worktreeMerge(projectPath, chat.cwd, message, chatId, folderStays)
    // Nothing to land is a branch whose work is already in the base (its
    // commits squashed in, or taken from main) — the delete guard still counts
    // those commits as unkept. Keep then refused and the chat stayed, though
    // there was nothing to lose by closing it. Close it.
    if (!res.ok && res.reason === 'nothing') res = { ok: true, committed: false }
    if (res.ok) {
      window.dispatchEvent(new CustomEvent('cove:workspace-idle', { detail: { workspaceId } }))
      // The merge already removed the worktree, or said it stays; force skips the unkept-guard.
      const stays = await get().removeChat(workspaceId, chatId, true, folderStays || !!res.stays)
      // Nothing to land: the folder was tried only here, and whether it went is news.
      if (stays) res = { ...res, stays }
      get().setActive(workspaceId)
    }
    return res
  },
  removeChat: async (workspaceId, chatId, force = false, folderStays = false) => {
    const dying0 = get().chats[workspaceId]?.find((c) => c.id === chatId)
    // A worktree chat with unkept work must not vanish on a stray click: ask
    // Keep / Throw away / Cancel first.
    let asked = false
    // Not when its copy stays for another chat in it: then nothing of it is lost.
    const told =
      !force && dying0?.cwd && inWorktree(dying0.cwd)
        ? await window.cove.worktreeStays(dying0.cwd, chatId).catch(() => undefined)
        : undefined
    if (!force && !told && dying0?.cwd && inWorktree(dying0.cwd)) {
      const projectPath = worktreeProject(dying0.cwd)
      const st = await window.cove.worktreeStatus(projectPath, dying0.cwd).catch(() => null)
      if (st && (st.dirty || st.ahead > 0)) {
        asked = true
        const choice = await window.cove.chatConfirmUnkept()
        if (choice === 'cancel') return undefined
        if (choice === 'keep') {
          await keepChatChanges(workspaceId, chatId)
          return undefined // kept (and removed), or failed and the chat stays
        }
        // 'throw' falls through to the normal delete
      }
    }
    // A conversation is gone for good, from wherever it was closed: the Chats
    // list asked, a project's chats went on one click of a small ×. An unused
    // New chat is nothing to lose, so it goes without the question.
    if (
      !force &&
      !asked &&
      dying0 &&
      (dying0.title || dying0.claudeSessionId) &&
      !window.confirm(
        `Delete "${dying0.title ?? 'New chat'}"?\n\nThe conversation cannot be brought back.${told ? ` ${told}` : ''}`
      )
    )
      return undefined
    // Free the chat's native browser views (workspace::chat and its later tabs) — each a full Chromium
    // renderer that otherwise leaked for the life of the app, since only whole
    // workspaces were ever torn down (and even then by the bare id).
    window.cove.browserDestroyWorkspace(`${workspaceId}::${chatId}`)
    // Ask the database, not the store: a branch cut a moment ago is in the
    // chat's row before the store hears of it, and deleting from the stale copy
    // left that branch behind as a row with no conversation.
    const dying =
      (await window.cove.chatList(workspaceId)).find((c) => c.id === chatId) ??
      get().chats[workspaceId]?.find((c) => c.id === chatId)
    let stays: string | undefined
    // Told that its folder stays: it does, though the other chat may be gone by now.
    const promised = folderStays || !!told
    if (promised) stays = told
    else if (dying?.cwd && inWorktree(dying.cwd)) {
      const projectPath = worktreeProject(dying.cwd)
      // Await it, then tell the sidebar. Firing and forgetting left the branch
      // row on screen after its worktree was gone — the list is read from git,
      // and nothing had asked git again.
      stays = (await window.cove.worktreeRemove(projectPath, dying.cwd, chatId)).stays
      window.dispatchEvent(new CustomEvent('cove:workspace-idle', { detail: { workspaceId } }))
    }
    await window.cove.chatDelete(chatId, promised)
    if (promised)
      window.dispatchEvent(new CustomEvent('cove:workspace-idle', { detail: { workspaceId } }))
    const list = await window.cove.chatList(workspaceId)
    set((s) => {
      const active = s.activeChatId[workspaceId]
      return {
        chats: { ...s.chats, [workspaceId]: list },
        // Deleting the open chat falls back to the newest survivor.
        activeChatId: {
          ...s.activeChatId,
          [workspaceId]: active === chatId ? (defaultChat(list) ?? '') : active
        }
      }
    })
    // Nobody said so before: another chat came to work in the copy since, or git would not remove it.
    if (!force && !promised && stays) window.alert(`"${dying0?.title ?? 'New chat'}" is deleted. ${stays}`)
    return stays
  },
  renameChat: async (workspaceId, chatId, title, opts) => {
    // An automatic name is written only over itself (it was just stored), so main does not take it
    // for the person's own rename (main keeps those: shared/agent-title.ts).
    await window.cove.chatUpdate(chatId, opts?.auto ? { title, onlyIfTitle: title } : { title })
    get().touchChat(workspaceId, chatId, { title })
    // The chat's branch follows its title (auto-title and manual rename both
    // land here) — "superagent/wt-a3f9k" tells nobody anything; the chat's own
    // name does. Only auto-named superagent/* branches are renamed (main-side
    // guard), so a branch the user asked for by name is never touched. Renaming
    // never moves files — safe mid-session.
    const chat = get().chats[workspaceId]?.find((c) => c.id === chatId)
    // A branch outlives the chat: an incognito one's name is not written into it.
    if (chat?.cwd && inWorktree(chat.cwd) && chat.incognito !== 1) {
      const slug = branchSlug(title)
      if (slug) {
        void window.cove.worktreeRename(chat.cwd, slug).then(() => {
          // Nudge the sidebar chip (it re-reads the branch on this event).
          window.dispatchEvent(new CustomEvent('cove:workspace-idle', { detail: { workspaceId } }))
        })
      }
    }
  },
  touchChat: (workspaceId, chatId, patch) =>
    set((s) => ({
      chats: {
        ...s.chats,
        [workspaceId]: (s.chats[workspaceId] ?? []).map((c) =>
          c.id === chatId ? { ...c, ...patch } : c
        )
      }
    })),

  registerAgent: (workspaceId, agentId) =>
    set((s) => ({ agentIds: { ...s.agentIds, [workspaceId]: agentId } })),

  markUnread: (chatId) =>
    set((s) => (s.unread[chatId] ? s : { unread: { ...s.unread, [chatId]: true } })),
  heldUnread: {},
  flagUnread: (chatId) => {
    unseen(chatId)
    set((s) => ({
      unread: { ...s.unread, [chatId]: true },
      heldUnread: { ...s.heldUnread, [chatId]: true }
    }))
  },
  markRead: (chatId) => {
    // Reading it is reading it up to now. Written down, so quitting the app is
    // not the same as reading everything in it.
    // A mark set by hand before a restart lives only in the saved "seen"
    // times (0 = never): clearing it has to redraw the sidebar as well.
    const wasUnseen = readSeen()[chatId] === 0
    seenNow(chatId)
    set((s) => {
      if (!s.unread[chatId] && !s.heldUnread[chatId] && !wasUnseen) return s
      const next = { ...s.unread }
      delete next[chatId]
      const held = { ...s.heldUnread }
      delete held[chatId]
      return { unread: next, heldUnread: held }
    })
  },
  setBusy: (chatId, state) =>
    set((s) => {
      const prev = s.busy[chatId]
      // Reported from an effect on every turn tick; bail when nothing moved so
      // subscribers don't re-render on identical state.
      if (
        prev &&
        prev.generating === state.generating &&
        prev.turnActive === state.turnActive &&
        prev.background === state.background &&
        (prev.what ?? []).join('\n') === (state.what ?? []).join('\n') &&
        (prev.doing ?? '') === (state.doing ?? '') &&
        (prev.step ?? '') === (state.step ?? '')
      ) {
        return s
      }
      return { busy: { ...s.busy, [chatId]: state } }
    }),
  clearBusy: (chatId) =>
    set((s) => {
      if (!(chatId in s.busy)) return s
      const next = { ...s.busy }
      delete next[chatId]
      return { busy: next }
    }),

  setAgentLive: (workspaceId, chatId, value) =>
    set((s) => {
      const wasLive = chatId in s.agentLiveChats
      if (wasLive === value) return s
      const liveChats = { ...s.agentLiveChats }
      if (value) liveChats[chatId] = workspaceId
      else delete liveChats[chatId]
      // The workspace dot is the union: live if any of its chats still is.
      const anyLive = Object.values(liveChats).includes(workspaceId)
      return Boolean(s.agentLive[workspaceId]) === anyLive
        ? { agentLiveChats: liveChats }
        : { agentLiveChats: liveChats, agentLive: { ...s.agentLive, [workspaceId]: anyLive } }
    }),
  sendToClaude: (workspaceId, text) => {
    // Send as a chat message to the streaming agent (the single Chat mode). The
    // chat itself does the delivering: it knows which of the project's
    // conversations is on screen, and whether its process was reaped while the
    // project sat in the background (in which case it queues and wakes it).
    window.dispatchEvent(
      new CustomEvent('cove:easy-user-message', { detail: { workspaceId, text } })
    )
  },

  startHookListener: () => {
    // Hooks power the status badges + agent notifications; there's no user toggle
    // anymore, so keep them always on — install on first run if not present.
    window.cove.hooksStatus().then((v) => {
      if (v) set({ hooksEnabled: true })
      else window.cove.hooksInstall().then((res) => set({ hooksEnabled: res.ok }))
    })
    window.cove.onHookEvent((e) => {
      if (!e.workspaceId) return
      if (e.status) {
        set((s) => ({ statuses: { ...s.statuses, [e.workspaceId]: e.status! } }))
        // Refresh the preview when Claude finishes a turn, if enabled for this workspace.
        if (e.status === 'idle') {
          const s = get()
          // reloadOnIdle defaults to true (matches the toolbar toggle's default),
          // so a code project with the preview open refreshes after Claude's turn.
          // Browser projects have browserOpen undefined here, so they're skipped —
          // we don't want to reload a page the user is having Claude drive.
          // Only reload when the turn actually edited files: a turn that just
          // answered a question can't have changed the page, and reloading it
          // then is the "why does it keep refreshing?" annoyance.
          const dirty = s.previewDirty[e.workspaceId]
          // browserOpen is per active chat now; the pane is shared per workspace.
          const key = deskKey(s, e.workspaceId)
          if (dirty && s.browserOpen[key] && (s.reloadOnIdle[e.workspaceId] ?? true)) {
            window.cove.browserReload(e.workspaceId)
          }
          if (dirty) {
            set((st) => ({ previewDirty: { ...st.previewDirty, [e.workspaceId]: false } }))
          }
          // Let the file tree re-read the project (Claude may have added/removed files).
          window.dispatchEvent(
            new CustomEvent('cove:workspace-idle', { detail: { workspaceId: e.workspaceId } })
          )
        }
      }
      if (e.sessionId) {
        window.cove.updateWorkspace(e.workspaceId, { lastSessionId: e.sessionId })
      }
    })
    window.cove.onFocusWorkspace((workspaceId) => {
      if (workspaceId) set({ activeWorkspaceId: workspaceId })
    })
  },

  addGroup: async (name) => {
    const tree = await window.cove.createGroup(name?.trim() || 'New group')
    set({ tree })
  },
  renameGroup: async (id, name) => {
    const tree = await window.cove.updateGroup(id, { name })
    set({ tree })
  },
  deleteGroup: async (id) => {
    const tree = await window.cove.deleteGroup(id)
    set({ tree })
  },
  moveGroup: async (groupId, toIndex) => {
    const tree = await window.cove.moveGroup(groupId, toIndex)
    set({ tree })
  },
  // Through main's one path (shared/project-look.ts): Undo kept, the phone and the Conductor's card told.
  renameWorkspace: async (id, name) => {
    await window.cove.projectLookSet(id, { name })
    set({ tree: await window.cove.storeTree() })
  },
  toggleCollapse: async (id, collapsed) => {
    const tree = await window.cove.updateGroup(id, { collapsed: collapsed ? 1 : 0 })
    set({ tree })
  },
  // Straight to the folder picker — browser projects have their own entry
  // point (the Browse section's +), so the Code-vs-Browser chooser was a
  // pointless extra click.
  addWorkspace: async (groupId) => {
    await get().createCodeProject(groupId)
  },
  newProjectGroupId: null,
  closeNewProject: () => set({ newProjectGroupId: null }),
  createCodeProject: async (groupId) => {
    const picked = await window.cove.pickFolder()
    if (!picked) return
    const { tree, workspaceId } = await window.cove.createWorkspace(
      groupId,
      picked.name,
      picked.path
    )
    leaveFullWindowSurfaces()
    set({ tree, activeWorkspaceId: workspaceId, newProjectGroupId: null })
    await get().startFirstChat(workspaceId)
  },
  createBrowserProject: async (groupId) => {
    const { tree, workspaceId } = await window.cove.createBrowserWorkspace(
      groupId,
      'Browser project'
    )
    leaveFullWindowSurfaces()
    set({ tree, activeWorkspaceId: workspaceId, newProjectGroupId: null })
    await get().startFirstChat(workspaceId)
  },

  // A newly created project gets one root conversation. WorkspaceView must not
  // independently create another for code folders: those two paths used to
  // race and leave a duplicate nested "New chat / no branch yet" row.
  moveChatOut: async (chatId, toWorkspaceId, follow = false) => {
    const from = Object.keys(get().chats).find((wid) =>
      (get().chats[wid] ?? []).some((c) => c.id === chatId)
    )
    const moved = await window.cove.chatMoveToWorkspace(chatId, toWorkspaceId)
    if (!moved) return false
    // Both ends of the move, so the row leaves its project and arrives in
    // Chats without waiting for anything else to reload them.
    await get().loadChats(toWorkspaceId)
    // A window of a split keeps showing it, from its new project.
    const retarget = (sp: Split): Split => ({
      ...sp,
      tiles: sp.tiles.map((t) => (t.chat === chatId ? { ...t, ws: toWorkspaceId } : t))
    })
    if (get().splits.some((sp) => sp.tiles.some((t) => t.chat === chatId))) {
      const splits = get().splits.map((sp) =>
        sp.tiles.some((t) => t.chat === chatId) ? retarget(sp) : sp
      )
      const cur = get().split ? (splits.find((x) => x.id === get().split!.id) ?? null) : null
      persistSplits(splits, cur)
      set({ splits, split: cur })
    }
    if (follow && from && get().activeChatId[from] === chatId) {
      await get().loadChats(from)
      const home = await window.cove.desktopChatHome?.()
      if (home?.workspaceId === toWorkspaceId) get().setOverlay('chats')
      else get().setActive(toWorkspaceId)
      get().selectChat(toWorkspaceId, chatId)
      return true
    }
    if (from) {
      await get().loadChats(from)
      set((s) => {
        const active = { ...s.activeChatId }
        if (active[from] === chatId) active[from] = defaultChat(s.chats[from] ?? []) ?? ''
        return { activeChatId: active }
      })
    }
    return true
  },
  moveChat: async (chatId, beforeChatId) => {
    const workspaceId = Object.keys(get().chats).find((wid) =>
      (get().chats[wid] ?? []).some((c) => c.id === chatId)
    )
    if (!workspaceId) return
    const list = get().chats[workspaceId] ?? []
    const to = list.findIndex((c) => c.id === beforeChatId)
    if (to < 0) return
    // Move it locally first: a list that waits for the database to answer
    // snaps back under the pointer before it settles.
    const from = list.findIndex((c) => c.id === chatId)
    if (from < 0) return
    const next = [...list]
    next.splice(from, 1)
    next.splice(to, 0, list[from])
    set((s) => ({ chats: { ...s.chats, [workspaceId]: next } }))
    await window.cove.chatMove(chatId, to)
  },

  startFirstChat: async (workspaceId) => {
    const existing = await window.cove.chatList(workspaceId)
    if (existing.length > 0) {
      set((s) => ({
        chats: { ...s.chats, [workspaceId]: existing },
        activeChatId: { ...s.activeChatId, [workspaceId]: defaultChat(existing) ?? '' }
      }))
      return
    }
    const id = await window.cove.chatCreate(workspaceId)
    const list = await window.cove.chatList(workspaceId)
    set((s) => ({
      chats: { ...s.chats, [workspaceId]: list },
      activeChatId: { ...s.activeChatId, [workspaceId]: id }
    }))
  },
  // Open a known folder (e.g. a git sub-repo) as its own code project + session.
  openFolderAsProject: async (groupId, name, path) => {
    const existing = get()
      .tree.flatMap((g) => g.workspaces)
      .find((w) => w.path === path)
    if (existing) {
      leaveFullWindowSurfaces()
      set({ activeWorkspaceId: existing.id }) // already open — just focus it
      return
    }
    leaveFullWindowSurfaces()
    const { tree, workspaceId } = await window.cove.createWorkspace(groupId, name, path)
    set({ tree, activeWorkspaceId: workspaceId })
    await get().startFirstChat(workspaceId)
  },
  removeWorkspace: async (id) => {
    // Tear down ALL of the workspace's browser views. The PTY and Easy-mode agent
    // are stopped by their panes' unmount effects, but WebContentsViews have no
    // such hook, and each conversation has its own (workspace::chat) — the old
    // bare-id destroy missed every per-chat pane, leaking them all.
    window.cove.browserDestroyWorkspace(id)
    const tree = await window.cove.deleteWorkspace(id)
    set({ tree })
    if (get().activeWorkspaceId === id) {
      const first = tree.flatMap((g) => g.workspaces)[0]
      set({ activeWorkspaceId: first?.id ?? null })
    }
  },
  moveWorkspace: async (workspaceId, toGroupId, toIndex) => {
    const tree = await window.cove.moveWorkspace(workspaceId, toGroupId, toIndex)
    set({ tree })
  }
}))

/**
 * While `active`, register an open HTML overlay so the native browser view
 * hides itself (native WebContentsViews always paint above HTML and would
 * otherwise cover slide-overs and modals).
 */
export function useOverlayLock(active = true): void {
  const enterOverlay = useStore((s) => s.enterOverlay)
  const exitOverlay = useStore((s) => s.exitOverlay)
  useEffect(() => {
    if (!active) return
    enterOverlay()
    return exitOverlay
  }, [active, enterOverlay, exitOverlay])
}

/**
 * Keep a chat's changes, and when they clash, offer the one thing that can
 * actually fix it: the agent that wrote them. A conflict leaves everything
 * untouched, so there is nothing to undo first — the agent merges the base into
 * its own branch, resolves, and commits, after which Keep goes through. Every
 * other failure is just reported; they are things only the user can settle.
 */
export async function keepChatChanges(
  workspaceId: string,
  chatId: string,
  /** The person was told its folder stays. */
  folderStays?: boolean
): Promise<void> {
  const s = useStore.getState()
  const res = await s.keepWorktreeChat(workspaceId, chatId, folderStays)
  if (res.ok) {
    // Not said before the Keep: a chat came to work there since, or git would not remove it.
    if (res.stays && !folderStays) window.alert(`Its changes are kept and the chat is closed. ${res.stays}`)
    return
  }
  if (res.reason !== 'conflict') {
    window.alert(keepErrorText(res.reason, res.detail, res))
    return
  }
  const ask = window.confirm(
    `${clashWords(res.repo ?? 'the project')}\n\n` +
      'Nothing has been changed. Shall the agent in this chat sort it out for you?'
  )
  if (!ask) return
  s.setActive(workspaceId)
  s.selectChat(workspaceId, chatId)
  s.sendToClaude(
    workspaceId,
    `Keeping this chat's changes failed${res.repo ? ` in ${res.repo}` : ''}: they conflict with ` +
      'what is already on the branch this chat was created from. Please merge that base branch ' +
      `into this one${res.repo ? ' in that repository' : ''}, resolve every conflict, check the ` +
      'project still builds, and commit the result. Tell me when it is ready to keep again.'
  )
}

/**
 * Remove a branch that has no chat of its own in the sidebar, after `question`. Another chat can still work
 * in its folder (an archived one, one in another project): then it stays, and the person reads why.
 */
export async function removeBranchFolder(
  projectPath: string,
  wtPath: string,
  name: string,
  question: string
): Promise<void> {
  const kept = (why: string): void => window.alert(`"${name}" was not removed.\n\n${why}`)
  const stays = await window.cove.worktreeStays(wtPath).catch(() => undefined)
  if (stays) return kept(stays)
  if (!window.confirm(question)) return
  const r = await window.cove.worktreeRemove(projectPath, wtPath)
  window.dispatchEvent(new CustomEvent('cove:workspace-idle'))
  if (r.stays) kept(r.stays)
}

// End-to-end tests reach state that only a running agent would otherwise set
// (a chat with background work, say). Off unless a test asks for it.
if (typeof localStorage !== 'undefined' && localStorage.getItem('cove.e2e') === '1')
  (window as unknown as { __store?: typeof useStore }).__store = useStore

// Split view and the active chat agree, however the active chat changed: the
// sidebar, ⌘K, a new chat, an agent opening a conversation. A chat that is in
// the split focuses its window; any other chat leaves the split, which waits in
// the sidebar. Chats or projects that are gone drop out of every split.
useStore.subscribe((st, prev) => {
  const moved =
    st.activeWorkspaceId !== prev.activeWorkspaceId || st.activeChatId !== prev.activeChatId
  const gone = st.chats !== prev.chats || st.tree !== prev.tree
  if (!moved && !gone) return
  if (gone && st.splits.length) {
    const known = new Set(st.tree.flatMap((g) => g.workspaces.map((w) => w.id)))
    const alive = (t: SplitTile): boolean => {
      if (st.tree.length && !known.has(t.ws) && t.ws !== chatHomeId) return false
      const list = st.chats[t.ws]
      return !list || list.some((c) => c.id === t.chat)
    }
    const splits = prunedSplits(st.splits, alive)
    if (splits.length !== st.splits.length || splits.some((x, i) => x !== st.splits[i])) {
      const current = st.split ? (splits.find((x) => x.id === st.split!.id) ?? null) : null
      persistSplits(splits, current)
      useStore.setState({ splits, split: current })
      return
    }
  }
  if (!moved || !st.split) return
  const ws = st.activeWorkspaceId
  const i = tileIndex(st.split, ws, ws ? st.activeChatId[ws] : undefined)
  if (i === st.split.focus) return
  if (i >= 0) {
    const split = { ...st.split, focus: i }
    useStore.setState({ split, splits: st.splits.map((x) => (x.id === split.id ? split : x)) })
  } else if (ws) {
    persistSplits(st.splits, null)
    useStore.setState({ split: null })
  }
})

/**
 * The iPad made, changed or took apart a split: the window takes the list over. The one on screen follows,
 * and the chat you are in stays the one with the keys; taken apart, that chat stays open alone.
 */
export function adoptSplits(raw: string, starting = false): void {
  const st = useStore.getState()
  const splits = parseSplits(raw)
  // Before the projects are read: the split you were in is put back later (splitRestored), by its id.
  if (starting) return useStore.setState({ splits })
  const { split, moved } = splitFrom(st.split, splits)
  persistSplits(splits, split)
  useStore.setState({ splits, split })
  if (split && moved) st.focusTile(split.focus)
}
if (typeof window !== 'undefined') window.cove?.onSplitsChanged?.(adoptSplits)

// Each workspace (Space) remembers the project and the chats it was on, however they changed: the
// sidebar (setActive), a split's window, an agent focusing its project, a preview or file opening,
// New chat. Only setActive used to write it, so a switch back landed on an older project.
useStore.subscribe((st, prev) => {
  if (st.activeWorkspaceId === prev.activeWorkspaceId && st.activeChatId === prev.activeChatId)
    return
  const space = st.space
  try {
    const ws = st.activeWorkspaceId
    // Only a project of the workspace on screen: right after a switch the old one is still active
    // for a moment, before refresh lands on the new workspace's.
    if (
      ws &&
      ws !== prev.activeWorkspaceId &&
      st.tree.some((g) => g.workspaces.some((w) => w.id === ws))
    ) {
      localStorage.setItem('activeWorkspace', ws)
      if (space) localStorage.setItem(`activeWorkspace:${space}`, ws)
    }
    if (st.activeChatId !== prev.activeChatId)
      for (const [wsId, chatId] of Object.entries(st.activeChatId)) {
        if (!chatId || chatId === prev.activeChatId[wsId]) continue
        // Not a chat this workspace does not list (a parked project's, or the old one's).
        if (!(st.chats[wsId] ?? []).some((c) => c.id === chatId)) continue
        localStorage.setItem(`activeChat:${wsId}`, chatId)
        if (space) localStorage.setItem(`activeChat:${space}:${wsId}`, chatId)
      }
  } catch {
    /* storage unavailable: nothing to remember with */
  }
})

// Remember the full-window view as it changes, however it changed (a click, a
// shortcut, opening a project), for the next start to come back to.
useStore.subscribe((st, prev) => {
  if (st.overlay === prev.overlay) return
  try {
    localStorage.setItem('cove.overlay', st.overlay ?? '')
  } catch {
    /* storage unavailable: nothing to remember with */
  }
})

// The Conductor set the app's default model (conductor_set_model, scope app): the default every
// chat that never picked one runs on, kept where the window keeps it.
if (typeof window !== "undefined") window.cove?.onDefaultModelChanged?.((m) => {
  if (useStore.getState().model !== m) useStore.getState().setModel(m)
})
