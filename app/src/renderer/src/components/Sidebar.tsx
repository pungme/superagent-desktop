import './sidebar-top.css'
import { cmdKey, ctrlKey } from '../lib/platform'
import { visiblePoll } from '../lib/sight'
import { useSidebarKey } from '../lib/sidebar-key'
import { progressHover, type ProgressLine } from '../../../shared/agent-progress'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { GhostGlyph } from './GhostGlyph'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'
import { AgentIcon } from './AgentIcon'
import { isAgentTopic, titleWithoutKey, type AgentTopic } from '../../../shared/conductor'
import {
  leadLine,
  overviewText,
  stripFit,
  stripKind,
  stripStateWord,
  type OverviewAgent,
  type OverviewLead
} from '../../../shared/conductor-overview'
import './agent-state.css'
import './conductor-card-menu.css'
import { branchLabel, cleanUpQuestion, otherBranchesLabel } from '../../../shared/other-branches'
import { createPortal } from 'react-dom'
import {
  DndContext,
  DragEndEvent,
  DragStartEvent,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  useDraggable,
  useDroppable,
  useDndContext,
  type Modifier
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  useStore,
  normalizeCwd,
  movedSinceSeen,
  chatIsUnread,
  isChatHomeWorkspace,
  WorkspaceStatus,
  removeBranchFolder
} from '../state'
import type { Workspace, Routine, Chat } from '../../../preload'
import { chatPending, isFolderRoot } from '../lib/folder-root'
import { when } from '../lib/relative-time'
import { warmConductor } from '../lib/prewarm'
import { openConductor } from '../lib/open-conductor'
import {
  addFolderProject,
  askStartConductor,
  conductorHintOpen,
  dismissConductorHint,
  folderProjects,
  CONDUCTOR_HEADLINE
} from '../lib/start-surface'
import { applyOrder } from '../../../shared/conductor-order'
import { FAV_SHOWN } from '../../../shared/favorites'
import { favoriteChats, DESK_WORKSPACE } from '../lib/favorites-list'
import { listed } from '../lib/archived'
import { ArchiveGlyph } from './ArchiveGlyph'
import './archived.css'
import { revealWorkspace } from '../lib/reveal-workspace'
import { useConductorReorder } from './conductor-reorder'
import '../assets/conductor-reorder.css'
import '../assets/favorites.css'
import { AppsRow } from './AppsRow'
import { useUserApps } from '../lib/user-apps'
import { KindIcon, ProjectIcon, ProjectTile } from './ProjectIcon'
import { useProjectIcon } from '../hooks/useProjectIcon'
import { UsageFooter } from './UsageFooter'
import { SplitsSection } from './SplitsSection'
import { cancelChatDrag, finishChatDrag, folderChat, moveChatDrag } from '../lib/split-drag'
import type { SplitTile } from '../lib/split'
import { idleForThrottled } from '../lib/idle-for'
import { saveFavicon, savedFavicon } from '../lib/favicon'

const STATUS_LABEL: Record<WorkspaceStatus, string> = {
  idle: 'Idle',
  working: 'Working…',
  'needs-you': 'Needs you'
}

// Shown when a project has no claude process — never opened this session, or
// reaped after sitting idle. The next message starts/resumes it.
const DORMANT_LABEL = 'No live session — your next message starts one'

/**
 * What the pane is showing, as a badge.
 *
 * It is a browser either way, but "a globe" answers a question nobody asked —
 * the useful thing is what you left open. A PDF and a picture are worth
 * distinguishing; anything else is a page, and a globe says that best.
 */
/** A chat's name in a list. A Conductor session carries its tracker key in its title when it has one. */
function sessionLabel(c: { title: string | null }): string {
  return c.title || 'New chat'
}

