import type { Bookmark, BookmarkFolder, Bookmarks, ClearRange, VisitRow } from '../shared/browser-library'
import type { BuildsPage } from '../shared/builds'
import type {
  AppleConnectInput,
  AppleConnectResult,
  AppleKeysHere,
  AppleP8Result
} from '../shared/apple-key'
import type { AnswerHow } from '../shared/decisions'
import type { PermissionAnswer, PermissionCard } from '../main/site-permissions'
import type { DownloadAct } from '../main/page-downloads'
import type { DownloadRow } from '../shared/page-downloads'
import type { ChatRef } from '../main/chat-spaces'
export type { ChatRef }
import type { RemoveResult } from '../shared/folder-stays'
import type { AppGiven, AppStarted, UserApp } from '../shared/user-apps'
import { MEETING_EVENT, type MeetingsApi } from '../shared/meetings'
import type { MacAsk, MacConnected, MacView } from '../shared/user-app-mac'
import { INBOX_CALLS, INBOX_EVENT, type InboxApi } from '../shared/inbox'
import type { Opened, Saved, ShareCheck } from '../main/user-app-share'
import type { CutWhy, EndStep } from '../shared/queued-interrupt'
import type { LoginMeta, LoginInput } from '../shared/logins'
import type { KeyAnswer, KeyAnswerResult, KeyAskView, KeyMeta, ShortUse } from '../shared/keys'
import type { RemoteEnv, ProbeResult as RemoteProbe } from '../shared/remote-env'
const transcriptFlushers = new Set<() => Promise<void>>()
import type { TermTab } from '../shared/terminal'
import type { ConductorSession } from '../shared/conductor'
import type { AutoPick } from '../shared/auto-model'
import type { UntilDoneState } from '../shared/keep-until-done'
import type { AuthNotice, AuthWaitView } from '../shared/auth-expired'
import type { AskVia, AskView } from '../shared/ask-link'
import type { ChoiceSpec } from '../shared/ask-block'
import type { AgentDetails } from '../shared/agent-card'
import type { SpaceIcon } from '../shared/space-icon'
import type {
  ConductorCleanupView,
  ConductorCleanupPreviewItem,
  ConductorFolderItem,
  ConductorFoldersView,
  FolderChoice
} from '../shared/conductor-cleanup'
import type { BulkAsk, BulkFilter, BulkSettled } from '../shared/conductor-bulk-delete'
import type { BulkEvent } from '../main/conductor-bulk-flow'
import type { TriageEvent } from '../shared/conductor-triage'
import type { Contact, FieldDef } from '../shared/contacts'
import type { CliInfo } from '../shared/cli-update'
import type {
  TranscriptPatch,
  TranscriptSnapshot,
  TranscriptAck,
  TranscriptTail
} from '../shared/transcript'
import type { LogMark, SentMessage } from '../shared/lost-sends'
import type { ChatMark } from '../shared/chat-marks'
import type { MailConnectionStatus } from '../shared/mail'
import type { CloudChoice, CloudInstallRoute, CloudProvider, CloudState } from '../shared/cloud-cli'
import type {
  FloatAction,
  FloatCommand,
  FloatPlace,
  FloatSize,
  FloatState
} from '../shared/float-chat'
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'

/** The app's own screens an agent can ask for (main/app-tools.ts app_open_view). */
export type AppView =
  | 'settings'
  | 'computer'
  | 'chats'
  | 'today'
  | 'routines'
  | 'archived'
  | 'board'
  | 'contacts'
  | 'files'
  | 'browser'
  | 'simulator'

/** One subscription an agent can run on (main/accounts.ts). */
export interface Account {
  id: string
  provider: 'claude' | 'codex' | 'antigravity'
  name: string
  /** 'config': a Claude account signed in fully, in a config folder of its own. */
  kind: 'login' | 'token' | 'home' | 'config' | 'apikey'
  limitedUntil: number | null
  detail: string
  needsAuth: string | null
  /** The CLI refused the account as a whole (org disabled access…); tried again later. */
  blockedReason?: string | null
  /** How much of its allowance is used, as last read (main/usage.ts). */
  usage: {
    windows: { label: string; percent: number; resetsAt: number | null; model?: string }[]
    at: number
    /** Claude's extra usage is on with credit left: a full window does not stop the account. */
    credits?: boolean
  } | null
  /** New chats of this agent start on it. */
  isDefault: boolean
  /** An API key: what Superagent's own turns on it cost (shared/key-spend.ts). */
  spend?: {
    today: { tokens: number; costUsd: number; turns: number }
    month: { tokens: number; costUsd: number; turns: number }
    since: string | null
  }
}

/** A claude.ai connector of a Claude account (main/connectors.ts). */
export interface Connector {
  name: string
  url: string
  status: 'connected' | 'needs-auth' | 'failed' | 'other'
}

/** An account ran dry mid-chat; what the window may do about it. */
export interface LimitNotice {
  chatId: string
  provider: 'claude' | 'codex' | 'antigravity'
  account: { id: string; name: string }
  until: number | null
  alternatives: { id: string; name: string }[]
  switchedTo: { id: string; name: string } | null
  mode: 'ask' | 'auto'
  /** The account was refused as a whole, not out of allowance: the CLI's words. */
  blocked?: string
  /** Other agents that are signed in and have allowance, in the order to try. */
  agents: ('claude' | 'codex' | 'antigravity')[]
  /** Auto mode with no account left on this agent: the one the chat should move to. */
  switchedToAgent: 'claude' | 'codex' | 'antigravity' | null
  /** With an order across agents: the other agent's account the chat moved to. */
  switchedToAccount?: { id: string; name: string } | null
  /** "weekly limit", "5-hour limit", when the CLI named it. */
  window?: string | null
  /** The instruction to send again on the new account (it may not be one this window typed). */
  again?: string
  /** Every account is out: when the first resets; main carries the chat on then. */
  resumeAt?: number | null
  /** The chat was pinned to the account that ran out by hand; the note says it moved anyway. */
  pinned?: boolean
  /**
   * What to send once the chat runs again: a short carry-on in the same conversation
   * (`quiet`, Superagent's own words), or the message itself for a fresh one.
   */
  carryOn?: { text: string; quiet: boolean; place?: number } | null
}

export interface BrowserState {
  url: string
  title: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  favicon?: string // data: URI of the current page's favicon, if loaded
  /** The new tab page. */
  empty?: boolean
  /** The page did not load: `title` is ours, not the page's. */
  failed?: boolean
  /** The page is there, not only on its way. */
  arrived?: boolean
  /** Agents are shut out: a site opened with a browser sign-in, or a page that came from one. `url` is that site. */
  closed?: 'site' | 'page'
  /** It shuts agents out: signed in to, or asking for it. Loaded again, it would ask again (BrowserTabs). */
  asks?: boolean
  /** The site it asks for, while there is no page of it yet. */
  asksAt?: string
  /** Where a closed page really is, or the site that asks for a sign-in, for the address bar only: never saved. */
  bar?: string
  /** The same for the tab, when `url` is another site: shown, never saved or told to agents. */
  tabName?: string
  /** A sign-in question is on the page: which one, so that another is told apart. */
  asking?: number
  /** The page is a PDF, which has a zoom of its own: our buttons reach it ('zoom') or not ('plain'). */
  pdf?: 'zoom' | 'plain'
}

export interface Workspace {
  id: string
  groupId: string
  name: string
  path: string
  position: number
  browserUrl: string | null
  lastSessionId: string | null
  kind: 'app' | 'browser'
  /** The workspace (Space) it is filed in. */
  spaceId?: string | null
}

/** A person's workspace (work, hobby…); `active` is the one on screen. */
export interface SpacesState {
  spaces: { id: string; name: string; position: number }[]
  active: string
}

export interface TreeGroup {
  id: string
  name: string
  color: string
  collapsed: number
  position: number
  workspaces: Workspace[]
}

export interface Routine {
  id: string
  workspaceId: string
  workspacePath: string
  prompt: string
  intervalMs: number
  enabled: number
  nextRunAt: number
  lastRunAt: number | null
  lastRunStatus: 'ok' | 'error' | 'running' | 'skipped' | null
  lastRunSummary: string | null
  lastRunTranscript: string | null
  runCount: number
  lastRunTokens: number
  /** The conversation that set it up, when an agent did. */
  chatId?: string | null
  /** An app's agent working by itself, at `schedule` (shared/app-schedule.ts). */
  appId?: string | null
  schedule?: string | null
}

export type { Contact, FieldDef }

/** What the Contacts tab may change: the columns, and the project's own fields by label. */
export type ContactEdit = Partial<Omit<Contact, 'fields'>> & { fields?: Record<string, string> }

/** One run of a routine, from the history the overview shows. */
export interface RoutineRun {
  id: string
  routineId: string
  startedAt: number
  endedAt: number | null
  status: 'ok' | 'error' | 'running' | 'skipped'
  tokens: number
  summary: string | null
}

/** One step in a routine run's transcript (JSON-encoded in Routine.lastRunTranscript). */
export type RoutineStep =
  | { kind: 'thinking'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; name: string; input?: string }

/** One conversation inside a project. A project can hold many. */
/** Remote control, as Settings shows it. */
export interface RemoteControlStatus {
  supported: boolean
  enabled: boolean
  /** Terminals and scripting apps allowed, at the Mac. */
  shells: boolean
  active: boolean
  asking: boolean
  device: string
  since: number
  paused: string | null
  /** Why it cannot run yet (a permission), in words. */
  note: string
}

/** What computer use needs, and has. */
export interface ComputerStatus {
  supported: boolean
  enabled: boolean
  screen: boolean
  accessibility: boolean
  helper: boolean
  /** macOS would not give Superagent ⌥Esc: only the Stop buttons work. */
  stopKeyRefused?: boolean
  /** A ring is shown where an action is about to happen. */
  ring?: boolean
  /** How fast the pointer glides: slow, normal or fast. */
  cursorSpeed?: 'slow' | 'normal' | 'fast'
  /** The colour of what is drawn on the screen for the person. */
  overlayColor?: string
  /** A question asked at the dot carries a picture of the screen as it was then. */
  glance?: boolean
  focused?: boolean
  steps?: boolean
  askApps?: boolean
  /** Seconds the review pause counts down before a Send or a quit goes ahead. */
  pauseSecs?: number
  /** A Send or a quit waits for a yes instead of a countdown. */
  pauseAlwaysAsk?: boolean
  /** Whether a person's Esc, keys and mouse are heard. */
  keyWatch?: 'off' | 'on' | 'needs-permission' | 'missing'
  /** Standing answers: apps it may always work in ('allow') or only look at ('look'). */
  rules?: { id: string; name: string; level: 'allow' | 'look' }[]
  /** Apps it never works in: the built-in ones by name, and the user's own. */
  builtInDenied?: string[]
  denied?: { id: string; name: string }[]
}

export interface Chat {
  id: string
  workspaceId: string
  title: string | null
  /**
   * The resumable session id for whichever agent owns this chat — a Claude
   * session id or a Codex thread id, depending on `provider`. The name is
   * historical; renaming it would touch every reader for no behavioural gain.
   */
  claudeSessionId: string | null
  /** Which agent runs this chat. Chats from before the second backend are Claude's. */
  provider: AgentProvider
  updatedAt: number
  pinned: number
  /** When it was pinned — fixes the Pinned list's order; null while unpinned. */
  pinnedAt: number | null
  /** Worktree override — the chat's agent runs here instead of the project path. */
  cwd: string | null
  /** 1 for an incognito chat: not on the phone, deleted when it ends. */
  incognito?: number
  /** Favorites: 0 no, 1 starred by hand, 2 added by the daily sweep (shared/favorites.ts). */
  favorite?: number
  /** Starred at, or for an auto one the last time you worked in it; orders the section. */
  favoriteAt?: number | null
  /** Conductor: the session number (#101…) of a chat connected to a project's Main, when it has one. */
  ticketNumber?: number | null
  /** The Main chat it is connected to; null when it is not. */
  conductorParentId?: string | null
  /** When it was closed from the Conductor; null while active. */
  conductorClosedAt?: number | null
  /** When it was archived: out of every list, kept whole (main/chat-archive.ts); null otherwise. */
  archivedAt?: number | null
  /**
   * 1 while the chat is waiting to cut its own branch on its first message.
   * Comes from main's kv — the one copy both the window and the phone write —
   * so a chat created on either device reads the same on both.
   */
  pending: 0 | 1
  /**
   * What the conversation is at, in one line (the agent's last reply, trimmed):
   * the sidebar's subtitle. Comes from main's kv; absent until a turn has ended.
   */
  now?: string | null
}

/** One message matching a search query — chat.search's shape, shared with the phone. */
export interface ChatSearchHit {
  chatId: string
  workspaceId: string
  title: string | null
  ts: number
  role: 'user' | 'assistant'
  snippet: string
}

export interface HookEvent {
  workspaceId: string
  event: string
  status?: 'idle' | 'working' | 'needs-you'
  sessionId?: string
  body: Record<string, unknown>
}

import type { PairPayload, WireLoop } from '../shared/companion-protocol'
/** The /loop running in a chat — the same shape the phone gets. */
export type ChatLoop = WireLoop
import type { AgentProvider } from '../shared/agent-provider'
import type { SimRow } from '../shared/sim-cleanup'
import type { CleanupAnswer, CleanupView } from '../shared/cleanup-agent'
import type { BigItem } from '../shared/big-items'
import type { LibraryPrompt, PromptInput, SaveResult } from '../shared/prompt-library'

/** What Settings → Simulators shows. */
export interface SimCleanupState {
  rows: SimRow[]
  totalBytes: number
  auto: boolean
}

/** Which browser a project's agent uses: the built-in pane, or the user's real one. */
export type BrowserChoice = 'builtin' | 'brave' | 'chrome' | 'edge'
import type { DetectedIcon } from '../main/project-icon'

/** Everything Settings → Phone shows. Mirrors companion/index.ts CompanionState. */
export interface CompanionState {
  machineId: string
  relay: {
    url: string
    state: 'connected' | 'reconnecting' | 'offline'
    error: string
    /** Today's bytes against the relay's daily ceiling; null until it says. */
    usage: {
      day: string
      bytes: number
      limit: number
      tier?: 'free' | 'plus'
      until?: number
    } | null
  }
  devices: {
    id: string
    name: string
    model: string
    pushToken: string | null
    pushEnv: string
    createdAt: number
    lastSeenAt: number | null
  }[]
  connected: string[]
  pairing: {
    open: boolean
    /** Two different phones used the last code, so neither was paired. */
    conflict?: boolean
    payload?: PairPayload
    code?: string
    expiresAt?: number
    request?: { device: { id: string; name: string; model: string } }
  }
  keepAwake: boolean
  keepAwakeAlways: boolean
  /** The same-Wi-Fi switch; null where this Mac cannot do it. */
  directOn: boolean | null
}

/** A prompt-injection gate awaiting the user's tap before a tool runs. */
export type { LoginMeta, LoginInput, RemoteEnv, RemoteProbe }

export interface LoginOffer {
  offerId: string
  workspaceId: string
  chatId: string | null
  site: string
  username: string
  /** A saved login for this site and user exists: the offer is to update its password. */
  update: boolean
}

export interface GuardrailAsk {
  requestId: string
  workspaceId: string
  sessionId: string
  toolName: string
  preview: string
  /** 'permission' = a real Ask-mode prompt; 'guardrail' = the prompt-injection gate;
   *  'browser' = may the agent move to the user's own browser (toolName is its name). */
  kind?: 'guardrail' | 'permission' | 'handoff' | 'browser' | 'login' | 'key'
  /** A command that uses a kept key: its sentence, and what the agent says it is for. */
  card?: {
    note: string
    says: string
    always?: string
    noAlways?: string
    hour?: string
    short?: ShortUse
    once?: string
  }
  /** Why the guard card asks; then it asks each time. */
  why?: string
  /** After this nobody can answer it. */
  expiresAt?: number
  /** A saved login's card: why it has no "Always for this project". */
  noAlways?: string
}

export interface BoardCard {
  id: string
  workspaceId: string
  title: string
  body: string
  status: 'todo' | 'doing' | 'testing' | 'done'
  chatId: string | null
  branch: string | null
  images: string[]
  tags: string[]
  position: number
  createdAt: number
  updatedAt: number
  /** Set only when this card is showing on a root project's board but actually
   *  belongs to a repo nested inside it — the name of that repo. */
  repo?: string
}

export interface CalendarEvent {
  id: string
  title: string
  /** ISO: YYYY-MM-DD (all-day) or YYYY-MM-DDTHH:mm (timed). */
  start: string
  end: string | null
  allDay: boolean
  notes: string
  color: string | null
  createdAt: number
  updatedAt: number
}

/** How a held request ended; none of it for one whose time ran out. */
export interface GuardrailEnd {
  outcome?: 'approved' | 'denied' | 'expired'
  by?: 'desktop' | 'ios'
  how?: AnswerHow
}

export interface ConductorState {
  chatId: string
  routing: 'confirm' | 'auto'
  sessions: ConductorSession[]
  unlinked: { chatId: string; title: string }[]
  mainBehind?: { branch: string; remote: string; behind: number }
  /** What the Conductor waits for, checked by Superagent itself ("load < 30"). */
  watches?: { id: string; label: string; then: string }[]
  load?: import('../shared/conductor-load').ConductorLoad
  /** Custom groups in the agents list (shared/agent-groups.ts). */
  groups?: import('../shared/agent-groups').AgentGroup[]
  /** "Delete closed agents after N days" (0 is Off). */
  cleanupDays?: number
  /** The first automatic clean-up still waits for the person's OK. */
  cleanupAsks?: boolean
}

export interface CoveApi {
  /** Resolves to the pane's current URL ('' if freshly created / nothing loaded). */
  browserCreate: (id: string, partition: string) => Promise<string>
  browserSetBounds: (id: string, b: { x: number; y: number; width: number; height: number }) => void
  browserHide: (id: string) => void
  browserAlive: (id: string) => void
  /** `restore`: only where the pane was last time; it gives way to a page an agent just opened there. */
  browserNavigate: (id: string, url: string, restore?: boolean) => void
  browserBack: (id: string) => void
  browserForward: (id: string) => void
  /** Reload the page, bypassing the cache — the pane is always a dev server or a page the agent just edited, so a cached reload has no use here. Always reloads, even mid-load. */
  browserReload: (id: string) => void
  /** Ask main to send this pane's current state again (browser:state:<id>). */
  browserStateRefresh: (id: string) => void
  browserOpenExternal: (id: string) => void
  /** A web link the person ⌘-clicked (or set to open outside): the Mac's default browser. */
  linkOpenExternal: (url: string) => void
  /** Test runs: the links that went to the system browser (recorded, never opened). */
  linkOpenedExternally: () => Promise<string[]>
  /** The link right-click menu's "Open in Superagent Browser". */
  onLinkOpenPane: (cb: (url: string) => void) => () => void
  /** Main asks every mounted pane to re-push its bounds (e.g. after the user returns). */
  onBrowserResync: (cb: () => void) => () => void
  /** Inbox, the app Superagent draws itself (main/inbox/). */
  inbox: InboxApi
  /** Find in page. `next`: step from the last match, `back`: upwards; empty text clears. */
  browserFind: (id: string, text: string, back?: boolean, next?: boolean) => void
  /** Close the find bar: the match stays selected and the page has the keyboard again. */
  browserFindStop: (id: string) => void
  onBrowserFound: (id: string, cb: (r: { at: number; of: number }) => void) => () => void
  /** A find key pressed while the page had the keyboard. */
  onBrowserKey: (id: string, cb: (key: 'find' | 'find-next' | 'find-prev') => void) => () => void
  /** What a website asks of the person (main/site-permissions.ts); the answer is theirs alone. */
  browserPermissionNow: (id: string) => Promise<PermissionCard | null>
  browserPermissionAnswer: (cardId: string, answer: PermissionAnswer) => Promise<boolean>
  onBrowserPermission: (id: string, cb: (card: PermissionCard | null) => void) => () => void
  /** Downloads of this page (main/page-downloads.ts). */
  browserDownloadsNow: (id: string) => Promise<DownloadRow[]>
  browserDownloadAct: (downloadId: string, act: DownloadAct) => Promise<boolean>
  onBrowserDownloads: (id: string, cb: (rows: DownloadRow[]) => void) => () => void
  /** The native menu behind the address bar's lock. */
  browserSiteMenu: (id: string, at: { x: number; y: number }) => void
  /** Meetings, the app Superagent draws itself (main/meetings/). */
  meetings: MeetingsApi
  /** The person's own apps (main/user-apps.ts). */
  userApps: {
    list: () => Promise<UserApp[]>
    /** `show` false: added, not opened. */
    addOurs: (catalogId: string, show?: boolean) => Promise<{ id: string } | null>
    shareCheck: (id: string) => Promise<ShareCheck | { why: string }>
    shareSave: (id: string, o: { name: string; line: string; seen?: string[] }) => Promise<Saved>
    shareCopy: (id: string) => Promise<{ id: string; error?: string } | { why: string } | null>
    fileChoose: () => Promise<Opened>
    fileRead: (path: string) => Promise<Opened>
    fileWaiting: () => Promise<Opened>
    fileAdd: (token: string) => Promise<{ id: string } | { why: string } | null>
    fileCancel: (token: string) => void
    onFile: (cb: () => void) => () => void
    make: (brief: string, provider?: AgentProvider) => Promise<{ id: string; chatId: string; error?: string } | null>
    /** The person's one action in the field above an app: its agent is on it. */
    start: (id: string, given: AppGiven) => Promise<AppStarted>
    stop: (id: string) => Promise<boolean>
    /** How many changes each project had this week, by its path. */
    pulse: () => Promise<Record<string, number>>
    /** The app's own line for each project, such as what waits since its last release (AppStart.tiles). */
    tiles: (id: string, paths: string[]) => Promise<Record<string, string>>
    /** The app's page as a PDF, where the person says. */
    pdf: (id: string) => Promise<'saved' | 'cancelled' | 'failed'>
    choose: (what: 'folder' | 'files' | 'both') => Promise<string[]>
    /** Its web address to open, true when its file is shown in its folder, false when it is not there. */
    openPicked: (id: string) => Promise<string | boolean>
    /** The newest file an app's button (`AppAction.show`) is about, shown in its folder; false when there is none. */
    showFolder: (id: string, label: string) => Promise<boolean>
    open: (id: string) => Promise<{ chatId: string } | null>
    rename: (id: string, name: string) => Promise<UserApp | null>
    /** When its agent works by itself (shared/app-schedule.ts); null stops it. */
    ownTime: (id: string, when: string | null) => Promise<boolean>
    undo: (id: string) => Promise<{ ok: true } | { ok: false; why: string }>
    /** Asks first; true when it went to the Trash. */
    delete: (id: string) => Promise<boolean>
    reload: (id: string) => void
    /** Where the app's page is in the window, or null to take it off screen. */
    place: (
      id: string,
      bounds: { x: number; y: number; width: number; height: number } | null
    ) => void
    still: (id: string) => Promise<string | null>
    /** Shows what a page here had for entries changed somewhere else since: Copy, or delete them. */
    aside: (id: string) => Promise<void>
    onChanged: (cb: (apps: UserApp[]) => void) => () => void
    onOpen: (cb: (p: { id: string; chatId: string }) => void) => () => void
    onGone: (cb: (id: string) => void) => () => void
    /** What an app may use of this Mac (main/user-app-mac.ts). The answer to a question is the person's. */
    mac: {
      view: (id: string) => Promise<MacView | null>
      connected: () => Promise<MacConnected[]>
      connect: (id: string) => Promise<string | null>
      /** True: it could not be written, so it is off only until Superagent quits. */
      disconnect: (id: string) => Promise<boolean>
      open: () => Promise<MacAsk | null>
      folder: (token: string) => Promise<{ folder: { name: string; path: string } } | { why: string } | null>
      answer: (token: string, yes: boolean) => Promise<boolean>
      onAsk: (cb: (ask: MacAsk | null) => void) => () => void
      onChanged: (cb: () => void) => () => void
    }
  }
  /** Whether the app window is focused — main's word, the renderer can't tell. */
  onAppFocus: (cb: (focused: boolean) => void) => () => void
  /** Close one tab's page, and only that one. */
  browserDestroy: (id: string) => void
  /** The pane was closed with its ✕: pages that keep agents out go too, in every tab of the chat (`base`). */
  browserPaneClosed: (base: string) => void
  /** Free ALL panes of a workspace, or of one chat ("<workspace>::<chat>") with all its tabs. */
  browserDestroyWorkspace: (workspaceId: string) => void
  browserZoom: (id: string, action: 'in' | 'out' | 'reset') => Promise<number>
  /** The chat pane whose page shows big over the Conductor (null: none); Esc on it closes it. */
  browserBig: (id: string | null) => void
  /** Esc pressed on the big page (it had the keyboard). */
  onBrowserBigEsc: (cb: (id: string) => void) => () => void
  browserSetZoom: (id: string, factor: number) => void
  /** The pane fills its place: drops a zoom a screen frame left, keeps the person's own, returns what is on the page. */
  browserLeaveFrameZoom: (id: string) => Promise<number>
  /** Corner radius of the native view; uniform, so it's chosen per viewport mode. */
  browserSetRadius: (id: string, radius: number) => void
  /** Side-by-side mode: position the mobile twin (null = tear it down). */
  browserTwinBounds: (
    id: string,
    bounds: { x: number; y: number; width: number; height: number } | null,
    zoom: number
  ) => void
  /** Sampled colours of the page's top corners, for the DOM backfills. */
  browserSampleCorners: (
    id: string
  ) => Promise<{ left: string; right: string; bottom: string } | null>
  /** Full-res PNG bytes of the pane (screenshot tooling). */
  browserShoot: (id: string) => Promise<Uint8Array | null>
  /** PNG of the side-by-side phone twin, if one is on screen. */
  browserShootTwin: () => Promise<Uint8Array | null>
  /** Native context menu for a file-tree row (Reveal in Finder, Copy Path…). */
  filesMenu: (absPath: string) => void
  /** Copy text via Electron's clipboard — works even when the document isn't focused. */
  clipboardWrite: (text: string) => void
  chatMenu: (chatId: string, workspaceId: string, cwd?: string | null, unread?: boolean) => void
  /** The chat menu's "Mark as unread" / "Mark as read". */
  onChatMark: (cb: (p: { chatId: string; unread: boolean }) => void) => () => void
  /** The chat menu's Open in Split. */
  onChatOpenBeside: (cb: (p: { chatId: string; workspaceId: string }) => void) => () => void
  /** The chat menu's Move to: put this chat under that project (or Chats). */
  onChatMoveRequest: (cb: (p: { chatId: string; workspaceId: string }) => void) => () => void
  /** The chat menu's Move to Workspace went through: the chat left `workspaceId` (its old project / Chats). */
  onChatLeftWorkspace: (cb: (p: { chatId: string; workspaceId: string }) => void) => () => void
  /** A worktree chat asked to be merged back and finished. */
  onChatMergeWorktree: (
    cb: (p: {
      chatId: string
      workspaceId: string
      projectPath: string
      wtPath: string
      /** The dialog said its folder stays. */
      told?: boolean
    }) => void
  ) => () => void
  onChatCleared: (cb: (p: { chatId: string; workspaceId: string }) => void) => () => void
  onChatDeleteRequest: (cb: (p: { chatId: string; workspaceId: string }) => void) => () => void
  /** Explicit "Throw away" confirmed in the native dialog — delete without the guard. */
  onChatThrowAway: (
    cb: (p: { chatId: string; workspaceId: string; told?: boolean }) => void
  ) => () => void
  /** Ask to keep a chat's changes (native dialog, then chat:merge-worktree). */
  chatKeepRequest: (p: {
    chatId: string
    workspaceId: string
    projectPath: string
    wtPath: string
  }) => void
  /** Ask to throw a chat's changes away (native dialog, then chat:throw-away). */
  chatThrowRequest: (p: { chatId: string; workspaceId: string }) => void
  /** Three-way dialog for deleting a chat with unkept changes. */
  chatConfirmUnkept: () => Promise<'keep' | 'throw' | 'cancel'>
  /** Right-click a project row: native menu (new chat, new worktree chat, reveal). */
  workspaceMenu: (ws: {
    id: string
    path: string
    isRepo: boolean
    /** The conversation this row opens, so the menu can act on it. */
    chatId?: string | null
    /** Opened from the row's ⋯: the menu hangs under it instead of at the pointer. */
    at?: { x: number; y: number }
  }) => void
  onWorkspaceMenuAction: (
    cb: (p: { action: string; id: string; path: string }) => void
  ) => () => void
  /** Right-click a desktop icon (or selection): native menu (open/rename/reveal/delete). */
  deskMenu: (info: { paths: string[]; single: boolean; isLink: boolean; isDir: boolean }) => void
  onDeskMenuAction: (cb: (p: { action: string; paths: string[] }) => void) => () => void
  /** Which agent events raise a native banner. */
  setNotifyPrefs: (prefs: { done?: boolean; needsYou?: boolean }) => void
  notifyPrefs: () => Promise<{ done: boolean; needsYou: boolean }>
  /** Notifications, power or the busy-Mac limits were changed from the phone: read them again. */
  onMacSettingsChanged: (cb: () => void) => () => void
  /** Copy dropped files/folders into a project directory; returns created paths. */
  filesImport: (destDir: string, sources: string[]) => Promise<string[]>
  /** Tail of the latest assistant reply, for the done-notification body. */
  /** Append to the activity log (dashboard). */
  eventsRecord: (kind: string, workspaceId?: string, n?: number) => void
  /** Durable localStorage mirror (SQLite) — see kv handlers in store.ts. */
  stripAppsStartup: (local: string | null) => Promise<string>
  kvAll: () => Promise<Record<string, string>>
  kvSet: (key: string, value: string) => void
  kvDel: (key: string) => void
  /** Incognito chats, open and just ended: what names one is never written to localStorage. */
  incognitoIds: () => Promise<string[]>
  onIncognitoChat: (cb: (chatId: string) => void) => () => void
  eventsDashboard: (rangeDays?: number) => Promise<{
    turnsToday: number
    tasksToday: number
    finished?: {
      today: { total: number; agents: number; board: number }
      week: { total: number; agents: number; board: number }
      best: { date: string; total: number } | null
    }
    finishedByProject?: { id?: string; name: string; n: number }[]
    conductor?: {
      needed: {
        count: number
        answered: number
        medianWaitMs: number
        longestWaitMs: number
        within15: number
        byProject: { id?: string; name: string; n: number }[]
      }
      agentTime: {
        hours: number
        n: number
        medianToDoneMs: number
        longestToDoneMs: number
        byProject: { id?: string; name: string; hours: number }[]
      }
      perFinished: { n: number; tokensPer: number; medianTurns: number }
      finishedPerDay: { day: string; n: number }[]
      summary: string
    }
    streak: number
    longestStreak: number
    spark: { day: string; date: string; turns: number; tokens: number }[]
    attention: { id?: string; name: string; turns: number }[]
    attentionAll: { id?: string; name: string; turns: number }[]
    hours: number[]
    busiestDay: { date: string; turns: number } | null
    avgTurns30: number
    activeDays30: number
    firstTs: number | null
    tokens: { today: number; week: number; month: number }
    tokensFresh?: {
      today: number
      week: number
      month: number
      share: number | null
      since: number | null
    }
    trends: { turnsWeek: number; turnsPrevWeek: number; tokensWeek: number; tokensPrevWeek: number }
    weekdayAvg: number[]
    tokensByProject: { id?: string; name: string; tokens: number }[]
    avgMsgsPerChat: number
    totals: {
      turns: number
      tasks: number
      chats: number
      projects: number
      messages: number
      tokens: number
    }
  }>
  /** Every worktree git knows about, main folder first. The branch list the user sees. */
  /** Cut this chat its own copy of the project, named from the first message. */
  chatEnsureBranch: (chatId: string, projectPath: string, hint: string) => Promise<string | null>
  worktreeList: (projectPath: string) => Promise<
    {
      path: string
      branch: string | null
      main: boolean
      base: string | null
      head?: string | null
    }[]
  >
  /** The worktrees that Clean up may remove: merged into the main line, nothing uncommitted. */
  worktreeCleanable: (projectPath: string) => Promise<string[]>
  /** Right-click a branch row. Native menu; the chosen verb comes back on onWorktreeMenuAction. */
  worktreeMenu: (p: {
    projectPath: string
    wtPath: string
    branch: string | null
    base: string | null
  }) => void
  onWorktreeMenuAction: (
    cb: (p: {
      action: 'merge' | 'delete'
      projectPath: string
      wtPath: string
      branch: string | null
      base: string | null
    }) => void
  ) => () => void
  /**
   * What a new chat here gets a copy of: the project when it is a repo, each
   * repo in it when it is a folder of them, nothing otherwise.
   */
  projectCopyKind: (projectPath: string) => Promise<'repo' | 'repos' | null>
  /**
   * The chats' copies in a folder of repos, each with the branch its repos are
   * on. Empty for a project that is itself a repo — worktreeList names those.
   */
  worktreeSets: (
    projectPath: string
  ) => Promise<
    { path: string; branch: string | null; repos: { name: string; branch: string | null }[] }[]
  >
  /**
   * Give a chat's copy of a folder of repos its own worktree of one repo, in
   * place of the link it starts with. What the agent's tools do when a change
   * to that repo is about to happen.
   */
  worktreeCutRepo: (
    setPath: string,
    name: string
  ) => Promise<
    | { ok: true; path: string; branch: string; fresh: boolean }
    | { ok: false; reason: 'not-a-copy' | 'not-a-repo' | 'error'; detail?: string }
  >
  /** New copy under <project>/.worktrees; null if git refused. */
  worktreeCreate: (
    projectPath: string,
    opts?: { branch?: string; newBranch?: string; base?: string; autoName?: boolean }
  ) => Promise<{ path: string; branch: string; base: string | null } | null>
  /** Rename a chat's auto-named superagent/* branch to follow its title. */
  worktreeRename: (
    wtPath: string,
    newBranch: string
  ) => Promise<{ ok: boolean; branch: string | null }>
  /** Unkept work in a worktree: uncommitted edits, or commits past its base. */
  worktreeStatus: (
    projectPath: string,
    wtPath: string
  ) => Promise<{ dirty: boolean; ahead: number; repos?: string[] }>
  /** Local branches: name, whether current, and the worktree path it's in (if any). */
  gitBranches: (
    cwd: string
  ) => Promise<{ name: string; current: boolean; worktree: string | null }[]>
  /** Switch the checkout to a branch. { ok } or { ok:false, error } if git refused. */
  gitCheckout: (cwd: string, branch: string) => Promise<{ ok: boolean; error?: string }>
  /** Why this copy stays when the chat goes (another one works in it), in words; undefined when it goes too. */
  worktreeStays: (wtPath: string, chatId?: string) => Promise<string | undefined>
  /** Remove a copy with the chat it goes with. Kept while another chat works in it: `stays` says why. */
  worktreeRemove: (projectPath: string, wtPath: string, chatId?: string) => Promise<RemoveResult>
  /** Squash-merge a worktree back into the project's branch, then remove it. */
  worktreeMerge: (
    projectPath: string,
    wtPath: string,
    message: string,
    chatId?: string,
    /** The person was told its folder stays. */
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
        /** The repo that refused, in a folder of them. */
        repo?: string
        /** Repos already kept when a later one failed. */
        kept?: string[]
      }
  >
  /** Photograph the pane and detach it in one step; returns the JPEG bytes. */
  browserFreeze: (id: string) => Promise<Uint8Array | null>
  /** Photograph the pane but leave it up (a still to stand in before `browserFreeze`). */
  browserStill: (id: string) => Promise<Uint8Array | null>
  checkPort: (port: number) => Promise<boolean>
  /** Kill whatever dev server is listening on this local port. */
  killPort: (port: number) => Promise<boolean>
  onBrowserZoom: (id: string, cb: (factor: number) => void) => () => void
  onBrowserState: (id: string, cb: (s: BrowserState) => void) => () => void
  onOpenFile: (
    cb: (p: { workspaceId: string; path: string; chatId?: string | null }) => void
  ) => () => void
  /** The saved splits were changed from the phone (companion/lists-rpc.ts): the whole list, as stored. */
  onSplitsChanged: (cb: (raw: string) => void) => () => void
  /** The project list changed in main (e.g. the agent cloned a repo) — refresh. */
  onProjectsChanged: (cb: (p: { activate?: string }) => void) => () => void
  /** A project's name and icon (shared/project-look.ts): what it is now, its folder's name, whether Undo has something. */
  projectLookGet: (id: string) => Promise<{
    name: string
    icon: string | null
    folder: string
    canUndo: boolean
    path: string
    /** What "Folder's own" shows. */
    detected: DetectedIcon | null
  } | null>
  /** Change the name (null = the folder's) and/or icon (a PNG data URI; null = the folder's own). */
  projectLookSet: (
    id: string,
    change: { name?: string | null; icon?: string | null }
  ) => Promise<
    | { ok: true; line: string | null; name: string; icon: string | null }
    | { ok: false; why: string }
  >
  projectLookUndo: (
    id: string
  ) => Promise<
    | { ok: true; line: string | null; name: string; icon: string | null }
    | { ok: false; why: string }
  >
  /** A picture chosen in a file dialog, as a PNG to preview (not stored yet). */
  projectLookPick: () => Promise<string | { error: string } | null>
  /** A dropped file the window could not draw itself, as a PNG. */
  projectLookFile: (path: string) => Promise<string | null>
  onProjectLookChanged: (
    cb: (p: { workspaceId: string; path: string; icon: string | null; name: string }) => void
  ) => () => void
  /** A chat's stored transcript grew while no window owned it (the phone). */
  onChatAppended: (cb: (p: { chatId: string }) => void) => () => void
  /** From a phone: a message was pinned or unpinned, or the chat was cut back to before message `id`. */
  onChatMarked: (
    cb: (p: { chatId: string; id: string; pinned?: boolean; cut?: true }) => void
  ) => () => void
  /** The worktrees a chat has, and how many repos it only reads through a link. */
  worktreeCopies: (
    cwd: string
  ) => Promise<{ copies: { name: string; branch: string; path: string }[]; linked: number }>
  /** A chat was just given its own copy of a repo. */
  onWorktreeCopied: (
    cb: (p: { chatId: string; name: string; branch: string }) => void
  ) => () => void
  /** A line from Superagent itself to put in a chat. */
  onChatNotice: (cb: (p: { chatId: string; text: string }) => void) => () => void
  /** Settings → Logins (main/logins.ts). Passwords go in, never come out. */
  loginsList: () => Promise<{
    ready: boolean
    logins: LoginMeta[]
    neverSave: string[]
    /** guarded: an older copy of the file can be told apart; rolledBackAt: one was refused. */
    guard: { guarded: boolean; rolledBackAt: number | null }
  }>
  loginsSave: (
    input: LoginInput
  ) => Promise<{ ok: true; login: LoginMeta } | { ok: false; error: string }>
  loginsRemove: (id: string) => Promise<boolean>
  loginsDisallow: (id: string, projectId: string) => Promise<boolean>
  loginsNever: (origin: string, never: boolean) => Promise<boolean>
  /** Settings → Cloud environments (main/remote/remote-ipc.ts): machines an agent can run on over SSH. */
  cloudEnvList: () => Promise<{ envs: RemoteEnv[]; defaultId: string | null }>
  cloudEnvAdd: (
    input: Partial<RemoteEnv>
  ) => Promise<{ ok: true; env: RemoteEnv } | { ok: false; why: string }>
  cloudEnvRemove: (id: string) => Promise<void>
  cloudEnvSetDefault: (id: string | null) => Promise<void>
  cloudEnvTest: (id: string) => Promise<RemoteProbe>
  onCloudEnvsChanged: (cb: () => void) => () => void
  onLoginsChanged: (cb: () => void) => () => void
  /** Keys agents use and never see (main/keys.ts). A key goes in with keysAnswer, and never comes out. */
  keysPending: () => Promise<GuardrailAsk[]>
  keysView: (id: string) => Promise<KeyAskView | null>
  keysAnswer: (id: string, answer: KeyAnswer) => Promise<KeyAnswerResult>
  keysCancel: (id: string) => Promise<boolean>
  keysList: () => Promise<KeyMeta[]>
  keysRemove: (id: string) => Promise<boolean>
  keysDisallow: (id: string, allowedId: string) => Promise<boolean>
  /** "Allow for 1 hour" on a key's card; `shown` is the text it drew. */
  keysAllowHour: (requestId: string, shown: string) => Promise<'ok' | 'gone' | 'no'>
  keysEndHour: (hourId: string) => Promise<boolean>
  onKeysChanged: (cb: () => void) => () => void
  /** "Save this login?" after the person signed in by hand in a chat's browser. */
  onLoginOffer: (cb: (o: LoginOffer) => void) => () => void
  /** The offer at a sign-in field asks for Settings → Logins; `site` = add one for it. */
  onLoginsOpenSettings: (cb: (o: { site?: string }) => void) => () => void
  onLoginOfferGone: (cb: (offerId: string) => void) => () => void
  loginOfferAnswer: (
    offerId: string,
    action: 'save' | 'never' | 'dismiss',
    scope: 'project' | 'global'
  ) => Promise<boolean>
  /** The agent booted or launched something on a simulator — reveal the pane. */
  /** The simulator main holds for this conversation, or null. */
  simForChat: (chatId: string) => Promise<string | null>
  /** Floating simulator: who holds the device this conversation waits for, and what is free. */
  simBusyState: (chatId: string) => Promise<{
    mine: string | null
    waiting: {
      device: string
      holder: string
      kind: 'working' | 'testing' | 'idle' | 'finished' | 'gone'
      line: string
      since: number
    } | null
    free: { udid: string; name: string; runtime: string; state: string }[]
  }>
  simTakeFree: (chatId: string, udid: string) => Promise<boolean>
  /** Conductor cards: which conversation holds which RUNNING device. */
  simHolders: () => Promise<Record<string, { udid: string; name: string; model?: string }>>
  /** A small picture of a device, at most one grab per 2 s for everyone asking. */
  simThumb: (udid: string) => Promise<{ url: string; width: number; height: number } | null>
  onOpenSimulator: (
    cb: (p: { workspaceId: string; udid?: string; chatId?: string | null }) => void
  ) => () => void
  /** The Terminal pane: the person's own shells (main/terminal.ts). No agent tool reaches these. */
  termList: (desk: string) => Promise<TermTab[]>
  termCreate: (
    desk: string,
    cwd: string,
    cols?: number,
    rows?: number
  ) => Promise<{ tab: TermTab } | { error: string }>
  termKept: (id: string) => Promise<string>
  termWrite: (id: string, data: string) => void
  termResize: (id: string, cols: number, rows: number) => void
  termClose: (id: string) => void
  onTermData: (cb: (p: { id: string; data: string }) => void) => () => void
  onTermExit: (cb: (p: { id: string; code: number }) => void) => () => void
  onBrowserCrashed: (id: string, cb: () => void) => () => void
  browserStopAutomation: (id: string) => void
  /** The agent's page for the mini browser: address, title and a small JPEG (main/automation.ts peek). */
  browserPeek: (
    id: string,
    width: number
  ) => Promise<{ url: string; title: string; jpeg?: Uint8Array; external?: string } | null>
  /** Stop a page that is still loading (the reload button becomes ×). */
  browserStop: (id: string) => void
  /** Tail a background shell's output file (the Bash result says where it is). */
  bgTail: (path: string, maxBytes?: number) => Promise<string | null>
  bgSync: (
    chatId: string,
    tasks: {
      toolUseId: string
      command: string
      description?: string
      startedAt: number
      output?: string
      manual?: boolean
      kind?: 'task' | 'agent' | 'manual'
    }[]
  ) => void
  onBgStop: (cb: (p: { chatId: string; toolUseId: string }) => void) => () => void
  /** The project's board — the same cards the board_* agent tools write. */
  boardList: (workspaceId: string) => Promise<BoardCard[]>
  boardAdd: (
    workspaceId: string,
    title: string,
    opts?: { body?: string; status?: string; tags?: string[] }
  ) => Promise<BoardCard>
  boardUpdate: (
    id: string,
    patch: { title?: string; body?: string; status?: string; tags?: string[] }
  ) => Promise<BoardCard | undefined>
  boardMove: (id: string, status: string, beforeId: string | null) => Promise<BoardCard | undefined>
  boardRemove: (id: string) => Promise<boolean>
  /** The Computer's Calendar. from/to are ISO dates (YYYY-MM-DD); omit for all. */
  calendarList: (from?: string, to?: string) => Promise<CalendarEvent[]>
  calendarAdd: (e: {
    title: string
    start: string
    end?: string | null
    allDay?: boolean
    notes?: string
    color?: string | null
  }) => Promise<CalendarEvent>
  calendarUpdate: (
    id: string,
    patch: Partial<Omit<CalendarEvent, 'id' | 'createdAt' | 'updatedAt'>>
  ) => Promise<CalendarEvent | undefined>
  calendarRemove: (id: string) => Promise<void>
  boardAddImage: (cardId: string, name: string, bytes: Uint8Array) => Promise<string | null>
  boardRemoveImage: (cardId: string, path: string) => Promise<boolean>
  boardImageData: (path: string) => Promise<string | null>
  onBoardChanged: (cb: (p: { workspaceId: string }) => void) => () => void
  /** An agent (or anything else) added, changed or removed calendar events. */
  onCalendarChanged: (cb: () => void) => () => void
  /** iOS Simulator: devices, lifecycle, a frame stream, and input. */
  simList: () => Promise<
    { udid: string; name: string; state: string; runtime: string; deviceTypeIdentifier?: string }[]
  >
  simBoot: (udid: string) => Promise<boolean>
  simShutdown: (udid: string) => Promise<boolean>
  simStreamStart: (udid: string, fps?: number) => void
  /** Tell main which device the pane is on, so the agent's tools aim there. */
  simSetCurrent: (udid: string | null) => Promise<boolean>
  /** The pane telling main what it shows, so the phone can mirror it too. */
  simNoteOpen: (chatId: string, udid: string) => Promise<boolean>
  simNoteClosed: (chatId: string) => Promise<boolean>
  simStreamStop: (udid: string) => void
  /** The screen embedded as a native layer (sim-view.ts); the size is in points. */
  simViewAttach: (
    udid: string
  ) => Promise<
    | { ok: true; width: number; height: number; screens: number; device: string }
    | { ok: false; error: string }
  >
  simViewBounds: (
    udid: string,
    rect: { x: number; y: number; width: number; height: number },
    /** shared/device-frame.ts `ScreenCut`, in CSS pixels. */
    cut: number[],
    rotation: number
  ) => void
  simViewVisible: (udid: string, on: boolean) => void
  simViewDetach: (udid: string) => void
  /** True when the device takes live touches (Xcode 27's input service). */
  simHidReady: (udid: string) => Promise<boolean>
  onSimViewSize: (udid: string, cb: (s: { width: number; height: number }) => void) => () => void
  simInput: (
    udid: string,
    action: Record<string, unknown>
  ) => Promise<{ ok: boolean; error?: string }>
  /**
   * The same, straight to the simulator-input process rather than through
   * main, so a finger never waits behind it. Null when that line is not up
   * (yet) or the action is not one it takes: send it with simInput then.
   */
  simInputDirect: (
    udid: string,
    action: Record<string, unknown>
  ) => Promise<{ ok: boolean; error?: string } | null>
  simHasInput: () => Promise<boolean>
  /** The pane's Device menu (appearance, location, Face ID, recording…), as a real menu at a point. */
  simDeviceMenu: (
    udid: string,
    name: string,
    at: { x: number; y: number },
    /** A narrow pane: its own buttons head the menu, and the pick comes back. */
    pane?: { landscape: boolean; foldable: boolean; folded: boolean }
  ) => Promise<{
    ok: boolean
    error?: string
    pick?: 'home' | 'lock' | 'app-switcher' | 'rotate' | 'fold' | 'open-app'
  }>
  /** A single still of the simulator device, as a data URL — for the snip tool. */
  simScreenshot: (udid: string) => Promise<string | null>
  onSimFrame: (
    udid: string,
    cb: (f: { url: string; width: number; height: number }) => void
  ) => () => void
  /** The device stopped answering (shut down, or wedged). */
  onSimGone: (udid: string, cb: () => void) => () => void
  /** The user asked for Apple's Simulator window — open it and stop hiding it. */
  simOpenApp: (udid: string) => Promise<boolean>
  /** Which way the device is actually turned (worked out from its screen). */
  simOrientation: (udid: string) => Promise<'portrait' | 'left' | 'right' | null>
  /** A booted device's screens and which is lit (two for a foldable). */
  simScreens: (udid: string) => Promise<{ width: number; height: number; lit: boolean }[]>
  /** Fold or unfold a foldable simulator: 0 folded, 90 half-open, 180 open. */
  simFold: (
    udid: string,
    angle: number
  ) => Promise<{ ok: boolean; error?: string; lit?: string | null }>
  /**
   * Interrupt even mid-tool-call (signal, not stdin). Resolves when it's stopped.
   * `takingOver`: the work goes on with a new message (`message`, when there is one): what was sent
   * before it and never answered goes along, ahead of it. `took`: main has the message; if not, send it
   * to the next run. `stopped`: somebody pressed Stop meanwhile (the phone, the dot): send nothing.
   */
  agentHardInterrupt: (
    id: string,
    takingOver?: boolean,
    message?: { text: string; images: { mediaType: string; data: string }[] },
    /** `why`: for agents.log. `step`: a Conductor's step that ends with it, to be started again. */
    about?: { why?: CutWhy; step?: string; chatId?: string }
  ) => Promise<{ stopped: boolean; took: boolean }>
  /** Move the running step to the background, so what waits is read now. False: it cannot move. */
  /** A message of the person's waits here for the next run: main notes its place now. */
  agentWrote: (msgId: string) => void
  /** The person stopped the chat's work and nothing was asked since: nothing carries it on (main/stop-place.ts). */
  agentStoppedSince: (chatId: string) => Promise<boolean>
  agentPhase: (chatId: string) => Promise<import('../shared/turn-phase').PhaseInfo | null>
  agentBackgroundStep: (id: string, toolUseId: string, why: CutWhy) => Promise<boolean>
  /** End only the step, never the background work (`background`: what the window sees of it). See EndStep. */
  agentEndStep: (id: string, about: { why: CutWhy; step?: string; tool?: string; background?: number }) => Promise<EndStep>
  onBrowserActivity: (cb: (workspaceId: string) => void) => () => void
  onBrowserRequestOpen: (cb: (workspaceId: string) => void) => () => void
  // Show the themed "new tab" empty state in a blank pane (no URL yet).
  browserShowEmpty: (id: string) => void
  // A newer release finished downloading in the background → offer to restart.
  onUpdateReady: (cb: (version: string) => void) => () => void
  /** Download progress for an update found in the background (percent 0-100). */
  onUpdateProgress: (cb: (p: { version: string | null; percent: number }) => void) => () => void
  /** The updater failed (download/verify) — surfaced so the UI can say so. */
  onUpdateError: (cb: (message: string) => void) => () => void
  installUpdate: () => void
  /** "What's new" for a version — the GitHub release body (markdown), or null. */
  updateNotes: (version: string) => Promise<string | null>