function pageBadge(url: string): { icon: React.JSX.Element; title: string } {
  const path = url.split(/[?#]/)[0].toLowerCase()
  const name = decodeURIComponent(path.split('/').pop() || '')
  const ext = name.slice(name.lastIndexOf('.') + 1)
  const svg = (children: React.ReactNode): React.JSX.Element => (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7">
      {children}
    </svg>
  )
  if (ext === 'pdf') {
    return {
      title: `PDF open in this project${name ? ` — ${name}` : ''}`,
      icon: svg(
        <>
          <path d="M4 1.8h5l3 3v9.4H4z" />
          <path d="M9 1.9V5h3" />
        </>
      )
    }
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'heic'].includes(ext)) {
    return {
      title: `Image open in this project${name ? ` — ${name}` : ''}`,
      icon: svg(
        <>
          <rect x="2" y="3.2" width="12" height="9.6" rx="1.4" />
          <path d="M2.6 11l3.2-3.2 2.4 2.4 2-2 3.2 3.2" />
        </>
      )
    }
  }
  return {
    title: 'A page is open in this project',
    icon: svg(
      <>
        <circle cx="8" cy="8" r="6" />
        <path d="M2 8h12M8 2c3 3.2 3 8.8 0 12M8 2C5 5.2 5 10.8 8 14" />
      </>
    )
  }
}

// Stable empty routine list so the selector doesn't return a fresh array each render.
const EMPTY_ROUTINES: Routine[] = []
const EMPTY_CHATS: Chat[] = []
const EMPTY_PORTS: number[] = []

function StatusDot({
  status,
  live,
  browsing
}: {
  status: WorkspaceStatus
  live?: boolean
  browsing?: boolean
}): React.JSX.Element {
  // Driving the browser is work too — and on a plain tab there is no turn to
  // report, so without this the row sits at "idle" while the agent clicks
  // around in it.
  if (browsing) {
    return <span className="status-spinner" title="Claude is using this page" />
  }
  // A spinner while it works: a pulsing dot reads as a state, but the agent
  // running is an activity, and spinning says "still going" at a glance.
  if (status === 'working') {
    return <span className="status-spinner" title={STATUS_LABEL[status]} />
  }
  // Full dot while the agent is up; half a dot for half a session.
  if (status === 'idle' && !live) {
    return <span className="status-dot status-dormant" title={DORMANT_LABEL} />
  }
  return <span className={`status-dot status-${status}`} title={STATUS_LABEL[status]} />
}

// Crisp monochrome line icons (currentColor) — cleaner than emoji for project kind.
/** Bare hostname (no www.) for labeling a browser project by the site it's on. */
function hostOfUrl(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** A simulator is attached to the project — shown at the row's right. */
function PhoneIcon({ size = 14 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.2}
      strokeLinejoin="round"
    >
      <rect x="4.6" y="1.6" width="6.8" height="12.8" rx="1.6" />
      <path d="M7 12.7h2" strokeLinecap="round" />
    </svg>
  )
}

/**
 * A sidebar row that opens a session: a pin, a chat, a project, a branch. Only
 * a branch that HAS a conversation: stepping onto one without would make one.
 */
const SESSION_ROW =
  '.activity-row, .sidebar-chat-row, .sidebar-item, .chat-tree-row, .sidebar-branch[data-chat-id]'
/** …and the one that is open now. */
const SESSION_ROW_OPEN =
  '.activity-row.on, .sidebar-item.active, .chat-tree-row.selected, .sidebar-branch.on'

// A properly-sized disclosure chevron (points down; rotate -90° when collapsed).
function Chevron({ size = 13 }: { size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </svg>
  )
}

function cadenceLabel(ms: number): string {
  const min = Math.round(ms / 60000)
  if (min < 60) return `${min}m`
  const h = Math.round(min / 60)
  return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`
}

// While a routine runs, the current activity (its latest streamed step) so you
// can see what it's doing live from the sidebar.
function currentActivity(routine: Routine): string | null {
  if (routine.lastRunStatus !== 'running') return null
  try {
    const steps = JSON.parse(routine.lastRunTranscript || '[]') as Array<{
      kind: string
      name?: string
      text?: string
    }>
    const last = steps[steps.length - 1]
    if (!last) return 'starting…'
    if (last.kind === 'tool') return (last.name ?? 'working').replace(/^browser_/, '') + '…'
    if (last.text) return last.text.slice(0, 40)
    return 'working…'
  } catch {
    return 'running…'
  }
}

/**
 * The routines a conversation set up, under that conversation: a monitor its
 * agent started belongs to the chat that asked for it, not loose under the
 * project where nothing said where it came from.
 */
function ChatRoutines({
  chatId,
  workspaceId
}: {
  chatId: string | undefined
  workspaceId: string
}): React.JSX.Element | null {
  const routines = useStore((s) => s.routines[workspaceId] ?? EMPTY_ROUTINES)
  const mine = chatId ? routines.filter((r) => r.chatId === chatId) : EMPTY_ROUTINES
  if (!mine.length) return null
  return (
    <div className="routine-tree chat-routines">
      {mine.map((r) => (
        <RoutineRow key={r.id} routine={r} />
      ))}
    </div>
  )
}

/** A routine shown nested under its project in the sidebar tree. */
function RoutineRow({ routine }: { routine: Routine }): React.JSX.Element {
  const openRoutineRun = useStore((s) => s.openRoutineRun)
  const status = routine.lastRunStatus
  const activity = currentActivity(routine)
  const dotTitle =
    status === 'running'
      ? 'Running now…'
      : status === 'error'
        ? 'Last run failed'
        : status === 'skipped'
          ? 'Last run skipped: all accounts out'
          : status === 'ok'
            ? 'Last run ok'
            : 'Not run yet'
  return (
    <div
      className={`routine-tree-row ${routine.enabled ? '' : 'disabled'}`}
      title={routine.prompt}
      // Open the run transcript — what the routine actually thought/did last run.
      onClick={() => openRoutineRun(routine.id)}
    >
      <span className={`routine-tree-dot routine-dot-${status ?? 'none'}`} title={dotTitle} />
      <span className="routine-tree-cadence">{cadenceLabel(routine.intervalMs)}</span>
      {activity ? (
        <span className="routine-tree-prompt routine-tree-activity">{activity}</span>
      ) : (
        <span className="routine-tree-prompt">{routine.prompt}</span>
      )}
      <button
        className="routine-tree-run"
        title="Run now"
        data-agent-off={routine.appId ? '' : undefined}
        onClick={(e) => {
          e.stopPropagation()
          window.cove.routinesRunNow(routine.id)
          openRoutineRun(routine.id) // open the viewer so the run is visible live
        }}
      >
        ▶
      </button>
      {/* Deleting was only in Computer → Routines, where nobody looked for it. */}
      <button
        className="routine-tree-run chat-tree-remove"
        title="Delete this routine"
        onClick={(e) => {
          e.stopPropagation()
          if (!window.confirm(`Delete this routine?\n\n${routine.prompt.slice(0, 140)}`)) return
          void window.cove
            .routinesDelete(routine.id)
            .then(() => useStore.getState().refreshRoutines())
        }}
      >
        ×
      </button>
    </div>
  )
}

/** "just now" / "25m ago" / "yesterday" / "3d ago" — `when`, as a line of its own. */
function lastUsed(at?: number): string {
  const w = when(at)
  return !w ? '' : w === 'now' ? 'just now' : w === 'yesterday' ? w : `${w} ago`
}

/** One conversation under a project. Double-click the title to rename it. */
/**
 * One place to work: the branch on the left, the conversation happening in it
 * on the right. Double-click renames that conversation (and its branch follows),
 * right-click gives the chat's menu — or the branch's, when no chat has been
 * started in it yet. Rebuilding this as a plain button twice cost the rename
 * both times; it lives here so it cannot be dropped again.
 */
function BranchRow({
  branch,
  chat,
  workspaceId,
  nested,
  active,
  onOpen,
  onMenu,
  onRemove,
  orphanHint,
  note
}: {
  branch: string
  chat: Chat | undefined
  workspaceId: string
  nested: boolean
  active: boolean
  onOpen: () => void
  onMenu: () => void
  /** Delete this conversation. Asks about unkept work first — see removeChat. */
  onRemove?: () => void
  /** What a row with no conversation is, when it is not a stray git worktree. */
  orphanHint?: string
  /** Said after a chatless branch's name: "merged". */
  note?: string
}): React.JSX.Element {
  const renameChat = useStore((s) => s.renameChat)
  const running = useStore((st) => Boolean(chat && st.busy[chat.id]?.generating))
  // Either the flag set when a turn finished under your nose, or the durable
  // one: it has moved since you last had it open. The first covers the project
  // you are in; the second covers everything else, and both survive nothing
  // being mounted.
  const unread =
    useStore((st) => Boolean(chat && st.unread[chat.id])) || Boolean(chat && movedSinceSeen(chat))
  const label = chat?.title ?? (chat ? 'New chat' : '')
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(label)
  return (
    <>
      <div
        className={`sidebar-branch${nested ? ' nested' : ''}${active ? ' on' : ''}`}
        data-chat-id={chat?.id}
        data-split-chat={chat?.id}
        data-split-ws={chat ? workspaceId : undefined}
        onClick={onOpen}
        onContextMenu={(e) => {
          e.preventDefault()
          onMenu()
        }}
        onDoubleClick={() => {
          if (!chat) return
          setDraft(label)
          setEditing(true)
        }}
        title={
          chat
            ? branch
            : `${branch} — ${orphanHint ?? 'a branch with no conversation (a git worktree made outside Superagent)'}. Click to start one; right-click to merge or delete.`
        }
      >
        {/* The conversation is what you look for, so it reads first; the branch it
          runs in sits down the right. A row with no chat yet has nothing to put
          on the left, so the branch takes that place instead of leaving a gap. */}
        {!chat && <span className="sidebar-branch-glyph">⎇</span>}
        {!chat && <span className="sidebar-branch-name">{branch}</span>}
        {!chat && note && <span className="sidebar-branch-note">{note}</span>}
        {editing && chat ? (
          <input
            className="sidebar-item-rename chat-tree-rename"
            value={draft}
            autoFocus
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              const n = draft.trim()
              if (n && n !== label) renameChat(workspaceId, chat.id, n)
              setEditing(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                setDraft(label)
                setEditing(false)
              }
            }}
          />
        ) : (
          chat && (
            <span className="sidebar-branch-title">
              {/* The conversation's name, and the branch it runs in beneath it —
                each with the whole width of the row, so neither is cut short
                to make room for the other. The spinner or unread dot closes
                the name's line: in front of it, that one row's name started
                further right than every other. */}
              <span className="sidebar-branch-text">
                <span className="chat-tree-line">
                  <span className="sidebar-branch-label">{label}</span>
                  {/* Pinned shows here too, not only in the Pinned list above: a
                    pinned chat under its project looked like any other. */}
                  {Boolean(chat.pinned) && (
                    <span className="chat-tree-pinned" title="Pinned">
                      <PinGlyph />
                    </span>
                  )}
                  {running && <span className="chat-tree-spinner" title="Working…" />}
                  {unread && !running && <span className="sidebar-unread" />}
                </span>
                <span className="sidebar-branch-chat">
                  <span className="wt-glyph">⎇</span>
                  <span className="wt-name">{branch}</span>
                  {lastUsed(chat.updatedAt) && (
                    <span className="wt-when">· {lastUsed(chat.updatedAt)}</span>
                  )}
                </span>
              </span>
            </span>
          )
        )}
        {chat && !editing && <FavStar chat={chat} className="tree-star" />}
        {onRemove && (
          <button
            className="sidebar-branch-remove"
            title={
              chat ? 'Delete this chat' : orphanHint ? 'Remove this copy' : 'Remove this worktree'
            }
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
          >
            ×
          </button>
        )}
      </div>
      <ChatRoutines chatId={chat?.id} workspaceId={workspaceId} />
    </>
  )
}

function ChatRow({
  chat,
  workspaceId,
  active,
  onOpen,
  folderBranch,
  sortable = false,
  twoLine = false
}: {
  chat: Chat
  workspaceId: string
  active: boolean
  onOpen: () => void
  /** The branch the PROJECT FOLDER is on, for a chat that has no copy of its
   *  own. Without it a chat working in the folder itself showed no branch at
   *  all, so you could not tell what it was about to change. */
  folderBranch?: string | null
  /** Draggable within its project. Only where the order is the app's to keep:
   *  a branch row's place comes from git, not from you. */
  sortable?: boolean
  /** Every row gets a second line, branch or not. For a folder of repos, where
   *  some chats are on a branch and some have changed nothing yet: with the
   *  second line only on some, the list was rows of two different heights. */
  twoLine?: boolean
}): React.JSX.Element {
  const renameChat = useStore((s) => s.renameChat)
  const removeChat = useStore((s) => s.removeChat)
  // Hooks cannot be conditional, so this is always called; only a sortable row
  // uses what it returns. The 5px activation distance on the sidebar's sensor
  // is what keeps a click from becoming a drag.
  const drag = useSortable({ id: `chat:${chat.id}`, disabled: !sortable })
  const unread = useStore((st) => Boolean(st.unread[chat.id])) || movedSinceSeen(chat)
  // The spinner means "this conversation's turn is running", per chat, on screen
  // or not. Deliberately NOT keyed on background commands: a lingering `xcodebuild`
  // shows as its own pill, and letting it spin the sidebar made a finished chat
  // look like it was still thinking. (Background tasks still keep the chat mounted
  // — that's a separate concern in WorkspaceView.)
  const running = useStore((st) => Boolean(st.busy[chat.id]?.generating))
  // Background work (a Monitor, a long job) keeps the session alive even when the
  // turn is over. Show a distinct STEADY dot for it — not the "working" spinner,
  // which reads as "still thinking" — so you can tell from the sidebar that this
  // session has something running (e.g. a monitor) even while you're in another.
  const bgRunning = useStore((st) => (st.busy[chat.id]?.background ?? 0) > 0)
  const [editing, setEditing] = useState(false)
  const label = sessionLabel(chat)
  const [draft, setDraft] = useState(label)
  // The chip shows the branch the chat is actually ON (read from its HEAD), not
  // the folder slug — so it follows a title rename, and it follows the agent if
  // the user asks for a branch of their own. Re-read whenever a turn ends.
  const [wtBranch, setWtBranch] = useState<string | null>(null)
  useEffect(() => {
    if (!chat.cwd) return
    let alive = true
    const refresh = (): void => {
      window.cove.gitBranch(chat.cwd!).then((b) => {
        if (alive) setWtBranch(b)
      })
    }
    refresh()
    // Read once per burst of projects:changed, at once for news of this project.
    const { onIdle, cancel } = idleForThrottled(workspaceId, refresh)
    window.addEventListener('cove:workspace-idle', onIdle)
    return () => {
      alive = false
      cancel()
      window.removeEventListener('cove:workspace-idle', onIdle)
    }
  }, [chat.cwd])

  return (
    <>
      <div
        ref={sortable ? drag.setNodeRef : undefined}
        style={
          sortable
            ? {
                transform: CSS.Transform.toString(drag.transform),
                transition: drag.transition,
                opacity: drag.isDragging ? 0.5 : 1
              }
            : undefined
        }
        {...(sortable ? drag.attributes : {})}
        {...(sortable ? drag.listeners : {})}
        className={`routine-tree-row chat-tree-row ${active ? 'selected' : ''} ${
          unread ? 'unread' : ''
        }`}
        data-chat-id={chat.id}
        data-split-chat={chat.id}
        data-split-ws={workspaceId}
        title={label}
        onClick={onOpen}
        onContextMenu={(e) => {
          e.preventDefault()
          window.cove.chatMenu(chat.id, workspaceId, chat.cwd, chatIsUnread(chat))
        }}
        onDoubleClick={() => {
          setDraft(label)
          setEditing(true)
        }}
      >
        {editing ? (
          <input
            className="sidebar-item-rename chat-tree-rename"
            value={draft}
            autoFocus
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={() => {
              const n = draft.trim()
              if (n && n !== label) renameChat(workspaceId, chat.id, n)
              setEditing(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                setDraft(label)
                setEditing(false)
              }
            }}
          />
        ) : (
          <span className="chat-tree-title">
            {/* The name on its own line with the branch beneath it. Side by side
              they shared one narrow row and both ended in an ellipsis: neither
              the conversation nor where it was working could be read. */}
            <span className="chat-tree-text">
              <span className="chat-tree-line">
                <span className="chat-tree-label">{label}</span>
                {Boolean(chat.pinned) && (
                  <span className="chat-tree-pinned" title="Pinned">
                    <PinGlyph />
                  </span>
                )}
                {running ? (
                  <span className="chat-tree-spinner" title="Working…" />
                ) : bgRunning ? (
                  <span className="chat-tree-bg" title="Background work running (e.g. a monitor)" />
                ) : (
                  unread && (
                    <span
                      className="sidebar-unread"
                      title="Claude finished — you haven't read this"
                    />
                  )
                )}
                <ChatMoreButton chat={chat} workspaceId={workspaceId} />
              </span>
              {!chat.cwd && chatPending(chat) ? (
                /* Waiting for its first message. It is NOT on main — saying so would
                 be a lie about where the agent is about to write. */
                <span
                  className="chat-tree-wt pending"
                  title="Its branch is cut when you send the first message"
                >
                  not started
                </span>
              ) : chat.cwd && wtBranch === null ? (
                /* Its copy is gone — removed by hand, or the branch merged and
                 reaped while the chat outlived it. Say so: rendering nothing made
                 a dead chat look exactly like a live one on the folder itself,
                 and a project full of them read as a list of identical rows.
                 ('' is not that: a copy of a folder of repos that has changed
                 none of them is on no branch yet, and gets no chip.) */
                <span className="chat-tree-wt gone" title={`Its copy is gone: ${chat.cwd}`}>
                  copy gone
                </span>
              ) : !(chat.cwd ? wtBranch : folderBranch) ? (
                /* On no branch, so there is none to name. When it was last used
                 instead: something anyone can read ("no changes yet" meant
                 nothing to someone who does not think in branches), and it
                 keeps the row as tall as its neighbours. */
                twoLine && <span className="chat-tree-sub">{lastUsed(chat.updatedAt)}</span>
              ) : (
                (chat.cwd ? wtBranch : folderBranch) && (
                  <span
                    className="chat-tree-wt"
                    title={chat.cwd ? `Its own copy: ${chat.cwd}` : 'Your folder'}
                  >
                    <span className="wt-glyph">⎇</span>
                    <span className="wt-name">
                      {(chat.cwd ? wtBranch : folderBranch)!.replace(/^superagent\//, '')}
                    </span>
                    {/* Where, then when. The time is short and keeps its place;
                      it is the branch name that gives way. */}
                    {lastUsed(chat.updatedAt) && (
                      <span className="wt-when">· {lastUsed(chat.updatedAt)}</span>
                    )}
                  </span>
                )
              )}
            </span>
          </span>
        )}
        {!editing && <FavStar chat={chat} className="tree-star" />}
        <button
          className="routine-tree-run chat-tree-remove"
          title="Delete this chat"
          onClick={(e) => {
            e.stopPropagation()
            removeChat(workspaceId, chat.id)
          }}
        >
          ×
        </button>
      </div>
      <ChatRoutines chatId={chat.id} workspaceId={workspaceId} />
    </>
  )
}

function WorkspaceRow({ ws, index }: { ws: Workspace; index: number }): React.JSX.Element {
  const active = useStore((s) => s.activeWorkspaceId === ws.id && s.overlay === null)
  // Live only — no localStorage fallback. What was remembered is "the pane was
  // open here once", which kept showing a phone long after the device had been
  // shut down.
  const simHere = useStore((s) => s.simOpen[ws.id] ?? false)
  // The spinner used to trust the last Claude-Code hook status, last-write-wins.
  // But a background/worktree chat reaped on switch-away never fires its `Stop`
  // hook (and a trailing SubagentStop re-arms "working"), so it would spin
  // forever even though nothing is running. Derive "working" from the live
  // union of this workspace's chats' generating state instead — it clears on
  // turn-end AND on reap (clearBusy), so it can't strand. The hook is still the
  // source of truth for "needs-you" (a Notification the user must answer).
  const anyGenerating = useStore((s) =>
    (s.chats[ws.id] ?? []).some((c) => s.busy[c.id]?.generating)
  )
  const hookStatus = useStore((s) => s.statuses[ws.id] ?? 'idle')
  // A pending permission/guardrail ask is answered inline in its own chat now
  // (EasyChat.tsx), not a window-wide modal — this is how a chat you AREN'T
  // looking at still tells you it's waiting on you.
  const awaitingApproval = useStore((s) => s.guardrailAsks.some((a) => a.workspaceId === ws.id))
  const status: WorkspaceStatus = anyGenerating
    ? 'working'
    : hookStatus === 'needs-you' || awaitingApproval
      ? 'needs-you'
      : 'idle'
  const agentLive = useStore((s) => Boolean(s.agentLive[ws.id]))
  // A live dev server on this project → green dot on its icon (mirrors the
  // toolbar's "● localhost:PORT" chip).
  const serverPorts = useStore((s) => s.ports[ws.id] ?? EMPTY_PORTS)
  /**
   * A page is attached to this project's session — whatever opened it.
   *
   * The green dot only ever meant "the agent started a dev server here", so a
   * project sitting on a live site it did not start showed nothing at all. The
   * question the row should answer is what this project currently has on
   * screen, not who is responsible for it.
   */
  // Live only, reported by the pane itself. What is remembered is "a page was
  // open here once", which is the same mistake the simulator badge made.
  const pageUrl = useStore((s) => (ws.kind !== 'browser' ? (s.pageUrl[ws.id] ?? '') : ''))
  const pageHere = Boolean(pageUrl)
  const routines = useStore((s) => s.routines[ws.id] ?? EMPTY_ROUTINES)
  const allChats = useStore((s) => s.chats[ws.id] ?? EMPTY_CHATS)
  const shownChatId = useStore((s) => s.activeChatId[ws.id])
  // A Conductor session that was closed is archived: out of the list (the Sessions tab
  // keeps it, to reopen), unless it is the one on screen.
  // The Conductor's sessions and its Main live under the sidebar's Conductor row, not here: a
  // project with twenty of them would otherwise bury its own chats. The one on screen stays shown.
  const chats = useMemo(() => {
    const mains = new Set(allChats.map((c) => c.conductorParentId).filter(Boolean))
    return allChats.filter(
      (c) =>
        c.id === shownChatId ||
        (c.conductorClosedAt == null &&
          c.conductorParentId == null &&
          !mains.has(c.id) &&
          c.archivedAt == null)
    )
  }, [allChats, shownChatId])
  /**
   * The branches, straight from git rather than from what the app remembered:
   * the folder you opened first, then every extra checkout. A worktree made by
   * hand, or one whose chat was deleted, used to be invisible and unreachable —
   * now it is simply in the list. Re-read when a turn ends, since that is when
   * one is most likely to have appeared or gone.
   */
  const [worktrees, setWorktrees] = useState<
    {
      path: string
      branch: string | null
      main: boolean
      base: string | null
      head?: string | null
    }[]
  >([])
  // Branches with no conversation fold into one line (shared/other-branches.ts):
  // closed until asked for, and remembered per project.
  const [othersOpen, setOthersOpen] = useState(
    () => localStorage.getItem(`otherBranches:${ws.id}`) === '1'
  )
  /** Of those, the ones Clean up may remove; asked for when the line is opened. */
  const [cleanablePaths, setCleanablePaths] = useState<string[]>([])
  useEffect(() => {
    if (!othersOpen || ws.kind === 'browser') return
    let alive = true
    void window.cove.worktreeCleanable?.(ws.path).then((list) => {
      if (alive) setCleanablePaths(list ?? [])
    })
    return () => {
      alive = false
    }
  }, [othersOpen, ws.path, ws.kind, worktrees])
  /**
   * A folder of repos has no worktrees of its own — it is not a repo — but its
   * chats each have a copy of every repo in it (one folder, one branch name).
   * Read from disk for the same reason as above: a copy whose chat is gone is
   * still work somebody did, and has to stay reachable.
   */
  const [sets, setSets] = useState<
    { path: string; branch: string | null; repos: { name: string; branch: string | null }[] }[]
  >([])
  useEffect(() => {
    if (ws.kind === 'browser') return
    let alive = true
    const refresh = (): void => {
      window.cove.worktreeList(ws.path).then((list) => {
        if (alive) setWorktrees(list)
      })
      window.cove.worktreeSets(ws.path).then((list) => {
        if (alive) setSets(list)
      })
      // Re-read the chats at the same moment. The two lists are compared against
      // each other to decide which branches have a conversation, so refreshing
      // one without the other is what made a branch with a chat look empty.
      void useStore.getState().loadChats(ws.id)
    }
    refresh()
    // News for this project (a chat or copy made here) reads at once; news for every project
    // (projects:changed) comes in bursts and reads at most once per gap (lib/throttled.ts).
    const { onIdle, cancel } = idleForThrottled(ws.id, refresh)
    window.addEventListener('cove:workspace-idle', onIdle)
    return () => {
      alive = false
      cancel()
      window.removeEventListener('cove:workspace-idle', onIdle)
    }
  }, [ws.path, ws.kind, ws.id])
  const openBranch = useStore((s) => s.openBranch)
  const removeChatFn = useStore((s) => s.removeChat)
  /**
   * Something finished here that you have not read. Shown on the project too,
   * because a collapsed project is exactly when you would otherwise miss it.
   */
  // A boolean selector, not the whole unread map — subscribing to the map made
  // every project row re-render on any chat's read/unread flip anywhere.
  const unreadHere = useStore((s) =>
    (s.chats[ws.id] ?? []).some(
      (c) => c.archivedAt == null && (Boolean(s.unread[c.id]) || movedSinceSeen(c))
    )
  )
  const activeChatId = useStore((s) => s.activeChatId[ws.id])
  /**
   * The project row is the folder's own conversation, so it highlights only
   * when THAT chat is the one on screen. Highlighting it whenever the project
   * was active lit it and a branch row at the same time, which read as two
   * things selected at once.
   */
  /**
   * The conversation this row opens: the one that works in the folder itself.
   *
   * It has no row of its own — the project row is it — so without this its
   * context menu could not reach it, and a folder conversation could grow to
   * twenty megabytes with nothing in the app able to empty it.
   */
  const folderChatId = useStore((s) => {
    const all = s.chats[ws.id] ?? []
    return all.find((c) => isFolderRoot(all, c))?.id ?? null
  })
  const rootSelected = useStore((s) => {
    if (s.activeWorkspaceId !== ws.id || s.overlay !== null) return false
    const id = s.activeChatId[ws.id]
    if (!id) return true
    const all = s.chats[ws.id] ?? []
    const chat = all.find((c) => c.id === id)
    if (!chat) return true
    // A chat still waiting for its branch also has no cwd, so "no cwd" alone
    // made it look like the folder's own chat — and its row and this one both
    // lit up. Only a chat that will STAY in the folder counts as the root.
    return isFolderRoot(all, chat)
  })
  const selectChat = useStore((s) => s.selectChat)
  const setActive = useStore((s) => s.setActive)
  const browsingHere = useStore((s) => s.browsingWorkspaceId === ws.id)
  const removeWorkspace = useStore((s) => s.removeWorkspace)

  // Git repos nested inside a code project's folder (a folder-of-repos), shown
  // tree-style under it. Refreshed after Claude's turns (branches/repos change).
  const [subrepos, setSubrepos] = useState<
    { name: string; path: string; branch: string | null; cloning?: boolean }[]
  >([])
  const [selfBranch, setSelfBranch] = useState<string | null>(null) // branch if the project folder is itself a repo
  const [aheadBehind, setAheadBehind] = useState<{ ahead: number; behind: number } | null>(null)
  /**
   * Everything under the project row — its conversations and branches, and a
   * folder-of-repos' repos — folds away with the caret on the row, remembered
   * per project. Conversations start open (they always showed); repos keep
   * their old default of closed until the caret is used.
   */
  const [treeOpenState, setTreeOpenState] = useState<boolean | null>(() => {
    const v = localStorage.getItem(`tree-open:${ws.id}`)
    return v === null ? null : v === '1'
  })
  const setTreeOpen = (open: boolean): void => {
    setTreeOpenState(open)
    localStorage.setItem(`tree-open:${ws.id}`, open ? '1' : '0')
  }
  // Copies no conversation is in: a chat deleted without its copy, usually.
  // Every other copy IS a chat's, and that chat's row is all there is to show.
  // Not until the conversations have loaded, though: before that every copy
  // looks abandoned, and each chat's flashed up as a stray row at launch.
  const chatsLoaded = useStore((s) => s.chats[ws.id] !== undefined)
  const orphanSets = chatsLoaded
    ? sets.filter(
        (set) => !chats.some((c) => normalizeCwd(c.cwd ?? null) === normalizeCwd(set.path))
      )
    : []
  // The copy the conversation on screen works in, so the repo list can say
  // which branch each repo is on THERE rather than in the folder.
  const activeSet = useStore((s) => {
    if (s.activeWorkspaceId !== ws.id) return null
    const cwd = (s.chats[ws.id] ?? []).find((c) => c.id === s.activeChatId[ws.id])?.cwd
    return cwd ? normalizeCwd(cwd) : null
  })
  const repoBranchHere = (name: string, folderBranch: string | null): string | null =>
    sets.find((set) => normalizeCwd(set.path) === activeSet)?.repos.find((r) => r.name === name)
      ?.branch ?? folderBranch
  // A lone conversation is the project row itself — unless it works in a copy,
  // which the project row (the folder) is not. Without a row of its own, the
  // only chat of a folder of repos could be neither seen nor opened.
  const plainChatList = chats.length > 1 || chats.some((c) => !isFolderRoot(chats, c))
  // A routine shows under the chat that set it up while that chat has a row of
  // its own; otherwise (no chat, a deleted one, or the folder's own chat when
  // its row is this project row) it shows here, once.
  const folderChatListed = worktrees.length === 0 && plainChatList
  const looseRoutines = routines.filter(
    (r) =>
      !r.chatId ||
      !chats.some((c) => c.id === r.chatId) ||
      (r.chatId === folderChatId && !folderChatListed)
  )
  const hasChatList = plainChatList || worktrees.some((w) => !w.main) || orphanSets.length > 0
  const hasTree = hasChatList || subrepos.length > 0
  const treeOpen = treeOpenState ?? true
  const treeCount = (hasChatList ? chats.length + orphanSets.length : 0) + subrepos.length
  /**
   * A folder-of-repos' repos are a list of their own, folded apart from the
   * conversations: one caret for both put seventeen repos in among the chats
   * every time you opened the project. Closed until asked for, remembered.
   */
  const [reposOpen, setReposOpenState] = useState(
    () => localStorage.getItem(`repos-open:${ws.id}`) === '1'
  )
  const setReposOpen = (open: boolean): void => {
    setReposOpenState(open)
    localStorage.setItem(`repos-open:${ws.id}`, open ? '1' : '0')
  }
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null) // step 1 of 2
  const openFolderAsProject = useStore((s) => s.openFolderAsProject)

  // For a default-named browser project, label the row with the site it's on, and
  // show its favicon instead of the generic globe. The favicon (a data: URI) is
  // cached in localStorage so it's already there on the next launch, before the
  // pane reloads and re-emits it.
  const [siteUrl, setSiteUrl] = useState(ws.browserUrl ?? '')
  const [favicon, setFavicon] = useState<string>(
    () => savedFavicon(ws.id)
  )
  // The page lives in the tab's chat pane ("<tab>::<chat>") once it has a
  // conversation, not in a pane named after the tab itself — listening only to
  // the tab's own id missed every update, so the favicon and site name often
  // never arrived. Listen to both.
  const tabChatId = useStore((s) => s.activeChatId[ws.id])
  const chatPaneId = tabChatId && `${ws.id}::${tabChatId}`
  const tabPaneId = useStore((s) => chatPaneId && (s.standIn[chatPaneId] ?? chatPaneId))
  useEffect(() => {
    if (ws.kind !== 'browser') return
    const onState = (s: { url?: string; favicon?: string }): void => {
      if (s.url) setSiteUrl(s.url)
      if (s.favicon) {
        setFavicon(s.favicon)
        saveFavicon(ws.id, s.favicon)
      }
    }
    const offs = [window.cove.onBrowserState(ws.id, onState)]
    if (tabPaneId) offs.push(window.cove.onBrowserState(tabPaneId, onState))
    return () => offs.forEach((off) => off())
  }, [ws.kind, ws.id, tabPaneId])
  // A tab with a default name is labelled with the site it's on. New tabs are
  // created as "New Tab"; older ones as "Browser project".
  const defaultTabName = ws.name === 'Browser project' || ws.name === 'New Tab'
  const displayName =
    ws.kind === 'browser' && defaultTabName ? hostOfUrl(siteUrl) || ws.name : ws.name
  // Rename: double-click the name, or Rename… in the row's menu. Only the label
  // changes; the folder on disk keeps its name.
  const renameWorkspace = useStore((s) => s.renameWorkspace)
  const [renaming, setRenaming] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const startRename = useCallback((): void => {
    setNameDraft(displayName)
    setRenaming(true)
  }, [displayName])
  useEffect(() => {
    const on = (e: Event): void => {
      if ((e as CustomEvent<{ id: string }>).detail?.id === ws.id) startRename()
    }
    window.addEventListener('cove:rename-project', on)
    return () => window.removeEventListener('cove:rename-project', on)
  }, [ws.id, startRename])
  useEffect(() => {
    if (ws.kind === 'browser') return
    let alive = true
    const refresh = (): void => {
      window.cove.gitSubrepos(ws.path).then((s) => {
        if (alive) setSubrepos(s)
      })
      window.cove.gitBranch(ws.path).then((b) => {
        if (alive) setSelfBranch(b)
      })
      window.cove.gitAheadBehind?.(ws.path).then((ab) => {
        if (alive) setAheadBehind(ab)
      })
    }
    refresh()
    const onIdle = (e: Event): void => {
      if ((e as CustomEvent<{ workspaceId: string }>).detail?.workspaceId === ws.id) refresh()
    }
    // Also refresh when the app regains focus. Git can change outside this
    // project's chat — a pull/push from a terminal, another session, or another
    // machine — and nothing here would notice, so the ↓/↑ badge went stale (it
    // showed "6 to pull" after the branch was already synced). Re-checking on
    // focus makes it right the moment you come back to the window.
    const onFocus = (): void => refresh()
    window.addEventListener('cove:workspace-idle', onIdle)
    window.addEventListener('focus', onFocus)
    return () => {
      alive = false
      window.removeEventListener('cove:workspace-idle', onIdle)
      window.removeEventListener('focus', onFocus)
    }
  }, [ws.kind, ws.path, ws.id])

  const projectIcon = useProjectIcon(ws.id, ws.path, ws.kind)

  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: ws.id,
    data: { index, groupId: ws.groupId }
  })
  // Also a drop target, so dragging over a row lets us reorder relative to it
  // (not just append to the group).
  const { setNodeRef: setDropRef, isOver } = useDroppable({ id: ws.id })
  // While a whole GROUP is being dragged, rows must not show their insertion
  // line: closestCenter snaps to the nearest row, so an "insert between these
  // two projects" line appeared inside a folder and read as "drop the group
  // INTO this folder" — which groups never do. Hide it; the target folder shows
  // its own reorder line instead.
  const { active: dndActive } = useDndContext()
  const draggingGroup = String(dndActive?.id ?? '').startsWith('gdrag:')
  const setRefs = (node: HTMLElement | null): void => {
    setNodeRef(node)
    setDropRef(node)
  }

  return (
    <div className="sidebar-item-wrap">
      <div
        ref={setRefs}
        className={`sidebar-item ${ws.kind === 'browser' ? 'has-remove' : ''} ${rootSelected ? 'active' : ''} ${isDragging ? 'dragging' : ''} ${isOver && !draggingGroup ? 'drop-before' : ''}`}
        // The row stands for the folder's own conversation, so ⌘-click and a
        // drag into the window (split view) know which chat it is.
        data-root-chat-id={folderChatId ?? undefined}
        // A project with no conversation yet carries '' (one is made where it lands, split-drag's
        // folderChat): before, it carried nothing and a drag into the window did nothing.
        data-split-chat={ws.kind === 'browser' ? undefined : (folderChatId ?? '')}
        data-split-ws={ws.kind === 'browser' ? undefined : ws.id}
        onClick={() => {
          setActive(ws.id)
          // This row IS the conversation in the folder itself — the root chat.
          // It used to be repeated as a nested child of itself, which made the
          // root look like just another branch beneath it. A browser tab has no
          // folder to hold a chat.
          if (ws.kind !== 'browser') void openBranch(ws.id, null)
        }}
        onContextMenu={(e) => {
          // Browser tabs have no folder to branch; the menu is a code-project thing.
          if (ws.kind === 'browser') return
          e.preventDefault()
          // selfBranch !== null means the folder is itself a git repo → worktree
          // chats are possible.
          window.cove.workspaceMenu({
            id: ws.id,
            path: ws.path,
            isRepo: selfBranch !== null,
            chatId: folderChatId
          })
        }}
        {...attributes}
        {...listeners}
      >
        <span
          className="sidebar-item-kind"
          title={
            simHere
              ? 'A simulator is attached to this project'
              : ws.kind === 'browser'
                ? 'Browser'
                : 'Folder'
          }
        >
          {ws.kind === 'browser' && favicon ? (
            <img
              className="sidebar-favicon"
              src={favicon}
              alt=""
              // A favicon that fails to render falls back to the globe icon.
              onError={() => setFavicon('')}
            />
          ) : (
            // Always the project's own icon. A phone glyph used to stand in for
            // it while a simulator was attached, hiding the favicon or app icon
            // that says which project this is; the phone sits at the row's
            // right now (after the name).
            <ProjectIcon icon={projectIcon} kind={ws.kind} />
          )}
          {/* The agent's state rides the icon's top corner, as on Recents and Pinned rows, so
              the icon starts on the sidebar's icon column like every other row. */}
          <span className="sidebar-item-status">
            <StatusDot status={status} live={agentLive} browsing={browsingHere} />
          </span>
          {/* A dev server is running. An attached simulator has its own phone
              at the row's right, so the dot means one thing. */}
          {serverPorts.length > 0 && (
            <span
              className="sidebar-server-dot"
              title={`Dev server on :${serverPorts.join(', :')}`}
            />
          )}
          {/* A live page, when there is no dev server to report: the dot is the
              more specific claim, so it wins the corner. */}
          {pageHere && serverPorts.length === 0 && (
            <span className="sidebar-web-dot" title={pageBadge(pageUrl).title}>
              {pageBadge(pageUrl).icon}
            </span>
          )}
        </span>
        {renaming ? (
          <input
            className="sidebar-item-rename"
            value={nameDraft}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={() => {
              const n = nameDraft.trim()
              if (n && n !== displayName) void renameWorkspace(ws.id, n)
              setRenaming(false)
            }}
            onKeyDown={(e) => {
              // Not the row's: a space or arrow here must not start a drag.
              e.stopPropagation()
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                setNameDraft(displayName)
                setRenaming(false)
              }
            }}
          />
        ) : (
          <span
            className="sidebar-item-name"
            onDoubleClick={(e) => {
              e.stopPropagation()
              startRename()
            }}
            title={[
              ws.path,
              selfBranch && `⎇ ${selfBranch}`,
              aheadBehind?.behind ? `↓${aheadBehind.behind} to pull` : '',
              aheadBehind?.ahead ? `↑${aheadBehind.ahead} to push` : '',
              'Double-click to rename'
            ]
              .filter(Boolean)
              .join('\n')}
          >
            {displayName}
          </span>
        )}
        {simHere && (
          <span className="sidebar-item-sim" title="A simulator is attached to this project">
            <PhoneIcon />
          </span>
        )}
        {unreadHere && !active && (
          <span className="sidebar-unread" title="Claude finished something you haven't read" />
        )}
        {/* No branch pill and no ↓/↑ counts on a project row ("lets not show the branch here
            anymore", 2026-12-15): the name gets the width. The branch and what is to pull or push
            are in the row's tooltip, and the branch rows under it still show theirs. */}
        {/* The project row is the root of its repos: its own caret folds them
            away, rather than a separate "N repos" row that stayed on screen
            under every project even when collapsed. Last on the row, after the
            unread dot, branch and ↓/↑ badges, so it stays put while those come
            and go. */}
        {/* The project's menu by hover too (Name and Icon…, Rename…, Reveal…): the same native
            menu as a right-click, hung under the button. Shown on hover only, left of the caret,
            so the caret keeps its place at the row's end. */}
        {ws.kind !== 'browser' && (
          <button
            className="sidebar-item-more"
            title="More"
            aria-label={`More for ${displayName}`}
            data-testid="project-row-more"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              const r = e.currentTarget.getBoundingClientRect()
              window.cove.workspaceMenu({
                id: ws.id,
                path: ws.path,
                isRepo: selfBranch !== null,
                chatId: folderChatId,
                at: { x: Math.round(r.left), y: Math.round(r.bottom + 4) }
              })
            }}
          >
            ⋯
          </button>
        )}
        {hasTree && (
          <button
            className="sidebar-item-caret"
            title={treeOpen ? 'Collapse' : treeCount > 0 ? `Show ${treeCount} more` : 'Expand'}
            aria-expanded={treeOpen}
            aria-label={treeOpen ? `Collapse ${displayName}` : `Expand ${displayName}`}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              setTreeOpen(!treeOpen)
            }}
          >
            <span style={{ transform: treeOpen ? 'none' : 'rotate(-90deg)' }}>
              <Chevron size={12} />
            </span>
          </button>
        )}
        {/* Only a browser tab gets a hover ×: closing tabs is routine, and a tab
            has no right-click menu. A project's × appeared on hover right where
            its repos caret had been (the row made room for it), so a quick click
            meant for the caret removed the project — projects are removed from
            the right-click menu instead. */}
        {ws.kind === 'browser' && (
          <button
            className="sidebar-item-remove"
            title="Close tab"
            onClick={(e) => {
              e.stopPropagation()
              removeWorkspace(ws.id)
            }}
          >
            ×
          </button>
        )}
      </div>
      {treeOpen && subrepos.length > 0 && (
        <div className="routine-tree">
          <div
            className="routine-tree-row repo-tree-toggle"
            role="button"
            aria-expanded={reposOpen}
            onClick={() => setReposOpen(!reposOpen)}
          >
            <span
              className="repo-tree-caret"
              style={{ transform: reposOpen ? 'none' : 'rotate(-90deg)' }}
            >
              <Chevron size={12} />
            </span>
            <span className="routine-tree-prompt">
              {subrepos.length} {subrepos.length === 1 ? 'repo' : 'repos'}
            </span>
          </div>
          {reposOpen && (
            <div className="repo-tree-list">
              {subrepos.map((r) => (
                <div
                  key={r.path}
                  className={`routine-tree-row repo-tree-row ${selectedRepo === r.path ? 'selected' : ''}`}
                  title={r.path}
                  // Step 1: select. Step 2: the revealed "Start session" button opens it.
                  onClick={() => setSelectedRepo((cur) => (cur === r.path ? null : r.path))}
                >
                  <span className="repo-tree-icon">
                    <KindIcon kind="code" size={14} />
                  </span>
                  <span className="routine-tree-prompt">{r.name}</span>
                  {r.cloning ? (
                    <span className="repo-tree-branch">cloning…</span>
                  ) : (
                    repoBranchHere(r.name, r.branch) &&
                    selectedRepo !== r.path && (
                      <span className="repo-tree-branch">⎇ {repoBranchHere(r.name, r.branch)}</span>
                    )
                  )}
                  {selectedRepo === r.path && (
                    <button
                      className="repo-tree-open"
                      onClick={(e) => {
                        e.stopPropagation()
                        openFolderAsProject(ws.groupId, r.name, r.path)
                        setSelectedRepo(null)
                      }}
                    >
                      Start session →
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {/* The branches. Each one is a real git worktree: its own copy of the
          project on its own branch, able to run its own agent at the same time
          as the others. The first is the folder you opened — always present, so
          there is always a way back to it. A chat is how you talk to a branch,
          so they nest underneath, and only when there is a choice to make. */}
      {/* A folder that is not a repo has no branches to list — and cannot be
          given any. It still has conversations, so fall back to showing them
          plainly, exactly as before. Without this the whole block rendered
          null and a non-git project lost its chat list entirely. */}
      {/* Drag to reorder. The order is the app's to keep here — these are plain
          conversations in a folder. A branch row's place comes from git, so
          those are left alone. */}
      {treeOpen && worktrees.length === 0 && plainChatList && (
        <SortableContext
          items={chats.map((c) => `chat:${c.id}`)}
          strategy={verticalListSortingStrategy}
        >
          <div className="routine-tree">
            {chats.map((c) => (
              <ChatRow
                key={c.id}
                chat={c}
                workspaceId={ws.id}
                sortable
                twoLine={subrepos.length > 0}
                active={active && c.id === activeChatId}
                onOpen={() => {
                  setActive(ws.id)
                  selectChat(ws.id, c.id)
                }}
              />
            ))}
          </div>
        </SortableContext>
      )}
      {/* A folder of repos: copies left behind with no conversation in them.
          One row each, however many repos the copy spans — the copy is the
          unit, exactly as a chat's is. */}
      {treeOpen && worktrees.length === 0 && orphanSets.length > 0 && (
        <div className="routine-tree">
          {orphanSets.map((set) => {
            const what = set.branch ?? 'this copy'
            const repoNames = set.repos.map((r) => r.name).join(', ')
            return (
              <BranchRow
                key={set.path}
                branch={set.branch ?? 'detached'}
                chat={undefined}
                workspaceId={ws.id}
                // Level with the conversations above it: here they are siblings,
                // not branches hanging off a main row.
                nested={false}
                active={false}
                orphanHint={`a copy of ${repoNames} with no conversation`}
                onOpen={() => {
                  if (
                    !window.confirm(
                      `"${what}" has no conversation yet.\n\n` +
                        `It is a copy of ${repoNames} that a conversation left behind. ` +
                        'Start a conversation on it?'
                    )
                  )
                    return
                  openBranch(ws.id, set.path)
                }}
                onRemove={() =>
                  void removeBranchFolder(
                    ws.path,
                    set.path,
                    what,
                    `Remove "${what}" and its copy of ${repoNames}?\n\nThis cannot be undone.`
                  )
                }
                onMenu={() =>
                  window.cove.worktreeMenu({
                    projectPath: ws.path,
                    wtPath: set.path,
                    branch: set.branch,
                    base: null
                  })
                }
              />
            )
          })}
        </div>
      )}
      {/* The branch is the row; the conversation happening in it is the label
          on the right. main first, the branches cut from it indented beneath —
          one chat each, which is what a chat IS: a branch with someone talking
          to it. A chat that has not sent anything yet has no branch, so it sits
          at the end until its first message cuts one. */}
      {treeOpen &&
        worktrees.length > 0 &&
        (() => {
          const chatOn = (wtPath: string | null): Chat | undefined =>
            chats.find(
              (c) => !chatPending(c) && normalizeCwd(c.cwd ?? null) === normalizeCwd(wtPath)
            )
          const pending = chats.filter((c) => chatPending(c) && !isFolderRoot(chats, c))
          // The folder's own chat lives on the project row now, so the list
          // below exists only for the extras: branches, chats waiting for one,
          // and chats whose copy has gone.
          const extras =
            worktrees.filter((w) => !w.main).length +
            pending.length +
            chats.filter(
              (c) =>
                !chatPending(c) &&
                c.cwd &&
                !worktrees.some(
                  (w) => normalizeCwd(w.main ? null : w.path) === normalizeCwd(c.cwd ?? null)
                )
            ).length
          if (extras === 0) return null
          const row = (
            key: string,
            branch: string,
            chat: Chat | undefined,
            opts: {
              main?: boolean
              note?: string
              onOpen: () => void
              onMenu?: () => void
              onRemove?: () => void
            }
          ): React.JSX.Element => (
            <BranchRow
              key={key}
              branch={branch}
              chat={chat}
              workspaceId={ws.id}
              nested={!opts.main}
              note={opts.note}
              active={Boolean(active && chat && chat.id === activeChatId)}
              onOpen={opts.onOpen}
              onMenu={opts.onMenu ?? ((): void => undefined)}
              onRemove={opts.onRemove}
            />
          )
          const branches = worktrees.filter((wt) => !wt.main)
          // 0 for a pinned chat, 1 for the rest: a stable sort keeps each
          // group in the order it had.
          const pinRank = (c: Chat | undefined): number => (c?.pinned ? 0 : 1)
          // The ones somebody is talking to are rows; the rest are one line.
          const others = branches.filter((wt) => !chatOn(wt.path))
          const mayClean = others.filter((wt) => cleanablePaths.includes(wt.path))
          const fold =
            others.length > 0 ? (
              <div
                key="other-branches"
                className={`sidebar-otherbranches${othersOpen ? ' open' : ''}`}
                role="button"
                tabIndex={0}
                aria-expanded={othersOpen}
                title="Branches with no conversation: git worktrees made outside Superagent, or left behind by an agent."
                onClick={() => {
                  const next = !othersOpen
                  localStorage.setItem(`otherBranches:${ws.id}`, next ? '1' : '0')
                  setOthersOpen(next)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') e.currentTarget.click()
                }}
              >
                <span className="sidebar-otherbranches-caret">{othersOpen ? '▾' : '▸'}</span>
                <span className="sidebar-otherbranches-label">
                  {otherBranchesLabel(others.length)}
                </span>
                {othersOpen && mayClean.length > 0 && (
                  <button
                    className="sidebar-otherbranches-clean"
                    title="Remove the ones already merged into the main line, with nothing uncommitted. You are shown the list first."
                    onClick={(e) => {
                      e.stopPropagation()
                      if (!window.confirm(cleanUpQuestion(mayClean.map((w) => branchLabel(w)))))
                        return
                      void Promise.all(
                        mayClean.map((w) => window.cove.worktreeRemove(ws.path, w.path))
                      ).then((done) => {
                        window.dispatchEvent(new CustomEvent('cove:workspace-idle'))
                        const kept = mayClean.filter((_, i) => done[i].stays)
                        if (kept.length)
                          window.alert(
                            `Not removed, because another chat works there, git would not remove it, or the Mac couldn't tell: ${kept.map((w) => branchLabel(w)).join(', ')}.`
                          )
                      })
                    }}
                  >
                    Clean up {mayClean.length}
                  </button>
                )}
              </div>
            ) : null
          return (
            <div className="routine-tree">
              {[
                // Pinned ones first, in the order they hold in the Pinned list.
                ...branches
                  .filter((wt) => chatOn(wt.path))
                  .sort((a, b) => pinRank(chatOn(a.path)) - pinRank(chatOn(b.path))),
                ...(othersOpen ? others : [])
              ].map((wt, i, all) => {
                const cwd = wt.main ? null : wt.path
                const chat = chatOn(cwd)
                const el = row(wt.path, chat ? (wt.branch ?? 'no branch') : branchLabel(wt), chat, {
                  note: chat ? undefined : cleanablePaths.includes(wt.path) ? 'merged' : undefined,
                  main: wt.main,
                  onOpen: () => {
                    if (chat) {
                      setActive(ws.id)
                      selectChat(ws.id, chat.id)
                      return
                    }
                    // A branch with no conversation — usually one an agent
                    // made for itself. Opening it used to create a session
                    // without a word, so a click to see what the row was left
                    // a "New chat" behind: a session nobody started. Ask.
                    const what = wt.branch ?? 'this branch'
                    if (
                      !window.confirm(
                        `"${what}" has no conversation yet.\n\n` +
                          'It is a git worktree made outside Superagent ' +
                          `(${wt.path}). Start a conversation on it?`
                      )
                    )
                      return
                    openBranch(ws.id, cwd)
                  },
                  // A chatless worktree — a branch you have not opened yet, or a
                  // stray one an agent left behind (a detached /tmp PR checkout,
                  // say) — is removable too. Without this its row had no ✕ and
                  // could only be deleted through a right-click nobody finds.
                  onRemove: chat
                    ? () => void removeChatFn(ws.id, chat.id)
                    : () => {
                        const what = wt.branch ?? 'this worktree'
                        void removeBranchFolder(
                          ws.path,
                          wt.path,
                          what,
                          `Remove "${what}" and its checkout?\n\nThis cannot be undone.`
                        )
                      },
                  onMenu: () => {
                    if (wt.main) return
                    if (chat) {
                      window.cove.chatMenu(chat.id, ws.id, chat.cwd, chatIsUnread(chat))
                      return
                    }
                    window.cove.worktreeMenu({
                      projectPath: ws.path,
                      wtPath: wt.path,
                      branch: wt.branch,
                      base: wt.base
                    })
                  }
                })
                // The line sits where the chatless ones begin.
                const firstOther = !chat && (i === 0 || !!chatOn(all[i - 1].path))
                return firstOther ? [fold, el] : el
              })}
              {!othersOpen && fold}
              {/* Chats whose copy is gone — merged and reaped, or removed by
                  hand. They match no worktree and are not pending, so without a
                  row of their own they vanished from the sidebar entirely,
                  taking their transcript with them. */}
              {chats
                .filter(
                  (c) =>
                    !chatPending(c) &&
                    c.cwd &&
                    !worktrees.some(
                      (w) => normalizeCwd(w.main ? null : w.path) === normalizeCwd(c.cwd ?? null)
                    )
                )
                .map((c) =>
                  row(c.id, 'copy gone', c, {
                    onOpen: () => {
                      setActive(ws.id)
                      selectChat(ws.id, c.id)
                    },
                    onRemove: () => void removeChatFn(ws.id, c.id),
                    onMenu: () => window.cove.chatMenu(c.id, ws.id, c.cwd, chatIsUnread(c))
                  })
                )}
              {pending.map((c) =>
                row(c.id, 'no branch yet', c, {
                  onOpen: () => {
                    setActive(ws.id)
                    selectChat(ws.id, c.id)
                  },
                  onRemove: () => void removeChatFn(ws.id, c.id),
                  onMenu: () => window.cove.chatMenu(c.id, ws.id, c.cwd, chatIsUnread(c))
                })
              )}
            </div>
          )
        })()}
      {/* Routines nobody's conversation owns (made by hand, or by a chat since
          deleted), and the folder's own chat's, whose row is the project row. */}
      {looseRoutines.length > 0 && (
        <div className="routine-tree">
          {looseRoutines.map((r) => (
            <RoutineRow key={r.id} routine={r} />
          ))}
        </div>
      )}
    </div>
  )
}