  storeTree: () => Promise<TreeGroup[]>
  /** The projects of the other workspaces (Spaces), and the id of the one on screen. */
  storeParked: () => Promise<{ space: string; workspaces: Workspace[] }>
  /** The person's workspaces (Spaces): work, hobby… Only the active one's projects are shown. */
  spacesList: () => Promise<SpacesState>
  /** The icon each workspace wears, by id (shared/space-icon.ts). */
  spacesIcons: () => Promise<Record<string, SpaceIcon>>
  /** `id`: a UUID of the caller's for it, so it can be named before the answer (store `createSpace`). */
  spacesCreate: (
    name: string,
    andSwitch?: boolean,
    id?: string
  ) => Promise<SpacesState & { id: string }>
  spacesRename: (id: string, name: string) => Promise<SpacesState>
  spacesDelete: (id: string) => Promise<SpacesState>
  spacesSwitch: (id: string) => Promise<SpacesState>
  spacesAssign: (workspaceId: string, spaceId: string) => Promise<SpacesState>
  /** Switch to the workspace a project lives in; true when it had to switch. */
  spacesReveal: (workspaceId: string) => Promise<boolean>
  onSpacesChanged: (cb: () => void) => () => void
  /** The id of the ungrouped section, made on demand. */
  flatGroup: () => Promise<string>
  createGroup: (name: string) => Promise<TreeGroup[]>
  updateGroup: (
    id: string,
    patch: Partial<{ name: string; color: string; collapsed: number }>
  ) => Promise<TreeGroup[]>
  deleteGroup: (id: string) => Promise<TreeGroup[]>
  moveGroup: (groupId: string, toIndex: number) => Promise<TreeGroup[]>
  createWorkspace: (
    groupId: string,
    name: string,
    path: string
  ) => Promise<{ tree: TreeGroup[]; workspaceId: string }>
  createBrowserWorkspace: (
    groupId: string,
    name: string
  ) => Promise<{ tree: TreeGroup[]; workspaceId: string }>
  deleteWorkspace: (id: string) => Promise<TreeGroup[]>
  updateWorkspace: (
    id: string,
    patch: Partial<{ browserUrl: string | null; lastSessionId: string | null; name: string }>,
    /** Whose page `browserUrl` is; an incognito chat's is not kept. */
    paneId?: string
  ) => Promise<TreeGroup[]>
  moveWorkspace: (workspaceId: string, toGroupId: string, toIndex: number) => Promise<TreeGroup[]>
  pickFolder: () => Promise<{ path: string; name: string } | null>

  chatList: (workspaceId: string) => Promise<Chat[]>
  chatListAll: () => Promise<Chat[]>
  /** The projects and chats of the other workspaces (Spaces), each with its Space, for ⌘K. */
  chatElsewhere: () => Promise<{
    projects: { id: string; name: string; kind: string; spaceId: string; spaceName: string }[]
    chats: {
      id: string
      workspaceId: string
      title: string
      updatedAt: number
      conductorParentId: string | null
      spaceId: string
      spaceName: string
    }[]
  }>
  /** Simulators on this Mac with their size and why each is kept, for Settings. */
  simCleanupState: () => Promise<SimCleanupState | null>
  simCleanupDelete: (
    udids: string[]
  ) => Promise<{ deleted: number; freedBytes: number; skipped: number }>
  simCleanupAuto: (on: boolean) => Promise<boolean>
  /** Mark a simulator Keep (the clean-up never deletes it), or release it. */
  simCleanupKeep: (udid: string, on: boolean) => Promise<string[]>
  /** Whether macOS's "quit unexpectedly" pop-ups are switched off; and switching them. */
  simCrashDialogsHidden: () => Promise<boolean>
  simCrashGuard: () => Promise<boolean>
  simSetCrashGuard: (on: boolean) => Promise<boolean>
  /** Simulators Superagent starts leave the wallpaper gallery off (main/sim-light.ts). */
  simLight: () => Promise<boolean>
  simSetLight: (on: boolean) => Promise<boolean>
  simSetCrashDialogsHidden: (hide: boolean) => Promise<boolean>
  /** Save the one-line "what it is at" for a chat; '' clears it. */
  chatSetNow: (chatId: string, text: string) => Promise<boolean>
  /** Save the Pinned section's order, top first. */
  chatReorderPinned: (chatIds: string[]) => Promise<void>
  /** Archive or bring back chats; answers the ids that changed. */
  chatArchive: (chatIds: string[], archived: boolean) => Promise<string[]>
  /** The Archived view: this workspace's archived chats, newest archived first. */
  chatArchivedList: () => Promise<
    {
      id: string
      workspaceId: string
      title: string | null
      cwd: string | null
      updatedAt: number
      archivedAt: number
    }[]
  >
  /** Chats were archived or brought back (menu, ⌘K, the phone, a message to an archived chat). */
  onChatArchived: (cb: (p: { chatIds: string[]; archived: boolean }) => void) => () => void
  /** Archive (refused while anything in it runs: `why`) or bring back a whole project. */
  projectArchive: (workspaceId: string, archived: boolean) => Promise<{ ok: boolean; why?: string }>
  /** The Archived view's Projects: this workspace's archived projects, newest archived first. */
  projectArchivedList: () => Promise<
    {
      id: string
      name: string
      path: string
      kind: string
      archivedAt: number
      chats: number
      hasConductor: boolean
    }[]
  >
  /** A project was archived or brought back. */
  onProjectArchived: (
    cb: (p: { workspaceId: string; name: string; archived: boolean }) => void
  ) => () => void
  /** Archiving a project was refused: something in it is running (`why` says what). */
  onProjectArchiveRefused: (
    cb: (p: { workspaceId: string; name: string; why: string }) => void
  ) => () => void
  /** Star or unstar a chat in Favorites by hand (shared/favorites.ts). */
  chatSetFavorite: (chatId: string, on: boolean) => Promise<boolean>
  /** Apply the Favorites settings now (prune, and add yesterday's if not done today). */
  favoritesSweep: () => Promise<boolean>
  /** Reorder a conversation within its project. */
  chatMove: (chatId: string, toIndex: number) => Promise<boolean>
  /** Messages mentioning `query` across every conversation, newest first. */
  chatSearch: (query: string, limit?: number) => Promise<ChatSearchHit[]>
  /** `spaceId`: the workspace (Space) a loose chat was started in; without it, the one on screen. */
  chatCreate: (
    workspaceId: string,
    cwd?: string,
    incognito?: boolean,
    spaceId?: string
  ) => Promise<string>
  /** The person's first message to a chat that is not on screen; refused once it has any. */
  chatSendFirst: (chatId: string, text: string) => Promise<{ ok: boolean; error?: string }>
  /** Move a conversation to another workspace — Chats, to take it out of its project. */
  chatMoveToWorkspace: (chatId: string, toWorkspaceId: string) => Promise<boolean>
  /** Put a chat in another workspace (Space): same as the chat menu's Move to Workspace. */
  chatMoveToSpace: (chatId: string, spaceId: string) => Promise<boolean>
  /** The desktop's own chat: a workspace that belongs to no project. */
  desktopChatHome: () => Promise<{ workspaceId: string; cwd: string }>
  /**
   * Tell the main process what is on the desktop, so the desktop chat's agent
   * can see the computer it is being asked about. Partial: the desktop reports
   * its windows and files, the Browser app reports its tabs.
   */
  desktopReport: (patch: {
    windows?: {
      app: string
      x: number
      y: number
      w: number
      h: number
      minimized: boolean
      maximized: boolean
      focused: boolean
    }[]
    files?: { name: string; path: string }[]
    tabs?: { id: string; url: string; active: boolean }[]
    bounds?: { w: number; h: number }
    open?: boolean
  }) => void
  /** The Computer closed — nothing on the desktop is on screen any more. */
  desktopGone: () => void
  /**
   * Mirror a chat's browser tabs to main — same idea as desktopReport, but per
   * chat, so browser_tabs/browser_open_tab/etc. know which tab is in front.
   * An empty list means the chat has no tabs (its browser isn't open).
   */
  browserTabsReport: (
    basePaneId: string,
    tabs: { id: string; url: string; title: string; active: boolean }[]
  ) => void
  /** The saved tabs of a chat that is not on screen yet, once per start. */
  browserTabsSaved: (basePaneId: string, ids: string[]) => void
  /** browser_set_viewport, relayed to the pane showing this paneId. */
  onBrowserViewportCommand: (
    cb: (c: { paneId: string; viewport: 'none' | 'desktop' | 'mobile' | 'both' }) => void
  ) => () => void
  /** browser_open_tab / browser_switch_tab / browser_close_tab, relayed to
   *  whichever BrowserTabs owns this basePaneId. */
  onBrowserTabsCommand: (
    cb: (c: {
      basePaneId: string
      op: 'open' | 'switch' | 'close' | 'reopen' | 'next' | 'prev'
      url?: string
      /** With 'open': the new tab's id, when main chose it. */
      tabId?: string
      /** With 'open': the page in front stays in front. */
      background?: boolean
      /** With 'open': beside this tab, not at the end. */
      after?: string
    }) => void
  ) => () => void
  /** A typed `/loop …`, run by main (main/loops.ts); returns the line to show. */
  loopCommand: (chatId: string, text: string) => Promise<string | null>
  loopStop: (chatId: string) => Promise<boolean>
  /** Hold the loop (the round in flight finishes) or let it go on. */
  loopPause: (chatId: string, paused: boolean) => Promise<boolean>
  loopGet: (chatId: string) => Promise<ChatLoop | null>
  onLoopsChanged: (cb: (c: { chatId: string; loop: ChatLoop | null }) => void) => () => void
  /** Main asks the window showing a chat to send a loop round as if typed. */
  onLoopRound: (cb: (c: { chatId: string; text: string; nonce: string }) => void) => () => void
  loopRoundReply: (nonce: string, answer: 'taken' | 'busy') => void
  /** The desktop as a real folder: its entries, and what you can do to them. */
  deskRoot: () => Promise<string>
  deskList: (
    dir?: string
  ) => Promise<{ name: string; path: string; target: string; dir: boolean; link: boolean }[]>
  deskNewFolder: (dir?: string, name?: string) => Promise<string | null>
  deskLink: (target: string, dir?: string) => Promise<string | null>
  deskMove: (from: string, toDir: string) => Promise<string | null>
  deskRename: (path: string, name: string) => Promise<string | null>
  deskRemove: (path: string) => Promise<boolean>
  deskReveal: (path: string) => Promise<void>
  /** The desktop chat's agent driving the desktop (the computer_* tools). */
  onDesktopCommand: (
    cb: (c: {
      kind: string
      app?: string
      path?: string
      url?: string
      newTab?: boolean
      /** An incognito chat's agent asks. */
      incognito?: boolean
      position?: string
      x?: number
      y?: number
      width?: number
      height?: number
    }) => void
  ) => () => void
  /** `folderStays`: the person was told so; not even a folder of links goes. */
  chatDelete: (id: string, folderStays?: boolean) => Promise<void>
  chatUpdate: (
    id: string,
    patch: Partial<{
      title: string | null
      claudeSessionId: string | null
      cwd: string | null
      provider: AgentProvider
      /** Write the title only while the stored one is still this (null: none yet). */
      onlyIfTitle: string | null
    }>
  ) => Promise<boolean>
  registerTranscriptFlusher: (flush: () => Promise<void>) => () => void
  chatLoadSnapshot: (chatId: string) => Promise<TranscriptSnapshot>
  chatLoadFrom: (chatId: string, from: number) => Promise<TranscriptTail>
  /** The last few items, for a chat that is opening to draw at once (JSON, or null). */
  chatLoadTail: (chatId: string) => Promise<string | null>
  /** Pinned or unpinned here, and saved: a phone showing the chat asks for its pins again. */
  chatPinsChanged: (chatId: string) => void
  chatSavePatch: (chatId: string, patch: TranscriptPatch) => Promise<TranscriptAck>
  /** Items made while the saved conversation was still loading, stored at its end at once. */
  chatAppendEarly: (chatId: string, items: unknown[]) => void
  /** The person's own messages in main's log, and what the log has beside one (shared/lost-sends.ts). */
  chatSentLog: (chatId: string) => Promise<SentMessage[]>
  chatLogAround: (chatId: string, seq: number) => Promise<{ before: LogMark[]; after: LogMark[] }>
  chatLoad: (chatId: string) => Promise<string | null>
  /** The model THIS conversation runs on; null/'' means the app's default. */
  chatSetModel: (chatId: string, model: string | null) => Promise<void>
  chatGetModel: (chatId: string) => Promise<string | null>
  /** What Auto picked for this chat, and why; null before its first message (shared/auto-model.ts). */
  chatGetAutoPick: (chatId: string) => Promise<AutoPick | null>
  onChatAutoPick: (cb: (p: { chatId: string; pick: AutoPick }) => void) => () => void
  chatSave: (chatId: string, data: string) => void
  chatClear: (chatId: string) => void
  /** A chat's unsent text: kept by the app, shared with the phone. */
  draftGet: (chatId: string) => Promise<string>
  draftSet: (chatId: string, text: string) => void
  /** Someone else (the phone, another window) changed a chat's unsent text. */
  onDraftChanged: (cb: (p: { chatId: string; text: string }) => void) => () => void

  /** `paneId`: whose page it is; an incognito chat's is not recorded. `visited`: it just got there, else only its title changed. */
  historyRecord: (url: string, title: string, paneId: string, visited: boolean) => void
  /** A list of what the person visited or kept is on this page, or no more (main/self-guard.ts). */
  agentLists: (open: boolean) => void
  /** The pages opened most that match; all of them for ''. */
  historySearch: (query: string) => Promise<{ url: string; title: string }[]>
  /** The person's history and bookmarks (main/browser-library.ts). */
  libraryVisits: (query: string, before?: { at: number; id: number }) => Promise<VisitRow[]>
  /** That page on that day. */
  libraryRemoveVisit: (url: string, at: number) => Promise<void>
  /** How many pages a range holds. */
  libraryCount: (range: ClearRange) => Promise<number>
  libraryClear: (range: ClearRange) => Promise<void>
  libraryBookmarks: () => Promise<Bookmarks>
  bookmarkSearch: (query: string) => Promise<{ url: string; title: string }[]>
  /** False in an incognito chat. */
  libraryMayKeep: (paneId: string) => Promise<boolean>
  /** Nothing from this tab of the Computer's browser is saved from now on: an incognito chat uses it. */
  libraryPrivateTab: (tabId: string) => void
  libraryTabsClosed: (tabIds: string[]) => void
  bookmarkSave: (
    b: {
      id?: string
      url: string
      title: string
      folderId?: string | null
      createdAt?: number
      /** Undo: bring a removed one back. */
      restore?: boolean
    },
    paneId: string | null
  ) => Promise<{ ok: true; bookmark: Bookmark } | { ok: false; error: string }>
  bookmarkRemove: (id: string) => Promise<void>
  bookmarkFolderSave: (name: string, id?: string) => Promise<BookmarkFolder | null>
  bookmarkFolderRemove: (id: string) => Promise<void>
  onLibraryChanged: (cb: () => void) => () => void
  /** A page's menu asked for the panel, or to bookmark that page. */
  onLibraryOpen: (cb: (p: { what: 'history' | 'bookmarks' | 'add'; paneId: string }) => void) => () => void
  /** Absolute path of a dropped/selected File (Electron webUtils). */
  getPathForFile: (file: File) => string

  setTheme: (source: 'system' | 'light' | 'dark') => void
  /** Replace the running app's Dock icon; null restores the shipped one. */
  setAppIcon: (png: Uint8Array | null) => Promise<boolean>
  /** Disk usage by category; bytes are measured with du, not estimated. */
  storageUsage: () => Promise<{ key: string; label: string; bytes: number }[]>
  /** What Superagent costs now: its CPU (% of one core, all processes), git runs a minute, agent folders. */
  perfUsage: () => Promise<{ cpu: number; gitPerMinute: number }>
  /** The agent folders' size (du, 20 s limit, cached); only on a click. disabled: a test or copy of real data. */
  perfFolders: () => Promise<{ bytes: number | null; disabled: boolean }>
  /** Each conversation store's size and the free space inside it that compacting gives back. */
  storageSpace: () => Promise<{ file: string; bytes: number; freeBytes: number }[]>
  /** Asks (native dialog), then restarts the app to compact. False when cancelled. */
  storageCompact: () => Promise<boolean>
  /** What the automatic cleanup of agents' copies of the stores last freed, and in total. */
  storageStoreCopies: () => Promise<{
    last: {
      at: number
      copies: number
      bytes: number
      derivedFolders: number
      derivedBytes: number
    } | null
    total: number
  }>
  storageCompactResult: () => Promise<{
    at: number
    before: number
    after: number
    failed?: string
  } | null>
  /** Remove the app's own logs and memory snapshots. */
  clearLogs: () => Promise<void>
  /** A block of text to copy and send when the app has been crashing. */
  diagnostics: () => Promise<string>
  /** Automatic build-junk cleaning: the switch and the last thing it freed. */
  diskAutoClean: () => Promise<{
    enabled: boolean
    free: number
    total: number
    totalFreed: number
    /** Size of every project's `.superagent/from-agents`, measured at the last sweep. */
    rescue: { bytes: number; copies: number; at: number } | null
    /** Worktrees the cleanup left because they hold work (uncommitted, or commits not on main). */
    kept?: {
      path: string
      project: string
      title: string
      ticket: number | null
      reason: 'unsaved' | 'unmerged'
    }[]
    last: { at: number; bytes: number; items: number; why: string } | null
  }>
  setDiskAutoClean: (on: boolean) => Promise<boolean>
  /** `skipped` when a build is running or there was nothing old enough. */
  diskCleanNow: () => Promise<{
    note: { at: number; bytes: number; items: number; why: string } | null
    skipped: boolean
    /** The biggest things left are being measured; they arrive through onDiskBiggest. */
    measuring?: boolean
  }>
  /** The biggest things left on the disk, as last measured (a stale figure is measured again behind it). */
  diskBiggest: () => Promise<{ at: number; items: BigItem[] } | null>
  onDiskBiggest: (cb: (b: { at: number; items: BigItem[] }) => void) => () => void
  /** Delete one of the caches on that list: the person's own click, nothing else calls it. */
  diskDeleteCache: (id: string) => Promise<{ ok: boolean; freed: number; text: string }>
  /** The clean-up agent (Settings → Advanced): its mode, and the card it has up. */
  cleanupState: () => Promise<CleanupView>
  cleanupSetMode: (mode: 'auto' | 'ask' | 'off') => Promise<CleanupView>
  cleanupAnswer: (a: CleanupAnswer) => Promise<{ text: string }>
  onCleanup: (cb: (v: CleanupView) => void) => () => void
  onDiskSwept: (
    cb: (note: { at: number; bytes: number; items: number; why: string }) => void
  ) => () => void
  onDiskRescueSize: (
    cb: (size: { bytes: number; copies: number; at: number }) => void
  ) => () => void
  /** The Conversations category, broken down by project — largest first. */
  storageByProject: () => Promise<
    { workspaceId: string; name: string; bytes: number; chatCount: number }[]
  >
  /** Empties every chat in a project — same as clearing one, for all of them. */
  clearWorkspaceChats: (workspaceId: string) => Promise<void>
  /** A manual override if one was set, else whatever's detected in the folder. */
  projectIcon: (
    workspaceId: string,
    path: string,
    /** Read the folder again instead of the answer main kept. */
    force?: boolean
  ) => Promise<DetectedIcon | { source: 'custom'; dataUri: string } | null>
  /** The Conductor's icon offer: what the three options come from, or null when none is due. */
  projectIconOffer: (
    workspaceId: string
  ) => Promise<{ name: string; docs: string; titles: string[]; path: string } | null>
  /** Takes a PNG the person picked from the offer; false when an icon is already set. */
  projectIconOfferPick: (workspaceId: string, dataUri: string) => Promise<boolean>
  projectIconOfferSkip: (workspaceId: string) => Promise<void>
  /** Clears HTTP/code caches and service workers; never cookies or site data. */
  clearBrowserCaches: () => Promise<boolean>
  onMenu: (cb: (action: string) => void) => () => void
  /** The app's own right-click menu: main sends what to draw, the pick goes back as an id. */
  onCtxMenu: (
    cb: (m: { token: number; items: unknown[]; x: number; y: number }) => void
  ) => () => void
  pickCtxMenu: (token: number, id: number) => void
  closeCtxMenu: () => void

  /** Is each agent installed and signed in? `loggedIn` means at least one is ready. */
  cloudStatus: () => Promise<CloudState[]>
  cloudInstallRoutes: (provider: CloudProvider) => Promise<CloudInstallRoute[]>
  cloudInstall: (
    provider: CloudProvider,
    kind: CloudInstallRoute['kind']
  ) => Promise<{ ok: boolean; error?: string }>
  cloudSignIn: (
    provider: CloudProvider
  ) => Promise<{ ok: boolean; error?: string; terminal?: boolean }>
  cloudSignOut: (provider: CloudProvider) => Promise<{ ok: boolean; error?: string }>
  cloudChoices: (provider: CloudProvider) => Promise<CloudChoice[]>
  cloudSwitch: (provider: CloudProvider, id: string) => Promise<{ ok: boolean; error?: string }>
  mailStatus: () => Promise<MailConnectionStatus>
  mailConnect: () => Promise<MailConnectionStatus>
  mailDisconnect: () => Promise<MailConnectionStatus>
  mailPermissions: () => Promise<void>
  envDetect: () => Promise<{
    claude: {
      installed: boolean
      version: string | null
      loggedIn: boolean
      issue?: string
      setupBlocked?: boolean
    }
    codex: {
      installed: boolean
      version: string | null
      loggedIn: boolean
      issue?: string
      setupBlocked?: boolean
    }
    antigravity: {
      installed: boolean
      version: string | null
      loggedIn: boolean
      issue?: string
      setupBlocked?: boolean
    }
    claudeInstalled: boolean
    claudeVersion: string | null
    loggedIn: boolean
  }>
  /** The browsers a project can pick: the built-in one, plus installed Chromium browsers. */
  browsersList: () => Promise<{ id: BrowserChoice; name: string; icon?: string }[]>
  /** A project's browser pick. */
  /** A conversation's browser; `scope` is its pane id ("project::chat"). */
  browsersGet: (scope: string) => Promise<BrowserChoice>
  /** Pick a project's browser. An external one opens right away (first time: sign in there). */
  browsersSet: (scope: string, id: BrowserChoice) => Promise<{ ok: boolean; error?: string }>
  /** Bring a pane's external browser window forward. */
  browsersShow: (paneId: string) => Promise<void>
  /** The sites the user's everyday copy of a browser is signed in to. */
  browsersSites: (
    id: BrowserChoice
  ) => Promise<{ ok: boolean; sites?: { site: string; count: number }[]; error?: string }>
  /** Copy those sites' sign-ins into the agent's profile of that browser. */
  browsersImport: (
    id: BrowserChoice,
    sites: string[]
  ) => Promise<{ ok: boolean; copied?: number; sites?: string[]; error?: string }>
  /** Stream a pane's external tab live (frames arrive via onBrowsersFrame) — stop with unwatch. */
  browsersWatch: (paneId: string) => void
  browsersUnwatch: (paneId: string) => void
  onBrowsersFrame: (cb: (f: { paneId: string; data: string }) => void) => () => void
  onBrowsersUrl: (cb: (u: { paneId: string; url: string }) => void) => () => void
  /** Reopen the page on show (or Google's sign-in) without remote control, for the user to sign in. */
  browsersSignIn: (id: BrowserChoice, paneId?: string) => Promise<{ ok: boolean }>
  /** The user's own browser (their default if we can drive it), or null. */
  browsersYours: () => Promise<{ id: BrowserChoice; name: string } | null>
  /** Google refused the built-in pane: carry on, and sign in, in the user's browser. */
  browsersContinueInYours: (
    paneId: string,
    url: string
  ) => Promise<{ ok: boolean; name?: string; error?: string }>
  /** "I'm signed in": close the sign-in window and give the browser back. */
  browsersSignInDone: (id: BrowserChoice, windowId: string, paneId: string) => Promise<boolean>
  /** Settings → Reset Superagent: wipe projects, chats and the rest, then restart. */
  resetApp: () => Promise<{ ok: boolean }>
  /** Settings → Accounts: more than one subscription per agent (see main/accounts.ts). */
  accountsList: (recheck?: boolean) => Promise<{
    claude: Account[]
    codex: Account[]
    antigravity: Account[]
    mode: 'ask' | 'auto'
    order: 'smart' | 'manual'
  }>
  onAccountsChanged: (cb: () => void) => () => void
  /** Read every account's allowance now (at most once a minute unless forced). */
  accountsRefreshUsage: (force?: boolean) => Promise<void>
  accountsAddClaude: (name: string, token: string) => Promise<Account>
  accountsAddCodex: (name: string) => Promise<Account>
  /**
   * Sign another Claude account in fully, in Superagent's sign-in window; with
   * `replaces`, it takes the place of that token account.
   */
  accountsAddClaudeLogin: (name: string, replaces?: string) => Promise<Account>
  /** Priority order of accounts for an agent: index 0 is used first, followed by fallbacks. */
  accountsReorder: (provider: Account['provider'], ids: string[]) => Promise<void>
  /** Every account in one order across agents; `custom` when the user chose it. */
  accountsPriority: () => Promise<{ custom: boolean; list: Account[] }>
  /** Set that order (empty: back to each agent in turn). */
  accountsSetPriority: (ids: string[]) => Promise<void>
  /** A Claude account's claude.ai connectors and whether each is connected (main/connectors.ts). */
  connectorsList: (accountId: string, force?: boolean) => Promise<Connector[]>
  /** Connect one in a sign-in window of ours; resolves with it as it is after. */
  connectorsConnect: (
    accountId: string,
    name: string
  ) => Promise<{ ok: boolean; connector?: Connector; error?: string }>
  onConnectorsChanged: (cb: (accountId: string) => void) => () => void
  /** Have a chat's running agent dial an MCP server again ("claude.ai Attio"). */
  agentMcpReconnect: (chatId: string, serverName: string) => Promise<boolean>
  /** A chat's turn needed a connector that is not signed in. */
  onConnectorsNeedAuth: (
    cb: (n: { chatId: string; accountId: string; names: string[] }) => void
  ) => () => void
  accountsRemove: (id: string) => Promise<void>
  /** How an account is picked: smart (nearest reset with plenty left) or the list's order. */
  accountsSetOrder: (order: 'smart' | 'manual') => Promise<void>
  /** Move a chat onto an account; takes effect when its agent next starts. */
  accountsSwitch: (chatId: string, id: string) => Promise<void>
  /** The same, chosen by hand from the chat's Account pill. */
  accountsPick: (chatId: string, id: string) => Promise<void>
  /** Which account a chat runs on: its own pick, else the first with allowance. */
  accountsForChat: (provider: Account['provider'], chatId: string) => Promise<Account>
  onAccountsLimit: (cb: (n: LimitNotice) => void) => () => void
  /** A chat's sign-in was refused: recovering, moved, renewed, or waiting on Sign in. */
  onAccountsAuth: (cb: (n: AuthNotice) => void) => () => void
  /** A chat starts or stops waiting on a sign-in (null: no longer). */
  onAuthWait: (cb: (n: { chatId: string; wait: AuthWaitView | null }) => void) => () => void
  authWaitOf: (chatId: string) => Promise<AuthWaitView | null>
  /** Sign one account in again in Superagent's window; its waiting chats carry on by themselves. */
  accountsSignIn: (
    accountId: string
  ) => Promise<{ ok: true } | { ok: false; cancelled?: boolean; error: string }>
  /** An account reset after every one was out: send this again now. */
  onAccountsResume: (
    cb: (n: { chatId: string; text: string; quiet?: boolean; place?: number }) => void
  ) => () => void
  /** The phone moved a chat to another account. */
  onAccountsPicked: (cb: (p: { chatId: string; accountId: string }) => void) => () => void
  /** The chat's model was set from outside its picker (the Conductor); model null = unchanged, only restart. */
  onChatModelChanged: (
    cb: (p: { chatId: string; model: string | null; restart: boolean }) => void
  ) => () => void
  /** The app's default model for new chats was set from outside (the Conductor). */
  onDefaultModelChanged: (cb: (model: string) => void) => () => void
  /** An account this chat was moved off has allowance again: go back to it. */
  onAccountsSwitchBack: (
    cb: (n: {
      chatId: string
      provider: Account['provider']
      account: { id: string; name: string }
    }) => void
  ) => () => void
  /** One model's allowance is used up: move this chat to the next one down. */
  /** A screenshot macOS just saved, to offer above the composer. */
  onScreenshot: (
    cb: (s: { path: string; name: string; mediaType: string; data: string; at: number }) => void
  ) => () => void
  /** Move attached screenshots' files to the Trash, by file name. */
  /** The ones that stayed where they were, and why. */
  trashScreenshots: (names: string[]) => Promise<{ name: string; error: string }[]>
  onModelLimit: (
    cb: (n: {
      chatId: string
      model: string
      fallback: string
      until: number
      /** Antigravity's names for the two ("Gemini 4 Neon (High)"). */
      modelLabel?: string
      fallbackLabel?: string
      /** What the turn was given, when it did not come from this window's composer. */
      again?: string
      /** Quiet carry-on for a resumed conversation cut off mid-turn, or null when undelivered. */
      carryOn?: { text: string; quiet: boolean; place?: number } | null
    }) => void
  ) => () => void
  onBrowsersSigningIn: (
    /** byHand: nothing can tell the user is through; they say so. */
    cb: (s: { name: string; windowId: string; requestedByScope?: string; doneScope?: string; on: boolean; signedIn?: boolean; byHand?: boolean }) => void
  ) => () => void
  /** The built-in pane paused the agent for a Google sign-in; refused = Google said no anyway. */
  onBrowserHandsOff: (
    cb: (s: { paneId: string; on: boolean; refused: boolean }) => void
  ) => () => void
  onBrowsersChanged: (cb: (c: { scope: string; id: BrowserChoice }) => void) => () => void
  /** Claude Code's current model line-up, from the installed CLI; null if it couldn't say. */
  claudeModels: () => Promise<{ id: string; label: string; hint: string; older?: true }[] | null>
  /** A new chat on the Chats page with "Diagnose Superagent" drafted: where the logs are, what to do. */
  diagnoseOpen: () => Promise<{ chatId: string; where: string }>
  /** Antigravity's model line-up (`agy models`); empty if it couldn't say. */
  agyModels: () => Promise<{ id: string; label: string; hint: string }[]>
  envVersion: () => Promise<Record<AgentProvider, { installed: boolean; version: string | null }>>
  /** Install an agent's CLI; onLine streams the installer's progress. */
  installAgent: (
    provider: AgentProvider,
    onLine: (line: string) => void
  ) => Promise<{ ok: boolean; error?: string }>
  /** Should we offer to put ~/.local/bin on the user's Terminal PATH? */
  envPathStatus: () => Promise<{ offer: boolean }>
  /** Append that PATH line to ~/.zshrc. Only from the user's click. */
  envAddToPath: () => Promise<{ ok: boolean; error?: string }>
  // --- Remote control (main/remote-control/) -------------------------------
  remoteStatus: () => Promise<RemoteControlStatus>
  setRemoteControl: (on: boolean) => Promise<RemoteControlStatus>
  setRemoteShells: (on: boolean) => Promise<RemoteControlStatus>
  /** End the phone's session now, as ⌥Esc does. */
  remoteStop: () => Promise<RemoteControlStatus>
  onRemoteChanged: (cb: (s: RemoteControlStatus) => void) => () => void
  // --- Computer use (main/computer-use.ts) ---------------------------------
  computerStatus: () => Promise<ComputerStatus>
  setComputerUse: (on: boolean) => Promise<ComputerStatus>
  /** Turned on or off anywhere: Settings, the menu bar, a yes to an agent's first request. */
  onComputerChanged: (cb: () => void) => () => void
  /** Pick an app to keep computer use out of, or let one back in. */
  computerDenyPick: () => Promise<ComputerStatus>
  computerUndeny: (id: string) => Promise<ComputerStatus>
  setComputerRing: (on: boolean) => Promise<ComputerStatus>
  setComputerSpeed: (speed: 'slow' | 'normal' | 'fast') => Promise<ComputerStatus>
  setComputerOverlayColor: (color: string) => Promise<ComputerStatus>
  setComputerGlance: (on: boolean) => Promise<ComputerStatus>
  setComputerFocused: (on: boolean) => Promise<ComputerStatus>
  setComputerSteps: (on: boolean) => Promise<ComputerStatus>
  setComputerPause: (p: { secs?: number; alwaysAsk?: boolean }) => Promise<ComputerStatus>
  requestKeyWatch: () => Promise<ComputerStatus>
  setComputerAskApps: (on: boolean) => Promise<ComputerStatus>
  /** What agents have done with the Mac lately, newest first. */
  computerLog: () => Promise<
    { at: number; owner: string; chat: string; what: string; app?: string; kind?: string }[]
  >
  /** Give an app a standing answer (picked in a dialog), change it, or take it away (null). */
  computerRulePick: (level: 'allow' | 'look') => Promise<ComputerStatus>
  computerRule: (
    app: { id: string; name: string },
    level: 'allow' | 'look' | null
  ) => Promise<ComputerStatus>
  /** Ask macOS for one of the two permissions; it prompts the first time. */
  computerRequest: (which: 'screen' | 'accessibility') => Promise<ComputerStatus>
  computerOpenSettings: (which: 'screen' | 'accessibility') => Promise<void>
  /** Stop every agent that is using the Mac, as ⌥Esc does. */
  computerStop: () => Promise<string[]>
  /** Really take a screenshot and really ask whether it may act. Moves nothing. */
  computerCheck: () => Promise<{
    see: boolean
    act: boolean
    via: string
    size: string
    error: string
  }>
  onComputerActive: (cb: (on: boolean) => void) => () => void
  onComputerStopped: (cb: () => void) => () => void
  // --- The shortcut that brings this window forward (main/app-hotkey.ts) --
  appHotkey: () => Promise<{ hotkey: string; ok: boolean }>
  setAppHotkey: (accelerator: string) => Promise<{ hotkey: string; ok: boolean }>
  onAppHotkey: (cb: (s: { hotkey: string; ok: boolean }) => void) => () => void
  // --- The key that folds the sidebar (main/sidebar-key.ts) ---------------
  sidebarKey: () => Promise<string>
  setSidebarKey: (accelerator: string | null) => Promise<string>
  onSidebarKey: (cb: (accelerator: string) => void) => () => void
  // --- The dot: Superagent as a floating tile (main/dot.ts) ---------------
  dotEnabled: () => Promise<boolean>
  dotAvailable: () => Promise<boolean>
  setDotEnabled: (on: boolean) => Promise<boolean>
  /** The shortcut that summons it, and whether the system let us have it. */
  dotHotkey: () => Promise<{ hotkey: string; ok: boolean }>
  setDotHotkey: (accelerator: string) => Promise<{ hotkey: string; ok: boolean }>
  onDotHotkey: (cb: (s: { hotkey: string; ok: boolean }) => void) => () => void
  /** The shortcut for speaking to the dot, and a press of it. */
  talkHotkey: () => Promise<{ hotkey: string; ok: boolean }>
  setTalkHotkey: (accelerator: string) => Promise<{ hotkey: string; ok: boolean }>
  onTalkHotkey: (cb: (s: { hotkey: string; ok: boolean }) => void) => () => void
  onDotTalk: (cb: () => void) => () => void
  /** Whether Superagent may use the microphone; asks macOS the first time. */
  micAccess: () => Promise<'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown'>
  /** System Settings, at the Microphone switch. */
  micOpenSettings: () => Promise<void>
  /** Dictation's on-device engine (main/dictation.ts): warm it, run one, clean the text up. */
  dictationPrepare: () => Promise<{ ok: boolean; why: string | null }>
  dictationStart: (
    id: number,
    opts: { words?: string[]; locale?: string }
  ) => Promise<{ ok: boolean; why?: string }>
  dictationAudio: (id: number, samples: Float32Array) => void
  dictationEnd: (id: number) => Promise<{ text: string; ms: number } | null>
  dictationCancel: (id: number) => void
  dictationCleanup: (input: {
    raw: string
    words?: string[]
    before?: string
    context?: string
    chatId?: string
  }) => Promise<{ text: string; cleaned: boolean; ms: number; why?: string }>
  dictationSystemSounds: () => Promise<boolean>
  onDictationPartial: (cb: (p: { id: number; text: string }) => void) => () => void
  onDictationAssets: (cb: (p: { progress: number }) => void) => () => void
  dotProjects: () => Promise<
    { id: string; name: string; kind: string; path: string; usedAt: number; pinned: boolean }[]
  >
  /** A new chat in that project with this as its first message. */
  dotAsk: (
    workspaceId: string,
    text: string,
    /** A chat the dot already started, to carry on in rather than start another. */
    into?: string
  ) => Promise<
    | {
        ok: true
        chatId: string
        workspaceId: string
        /** A picture of the screen went with it (computer use, glance on). */
        saw: boolean
      }
    | { ok: false; error: string }
  >
  dotStop: (chatId: string) => Promise<boolean>
  dotAnswer: (approvalId: string, approve: boolean) => Promise<boolean>
  /** Bring the main window up on this conversation. */
  dotOpen: (chatId: string) => void
  /** Show a project in Superagent's window, opening one if it was closed. */
  dotOpenProject: (workspaceId: string) => void
  /** Whether the pointer is over something drawn (true) or see-through (false). */
  dotSolid: (solid: boolean) => void
  dotFocus: (want: boolean) => void
  onDotSummon: (cb: () => void) => () => void
  /** Hidden because Superagent's own window is in front: the panel closes. */
  onDotAway: (cb: () => void) => () => void
  /** Whether the dot is out of the way for the app's window right now. */
  dotAway: () => Promise<boolean>
  /** The menu-bar panel (main/dot.ts): shown under the icon / put away. */
  onDotEnabled: (cb: (on: boolean) => void) => () => void
  onDotBarShown: (cb: () => void) => () => void
  onDotBarHidden: (cb: () => void) => () => void
  /** Whether the panel is meant to be open (asked on mount: the page may load after the event). */
  dotBarOpen: () => Promise<boolean>
  /** Hold-to-talk on the icon: true while the press lasts, false on release. */
  onDotHold: (cb: (down: boolean) => void) => () => void
  /** The Mac is locked, asleep or another user's: whatever this Dot page is listening with goes off. */
  onDotMicOff: (cb: () => void) => () => void
  /** What this Dot page is doing, for the menu-bar icon. */
  dotState: (f: {
    listening: boolean
    working: boolean
    needsYou: boolean
    usingMac: boolean
  }) => void
  /** Spoken replies (main/dot-speak.ts). */
  dotSpeak: (answer: string) => Promise<boolean>
  /** The Dot's first words from Apple's on-device model (null when it cannot answer). */
  dotQuick: (text: string) => Promise<{ kind: 'answer' | 'doing'; text: string; ms: number } | null>
  /** Apple's models for the model menu, with whether this Mac can use each now (shared/apple-chat.ts). */
  appleModels: (fresh?: boolean) => Promise<import('../shared/apple-chat').AppleModelRow[]>
  /** System Settings → Apple Intelligence & Siri. */
  appleOpenSettings: () => void
  /** Load Apple's model ahead of a request (the Dot opened). */
  dotPrewarm: () => void
  dotSpeaking: () => Promise<boolean>
  dotSpeakStop: () => void
  onDotSpeaking: (cb: (speaking: boolean) => void) => () => void
  dotMuted: () => Promise<boolean>
  setDotMuted: (muted: boolean) => Promise<boolean>
  onDotMuted: (cb: (muted: boolean) => void) => () => void
  /** Stop everything the Dot is doing (the menu bar's Stop). */
  onDotStopAll: (cb: () => void) => () => void
  /** Dictate anywhere (beta): the Settings switch, and the menu-bar page's microphone commands. */
  dictateAnywhere: () => Promise<{
    available: boolean
    on: boolean
    hotkey: string
    registered: boolean
    helper: boolean
  }>
  setDictateAnywhere: (
    on: boolean
  ) => Promise<{ ok: boolean; on?: boolean; registered?: boolean; why?: string }>
  onDictateAnywhere: (cb: (cmd: 'start' | 'stop' | 'cancel') => void) => () => void
  dictateAnywhereReply: (m: { t: 'started'; ok: boolean } | { t: 'heard'; text: string }) => void
  /** "Also float on screen": the corner tile. */
  dotFloat: () => Promise<boolean>
  setDotFloat: (on: boolean) => Promise<boolean>
  onDotFloat: (cb: (on: boolean) => void) => () => void
  /** Asked, from the dot, to switch to a project: the dot's target moves there. */
  onDotSwitchProject: (cb: (workspaceId: string) => void) => () => void
  /** Browser first (main/float-chat.ts): where the chat floats, or null to take it down. */
  floatPlace: (place: FloatPlace | null) => void
  /** Browser first: what the floating chat shows. */
  floatState: (state: FloatState) => void
  /** Ask the floating chat for the words typed in its line (answers with a 'draft' action); true: they are in the box now. */
  floatTake: (taken: boolean) => void
  /** The floating chat's view: the room it needs now. */
  floatSize: (size: FloatSize) => void
  /** The floating chat's view: something for the app's page to do. */
  floatAction: (action: FloatAction) => void
  /** The floating chat's view, once listening: send me what to show. */
  floatHello: () => void
  onFloatState: (cb: (state: FloatState) => void) => () => void
  onFloatCommand: (cb: (cmd: FloatCommand) => void) => () => void
  onFloatAction: (cb: (action: FloatAction) => void) => () => void
  /** ⌘J or ⌘⇧J with no floating chat on screen. */
  onMenuFloatCommand: (cb: (cmd: FloatCommand) => void) => () => void
  /** Save for later: a phone changed a chat's list (json null: none left). */
  onSavedPromptsChanged: (cb: (p: { chatId: string; json: string | null }) => void) => () => void
  /** The prompt library (main/prompt-library.ts): prompts kept to use again, in every project. */
  promptLibraryList: () => Promise<LibraryPrompt[]>
  promptLibrarySave: (input: PromptInput) => Promise<SaveResult>
  /** Deletes them; the answer is what was deleted, for promptLibraryRestore (Undo). */
  promptLibraryRemove: (ids: string[]) => Promise<LibraryPrompt[]>
  promptLibraryRestore: (prompts: LibraryPrompt[]) => Promise<LibraryPrompt[]>
  promptLibraryExamples: () => Promise<LibraryPrompt[]>
  promptLibraryUsed: (id: string) => void
  onPromptLibraryChanged: (cb: (list: LibraryPrompt[]) => void) => () => void
  onDotEvent: (cb: (p: { chatId: string; data: Record<string, unknown> }) => void) => () => void
  onDotDelta: (cb: (p: { chatId: string; text: string }) => void) => () => void
  onDotOpenChat: (cb: (p: { workspaceId: string; chatId: string }) => void) => () => void
  /** A request to show a conversation made while there was no window to hear it. */
  pendingOpen: () => Promise<{ workspaceId: string; chatId: string } | null>
  openDelivered: () => void
  /** An agent asked to go back to where the user was before (main/app-tools.ts). */
  onAppGoBack: (cb: () => void) => () => void
  /** An agent asked for one of the app's own screens (main/app-tools.ts). */
  onAppOpenView: (cb: (p: { view: AppView; section?: string }) => void) => () => void
  /** An agent changed the accent colour (app_set_setting accent). */
  onAppSetAccent: (cb: (p: { accent: string }) => void) => () => void
  /** An agent changed one of the window's own preferences (app_set_setting): only the keys App allows. */
  onAppSetPref: (cb: (p: { key: string; value: string }) => void) => () => void
  /** An agent asked for a conversation beside the one on screen (app_split). */
  onAppSplit: (cb: (p: { workspaceId: string; chatId: string }) => void) => () => void
  /** An agent changed the appearance (app_set_setting theme): applied as the Settings picker does. */
  onAppSetTheme: (cb: (p: { theme: 'light' | 'dark' | 'system' }) => void) => () => void
  /** Keep working with the lid closed: whether it is on, and turning it on or off. */
  lidAwake: () => Promise<boolean>
  /** The battery level under which a closed Mac is let go to sleep; 0 is never. */
  /** False on a Mac with no lid to close (a desktop). */
  hasLid: () => Promise<boolean>
  batteryFloor: () => Promise<number>
  /** Today: every project's open to-dos. */
  todayCards: () => Promise<BoardCard[]>
  /** The chats to-dos and permission asks point at, in any workspace, archived ones too. */
  todayChatRefs: (keys: string[]) => Promise<ChatRef[]>
  /** Today's ask box: a new chat under Chats with this as its first message. */
  todayAsk: (
    text: string
  ) => Promise<{ ok: true; chatId: string; workspaceId: string } | { ok: false; error: string }>
  /** Hand a to-do to an agent: a chat of its own in its project works on it. */
  todayHand: (
    cardId: string
  ) => Promise<{ ok: true; chatId: string; workspaceId: string } | { ok: false; error: string }>
  /** Copy a conversation (transcript, agent, model; pinned when it is), and open the copy. */
  chatDuplicate: (chatId: string) => Promise<{ workspaceId: string; chatId: string } | null>
  /** Every agent's CLI as the last look found it (main/cli-updater.ts). */
  cliStatusAll: () => Promise<Record<'claude' | 'codex' | 'antigravity', CliInfo>>
  cliUpdateAllNow: () => Promise<Record<'claude' | 'codex' | 'antigravity', CliInfo>>
  setBatteryFloor: (floor: number) => Promise<number>
  setLidAwake: (
    on: boolean
  ) => Promise<{ ok: true; enabled: boolean } | { ok: false; error: string }>
  /** Sign an agent in, in a window of Superagent's own. Resolves when it is over. */
  signInAgent: (
    provider: AgentProvider
  ) => Promise<{ ok: true } | { ok: false; cancelled?: boolean; error: string }>
  cancelAgentSignIn: () => void
  /** Give the app's own renderer keyboard focus (a hidden page view otherwise keeps it). */
  browserFocusShell: () => void
  filesList: (root: string) => Promise<string[]>
  /** Entries of the folder an absolute or ~ path points into, for @-mentions outside the project. */
  filesComplete: (prefix: string) => Promise<string[]>
  /** A downscaled data URI for an image on disk, or null if it isn't one. */
  filesThumb: (path: string) => Promise<string | null>
  filesOpenExternal: (path: string) => Promise<string>
  fileRead: (path: string) => Promise<string | null>
  /** A downscaled JPEG of an image file, for showing it inside the chat. */
  /** Save a picture from a conversation into Downloads; never over a file. */
  imageSave: (req: {
    src: string
    origin?: string
    base?: string
  }) => Promise<{ ok: true; path: string; name: string } | { ok: false; error: string }>
  imageReveal: (path: string) => void
  fileThumbnail: (
    path: string,
    opts?: { base?: string; width?: number }
  ) => Promise<{ mediaType: string; data: string } | { missing: true } | null>
  /** Whether a picture is still there and how large it is, without decoding it. Null: cannot tell. */
  fileLook: (
    path: string,
    base?: string
  ) => Promise<{ size: { w: number; h: number } } | { missing: true } | null>
  /** What a chat card for a PDF shows: page count, size, first page. */
  filePdfInfo: (
    path: string,
    base?: string
  ) => Promise<
    { missing: true } | ({ abs: string } & import('../shared/companion-protocol').WirePdfInfo)
  >
  /** An address for a PDF the in-app viewer can load, ending in its file name. */
  fileReadPdf: (
    path: string,
    base?: string
  ) => Promise<
    | { ok: true; url: string; name: string }
    | { ok: false; reason: 'missing' | 'invalid' | 'too-big' }
  >
  fileWrite: (path: string, content: string) => Promise<boolean>
  gitBranch: (cwd: string) => Promise<string | null>
  /** Ahead/behind vs upstream from local refs (no fetch); null if no upstream. */
  gitAheadBehind: (cwd: string) => Promise<{ ahead: number; behind: number } | null>
  gitSubrepos: (
    root: string
  ) => Promise<{ name: string; path: string; branch: string | null; cloning?: boolean }[]>