function GroupSection({
  group
}: {
  group: ReturnType<typeof useStore.getState>['tree'][number]
}): React.JSX.Element {
  const toggleCollapse = useStore((s) => s.toggleCollapse)
  const renameGroup = useStore((s) => s.renameGroup)
  const deleteGroup = useStore((s) => s.deleteGroup)
  const addWorkspace = useStore((s) => s.addWorkspace)
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(group.name)
  const { setNodeRef, isOver, active } = useDroppable({ id: `group:${group.id}` })
  // A group being dragged reorders groups — it never nests inside another. So its
  // drop hint is an insertion LINE, not the fill highlight a project-into-group
  // drop uses (that fill read as "drop into the middle of this group").
  const draggingGroup = String(active?.id ?? '').startsWith('gdrag:')
  // closestCenter usually resolves the hover to one of this group's ROWS, not the
  // group container, so `isOver` alone missed most of the group's body. Treat the
  // group as the drop target whenever the pointer is over its header OR any of its
  // projects — then the reorder line follows the folder you're actually over.
  const { over } = useDndContext()
  const overId = over ? String(over.id) : null
  const overThisGroup =
    overId === `group:${group.id}` || group.workspaces.some((w) => w.id === overId)
  // Drag the group header to reorder groups (id prefixed so onDragEnd can tell a
  // group drag from a project drag).
  const {
    attributes,
    listeners,
    setNodeRef: setDragRef,
    isDragging
  } = useDraggable({ id: `gdrag:${group.id}` })
  // Reorder line for a group drag over ANOTHER group; fill only for a project
  // dropped into a group. Never hint on the group being dragged itself.
  const showReorder = draggingGroup && overThisGroup && !isDragging
  const showFill = !draggingGroup && isOver
  const collapsed = group.collapsed === 1

  const onDelete = (): void => {
    const n = group.workspaces.length
    const msg =
      n > 0
        ? `Delete the group "${group.name}"? Its ${n} project${n > 1 ? 's' : ''} will move back to the top level (not deleted).`
        : `Delete the empty group "${group.name}"?`
    if (window.confirm(msg)) deleteGroup(group.id)
  }

  return (
    <div
      className={`sidebar-group ${showReorder ? 'drop-reorder' : showFill ? 'drop-target' : ''} ${isDragging ? 'dragging' : ''}`}
      ref={setNodeRef}
    >
      <div className="sidebar-group-header">
        <button
          className="group-caret"
          onClick={() => toggleCollapse(group.id, !collapsed)}
          style={{ transform: collapsed ? 'rotate(-90deg)' : 'none' }}
          aria-label={collapsed ? 'Expand group' : 'Collapse group'}
          aria-expanded={!collapsed}
          title={collapsed ? 'Expand' : 'Collapse'}
        >
          <Chevron size={13} />
        </button>
        {editing ? (
          <input
            className="group-name-input"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              renameGroup(group.id, name || group.name)
              setEditing(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                renameGroup(group.id, name || group.name)
                setEditing(false)
              }
            }}
          />
        ) : (
          <span
            className="sidebar-group-title"
            ref={setDragRef}
            {...attributes}
            {...listeners}
            onDoubleClick={() => setEditing(true)}
            title="Drag to reorder · double-click to rename"
          >
            {group.name}
          </span>
        )}
        <button
          className="group-delete"
          title="Delete group"
          aria-label="Delete group"
          onClick={onDelete}
        >
          ×
        </button>
        <button
          className="group-add"
          title="New project"
          aria-label="New project"
          onClick={() => addWorkspace(group.id)}
        >
          +
        </button>
      </div>
      {!collapsed && (
        <div className="sidebar-group-items">
          {group.workspaces.map((ws, i) => (
            <WorkspaceRow key={ws.id} ws={ws} index={i} />
          ))}
          {group.workspaces.length === 0 && (
            <button className="group-empty" onClick={() => addWorkspace(group.id)}>
              Add a project…
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// The reserved group holding quick browser tabs — rendered as its own section
// at the top, never as a normal (renamable/deletable) group.
const TABS_GROUP = '__tabs'

// Projects under no group of their own (see FLAT_GROUP in store.ts). Drawn
// with no header over them, above the groups.
const FLAT_GROUP = '__flat'

/**
 * The ungrouped projects, and the one button that adds one.
 *
 * It is a drop target under the same `group:` id every group header uses, so
 * dragging a project out of a group and back to the top level is the same
 * move as dragging it between two groups.
 */
function FlatProjects({
  group
}: {
  group: ReturnType<typeof useStore.getState>['tree'][number]
}): React.JSX.Element {
  const addWorkspace = useStore((s) => s.addWorkspace)
  const noProject = useNoProject()
  const { setNodeRef, isOver, active } = useDroppable({ id: `group:${group.id}` })
  const wanted = Boolean(active) && !String(active?.id ?? '').startsWith('chat:')
  return (
    <div
      ref={setNodeRef}
      className={`sidebar-flat${wanted ? ' droppable' : ''}${wanted && isOver ? ' over' : ''}`}
    >
      {group.workspaces.map((ws, i) => (
        <WorkspaceRow key={ws.id} ws={ws} index={i} />
      ))}
      {group.workspaces.length === 0 && (
        <button
          className={noProject ? 'sidebar-empty-tile' : 'sidebar-flat-add'}
          onClick={() => addWorkspace(group.id)}
          data-testid="sidebar-add-project"
        >
          {noProject ? (
            <>
              <b>Add a project</b>
              <span>A folder on your Mac. Chats, agents and a Conductor work inside it.</span>
            </>
          ) : (
            '+ Add a project'
          )}
        </button>
      )}
    </div>
  )
}

/**
 * Every conversation on this Mac, newest first.
 *
 * No groups, no projects, no branches: where it lives is a subtitle here, not
 * the structure. The tree answers "where is that conversation"; this answers
 * "what happened while I was away", which is a different question and the one
 * you have more often.
 */
/**
 * Every chat on this Mac, across every project — the store's own `chats` map
 * is populated lazily per opened project, so a cross-project view (Activity,
 * the pinned quick-list) has to ask main directly rather than read the store.
 */
function useAllChats(): Chat[] {
  const [chats, setChats] = useState<Chat[]>([])
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.cove.chatListAll().then((all) => {
        // Recents and Pinned leave archived chats out (lib/archived.ts).
        if (alive) setChats(all.filter(listed))
      })
    }
    load()
    const onIdle = (): void => load()
    window.addEventListener('cove:workspace-idle', onIdle)
    const stop = visiblePoll(load, 5000)
    return () => {
      alive = false
      window.removeEventListener('cove:workspace-idle', onIdle)
      stop()
    }
  }, [])
  return chats
}

/**
 * A pinned chat's whole point is to be reachable without hunting for its
 * project first — so in the Projects tree, it doesn't just sort first within
 * that project's own branch list (still nested groups down); it surfaces
 * here, above every group, the same as Computer/Chats.
 */
/** A tiny pin glyph — the same visual cue as the header, on the row itself,
 *  so it still reads as "pinned" once scrolled past the section label. */
/** A plain map-pin: circle head, straight stem. The earlier attempt was a
 *  hand-drawn thumbtack outline that read as an illegible smudge at 10px —
 *  two simple primitives hold up at that size where a multi-segment path
 *  doesn't. */
const CHATS_DROP_ID = 'chats-home'

/**
 * The Chats row, as somewhere to drop a conversation. Dragging one here takes
 * it out of its project — Chats is where a conversation that belongs to no
 * project (and so to no group) lives.
 */
function ChatsDropZone({ children }: { children: React.ReactNode }): React.JSX.Element {
  const { setNodeRef, isOver, active } = useDroppable({ id: CHATS_DROP_ID })
  const wanted = String(active?.id ?? '').startsWith('chat:')
  return (
    <div
      ref={setNodeRef}
      className={`sidebar-chats${wanted ? ' droppable' : ''}${wanted && isOver ? ' over' : ''}`}
    >
      {children}
    </div>
  )
}

/** How many chats the section shows before "Show all". */
const CHATS_SHOWN = 6

/**
 * Chats: the conversations that belong to no project, listed right here, above
 * Projects — the way Pinned lists its chats. It used to be one row that opened
 * a second list in the content area, so reaching a chat took two lists. Its
 * header is also where a conversation dragged out of a project lands.
 */
function ChatsSection(): React.JSX.Element {
  const [home, setHome] = useState<string | null>(null)
  const loadChats = useStore((s) => s.loadChats)
  useEffect(() => {
    let alive = true
    void window.cove.desktopChatHome?.().then((h) => {
      if (!alive || !h) return
      setHome(h.workspaceId)
      void loadChats(h.workspaceId)
    })
    return () => {
      alive = false
    }
  }, [loadChats])
  const chats = useStore((s) => (home ? s.chats[home] : undefined))
  const activeChatId = useStore((s) => (home ? s.activeChatId[home] : undefined))
  const overlay = useStore((s) => s.overlay)
  const selectChat = useStore((s) => s.selectChat)
  const renameChat = useStore((s) => s.renameChat)
  const removeChat = useStore((s) => s.removeChat)
  const busy = useStore((s) => s.busy)
  const unread = useStore((s) => s.unread)
  const [all, setAll] = useState(false)
  // Folded away with a click on the header, and kept that way next time.
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('sidebar.chatsCollapsed') === '1'
  )
  const toggleCollapsed = (): void =>
    setCollapsed((v) => {
      localStorage.setItem('sidebar.chatsCollapsed', v ? '0' : '1')
      return !v
    })
  const [editing, setEditing] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  // Pinned ones are already listed under Pinned, and an app's own is on the Apps page.
  const apps = useUserApps((s) => s.apps)
  const list = (chats ?? [])
    .filter((c) => !apps.some((a) => a.chatId === c.id))
    .filter((c) => !c.pinned && (c.archivedAt == null || c.id === activeChatId))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const shown = all ? list : list.slice(0, CHATS_SHOWN)
  const open = (id: string): void => {
    if (!home) return
    // A chat that is a window of the split goes to that window.
    const sp = useStore.getState().split
    const at = sp ? sp.tiles.findIndex((t) => t.ws === home && t.chat === id) : -1
    if (at >= 0) {
      useStore.getState().focusTile(at)
      return
    }
    selectChat(home, id)
    window.dispatchEvent(new CustomEvent('cove:open-chats'))
  }

  return (
    <ChatsDropZone>
      <div className={`sidebar-group-head tabs-head sidebar-chats-head`}>
        <button
          className="sidebar-chats-toggle"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          title={collapsed ? 'Show chats' : 'Hide chats'}
        >
          <span className="sidebar-group-title">Chats</span>
          <span
            className="sidebar-chats-caret"
            style={{ transform: collapsed ? 'rotate(-90deg)' : 'none' }}
          >
            <Chevron size={11} />
          </span>
          {collapsed && list.length > 0 && (
            <span className="sidebar-chats-count">{list.length}</span>
          )}
        </button>
        <span className="sidebar-head-actions">
          <button
            className="group-add"
            title="New chat — no project needed"
            aria-label="New chat"
            onClick={() => window.dispatchEvent(new CustomEvent('cove:new-chat'))}
          >
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M13.5 8.5v4a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1h4" />
              <path d="M11.5 2.5l2 2L8 10H6V8z" />
            </svg>
          </button>
          <button
            className="group-add"
            title="New incognito chat — deleted when it ends, never on your phone"
            aria-label="New incognito chat"
            data-testid="new-incognito-chat"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent('cove:new-chat', { detail: { incognito: true } })
              )
            }
          >
            <GhostGlyph size={13} />
          </button>
        </span>
      </div>
      {!collapsed &&
        shown.map((c) => {
          const on = overlay === 'chats' && c.id === activeChatId
          const live = Boolean(busy[c.id]?.generating)
          const fresh = !on && (Boolean(unread[c.id]) || movedSinceSeen(c))
          return (
            <div
              key={c.id}
              className={`sidebar-item sidebar-chat-row ${on ? 'active' : ''} ${
                c.incognito === 1 ? 'incognito' : ''
              }`}
              data-chat-id={c.id}
              data-split-chat={c.id}
              data-split-ws={c.workspaceId}
              onClick={() => open(c.id)}
              onDoubleClick={() => {
                setDraft(c.title ?? '')
                setEditing(c.id)
              }}
              onContextMenu={(e) => {
                e.preventDefault()
                window.cove.chatMenu(c.id, c.workspaceId, c.cwd, chatIsUnread(c))
              }}
              title={sessionLabel(c)}
            >
              {editing === c.id ? (
                <input
                  className="sidebar-item-rename"
                  value={draft}
                  autoFocus
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => {
                    const n = draft.trim()
                    if (home && n && n !== c.title) void renameChat(home, c.id, n)
                    setEditing(null)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key === 'Escape') setEditing(null)
                  }}
                />
              ) : (
                <>
                  {live ? (
                    <span className="chat-tree-spinner" title="Working…" />
                  ) : (
                    <span className={`sidebar-chat-dot ${fresh ? 'unread' : ''}`} />
                  )}
                  {c.incognito === 1 && <GhostGlyph size={12} />}
                  <span className="sidebar-item-name">{sessionLabel(c)}</span>
                  <span className="sidebar-chat-when">{when(c.updatedAt)}</span>
                  {/* Takes the time's place on hover, so the row does not shift. */}
                  <FavStar chat={c} className="sidebar-chat-star" />
                  <button
                    className="sidebar-chat-remove"
                    title="Delete this chat"
                    aria-label={`Delete ${c.title ?? 'New chat'}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      // removeChat asks first when the conversation was used.
                      if (home) void removeChat(home, c.id)
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    ×
                  </button>
                </>
              )}
            </div>
          )
        })}
      {!collapsed && list.length === 0 && home && (
        <button
          className="sidebar-empty-line"
          data-testid="sidebar-chats-empty"
          onClick={() => window.dispatchEvent(new CustomEvent('cove:new-chat'))}
        >
          + New chat, no project needed
        </button>
      )}
      {!collapsed && list.length > CHATS_SHOWN && (
        <button className="sidebar-chats-more" onClick={() => setAll((v) => !v)}>
          {all ? 'Show fewer' : `Show all ${list.length}`}
        </button>
      )}
    </ChatsDropZone>
  )
}

/** The star of Favorites: outlined to add, filled while the chat is in it. */
function StarGlyph({ filled, size = 13 }: { filled: boolean; size?: number }): React.JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8 1.9l1.85 3.75 4.15.6-3 2.92.71 4.13L8 11.36l-3.71 1.94.71-4.13-3-2.92 4.15-.6z" />
    </svg>
  )
}

/** Star or unstar by hand. Main says projects:changed; refreshing here as well makes it instant. */
async function setFavorite(chatId: string, on: boolean): Promise<void> {
  await window.cove.chatSetFavorite(chatId, on)
  await useStore.getState().refreshChats()
  window.dispatchEvent(new CustomEvent('cove:workspace-idle'))
}

/**
 * The star on a row, shown on hover (and kept while the chat is a favorite only
 * as the filled shape, so it says which way a click goes). Never opens the chat.
 */
function FavStar({ chat, className = '' }: { chat: Chat; className?: string }): React.JSX.Element {
  const on = Boolean(chat.favorite)
  return (
    <button
      className={`fav-star${on ? ' on' : ''} ${className}`}
      title={on ? 'Remove from Favorites' : 'Add to Favorites'}
      aria-label={on ? 'Remove from Favorites' : 'Add to Favorites'}
      aria-pressed={on}
      data-testid="fav-star"
      onClick={(e) => {
        e.stopPropagation()
        void setFavorite(chat.id, !on)
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <StarGlyph filled={on} />
    </button>
  )
}

/**
 * Favorites: the chats you work in, above Projects, so a long tree does not
 * have to be walked to reach them (shared/favorites.ts). They stay in their
 * place under Projects and Chats too. Starred by hand, or added each morning
 * for the chats you wrote in the day before; those go again once untouched
 * for the days set in Settings → General. Pinned chats are listed under
 * Pinned, so not twice.
 */
function FavoritesSection(): React.JSX.Element | null {
  const tree = useStore((s) => s.tree)
  const all = useStore((s) => s.chats)
  const setActive = useStore((s) => s.setActive)
  const selectChat = useStore((s) => s.selectChat)
  const unread = useStore((s) => s.unread)
  const busy = useStore((s) => s.busy)
  const activeChatId = useStore((s) => s.activeChatId)
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId)
  const overlay = useStore((s) => s.overlay)
  const [showAll, setShowAll] = useState(false)
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('sidebar.favoritesCollapsed') === '1'
  )
  const toggleCollapsed = (): void =>
    setCollapsed((v) => {
      localStorage.setItem('sidebar.favoritesCollapsed', v ? '0' : '1')
      return !v
    })

  const names = new Map<string, string>()
  const kinds = new Map<string, string>()
  const paths = new Map<string, string>()
  for (const g of tree)
    for (const w of g.workspaces) {
      names.set(w.id, w.name)
      kinds.set(w.id, w.kind)
      paths.set(w.id, w.path)
    }
  // Only this workspace's: projects of another one can keep their chats in memory.
  const favs = favoriteChats(all, names.keys())
  if (favs.length === 0) return null
  const shown = showAll ? favs : favs.slice(0, FAV_SHOWN)

  return (
    <div className="sidebar-favorites" data-testid="sidebar-favorites">
      <div className="sidebar-group-head tabs-head sidebar-chats-head sidebar-favorites-head">
        <button
          className="sidebar-chats-toggle"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          title={collapsed ? 'Show favorites' : 'Hide favorites'}
        >
          <span className="sidebar-group-title">Favorites</span>
          <span
            className="sidebar-chats-caret"
            style={{ transform: collapsed ? 'rotate(-90deg)' : 'none' }}
          >
            <Chevron size={11} />
          </span>
          {collapsed && <span className="sidebar-chats-count">{favs.length}</span>}
        </button>
      </div>
      {!collapsed &&
        shown.map((c) => {
          const project = names.has(c.workspaceId)
          const byWs = all[c.workspaceId] ?? [c]
          return (
            <div key={c.id} className="fav-row" data-fav-chat={c.id}>
              <PinnedRow
                chat={c}
                sortable={false}
                glyph={<ChatGlyph />}
                projectName={names.get(c.workspaceId) ?? ''}
                projectKind={kinds.get(c.workspaceId)}
                projectPath={paths.get(c.workspaceId)}
                isRoot={project && isFolderRoot(byWs, c)}
                open={
                  c.id === activeChatId[c.workspaceId] &&
                  (project
                    ? c.workspaceId === activeWorkspaceId && overlay !== 'chats'
                    : overlay === 'chats')
                }
                live={Boolean(busy[c.id]?.generating)}
                background={(busy[c.id]?.background ?? 0) > 0}
                doing={busy[c.id]?.doing}
                unread={Boolean(unread[c.id]) || movedSinceSeen(c)}
                onOpen={async () => {
                  // A chat of another workspace's project: switch to that workspace first
                  // (as ⌘K does), or setActive finds no such project and nothing opens.
                  if (!project && c.workspaceId !== DESK_WORKSPACE)
                    await revealWorkspace(c.workspaceId)
                  const inTree = useStore
                    .getState()
                    .tree.some((g) => g.workspaces.some((w) => w.id === c.workspaceId))
                  if (!inTree) {
                    selectChat(c.workspaceId, c.id)
                    window.dispatchEvent(new CustomEvent('cove:open-chats'))
                    return
                  }
                  setActive(c.workspaceId)
                  selectChat(c.workspaceId, c.id)
                }}
              />
              <FavStar chat={c} className="fav-row-star" />
            </div>
          )
        })}
      {!collapsed && favs.length > FAV_SHOWN && (
        <button className="sidebar-chats-more" onClick={() => setShowAll((v) => !v)}>
          {showAll ? 'Show fewer' : `Show all ${favs.length}`}
        </button>
      )}
    </div>
  )
}

/** A chat of its own (no project), in Favorites: a speech bubble, not Pinned's pin. */
function ChatGlyph(): React.JSX.Element {
  return (
    <svg
      className="pinned-row-glyph"
      viewBox="0 0 16 16"
      width="15"
      height="15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M2.5 4.2a1.7 1.7 0 0 1 1.7-1.7h7.6a1.7 1.7 0 0 1 1.7 1.7v5a1.7 1.7 0 0 1-1.7 1.7H7.2L4.4 13.2v-2.3h-.2a1.7 1.7 0 0 1-1.7-1.7z" />
    </svg>
  )
}

function PinGlyph(): React.JSX.Element {
  return (
    <svg
      className="pinned-row-glyph"
      viewBox="0 0 384 512"
      width="13"
      height="13"
      fill="currentColor"
    >
      <path d="M32 32C32 14.3 46.3 0 64 0H320c17.7 0 32 14.3 32 32s-14.3 32-32 32h-3.6l12.5 148.4c45.7 27.9 78.4 74.9 86.2 130.1c.5 3.4-.5 6.9-2.7 9.5s-5.6 4.1-9.1 4.1H32.7c-3.5 0-6.8-1.5-9.1-4.1s-3.3-6.1-2.7-9.5c7.8-55.3 40.5-102.3 86.2-130.1L119.6 64H64C46.3 64 32 49.7 32 32zM160 384h64v96c0 17.7-14.3 32-32 32s-32-14.3-32-32V384z" />
    </svg>
  )
}

function PinnedRow({
  chat,
  projectName,
  projectKind,
  projectPath,
  isRoot,
  open,
  live,
  background,
  unread,
  doing,
  onOpen,
  sortable = true,
  glyph
}: {
  chat: Chat
  /** Dragged to reorder (Pinned). Favorites keep their own order. */
  sortable?: boolean
  /** The icon of a chat with no project (Pinned's is the pin). */
  glyph?: React.ReactNode
  projectName: string
  /** Undefined when the project this chat belongs to couldn't be resolved
   *  (e.g. mid-refresh) — falls back to the plain chat treatment. */
  projectKind?: string
  /** For a root chat's own branch chip — a worktree chat reads its branch
   *  off chat.cwd instead, same as the tree. */
  projectPath?: string
  /** This chat IS the project folder's own conversation — the project row
   *  in the tree, not a row of its own there, so pinning it should read the
   *  same way: the project's name and icon, not a generic chat title. */
  isRoot: boolean
  open: boolean
  /** A turn is actively running right now. */
  live: boolean
  /** No turn running, but something (a Monitor, a long job) still keeps the
   *  session alive — the tree's own distinction between "thinking" and
   *  "asleep but not done," reused here for parity. */
  background: boolean
  unread: boolean
  /** What the agent is at right now, while a turn runs (busy.doing). */
  doing?: string
  onOpen: () => void
}): React.JSX.Element {
  const renameChat = useStore((s) => s.renameChat)
  const [editing, setEditing] = useState(false)
  const projectIcon = useProjectIcon(chat.workspaceId, projectPath ?? '', projectKind ?? '')
  // Drag to reorder the Pinned list. The 5px activation distance keeps a
  // click a click.
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: `pin:${chat.id}`,
    disabled: editing || !sortable
  })
  // A root chat usually has no title of its own — "New chat" — so the
  // project's name is the useful label. But it can be renamed like any
  // other chat (the tree's own project row just doesn't expose that
  // control), and a real name someone gave it is worth more than the
  // folder name repeating what the icon already says.
  const hasOwnTitle = Boolean(chat.title && chat.title.trim() && chat.title !== 'New chat')
  const label = isRoot && !hasOwnTitle ? projectName : sessionLabel(chat)
  // The project name is now the headline (top line); this is whether the
  // chat's own title earns a second, subtitle line below it — skipped for a
  // nameless root chat, where `label` already IS the project name and a
  // second line would just repeat the headline.
  // A chat from Chats belongs to no project: its own name is the headline,
  // and there is nothing for a second line to add.
  const plain = !projectName
  const showSubtitle = !plain && (!isRoot || hasOwnTitle)
  const [draft, setDraft] = useState(label)
  // The same branch chip the tree shows — a worktree chat's own branch, or a
  // root chat's project's branch — read from git the same way, so a pinned
  // shortcut says which copy of the project you'd actually be working in.
  const [branch, setBranch] = useState<string | null>(null)
  useEffect(() => {
    const path = chat.cwd || (isRoot ? projectPath : undefined)
    if (!path) return
    let alive = true
    const refresh = (): void => {
      window.cove.gitBranch(path).then((b) => {
        if (alive) setBranch(b)
      })
    }
    refresh()
    // Read once per burst of projects:changed, at once for news of this project.
    const { onIdle, cancel } = idleForThrottled(chat.workspaceId, refresh)
    window.addEventListener('cove:workspace-idle', onIdle)
    return () => {
      alive = false
      cancel()
      window.removeEventListener('cove:workspace-idle', onIdle)
    }
  }, [chat.cwd, isRoot, projectPath, chat.workspaceId])

  return (
    <button
      ref={sortable ? setNodeRef : undefined}
      style={
        sortable
          ? {
              transform: CSS.Transform.toString(transform),
              transition,
              opacity: isDragging ? 0.5 : 1
            }
          : undefined
      }
      {...(sortable ? attributes : {})}
      {...(sortable ? listeners : {})}
      className={`activity-row ${open ? 'on' : ''}`}
      data-split-chat={chat.id}
      data-split-ws={chat.workspaceId}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault()
        window.cove.chatMenu(chat.id, chat.workspaceId, chat.cwd, chatIsUnread(chat))
      }}
      onDoubleClick={() => {
        // While the label IS the project name (no title of its own yet),
        // renaming here would read as renaming the folder — same reasoning
        // as the tree's own project row not being renamable this way. Once
        // it has a real title, editing it is unambiguous.
        if (isRoot && !hasOwnTitle) return
        setDraft(label)
        setEditing(true)
      }}
    >
      {/* The project's icon at a size you can recognise, with the working /
          background / unread state as a badge on its corner — the way an app
          icon carries its own badge — rather than a second icon taking room
          from the title. */}
      <span className="activity-icon-stack">
        {/* The project's icon on every pinned chat of it. Only the folder's own
            chat used to get it and a chat on a branch got a pin instead, so two
            pinned chats of one project sat side by side looking unrelated; the
            section is headed Pinned already. */}
        {projectKind ? (
          <ProjectIcon icon={projectIcon} kind={projectKind} size={18} />
        ) : (
          (glyph ?? <PinGlyph />)
        )}
        {live ? (
          <span className="activity-badge chat-tree-spinner" title="Working…" />
        ) : background ? (
          <span
            className="activity-badge chat-tree-bg"
            title="Background work running (e.g. a monitor)"
          />
        ) : unread ? (
          <span className="activity-badge activity-dot unread" />
        ) : null}
      </span>
      <span className="activity-body">
        <span className="activity-top">
          {editing ? (
            <input
              className="sidebar-item-rename"
              value={draft}
              autoFocus
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={() => {
                const n = draft.trim()
                if (n && n !== label)
                  // This row's own data comes from useAllChats' polled snapshot,
                  // not the reactive store ChatRow reads — without this nudge
                  // the new title wouldn't show here until the next 5s poll.
                  void renameChat(chat.workspaceId, chat.id, n).then(() =>
                    window.dispatchEvent(new CustomEvent('cove:workspace-idle'))
                  )
                setEditing(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur()
                if (e.key === 'Escape') setEditing(false)
              }}
            />
          ) : (
            // The name the chat was given comes first: that is what the user
            // is looking for. A chat with no name of its own is its project.
            <span className="activity-title">{showSubtitle || plain ? label : projectName}</span>
          )}
          <span className="activity-when">{when(chat.updatedAt)}</span>
          <ChatMoreButton chat={chat} workspaceId={chat.workspaceId} />
        </span>
        {/* Under the chat's own name: which project it is in, and the branch.
            A nameless chat already shows the project on top, so only its
            branch is left to say. */}
        {(showSubtitle || branch) && (
          <span className="activity-where">
            {showSubtitle && <span>{projectName}</span>}
            {showSubtitle && branch && ' · '}
            {branch && `⎇ ${branch.replace(/^superagent\//, '')}`}
          </span>
        )}
        <NowLine live={live} doing={doing} saved={chat.now} />
      </span>
    </button>
  )
}

/**
 * What the conversation is at, under its title: the step under way while a turn
 * runs, otherwise the first words of the agent's last reply. Nothing until a
 * turn has ended (an old chat shows no line rather than a guess).
 */
function NowLine({
  live,
  doing,
  saved
}: {
  live: boolean
  doing?: string
  saved?: string | null
}): React.JSX.Element | null {
  const text = live ? (doing ?? 'Working…') : (saved ?? '')
  if (!text) return null
  return (
    <span className={`activity-now${live ? ' live' : ''}`} title={text}>
      {text}
    </span>
  )
}

function PinnedShortcuts(): React.JSX.Element | null {
  const tree = useStore((s) => s.tree)
  const setActive = useStore((s) => s.setActive)
  const selectChat = useStore((s) => s.selectChat)
  const unread = useStore((s) => s.unread)
  const busy = useStore((s) => s.busy)
  const activeChatId = useStore((s) => s.activeChatId)
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId)
  const overlay = useStore((s) => s.overlay)
  const chats = useAllChats()

  const names = new Map<string, string>()
  const kinds = new Map<string, string>()
  const paths = new Map<string, string>()
  for (const g of tree)
    for (const w of g.workspaces) {
      names.set(w.id, w.name)
      kinds.set(w.id, w.kind)
      paths.set(w.id, w.path)
    }
  const byWorkspace = new Map<string, Chat[]>()
  for (const c of chats)
    byWorkspace.set(c.workspaceId, [...(byWorkspace.get(c.workspaceId) ?? []), c])

  // Most-recently-pinned first, and fixed there — sorting by updatedAt instead
  // reshuffled the whole list every time a pinned chat got a new message.
  const sorted = chats
    .filter((c) => c.pinned)
    .sort((a, b) => (b.pinnedAt ?? b.updatedAt) - (a.pinnedAt ?? a.updatedAt))
  // Drag to reorder. The dropped order shows at once and holds until the chat
  // list's next poll brings the saved order back, so a row never snaps back
  // to where it was for a few seconds.
  const [order, setOrder] = useState<string[] | null>(null)
  // Saved order is back from the poll: follow the data again, so a later
  // change (a new pin, a reorder from the phone) isn't hidden behind this one.
  if (order && sorted.map((c) => c.id).join() === order.join()) setOrder(null)
  const pinned = order
    ? [...sorted].sort((a, b) => {
        const ia = order.indexOf(a.id)
        const ib = order.indexOf(b.id)
        return (ia < 0 ? -1 : ia) - (ib < 0 ? -1 : ib)
      })
    : sorted
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))
  const splitDrag = useSplitDrag()
  if (pinned.length === 0) return null
  const onDragEnd = (e: DragEndEvent): void => {
    const from = pinned.findIndex((c) => `pin:${c.id}` === e.active.id)
    const to = pinned.findIndex((c) => `pin:${c.id}` === e.over?.id)
    if (from < 0 || to < 0 || from === to) return
    const ids = arrayMove(
      pinned.map((c) => c.id),
      from,
      to
    )
    setOrder(ids)
    void window.cove.chatReorderPinned(ids)
  }

  return (
    <div className="sidebar-pinned-shortcuts">
      <div className="pinned-section-label">Pinned</div>
      {/* Its own drag context: a pinned row is a shortcut, not the chat itself,
          so dropping it among the projects below must not move the real chat. */}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        autoScroll={SIDEBAR_AUTOSCROLL}
        modifiers={VERTICAL_ONLY}
        onDragStart={splitDrag.onDragStart}
        onDragCancel={splitDrag.onDragCancel}
        onDragEnd={(e) => {
          if (!splitDrag.landed()) onDragEnd(e)
        }}
      >
        <SortableContext
          items={pinned.map((c) => `pin:${c.id}`)}
          strategy={verticalListSortingStrategy}
        >
          {pinned.map((c) => (
            <PinnedRow
              key={c.id}
              chat={c}
              projectName={names.get(c.workspaceId) ?? ''}
              projectKind={kinds.get(c.workspaceId)}
              projectPath={paths.get(c.workspaceId)}
              // A chat from Chats has no folder to be the root of.
              isRoot={
                names.has(c.workspaceId) && isFolderRoot(byWorkspace.get(c.workspaceId) ?? [c], c)
              }
              open={
                c.id === activeChatId[c.workspaceId] &&
                (names.has(c.workspaceId)
                  ? c.workspaceId === activeWorkspaceId && overlay !== 'chats'
                  : overlay === 'chats')
              }
              live={Boolean(busy[c.id]?.generating)}
              background={(busy[c.id]?.background ?? 0) > 0}
              doing={busy[c.id]?.doing}
              unread={Boolean(unread[c.id]) || movedSinceSeen(c)}
              onOpen={() => {
                // Chats are not a project to switch to: they open where Chats does.
                if (!names.has(c.workspaceId)) {
                  selectChat(c.workspaceId, c.id)
                  window.dispatchEvent(new CustomEvent('cove:open-chats'))
                  return
                }
                setActive(c.workspaceId)
                selectChat(c.workspaceId, c.id)
              }}
            />
          ))}
        </SortableContext>
      </DndContext>
    </div>
  )
}

/** How many recent sessions show before "Show more", and the most "Show more" opens. */
const RECENTS_SHOWN = 6
const RECENTS_MAX = 30

/** One recent session: its project's icon (carrying the working / unread state), title, time, project. */
function RecentRow({
  chat,
  projectName,
  projectKind,
  projectPath
}: {
  chat: Chat
  projectName: string
  projectKind: string
  projectPath: string
}): React.JSX.Element {
  const setActive = useStore((s) => s.setActive)
  const selectChat = useStore((s) => s.selectChat)
  const unread = useStore((s) => s.unread[chat.id])
  const busy = useStore((s) => s.busy[chat.id])
  const open = useStore(
    (s) => s.activeChatId[chat.workspaceId] === chat.id && s.activeWorkspaceId === chat.workspaceId
  )
  const projectIcon = useProjectIcon(chat.workspaceId, projectPath, projectKind)
  const live = Boolean(busy?.generating)
  const background = (busy?.background ?? 0) > 0
  return (
    <button
      className={`activity-row ${open ? 'on' : ''}`}
      data-split-chat={chat.id}
      data-split-ws={chat.workspaceId}
      data-testid="recent-row"
      onClick={() => {
        setActive(chat.workspaceId)
        selectChat(chat.workspaceId, chat.id)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        window.cove.chatMenu(chat.id, chat.workspaceId, chat.cwd, chatIsUnread(chat))
      }}
    >
      <span className="activity-icon-stack">
        <ProjectIcon icon={projectIcon} kind={projectKind} size={18} />
        {live ? (
          <span className="activity-badge chat-tree-spinner" title="Working…" />
        ) : background ? (
          <span
            className="activity-badge chat-tree-bg"
            title="Background work running (e.g. a monitor)"
          />
        ) : unread || movedSinceSeen(chat) ? (
          <span className="activity-badge activity-dot unread" />
        ) : null}
      </span>
      <span className="activity-body">
        <span className="activity-top">
          <span className="activity-title">{chat.title || 'New chat'}</span>
          <span className="activity-when">{when(chat.updatedAt)}</span>
          <ChatMoreButton chat={chat} workspaceId={chat.workspaceId} />
        </span>
        <span className="activity-where">{projectName}</span>
        <NowLine live={live} doing={busy?.doing} saved={chat.now} />
      </span>
    </button>
  )
}