  routinesList: (workspaceId?: string) => Promise<Routine[]>
  routinesCreate: (
    workspaceId: string,
    workspacePath: string,
    prompt: string,
    intervalMinutes: number
  ) => Promise<Routine>
  routinesSetEnabled: (id: string, enabled: boolean) => Promise<Routine[]>
  routinesDelete: (id: string) => Promise<Routine[]>
  routinesRunNow: (id: string) => void
  contactsList: (workspaceId: string) => Promise<Contact[]>
  contactsAdd: (workspaceId: string, input: ContactEdit) => Promise<Contact | null>
  contactsUpdate: (id: string, input: ContactEdit, note?: string) => Promise<Contact | null>
  contactsDelete: (id: string) => Promise<boolean>
  contactsDue: (today: string) => Promise<Contact[]>
  contactsFields: (workspaceId: string) => Promise<FieldDef[]>
  contactsRemoveField: (workspaceId: string, key: string) => Promise<boolean>
  onContactsChanged: (cb: (p: { workspaceId: string }) => void) => () => void
  /** What the project's Builds page shows (shared/builds.ts); null before the first look ended. */
  buildsGet: (workspaceId: string) => Promise<BuildsPage | null>
  onBuildsChanged: (cb: (p: { workspaceId: string }) => void) => () => void
  /** The Builds page's App Store Connect key (main/apple-key.ts). The file is read in main; its text never comes here. */
  appleChooseKey: () => Promise<AppleP8Result | null>
  appleTakeKey: (path: string) => Promise<AppleP8Result>
  appleLetGo: () => Promise<void>
  appleConnect: (input: AppleConnectInput) => Promise<AppleConnectResult>
  appleOffers: (workspaceId: string) => Promise<AppleKeysHere>
  appleShare: (workspaceId: string, id: string) => Promise<AppleConnectResult>
  appleDisconnect: (workspaceId: string) => Promise<boolean>
  conductorGet: (workspaceId: string) => Promise<ConductorState | null>
  /** What waits for the person in this Conductor, for the one card (shared/decisions.ts). */
  conductorDecisions: (workspaceId: string) => Promise<import('../shared/decisions').DecisionFeed | null>
  /** The person's Conductor rules (shared/conductor-rules.ts): global + a project's, or all with none. */
  conductorRules: (
    workspaceId?: string
  ) => Promise<import('../shared/conductor-rules').ConductorRule[]>
  /** Settings → Conductor: may it answer low-risk asks from the person's saved decisions (default on). */
  /** This Conductor's "Answers: Off / Obvious" (main/self-answer-setting.ts). */
  conductorSelfAnswerGet: (workspaceId: string) => Promise<boolean>
  conductorLeanNotesGet: () => Promise<boolean>
  conductorLeanNotesSet: (on: boolean) => Promise<boolean>
  /** Auto-allow agents' permission prompts for one Conductor (shared/auto-allow.ts). */
  conductorAutoAllowGet: (workspaceId: string) => Promise<{ on: boolean; keep: boolean }>
  conductorAutoAllowSet: (
    workspaceId: string,
    on: boolean,
    keep?: boolean
  ) => Promise<{ on: boolean; keep: boolean }>
  onConductorAutoAllow: (
    cb: (p: { workspaceId: string; on: boolean; keep: boolean }) => void
  ) => () => void
  conductorSelfAnswerSet: (workspaceId: string, on: boolean) => Promise<boolean>
  conductorRuleAction: (a: import('../main/conductor-tools').RuleAction) => Promise<{
    ok: boolean
    rule?: import('../shared/conductor-rules').ConductorRule
    error?: string
  }>
  onConductorRulesChanged: (cb: (p: { scope: string }) => void) => () => void
  /** The Mac's load and the heavy-job slots, for the Conductor view's "Mac load" line. */
  governorLoad: () => Promise<import('../shared/heavy-jobs').MacLoad>
  governorSettings: () => Promise<import('../shared/heavy-jobs').GovernorSettings>
  governorSet: (
    s: import('../shared/heavy-jobs').GovernorSettings
  ) => Promise<import('../shared/heavy-jobs').GovernorSettings>
  /** "Run now": this agent's waiting build or test run goes ahead of the limit. */
  governorSkip: (chatId: string) => Promise<boolean>
  /** Fast-forward the local main from origin when it is behind (asked for, never automatic). */
  conductorPullMain: (workspaceId: string) => Promise<{ ok: boolean; error?: string }>
  /** Start an agent held while the Mac was busy, now. */
  conductorStartHeld: (chatId: string) => Promise<boolean>
  conductorMainId: (workspaceId: string) => Promise<string | null>
  conductorOverview: () => Promise<
    {
      workspaceId: string
      name: string
      mainChatId: string
      total: number
      needsYou: number
      working: number
      waiting?: number
      later?: number
      idle?: number
      done?: number
      /** The agent the row names: the latest that needs you, else the latest working one. */
      lead?: { state: 'needs-you' | 'working'; title: string; ticket: number | null; key?: string }
      /** The live agents for the row's rectangles, in the list's order (at most 24). */
      agents?: {
        chatId: string
        title: string
        ticket: number | null
        /** Its ticket key ("WD-299"), shown in place of #ticket. */
        key?: string
        state: string
        /** Its topic icon key, as its card shows it. */
        icon?: string
      }[]
      /** Live agents' estimated progress, when they have an honest number. */
      progress?: {
        chatId: string
        title: string
        ticket: number | null
        pct: number
        approx?: boolean
        needsYou?: boolean
      }[]
    }[]
  >
  /** Every Conductor with all its agents, closed ones too, for ⌘K (no git). */
  conductorDirectory: () => Promise<import('../shared/palette-conductor').PaletteConductor[]>
  conductorPeek: (chatId: string) => Promise<string>
  conductorSend: (
    chatId: string,
    text: string,
    images?: { mediaType: string; data: string }[],
    /** Saved pictures (the person's pasted ones) to attach, e.g. a receipt's Move. */
    paths?: string[]
  ) => Promise<{ ok: boolean; error?: string }>
  /** What each copy of a question shows (main/asks.ts): open, answered (with what), set aside, gone. */
  asksViews: (reqs: { chatId: string; at: number | null; spec: ChoiceSpec }[]) => Promise<AskView[]>
  /**
   * Answer a question (or `{aside}` for Not now / Show). Claimed in main first: refused when any copy
   * was answered already. `route: 'agent'` = main sent it to the agent; 'self' = the caller sends.
   */
  asksAnswer: (
    req: { chatId: string; at: number | null; spec: ChoiceSpec },
    answer: string | { aside: boolean },
    opts: { via: AskVia; deliver?: boolean }
  ) => Promise<
    | { ok: true; route: 'agent' | 'self'; view: AskView }
    | { ok: false; view: AskView; error?: string }
  >
  onAsksChanged: (cb: (p: { chatIds: string[] }) => void) => () => void
  /** Put an agent on an account ('best' = preferred while it has room, else most room). */
  conductorSetAccount: (
    chatId: string,
    target: string
  ) => Promise<{
    ok: boolean
    account?: { id: string; name: string }
    resent?: boolean
    error?: string
  }>
  conductorAnswer: (
    workspaceId: string,
    requestId: string,
    approve: boolean,
    trustRest?: boolean
  ) => Promise<boolean>
  conductorEnable: (workspaceId: string, adoptChatIds: string[]) => Promise<ConductorState | null>
  /** Removing a project's Conductor (shared/conductor-remove.ts): what the confirm sheet says. */
  conductorRemovePreview: (
    workspaceId: string
  ) => Promise<import('../shared/conductor-remove').RemovePreview | null>
  conductorRemove: (
    workspaceId: string
  ) => Promise<{ ok: boolean; running: number; error?: string }>
  /** Undo a removal (for a few minutes after it). */
  conductorRestore: (workspaceId: string) => Promise<boolean>
  /** Chats that were a Main of an earlier Conductor of this project. */
  conductorFormerMains: (workspaceId: string) => Promise<string[]>
  /** The sidebar Conductor card's menu (right-click or ⋯), drawn by ContextMenu. */
  conductorCardMenu: (
    workspaceId: string,
    where?: 'sidebar' | 'view',
    at?: { x: number; y: number }
  ) => void
  conductorSetRouting: (workspaceId: string, mode: 'confirm' | 'auto') => Promise<void>
  conductorConnect: (workspaceId: string, chatId: string) => Promise<number | null>
  conductorClose: (workspaceId: string, chatId: string) => Promise<void>
  conductorAskReport: (
    workspaceId: string,
    chatId: string
  ) => Promise<{ ok: boolean; error?: string }>
  /** Conductor keeps the session going (true) or leaves it alone (false). */
  conductorSetKeepGoing: (workspaceId: string, chatId: string, on: boolean) => Promise<boolean>
  /** "Until done" of any chat (shared/keep-until-done.ts). `carriedOver`: an opt-in of the old switch. */
  untilDoneGet: (chatId: string) => Promise<UntilDoneState>
  untilDoneSet: (chatId: string, on: boolean, carriedOver?: boolean) => Promise<UntilDoneState>
  onUntilDoneChanged: (cb: (p: { chatId: string; state: UntilDoneState }) => void) => () => void
  /** "Until done" of an agent, from its card. */
  conductorSetKeepUntilDone: (workspaceId: string, chatId: string, on: boolean) => Promise<boolean>
  /** The person marks an agent done, or not done (Idle), from its card. */
  conductorMark: (
    workspaceId: string,
    chatId: string,
    state: 'done' | 'idle' | 'later',
    note?: string
  ) => Promise<boolean>
  /** The person's change to the list's custom groups (shared/agent-groups.ts). */
  conductorGroup: (
    workspaceId: string,
    action: import('../shared/agent-groups').GroupAction
  ) => Promise<import('../shared/agent-groups').GroupResult>
  /** What an expanded agent card adds: last report whole, recent steps, latest instruction, commits. */
  conductorDetails: (chatId: string) => Promise<AgentDetails | null>
  /** The window read this chat (shown and focused): a done agent closes only once seen. */
  conductorSeen?: (chatId: string) => void
  conductorReopen: (workspaceId: string, chatId: string) => Promise<void>
  /** Cleaning up old finished agents (main/conductor-cleanup.ts). */
  conductorCleanupView: (workspaceId: string) => Promise<ConductorCleanupView>
  conductorCleanupSetDays: (days: number) => Promise<number>
  conductorCleanupPreview: (days: number) => Promise<ConductorCleanupPreviewItem[]>
  conductorCleanupRun: (
    days: number,
    only?: string[]
  ) => Promise<{ removed: number; freed: number; kept: number }>
  conductorCleanupFirst: (
    choice: 'now' | 'keep'
  ) => Promise<{ removed: number; freed: number; kept: number } | null>
  conductorCleanupTold: (chatIds: string[]) => Promise<void>
  conductorCleanupKeep: (chatId: string) => Promise<void>
  conductorCleanupDiscard: (chatId: string) => Promise<{ ok: boolean; reason?: string }>
  /** The fast layer: finished agents' folders (main/conductor-cleanup.ts). */
  conductorFolders: () => Promise<ConductorFoldersView>
  conductorFoldersSet: (choice: FolderChoice) => Promise<FolderChoice>
  conductorFoldersPreview: () => Promise<ConductorFolderItem[]>
  conductorFoldersRun: (
    only?: string[]
  ) => Promise<{ cleaned: number; freed: number; kept: number }>
  /** Delete several agents at once: starts the one confirmation (answered through onConductorBulkAsk). */
  conductorBulkStart: (workspaceId: string, filter: BulkFilter) => Promise<boolean>
  /** The person's answer to that confirmation: the ids ticked, or null when cancelled. */
  conductorBulkAnswer: (requestId: string, ticked: string[] | null) => Promise<boolean>
  conductorBulkUndo: (batchId: string) => Promise<boolean>
  /** The delete dialog's helper: sorts out the flagged agents (saves first, deletes nothing); answers through onConductorTriage. */
  conductorTriageStart: (requestId: string) => Promise<boolean>
  onConductorTriage: (cb: (e: TriageEvent) => void) => () => void
  /** One agent's Delete from its card; `choice` answers the unmerged question. */
  conductorDeleteOne: (
    workspaceId: string,
    chatId: string,
    choice?: import('../main/conductor-bulk-flow').OneChoice
  ) => Promise<import('../main/conductor-bulk-flow').OneResult>
  onConductorBulkAsk: (cb: (p: BulkAsk) => void) => () => void
  onConductorBulkEvent: (cb: (e: BulkEvent | BulkSettled) => void) => () => void
  /** Saves the Conductors' order (project ids, first to last): sidebar, ⌥⌘↑/↓, ⌘1–9, the phone. */
  conductorReorder: (ids: string[]) => Promise<boolean>
  onConductorChanged: (cb: (p: { workspaceId: string }) => void) => () => void
  /** The Conductor sent to an agent or started one: the panel runs a pulse down the wire. */
  onConductorCue: (
    cb: (p: { workspaceId: string; chatId: string; kind: 'send' | 'spawn' }) => void
  ) => () => void
  routinesRuns: (routineId?: string) => Promise<RoutineRun[]>
  routinesUpdate: (
    id: string,
    patch: { prompt?: string; intervalMinutes?: number }
  ) => Promise<Routine[] | null>
  onRoutinesChanged: (cb: () => void) => () => void

  /** Skills and slash commands, from the directories the given agent keeps them in. */
  skillsList: (
    projectPath?: string,
    provider?: AgentProvider
  ) => Promise<
    {
      name: string
      description: string
      scope: 'global' | 'project' | 'claude.ai'
      kind: 'skill' | 'command'
    }[]
  >
  skillsInstallStarters: (provider?: AgentProvider) => Promise<
    {
      name: string
      description: string
      scope: 'global' | 'project' | 'claude.ai'
      kind: 'skill' | 'command'
    }[]
  >
  /** Read and check a skill from a folder, a .zip/.skill/.md file or a link; nothing is written yet. Null when the picker was cancelled. */
  skillsAddPrepare: (
    source: { kind: 'folder' } | { kind: 'file' } | { kind: 'link'; url: string },
    provider?: AgentProvider,
    projectPath?: string
  ) => Promise<
    | {
        token: string
        canProject: boolean
        skills: {
          name: string
          description: string
          hasScripts: boolean
          extraFiles: number
          exists: { global: boolean; project: boolean }
        }[]
      }
    | { error: string }
    | null
  >
  skillsAddInstall: (
    token: string,
    where: 'global' | 'project',
    onConflict: 'replace' | 'keep-both' | 'none'
  ) => Promise<{ installed: string[] } | { error: string }>
  skillsAddCancel: (token: string) => Promise<void>
  /** Move one of the user's skills to the Trash. */
  skillsRemove: (
    skill: { name: string; scope: 'global' | 'project'; kind: 'skill' | 'command' },
    provider?: AgentProvider,
    projectPath?: string
  ) => Promise<{ ok: true } | { error: string }>

  agentStart: (opts: {
    /** Which agent CLI to run. Omitted means the chat's own, else Claude. */
    provider?: AgentProvider
    cwd?: string
    workspaceId?: string
    chatId?: string
    resumeSessionId?: string | null
    browserProject?: boolean
    permissionMode?: 'bypassPermissions' | 'acceptEdits' | 'plan' | 'ask'
    model?: string
  }) => Promise<string>
  /** A step of this session that has used no CPU for ten minutes, or null. */
  agentStepStuck: (
    id: string,
    stepSince: number
  ) => Promise<{ pids: number[]; command: string; idleSince: number } | null>
  /** End that step's processes; the agent gets an error back and carries on. */
  agentStopStep: (id: string, stepSince: number) => Promise<number>
  agentSuggestTitle: (
    cwd: string,
    excerpt: string,
    provider?: AgentProvider,
    chatId?: string
  ) => Promise<string | null>
  agentSend: (
    id: string,
    text: string,
    images?: { mediaType: string; data: string }[],
    replyTo?: { role: 'user' | 'assistant'; text: string },
    /** Answers a question the agent asked: sent on its own, never folded into a burst. */
    standalone?: boolean,
    /** Re-delivering an already-logged prompt (limit switch, retry): no duplicate user event. */
    silent?: boolean,
    /** The message's id in the window, so what is said about it later names it. */
    msgId?: string,
    /** `place`: of the work a carry-on carries, Infinity when the person pressed for it. `held`: the last stop known when a message was put aside. */
    about?: { place?: number; held?: number }
  ) => void
  /** Somebody stopped this chat's work (any device). `dropped`: what the window sent on by itself did not go in. */
  onChatStopped: (cb: (n: { chatId: string; place: number; dropped?: boolean }) => void) => () => void
  /** Thumbnail for one picture on one message, for messages whose bytes are not local. */
  chatImage: (
    messageId: string,
    index: number
  ) => Promise<{ mediaType: string; data: string } | null>
  agentInterrupt: (id: string) => void
  agentStop: (id: string, why?: string) => void
  /** The chat's view went away: a running turn goes on in main and the agent stops after it. */
  agentRelease: (id: string, why?: string) => void
  /** This chat came on screen or left it (main never puts an agent on screen to sleep). */
  agentOnScreen: (chatId: string, shown: boolean) => void
  onAgentEvent: (id: string, cb: (event: Record<string, unknown>) => void) => () => void
  /** A prompt that reached this session from somewhere other than this window (the phone). */
  onAgentUser: (
    id: string,
    cb: (m: {
      id: string
      text: string
      from: string
      imageCount: number
      source?: 'superagent'
      via?: 'conductor' | 'agent'
    }) => void
  ) => () => void
  /** Raw stderr from the Claude CLI — carries its real diagnostics (auth, org access…). */
  onAgentStderr: (id: string, cb: (chunk: string) => void) => () => void
  onAgentExit: (id: string, cb: (code: number) => void) => () => void
  /** The previous session could not be resumed; this one starts with no history. */
  onAgentResumeLost: (id: string, cb: () => void) => () => void
  /** Non-null if the session already exited before we were listening. */
  agentDied: (id: string) => Promise<{ code: number; reason?: string } | null>
  /** Catch-up: did a resume fail before we subscribed? Consumes the flag. */
  agentResumeLostCheck: (id: string) => Promise<boolean>

  onHookEvent: (cb: (e: HookEvent) => void) => () => void

  // Phone companion (Settings → Phone)
  companionState: () => Promise<CompanionState>
  onCompanionState: (cb: (s: CompanionState) => void) => () => void
  companionPairStart: () => Promise<{ payload: PairPayload; code: string; expiresAt: number }>
  companionPairCancel: () => void
  companionPairDecide: (accepted: boolean) => void
  companionRevoke: (deviceId: string) => void
  companionSetRelay: (url: string) => void
  companionReconnect: () => void
  /** Superagent Plus: open Stripe Checkout for this Mac in the browser. */
  companionPlusCheckout: () => Promise<{ ok: true } | { ok: false; error: string }>
  /** One test banner to that phone; false if it never registered for push. */
  companionTestPush: (deviceId: string) => Promise<boolean>
  companionSetKeepAwake: (always: boolean) => void
  companionSetDirect: (on: boolean) => void
  /** A tool is gated pending the user's approval (browse-then-execute guard). */
  onGuardrailAsk: (cb: (a: GuardrailAsk) => void) => () => void
  /** A pending gate was resolved elsewhere (e.g. timed out) — dismiss its prompt. */
  /** Every request that waits now, whole: for a window that was loaded anew. */
  guardrailPending: () => Promise<GuardrailAsk[]>
  onGuardrailResolved: (cb: (requestId: string, end?: GuardrailEnd) => void) => () => void
  /** Answer a gate: approve/deny, and whether to trust the rest of this turn. */
  guardrailResolve: (requestId: string, approve: boolean, trustRest: boolean) => void
  /** Answer the use of a key: `shown` is the card's own text, and a yes counts for nothing else. */
  keyUseAnswer: (
    requestId: string,
    shown: string,
    yes: boolean,
    always: boolean
  ) => Promise<'ok' | 'gone' | 'no'>
  onFocusWorkspace: (cb: (workspaceId: string) => void) => () => void
  /** Superagent's own version (package.json / bundle), not Claude Code's. */
  appVersion: () => Promise<string>
  /** Ask the updater to check now. latest=null means up to date (or dev build). */
  updateCheck: () => Promise<{ current: string; latest: string | null; error?: string }>
  /** Opt-in beta updates: include GitHub pre-releases. Off = stable only. */
  updateGetBeta: () => Promise<boolean>
  updateSetBeta: (on: boolean) => Promise<boolean>
  hooksStatus: () => Promise<boolean>
  hooksInstall: () => Promise<{ ok: boolean; error?: string }>
  hooksUninstall: () => Promise<boolean>
}