/**
 * Recents, under Today and Routines: the sessions you had most recently in this workspace,
 * newest first — the old Activity view, as a short list in the one sidebar.
 */
function RecentsSection(): React.JSX.Element | null {
  const tree = useStore((s) => s.tree)
  const chats = useAllChats()
  const [more, setMore] = useState(false)
  // Folded away with a click on the header, and kept that way next time.
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem('sidebar.recentsCollapsed') === '1'
  )
  const toggleCollapsed = (): void =>
    setCollapsed((v) => {
      localStorage.setItem('sidebar.recentsCollapsed', v ? '0' : '1')
      return !v
    })

  const info = new Map<string, { name: string; kind: string; path: string }>()
  for (const g of tree)
    for (const w of g.workspaces) info.set(w.id, { name: w.name, kind: w.kind, path: w.path })
  // Only chats of a project that is in the sidebar; main already limits them to this workspace.
  const all = chats
    .filter((c) => info.has(c.workspaceId))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, RECENTS_MAX)
  if (all.length === 0) return null
  const shown = more ? all : all.slice(0, RECENTS_SHOWN)
  return (
    <div className="sidebar-recents sidebar-chats sidebar-top-section" data-testid="sidebar-recents">
      {/* Headed exactly like Conductor and Chats: the same row, a small mark, the caret. */}
      <div className="sidebar-group-head tabs-head sidebar-chats-head">
        <button
          className="sidebar-chats-toggle"
          onClick={toggleCollapsed}
          aria-expanded={!collapsed}
          title={collapsed ? 'Show recents' : 'Hide recents'}
        >
          <RecentsMark />
          <span className="sidebar-group-title">Recents</span>
          <span
            className="sidebar-chats-caret"
            style={{ transform: collapsed ? 'rotate(-90deg)' : 'none' }}
          >
            <Chevron size={11} />
          </span>
          {collapsed && <span className="sidebar-chats-count">{all.length}</span>}
        </button>
      </div>
      <div className={`recents-fold ${collapsed ? 'closed' : ''}`} inert={collapsed}>
        <div className="recents-fold-inner">
          {shown.map((c) => {
            const w = info.get(c.workspaceId)!
            return (
              <RecentRow
                key={c.id}
                chat={c}
                projectName={w.name}
                projectKind={w.kind}
                projectPath={w.path}
              />
            )
          })}
          {all.length > RECENTS_SHOWN && (
            <button className="recents-more" onClick={() => setMore((m) => !m)}>
              {more ? 'Show less' : `Show more (${all.length - RECENTS_SHOWN})`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** "4m", "2h", "yesterday" — a sidebar has no room for a date. */
/**
 * Which chat a sidebar row stands for, for split view: every kind of row
 * (the project tree, a project row, a branch, Pinned, Activity) carries
 * data-split-chat and data-split-ws. The first version read only the tree's
 * own markers, so ⌘-click and drag did nothing on Pinned or Activity — most of
 * a busy sidebar (2026-10-22).
 */
function splitTileOf(el: Element | null): SplitTile | null {
  const row = el?.closest<HTMLElement>('[data-split-chat]')
  const chat = row?.dataset.splitChat
  const ws = row?.dataset.splitWs
  // '' is a project row with no conversation yet: its folder chat is made where it lands.
  if (chat === undefined || !ws) return null
  // A project of the workspace on screen, or the loose chats' home (Chats): both have windows.
  const known =
    isChatHomeWorkspace(ws) ||
    useStore.getState().tree.some((g) => g.workspaces.some((w) => w.id === ws))
  return known ? { ws, chat } : null
}

/**
 * A chat row carried out of the sidebar goes into the split (SplitLayer shows
 * where); dropped back inside, the list reorders as it always did. For any of
 * the sidebar's drag contexts. The pointer is followed directly: the drag
 * library's offsets are its own.
 */
/**
 * While a row is dragged the list scrolls up and down to follow it, never
 * sideways: the dragged row pokes past the edge, and the drag library would
 * scroll the sidebar left and right after it (`overflow-x: hidden` still lets a
 * script scroll). Nothing scrolls once the drag has left for the split.
 */
/**
 * A row carried in the sidebar moves up and down only. Following the pointer
 * sideways too, the row (and the list under it) slid left and right like a
 * page scrolling. Carried out to a window, the pill follows the pointer instead.
 */
const VERTICAL_ONLY: Modifier[] = [({ transform }) => ({ ...transform, x: 0 })]

const SIDEBAR_AUTOSCROLL = {
  threshold: { x: 0, y: 0.2 },
  canScroll: (el: Element): boolean =>
    !useStore.getState().splitDrag && el.classList.contains('sidebar-scroll')
}

function useSplitDrag(): {
  onDragStart: (e: DragStartEvent) => void
  onDragCancel: () => void
  /** At drag end: true when the chat went into the split (skip the reorder). */
  landed: () => boolean
} {
  const from = useRef<{ tile: SplitTile; at: { x: number; y: number }; off: () => void } | null>(
    null
  )
  const outside = (p: { x: number; y: number }): boolean => {
    const box = document.querySelector('aside.sidebar')?.getBoundingClientRect()
    return !!box && p.x > box.right
  }
  const stop = (): { x: number; y: number } | null => {
    const f = from.current
    from.current = null
    f?.off()
    return f?.at ?? null
  }
  return {
    onDragStart: (e) => {
      stop()
      const ev = e.activatorEvent as PointerEvent | null
      const tile = splitTileOf(ev?.target as Element | null)
      if (!tile || !ev) return
      const follow = (pe: PointerEvent): void => {
        const f = from.current
        if (!f) return
        f.at = { x: pe.clientX, y: pe.clientY }
        if (outside(f.at)) moveChatDrag(tile, pe.clientX, pe.clientY)
        else if (useStore.getState().splitDrag) cancelChatDrag()
      }
      window.addEventListener('pointermove', follow, true)
      from.current = {
        tile,
        at: { x: ev.clientX, y: ev.clientY },
        off: () => window.removeEventListener('pointermove', follow, true)
      }
    },
    onDragCancel: () => {
      stop()
      cancelChatDrag()
    },
    landed: () => {
      const p = stop()
      if (p && outside(p) && useStore.getState().splitDrag) {
        finishChatDrag(p.x, p.y)
        return true
      }
      cancelChatDrag()
      return false
    }
  }
}

/**
 * One project's Conductor row: the project's tile, its name and total, its agents as small
 * rectangles, and the one thing to look at first. Clicking the row opens the Conductor; clicking a
 * rectangle opens that agent.
 */
function ConductorRow({
  row,
  here,
  open,
  openAgent
}: {
  row: {
    workspaceId: string
    name: string
    total: number
    needsYou: number
    working: number
    waiting?: number
    idle?: number
    done?: number
    reviewing?: number
    needsFixes?: number
    later?: number
    lead?: OverviewLead
    agents?: OverviewAgent[]
    progress?: ProgressLine[]
  }
  here: boolean
  open: () => void
  openAgent: (chatId: string) => void
}): React.JSX.Element {
  const ws = useStore((s) =>
    s.tree.flatMap((g) => g.workspaces).find((w) => w.id === row.workspaceId)
  )
  const icon = useProjectIcon(row.workspaceId, ws?.path ?? '', ws?.kind ?? '')
  const mainChat = useStore((s) => s.warmChat[row.workspaceId])
  // The project's name as the tree has it now: a rename shows here at once, not at the next overview.
  const name = ws?.name ?? row.name
  const line = leadLine(row)
  // An orchestration summary, not a chat row: the name and total, the agents themselves as small
  // rectangles tinted by state (amber only for needs you; each opens its agent), and one line on
  // what to look at first: who needs you, else what runs, else the counts. The full counts and
  // each agent's progress are in the row's tooltip. A div, so the rectangles can be buttons.
  return (
    <div
      role="button"
      tabIndex={0}
      className={`sidebar-item sidebar-chat-row sidebar-conductor-row ${here ? 'active' : ''}`}
      data-testid="sidebar-conductor-row"
      data-ws={row.workspaceId}
      // The Conductor's Main carries into a split like any chat; its id is known once the card
      // was warmed (pointer over it), else the drop asks main (split-drag's folderChat).
      data-split-chat={mainChat ?? ''}
      data-split-ws={row.workspaceId}
      data-needs={row.needsYou > 0 ? '1' : undefined}
      title={`${name}: ${overviewText(row)}${progressHover(row.progress)}`}
      onClick={open}
      onPointerEnter={() => void warmConductor(row.workspaceId)}
      onContextMenu={(e) => {
        // Open Conductor · Remove Conductor… (drawn by ContextMenu, built in main).
        e.preventDefault()
        window.cove.conductorCardMenu(row.workspaceId)
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          open()
        }
      }}
    >
      <ProjectTile icon={icon} kind={ws?.kind ?? ''} className="sidebar-conductor-icon" />
      <span className="sidebar-conductor-text">
        <span className="sidebar-conductor-top">
          <span className="sidebar-conductor-name">{name}</span>
          <span className="sidebar-conductor-total" data-testid="sidebar-conductor-total">
            {row.total}
          </span>
          <button
            type="button"
            className="sidebar-conductor-more"
            data-testid="sidebar-conductor-more"
            aria-label={`More for ${name}'s Conductor`}
            title="More"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              const r = e.currentTarget.getBoundingClientRect()
              window.cove.conductorCardMenu(row.workspaceId, 'sidebar', {
                x: r.left,
                y: r.bottom + 4
              })
            }}
          >
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
              <circle cx="8" cy="8" r="1.3" fill="currentColor" />
              <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
            </svg>
          </button>
        </span>
        <span
          className={`sidebar-conductor-count ${line.kind}`}
          data-testid="sidebar-conductor-count"
        >
          {line.parts.map((p, i) => (
            <span key={p} className={i === 0 ? 'sc-label' : 'sc-rest'}>
              {p}
            </span>
          ))}
        </span>
        {/* No agents, no row for them: the words already say so (the person, 2026-12-29). */}
        {(row.total > 0 || (row.agents ?? []).length > 0) && (
          <AgentStack
            ws={row.workspaceId}
            agents={row.agents ?? []}
            total={row.total}
            openAgent={openAgent}
          />
        )}
      </span>
    </div>
  )
}

/** An icon key from the overview; one this build does not know reads as the neutral tile. */
const agentTopicOf = (k: string | undefined): AgentTopic => (isAgentTopic(k) ? k : 'default')

/** Agent cards: 20px, each starting 16px after the one before (they overlap by 4, so every icon
 *  stays whole); "+N" sits 4px after the last one and is up to 24px wide (32 = 24 + 4 + the 4 of
 *  overlap it does not have). */
const STACK = { cell: 20, step: 16, plus: 32, max: 8 }

/**
 * A project's agents as a stack of small cards, fanned left to right like a hand of cards: each
 * shows its topic icon (the same one its card in the Conductor shows) and its state: an amber ring
 * when it needs you (the only colour), a small pulsing dot when it works, a dashed edge for Later,
 * faded when done. As many as fit (at most 8), then "+N". Hover lifts one and shows its title and
 * state; a click opens that agent.
 */
function AgentStack({
  ws,
  agents,
  total,
  openAgent
}: {
  ws: string
  agents: OverviewAgent[]
  total: number
  openAgent: (chatId: string) => void
}): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setWidth(el.clientWidth)
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => setWidth(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const count = Math.max(total, agents.length)
  const shown = width ? stripFit(count, width, STACK) : Math.min(count, STACK.max)
  const visible = agents.slice(0, shown)
  const more = count - visible.length
  return (
    <span ref={ref} className="sc-stack" data-testid="sidebar-conductor-strip">
      {visible.map((a, i) => (
        <button
          key={a.chatId}
          type="button"
          tabIndex={-1}
          className={`sc-card ${stripKind(a.state)}`}
          style={{ zIndex: visible.length - i }}
          data-testid="sidebar-conductor-agent"
          data-split-chat={a.chatId}
          data-split-ws={ws}
          data-state={a.state}
          title={`${titleWithoutKey(a.title).trim() || a.title.trim() || 'Untitled'} — ${stripStateWord(a.state)}`}
          aria-label={`${a.title} (${stripStateWord(a.state)})`}
          onClick={(e) => {
            e.stopPropagation()
            openAgent(a.chatId)
          }}
        >
          <AgentIcon topic={agentTopicOf(a.icon)} size={20} glyph={12} named={false} />
        </button>
      ))}
      {more > 0 && <span className="sc-plus">+{more}</span>}
    </span>
  )
}

/** The Conductor's mark: a root with three agents branching off it, as the agents list draws it. */
function RecentsMark(): React.JSX.Element {
  return (
    <svg
      className="sidebar-conductor-mark"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      // Drawn at the left of its slot, so every mark starts on the icon column.
      preserveAspectRatio="xMinYMid meet"
      aria-hidden
    >
      <circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.1" />
      <path
        d="M6 3.4V6l1.7 1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ConductorMark(): React.JSX.Element {
  return (
    <svg
      className="sidebar-conductor-mark"
      width="12"
      height="12"
      viewBox="0 0 12 12"
      // Drawn at the left of its slot, so every mark starts on the icon column.
      preserveAspectRatio="xMinYMid meet"
      aria-hidden
    >
      <circle cx="2.4" cy="6" r="1.7" fill="currentColor" />
      <path
        d="M4.1 6h1.4M5.5 6c0-2.6 1-3.4 3.2-3.4M5.5 6c0 2.6 1 3.4 3.2 3.4M5.5 6h3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <circle cx="10.1" cy="2.6" r="1.1" fill="currentColor" />
      <circle cx="10.1" cy="6" r="1.1" fill="currentColor" />
      <circle cx="10.1" cy="9.4" r="1.1" fill="currentColor" />
    </svg>
  )
}

/**
 * The Conductor section before any Conductor exists: what it is, and Start Conductor. For someone
 * who has never started one this is a small card, shown until they dismiss it (×) or start one;
 * after that a single quiet "Start Conductor" line, so the way in is still where it lives.
 */
/** True while there is no project, tab or group to work in yet: the sidebar's sections read as calm invitations. */
function useNoProject(): boolean {
  const tree = useStore((s) => s.tree)
  return tree.every(
    (g) => (g.name === FLAT_GROUP || g.name === TABS_GROUP) && g.workspaces.length === 0
  )
}

function useStartConductor(): {
  start: () => Promise<void>
  busy: boolean
  choosing: boolean
  setChoosing: (v: boolean | ((x: boolean) => boolean)) => void
  projects: ReturnType<typeof folderProjects>
  activeId: string | null | undefined
} {
  const tree = useStore((s) => s.tree)
  const activeId = useStore((s) => s.activeWorkspaceId)
  const projects = folderProjects(tree)
  const [choosing, setChoosing] = useState(false)
  const [busy, setBusy] = useState(false)
  const start = async (): Promise<void> => {
    const here = projects.find((p) => p.id === activeId)
    const only = projects.length === 1 ? projects[0] : null
    const target = here ?? only
    if (target) return askStartConductor(target.id)
    if (projects.length > 1) return setChoosing((v) => !v)
    if (busy) return
    setBusy(true)
    try {
      const p = await addFolderProject()
      if (p) askStartConductor(p.id)
    } finally {
      setBusy(false)
    }
  }
  return { start, busy, choosing, setChoosing, projects, activeId }
}

function ConductorEmpty(): React.JSX.Element {
  const noProject = useNoProject()
  // With no project yet the hint card is a quiet line and one sentence instead (calm, complete).
  const [cardOpen, setCard] = useState(() => conductorHintOpen())
  const card = cardOpen && !noProject
  const { start, busy, choosing, setChoosing, projects, activeId } = useStartConductor()
  const startButton = (cls: string): React.JSX.Element => (
    <button
      className={cls}
      onClick={() => void start()}
      disabled={busy}
      aria-expanded={
        projects.length > 1 && !projects.some((p) => p.id === activeId) ? choosing : undefined
      }
      data-testid="sidebar-conductor-start"
    >
      {card ? 'Start Conductor' : '+ Start Conductor'}
    </button>
  )
  return (
    <div className="sidebar-chats sidebar-conductor sidebar-top-section" data-testid="sidebar-conductor-empty">
      <div className="sidebar-group-head tabs-head sidebar-chats-head">
        <span className="sidebar-chats-toggle as-label">
          <ConductorMark />
          <span className="sidebar-group-title">Conductor</span>
        </span>
      </div>
      {card ? (
        <div className="scs-empty" data-testid="sidebar-conductor-hint">
          <button
            className="scs-close"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => {
              dismissConductorHint()
              setCard(false)
              setChoosing(false)
            }}
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M2 2l6 6M8 2 2 8"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          </button>
          <b>{CONDUCTOR_HEADLINE}</b>
          <span>
            Describe a goal. It starts agents that work in parallel and asks you only for decisions.
          </span>
          {startButton('scs-start')}
        </div>
      ) : (
        <>
          {startButton('scs-line')}
          {noProject && (
            <span className="sqc-hint">
              A team of agents for one project: you pick its folder first.
            </span>
          )}
        </>
      )}
      {choosing && (
        <ul className="scs-choose" aria-label="Start a Conductor for">
          {projects.slice(0, 8).map((p) => (
            <li key={p.id}>
              <button
                onClick={() => {
                  setChoosing(false)
                  askStartConductor(p.id)
                }}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/**
 * Under Today and Routines: the Conductors you have started, one row per project. Pick one to open
 * its Main chat with the Sessions beside it. Nothing shows until a Conductor exists.
 */
function ConductorSection(): React.JSX.Element | null {
  const [rows, setRows] = useState<
    {
      workspaceId: string
      name: string
      mainChatId: string
      total: number
      needsYou: number
      working: number
      waiting?: number
      idle?: number
      done?: number
      later?: number
      agents?: OverviewAgent[]
      lead?: OverviewLead
      progress?: ProgressLine[]
    }[]
  >([])
  const [open, setOpen] = useState(true)
  const [choosing, setChoosing] = useState(false)
  // No Conductor yet is only known once the overview has answered (no empty state flashing first).
  const [loaded, setLoaded] = useState(false)
  const activeId = useStore((s) => s.activeWorkspaceId)
  const activeChat = useStore((s) => s.activeChatId)
  const tree = useStore((s) => s.tree)
  // Drag a card to reorder (or ⌃⌥⌘↑/↓, which sends `cove:conductor-order`); main keeps the order.
  const applyNewOrder = useCallback((order: string[]): void => {
    setRows((rs) => applyOrder(rs, order, (x) => x.workspaceId))
    void window.cove.conductorReorder(order).catch(() => false)
  }, [])
  const { listRef, onPointerDown, slideTo, justSet } = useConductorReorder(
    rows.map((r) => r.workspaceId),
    applyNewOrder
  )
  useEffect(() => {
    let alive = true
    let last = ''
    const load = (): void => {
      if (document.hidden) return
      window.cove
        .conductorOverview()
        .then((r) => {
          // An order the person just set wins over an answer that left before it was saved.
          const mine = justSet()
          if (mine) r = applyOrder(r, mine, (x) => x.workspaceId)
          if (alive) setLoaded(true)
          const json = JSON.stringify(r)
          if (!alive || json === last) return
          last = json
          setRows(r)
        })
        .catch(() => undefined)
    }
    load()
    // The overview covers every project: at most one read a second and a half however fast the
    // agents stream (a burst becomes one trailing read).
    let held: number | null = null
    let lastAt = 0
    const soon = (): void => {
      const wait = lastAt + 1500 - Date.now()
      if (wait <= 0) {
        lastAt = Date.now()
        load()
      } else if (held === null) {
        held = window.setTimeout(() => {
          held = null
          lastAt = Date.now()
          load()
        }, wait)
      }
    }
    const offPush = window.cove.onConductorChanged(soon)
    const off = (): void => {
      offPush()
      if (held !== null) window.clearTimeout(held)
    }
    // Changes are pushed (conductor:changed); this is a safety net, never while nobody can see it.
    const stop = visiblePoll(load, 30_000)
    return () => {
      alive = false
      off()
      stop()
    }
  }, [tree, justSet])
  useEffect(() => {
    const on = (e: Event): void => {
      const order = (e as CustomEvent<{ order?: string[] }>).detail?.order
      if (Array.isArray(order)) slideTo(order)
    }
    window.addEventListener('cove:conductor-order', on)
    return () => window.removeEventListener('cove:conductor-order', on)
  }, [slideTo])
  if (rows.length === 0) return loaded ? <ConductorEmpty /> : null
  const have = new Set(rows.map((r) => r.workspaceId))
  const without = folderProjects(tree).filter((p) => !have.has(p.id))
  const needs = rows.reduce((n, r) => n + r.needsYou, 0)
  return (
    <div
      ref={listRef}
      className="sidebar-chats sidebar-conductor sidebar-top-section"
      data-testid="sidebar-conductor"
      onPointerDown={open ? onPointerDown : undefined}
    >
      {/* A section of its own, headed exactly like Chats and Projects. */}
      <div className="sidebar-group-head tabs-head sidebar-chats-head">
        <button
          className="sidebar-chats-toggle"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={`Conductor${needs > 0 ? `, ${needs} ${needs === 1 ? 'agent needs' : 'agents need'} you` : ''}`}
          title={open ? 'Hide the Conductors' : 'Show the Conductors'}
        >
          <span className="sidebar-conductor-line">
            <ConductorMark />
            <span className="sidebar-group-title">Conductor</span>
            <span
              className="sidebar-chats-caret"
              style={{ transform: open ? 'none' : 'rotate(-90deg)' }}
            >
              <Chevron size={11} />
            </span>
            {!open && <span className="sidebar-chats-count">{rows.length}</span>}
          </span>
        </button>
        {without.length > 0 && (
          <span className="sidebar-head-actions">
            <button
              className="group-add"
              title="Start another Conductor"
              aria-label="Start another Conductor"
              aria-expanded={without.length > 1 ? choosing : undefined}
              data-testid="sidebar-conductor-add"
              onClick={() =>
                without.length === 1 ? askStartConductor(without[0].id) : setChoosing((v) => !v)
              }
            >
              <svg
                viewBox="0 0 16 16"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              >
                <path d="M8 3v10M3 8h10" />
              </svg>
            </button>
          </span>
        )}
      </div>
      {choosing && without.length > 1 && (
        <ul className="scs-choose" aria-label="Start a Conductor for">
          {without.slice(0, 8).map((p) => (
            <li key={p.id}>
              <button
                onClick={() => {
                  setChoosing(false)
                  askStartConductor(p.id)
                }}
              >
                {p.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      {open &&
        rows.map((r) => {
          const here = r.workspaceId === activeId && activeChat[r.workspaceId] === r.mainChatId
          return (
            <ConductorRow
              key={r.workspaceId}
              row={r}
              here={here}
              open={() => void openConductor(r.workspaceId)}
              openAgent={(chatId) => void openConductor(r.workspaceId, chatId)}
            />
          )
        })}
    </div>
  )
}

export function Sidebar({ pagesCovered = false }: { pagesCovered?: boolean }): React.JSX.Element {
  const sidebarKey = useSidebarKey()
  const tree = useStore((s) => s.tree)
  const needsYouCount = useStore((s) => s.guardrailAsks.length)
  // Routines whose last run failed, across every project: unattended runs fail unseen.
  const failedRoutines = useStore((s) =>
    Object.values(s.routines).reduce(
      (n, list) => n + list.filter((r) => r.enabled && r.lastRunStatus === 'error').length,
      0
    )
  )
  const overlay = useStore((s) => s.overlay)
  const visiblePage = pagesCovered ? null : overlay
  const refresh = useStore((s) => s.refresh)
  const addGroup = useStore((s) => s.addGroup)
  const setActive = useStore((s) => s.setActive)
  const addWorkspace = useStore((s) => s.addWorkspace)
  const tabsGroup = tree.find((g) => g.name === TABS_GROUP)
  // Made on first run, so it is normally right there; an older install gets
  // one the moment it is needed (adding a project, or dropping one here).
  const flatGroup = tree.find((g) => g.name === FLAT_GROUP) ?? {
    id: '',
    name: FLAT_GROUP,
    color: '',
    collapsed: 0,
    position: 0,
    workspaces: []
  }
  // The old Activity | Projects switch is gone; clear what it saved.
  useEffect(() => {
    localStorage.removeItem('cove.sidebarMode')
  }, [])

  const [namingGroup, setNamingGroup] = useState(false)
  const newTab = async (): Promise<void> => {
    // Opening a tab shouldn't require choosing a project type first — that's
    // the whole point of the section.
    let gid = tabsGroup?.id
    if (!gid) {
      const next = await window.cove.createGroup(TABS_GROUP)
      gid = next.find((g) => g.name === TABS_GROUP)?.id
    }
    if (!gid) return
    const created = await window.cove.createBrowserWorkspace(gid, 'New Tab')
    // A tab is a browser first — open it filling the pane, not in the simulated
    // desktop card (that's for previewing sites at devices, not for browsing).
    localStorage.setItem(`viewport:${created.workspaceId}`, 'none')
    await refresh()
    setActive(created.workspaceId)
  }
  const moveWorkspace = useStore((s) => s.moveWorkspace)
  const moveGroup = useStore((s) => s.moveGroup)
  const moveChat = useStore((s) => s.moveChat)
  const moveChatOut = useStore((s) => s.moveChatOut)
  // Chats' own workspace is made on demand in main, so ask for it at the drop
  // rather than holding an id that may not exist yet.
  const takeChatOutOfProject = async (chatId: string): Promise<void> => {
    const home = await window.cove.desktopChatHome?.()
    if (!home) return
    const moved = await moveChatOut(chatId, home.workspaceId)
    // A chat in its own worktree stays put: its branch lives with the project.
    if (!moved) return
    window.dispatchEvent(new CustomEvent('cove:open-chats'))
  }
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }))

  useEffect(() => {
    refresh()
  }, [refresh])

  const splitDrag = useSplitDrag()
  const { onDragStart, onDragCancel } = splitDrag
  const onDragEnd = (e: DragEndEvent): void => {
    if (splitDrag.landed()) return
    const activeId = String(e.active.id)
    const overId = e.over?.id ? String(e.over.id) : null
    if (!overId || overId === activeId) return

    // A conversation dropped on another conversation in the same project.
    if (activeId.startsWith('chat:') && overId.startsWith('chat:')) {
      void moveChat(activeId.slice('chat:'.length), overId.slice('chat:'.length))
      return
    }
    // A conversation dropped on Chats: out of its project it comes.
    if (activeId.startsWith('chat:') && overId === CHATS_DROP_ID) {
      void takeChatOutOfProject(activeId.slice('chat:'.length))
      return
    }
    // A conversation makes no sense anywhere else in this sidebar.
    if (activeId.startsWith('chat:') || overId.startsWith('chat:')) return

    const locate = (id: string): { groupId: string; index: number } | null => {
      for (const g of tree) {
        const index = g.workspaces.findIndex((w) => w.id === id)
        if (index >= 0) return { groupId: g.id, index }
      }
      return null
    }

    // Reordering a whole group (dragged the group header).
    if (activeId.startsWith('gdrag:')) {
      const gid = activeId.slice('gdrag:'.length)
      const targetGroupId = overId.startsWith('group:')
        ? overId.slice('group:'.length)
        : (locate(overId)?.groupId ?? null)
      if (!targetGroupId || targetGroupId === gid) return
      const srcIndex = tree.findIndex((g) => g.id === gid)
      const dstIndex = tree.findIndex((g) => g.id === targetGroupId)
      moveGroup(gid, srcIndex < dstIndex ? dstIndex - 1 : dstIndex)
      return
    }

    const src = locate(activeId)
    if (!src) return

    // Dropped on a group's empty area → append to that group.
    if (overId.startsWith('group:')) {
      const toGroupId = overId.slice('group:'.length)
      const group = tree.find((g) => g.id === toGroupId)
      moveWorkspace(activeId, toGroupId, group?.workspaces.length ?? 0)
      return
    }

    // Dropped on a specific row → insert before it. When reordering down within
    // the same group, removing the item first shifts the target left by one.
    const dst = locate(overId)
    if (!dst) return
    const sameGroup = dst.groupId === src.groupId
    const toIndex = sameGroup && src.index < dst.index ? dst.index - 1 : dst.index
    moveWorkspace(activeId, dst.groupId, toIndex)
  }

  /**
   * ↑/↓ open the previous / next session, in the order the sidebar shows them
   * (pinned, chats, projects and their branches) — only while the sidebar has
   * the keyboard, never while typing in a field (a rename, the search box).
   * The row you last clicked is where it counts from; otherwise the open one.
   */
  const asideRef = useRef<HTMLElement>(null)
  const cursorRow = useRef<HTMLElement | null>(null)
  const onSidebarKeyDown = (e: React.KeyboardEvent<HTMLElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    if (cmdKey(e) || ctrlKey(e) || e.altKey || e.shiftKey) return
    const t = e.target as HTMLElement
    if (t.closest('input, textarea, select, [contenteditable="true"]')) return
    const aside = asideRef.current
    if (!aside) return
    const rows = [...aside.querySelectorAll<HTMLElement>(SESSION_ROW)].filter(
      (r) => r.offsetParent !== null && !r.classList.contains('disabled')
    )
    if (!rows.length) return
    e.preventDefault()
    let at = cursorRow.current ? rows.indexOf(cursorRow.current) : -1
    if (at < 0) at = rows.findIndex((r) => r.matches(SESSION_ROW_OPEN))
    const next =
      rows[
        at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1)))
      ]
    if (!next || next === rows[at]) return
    cursorRow.current = next
    next.click()
    next.scrollIntoView({ block: 'nearest' })
    // Opening a session must not take the keyboard away from here.
    aside.focus({ preventScroll: true })
  }

  // The sidebar never sits scrolled sideways. Whatever tries it (a dragged
  // row past the edge, a row scrolled into view), it snaps straight back.
  useEffect(() => {
    const aside = asideRef.current
    if (!aside) return
    const back = (e: Event): void => {
      const el = e.target
      if (el instanceof HTMLElement && el.scrollLeft !== 0) el.scrollLeft = 0
    }
    aside.addEventListener('scroll', back, true)
    return () => aside.removeEventListener('scroll', back, true)
  }, [])

  return (
    <aside
      className="sidebar"
      ref={asideRef}
      // Focusable, so a click anywhere in it puts the keyboard here: ↑/↓ then
      // walk the sessions (see onSidebarKeyDown).
      tabIndex={-1}
      onMouseDownCapture={(e) => {
        const row = (e.target as HTMLElement).closest<HTMLElement>(SESSION_ROW)
        if (row) cursorRow.current = row
      }}
      // A row the drag library does not move (a folder of repos' chats, a
      // branch) can still be carried into the window: follow the pointer from
      // here, and once it leaves the sidebar it is a split drag.
      onPointerDownCapture={(e) => {
        if (e.button !== 0 || cmdKey(e) || e.altKey || ctrlKey(e) || e.shiftKey) return
        const row = (e.target as HTMLElement).closest<HTMLElement>('[data-split-chat]')
        if (!row || row.hasAttribute('aria-roledescription')) return
        if ((e.target as HTMLElement).closest('input, button:not([data-split-chat])')) return
        const tile = splitTileOf(row)
        if (!tile) return
        const aside = asideRef.current
        let carried = false
        const move = (ev: PointerEvent): void => {
          const box = aside?.getBoundingClientRect()
          if (box && ev.clientX > box.right) {
            carried = true
            moveChatDrag(tile, ev.clientX, ev.clientY)
          } else if (carried) cancelChatDrag()
        }
        const up = (ev: PointerEvent): void => {
          window.removeEventListener('pointermove', move, true)
          window.removeEventListener('pointerup', up, true)
          if (!useStore.getState().splitDrag) return
          finishChatDrag(ev.clientX, ev.clientY)
          // The release ends over the window, not the row; no click follows.
        }
        window.addEventListener('pointermove', move, true)
        window.addEventListener('pointerup', up, true)
      }}
      // ⌘-click or ⌥-click a conversation (⌥ as in Arc): open it in a window
      // beside the one on screen, rather than instead of it.
      onClickCapture={(e) => {
        if (!(cmdKey(e) || e.altKey)) return
        const tile = splitTileOf(e.target as Element)
        if (!tile) return
        e.preventDefault()
        e.stopPropagation()
        if (tile.chat) useStore.getState().openBeside(tile.ws, tile.chat)
        else
          void folderChat(tile.ws).then((chat) => {
            if (chat) useStore.getState().openBeside(tile.ws, chat)
          })
      }}
      onKeyDown={onSidebarKeyDown}
    >
      <div className="sidebar-drag-region" />
      {/* Top left, like a profile (the person's pick, 2026-12-22). */}
      <WorkspaceSwitcher />
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        // No scrolling the list while a chat is carried out into the window:
        // the pointer past the sidebar's edge read as "scroll", and the list
        // slid out of view under the drag.
        autoScroll={SIDEBAR_AUTOSCROLL}
        modifiers={VERTICAL_ONLY}
        onDragStart={onDragStart}
        onDragCancel={onDragCancel}
        onDragEnd={onDragEnd}
      >
        <div className="sidebar-scroll">
          <nav className="sidebar-top-nav" aria-label="Workspace pages">
            <button
              className={`sidebar-dash-row ${visiblePage === 'today' ? 'on' : ''}`}
              aria-current={visiblePage === 'today' ? 'page' : undefined}
              onClick={() => window.dispatchEvent(new CustomEvent('cove:open-today'))}
            >
              <svg
                className="sidebar-dash-icon"
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              >
                <circle cx="8" cy="8" r="3" />
                <path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1" />
              </svg>
              Today
              {needsYouCount > 0 && (
                <span className="sidebar-dash-badge">{needsYouCount} needs you</span>
              )}
            </button>
            <button
              className={`sidebar-dash-row ${visiblePage === 'routines' ? 'on' : ''}`}
              data-testid="sidebar-routines"
              aria-current={visiblePage === 'routines' ? 'page' : undefined}
              onClick={() => window.dispatchEvent(new CustomEvent('cove:open-routines'))}
            >
              <svg
                className="sidebar-dash-icon"
                viewBox="0 0 16 16"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M13.5 8a5.5 5.5 0 1 1-1.8-4.1" />
                <path d="M13.8 2.2v3h-3" />
                <path d="M8 5v3l2 1.2" />
              </svg>
              Routines
              {failedRoutines > 0 && (
                <span className="sidebar-dash-badge">{failedRoutines} failed</span>
              )}
            </button>
            <AppsRow covered={pagesCovered} />
          </nav>
          <RecentsSection />
          <ConductorSection />
          {/* Under Today: the fixed way in first, then what you made. */}
          <SplitsSection />
          <PinnedShortcuts />
          <FavoritesSection />
          <ChatsSection />
          {
            <>
              {/* One section for everything you work in: open tabs first (their
              favicons set them apart), then projects. It used to be two — a
              Browse header that, with no tabs open, sat straight on top of the
              projects and made them read as browse items. The two ways to add
              something are now two buttons on the one header. */}
              <div className="sidebar-group">
                <div className="sidebar-group-head tabs-head" data-testid="projects-head">
                  <span className="sidebar-group-title">Projects</span>
                  <span className="sidebar-head-actions">
                    <button className="group-add" title="New tab" onClick={() => void newTab()}>
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.3"
                      >
                        <circle cx="8" cy="8" r="6.2" />
                        <path d="M1.8 8h12.4M8 1.8c1.7 1.8 2.5 3.9 2.5 6.2S9.7 12.4 8 14.2M8 1.8C6.3 3.6 5.5 5.7 5.5 8s.8 4.4 2.5 6.2" />
                      </svg>
                    </button>
                    {/* Up here with the other ways to add something; it was a row
                    of its own at the foot of the sidebar. */}
                    <button
                      className="group-add"
                      title="New group"
                      onClick={() => setNamingGroup(true)}
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.3"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      >
                        <rect x="2" y="5.2" width="9.6" height="8.6" rx="1.6" />
                        <path d="M4.6 3h7.8a1.6 1.6 0 0 1 1.6 1.6v6.6" />
                        <path d="M6.8 7.4v4.2M4.7 9.5h4.2" />
                      </svg>
                    </button>
                    <button
                      className="group-add"
                      title="Add a project"
                      onClick={() => addWorkspace(flatGroup.id)}
                    >
                      <svg
                        width="14"
                        height="14"
                        viewBox="0 0 16 16"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.3"
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      >
                        <path d="M1.8 4.2a1 1 0 0 1 1-1h3.4l1.4 1.6h5.6a1 1 0 0 1 1 1v6.9a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1z" />
                        <path d="M8 7.3v4M6 9.3h4" />
                      </svg>
                    </button>
                  </span>
                </div>
              </div>
              {/* Groups first, like folders above loose files: under the tabs
              and ungrouped projects a new one was off the bottom of the list. */}
              {tree
                .filter((g) => g.name !== TABS_GROUP && g.name !== FLAT_GROUP)
                .map((group) => (
                  <GroupSection key={group.id} group={group} />
                ))}
              <div className="sidebar-loose">
                {(tabsGroup?.workspaces ?? []).map((ws, i) => (
                  <WorkspaceRow key={ws.id} ws={ws} index={i} />
                ))}
                <FlatProjects group={flatGroup} />
              </div>
              <ArchivedRow on={overlay === 'archived'} />
            </>
          }
        </div>
      </DndContext>
      {namingGroup && (
        <NewGroupDialog
          onClose={() => setNamingGroup(false)}
          onCreate={(name) => {
            setNamingGroup(false)
            void addGroup(name)
          }}
        />
      )}
      {/* The sidebar's own sticky foot ("make the bottom part nicer… like its own nice sticky
          bottom"): one calm panel with usage, Settings and hide. Always in reach, never scrolled away
          with the list. */}
      <div className="sidebar-dock" data-testid="sidebar-dock">
        <div className="sidebar-footer">
          <UsageFooter />
          <button
            className="sidebar-settings"
            title="Settings"
            onClick={() => window.dispatchEvent(new CustomEvent('cove:open-settings'))}
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          </button>
          <button
            className="sidebar-settings"
            title={`Hide sidebar (${sidebarKey.label})`}
            onClick={() => window.dispatchEvent(new CustomEvent('cove:toggle-sidebar'))}
          >
            <svg
              viewBox="0 0 24 24"
              width="15"
              height="15"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
            >
              <path d="M4 4.5v15M21 12H9M15 6l-6 6 6 6" />
            </svg>
          </button>
        </div>
      </div>
    </aside>
  )
}

/**
 * Archived, at the foot of the list: the way to archived chats (ArchivedView). Shown only while
 * something is archived in this workspace, with how many.
 */
function ArchivedRow({ on }: { on: boolean }): React.JSX.Element | null {
  const [count, setCount] = useState(0)
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void Promise.all([
        window.cove.chatArchivedList?.() ?? [],
        window.cove.projectArchivedList?.() ?? []
      ]).then(([chats, projects]) => {
        if (alive) setCount(chats.length + projects.length)
      })
    }
    load()
    const off = window.cove.onChatArchived?.(load)
    const offProj = window.cove.onProjectArchived?.(load)
    const offTree = window.cove.onProjectsChanged?.(load)
    return () => {
      alive = false
      off?.()
      offProj?.()
      offTree?.()
    }
  }, [])
  if (count === 0 && !on) return null
  return (
    <button
      className={`sidebar-dash-row sidebar-archived-row ${on ? 'on' : ''}`}
      data-testid="sidebar-archived"
      onClick={() => window.dispatchEvent(new CustomEvent('cove:open-archived'))}
    >
      <span className="sidebar-dash-icon" style={{ display: 'inline-flex' }}>
        <ArchiveGlyph />
      </span>
      Archived
      {count > 0 && <span className="sidebar-dash-count">{count}</span>}
    </button>
  )
}

/** A chat row's hover ⋯: the same menu as its right-click (Archive, Pin, Move…), under the button. */
function ChatMoreButton({
  chat,
  workspaceId
}: {
  chat: Chat
  workspaceId: string
}): React.JSX.Element {
  return (
    <span
      role="button"
      tabIndex={0}
      className="chat-row-more"
      title="More"
      aria-label={`More for ${chat.title || 'New chat'}`}
      data-testid="chat-row-more"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation()
        e.preventDefault()
        window.cove.chatMenu(chat.id, workspaceId, chat.cwd, chatIsUnread(chat))
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        e.stopPropagation()
        window.cove.chatMenu(chat.id, workspaceId, chat.cwd, chatIsUnread(chat))
      }}
    >
      ⋯
    </span>
  )
}

/** Asks what to call a new group, before it is made. */
function NewGroupDialog({
  onClose,
  onCreate
}: {
  onClose: () => void
  onCreate: (name: string) => void
}): React.JSX.Element {
  const [name, setName] = useState('')
  const ok = name.trim().length > 0
  return createPortal(
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <form
        className="new-project new-group"
        role="dialog"
        aria-label="New group"
        onSubmit={(e) => {
          e.preventDefault()
          if (ok) onCreate(name.trim())
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose()
        }}
      >
        <h2 className="new-project-title">New group</h2>
        <p className="new-project-sub">Name it, then drag projects into it.</p>
        <input
          className="signins-filter"
          placeholder="Group name"
          value={name}
          maxLength={60}
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
        <div className="signins-actions">
          <button type="button" className="signins-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="signins-primary" disabled={!ok}>
            Create
          </button>
        </div>
      </form>
    </div>,
    document.body
  )
}