/** Subscribe to an IPC channel; returns an unsubscribe fn. Collapses the repeated on<X> boilerplate. */
function subscribe(channel: string, cb: (...args: unknown[]) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => cb(...args)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/**
 * The pane's own line to the simulator-input process (see main/sim-hid.ts).
 * Asked for on first use; until it arrives, callers go the old way.
 */
let simPort: MessagePort | null = null
let simPortAsked = false
let simSeq = 1
const simWaiting = new Map<number, (r: { ok: boolean; error?: string } | null) => void>()
/** The line is gone (its process exited): forget it, answer the waiting, ask again on the next touch. */
function dropSimPort(): void {
  try {
    simPort?.close()
  } catch {
    /* already closed */
  }
  simPort = null
  simPortAsked = false
  for (const done of simWaiting.values()) done(null)
  simWaiting.clear()
}
ipcRenderer.on('sim:input-port-lost', () => dropSimPort())
ipcRenderer.on('sim:input-port', (e) => {
  const port = e.ports[0]
  if (!port) return
  port.onmessage = (
    m: MessageEvent<{ id: number; result: { ok: boolean; error?: string } | null }>
  ) => {
    const done = simWaiting.get(m.data.id)
    simWaiting.delete(m.data.id)
    done?.(m.data.result ?? null)
  }
  port.start()
  simPort = port
})
function simDirect(
  udid: string,
  action: Record<string, unknown>
): Promise<{ ok: boolean; error?: string } | null> {
  if (!simPort) {
    if (!simPortAsked) {
      simPortAsked = true
      ipcRenderer.send('sim:input-port')
    }
    return Promise.resolve(null)
  }
  const port = simPort
  return new Promise((resolve) => {
    const id = simSeq++
    // A touch that gets no answer must not hold the finger forever: after a
    // while it goes the old way (null), and a line that has stopped answering
    // is replaced. Text can take a while; a touch should not.
    const wait = action.type === 'text' ? 20_000 : 4_000
    const timer = setTimeout(() => {
      if (!simWaiting.has(id)) return
      simWaiting.delete(id)
      resolve(null)
      if (simPort === port) dropSimPort()
    }, wait)
    simWaiting.set(id, (r) => {
      clearTimeout(timer)
      resolve(r)
    })
    port.postMessage({ op: 'send', id, udid, action })
  })
}

const cove: CoveApi = {
  browserCreate: (id, partition) => ipcRenderer.invoke('browser:create', id, partition),
  browserSetBounds: (id, b) => ipcRenderer.send('browser:set-bounds', id, b),
  browserHide: (id) => ipcRenderer.send('browser:hide', id),
  browserAlive: (id) => ipcRenderer.send('browser:alive', id),
  browserNavigate: (id, url, restore) => ipcRenderer.send('browser:navigate', id, url, restore),
  browserBack: (id) => ipcRenderer.send('browser:back', id),
  browserForward: (id) => ipcRenderer.send('browser:forward', id),
  browserReload: (id) => ipcRenderer.send('browser:reload', id),
  browserStateRefresh: (id) => ipcRenderer.send('browser:state-refresh', id),
  browserOpenExternal: (id) => ipcRenderer.send('browser:open-external', id),
  linkOpenExternal: (url) => ipcRenderer.send('link:open-external', url),
  linkOpenedExternally: () => ipcRenderer.invoke('link:opened-externally'),
  onLinkOpenPane: (cb) => subscribe('link:open-pane', (u) => cb(String(u))),
  onBrowserResync: (cb) => subscribe('browser:resync', () => cb()),
  meetings: {
    ...(Object.fromEntries(
      Object.entries({
        state: 'state', get: 'get', search: 'search', set: 'set', start: 'start', stop: 'stop', file: 'file', notes: 'notes', piece: 'piece', said: 'said',
        cannotHear: 'cannot-hear', sound: 'sound', again: 'again', rename: 'rename', point: 'point', folder: 'folder', projects: 'projects',
        toBoard: 'to-board', toAgent: 'to-agent', mailDraft: 'mail-draft', hearCall: 'hear-call', pdf: 'pdf'
      }).map(([k, channel]) => [k, (...a: unknown[]) => ipcRenderer.invoke(`meetings:${channel}`, ...a)])
    ) as unknown as Omit<MeetingsApi, 'audio' | 'remove' | 'on'>),
    audio: (app, id, pcm) => ipcRenderer.send('meetings:audio', app, id, pcm),
    remove: (app, id) => ipcRenderer.invoke('meetings:delete', app, app, id),
    on: (cb) => subscribe(MEETING_EVENT, (e) => cb(e as Parameters<typeof cb>[0]))
  },
  inbox: {
    ...(Object.fromEntries(
      Object.entries(INBOX_CALLS).map(([k, channel]) => [k, (...a: unknown[]) => ipcRenderer.invoke(`inbox:${channel}`, ...a)])
    ) as unknown as Omit<InboxApi, 'on'>),
    on: (cb) => subscribe(INBOX_EVENT, (id) => cb(String(id)))
  },
  browserFind: (id, text, back, next) => ipcRenderer.send('browser:find', id, text, !!back, !!next),
  browserFindStop: (id) => ipcRenderer.send('browser:find-stop', id),
  onBrowserFound: (id, cb) =>
    subscribe(`browser:found:${id}`, (r) => cb(r as { at: number; of: number })),
  onBrowserKey: (id, cb) =>
    subscribe(`browser:key:${id}`, (k) => cb(k as Parameters<typeof cb>[0])),
  browserPermissionNow: (id) => ipcRenderer.invoke('browser:permission-now', id),
  browserPermissionAnswer: (cardId, answer) =>
    ipcRenderer.invoke('browser:permission-answer', cardId, answer),
  onBrowserPermission: (id, cb) =>
    subscribe(`browser:permission:${id}`, (c) => cb(c as PermissionCard | null)),
  browserDownloadsNow: (id) => ipcRenderer.invoke('browser:downloads-now', id),
  browserDownloadAct: (downloadId, act) =>
    ipcRenderer.invoke('browser:download-act', downloadId, act),
  onBrowserDownloads: (id, cb) =>
    subscribe(`browser:downloads:${id}`, (r) => cb(r as DownloadRow[])),
  browserSiteMenu: (id, at) => void ipcRenderer.invoke('browser:site-menu', id, at),
  userApps: {
    list: () => ipcRenderer.invoke('user-apps:list'),
    addOurs: (id, show) => ipcRenderer.invoke('user-apps:add-ours', id, show),
    shareCheck: (id) => ipcRenderer.invoke('user-apps:share-check', id),
    shareSave: (id, o) => ipcRenderer.invoke('user-apps:share-save', id, o),
    shareCopy: (id) => ipcRenderer.invoke('user-apps:share-copy', id),
    fileChoose: () => ipcRenderer.invoke('user-apps:file-choose'),
    fileRead: (path) => ipcRenderer.invoke('user-apps:file-read', path),
    fileWaiting: () => ipcRenderer.invoke('user-apps:file-waiting'),
    fileAdd: (token) => ipcRenderer.invoke('user-apps:file-add', token),
    fileCancel: (token) => ipcRenderer.send('user-apps:file-cancel', token),
    onFile: (cb) => subscribe('user-apps:file', () => cb()),
    make: (brief, provider) => ipcRenderer.invoke('user-apps:make', brief, provider),
    start: (id, given) => ipcRenderer.invoke('user-apps:start', id, given),
    stop: (id) => ipcRenderer.invoke('user-apps:stop', id),
    pulse: () => ipcRenderer.invoke('user-apps:pulse'),
    tiles: (id, paths) => ipcRenderer.invoke('user-apps:tiles', id, paths),
    pdf: (id) => ipcRenderer.invoke('user-apps:pdf', id),
    choose: (what) => ipcRenderer.invoke('user-apps:choose', what),
    openPicked: (id) => ipcRenderer.invoke('user-apps:open-picked', id),
    showFolder: (id, label) => ipcRenderer.invoke('user-apps:show-folder', id, label),
    open: (id) => ipcRenderer.invoke('user-apps:open', id),
    rename: (id, name) => ipcRenderer.invoke('user-apps:rename', id, name),
    ownTime: (id, when) => ipcRenderer.invoke('user-apps:own-time', id, when),
    undo: (id) => ipcRenderer.invoke('user-apps:undo', id),
    delete: (id) => ipcRenderer.invoke('user-apps:delete', id),
    reload: (id) => ipcRenderer.send('user-apps:reload', id),
    place: (id, bounds) => ipcRenderer.send('user-apps:place', id, bounds),
    still: (id) => ipcRenderer.invoke('user-apps:still', id),
    aside: (id) => ipcRenderer.invoke('user-apps:aside', id),
    onChanged: (cb) => subscribe('user-apps:changed', (apps) => cb(apps as UserApp[])),
    onOpen: (cb) => subscribe('user-apps:open', (p) => cb(p as { id: string; chatId: string })),
    onGone: (cb) => subscribe('user-apps:gone', (id) => cb(id as string)),
    mac: {
      view: (id) => ipcRenderer.invoke('user-apps:mac-view', id),
      connected: () => ipcRenderer.invoke('user-apps:mac-connected'),
      connect: (id) => ipcRenderer.invoke('user-apps:mac-connect', id),
      disconnect: (id) => ipcRenderer.invoke('user-apps:mac-disconnect', id),
      open: () => ipcRenderer.invoke('user-apps:mac-open'),
      folder: (token) => ipcRenderer.invoke('user-apps:mac-folder', token),
      answer: (token, yes) => ipcRenderer.invoke('user-apps:mac-answer', token, yes),
      onAsk: (cb) => subscribe('user-apps:mac-ask', (ask) => cb(ask as MacAsk | null)),
      onChanged: (cb) => subscribe('user-apps:mac-changed', () => cb())
    }
  },
  onAppFocus: (cb) => subscribe('app:focus', (v) => cb(v as boolean)),
  browserZoom: (id, action) => ipcRenderer.invoke('browser:zoom', id, action),
  browserBig: (id) => ipcRenderer.send('browser:big', id),
  onBrowserBigEsc: (cb) => subscribe('browser:big-esc', (id) => cb(id as string)),
  browserSetZoom: (id, factor) => ipcRenderer.send('browser:set-zoom-factor', id, factor),
  browserLeaveFrameZoom: (id) => ipcRenderer.invoke('browser:leave-frame-zoom', id),
  browserSetRadius: (id, radius) => ipcRenderer.send('browser:set-radius', id, radius),
  browserTwinBounds: (id, bounds, zoom) =>
    ipcRenderer.send('browser:twin-bounds', id, bounds, zoom),
  browserSampleCorners: (id) => ipcRenderer.invoke('browser:sample-corners', id),
  browserShoot: (id) => ipcRenderer.invoke('browser:shoot', id),
  browserShootTwin: () => ipcRenderer.invoke('browser:shoot-twin'),
  filesMenu: (absPath) => ipcRenderer.send('files:menu', absPath),
  clipboardWrite: (text) => ipcRenderer.send('clipboard:write', text),
  chatMenu: (chatId, workspaceId, cwd, unread) =>
    ipcRenderer.send('chat:menu', chatId, workspaceId, cwd, unread),
  onChatMark: (cb) => subscribe('chat:mark', (p) => cb(p as { chatId: string; unread: boolean })),
  onChatLeftWorkspace: (cb) =>
    subscribe('chat:left-workspace', (p) => cb(p as { chatId: string; workspaceId: string })),
  onChatMoveRequest: (cb) =>
    subscribe('chat:move-request', (p) => cb(p as { chatId: string; workspaceId: string })),
  onChatOpenBeside: (cb) =>
    subscribe('chat:open-beside', (p) => cb(p as { chatId: string; workspaceId: string })),
  onChatMergeWorktree: (cb) =>
    subscribe('chat:merge-worktree', (p) =>
      cb(p as { chatId: string; workspaceId: string; projectPath: string; wtPath: string })
    ),
  onChatCleared: (cb) =>
    subscribe('chat:cleared', (p) => cb(p as { chatId: string; workspaceId: string })),
  onChatDeleteRequest: (cb) =>
    subscribe('chat:delete', (p) => cb(p as { chatId: string; workspaceId: string })),
  onChatThrowAway: (cb) =>
    subscribe('chat:throw-away', (p) => cb(p as { chatId: string; workspaceId: string })),
  chatKeepRequest: (p) => ipcRenderer.send('chat:keep-request', p),
  chatThrowRequest: (p) => ipcRenderer.send('chat:throw-request', p),
  chatConfirmUnkept: () => ipcRenderer.invoke('chat:confirm-unkept'),
  workspaceMenu: (ws) => ipcRenderer.send('workspace:menu', ws),
  onWorkspaceMenuAction: (cb) =>
    subscribe('workspace:menu-action', (p) =>
      cb(p as { action: string; id: string; path: string })
    ),
  deskMenu: (info) => ipcRenderer.send('desk:menu', info),
  onDeskMenuAction: (cb) =>
    subscribe('desk:menu-action', (p) => cb(p as { action: string; paths: string[] })),
  setNotifyPrefs: (prefs) => ipcRenderer.send('notify:prefs', prefs),
  notifyPrefs: () => ipcRenderer.invoke('notify:get'),
  onMacSettingsChanged: (cb) => subscribe('mac-settings:changed', () => cb()),
  filesImport: (destDir, sources) => ipcRenderer.invoke('files:import', destDir, sources),
  eventsRecord: (kind, workspaceId, n) => ipcRenderer.send('events:record', kind, workspaceId, n),
  stripAppsStartup: (local) => ipcRenderer.invoke('strip-apps:startup', local),
  kvAll: () => ipcRenderer.invoke('kv:all'),
  kvSet: (key, value) => ipcRenderer.send('kv:set', key, value),
  kvDel: (key) => ipcRenderer.send('kv:del', key),
  incognitoIds: () => ipcRenderer.invoke('incognito:ids'),
  onIncognitoChat: (cb) => {
    const l = (_e: unknown, chatId: string): void => cb(chatId)
    ipcRenderer.on('incognito:chat', l)
    return () => ipcRenderer.removeListener('incognito:chat', l)
  },
  eventsDashboard: (rangeDays) => ipcRenderer.invoke('events:dashboard', rangeDays),
  chatEnsureBranch: (chatId, projectPath, hint) =>
    ipcRenderer.invoke('chat:ensure-branch', chatId, projectPath, hint),
  worktreeList: (projectPath) => ipcRenderer.invoke('worktree:list', projectPath),
  worktreeCleanable: (projectPath) => ipcRenderer.invoke('worktree:cleanable', projectPath),
  worktreeMenu: (p) => ipcRenderer.send('worktree:menu', p),
  onWorktreeMenuAction: (cb) => {
    const h = (_e: unknown, p: Parameters<typeof cb>[0]): void => cb(p)
    ipcRenderer.on('worktree:menu-action', h)
    return () => ipcRenderer.removeListener('worktree:menu-action', h)
  },
  projectCopyKind: (projectPath) => ipcRenderer.invoke('project:copy-kind', projectPath),
  worktreeSets: (projectPath) => ipcRenderer.invoke('worktree:sets', projectPath),
  worktreeCutRepo: (setPath, name) => ipcRenderer.invoke('worktree:cut-repo', setPath, name),
  worktreeCreate: (projectPath, opts) => ipcRenderer.invoke('worktree:create', projectPath, opts),
  worktreeRename: (wtPath, newBranch) => ipcRenderer.invoke('worktree:rename', wtPath, newBranch),
  worktreeStatus: (projectPath, wtPath) =>
    ipcRenderer.invoke('worktree:status', projectPath, wtPath),
  gitBranches: (cwd) => ipcRenderer.invoke('git:branches', cwd),
  gitCheckout: (cwd, branch) => ipcRenderer.invoke('git:checkout', cwd, branch),
  worktreeStays: (wtPath, chatId) => ipcRenderer.invoke('worktree:stays', wtPath, chatId),
  worktreeRemove: (projectPath, wtPath, chatId) =>
    ipcRenderer.invoke('worktree:remove', projectPath, wtPath, chatId),
  worktreeMerge: (projectPath, wtPath, message, chatId, folderStays) =>
    ipcRenderer.invoke('worktree:merge', projectPath, wtPath, message, chatId, folderStays),
  browserFreeze: (id) => ipcRenderer.invoke('browser:freeze', id),
  browserStill: (id) => ipcRenderer.invoke('browser:still', id),
  checkPort: (port) => ipcRenderer.invoke('net:checkPort', port),
  killPort: (port) => ipcRenderer.invoke('net:killPort', port),
  onBrowserZoom: (id, cb) => subscribe(`browser:zoom:${id}`, (f) => cb(f as number)),
  browserDestroy: (id) => ipcRenderer.send('browser:destroy', id),
  browserPaneClosed: (base) => ipcRenderer.send('browser:pane-closed', base),
  browserDestroyWorkspace: (workspaceId) =>
    ipcRenderer.send('browser:destroy-workspace', workspaceId),
  onBrowserState: (id, cb) => subscribe(`browser:state:${id}`, (s) => cb(s as BrowserState)),
  onBrowserCrashed: (id, cb) => subscribe(`browser:crashed:${id}`, () => cb()),
  browserStopAutomation: (id) => ipcRenderer.send('browser:stop-automation', id),
  browserPeek: (id, width) => ipcRenderer.invoke('browser:peek', id, width),
  browserStop: (id) => ipcRenderer.send('browser:stop', id),
  bgTail: (path, maxBytes) => ipcRenderer.invoke('bg:tail', path, maxBytes),
  bgSync: (chatId, tasks) => ipcRenderer.send('bg:sync', chatId, tasks),
  onBgStop: (cb) => subscribe('bg:stop', (p) => cb(p as { chatId: string; toolUseId: string })),
  boardList: (workspaceId) => ipcRenderer.invoke('board:list', workspaceId),
  boardAdd: (workspaceId, title, opts) => ipcRenderer.invoke('board:add', workspaceId, title, opts),
  boardUpdate: (id, patch) => ipcRenderer.invoke('board:update', id, patch),
  boardMove: (id, status, beforeId) => ipcRenderer.invoke('board:move', id, status, beforeId),
  boardRemove: (id) => ipcRenderer.invoke('board:remove', id),
  calendarList: (from, to) => ipcRenderer.invoke('calendar:list', from, to),
  calendarAdd: (e) => ipcRenderer.invoke('calendar:add', e),
  calendarUpdate: (id, patch) => ipcRenderer.invoke('calendar:update', id, patch),
  calendarRemove: (id) => ipcRenderer.invoke('calendar:remove', id),
  boardAddImage: (cardId, name, bytes) => ipcRenderer.invoke('board:addImage', cardId, name, bytes),
  boardRemoveImage: (cardId, path) => ipcRenderer.invoke('board:removeImage', cardId, path),
  boardImageData: (path) => ipcRenderer.invoke('board:imageData', path),
  onBoardChanged: (cb) => subscribe('board:changed', (p) => cb(p as { workspaceId: string })),
  onCalendarChanged: (cb) => subscribe('calendar:changed', () => cb()),
  simList: () => ipcRenderer.invoke('sim:list'),
  simBoot: (udid) => ipcRenderer.invoke('sim:boot', udid),
  simShutdown: (udid) => ipcRenderer.invoke('sim:shutdown', udid),
  simStreamStart: (udid, fps) => ipcRenderer.send('sim:stream-start', udid, fps),
  simSetCurrent: (udid) => ipcRenderer.invoke('sim:set-current', udid),
  simNoteOpen: (chatId, udid) => ipcRenderer.invoke('sim:note-open', chatId, udid),
  simNoteClosed: (chatId) => ipcRenderer.invoke('sim:note-closed', chatId),
  simStreamStop: (udid) => ipcRenderer.send('sim:stream-stop', udid),
  simViewAttach: (udid) => ipcRenderer.invoke('sim:view-attach', udid),
  simViewBounds: (udid, rect, cut, rotation) =>
    ipcRenderer.send('sim:view-bounds', udid, rect, cut, rotation),
  simViewVisible: (udid, on) => ipcRenderer.send('sim:view-visible', udid, on),
  simViewDetach: (udid) => ipcRenderer.send('sim:view-detach', udid),
  simHidReady: (udid) => ipcRenderer.invoke('sim:hid-ready', udid),
  onSimViewSize: (udid, cb) =>
    subscribe(`sim:view-size:${udid}`, (s) => cb(s as { width: number; height: number })),
  simInput: (udid, action) => ipcRenderer.invoke('sim:input', udid, action),
  simInputDirect: (udid, action) => simDirect(udid, action),
  simDeviceMenu: (udid, name, at, pane) =>
    ipcRenderer.invoke('sim:device-menu', udid, name, at, pane),
  simHasInput: () => ipcRenderer.invoke('sim:has-input'),
  simScreenshot: (udid) => ipcRenderer.invoke('sim:screenshot', udid),
  onSimFrame: (udid, cb) =>
    subscribe(`sim:frame:${udid}`, (f) => cb(f as { url: string; width: number; height: number })),
  onSimGone: (udid, cb) => subscribe(`sim:gone:${udid}`, () => cb()),
  simOpenApp: (udid) => ipcRenderer.invoke('sim:open-app', udid),
  simOrientation: (udid) => ipcRenderer.invoke('sim:orientation', udid),
  simScreens: (udid) => ipcRenderer.invoke('sim:screens', udid),
  simFold: (udid, angle) => ipcRenderer.invoke('sim:fold', udid, angle),
  agentHardInterrupt: (id, takingOver, message, about) =>
    ipcRenderer.invoke('agent:hard-interrupt', id, takingOver, message, about),
  agentEndStep: (id, about) => ipcRenderer.invoke('agent:end-step', id, about),
  agentWrote: (msgId) => ipcRenderer.send('agent:wrote', msgId),
  agentStoppedSince: (chatId) => ipcRenderer.invoke('agent:stopped-since', chatId),
  agentPhase: (chatId) => ipcRenderer.invoke('agent:phase', chatId),
  agentBackgroundStep: (id, toolUseId, why) => ipcRenderer.invoke('agent:background-step', id, toolUseId, why),
  onBrowserActivity: (cb) => subscribe('browser:activity', (id) => cb(id as string)),
  onBrowserRequestOpen: (cb) => subscribe('browser:request-open', (id) => cb(id as string)),
  browserShowEmpty: (id) => ipcRenderer.send('browser:show-empty', id),
  onUpdateReady: (cb) => subscribe('update:ready', (v) => cb(v as string)),
  onUpdateProgress: (cb) =>
    subscribe('update:progress', (p) => cb(p as { version: string | null; percent: number })),
  onUpdateError: (cb) => subscribe('update:error', (m) => cb(m as string)),
  installUpdate: () => ipcRenderer.send('update:install'),
  updateNotes: (version) => ipcRenderer.invoke('update:notes', version),
  // The agent asked to open a file in-app (open_file tool) → {workspaceId, path}.
  simForChat: (chatId) => ipcRenderer.invoke('sim:for-chat', chatId),
  termList: (desk) => ipcRenderer.invoke('term:list', desk),
  termCreate: (desk, cwd, cols, rows) => ipcRenderer.invoke('term:create', desk, cwd, cols, rows),
  termKept: (id) => ipcRenderer.invoke('term:kept', id),
  termWrite: (id, data) => ipcRenderer.send('term:write', id, data),
  termResize: (id, cols, rows) => ipcRenderer.send('term:resize', id, cols, rows),
  termClose: (id) => ipcRenderer.send('term:close', id),
  onTermData: (cb) => subscribe('term:data', (p) => cb(p as { id: string; data: string })),
  onTermExit: (cb) => subscribe('term:exit', (p) => cb(p as { id: string; code: number })),
  simBusyState: (chatId) => ipcRenderer.invoke('sim:busy-state', chatId),
  simTakeFree: (chatId, udid) => ipcRenderer.invoke('sim:take-free', chatId, udid),
  simHolders: () => ipcRenderer.invoke('sim:holders'),
  simThumb: (udid) => ipcRenderer.invoke('sim:thumb', udid),
  onOpenSimulator: (cb) =>
    subscribe('app:open-simulator', (p) =>
      cb(p as { workspaceId: string; udid?: string; chatId?: string | null })
    ),
  onOpenFile: (cb) =>
    subscribe('app:open-file', (p) =>
      cb(p as { workspaceId: string; path: string; chatId?: string | null })
    ),
  onSplitsChanged: (cb) => subscribe('splits:changed', (p) => cb((p as { raw: string }).raw)),
  onProjectsChanged: (cb) => subscribe('projects:changed', (p) => cb(p as { activate?: string })),
  projectLookGet: (id) => ipcRenderer.invoke('project:look-get', id),
  projectLookSet: (id, change) => ipcRenderer.invoke('project:look-set', id, change),
  projectLookUndo: (id) => ipcRenderer.invoke('project:look-undo', id),
  projectLookPick: () => ipcRenderer.invoke('project:look-pick'),
  projectLookFile: (path) => ipcRenderer.invoke('project:look-file', path),
  onProjectLookChanged: (cb) =>
    subscribe('project:look-changed', (p) =>
      cb(p as { workspaceId: string; path: string; icon: string | null; name: string })
    ),
  onChatAppended: (cb) => subscribe('chat:appended', (p) => cb(p as { chatId: string })),
  onChatMarked: (cb) =>
    subscribe('chat:marked', (p) =>
      cb(p as { chatId: string } & ChatMark)
    ),
  worktreeCopies: (cwd) => ipcRenderer.invoke('worktree:copies', cwd),
  onWorktreeCopied: (cb) =>
    subscribe('worktree:copied', (p) => cb(p as { chatId: string; name: string; branch: string })),
  onChatNotice: (cb) => subscribe('chat:notice', (p) => cb(p as { chatId: string; text: string })),
  loginsList: () => ipcRenderer.invoke('logins:list'),
  loginsSave: (input) => ipcRenderer.invoke('logins:save', input),
  loginsRemove: (id) => ipcRenderer.invoke('logins:remove', id),
  loginsDisallow: (id, projectId) => ipcRenderer.invoke('logins:disallow', id, projectId),
  loginsNever: (origin, never) => ipcRenderer.invoke('logins:never', origin, never),
  cloudEnvList: () => ipcRenderer.invoke('cloudenv:list'),
  cloudEnvAdd: (input) => ipcRenderer.invoke('cloudenv:add', input),
  cloudEnvRemove: (id) => ipcRenderer.invoke('cloudenv:remove', id),
  cloudEnvSetDefault: (id) => ipcRenderer.invoke('cloudenv:set-default', id),
  cloudEnvTest: (id) => ipcRenderer.invoke('cloudenv:test', id),
  onCloudEnvsChanged: (cb) => subscribe('cloudenv:changed', () => cb()),
  keysPending: () => ipcRenderer.invoke('keys:pending'),
  keysView: (id) => ipcRenderer.invoke('keys:view', id),
  keysAnswer: (id, answer) => ipcRenderer.invoke('keys:answer', id, answer),
  keysCancel: (id) => ipcRenderer.invoke('keys:cancel', id),
  keysList: () => ipcRenderer.invoke('keys:list'),
  keysRemove: (id) => ipcRenderer.invoke('keys:remove', id),
  keysDisallow: (id, allowedId) => ipcRenderer.invoke('keys:disallow', id, allowedId),
  keysAllowHour: (requestId, shown) => ipcRenderer.invoke('keys:allow-hour', requestId, shown),
  keysEndHour: (hourId) => ipcRenderer.invoke('keys:end-hour', hourId),
  onKeysChanged: (cb) => subscribe('keys:changed', () => cb()),
  onLoginsChanged: (cb) => subscribe('logins:changed', () => cb()),
  onLoginOffer: (cb) => subscribe('logins:offer', (o) => cb(o as LoginOffer)),
  onLoginsOpenSettings: (cb) =>
    subscribe('logins:open-settings', (o) => cb((o ?? {}) as { site?: string })),
  onLoginOfferGone: (cb) => subscribe('logins:offer-gone', (id) => cb(id as string)),
  loginOfferAnswer: (offerId, action, scope) =>
    ipcRenderer.invoke('logins:offer-answer', offerId, action, scope),

  storeTree: () => ipcRenderer.invoke('store:tree'),
  storeParked: () => ipcRenderer.invoke('store:parked'),
  spacesList: () => ipcRenderer.invoke('spaces:list'),
  spacesIcons: () => ipcRenderer.invoke('spaces:icons'),
  spacesCreate: (name, andSwitch, id) =>
    ipcRenderer.invoke('spaces:create', name, andSwitch, id),
  spacesRename: (id, name) => ipcRenderer.invoke('spaces:rename', id, name),
  spacesDelete: (id) => ipcRenderer.invoke('spaces:delete', id),
  spacesSwitch: (id) => ipcRenderer.invoke('spaces:switch', id),
  spacesReveal: (workspaceId) => ipcRenderer.invoke('spaces:reveal', workspaceId),
  spacesAssign: (workspaceId, spaceId) => ipcRenderer.invoke('spaces:assign', workspaceId, spaceId),
  onSpacesChanged: (cb) => {
    const h = (): void => cb()
    ipcRenderer.on('spaces:changed', h)
    return () => ipcRenderer.removeListener('spaces:changed', h)
  },
  flatGroup: () => ipcRenderer.invoke('store:flat-group'),
  createGroup: (name) => ipcRenderer.invoke('store:createGroup', name),
  updateGroup: (id, patch) => ipcRenderer.invoke('store:updateGroup', id, patch),
  deleteGroup: (id) => ipcRenderer.invoke('store:deleteGroup', id),
  moveGroup: (groupId, toIndex) => ipcRenderer.invoke('store:moveGroup', groupId, toIndex),
  createWorkspace: (groupId, name, path) =>
    ipcRenderer.invoke('store:createWorkspace', groupId, name, path),
  createBrowserWorkspace: (groupId, name) =>
    ipcRenderer.invoke('store:createBrowserWorkspace', groupId, name),
  deleteWorkspace: (id) => ipcRenderer.invoke('store:deleteWorkspace', id),
  updateWorkspace: (id, patch, paneId) =>
    ipcRenderer.invoke('store:updateWorkspace', id, patch, paneId),
  moveWorkspace: (workspaceId, toGroupId, toIndex) =>
    ipcRenderer.invoke('store:moveWorkspace', workspaceId, toGroupId, toIndex),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),

  chatList: (workspaceId) => ipcRenderer.invoke('chat:list', workspaceId),
  chatListAll: () => ipcRenderer.invoke('chat:listAll'),
  chatElsewhere: () => ipcRenderer.invoke('chat:elsewhere'),
  simCleanupState: () => ipcRenderer.invoke('sim:cleanup-state'),
  simCleanupDelete: (udids) => ipcRenderer.invoke('sim:cleanup-delete', udids),
  simCleanupAuto: (on) => ipcRenderer.invoke('sim:cleanup-auto', on),
  simCleanupKeep: (udid, on) => ipcRenderer.invoke('sim:cleanup-keep', udid, on),
  simCrashDialogsHidden: () => ipcRenderer.invoke('sim:crash-dialogs'),
  simCrashGuard: () => ipcRenderer.invoke('sim:crash-guard'),
  simSetCrashGuard: (on) => ipcRenderer.invoke('sim:crash-guard-set', on),
  simLight: () => ipcRenderer.invoke('sim:light'),
  simSetLight: (on) => ipcRenderer.invoke('sim:light-set', on),
  simSetCrashDialogsHidden: (hide) => ipcRenderer.invoke('sim:crash-dialogs-set', hide),
  chatSetNow: (chatId, text) => ipcRenderer.invoke('chat:setNow', chatId, text),
  chatReorderPinned: (chatIds) => ipcRenderer.invoke('chat:reorder-pinned', chatIds),
  chatArchive: (chatIds, archived) => ipcRenderer.invoke('chat:archive', chatIds, archived),
  chatArchivedList: () => ipcRenderer.invoke('chat:archived-list'),
  onChatArchived: (cb) =>
    subscribe('chat:archived', (p) => cb(p as { chatIds: string[]; archived: boolean })),
  projectArchive: (workspaceId, archived) =>
    ipcRenderer.invoke('project:archive', workspaceId, archived),
  projectArchivedList: () => ipcRenderer.invoke('project:archived-list'),
  onProjectArchived: (cb) =>
    subscribe('project:archived', (p) =>
      cb(p as { workspaceId: string; name: string; archived: boolean })
    ),
  onProjectArchiveRefused: (cb) =>
    subscribe('project:archive-refused', (p) =>
      cb(p as { workspaceId: string; name: string; why: string })
    ),
  chatSetFavorite: (chatId, on) => ipcRenderer.invoke('chat:favorite', chatId, on),
  favoritesSweep: () => ipcRenderer.invoke('favorites:sweep'),
  chatMove: (chatId, toIndex) => ipcRenderer.invoke('chat:move', chatId, toIndex),
  chatSearch: (query, limit) => ipcRenderer.invoke('chat:search', query, limit),
  chatCreate: (workspaceId, cwd, incognito, spaceId) =>
    ipcRenderer.invoke('chat:create', workspaceId, cwd, incognito, spaceId),
  chatSendFirst: (chatId, text) => ipcRenderer.invoke('chat:send-first', chatId, text),
  chatMoveToSpace: (chatId, spaceId) => ipcRenderer.invoke('chat:move-to-space', chatId, spaceId),
  chatMoveToWorkspace: (chatId, toWorkspaceId) =>
    ipcRenderer.invoke('chat:move-to-workspace', chatId, toWorkspaceId),
  desktopChatHome: () => ipcRenderer.invoke('desktop:chat-home'),
  desktopReport: (patch) => ipcRenderer.send('desktop:report', patch),
  desktopGone: () => ipcRenderer.send('desktop:gone'),
  browserTabsReport: (basePaneId, tabs) =>
    ipcRenderer.send('browser:tabs-report', basePaneId, tabs),
  browserTabsSaved: (basePaneId, ids) => ipcRenderer.send('browser:tabs-saved', basePaneId, ids),
  onBrowserTabsCommand: (cb) =>
    subscribe('browser:tabs-command', (c) => cb(c as Parameters<typeof cb>[0])),
  onBrowserViewportCommand: (cb) =>
    subscribe('browser:viewport-command', (c) => cb(c as Parameters<typeof cb>[0])),
  loopCommand: (chatId, text) => ipcRenderer.invoke('loops:command', chatId, text),
  loopStop: (chatId) => ipcRenderer.invoke('loops:stop', chatId),
  loopPause: (chatId, paused) => ipcRenderer.invoke('loops:pause', chatId, paused),
  loopGet: (chatId) => ipcRenderer.invoke('loops:get', chatId),
  onLoopsChanged: (cb) => subscribe('loops:changed', (c) => cb(c as Parameters<typeof cb>[0])),
  onLoopRound: (cb) => subscribe('loops:round', (c) => cb(c as Parameters<typeof cb>[0])),
  loopRoundReply: (nonce, answer) => ipcRenderer.send('loops:round-reply', nonce, answer),
  deskRoot: () => ipcRenderer.invoke('desk:root'),
  deskList: (dir) => ipcRenderer.invoke('desk:list', dir),
  deskNewFolder: (dir, name) => ipcRenderer.invoke('desk:newFolder', dir, name),
  deskLink: (target, dir) => ipcRenderer.invoke('desk:link', target, dir),
  deskMove: (from, toDir) => ipcRenderer.invoke('desk:move', from, toDir),
  deskRename: (path, name) => ipcRenderer.invoke('desk:rename', path, name),
  deskRemove: (path) => ipcRenderer.invoke('desk:remove', path),
  deskReveal: (path) => ipcRenderer.invoke('desk:reveal', path),
  onDesktopCommand: (cb) => subscribe('desktop:command', (c) => cb(c as Parameters<typeof cb>[0])),
  chatDelete: (id, folderStays) => ipcRenderer.invoke('chat:delete', id, folderStays),
  chatUpdate: (id, patch) => ipcRenderer.invoke('chat:update', id, patch),
  registerTranscriptFlusher: (flush) => {
    transcriptFlushers.add(flush)
    return () => {
      transcriptFlushers.delete(flush)
    }
  },
  chatAppendEarly: (chatId, items) => ipcRenderer.send('chat:append-early', chatId, items),
  chatSentLog: (chatId) => ipcRenderer.invoke('chat:sent-log', chatId),
  chatLogAround: (chatId, seq) => ipcRenderer.invoke('chat:log-around', chatId, seq),
  chatLoadSnapshot: (chatId) => ipcRenderer.invoke('chat:load-snapshot', chatId),
  chatLoadFrom: (chatId, from) => ipcRenderer.invoke('chat:load-from', chatId, from),
  chatLoadTail: (chatId) => ipcRenderer.invoke('chat:load-tail', chatId),
  chatPinsChanged: (chatId) => ipcRenderer.send('chat:pins-changed', chatId),
  chatSavePatch: (chatId, patch) => ipcRenderer.invoke('chat:save-patch', chatId, patch),
  chatLoad: (chatId) => ipcRenderer.invoke('chat:load', chatId),
  chatSetModel: (chatId, model) => ipcRenderer.invoke('chat:set-model', chatId, model),
  chatGetModel: (chatId) => ipcRenderer.invoke('chat:get-model', chatId),
  chatGetAutoPick: (chatId) => ipcRenderer.invoke('chat:get-auto-pick', chatId),
  onChatAutoPick: (cb) =>
    subscribe('chat:auto-pick', (p) => cb(p as { chatId: string; pick: AutoPick })),
  chatSave: (chatId, data) => ipcRenderer.send('chat:save', chatId, data),
  chatClear: (chatId) => ipcRenderer.send('chat:clear', chatId),
  draftGet: (chatId) => ipcRenderer.invoke('draft:get', chatId),
  draftSet: (chatId, text) => ipcRenderer.send('draft:set', chatId, text),
  onDraftChanged: (cb) =>
    subscribe('draft:changed', (p) => cb(p as { chatId: string; text: string })),

  historyRecord: (url, title, paneId, visited) =>
    ipcRenderer.send('history:record', url, title, Date.now(), paneId, visited),
  libraryVisits: (query, before) => ipcRenderer.invoke('browser-library:visits', query, before),
  libraryRemoveVisit: (url, at) => ipcRenderer.invoke('browser-library:remove-visit', url, at),
  libraryCount: (range) => ipcRenderer.invoke('browser-library:count', range),
  libraryClear: (range) => ipcRenderer.invoke('browser-library:clear', range),
  libraryBookmarks: () => ipcRenderer.invoke('browser-library:bookmarks'),
  bookmarkSearch: (query) => ipcRenderer.invoke('browser-library:search-bookmarks', query),
  libraryTabsClosed: (tabIds) => ipcRenderer.send('browser-library:tabs-closed', tabIds),
  libraryPrivateTab: (tabId) => ipcRenderer.send('browser-library:private-tab', tabId),
  libraryMayKeep: (paneId) => ipcRenderer.invoke('browser-library:may-keep', paneId),
  bookmarkSave: (b, paneId) => ipcRenderer.invoke('browser-library:save-bookmark', b, paneId),
  bookmarkRemove: (id) => ipcRenderer.invoke('browser-library:remove-bookmark', id),
  bookmarkFolderSave: (name, id) => ipcRenderer.invoke('browser-library:save-folder', name, id),
  bookmarkFolderRemove: (id) => ipcRenderer.invoke('browser-library:remove-folder', id),
  onLibraryChanged: (cb) => subscribe('browser-library:changed', () => cb()),
  onLibraryOpen: (cb) =>
    subscribe('browser-library:open', (p) =>
      cb(p as { what: 'history' | 'bookmarks' | 'add'; paneId: string })
    ),
  getPathForFile: (file) => webUtils.getPathForFile(file),
  agentLists: (open) => ipcRenderer.send('agent:lists', open),
  historySearch: (query) => ipcRenderer.invoke('history:search', query),

  setTheme: (source) => ipcRenderer.send('theme:set', source),
  setAppIcon: (png) => ipcRenderer.invoke('app:set-icon', png),
  storageUsage: () => ipcRenderer.invoke('app:storage-usage'),
  perfUsage: () => ipcRenderer.invoke('perf:usage'),
  perfFolders: () => ipcRenderer.invoke('perf:folders'),
  storageSpace: () => ipcRenderer.invoke('storage:space'),
  storageCompact: () => ipcRenderer.invoke('storage:compact'),
  storageCompactResult: () => ipcRenderer.invoke('storage:compact-result'),
  storageStoreCopies: () => ipcRenderer.invoke('storage:store-copies'),
  clearLogs: () => ipcRenderer.invoke('app:clear-logs'),
  diagnostics: () => ipcRenderer.invoke('app:diagnostics'),
  diskAutoClean: () => ipcRenderer.invoke('disk:auto-clean'),
  setDiskAutoClean: (on) => ipcRenderer.invoke('disk:set-auto-clean', on),
  diskCleanNow: () => ipcRenderer.invoke('disk:clean-now'),
  diskBiggest: () => ipcRenderer.invoke('disk:biggest'),
  diskDeleteCache: (id) => ipcRenderer.invoke('disk:delete-cache', id),
  onDiskBiggest: (cb) => {
    const h = (_e: Electron.IpcRendererEvent, b: { at: number; items: BigItem[] }): void => cb(b)
    ipcRenderer.on('disk:biggest', h)
    return () => ipcRenderer.removeListener('disk:biggest', h)
  },
  cleanupState: () => ipcRenderer.invoke('cleanup:state'),
  cleanupSetMode: (mode) => ipcRenderer.invoke('cleanup:set-mode', mode),
  cleanupAnswer: (a) => ipcRenderer.invoke('cleanup:answer', a),
  onCleanup: (cb) => {
    const h = (_e: Electron.IpcRendererEvent, v: CleanupView): void => cb(v)
    ipcRenderer.on('cleanup:changed', h)
    return () => ipcRenderer.removeListener('cleanup:changed', h)
  },
  onDiskSwept: (cb) => {
    const h = (_e: unknown, note: Parameters<typeof cb>[0]): void => cb(note)
    ipcRenderer.on('disk:swept', h)
    return () => ipcRenderer.removeListener('disk:swept', h)
  },
  onDiskRescueSize: (cb) => {
    const h = (_e: unknown, size: { bytes: number; copies: number; at: number }): void => cb(size)
    ipcRenderer.on('disk:rescue-size', h)
    return () => ipcRenderer.removeListener('disk:rescue-size', h)
  },
  storageByProject: () => ipcRenderer.invoke('app:storage-by-project'),
  clearWorkspaceChats: (workspaceId) =>
    ipcRenderer.invoke('app:clear-workspace-chats', workspaceId),
  projectIcon: (workspaceId, path, force) =>
    ipcRenderer.invoke('project:icon', workspaceId, path, force === true),
  projectIconOffer: (workspaceId) => ipcRenderer.invoke('project:icon-offer', workspaceId),
  projectIconOfferPick: (workspaceId, dataUri) =>
    ipcRenderer.invoke('project:icon-offer-pick', workspaceId, dataUri),
  projectIconOfferSkip: (workspaceId) => ipcRenderer.invoke('project:icon-offer-skip', workspaceId),
  clearBrowserCaches: () => ipcRenderer.invoke('app:clear-browser-caches'),
  onCtxMenu: (cb) =>
    subscribe('ctxmenu:show', (m) =>
      cb(m as { token: number; items: unknown[]; x: number; y: number })
    ),
  pickCtxMenu: (token, id) => ipcRenderer.send('ctxmenu:pick', token, id),
  closeCtxMenu: () => ipcRenderer.send('ctxmenu:close'),
  onMenu: (cb) => {
    const actions = [
      'menu:settings',
      'menu:settings:dot',
      'menu:command-palette',
      'menu:new-project',
      'menu:new-chat',
      'menu:new-group',
      'menu:new-incognito-chat',
      'menu:skills',
      'menu:routines',
      'menu:reload-page',
      'menu:reload-page-hard',
      'menu:toggle-preview',
      'menu:toggle-terminal',
      'menu:toggle-sidebar',
      'menu:browser-first',
      'menu:close-tab',
      'menu:new-chat-here',
      'menu:find',
      'menu:toggle-agents',
      'menu:conductor',
      'menu:agent-full',
      'menu:agent-keep',
      'menu:conductor-prev',
      'menu:conductor-next',
      'menu:conductor-move-up',
      'menu:conductor-move-down',
      'menu:agents-back',
      'menu:agents-forward',
      'menu:question',
      'menu:focus-composer',
      'menu:newest',
      'menu:prompts',
      'menu:browser-history',
      'menu:browser-bookmarks',
      'menu:bookmark-page',
      'menu:stop',
      'menu:shortcuts',
      ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `menu:project-${n}`)
    ]
    const listeners = actions.map((action) => {
      const l = (): void => cb(action.replace('menu:', ''))
      ipcRenderer.on(action, l)
      return [action, l] as const
    })
    return () => listeners.forEach(([action, l]) => ipcRenderer.removeListener(action, l))
  },

  cloudStatus: () => ipcRenderer.invoke('cloud:status'),
  cloudInstallRoutes: (provider) => ipcRenderer.invoke('cloud:install-routes', provider),
  cloudInstall: (provider, kind) => ipcRenderer.invoke('cloud:install', provider, kind),
  cloudSignIn: (provider) => ipcRenderer.invoke('cloud:sign-in', provider),
  cloudSignOut: (provider) => ipcRenderer.invoke('cloud:sign-out', provider),
  cloudChoices: (provider) => ipcRenderer.invoke('cloud:choices', provider),
  cloudSwitch: (provider, id) => ipcRenderer.invoke('cloud:switch', provider, id),
  mailStatus: () => ipcRenderer.invoke('mail:status'),
  mailConnect: () => ipcRenderer.invoke('mail:connect'),
  mailDisconnect: () => ipcRenderer.invoke('mail:disconnect'),
  mailPermissions: () => ipcRenderer.invoke('mail:permissions'),
  envDetect: () => ipcRenderer.invoke('env:detect'),
  claudeModels: () => ipcRenderer.invoke('claude:models'),
  diagnoseOpen: () => ipcRenderer.invoke('diagnose:open'),
  agyModels: () => ipcRenderer.invoke('agy:models'),
  browsersList: () => ipcRenderer.invoke('browsers:list'),
  browsersGet: (scope) => ipcRenderer.invoke('browsers:get', scope),
  browsersSet: (scope, id) => ipcRenderer.invoke('browsers:set', scope, id),
  browsersShow: (paneId) => ipcRenderer.invoke('browsers:show', paneId),
  browsersSites: (id) => ipcRenderer.invoke('browsers:sites', id),
  browsersImport: (id, sites) => ipcRenderer.invoke('browsers:import', id, sites),
  browsersWatch: (paneId) => ipcRenderer.send('browsers:watch', paneId),
  browsersUnwatch: (paneId) => ipcRenderer.send('browsers:unwatch', paneId),
  onBrowsersFrame: (cb) => subscribe('browsers:frame', (f) => cb(f as Parameters<typeof cb>[0])),
  onBrowsersUrl: (cb) => subscribe('browsers:url', (u) => cb(u as Parameters<typeof cb>[0])),
  browsersSignIn: (id, paneId) => ipcRenderer.invoke('browsers:sign-in', id, paneId),
  browsersYours: () => ipcRenderer.invoke('browsers:yours'),
  browsersContinueInYours: (paneId, url) =>
    ipcRenderer.invoke('browsers:continue-in-yours', paneId, url),
  browsersSignInDone: (id, windowId, paneId) => ipcRenderer.invoke('browsers:sign-in-done', id, windowId, paneId),
  resetApp: () => ipcRenderer.invoke('app:reset'),
  accountsList: (recheck) => ipcRenderer.invoke('accounts:list', recheck),
  onAccountsChanged: (cb) => subscribe('accounts:changed', () => cb()),
  accountsRefreshUsage: (force) => ipcRenderer.invoke('accounts:refresh-usage', force),
  accountsAddClaude: (name, token) => ipcRenderer.invoke('accounts:add-claude', name, token),
  accountsAddCodex: (name) => ipcRenderer.invoke('accounts:add-codex', name),
  accountsAddClaudeLogin: (name, replaces) =>
    ipcRenderer.invoke('accounts:add-claude-login', name, replaces),
  accountsReorder: (provider, ids) => ipcRenderer.invoke('accounts:reorder', provider, ids),
  accountsPriority: () => ipcRenderer.invoke('accounts:priority'),
  accountsSetPriority: (ids) => ipcRenderer.invoke('accounts:set-priority', ids),
  connectorsList: (accountId, force) => ipcRenderer.invoke('connectors:list', accountId, force),
  connectorsConnect: (accountId, name) => ipcRenderer.invoke('connectors:connect', accountId, name),
  onConnectorsChanged: (cb) => subscribe('connectors:changed', (id) => cb(id as string)),
  agentMcpReconnect: (chatId, serverName) =>
    ipcRenderer.invoke('agent:mcp-reconnect', chatId, serverName),
  onConnectorsNeedAuth: (cb) =>
    subscribe('connectors:needs-auth', (n) =>
      cb(n as { chatId: string; accountId: string; names: string[] })
    ),
  accountsRemove: (id) => ipcRenderer.invoke('accounts:remove', id),
  accountsSetOrder: (order) => ipcRenderer.invoke('accounts:set-order', order),
  accountsSwitch: (chatId, id) => ipcRenderer.invoke('accounts:switch', chatId, id),
  accountsPick: (chatId, id) => ipcRenderer.invoke('accounts:pick', chatId, id),
  accountsForChat: (provider, chatId) => ipcRenderer.invoke('accounts:for-chat', provider, chatId),
  onAccountsLimit: (cb) => subscribe('accounts:limit', (n) => cb(n as LimitNotice)),
  onAccountsAuth: (cb) => subscribe('accounts:auth', (n) => cb(n as AuthNotice)),
  onAuthWait: (cb) =>
    subscribe('accounts:auth-wait', (n) => cb(n as { chatId: string; wait: AuthWaitView | null })),
  authWaitOf: (chatId) => ipcRenderer.invoke('accounts:auth-wait-of', chatId),
  accountsSignIn: (accountId) => ipcRenderer.invoke('accounts:sign-in', accountId),
  onAccountsResume: (cb) =>
    subscribe('accounts:resume', (n) => cb(n as { chatId: string; text: string })),
  onChatModelChanged: (cb) =>
    subscribe('chat:model-changed', (p) =>
      cb(p as { chatId: string; model: string | null; restart: boolean })
    ),
  onDefaultModelChanged: (cb) => subscribe('model:default-changed', (m) => cb(String(m ?? ''))),
  onAccountsPicked: (cb) =>
    subscribe('accounts:picked', (p) => cb(p as { chatId: string; accountId: string })),
  onAccountsSwitchBack: (cb) =>
    subscribe('accounts:switch-back', (n) => cb(n as Parameters<typeof cb>[0])),
  onScreenshot: (cb) => subscribe('screenshots:new', (s) => cb(s as Parameters<typeof cb>[0])),
  trashScreenshots: (names) => ipcRenderer.invoke('screenshots:trash', names),
  onModelLimit: (cb) => subscribe('accounts:model-limit', (n) => cb(n as Parameters<typeof cb>[0])),
  onBrowserHandsOff: (cb) =>
    subscribe('browser:hands-off', (s) => cb(s as Parameters<typeof cb>[0])),
  onBrowsersSigningIn: (cb) =>
    subscribe('browsers:signing-in', (s) => cb(s as Parameters<typeof cb>[0])),
  onBrowsersChanged: (cb) =>
    subscribe('browsers:changed', (c) => cb(c as Parameters<typeof cb>[0])),
  envVersion: () => ipcRenderer.invoke('env:version'),
  installAgent: (provider, onLine) => {
    const listener = (_e: Electron.IpcRendererEvent, line: string): void => onLine(line)
    ipcRenderer.on('env:install-progress', listener)
    return ipcRenderer
      .invoke('env:install', provider)
      .finally(() => ipcRenderer.removeListener('env:install-progress', listener))
  },
  envPathStatus: () => ipcRenderer.invoke('env:path-status'),
  envAddToPath: () => ipcRenderer.invoke('env:add-to-path'),
  remoteStatus: () => ipcRenderer.invoke('remote:status'),
  setRemoteControl: (on) => ipcRenderer.invoke('remote:set-enabled', on),
  setRemoteShells: (on) => ipcRenderer.invoke('remote:set-shells', on),
  remoteStop: () => ipcRenderer.invoke('remote:stop'),
  onRemoteChanged: (cb) => subscribe('remote:changed', (s) => cb(s as RemoteControlStatus)),
  computerStatus: () => ipcRenderer.invoke('computer:status'),
  setComputerUse: (on) => ipcRenderer.invoke('computer:set-enabled', on),
  onComputerChanged: (cb) => subscribe('computer:changed', () => cb()),
  computerDenyPick: () => ipcRenderer.invoke('computer:deny-pick'),
  computerUndeny: (id) => ipcRenderer.invoke('computer:undeny', id),
  setComputerRing: (on) => ipcRenderer.invoke('computer:set-ring', on),
  setComputerSpeed: (speed) => ipcRenderer.invoke('computer:set-speed', speed),
  setComputerOverlayColor: (color) => ipcRenderer.invoke('computer:set-overlay-color', color),
  setComputerGlance: (on) => ipcRenderer.invoke('computer:set-glance', on),
  setComputerFocused: (on) => ipcRenderer.invoke('computer:set-focused', on),
  setComputerSteps: (on) => ipcRenderer.invoke('computer:set-steps', on),
  setComputerPause: (p) => ipcRenderer.invoke('computer:set-pause', p),
  requestKeyWatch: () => ipcRenderer.invoke('computer:request-keywatch'),
  setComputerAskApps: (on) => ipcRenderer.invoke('computer:set-ask-apps', on),
  computerLog: () => ipcRenderer.invoke('computer:log'),
  computerRulePick: (level) => ipcRenderer.invoke('computer:rule-pick', level),
  computerRule: (app, level) => ipcRenderer.invoke('computer:rule', app, level),
  computerRequest: (which) => ipcRenderer.invoke('computer:request', which),
  computerOpenSettings: (which) => ipcRenderer.invoke('computer:open-settings', which),
  computerStop: () => ipcRenderer.invoke('computer:stop'),
  computerCheck: () => ipcRenderer.invoke('computer:check'),
  onComputerActive: (cb) => subscribe('computer:active', (on) => cb(!!on)),
  onComputerStopped: (cb) => subscribe('computer:stopped', () => cb()),
  dotEnabled: () => ipcRenderer.invoke('dot:enabled'),
  dotAvailable: () => ipcRenderer.invoke('dot:available'),
  setDotEnabled: (on) => ipcRenderer.invoke('dot:set-enabled', on),
  appHotkey: () => ipcRenderer.invoke('app:hotkey'),
  setAppHotkey: (accelerator) => ipcRenderer.invoke('app:set-hotkey', accelerator),
  onAppHotkey: (cb) => subscribe('app:hotkey', (s) => cb(s as { hotkey: string; ok: boolean })),
  sidebarKey: () => ipcRenderer.invoke('app:sidebar-key'),
  setSidebarKey: (accelerator) => ipcRenderer.invoke('app:set-sidebar-key', accelerator),
  onSidebarKey: (cb) => subscribe('app:sidebar-key', (k) => cb(k as string)),
  dotHotkey: () => ipcRenderer.invoke('dot:hotkey'),
  setDotHotkey: (accelerator) => ipcRenderer.invoke('dot:set-hotkey', accelerator),
  onDotHotkey: (cb) => subscribe('dot:hotkey', (s) => cb(s as { hotkey: string; ok: boolean })),
  dotProjects: () => ipcRenderer.invoke('dot:projects'),
  dotAsk: (workspaceId, text, into) => ipcRenderer.invoke('dot:ask', workspaceId, text, into),
  dotStop: (chatId) => ipcRenderer.invoke('dot:stop', chatId),
  dotAnswer: (id, approve) => ipcRenderer.invoke('dot:answer', id, approve),
  dotOpen: (chatId) => ipcRenderer.send('dot:open', chatId),
  dotOpenProject: (workspaceId) => ipcRenderer.send('dot:open-project', workspaceId),
  dotSolid: (solid) => ipcRenderer.send('dot:solid', solid),
  dotFocus: (want) => ipcRenderer.send('dot:focus', want),
  onDotSummon: (cb) => subscribe('dot:summon', () => cb()),
  onDotAway: (cb) => subscribe('dot:away', () => cb()),
  dotAway: () => ipcRenderer.invoke('dot:away'),
  onDotEnabled: (cb) => subscribe('dot:enabled', (v) => cb(!!v)),
  onDotBarShown: (cb) => subscribe('dot:bar-shown', () => cb()),
  onDotBarHidden: (cb) => subscribe('dot:bar-hidden', () => cb()),
  dotBarOpen: () => ipcRenderer.invoke('dot:bar-open'),
  onDotHold: (cb) => subscribe('dot:hold', (d) => cb(!!d)),
  dotState: (f) => ipcRenderer.send('dot:state', f),
  dotSpeak: (answer) => ipcRenderer.invoke('dot:speak', answer),
  dotQuick: (text) => ipcRenderer.invoke('dot:quick', text),
  appleModels: (fresh) => ipcRenderer.invoke('apple:models', !!fresh),
  appleOpenSettings: () => ipcRenderer.send('apple:open-settings'),
  dotPrewarm: () => ipcRenderer.send('dot:prewarm'),
  dotSpeaking: () => ipcRenderer.invoke('dot:speaking'),
  dotSpeakStop: () => ipcRenderer.send('dot:speak-stop'),
  onDotSpeaking: (cb) => subscribe('dot:speaking', (v) => cb(!!v)),
  dotMuted: () => ipcRenderer.invoke('dot:muted'),
  setDotMuted: (muted) => ipcRenderer.invoke('dot:set-muted', muted),
  onDotMuted: (cb) => subscribe('dot:muted', (v) => cb(!!v)),
  onDotStopAll: (cb) => subscribe('dot:stop-all', () => cb()),
  dictateAnywhere: () => ipcRenderer.invoke('dictate-anywhere:get'),
  setDictateAnywhere: (on) => ipcRenderer.invoke('dictate-anywhere:set', on),
  onDictateAnywhere: (cb) =>
    subscribe('dictate-anywhere:cmd', (c) => cb(c as 'start' | 'stop' | 'cancel')),
  dictateAnywhereReply: (m) => ipcRenderer.send('dictate-anywhere:reply', m),
  dotFloat: () => ipcRenderer.invoke('dot:float'),
  setDotFloat: (on) => ipcRenderer.invoke('dot:set-float', on),
  onDotFloat: (cb) => subscribe('dot:float', (v) => cb(!!v)),
  onDotSwitchProject: (cb) => subscribe('dot:switch-project', (id) => cb(String(id))),
  talkHotkey: () => ipcRenderer.invoke('dot:talk-hotkey'),
  setTalkHotkey: (accelerator) => ipcRenderer.invoke('dot:set-talk-hotkey', accelerator),
  onTalkHotkey: (cb) =>
    subscribe('dot:talk-hotkey', (s) => cb(s as { hotkey: string; ok: boolean })),
  onDotTalk: (cb) => subscribe('dot:talk', () => cb()),
  onDotMicOff: (cb) => subscribe('dot:mic-off', () => cb()),
  micAccess: () => ipcRenderer.invoke('mic:access'),
  micOpenSettings: () => ipcRenderer.invoke('mic:open-settings'),
  dictationPrepare: () => ipcRenderer.invoke('dictation:prepare'),
  dictationStart: (id, opts) => ipcRenderer.invoke('dictation:start', id, opts),
  dictationAudio: (id, samples) => ipcRenderer.send('dictation:audio', id, samples),
  dictationEnd: (id) => ipcRenderer.invoke('dictation:end', id),
  dictationCancel: (id) => ipcRenderer.send('dictation:cancel', id),
  dictationCleanup: (input) => ipcRenderer.invoke('dictation:cleanup', input),
  dictationSystemSounds: () => ipcRenderer.invoke('dictation:system-sounds'),
  onDictationPartial: (cb) =>
    subscribe('dictation:partial', (p) => cb(p as { id: number; text: string })),
  onDictationAssets: (cb) => subscribe('dictation:assets', (p) => cb(p as { progress: number })),
  floatPlace: (place) => ipcRenderer.send('float:place', place),
  floatState: (state) => ipcRenderer.send('float:state', state),
  floatTake: (taken) => ipcRenderer.send('float:take', taken),
  floatSize: (size) => ipcRenderer.send('float:size', size),
  floatAction: (action) => ipcRenderer.send('float:action', action),
  floatHello: () => ipcRenderer.send('float:hello'),
  onFloatState: (cb) => subscribe('float:state', (p) => cb(p as FloatState)),
  onFloatCommand: (cb) => subscribe('float:command', (p) => cb(p as FloatCommand)),
  onFloatAction: (cb) => subscribe('float:action', (p) => cb(p as FloatAction)),
  onMenuFloatCommand: (cb) => subscribe('menu:float-command', (p) => cb(p as FloatCommand)),
  onSavedPromptsChanged: (cb) =>
    subscribe('saved-prompts:changed', (p) => cb(p as { chatId: string; json: string | null })),
  promptLibraryList: () => ipcRenderer.invoke('prompt-library:list'),
  promptLibrarySave: (input) => ipcRenderer.invoke('prompt-library:save', input),
  promptLibraryRemove: (ids) => ipcRenderer.invoke('prompt-library:remove', ids),
  promptLibraryRestore: (prompts) => ipcRenderer.invoke('prompt-library:restore', prompts),
  promptLibraryExamples: () => ipcRenderer.invoke('prompt-library:examples'),
  promptLibraryUsed: (id) => ipcRenderer.send('prompt-library:used', id),
  onPromptLibraryChanged: (cb) =>
    subscribe('prompt-library:changed', (list) => cb(list as LibraryPrompt[])),
  onDotEvent: (cb) =>
    subscribe('dot:event', (p) => cb(p as { chatId: string; data: Record<string, unknown> })),
  onDotDelta: (cb) => subscribe('dot:delta', (p) => cb(p as { chatId: string; text: string })),
  onAppGoBack: (cb) => subscribe('app:go-back', () => cb()),
  onAppOpenView: (cb) =>
    subscribe('app:open-view', (p) => cb(p as { view: AppView; section?: string })),
  onAppSetTheme: (cb) =>
    subscribe('app:set-theme', (p) => cb(p as { theme: 'light' | 'dark' | 'system' })),
  onAppSetAccent: (cb) => subscribe('app:set-accent', (p) => cb(p as { accent: string })),
  onAppSetPref: (cb) => subscribe('app:set-pref', (p) => cb(p as { key: string; value: string })),
  onAppSplit: (cb) =>
    subscribe('app:split', (p) => cb(p as { workspaceId: string; chatId: string })),
  pendingOpen: () => ipcRenderer.invoke('app:pending-open'),
  openDelivered: () => ipcRenderer.send('app:open-delivered'),
  onDotOpenChat: (cb) =>
    subscribe('dot:open-chat', (p) => cb(p as { workspaceId: string; chatId: string })),
  lidAwake: () => ipcRenderer.invoke('power:lid-awake'),
  hasLid: () => ipcRenderer.invoke('power:has-lid'),
  batteryFloor: () => ipcRenderer.invoke('power:battery-floor'),
  todayCards: () => ipcRenderer.invoke('today:cards'),
  todayChatRefs: (keys) => ipcRenderer.invoke('today:chat-refs', keys),
  todayAsk: (text) => ipcRenderer.invoke('today:ask', text),
  todayHand: (cardId) => ipcRenderer.invoke('today:hand', cardId),
  chatDuplicate: (chatId) => ipcRenderer.invoke('chat:duplicate', chatId),
  cliStatusAll: () => ipcRenderer.invoke('cli:status-all'),
  cliUpdateAllNow: () => ipcRenderer.invoke('cli:update-all-now'),
  setBatteryFloor: (floor) => ipcRenderer.invoke('power:set-battery-floor', floor),
  setLidAwake: (on) => ipcRenderer.invoke('power:set-lid-awake', on),
  signInAgent: (provider) => ipcRenderer.invoke('env:sign-in', provider),
  cancelAgentSignIn: () => ipcRenderer.send('env:cancel-sign-in'),
  browserFocusShell: () => ipcRenderer.send('browser:focus-shell'),
  filesList: (root) => ipcRenderer.invoke('files:list', root),
  filesComplete: (prefix) => ipcRenderer.invoke('files:complete', prefix),
  filesThumb: (path) => ipcRenderer.invoke('files:thumb', path),
  filesOpenExternal: (path) => ipcRenderer.invoke('files:openExternal', path),
  fileRead: (path) => ipcRenderer.invoke('files:read', path),
  fileThumbnail: (path, opts) => ipcRenderer.invoke('files:thumbnail', path, opts),
  fileLook: (path, base) => ipcRenderer.invoke('files:thumbnail', path, { base, look: true }),
  imageSave: (req) => ipcRenderer.invoke('image:save', req),
  imageReveal: (path) => ipcRenderer.send('image:reveal', path),
  fileReadPdf: (path, base) => ipcRenderer.invoke('files:readPdf', path, base),
  filePdfInfo: (path, base) => ipcRenderer.invoke('files:pdfInfo', path, base),
  fileWrite: (path, content) => ipcRenderer.invoke('files:write', path, content),
  gitBranch: (cwd) => ipcRenderer.invoke('git:branch', cwd),
  gitAheadBehind: (cwd) => ipcRenderer.invoke('git:aheadBehind', cwd),
  gitSubrepos: (root) => ipcRenderer.invoke('git:subrepos', root),

  routinesList: (workspaceId) => ipcRenderer.invoke('routines:list', workspaceId),
  routinesCreate: (workspaceId, workspacePath, prompt, intervalMinutes) =>
    ipcRenderer.invoke('routines:create', workspaceId, workspacePath, prompt, intervalMinutes),
  routinesSetEnabled: (id, enabled) => ipcRenderer.invoke('routines:setEnabled', id, enabled),
  routinesDelete: (id) => ipcRenderer.invoke('routines:delete', id),
  routinesRunNow: (id) => ipcRenderer.send('routines:runNow', id),
  contactsList: (ws) => ipcRenderer.invoke('contacts:list', ws),
  contactsAdd: (ws, input) => ipcRenderer.invoke('contacts:add', ws, input),
  contactsUpdate: (id, input, note) => ipcRenderer.invoke('contacts:update', id, input, note),
  contactsDelete: (id) => ipcRenderer.invoke('contacts:delete', id),
  contactsDue: (today) => ipcRenderer.invoke('contacts:due', today),
  contactsFields: (ws) => ipcRenderer.invoke('contacts:fields', ws),
  contactsRemoveField: (ws, key) => ipcRenderer.invoke('contacts:remove-field', ws, key),
  onContactsChanged: (cb) => subscribe('contacts:changed', (p) => cb(p as { workspaceId: string })),
  buildsGet: (ws) => ipcRenderer.invoke('builds:get', ws),
  appleChooseKey: () => ipcRenderer.invoke('apple:choose'),
  appleTakeKey: (path) => ipcRenderer.invoke('apple:take', path),
  appleLetGo: () => ipcRenderer.invoke('apple:let-go'),
  appleConnect: (input) => ipcRenderer.invoke('apple:connect', input),
  appleOffers: (ws) => ipcRenderer.invoke('apple:offers', ws),
  appleShare: (ws, id) => ipcRenderer.invoke('apple:share', ws, id),
  appleDisconnect: (ws) => ipcRenderer.invoke('apple:disconnect', ws),
  onBuildsChanged: (cb) => subscribe('builds:changed', (p) => cb(p as { workspaceId: string })),
  conductorGet: (ws) => ipcRenderer.invoke('conductor:get', ws),
  conductorDecisions: (ws) => ipcRenderer.invoke('conductor:decisions', ws),
  conductorRules: (ws) => ipcRenderer.invoke('conductor:rules', ws),
  conductorRuleAction: (a) => ipcRenderer.invoke('conductor:rule-action', a),
  conductorSelfAnswerGet: (ws) => ipcRenderer.invoke('conductor:self-answer-get', ws),
  conductorLeanNotesGet: () => ipcRenderer.invoke('conductor:lean-notes-get'),
  conductorLeanNotesSet: (on) => ipcRenderer.invoke('conductor:lean-notes-set', on),
  conductorAutoAllowGet: (ws) => ipcRenderer.invoke('conductor:auto-allow-get', ws),
  conductorAutoAllowSet: (ws, on, keep) =>
    ipcRenderer.invoke('conductor:auto-allow-set', ws, on, keep),
  onConductorAutoAllow: (cb) =>
    subscribe('conductor:auto-allow-changed', (p) =>
      cb(p as { workspaceId: string; on: boolean; keep: boolean })
    ),
  conductorSelfAnswerSet: (ws, on) => ipcRenderer.invoke('conductor:self-answer-set', ws, on),
  onConductorRulesChanged: (cb) =>
    subscribe('conductor:rules-changed', (p) => cb(p as { scope: string })),
  governorLoad: () => ipcRenderer.invoke('governor:load'),
  governorSettings: () => ipcRenderer.invoke('governor:settings'),
  governorSet: (v) => ipcRenderer.invoke('governor:set', v),
  governorSkip: (chatId) => ipcRenderer.invoke('governor:skip', chatId),
  conductorPullMain: (ws) => ipcRenderer.invoke('conductor:pull-main', ws),
  conductorStartHeld: (chatId) => ipcRenderer.invoke('conductor:start-held', chatId),
  conductorMainId: (ws) => ipcRenderer.invoke('conductor:main-id', ws),
  conductorOverview: () => ipcRenderer.invoke('conductor:overview'),
  conductorDirectory: () => ipcRenderer.invoke('conductor:directory'),
  conductorReorder: (ids) => ipcRenderer.invoke('conductor:reorder', ids),
  conductorPeek: (chatId) => ipcRenderer.invoke('conductor:peek', chatId),
  conductorSend: (chatId, text, images, paths) =>
    ipcRenderer.invoke('conductor:send', chatId, text, images ?? [], paths ?? []),
  asksViews: (reqs) => ipcRenderer.invoke('asks:views', reqs),
  asksAnswer: (req, answer, opts) => ipcRenderer.invoke('asks:answer', req, answer, opts),
  onAsksChanged: (cb) => subscribe('asks:changed', (p) => cb(p as { chatIds: string[] })),
  conductorSetAccount: (chatId, target) =>
    ipcRenderer.invoke('conductor:set-account', chatId, target),
  conductorAnswer: (ws, requestId, approve, trustRest) =>
    ipcRenderer.invoke('conductor:answer', ws, requestId, approve, trustRest === true),
  conductorEnable: (ws, adopt) => ipcRenderer.invoke('conductor:enable', ws, adopt),
  conductorRemovePreview: (ws) => ipcRenderer.invoke('conductor:remove-preview', ws),
  conductorRemove: (ws) => ipcRenderer.invoke('conductor:remove', ws),
  conductorRestore: (ws) => ipcRenderer.invoke('conductor:restore', ws),
  conductorFormerMains: (ws) => ipcRenderer.invoke('conductor:former-mains', ws),
  conductorCardMenu: (ws, where, at) =>
    ipcRenderer.send('conductor:card-menu', ws, where ?? 'sidebar', at ?? null),
  conductorSetRouting: (ws, mode) => ipcRenderer.invoke('conductor:set-routing', ws, mode),
  conductorConnect: (ws, chatId) => ipcRenderer.invoke('conductor:connect', ws, chatId),
  conductorClose: (ws, chatId) => ipcRenderer.invoke('conductor:close', ws, chatId),
  conductorAskReport: (ws, chatId) => ipcRenderer.invoke('conductor:ask-report', ws, chatId),
  conductorSetKeepGoing: (ws, chatId, on) =>
    ipcRenderer.invoke('conductor:set-keepgoing', ws, chatId, on),
  untilDoneGet: (chatId) => ipcRenderer.invoke('until-done:get', chatId),
  untilDoneSet: (chatId, on, carriedOver) =>
    ipcRenderer.invoke('until-done:set', chatId, on, carriedOver),
  onUntilDoneChanged: (cb) =>
    subscribe('until-done:changed', (p) => cb(p as { chatId: string; state: UntilDoneState })),
  conductorSetKeepUntilDone: (ws, chatId, on) =>
    ipcRenderer.invoke('conductor:set-keep-until-done', ws, chatId, on),
  conductorReopen: (ws, chatId) => ipcRenderer.invoke('conductor:reopen', ws, chatId),
  conductorMark: (ws, chatId, state, note) =>
    ipcRenderer.invoke('conductor:mark', ws, chatId, state, note),
  conductorGroup: (ws, action) => ipcRenderer.invoke('conductor:group', ws, action),
  conductorDetails: (chatId) => ipcRenderer.invoke('conductor:details', chatId),
  conductorSeen: (chatId) => ipcRenderer.send('conductor:seen', chatId),
  conductorCleanupView: (ws) => ipcRenderer.invoke('conductor:cleanup-view', ws),
  conductorCleanupSetDays: (d) => ipcRenderer.invoke('conductor:cleanup-set-days', d),
  conductorCleanupPreview: (d) => ipcRenderer.invoke('conductor:cleanup-preview', d),
  conductorCleanupRun: (d, only) => ipcRenderer.invoke('conductor:cleanup-run', d, only),
  conductorCleanupFirst: (c) => ipcRenderer.invoke('conductor:cleanup-first', c),
  conductorCleanupTold: (ids) => ipcRenderer.invoke('conductor:cleanup-told', ids),
  conductorCleanupKeep: (id) => ipcRenderer.invoke('conductor:cleanup-keep', id),
  conductorCleanupDiscard: (id) => ipcRenderer.invoke('conductor:cleanup-discard', id),
  conductorFolders: () => ipcRenderer.invoke('conductor:folders'),
  conductorFoldersSet: (c) => ipcRenderer.invoke('conductor:folders-set', c),
  conductorFoldersPreview: () => ipcRenderer.invoke('conductor:folders-preview'),
  conductorFoldersRun: (only) => ipcRenderer.invoke('conductor:folders-run', only),
  conductorBulkStart: (ws, filter) => ipcRenderer.invoke('conductor:bulk-start', ws, filter),
  conductorBulkAnswer: (id, ticked) => ipcRenderer.invoke('conductor:bulk-answer', id, ticked),
  conductorBulkUndo: (id) => ipcRenderer.invoke('conductor:bulk-undo', id),
  conductorTriageStart: (id) => ipcRenderer.invoke('conductor:triage-start', id),
  onConductorTriage: (cb) => subscribe('conductor:triage-event', (p) => cb(p as TriageEvent)),
  conductorDeleteOne: (ws, chatId, choice) =>
    ipcRenderer.invoke('conductor:delete-one', ws, chatId, choice),
  onConductorBulkAsk: (cb) => subscribe('conductor:bulk-ask', (p) => cb(p as BulkAsk)),
  onConductorBulkEvent: (cb) =>
    subscribe('conductor:bulk-event', (p) => cb(p as BulkEvent | BulkSettled)),
  onConductorChanged: (cb) =>
    subscribe('conductor:changed', (p) => cb(p as { workspaceId: string })),
  onConductorCue: (cb) =>
    subscribe('conductor:cue', (p) =>
      cb(p as { workspaceId: string; chatId: string; kind: 'send' | 'spawn' })
    ),
  routinesRuns: (routineId) => ipcRenderer.invoke('routines:runs', routineId),
  routinesUpdate: (id, patch) => ipcRenderer.invoke('routines:update', id, patch),
  onRoutinesChanged: (cb) => subscribe('routines:changed', () => cb()),

  skillsList: (projectPath, provider) => ipcRenderer.invoke('skills:list', projectPath, provider),
  skillsInstallStarters: (provider) => ipcRenderer.invoke('skills:installStarters', provider),
  skillsAddPrepare: (source, provider, projectPath) =>
    ipcRenderer.invoke('skills:addPrepare', source, provider, projectPath),
  skillsAddInstall: (token, where, onConflict) =>
    ipcRenderer.invoke('skills:addInstall', token, where, onConflict),
  skillsAddCancel: (token) => ipcRenderer.invoke('skills:addCancel', token),
  skillsRemove: (skill, provider, projectPath) =>
    ipcRenderer.invoke('skills:remove', skill, provider, projectPath),

  agentStart: (opts) => ipcRenderer.invoke('agent:start', opts),
  agentStepStuck: (id, stepSince) => ipcRenderer.invoke('agent:step-stuck', id, stepSince),
  agentStopStep: (id, stepSince) => ipcRenderer.invoke('agent:stop-step', id, stepSince),
  agentSuggestTitle: (cwd, excerpt, provider, chatId) =>
    ipcRenderer.invoke('agent:suggestTitle', cwd, excerpt, provider, chatId),
  agentSend: (id, text, images, replyTo, standalone, silent, msgId, about) =>
    ipcRenderer.send('agent:send', id, text, images, replyTo, standalone, silent, msgId, about),
  onChatStopped: (cb) => subscribe('chat:stopped', (n) => cb(n as Parameters<typeof cb>[0])),
  chatImage: (messageId, index) => ipcRenderer.invoke('chat:image', messageId, index),
  agentInterrupt: (id) => ipcRenderer.send('agent:interrupt', id),
  agentStop: (id, why) => ipcRenderer.send('agent:stop', id, why),
  agentRelease: (id, why) => ipcRenderer.send('agent:release', id, why),
  agentOnScreen: (chatId, shown) => ipcRenderer.send('agent:on-screen', chatId, shown),
  onAgentEvent: (id, cb) =>
    subscribe(`agent:event:${id}`, (event) => cb(event as Record<string, unknown>)),
  onAgentUser: (id, cb) =>
    subscribe(`agent:user:${id}`, (m) =>
      cb(
        m as {
          id: string
          text: string
          from: string
          imageCount: number
          source?: 'superagent'
          via?: 'conductor' | 'agent'
        }
      )
    ),
  onAgentStderr: (id, cb) => subscribe(`agent:stderr:${id}`, (chunk) => cb(chunk as string)),
  onAgentExit: (id, cb) => subscribe(`agent:exit:${id}`, (code) => cb(code as number)),
  onAgentResumeLost: (id, cb) => subscribe(`agent:resume-lost:${id}`, () => cb()),
  agentDied: (id) => ipcRenderer.invoke('agent:died', id),
  agentResumeLostCheck: (id) => ipcRenderer.invoke('agent:resume-lost-check', id),

  onHookEvent: (cb) => subscribe('hook:event', (ev) => cb(ev as HookEvent)),

  companionState: () => ipcRenderer.invoke('companion:state'),
  onCompanionState: (cb) => subscribe('companion:state', (s) => cb(s as CompanionState)),
  companionPairStart: () => ipcRenderer.invoke('companion:pair-start'),
  companionPairCancel: () => ipcRenderer.send('companion:pair-cancel'),
  companionPairDecide: (accepted) => ipcRenderer.send('companion:pair-decide', accepted),
  companionRevoke: (id) => ipcRenderer.send('companion:revoke', id),
  companionSetRelay: (url) => ipcRenderer.send('companion:set-relay', url),
  companionReconnect: () => ipcRenderer.send('companion:reconnect'),
  companionPlusCheckout: () => ipcRenderer.invoke('companion:plus-checkout'),
  companionTestPush: (id) => ipcRenderer.invoke('companion:test-push', id),
  companionSetKeepAwake: (always) => ipcRenderer.send('companion:set-keep-awake', always),
  companionSetDirect: (on) => ipcRenderer.send('companion:set-direct', on),
  onGuardrailAsk: (cb) => subscribe('guardrail:ask', (a) => cb(a as GuardrailAsk)),
  guardrailPending: () => ipcRenderer.invoke('guardrail:pending'),
  onGuardrailResolved: (cb) =>
    subscribe('guardrail:resolved', (r) => cb((r as { requestId: string }).requestId, r as GuardrailEnd)),
  guardrailResolve: (requestId, approve, trustRest) =>
    ipcRenderer.send('guardrail:resolve', requestId, approve, trustRest),
  keyUseAnswer: (requestId, shown, yes, always) =>
    ipcRenderer.invoke('keys:use-answer', requestId, shown, yes, always),
  onFocusWorkspace: (cb) => subscribe('hook:focus-workspace', (id) => cb(id as string)),
  appVersion: () => ipcRenderer.invoke('app:version'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateGetBeta: () => ipcRenderer.invoke('update:get-beta'),
  updateSetBeta: (on) => ipcRenderer.invoke('update:set-beta', on),
  hooksStatus: () => ipcRenderer.invoke('hooks:status'),
  hooksInstall: () => ipcRenderer.invoke('hooks:install'),
  hooksUninstall: () => ipcRenderer.invoke('hooks:uninstall')
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('cove', cove)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = electronAPI
  // @ts-ignore (define in dts)
  window.cove = cove
}

ipcRenderer.on('transcripts:flush', () => {
  void Promise.all([...transcriptFlushers].map((flush) => flush()))
    .then(() => ipcRenderer.send('transcripts:flushed'))
    .catch((error) => ipcRenderer.send('transcripts:flushed', error.message))
})
ipcRenderer.send('transcripts:ready')
