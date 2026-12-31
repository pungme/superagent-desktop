import { cmdKey, ctrlKey } from '../lib/platform'
import { visiblePoll } from '../lib/sight'
import { useBottomFade } from '../lib/list-fade'
import { pickOf, useLiveStoreShallow } from '../lib/use-live-store'
import { useMotionBudget } from '../lib/conductor-motion'
import { useCardMotion } from '../lib/card-motion'
import './card-motion.css'
import { ProgressPill } from './AgentProgress'
import { AgentStateMenu } from './AgentStateMenu'
import { KeepChip } from './KeepChip'
import { ConductorCardAsk } from './ConductorCardAsk'
import './conductor-compact.css'
import './conductor-wires.css'
import { useWireSnap } from '../lib/wire-snap'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ConductorState } from '../../../preload'
import { AgentIcon } from './AgentIcon'
import { AGENT_REF_MIME, agentChip, setDraggedAgent } from '../lib/agent-chips'
import { AgentRef, refColumn } from './AgentRef'
import { ReviewChip, ReviewNote } from './ReviewChip'
import { reviewNote } from '../../../shared/conductor-review'
import { NudgeChip } from './NudgeChip'
import { SleepHint } from './SleepHint'
import { BrowsingHint } from './MiniBrowser'
import { ApprovalLine, ApprovalWhat, HeldNote, TurnTrust } from './ApprovalAsk'
import {
  agentTopic,
  isAgentTopic,
  groupSessions,
  groupOf,
  isQueued,
  GROUP_LABEL,
  isReviewed,
  reviewFailed,
  sentBackLine,
  stateLabel,
  stateLabelShort,
  stateTip,
  stateTone,
  shortWhy,
  LONG_WHY_MAX,
  nudgeChip,
  humanApproval,
  sameLine,
  orderAgents,
  activityAt,
  filterCounts,
  waitingReasons,
  FILTER_EMPTY,
  FILTER_LABEL,
  ticketLabel,
  agentRef,
  titleWithoutKey,
  unmergedTitle,
  type ConductorSession
} from '../../../shared/conductor'
import { useStore, useOverlayLock } from '../state'
import { RunningMini, RunningCount } from './RunningMini'
import { countFromWhy, fromWhat, type RunningItem } from '../../../shared/running-mini'
import { when } from '../lib/relative-time'
import { SessionInspector } from './SessionInspector'
import { MacStatus } from './MacStatus'
import './mac-load.css'
import { slotPill } from '../../../shared/conductor-load'
import { fleetOrder } from '../lib/agent-fleet'
import { AgentThumbs, openAgentImage } from './AgentThumbs'
import { SimThumb } from './SimThumb'
import { SimModalHost } from './SimulatorFloat'
import { takePendingInspect } from '../lib/open-conductor'
import { FIND_AGENTS, OPEN_SEARCH } from '../lib/app-shortcuts'
import { Lightbox, type Shown } from './ChatImages'
import { pathGallery, type ChatImageRef } from '../../../shared/chat-images'
import { galleryOf, summaryLine } from '../../../shared/agent-images'
import { CleanupPreview, ConductorCleanupNotices } from './ConductorCleanup'
import { deleteAllClosed, useHiddenAgents } from '../lib/bulk-delete'
import { closedRuleLine, deletesLabel } from '../../../shared/conductor-cleanup'
import { askSettingFocus } from '../lib/settings-focus'
import './agent-limit.css'
import './agent-cards.css'
import './agent-state-menu.css'
import './agent-stopped.css'
import './agent-groups.css'
import { AgentGroupMenu, type GroupMenuTarget } from './AgentGroupMenu'
import {
  orderedGroups,
  sectionOf,
  type AgentGroup,
  type ListSection
} from '../../../shared/agent-groups'
import { formatReset } from '../../../shared/account-limits'
import './agent-state.css'
import { AgentFilters } from './AgentFilters'
import { CardDetails } from './ConductorCardDetails'
import { useSeenWhileExpanded } from '../lib/use-seen-expanded'
import { useCardDetails } from '../lib/card-details'
import { createHoverIntent, type HoverIntent } from '../lib/hover-intent'
import { HoverPeek, PeekPicture } from './HoverPeek'
import { CardComposer, type CardSent } from './CardComposer'
import { holdPlace, tailWithSent, type HeldPlace } from '../lib/card-composer'
import { useSectionLinger } from '../lib/use-section-linger'
import { lingerPlace } from '../../../shared/section-linger'
import { cardLine, sameText, slotWords } from '../../../shared/agent-card'
import { useAgentFilter } from '../lib/agent-filter'
import { announceAnswered, announceUnanswered, onAnswered } from '../lib/permission-answered'
import { PermissionButtons } from './PermissionButtons'
import { foldAsk, isFolded, pruneAskFolds, useAskFolds } from '../lib/ask-collapse'
import { stepClamped } from '../../../shared/shortcut-sheet'
import {
  cmdOnly,
  isComposer,
  isConductorComposer,
  isDockedComposer,
  isEditable,
  isEmptyComposer,
  overlayOpen,
  plain
} from '../lib/keyboard'
import './keyboard.css'
import { DeleteAgentButton } from './DeleteAgentButton'
import { MatchText } from './MatchText'
import {
  answerDone,
  HOLD_MS,
  requestKey,
  SENT_MS,
  withAnswer,
  type AnsweredView,
  type CardAnswer
} from '../lib/card-answer'

interface Pulse {
  id: number
  dir: 'send' | 'back'
  /** Down the spine from the source to the card's row, then across to its dot (px). */
  y: number
  x: number
  /** Where it starts: the source's row, the spine's centre, the source's centre (tree px). */
  y0: number
  sp: number
  nx: number
  dur: number
  delay: number
  color: string
}
const STATUS_COLOR: Record<string, string> = {
  working: '#5b8def',
  'needs-you': '#e0912f',
  done: '#3ecf8e',
  idle: '#8b8f99'
}

/** Cards drawn in the frame a filter is picked; the rest follow in the next. */
const FIRST_CARDS = 40
/** How long the list's order holds after the arrows last moved the selection. */
const KEYS_HOLD_MS = 2500
// A slim row's hover peek: shown after this rest, kept this long after the pointer leaves.
const PEEK_SHOW_MS = 400
const PEEK_HIDE_MS = 200

/** Each project's last Conductor answer, shared by the full list and the compact column. */
const lastStates = new Map<string, { state: ConductorState | null; json: string }>()

/**
 * A project's Conductor: the Main chat you keep writing to, and the worker sessions it has
 * started and routes to. Here you see them, open one to read or answer it, connect a chat that
 * was not started by Main, close or let one go, and choose how Main routes (Confirm or Auto).
 * Plan: .superagent/cto-mode/plan.md.
 */
/** A slim row's chip under its group label: the reason only, or null for a plain state. */
function slimReason(s: ConductorSession): string | null {
  if (s.queued) return 'Queued'
  if (s.slot?.state === 'waiting') return 'Build slot'
  const g = groupOf(s)
  // A finished review: "Problems found", "Passed with notes" (the title already says Review).
  const found = g === 'done' ? /^Reviewed · (.+)$/.exec(stateLabel(s))?.[1] : undefined
  if (found) return found[0].toUpperCase() + found.slice(1)
  if (g === 'idle') {
    const w = s.stateWhy?.trim()
    return !w || /^(?:not finished|no report(?: yet)?)$/i.test(w)
      ? 'No report'
      : w[0].toUpperCase() + w.slice(1)
  }
  const why =
    g === 'waiting' ? shortWhy(s.stateWhy) : g === 'done' || g === 'ready' ? s.stateWhy?.trim() : ''
  return why ? why[0].toUpperCase() + why.slice(1) : null
}

/**
 * A wait's reason for a card's own line (two lines wide): plain words, never cut at the pill's 44
 * characters, and "a new message" says what the agent will do about it.
 */
function longReason(s: ConductorSession): string | null {
  const why = s.stateWhy?.trim() ?? ''
  if (/^(?:a new message|\d+ new messages)$/i.test(why))
    return why[0] === 'a' ? 'It has a new message to pick up' : `It has ${why} to pick up`
  // A wait that is over: say what it was, not just "already happened".
  if (/^already happened\b/i.test(why)) {
    const rest = shortWhy(why.replace(/^already happened:?\s*/i, ''), 70)
    return rest ? `What it waited for has happened: ${rest}` : 'What it waited for has happened'
  }
  // "not on main yet" (the commits are the card's note below): say what that means for the agent.
  if (/^not on main yet\b/i.test(why)) return 'Not on main yet: waiting to be merged'
  const long = why ? shortWhy(why, LONG_WHY_MAX) : ''
  return long ? long[0].toUpperCase() + long.slice(1) : slimReason(s)
}

/**
 * The progress pill's words: the state's word, and for a wait also why ("Waiting for prod digest
 * runs 15 Dec…"; 2026-12-14, a Waiting meter said only "Waiting"). The whole reason is its tooltip.
 */
function meterWordOf(s: ConductorSession): string {
  if (s.queued) return 'Queued'
  if (s.slot?.state === 'waiting') return 'Build slot'
  // A finished review says what it found, a wait what it waits on; the rest their one word.
  return groupOf(s) === 'waiting' || isReviewed(s)
    ? stateLabelShort(s)
    : GROUP_LABEL[groupOf(s)]
}

/**
 * ⌘-click or ⌥-click on an agent's card puts its chat in a window beside the one on screen, as it
 * does on a sidebar row. True when it did (the click is then not an open).
 */
function openBesideKey(e: React.MouseEvent, workspaceId: string, chatId: string): boolean {
  if (!(cmdKey(e) || e.altKey)) return false
  e.preventDefault()
  e.stopPropagation()
  useStore.getState().openBeside(workspaceId, chatId)
  return true
}

export function ConductorPanel({
  workspaceId,
  mini = false,
  live = true
}: {
  workspaceId: string
  /** On screen. A hidden panel keeps what it drew and takes nothing from live updates, then
   *  catches up when it is shown (lib/use-live-store.ts). */
  live?: boolean
  /** Compact cards in the column right of the chat (a page, To-dos or Files are open). */
  mini?: boolean
}): React.JSX.Element {
  // The last answer for this project, drawn at once when the view comes back (the read takes
  // 50+ ms on main with hundreds of agents); the fresh read replaces it a moment later.
  const [loaded, setState] = useState<ConductorState | null | undefined>(
    () => lastStates.get(workspaceId)?.state
  )
  // Agents waiting out the Undo window of "Delete" are hidden at once (lib/bulk-delete.ts).
  const hiddenIds = useHiddenAgents()
  // Custom groups (shared/agent-groups.ts): the open menu (a card's right-click, a header's ⋯) and
  // the card being dragged onto a header.
  const [groupMenu, setGroupMenu] = useState<GroupMenuTarget | null>(null)
  const closeGroupMenu = useCallback(() => setGroupMenu(null), [])
  const [dragging, setDragging] = useState<string | null>(null)
  const [dropOver, setDropOver] = useState<string | null>(null)
  const state = useMemo(
    () =>
      loaded && hiddenIds.size
        ? { ...loaded, sessions: loaded.sessions.filter((x) => !hiddenIds.has(x.chatId)) }
        : loaded,
    [loaded, hiddenIds]
  )
  const [allUnlinked, setAllUnlinked] = useState(false)
  const [pulling, setPulling] = useState(false)
  const [pullError, setPullError] = useState('')
  // The clean-up preview under Closed. Which rows show their detail; which show their command.
  const [cleanOpen, setCleanOpen] = useState(false)
  // Clean up now uses the saved days; with auto Off it previews the default.
  const [cleanDays, setCleanDays] = useState(30)
  useEffect(() => {
    if (!cleanOpen) return
    void window.cove.conductorCleanupView(workspaceId).then((v) => setCleanDays(v.days || 30))
  }, [cleanOpen, workspaceId])
  const [query, setQuery] = useState('')
  // The compact column and the narrow list have no room for the search box in their header: a
  // magnifier there opens the quick search, as ⌘K does. ⌘F (lib/app-shortcuts' find) opens this
  // list's own box in place; Esc or leaving it empty folds it back.
  const [searchOpen, setSearchOpen] = useState(false)
  const searchIcon = useCallback((el: HTMLButtonElement | null) => {
    const openBox = (): void => setSearchOpen(true)
    el?.addEventListener(FIND_AGENTS, openBox)
    return () => el?.removeEventListener(FIND_AGENTS, openBox)
  }, [])
  const searchShown = !mini || searchOpen || query.trim() !== ''
  const [filter, setFilter] = useAgentFilter(workspaceId)
  // A filter picked: its first cards in the click's frame, the rest the frame after (306 closed
  // cards were one 70 ms task before anything changed on screen).
  const [cap, setCap] = useState(Infinity)
  useEffect(() => {
    if (cap === Infinity) return
    let t = 0
    const raf = requestAnimationFrame(() => (t = window.setTimeout(() => setCap(Infinity))))
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(t)
    }
  }, [cap])
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  // What an expanded card adds (its last report whole, steps, instruction, commits), read on open.
  const details = useCardDetails(state?.sessions ?? [], expanded)
  // Kept open for a few seconds = read: a finished agent may close once seen (shared/conductor-close.ts).
  useSeenWhileExpanded(expanded)
  // Which card shows its toolbar (lib/hover-intent.ts): after the pointer rests ~100 ms, kept
  // ~250 ms after it leaves, handed straight to the next card once one is up. A slim row stays
  // one line under the pointer: it used to open to the full card after 350 ms, which moved every
  // card below it while the pointer travelled down the list.
  const [barOn, setBarOn] = useState<string | null>(null)
  const [hover] = useState<HoverIntent>(() => createHoverIntent(setBarOn))
  useEffect(() => () => hover.clear(), [hover])
  // A slim row's detail floats beside it instead (HoverPeek.tsx): shown after the pointer rests
  // ~400 ms, kept 200 ms after it leaves the row or the peek, swapped at once to the next row. The
  // arrows show the selected row's peek too. Nothing in the list moves.
  const [peekOn, setPeekOn] = useState<string | null>(null)
  const [rowPeek] = useState<HoverIntent>(() =>
    createHoverIntent(setPeekOn, { showMs: PEEK_SHOW_MS, hideMs: PEEK_HIDE_MS })
  )
  // Who showed it: the keyboard's peek follows its row while the list scrolls it into view; the
  // pointer's goes as soon as the list scrolls.
  const peekBy = useRef<'pointer' | 'keys'>('pointer')
  // The list's bottom fade, kept by a scroll listener (lib/list-fade.ts; no scroll timeline).
  const fadeRef = useBottomFade()
  useEffect(() => () => rowPeek.clear(), [rowPeek])
  useEffect(() => {
    if (!peekOn) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') rowPeek.clear()
    }
    const onWheel = (): void => rowPeek.clear()
    const onScroll = (e: Event): void => {
      if (peekBy.current === 'pointer' && !(e.target as Element | null)?.closest?.('.hpk')) {
        rowPeek.clear()
      }
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('wheel', onWheel, { capture: true, passive: true })
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('wheel', onWheel, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [peekOn, rowPeek])
  const peekEnter = (chatId: string): void => {
    peekBy.current = 'pointer'
    rowPeek.enter(chatId)
  }
  const toggle = (set: Set<string>, id: string): Set<string> => {
    const n = new Set(set)
    if (!n.delete(id)) n.add(id)
    return n
  }
  // What the app already knows about each chat: its step right now, background work, to-dos, a page.
  // Only this project's chats, and not at all while hidden (see lib/use-live-store.ts).
  const mineIds = useMemo(
    () => (loaded ? [loaded.chatId, ...loaded.sessions.map((x) => x.chatId)] : []),
    [loaded]
  )
  const busy = useLiveStoreShallow((s) => pickOf(s.busy, mineIds), live)
  const todos = useLiveStoreShallow((s) => pickOf(s.todos, mineIds), live)
  // Only the agents' own pages (a card's "Browser open" chip): Main's is the desk's toolbar, and
  // reading the whole record re-drew every card each time Main's browser opened or closed.
  const agentIds = useMemo(() => mineIds.slice(1), [mineIds])
  const browserOpen = useLiveStoreShallow((s) => pickOf(s.browserOpen, agentIds), live)
  const [picked, setPicked] = useState<string | null>(null)
  // Questions folded "for now" on their cards (lib/ask-collapse.ts), remembered across restarts.
  const folds = useAskFolds()
  // A picture an agent sent, opened full size.
  const [shown, setShown] = useState<Shown | null>(null)
  useOverlayLock(shown !== null)
  useEffect(() => {
    if (!shown) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setShown(null)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [shown])
  // The pictures the open one is among, for ← / → in the lightbox: the agent's strip, or
  // every picture of the conversation open in the inspector.
  const [gallery, setGallery] = useState<ChatImageRef[]>([])
  const openImage = (src: string, all: string[] = [src]): void => {
    setGallery(pathGallery(all))
    void openAgentImage(src, setShown)
  }
  // A picture in an agent's question: the viewer steps through the question's pictures, then the
  // agent's others.
  const openAskImage = (s: ConductorSession, src: string): void =>
    openImage(
      src,
      galleryOf(
        (s.askImages ?? []).map((im) => im.src),
        s.images ?? []
      )
    )
  const [spot, setSpot] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  // The Connect agent picker closes on Esc and on a click outside it (its own button toggles it).
  useEffect(() => {
    if (!connecting) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setConnecting(false)
    }
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Element | null
      if (t?.closest?.('.cd-connect-pop, .cd-connect-btn')) return
      setConnecting(false)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onDown, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onDown, true)
    }
  }, [connecting])
  // The session shown in the inspector, inside this column; null shows the cards.
  const [inspecting, setInspecting] = useState<string | null>(null)
  // The agent the keyboard is on in the list (↑/↓, ⌥↑/⌥↓), opened with Return; null = none.
  const [sel, setSel] = useState<string | null>(null)
  // The agent opened last, for ⌘] on the list ("forward").
  const lastOpenRef = useRef<string | null>(null)
  useEffect(() => {
    if (inspecting) lastOpenRef.current = inspecting
  }, [inspecting])
  // The agents in the order the list shows them right now (filter, search and groups applied).
  const shownOrder = useCallback(
    (): string[] =>
      [
        ...(rootRef.current?.querySelectorAll<HTMLElement>(
          '.cd-view:not(.cd-out) [data-testid="conductor-session"]'
        ) ?? [])
      ]
        .map((r) => r.dataset.chat ?? '')
        .filter(Boolean),
    []
  )
  // The view that is sliding out while the next slides in (cards ↔ a session), ~220 ms.
  const [leaving, setLeaving] = useState<{
    id: string | null
    dir: 'fwd' | 'back'
    quick?: boolean
  } | null>(null)
  const shownRef = useRef<string | null>(null)
  // The agents in the list's order (for the arrows and the slide's direction), and the open one.
  const orderRef = useRef<string[]>([])
  const rootRef = useRef<HTMLDivElement>(null)
  // An opened agent, or the keyboard letting go of its row, takes the peek away.
  useEffect(() => {
    if (inspecting) rowPeek.clear()
  }, [inspecting, rowPeek])
  useEffect(() => {
    if (!sel && peekBy.current === 'keys') rowPeek.clear()
  }, [sel, rowPeek])
  // Another agent, from the strip, ⌘[ / ⌘]: the same slide as the list.
  const switchTo = useCallback((chatId: string) => {
    setPicked(chatId)
    setInspecting(chatId)
  }, [])
  // A chip of the mini "running" row: open the agent, then its docked chat opens that sub-agent's
  // or task's pill in "Running in background" (EasyChat, cove:show-running). No such pill (it
  // just finished, or the chat runs elsewhere): the agent is simply open.
  const openRunning = useCallback((chatId: string, it: RunningItem) => {
    setPicked(chatId)
    setInspecting(chatId)
    let tries = 0
    const tick = (): void => {
      if (useStore.getState().dock?.chatId === chatId) {
        window.dispatchEvent(
          new CustomEvent('cove:show-running', {
            detail: { chatId, toolUseId: it.toolUseId, label: it.label, kind: it.kind }
          })
        )
        return
      }
      if (++tries < 40) setTimeout(tick, 50)
    }
    setTimeout(tick, 80)
  }, [])
  // Opening an agent that needs the person lands on its request: once its chat is docked, the chat
  // scrolls the live ask (or permission prompt) into view and highlights it (EasyChat).
  useEffect(() => {
    if (!inspecting) return
    const s = state?.sessions.find((x) => x.chatId === inspecting)
    if (!s || (!s.ask && !s.approval)) return
    let tries = 0
    let t: ReturnType<typeof setTimeout> | undefined
    const tick = (): void => {
      if (useStore.getState().dock?.chatId === inspecting) {
        window.dispatchEvent(
          new CustomEvent('cove:show-request', { detail: { chatId: inspecting } })
        )
        return
      }
      if (++tries < 40) t = setTimeout(tick, 50)
    }
    t = setTimeout(tick, 80)
    return () => clearTimeout(t)
    // Only when another agent opens, not on every list refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inspecting])

  // Answers given on the cards (an option, Other…, Allow / Deny): the card leaves Needs you at once
  // and says "Sent: …" until main's own state catches up (lib/card-answer.ts).
  const [answers, setAnswers] = useState<Record<string, CardAnswer>>({})
  // The clock the cards read answers against: moved by the answer and by its expiry timer.
  const [answerNow, setAnswerNow] = useState(0)
  // The answer itself is claimed and sent by main (LinkedChoices → asks:answer, so a stale copy
  // can never answer twice); the card only keeps its "Sent: …" receipt, or why it failed.
  const answerAsk = useCallback((s: ConductorSession, text: string) => {
    const key = requestKey(s)
    if (!key) return
    const at = Date.now()
    setAnswerNow(at)
    setAnswers((a) => ({ ...a, [s.chatId]: { key, text, at } }))
  }, [])
  const askFailed = useCallback((s: ConductorSession, why: string) => {
    const key = requestKey(s)
    if (!key) return
    const at = Date.now()
    setAnswerNow(at)
    setAnswers((a) => ({ ...a, [s.chatId]: { key, text: '', at, failed: why || 'try again' } }))
  }, [])
  // A permission is ONE request wherever it shows (this card, the strip above Main's message box,
  // the agent's own chat): any answer in the window marks the card at once (lib/permission-answered).
  const sessionsRef = useRef<ConductorSession[]>([])
  useEffect(() => {
    sessionsRef.current = state?.sessions ?? []
  })
  useEffect(
    () =>
      onAnswered(({ requestId, allow }) => {
        const s = sessionsRef.current.find((x) => x.approval?.requestId === requestId)
        const key = s && requestKey(s)
        if (!s || !key) return
        const at = Date.now()
        setAnswerNow(at)
        setAnswers((a) => ({ ...a, [s.chatId]: { key, text: allow ? 'Allowed' : 'Denied', at } }))
      }),
    []
  )
  const answerApproval = useCallback(
    (s: ConductorSession, allow: boolean, trustRest = false) => {
      const key = requestKey(s)
      if (!key || !s.approval) return
      const id = s.approval.requestId
      announceAnswered(id, allow)
      void window.cove
        .conductorAnswer(workspaceId, id, allow, trustRest)
        .catch(() => false)
        .then((ok) => {
          if (ok) return
          announceUnanswered(id)
          setAnswers((a) =>
            a[s.chatId]?.key === key
              ? { ...a, [s.chatId]: { ...a[s.chatId], failed: 'it was already answered' } }
              : a
          )
        })
    },
    [workspaceId]
  )
  // Drop what is over when it runs out (and move `answerNow` on so the card re-reads): no timer at
  // all while nothing is held, and nothing set synchronously in the effect.
  useEffect(() => {
    const ids = Object.keys(answers)
    if (!ids.length) return
    const byId = new Map((state?.sessions ?? []).map((x) => [x.chatId, x]))
    const at = Date.now()
    const next = Math.min(
      ...ids.map((id) => {
        const a = answers[id]
        const live = byId.get(id)
        const same = live && requestKey(live) === a.key
        return a.at + (same && !a.failed ? HOLD_MS : SENT_MS) - at
      })
    )
    const t = setTimeout(
      () => {
        const now = Date.now()
        setAnswerNow(now)
        setAnswers((cur) => {
          const live = new Map((state?.sessions ?? []).map((x) => [x.chatId, x]))
          const keep = Object.entries(cur).filter(([id, a]) => !answerDone(live.get(id), a, now))
          return keep.length === Object.keys(cur).length ? cur : Object.fromEntries(keep)
        })
      },
      Math.max(250, Math.min(next, HOLD_MS))
    )
    return () => clearTimeout(t)
  }, [answers, state])
  useLayoutEffect(() => {
    const was = shownRef.current
    shownRef.current = inspecting
    if (was === inspecting) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    // Cards → an agent slides forward; between two agents the direction follows the list.
    const at = (id: string | null): number => (id ? orderRef.current.indexOf(id) : -1)
    const dir =
      was && inspecting ? (at(inspecting) < at(was) ? 'back' : 'fwd') : inspecting ? 'fwd' : 'back'
    setLeaving({ id: was, dir, quick: !inspecting })
    // Back to the list is quick: the list paints at once and the agent fades out in 120 ms
    // (main.css `.cd-out.quick`), so nothing of it lingers for a quarter second.
    const t = window.setTimeout(() => setLeaving(null), inspecting ? 240 : 130)
    return () => window.clearTimeout(t)
  }, [inspecting])
  const [fresh, setFresh] = useState<string[]>([])
  const seen = useRef<Set<string> | null>(null)
  // The conductor's baton: pulses on the wire, rows that were just instructed or reported back.
  const treeRef = useRef<HTMLDivElement>(null)
  const [pulses, setPulses] = useState<Pulse[]>([])
  const [cued, setCued] = useState<Record<string, { delay: number; n: number }>>({})
  const [reported, setReported] = useState<
    Record<string, { from: string; delay: number; n: number }>
  >({})
  const pending = useRef<{ chatId: string; kind: 'send' | 'spawn'; at: number }[]>([])
  const batch = useRef({ t: 0, n: 0 })
  const prevKey = useRef<Map<string, string>>(new Map())
  const pulseId = useRef(0)
  const selectChat = useStore((s) => s.selectChat)
  const activeChatId = useStore((s) => s.activeChatId[workspaceId])
  // The session whose recent conversation is shown under its row, and what it says.
  const [peeking, setPeeking] = useState<string | null>(null)
  const [peekText, setPeekText] = useState('')
  const peekingRef = useRef<string | null>(null)
  // The card whose composer has the keys, and the state it had then (it keeps its place).
  const [held, setHeld] = useState<HeldPlace | null>(null)
  const heldFrom = useRef<Map<string, ConductorSession>>(new Map())
  const onComposerFocus = useCallback((chatId: string, on: boolean): void => {
    if (!on) return setHeld((h) => (h?.chatId === chatId ? null : h))
    const x = heldFrom.current.get(chatId)
    if (x) setHeld({ chatId, state: x.state, status: x.status })
  }, [])
  // Latest activity first inside each group (shared/conductor.ts `byActivity`), but a row never
  // moves under the person: while the pointer is on the list, or for a moment after the arrows
  // moved the selection, the order keeps the activity times it had then. Let go, and the cards
  // glide to their new places (useCardMotion). Selection is by agent id, so it stays on its agent.
  const [frozen, setFrozen] = useState<Map<string, number> | null>(null)
  const holds = useRef(new Set<'pointer' | 'keys'>())
  const keysTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const holdOrder = useCallback((why: 'pointer' | 'keys', on: boolean): void => {
    const was = holds.current.size > 0
    if (on) holds.current.add(why)
    else holds.current.delete(why)
    const now = holds.current.size > 0
    if (now && !was)
      setFrozen(new Map([...heldFrom.current.values()].map((x) => [x.chatId, activityAt(x)])))
    else if (!now && was) setFrozen(null)
  }, [])
  const holdForKeys = useCallback((): void => {
    holdOrder('keys', true)
    if (keysTimer.current) clearTimeout(keysTimer.current)
    keysTimer.current = setTimeout(() => holdOrder('keys', false), KEYS_HOLD_MS)
  }, [holdOrder])
  useEffect(
    () => () => {
      if (keysTimer.current) clearTimeout(keysTimer.current)
    },
    []
  )
  peekingRef.current = peeking
  const peek = (chatId: string): void => {
    if (peeking === chatId) return setPeeking(null)
    setPeeking(chatId)
    setPeekText('…')
    void window.cove.conductorPeek(chatId).then(setPeekText)
  }
  // What was typed on a card's own composer, shown at the end of its tail at once; the tail is
  // read again a moment later and an echo goes once the agent's own tail has it (or after 2 min).
  const [sentFrom, setSentFrom] = useState<Record<string, CardSent[]>>({})
  const onCardSent = useCallback((chatId: string, m: CardSent): void => {
    setSentFrom((all) => ({ ...all, [chatId]: [...(all[chatId] ?? []), m].slice(-3) }))
    const reread = (): void => {
      void window.cove.conductorPeek(chatId).then((t) => {
        if (peekingRef.current === chatId) setPeekText(t)
      })
    }
    window.setTimeout(reread, 700)
    window.setTimeout(() => {
      setSentFrom((all) => {
        const left = (all[chatId] ?? []).filter((x) => x.id !== m.id)
        return { ...all, [chatId]: left }
      })
    }, 120_000)
  }, [])

  // Inspect, from a card in Main: open that session here.
  useEffect(() => {
    const show = (id: string): void => {
      setPicked(id)
      setInspecting(id)
      // A short pulse on its row, so a receipt's click shows where the agent is in the list.
      setSpot(id)
      window.setTimeout(() => setSpot((p) => (p === id ? null : p)), 1400)
    }
    const on = (e: Event): void => {
      const d = (e as CustomEvent<{ chatId: string; workspaceId?: string }>).detail
      // From the sidebar: only the list of that agent's project.
      if (!d?.chatId || (d.workspaceId && d.workspaceId !== workspaceId)) return
      if (d.workspaceId) takePendingInspect(workspaceId)
      show(d.chatId)
    }
    // Opened from the sidebar's agent rectangle before this list was on screen.
    const first = takePendingInspect(workspaceId)
    if (first) show(first)
    // ⌘K's ⌥↩ "its Conductor": back to the list, nothing open over Main.
    const toList = (e: Event): void => {
      const d = (e as CustomEvent<{ workspaceId: string }>).detail
      if (d?.workspaceId === workspaceId) setInspecting(null)
    }
    window.addEventListener('cove:conductor-inspect', on)
    window.addEventListener('cove:conductor-list', toList)
    return () => {
      window.removeEventListener('cove:conductor-inspect', on)
      window.removeEventListener('cove:conductor-list', toList)
    }
  }, [workspaceId])

  useLayoutEffect(() => {
    orderRef.current = state ? fleetOrder(state.sessions).map((x) => x.chatId) : []
  }, [state])
  // The keyboard (shared/shortcut-sheet.ts). In the list: ↑/↓ walk the agents while the message
  // box is empty or not focused, ⌥↑/⌥↓ even while typing; Return opens the selected one; Esc lets
  // go of the selection (and of an empty message box). In an opened agent: Esc (outside text, or in
  // its empty message box) and ⌘[ go back to the list; ⌘] or ⌥ + the arrows go to the next agent.
  // ⌘] on the list reopens the agent opened last. Esc never stops a turn here: stop is ⌘.
  const selNow = useRef<string | null>(null)
  useEffect(() => {
    selNow.current = sel
  }, [sel])
  const lastBackAt = useRef(-1e9)
  const back = useCallback((): void => {
    lastBackAt.current = performance.now()
    setInspecting((id) => {
      if (id) setSel(id)
      return null
    })
  }, [])
  const step = useCallback(
    (d: 1 | -1, from: 'list' | 'agent'): boolean => {
      if (from === 'agent') {
        const order = orderRef.current
        if (order.length < 2 || !inspecting) return false
        const at = order.indexOf(inspecting)
        const next = at < 0 ? (d > 0 ? 0 : order.length - 1) : at + d
        if (next >= 0 && next < order.length) switchTo(order[next])
        return true
      }
      const next = stepClamped(shownOrder(), selNow.current, d)
      if (!next) return false
      selNow.current = next
      setSel(next)
      holdForKeys()
      // The selected row's peek, as for a resting pointer (only a slim row draws one).
      peekBy.current = 'keys'
      rowPeek.enter(next)
      return true
    },
    [inspecting, switchTo, shownOrder, holdForKeys, rowPeek]
  )
  const forward = useCallback((): void => {
    const id = lastOpenRef.current ?? selNow.current ?? shownOrder()[0] ?? null
    const shown = shownOrder()
    // Right after leaving an agent the list is still sliding in and only its first cards are on
    // the page: ⌘] then goes by the agents the Conductor has, not by what is drawn yet (it opened
    // the first agent instead of the one you had just left).
    const sliding = performance.now() - lastBackAt.current < 600
    const known = id !== null && (shown.includes(id) || (sliding && orderRef.current.includes(id)))
    if (id && known) switchTo(id)
    else if (shown[0]) switchTo(shown[0])
  }, [switchTo, shownOrder])
  // ⌘⇧O / ⌥⌘K (Go menu): the opened agent's two header buttons, from the keyboard.
  useEffect(() => {
    const here = (): boolean => !!inspecting && (rootRef.current?.getClientRects().length ?? 0) > 0
    const full = (): void => {
      if (here()) open(inspecting!)
    }
    const keep = (): void => {
      const s = here() ? state?.sessions.find((x) => x.chatId === inspecting) : undefined
      if (s) void window.cove.conductorSetKeepUntilDone(workspaceId, s.chatId, !s.keepUntilDone)
    }
    window.addEventListener('cove:agent-full', full)
    window.addEventListener('cove:agent-keep', keep)
    return () => {
      window.removeEventListener('cove:agent-full', full)
      window.removeEventListener('cove:agent-keep', keep)
    }
  }, [inspecting, state, workspaceId])
  useEffect(() => {
    const live = (): boolean => {
      const root = rootRef.current
      return !!root && shown === null && root.getClientRects().length > 0 && !overlayOpen()
    }
    // Arrows and Return are caught before the message box sees them (capture), so an empty box's
    // Return opens the agent instead of sending nothing.
    const onKeyCapture = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || !live()) return
      const t = e.target
      // The sidebar and the desk's strip have arrows of their own.
      if ((t as Element | null)?.closest?.('.sidebar, .desk-tabs')) return
      const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown'
      const d: 1 | -1 = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1
      if (inspecting) {
        // ⌥↑/⌥↓ even while typing; ⌥←/⌥→ only outside text (there they move by word).
        if (
          e.altKey &&
          !cmdKey(e) &&
          !ctrlKey(e) &&
          !e.shiftKey &&
          (vertical || (/^Arrow(Left|Right)$/.test(e.key) && !isEditable(t)))
        ) {
          if (step(d, 'agent')) {
            e.preventDefault()
            e.stopPropagation()
          }
        }
        return
      }
      if (vertical) {
        // Plain ↑/↓ in a message box, even an empty one, walk what the person sent before
        // (input-history); ⌥↑/⌥↓ walk the list from there.
        const free = !isEditable(t)
        const ok = (plain(e) && free) || (e.altKey && !cmdKey(e) && !ctrlKey(e) && !e.shiftKey)
        if (!ok) return
        if (step(d, 'list')) {
          e.preventDefault()
          e.stopPropagation()
        }
        return
      }
      if (e.key === 'Enter' && plain(e) && selNow.current) {
        // A focused button or link keeps its own Return; the message box only when empty.
        const el = t as HTMLElement | null
        const own = el && el !== document.body && !isEmptyComposer(el) && !el.matches('.cr-open')
        if (own) return
        if (!shownOrder().includes(selNow.current)) return
        e.preventDefault()
        e.stopPropagation()
        switchTo(selNow.current)
      }
    }
    // Esc and the ⌘ brackets after everyone else (bubble): a menu, the @-picker or dictation in the
    // message box take Esc first and mark it handled.
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || !live()) return
      const t = e.target
      if (inspecting) {
        const escBack =
          e.key === 'Escape' &&
          plain(e) &&
          (!isEditable(t) ||
            ((isDockedComposer(t) || isConductorComposer(t)) && isEmptyComposer(t)))
        if (escBack || (e.key === '[' && cmdOnly(e))) {
          e.preventDefault()
          if (isComposer(t)) t.blur()
          back()
          return
        }
        if (e.key === ']' && cmdOnly(e)) {
          if (step(1, 'agent')) e.preventDefault()
        }
        return
      }
      if (e.key === ']' && cmdOnly(e)) {
        e.preventDefault()
        forward()
        return
      }
      if (e.key === 'Escape' && plain(e)) {
        // Never throws typed text away: a box with text in it keeps its Esc.
        if (isEditable(t) && !(isConductorComposer(t) && isEmptyComposer(t))) return
        if (!selNow.current && !isComposer(t)) return
        e.preventDefault()
        setSel(null)
        if (isComposer(t)) t.blur()
      }
    }
    // The Go menu's Back to Agents / Next Agent, for a click in the menu bar.
    const onNav = (e: Event): void => {
      if (!live()) return
      const d = (e as CustomEvent<{ d: 1 | -1 }>).detail?.d
      if (d === -1) {
        if (inspecting) back()
      } else if (inspecting) step(1, 'agent')
      else forward()
    }
    window.addEventListener('keydown', onKeyCapture, true)
    window.addEventListener('keydown', onKey)
    window.addEventListener('cove:agents-nav', onNav)
    return () => {
      window.removeEventListener('keydown', onKeyCapture, true)
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('cove:agents-nav', onNav)
    }
  }, [inspecting, shown, switchTo, step, back, forward, shownOrder])
  // The selected row stays in view as the arrows move it.
  useEffect(() => {
    if (!sel || inspecting) return
    const row = rootRef.current?.querySelector<HTMLElement>(
      `.cd-view:not(.cd-out) [data-testid="conductor-session"][data-chat="${CSS.escape(sel)}"]`
    )
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    // A row button that had the keyboard hands it on, so Tab and Return follow the selection.
    const a = document.activeElement
    if (a instanceof HTMLElement && a.matches('.cr-open') && rootRef.current?.contains(a))
      row?.querySelector<HTMLElement>('.cr-open')?.focus({ preventScroll: true })
  }, [sel, inspecting])
  // When a held order lets go, the selected agent may have moved: keep it in view.
  useEffect(() => {
    if (frozen || !selNow.current || inspecting) return
    rootRef.current
      ?.querySelector<HTMLElement>(
        `.cd-view:not(.cd-out) [data-testid="conductor-session"][data-chat="${CSS.escape(selNow.current)}"]`
      )
      ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [frozen, inspecting])

  // A folded question is forgotten once it is answered or the agent asks something new, so a new
  // question opens out once (lib/ask-collapse.ts).
  useEffect(() => {
    if (loaded) pruneAskFolds(loaded.sessions)
  }, [loaded])
  // ← folds the question of the selected card for now, → opens it (the list's ↑ / ↓ / Return / Esc
  // pick and open cards). The selected card: the one holding the focus, else the last one picked.
  // Plain arrows only, never while text is edited or an agent is open.
  useEffect(() => {
    if (inspecting) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.isComposing || shown) return
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (cmdKey(e) || e.altKey || ctrlKey(e) || e.shiftKey) return
      const el = e.target as HTMLElement | null
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return
      const root = rootRef.current
      if (!root || root.getClientRects().length === 0) return
      const inCard =
        el && root.contains(el)
          ? (el.closest('[data-chat]') as HTMLElement | null)?.dataset.chat
          : undefined
      const id = inCard ?? picked
      const s = id ? state?.sessions.find((x) => x.chatId === id) : undefined
      if (!s?.ask || s.approval || s.status === 'closed') return
      const fold = e.key === 'ArrowLeft'
      if (isFolded(folds, s.chatId, s.ask) === fold) return
      e.preventDefault()
      foldAsk(s.chatId, s.ask, fold)
      // The focus follows to the control that undoes it, so ← then → works from the keyboard.
      requestAnimationFrame(() => {
        const card = root.querySelector<HTMLElement>(`[data-chat="${CSS.escape(s.chatId)}"]`)
        card
          ?.querySelector<HTMLElement>(
            fold ? '[data-testid="conductor-ask-folded"]' : '[data-testid="conductor-ask-fold"]'
          )
          ?.focus({ preventScroll: true })
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [inspecting, shown, picked, state, folds])

  // Only a changed answer re-renders the column (it was a new object every five seconds).
  const lastJson = useRef(lastStates.get(workspaceId)?.json ?? '')
  // The cached answer on screen is not news: the first fresh one is what the entrance and the
  // status pulses compare against, as when the view had nothing to draw (so it is set even when
  // it reads the same).
  const cachedState = useRef(state)
  const statusRevision = useRef(0)
  // What happened while hidden is read once, when it is shown again.
  const liveRef = useRef(live)
  liveRef.current = live
  const stale = useRef(false)
  const load = useCallback(() => {
    if (!liveRef.current) {
      stale.current = true
      return
    }
    const revision = ++statusRevision.current
    void window.cove.conductorGet(workspaceId).then((next) => {
      if (revision !== statusRevision.current) return
      const json = JSON.stringify(next)
      const first = cachedState.current !== undefined
      cachedState.current = undefined
      if (json === lastJson.current && !first) return
      lastJson.current = json
      lastStates.set(workspaceId, { state: next, json })
      setState(next)
    })
  }, [workspaceId])
  useEffect(() => {
    load()
    const off = window.cove.onConductorChanged((p) => p.workspaceId === workspaceId && load())
    // Starting and stopping work is pushed (conductor:changed on busy); this is only a safety net,
    // and never while nobody can see the window.
    const stop = visiblePoll(load, 30_000)
    return () => {
      off()
      stop()
    }
  }, [workspaceId, load])
  useEffect(() => {
    if (live && stale.current) {
      stale.current = false
      load()
    }
  }, [live, load])

  useEffect(() => {
    if (!state || state === cachedState.current) return
    const ids = state.sessions.filter((x) => x.status !== 'closed').map((x) => x.chatId)
    if (seen.current === null) {
      seen.current = new Set(ids)
      return
    }
    const added = ids.filter((id) => !seen.current!.has(id))
    for (const id of ids) seen.current.add(id)
    if (!added.length) return
    setFresh((f) => [...f, ...added])
    // Not cleared when the list is read again (it is, every few seconds): each card's moment ends
    // on its own.
    window.setTimeout(() => setFresh((f) => f.filter((id) => !added.includes(id))), 2600)
  }, [state])

  // Where the next pulse in a burst starts: instructing three agents cues them 100 ms apart.
  const nextDelay = (): number => {
    const now = Date.now()
    batch.current =
      now - batch.current.t < 350 ? { t: now, n: batch.current.n + 1 } : { t: now, n: 0 }
    return Math.min(batch.current.n, 8) * 100
  }
  // Run one pulse to or from a row. `kind` send goes out from the Conductor; back returns to it.
  const emit = (
    chatId: string,
    dir: 'send' | 'back',
    color: string,
    delay: number
  ): number | null => {
    const tree = treeRef.current
    const rowEl = tree?.querySelector<HTMLElement>(`[data-chat="${CSS.escape(chatId)}"]`)
    if (!tree || !rowEl) return null
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduce || document.hidden) return 0
    // Measured, not assumed: the source is sticky (it moves with the scroll) and the dot sits on
    // the card's first row, whatever height the card has (conductor-wires.css).
    const root = tree.querySelector<HTMLElement>(':scope > .cd-root')
    const dot = rowEl.querySelector<HTMLElement>('.cr-dot')
    if (!root || !dot) return null
    const cs = getComputedStyle(tree)
    const v = (name: string): number => parseFloat(cs.getPropertyValue(name)) || 0
    const tb = tree.getBoundingClientRect()
    const rb = root.getBoundingClientRect()
    const db = dot.getBoundingClientRect()
    const nx = rb.left - tb.left + v('--node-x')
    const y0 = rb.top - tb.top + v('--node-y')
    const sp = rowEl.getBoundingClientRect().left - tb.left - v('--lane') + v('--ww') / 2
    const y = db.top + db.height / 2 - tb.top - y0
    const x = db.left + db.width / 2 - tb.left - sp
    const dur = Math.round(Math.min(900, 560 + Math.max(0, y) * 0.9))
    const id = ++pulseId.current
    setPulses((p) => [
      ...p.slice(-40),
      { id, dir, y: Math.max(0, y), x, y0, sp, nx, dur, delay, color }
    ])
    window.setTimeout(() => setPulses((p) => p.filter((q) => q.id !== id)), delay + dur + 400)
    return dur
  }
  const flush = (): void => {
    const keep: typeof pending.current = []
    for (const c of pending.current) {
      if (Date.now() - c.at > 4000) continue
      const delay = nextDelay()
      const dur = emit(c.chatId, 'send', 'var(--cue)', delay)
      if (dur === null) {
        keep.push(c)
        continue
      }
      const n = ++pulseId.current
      setCued((m) => ({ ...m, [c.chatId]: { delay: delay + dur, n } }))
      window.setTimeout(
        () =>
          setCued((m) => {
            if (m[c.chatId]?.n !== n) return m
            const rest = { ...m }
            delete rest[c.chatId]
            return rest
          }),
        delay + dur + 3400
      )
    }
    pending.current = keep
  }
  useEffect(() => {
    return window.cove.onConductorCue((p) => {
      if (p.workspaceId !== workspaceId) return
      pending.current.push({ chatId: p.chatId, kind: p.kind, at: Date.now() })
      flush()
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId, mini])
  // A cue that came before its row did (a fresh agent) runs once the row is on screen; a status
  // that changed (finished, needs you) sends a pulse back to the Conductor.
  useLayoutEffect(() => {
    if (!state || state === cachedState.current) return
    if (pending.current.length) flush()
    const was = prevKey.current
    const next = new Map<string, string>()
    for (const s of state.sessions) next.set(s.chatId, groupSessions([s])[0]?.key ?? '')
    prevKey.current = next
    if (was.size === 0) return
    for (const [chatId, key] of next) {
      const before = was.get(chatId)
      if (!before || before === key || key === 'closed' || key === 'working') continue
      if (before === 'closed') continue
      const delay = nextDelay()
      const dur = emit(chatId, 'back', STATUS_COLOR[key] ?? 'var(--cue)', delay) ?? 0
      const n = ++pulseId.current
      setReported((m) => ({
        ...m,
        [chatId]: { from: STATUS_COLOR[before] ?? '#8b8f99', delay: delay + dur, n }
      }))
      window.setTimeout(
        () =>
          setReported((m) => {
            if (m[chatId]?.n !== n) return m
            const rest = { ...m }
            delete rest[chatId]
            return rest
          }),
        delay + dur + 1600
      )
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state])
  // The window is hidden: every loop on the wire stops (a rule in the css reads this).
  useEffect(() => {
    const set = (): void => {
      document.documentElement.toggleAttribute('data-win-hidden', document.hidden)
    }
    document.addEventListener('visibilitychange', set)
    return () => document.removeEventListener('visibilitychange', set)
  }, [])
  // A card that changes section lingers in its old one, then glides (shared/section-linger.ts).
  // Only its place is held: its own state is the real one, as the Conductor's data is.
  const linger = useSectionLinger(
    state
      ? state.sessions.map(
          (x) => withAnswer(x, answers[x.chatId], answerNow || answers[x.chatId]?.at || 0).s
        )
      : null,
    workspaceId
  )
  const lingerSig = [...linger.lingers.keys()].sort().join(',')
  // Only cards on screen move, and only a few (lib/conductor-motion.ts).
  useMotionBudget(treeRef)
  // Cards fade in, glide to a new place and fade out instead of jumping (lib/card-motion.ts).
  useCardMotion(treeRef, {
    deps: [state, filter, query, expanded, held, frozen, lingerSig],
    reset: workspaceId,
    isSpawn: (id) => seen.current !== null && !seen.current.has(id)
  })
  // The wires on whole device pixels (lib/wire-snap.ts).
  useWireSnap(treeRef, live)
  if (state === undefined) return <div className="cd" />
  if (state === null)
    return (
      <div className="cd" data-testid="conductor-panel">
        <p className="cd-hint">
          One Conductor chat for this project. Write to it as often as you like: it starts an agent
          for each piece of work, sends your follow-ups to the right one, and asks when it is not
          sure.
        </p>
        <button
          className="cd-start"
          data-testid="conductor-start"
          onClick={() => void window.cove.conductorEnable(workspaceId, []).then(load)}
        >
          Start Conductor
        </button>
      </div>
    )

  // The sessions as shown: an answer just given on a card takes it out of Needs you at once.
  const answered = new Map<string, AnsweredView>()
  const sessions = state.sessions.map((x) => {
    const v = withAnswer(x, answers[x.chatId], answerNow || answers[x.chatId]?.at || 0)
    if (v.sent || v.failed) answered.set(x.chatId, v)
    return v.s
  })
  // While a card's composer has the keys that card keeps its place (lib/card-composer.ts).
  heldFrom.current = new Map(sessions.map((x) => [x.chatId, x]))
  const placed = holdPlace(lingerPlace(sessions, linger.lingers), held)
  const real = new Map(sessions.map((x) => [x.chatId, x]))
  const heldAt = frozen
    ? (x: ConductorSession): number => frozen.get(x.chatId) ?? activityAt(x)
    : activityAt
  const groups: AgentGroup[] = state.groups ?? []
  const flatAll = orderAgents(placed, filter, query, heldAt, groups).map(
    (x) => real.get(x.chatId) ?? x
  )
  // Every agent is listed: nothing is folded away by default (2026-12-21, "why are we hiding
  // anything man?": Stopped sat collapsed below Done, so the header's count matched no list).
  // Stopped agents (no report, nothing they wait on) are a quiet section below Done.
  const flat = flatAll
  const placeOf = new Map(placed.map((x) => [x.chatId, groupOf(x)]))
  const groupAt = (x: ConductorSession): ReturnType<typeof groupOf> =>
    placeOf.get(x.chatId) ?? groupOf(x)
  const groupById = new Map(groups.map((g) => [g.id, g]))
  const memberOf = new Map<string, AgentGroup>()
  for (const g of groups) for (const m of g.members) memberOf.set(m, g)
  // Where a card is listed: Needs you, its custom group, or its state (shared/agent-groups.ts).
  const sectionAt = (x: ConductorSession): ListSection =>
    sectionOf(x.chatId, groupAt(x), (id) => memberOf.get(id)?.id, isQueued(x))
  const inCustom = (x: ConductorSession): boolean => sectionAt(x).startsWith('group:')
  // Right-click on a card: Move to group… / New group… (never on a closed agent), and Delete Agent….
  const cardMenu =
    (s: ConductorSession) =>
    (e: React.MouseEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      const running = groupSessions([s])[0]?.key === 'working' || !!busy[s.chatId]?.turnActive
      setGroupMenu({ kind: 'card', s, x: e.clientX, y: e.clientY, running })
    }
  // A card's row is a drag source onto a group header (or a state header: out of its group).
  // It also carries the agent's chip for the Conductor's message box (lib/agent-chips), so a closed
  // agent drags too: onto the box only, never into a group.
  const dragProps = (
    s: ConductorSession
  ): React.HTMLAttributes<HTMLElement> & { draggable?: boolean } => {
    const chip = agentChip(s)
    if (s.status === 'closed' && !chip) return {}
    return {
      draggable: true,
      onDragStart: (e) => {
        if (chip) e.dataTransfer.setData(AGENT_REF_MIME, JSON.stringify(chip))
        setDraggedAgent(chip)
        // A card in hand: no peek or toolbar popping up over where it is going.
        rowPeek.clear()
        hover.clear()
        if (s.status === 'closed') {
          e.dataTransfer.effectAllowed = 'copy'
          return
        }
        e.dataTransfer.setData('application/x-superagent-agent', s.chatId)
        e.dataTransfer.effectAllowed = 'copyMove'
        setDragging(s.chatId)
      },
      onDragEnd: () => {
        setDraggedAgent(null)
        setDragging(null)
        setDropOver(null)
      }
    }
  }
  // Where a dragged card may land: any other custom group, or a state header when it is in one.
  const dropFor =
    (sec: ListSection): ((chatId: string) => boolean) =>
    (chatId) => {
      if (sec === 'needs-you' || sec === 'closed' || sec === 'queued') return false
      const now = memberOf.get(chatId)?.id
      return sec.startsWith('group:') ? sec.slice(6) !== now : !!now
    }
  const dropProps = (sec: ListSection): React.HTMLAttributes<HTMLElement> => {
    const ok = dropFor(sec)
    return {
      onDragOver: (e) => {
        if (!dragging || !ok(dragging)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (dropOver !== sec) setDropOver(sec)
      },
      onDragLeave: () => {
        if (dropOver === sec) setDropOver(null)
      },
      onDrop: (e) => {
        const id = e.dataTransfer.getData('application/x-superagent-agent') || dragging
        setDragging(null)
        setDropOver(null)
        if (!id || !ok(id)) return
        e.preventDefault()
        void window.cove.conductorGroup(
          workspaceId,
          sec.startsWith('group:')
            ? { kind: 'add', id: sec.slice(6), members: [id] }
            : { kind: 'remove', members: [id] }
        )
      }
    }
  }
  // The list shows thin group labels (Needs you, Working, Waiting, Done) or is filtered to one state:
  // then a slim row's chip carries only what the label does not say (the reason), never the state
  // word again.
  const stateShown =
    !mini && !query.trim() && (filter !== 'active' || new Set(flat.map(groupAt)).size >= 2)
  const counts = filterCounts(sessions)
  // The header's count is the cards listed below it, whatever the filter or search (2026-12-21,
  // "why are we hiding anything": "Agents 18" over a list that showed fewer).
  const liveCount = flat.length
  const searching = query.trim() !== ''
  // The letters the search found, marked in each card's title (MatchText).
  const searchQuery = query
  const open = (chatId: string): void => selectChat(workspaceId, chatId)

  /**
   * The compact card, for the column beside the Conductor chat while a page, To-dos or Files are
   * open: the same card as the full list (tile, title, pill, summary, number, progress, needs-you
   * amber, the wire into its dot), on one line each. Approvals keep a compact Approve / Deny.
   */
  // A closed card's word from the cleanup: why it is kept, else when it is deleted, else nothing.
  // With the automatic delete Off a closed card says nothing: nothing is deleted by itself.
  const cleanupWord = (s: ConductorSession): string =>
    s.status !== 'closed'
      ? (s.keptReason ?? '')
      : state.cleanupDays === 0
        ? ''
        : (s.keptReason ??
          (s.deletesAt != null ? deletesLabel(s.deletesAt, Date.now(), !!state.cleanupAsks) : ''))
  const compactRow = (s: ConductorSession): React.JSX.Element => {
    const grp = groupOf(s)
    // A wait's reason, shown on its own line under the pill (the pill keeps the word).
    const compactWhy =
      grp === 'waiting' && !s.queued && s.slot?.state !== 'waiting' && s.status !== 'closed'
        ? longReason(s)
        : null
    const sentBack = s.status !== 'closed' ? sentBackLine(s) : null
    const del = s.status === 'closed' ? cleanupWord(s) : ''
    const pics = s.images ?? []
    const b = busy[s.chatId]
    // A finished review has no number: "problems found 100%" reads as a score.
    const prog = s.status !== 'closed' && !isReviewed(s) ? s.progress : undefined
    const step = grp === 'working' || b?.generating ? b?.step : undefined
    const ask = s.approval ? humanApproval(s.approval.preview, s.approval.toolName, s.approval.root) : null
    const nudge = s.status !== 'closed' ? nudgeChip(s) : null
    // The agent's own words only: its step, its latest sentence, its report line. Never a message
    // it received (shared/agent-card.ts).
    const line = ask
      ? ask.line
      : summaryLine(
          cardLine({
            summary: s.summary,
            latest: s.latest || s.preview,
            working: grp === 'working',
            step
          }),
          pics.length
        ) || (s.ask ? s.ask.question || 'Asks you something' : '')
    // The id (ticket key, else #N) is the pill after the icon (AgentRef); its tooltip leads with it.
    const label = agentRef(s)
    const title = titleWithoutKey(s.title) || 'Untitled'
    const inspect = (): void => {
      setPicked(s.chatId)
      setInspecting(s.chatId)
    }
    return (
      <div
        key={s.chatId}
        className={`cr cr-compact ${s.status} ${s.chatId === activeChatId ? 'here' : ''}${s.chatId === picked ? ' picked' : ''}${s.chatId === sel ? ' kb-sel' : ''}${fresh.includes(s.chatId) ? ' fresh' : ''}${cued[s.chatId] ? ' cued' : ''}${reported[s.chatId] ? ' reported' : ''}${grp === 'working' && !slotPill(s) && !s.queued ? ' hero' : ''}${dragging === s.chatId ? ' dragging' : ''}${linger.lingers.has(s.chatId) ? ' lingering' : ''}${linger.arrived.has(s.chatId) ? ' arrived' : ''}`}
        onContextMenu={cardMenu(s)}
        data-group={memberOf.get(s.chatId)?.id}
        style={
          cued[s.chatId]
            ? ({ '--cue-delay': `${cued[s.chatId].delay}ms` } as React.CSSProperties)
            : undefined
        }
        data-chat={s.chatId}
        data-status={s.status}
        data-state={grp}
        data-testid="conductor-session"
      >
        <i className="cr-bloom" aria-hidden="true" />
        {grp === 'working' && <i className="cr-flow" aria-hidden="true" />}
        <button
          className="cr-open"
          {...dragProps(s)}
          onClick={(e) => {
            if (openBesideKey(e, workspaceId, s.chatId)) return
            inspect()
          }}
          title={`${label ? label + ' · ' : ''}${title}\n${stateLabel(s)}${line ? ' · ' + line : ''}`}
        >
          <i
            className={`cr-dot ${stateTone(s)}${reported[s.chatId] ? ' shift' : ''}`}
            style={
              reported[s.chatId]
                ? ({
                    '--from': reported[s.chatId].from,
                    '--cue-delay': `${reported[s.chatId].delay}ms`
                  } as React.CSSProperties)
                : undefined
            }
          />
          <span className="cr-main">
            <span className="cr-top">
              <AgentIcon topic={agentTopic(s)} size={22} />
              <AgentRef s={s} />
              <span className="cr-title">{title}</span>
              {s.sleeping && <SleepHint />}
              {s.status !== 'closed' && (
                <BrowsingHint chatId={s.chatId} working={grp === 'working'} />
              )}
              <RunningCount items={s.status === 'closed' ? [] : (s.running ?? fromWhat(b?.what))} />
              {s.status !== 'closed' && s.keepUntilDone && <KeepChip s={s} compact />}
              {linger.lingers.has(s.chatId) ? (
                <span className="cr-linger-pill" data-testid="conductor-linger" aria-hidden="true">
                  → {GROUP_LABEL[linger.lingers.get(s.chatId)!.to]}
                </span>
              ) : prog ? (
                <ProgressPill
                  progress={prog}
                  word={compactWhy ? GROUP_LABEL[grp] : meterWordOf(s)}
                  group={stateTone(s)}
                  title={stateLabel(s)}
                />
              ) : (
                <span
                  className={`cd-pill cr-pill ${stateTone(s)}`}
                  data-testid="conductor-pill"
                  title={stateTip(s, stateLabel(s))}
                >
                  <i />
                  {/* A wait says what it waits on ("Waiting for a build slot"), never a bare Waiting. */}
                  <span className="cr-pill-t">
                    {compactWhy
                      ? GROUP_LABEL[grp]
                      : grp === 'waiting' || grp === 'working' || grp === 'ready' || grp === 'done'
                        ? stateLabelShort(s)
                        : GROUP_LABEL[grp]}
                  </span>
                </span>
              )}
              {/* A wait's reason on a line of its own under the pill (2026-12-14: in the narrow
                  column "Waiting · already happ…" left no reason to read). Up to two lines. */}
              {compactWhy && !linger.lingers.has(s.chatId) && (
                <span
                  className="cr-why"
                  data-testid="conductor-wait-why"
                  title={stateTip(s)}
                >
                  {compactWhy}
                </span>
              )}
              {sentBack && !linger.lingers.has(s.chatId) && (
                <span className="cr-why cr-sent-back" data-testid="conductor-sent-back">
                  {sentBack}
                </span>
              )}
            </span>
            {/* A narrow column (.cd-compact-col.slim) has no pill and no summary: the state's word
                (the reason is its tooltip), one quiet line under the title, so Waiting and Done
                differ by more than a dot's colour. */}
            <span
              className={`cr-state-t${reviewFailed(s) ? ' rv-problems' : ''}`}
              data-testid="conductor-compact-state"
              title={stateTip(s, slotPill(s) ?? stateLabel(s))}
            >
              {grp === 'waiting' || grp === 'working' || grp === 'ready' || grp === 'done'
                ? stateLabelShort(s)
                : GROUP_LABEL[grp]}
            </span>
            {(line || del) && (
              <span className="cr-sub">
                {step && !ask && <i className="cr-live" />}
                {s.approval ? (
                  <span className="cr-line">
                    <ApprovalLine approval={s.approval} />
                  </span>
                ) : (
                  <span className="cr-line">
                    {line.split(/(\s+)/).map((w, i) =>
                      i % 2 ? (
                        w
                      ) : w ? (
                        <span key={i} className="cr-w">
                          {w}
                        </span>
                      ) : null
                    )}
                  </span>
                )}
                {nudge && <NudgeChip chip={nudge} compact />}
                {del && (
                  <span className="cr-gone" data-testid="conductor-cleanup-word" title={del}>
                    {del}
                  </span>
                )}
                {pics.length > 0 && (
                  <i
                    className="cr-img-dot"
                    data-testid="conductor-img-dot"
                    title={`${pics.length} picture${pics.length === 1 ? '' : 's'} in this agent's chat`}
                  />
                )}
              </span>
            )}
            {s.hand?.note && (
              <span className="cr-hand-note" data-testid="conductor-hand-note" title={s.hand.note}>
                {s.hand.note}
              </span>
            )}
          </span>
        </button>
        <DeleteAgentButton
          workspaceId={workspaceId}
          s={s}
          running={grp === 'working' || !!b?.turnActive}
          variant="card"
        />
        <AgentStateMenu workspaceId={workspaceId} s={s} />
        {ask && s.approval && (
          <span className="cr-ask-btns compact" data-testid="conductor-approval">
            <PermissionButtons
              compact
              testid="conductor"
              onAllow={() => answerApproval(s, true)}
              onDeny={() => answerApproval(s, false)}
              openOnly={s.approval.openOnly}
              onInspect={s.approval.openOnly ? () => switchTo(s.chatId) : undefined}
              extra={
                s.approval.turnTrust ? (
                  <TurnTrust onClick={() => answerApproval(s, true, true)} />
                ) : undefined
              }
            />
          </span>
        )}
        {s.approval?.held && <HeldNote held={s.approval.held} card />}
        <ConductorCardAsk
          s={s}
          compact
          sent={answered.get(s.chatId)?.sent}
          failed={answered.get(s.chatId)?.failed}
          onAnswer={(a) => answerAsk(s, a)}
          onFailed={(why) => askFailed(s, why)}
          onCheck={() => switchTo(s.chatId)}
          onOpenImage={(src) => openAskImage(s, src)}
        />
      </div>
    )
  }

  const row = (s: ConductorSession): React.JSX.Element => {
    if (mini) return compactRow(s)
    const b = busy[s.chatId]
    const working = groupSessions([s])[0]?.key === 'working'
    const todo = todos[s.chatId] ?? []
    // The agent's own to-do list: the live store while its chat is mounted, else what main read from it.
    const listItems: { text: string; status: string }[] = todo.length
      ? todo.map((t) => ({ text: t.content, status: t.status }))
      : (s.progress?.items ?? [])
    const doneN = listItems.filter((t) => t.status === 'completed').length
    // The live line is the current step only; never the latest message, which is the summary line.
    const step = s.status === 'working' || b?.generating ? b?.step : undefined
    // Its sub-agents and background tasks by name: main's live list, else what its mounted chat says.
    const running = s.status === 'closed' ? [] : (s.running ?? fromWhat(b?.what))
    const full = expanded.has(s.chatId)
    const pics = s.images ?? []
    // The agent's own words: for a working agent the latest sentence it wrote, else its report line.
    // Never a message it received (shared/agent-card.ts); that is at most the "New instruction" note.
    const fallback = summaryLine(
      cardLine({ summary: s.summary, latest: s.latest || s.preview, working }),
      pics.length
    )
    const doing = step && !sameLine(step, fallback) ? step : undefined
    const det = full ? details[s.chatId] : undefined
    // Expanded, the report is shown whole below: row 2 does not repeat its opening.
    const lineInReport = !!det?.report && sameText(det.report.text, fallback)
    const newInstr = !!s.newInstruction && s.status !== 'closed'
    const files = s.files ?? []
    const nudge = s.status !== 'closed' ? nudgeChip(s) : null
    const keepOff = !!s.keepOff && s.status !== 'closed'
    // The quiet meta at the end of row 2: msgs · age (and the cleanup's word).
    // The id is the pill on row 1 (AgentRef), so the meta is the rest: msgs · age.
    const meta = [
      s.messages ? `${s.messages.toLocaleString()} msgs` : '',
      when(s.updatedAt),
      // The cleanup of finished agents: why an open one's folder is kept, or that its folder
      // already went (its next message cuts a fresh one). A closed card's word is its own part.
      s.status === 'closed' ? '' : cleanupWord(s),
      s.folderGone ? 'folder cleaned up' : ''
    ].filter(Boolean)
    // Shown under Needs you (or Closed), it still says which group it belongs to.
    const outsideGroup = !inCustom(s) && s.status !== 'closed' ? memberOf.get(s.chatId) : undefined
    // Working agents are the hero cards; every other agent is a slim one-line row until it is
    // expanded. An ask or an approval keeps its buttons in view.
    const hero = working && !slotPill(s) && !s.queued
    // A question folded "for now" (lib/ask-collapse.ts) lets the card be a slim row again: its one
    // "Asks you: …" line stays under the title. Still Needs you; nothing was answered.
    const askFolded =
      !s.approval && s.status !== 'closed' && !!s.ask && isFolded(folds, s.chatId, s.ask)
    const actionable =
      !!s.approval || (!!s.ask && s.status !== 'closed' && !askFolded) || answered.has(s.chatId)
    // A hand-set note keeps its row open: the note is the point of it. So does "Out of usage
    // until …", the one account line a card ever shows.
    const outOfUsage = !!s.stalledOnLimit && !!s.limitResumeAt && s.status !== 'closed'
    // Slim unless something keeps it open. It stays one line under the pointer; its detail floats
    // beside it in the hover peek (HoverPeek.tsx) instead.
    // The watchdog's line ("Carried on after an error, 2nd try") keeps its row open too: a slim row hides it.
    const carriedOn = !!s.keepNote && /^carried on/i.test(s.keepNote) && s.status !== 'closed'
    // A held agent stays open: "Starts when the Mac is less busy" and its Start now are the whole
    // point of the Queued group (2026-12-21), never hidden behind the pointer.
    // What a review could not check is said on the card, not only under the pointer (2026-12-28).
    const reviewOpen = s.status !== 'closed' && !!reviewNote(s.review)
    const slim =
      !hero && !actionable && !full && !s.hand?.note && !outOfUsage && !carriedOn && !isQueued(s) && !reviewOpen
    // The pictures get their own row under the summary on an open card only, never on a slim row.
    // While its question is open the strip hides (agent-cards.css): it is not the question's.
    const showPics = pics.length > 0 && !slim
    // A slim row under its group label says only the reason ("Build slot", "Not on main yet"), or
    // nothing when there is none: the label and the dot on the wire already say Waiting / Done.
    // In a custom group the label is not the state: the row keeps its whole pill.
    // A slim row in a custom group says its state in a word ("Waiting", "Done"): the label above
    // is the group's, so the word is what tells its state (the reason is the tooltip).
    const groupWord = slim && inCustom(s) && !slotPill(s) ? GROUP_LABEL[groupOf(s)] : null
    // A Waiting card, slim or open, says why in a line of its own under its title (2026-12-16, "if
    // its waiting it should say why": the chip beside the title was cut to "Pung picks what…").
    const slimWhy =
      groupOf(s) === 'waiting' && !s.queued && s.slot?.state !== 'waiting' && s.status !== 'closed'
        ? longReason(s)
        : null
    const sentBack = s.status !== 'closed' ? sentBackLine(s) : null
    // A finished review's outcome has the second line, so the title keeps the whole first one (beside
    // it three reviews read "Review: S…", "Review: A…": nobody could tell which found problems).
    const outcome = isReviewed(s) ? slimReason(s) : null
    const pillWords =
      outcome != null
        ? null
        : groupWord ??
      (slimWhy
        ? slim
          ? null
          : GROUP_LABEL[groupOf(s)]
        : slim && stateShown && !inCustom(s)
          ? slimReason(s)
          : (slotPill(s) ?? stateLabelShort(s)))
    // An open card's pill is its progress meter (2026-12-01): one width on every card, so every
    // card's progress sits at the same place, whatever the title or the state's words. It says the
    // state in a word ("Working", "Build slot"); the whole state line is its tooltip, and what runs
    // in the background moves to the green count after the title (or the chips under the summary).
    const meter =
      !slim && s.status !== 'closed' && s.progress && !isReviewed(s) ? s.progress : undefined
    const meterWord = slimWhy ? GROUP_LABEL[groupOf(s)] : meterWordOf(s)
    // The peek gives a wait's reason a line of its own (the pill keeps the word).
    const peekWhy =
      groupOf(s) === 'waiting' && !s.queued && s.slot?.state !== 'waiting' ? slimReason(s) : null
    const runN = meter && !running.length ? countFromWhy(s.stateWhy) : 0
    // The wait's own line says "Not tested yet" already: once is enough.
    const chipSaid = !!s.review?.untested && /^not tested yet/i.test(slimWhy ?? '')
    const hasChips =
      !!nudge ||
      !!s.keepUntilDone ||
      keepOff ||
      !!s.branch ||
      browserOpen[s.chatId] ||
      (todo.length > 0 && !!b?.generating)
    return (
      <div
        key={s.chatId}
        className={`cr ${s.status} ${s.chatId === activeChatId ? 'here' : ''}${s.chatId === picked ? ' picked' : ''}${s.chatId === sel ? ' kb-sel' : ''}${fresh.includes(s.chatId) ? ' fresh' : ''}${cued[s.chatId] ? ' cued' : ''}${reported[s.chatId] ? ' reported' : ''}${s.chatId === spot ? ' spot' : ''}${full ? ' full' : ''}${pics.length > 0 ? ' has-pics' : ''}${hero ? ' hero' : ''}${slim ? ' slim' : ''}${barOn === s.chatId ? ' bar-on' : ''}${dragging === s.chatId ? ' dragging' : ''}${linger.lingers.has(s.chatId) ? ' lingering' : ''}${linger.arrived.has(s.chatId) ? ' arrived' : ''}`}
        onContextMenu={cardMenu(s)}
        data-group={memberOf.get(s.chatId)?.id}
        // pointermove too: a card that slides under a still pointer (the list reorders live) gets
        // no enter event until the pointer moves.
        onPointerEnter={() => {
          hover.enter(s.chatId)
          if (slim) peekEnter(s.chatId)
        }}
        onPointerMove={() => {
          hover.enter(s.chatId)
          if (slim) peekEnter(s.chatId)
        }}
        onPointerLeave={() => {
          hover.leave(s.chatId)
          rowPeek.leave(s.chatId)
        }}
        onPointerDown={() => rowPeek.clear()}
        style={
          {
            '--bar-n': s.status === 'closed' ? 2 : 5,
            ...(cued[s.chatId] ? { '--cue-delay': `${cued[s.chatId].delay}ms` } : {})
          } as React.CSSProperties
        }
        data-chat={s.chatId}
        data-status={s.status}
        data-state={groupOf(s)}
        data-testid="conductor-session"
      >
        <i className="cr-bloom" aria-hidden="true" />
        {working && <i className="cr-flow" aria-hidden="true" />}
        {slim && peekOn === s.chatId && (
          <HoverPeek
            chatId={s.chatId}
            anchor={() =>
              rootRef.current?.querySelector<HTMLElement>(
                `.cr[data-chat="${CSS.escape(s.chatId)}"]`
              ) ?? null
            }
            onEnter={() => peekEnter(s.chatId)}
            onLeave={() => rowPeek.leave(s.chatId)}
            onOpen={() => {
              rowPeek.clear()
              setPicked(s.chatId)
              setInspecting(s.chatId)
            }}
          >
            <div className="hpk-head">
              <AgentIcon topic={agentTopic(s)} size={18} />
              <span className="hpk-title">{titleWithoutKey(s.title) || 'Untitled'}</span>
              {/* The state in a word; the whole state line is its tooltip. */}
              <span
                className={`cd-pill ${stateTone(s)}${slotPill(s) ? ' slot-wait' : ''}`}
                title={stateTip(s, slotPill(s) ?? stateLabel(s))}
              >
                <i />
                <span className="hpk-pill-t">{peekWhy ? GROUP_LABEL.waiting : meterWord}</span>
              </span>
            </div>
            {peekWhy && (
              <p className="hpk-why" data-testid="agent-hover-peek-why">
                {peekWhy}
              </p>
            )}
            {sentBack && <p className="hpk-why cr-sent-back">{sentBack}</p>}
            {s.status !== 'closed' && <ReviewNote review={s.review} />}
            {(doing || fallback) && (
              <p className="hpk-sum" data-testid="agent-hover-peek-summary">
                {doing ? summaryLine(doing) : fallback}
              </p>
            )}
            {s.ask?.question && s.status !== 'closed' && (
              <p className="hpk-ask" title={s.ask.question}>
                <b>Asks you:</b> {s.ask.question}
              </p>
            )}
            {running.length > 0 && (
              <div className="hpk-run">
                <RunningMini items={running} onOpen={(it) => openRunning(s.chatId, it)} />
              </div>
            )}
            {pics.length > 0 && (
              <PeekPicture
                key={pics[0]}
                src={pics[0]}
                more={pics.length - 1}
                onOpen={() => {
                  rowPeek.clear()
                  openImage(pics[0], pics)
                }}
              />
            )}
            <div className="hpk-meta">
              <AgentRef s={s} />
              <span>{meta.join(' · ')}</span>
            </div>
          </HoverPeek>
        )}
        <button
          className="cr-open"
          {...dragProps(s)}
          onClick={(e) => {
            if (openBesideKey(e, workspaceId, s.chatId)) return
            setPicked(s.chatId)
            setInspecting(s.chatId)
          }}
          title={summaryLine(s.summary || s.title, pics.length)}
        >
          <i
            className={`cr-dot ${stateTone(s)}${reported[s.chatId] ? ' shift' : ''}`}
            style={
              reported[s.chatId]
                ? ({
                    '--from': reported[s.chatId].from,
                    '--cue-delay': `${reported[s.chatId].delay}ms`
                  } as React.CSSProperties)
                : undefined
            }
          />
          <span className="cr-main">
            {/* Row 1: tile · title · progress and the status pill. */}
            <span className="cr-top">
              <AgentIcon topic={agentTopic(s)} size={20} />
              <AgentRef s={s} />
              <span className="cr-title">
                <MatchText text={titleWithoutKey(s.title) || 'Untitled'} query={searchQuery} />
              </span>
              {s.sleeping && <SleepHint />}
              {slim && s.status !== 'closed' && (
                <BrowsingHint chatId={s.chatId} working={working} />
              )}
              {slim && <RunningCount items={running} />}
              {slim && s.status !== 'closed' && s.keepUntilDone && <KeepChip s={s} />}
              {runN > 0 && (
                <span className="rm-count" data-testid="running-mini-count" title={s.stateWhy}>
                  <i aria-hidden="true" />
                  {runN}
                </span>
              )}
              {linger.lingers.has(s.chatId) ? (
                <span className="cr-linger-pill" data-testid="conductor-linger" aria-hidden="true">
                  → {GROUP_LABEL[linger.lingers.get(s.chatId)!.to]}
                </span>
              ) : meter ? (
                <ProgressPill
                  progress={meter}
                  word={meterWord}
                  reason={groupOf(s) === 'waiting' && !slimWhy ? slimReason(s) : null}
                  group={`${stateTone(s)}${slotPill(s) ? ' slot-wait' : ''}`}
                  title={stateTip(s, slotPill(s) ?? stateLabel(s))}
                />
              ) : (
                pillWords && (
                  <span
                    className={`cd-pill cr-pill ${stateTone(s)}${slotPill(s) ? ' slot-wait' : ''}${(slim && stateShown && !inCustom(s)) || groupWord ? ' reason' : ''}${groupWord ? ' in-group' : ''}`}
                    data-testid="conductor-pill"
                    // In a narrow column a hero's pill is only its dot: the words live on as its tooltip.
                    title={stateTip(s, slotPill(s) ?? stateLabel(s))}
                  >
                    <i />
                    {pillWords}
                  </span>
                )
              )}
            </span>
            {slimWhy && !linger.lingers.has(s.chatId) && (
              <span
                className="cr-slim-why"
                data-testid="conductor-slim-why"
                title={stateTip(s)}
              >
                {slimWhy}
              </span>
            )}
            {outcome && !linger.lingers.has(s.chatId) && (
              <span
                className="cr-slim-why cr-outcome"
                data-testid="conductor-outcome"
                title={stateTip(s)}
              >
                <b className={reviewFailed(s) ? 'rv-problems' : undefined}>{outcome}</b>
                {sentBack && ` · ${sentBack[0].toLowerCase()}${sentBack.slice(1)}`}
              </span>
            )}
            {/* Everything under row 1; a slim row folds it away (agent-cards.css animates it). */}
            <span className="cr-rest">
              <span className="cr-rest-in">
                {/* Row 2: one line of what it says or does, the meta at its end. */}
                <span className="cr-row2">
                  {/* Browsing now: in the live line, which the hover toolbar never covers. */}
                  {!slim && s.status !== 'closed' && (
                    <BrowsingHint chatId={s.chatId} working={working} word />
                  )}
                  {doing ? (
                    <span className="cr-line live">
                      <i className="cr-live" />
                      {summaryLine(doing)}
                    </span>
                  ) : (
                    <span className="cr-line">{s.approval || lineInReport ? '' : fallback}</span>
                  )}
                  {newInstr && (
                    <span
                      className="cr-new-instr"
                      data-testid="conductor-new-instruction"
                      title="It was sent a new instruction after its last words. Open the details to read it."
                    >
                      New instruction
                    </span>
                  )}
                  {/* A closed card: when the cleanup deletes it, or why it keeps it. Never
                      dropped like the meta; the summary gives way first. */}
                  {s.status === 'closed' && cleanupWord(s) && (
                    <span
                      className="cr-gone"
                      data-testid="conductor-cleanup-word"
                      title={cleanupWord(s)}
                    >
                      {cleanupWord(s)}
                    </span>
                  )}
                  {/* Whole parts only: one that does not fit drops out (agent-cards.css), it is
                      never cut inside "#157". */}
                  <span className="cr-when" title={meta.join(' · ')}>
                    {/* To-do progress: a thin bar and "2/5" at the start of the meta, not a pill of its own. */}
                    {!slim && listItems.length > 0 && s.status !== 'closed' && (
                      <span
                        className={`cr-todo-meter${doneN === listItems.length ? ' all' : ''}`}
                        data-testid="card-todos"
                        title={`${doneN} of ${listItems.length} to-dos done`}
                      >
                        <span className="cr-bar" data-testid="card-todos-chip">
                          <i style={{ width: `${(doneN / listItems.length) * 100}%` }} />
                        </span>
                        {doneN}/{listItems.length}
                      </span>
                    )}
                    {meta.map((m, i) => (
                      <span key={i} className="cr-m">
                        {i ? ` · ${m}` : m}
                      </span>
                    ))}
                  </span>
                </span>
                {outsideGroup && (
                  <span className="cr-gtag" data-testid="conductor-group-tag">
                    <AgentIcon
                      topic={isAgentTopic(outsideGroup.icon) ? outsideGroup.icon : 'default'}
                      size={14}
                      named={false}
                    />
                    In {outsideGroup.name}
                  </span>
                )}
                {/* What runs in the background, by name: the opened strip, mini. */}
                <RunningMini items={running} onOpen={(it) => openRunning(s.chatId, it)} />
                {s.hand?.note && (
                  <span
                    className="cr-hand-note"
                    data-testid="conductor-hand-note"
                    title={`${s.hand.note}${s.hand.at ? ` · set ${when(s.hand.at)}` : ''}`}
                  >
                    {s.hand.note}
                  </span>
                )}
                {s.queued && (
                  <span className="cr-line" data-testid="conductor-held">
                    Starts when the Mac is less busy
                    {/* Inside the card's own button: a span that acts as one (no nested <button>). */}
                    <span
                      role="button"
                      tabIndex={0}
                      className="cr-held-start"
                      data-testid="conductor-held-start"
                      title="Start this agent now, busy or not"
                      onClick={(e) => {
                        e.stopPropagation()
                        void window.cove.conductorStartHeld(s.chatId)
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return
                        e.preventDefault()
                        e.stopPropagation()
                        void window.cove.conductorStartHeld(s.chatId)
                      }}
                    >
                      Start now
                    </span>
                  </span>
                )}
                {s.slot?.state === 'running' && s.slot.late && (
                  <span className="cr-line cr-slot late" data-testid="conductor-slot-late">
                    Waited long for a build slot, running anyway
                  </span>
                )}
                {s.slot?.state === 'waiting' && !full && (
                  // The pill says it waits for a build slot; this lets the person run it anyway.
                  <span className="cr-line cr-slot waiting" data-testid="conductor-slot">
                    <span className="cr-slot-words">{slotWords(s.slot)}</span>
                    {/* Inside the card's own button: a span that acts as one (no nested <button>). */}
                    <span
                      role="button"
                      tabIndex={0}
                      className="cr-slot-skip"
                      data-testid="conductor-slot-skip"
                      title="Let this one run now, over the limit"
                      onClick={(e) => {
                        e.stopPropagation()
                        void window.cove.governorSkip(s.chatId)
                      }}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter' && e.key !== ' ') return
                        e.preventDefault()
                        e.stopPropagation()
                        void window.cove.governorSkip(s.chatId)
                      }}
                    >
                      Run now
                    </span>
                  </span>
                )}
                {((s.review && (!chipSaid || hasChips)) || (full && hasChips)) && (
                  <span className="cr-chips">
                    {!chipSaid && <ReviewChip review={s.review} />}
                    {s.branch && (
                      <span className="cr-chip" title={s.branch}>
                        <svg
                          viewBox="0 0 16 16"
                          width="11"
                          height="11"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                        >
                          <circle cx="4.5" cy="3.4" r="1.4" />
                          <circle cx="4.5" cy="12.6" r="1.4" />
                          <circle cx="11.5" cy="5" r="1.4" />
                          <path d="M4.5 4.8v6.4M11.5 6.4c0 3.2-7 2.2-7 4.8" />
                        </svg>
                        <span className="cr-chip-t">{s.branch}</span>
                        {files.length > 0 && (
                          <em>
                            {files.length} {files.length === 1 ? 'file' : 'files'}
                          </em>
                        )}
                        {s.unmerged ? (
                          <em
                            className={s.unmergedApprox ? 'cr-approx' : undefined}
                            title={unmergedTitle(s)}
                            data-testid="conductor-unmerged"
                          >
                            {s.unmergedApprox ? '~' : ''}
                            {s.unmerged} unmerged
                          </em>
                        ) : null}
                      </span>
                    )}
                    {browserOpen[s.chatId] && <span className="cr-chip">Browser open</span>}
                    {s.status !== 'closed' && s.keepUntilDone && <KeepChip s={s} />}
                    {nudge && <NudgeChip chip={nudge} />}
                    {keepOff && (
                      <span
                        className="cr-chip cr-nudge off"
                        data-testid="conductor-nudge-off"
                        title="You switched this off: the Conductor will not tell it to continue when it stops early."
                      >
                        nudges off
                      </span>
                    )}
                  </span>
                )}
                {s.status !== 'closed' && <ReviewNote review={s.review} />}
              </span>
            </span>
          </span>
        </button>
        {showPics && (
          // Its own row under the summary: as many as the card's width holds, newest first, "+N".
          <div className="cr-pics" data-testid="conductor-pics">
            <AgentThumbs images={pics} onOpen={openImage} />
          </div>
        )}
        <SimThumb chatId={s.chatId} />
        {s.approval && (
          <div className="cr-ask" data-testid="conductor-approval">
            <ApprovalWhat key={s.approval.requestId} approval={s.approval} />
            <span className="cr-ask-btns">
              <PermissionButtons
                testid="conductor"
                onAllow={() => answerApproval(s, true)}
                onDeny={() => answerApproval(s, false)}
                extra={
                  s.approval.turnTrust ? (
                    <TurnTrust onClick={() => answerApproval(s, true, true)} />
                  ) : undefined
                }
                openOnly={s.approval.openOnly}
                onInspect={() => switchTo(s.chatId)}
              />
            </span>
          </div>
        )}
        <ConductorCardAsk
          s={s}
          sent={answered.get(s.chatId)?.sent}
          failed={answered.get(s.chatId)?.failed}
          onAnswer={(a) => answerAsk(s, a)}
          onFailed={(why) => askFailed(s, why)}
          onCheck={() => switchTo(s.chatId)}
          onOpenImage={(src) => openAskImage(s, src)}
        />
        {outOfUsage && s.limitResumeAt && (
          // The account is the Conductor's to pick and switch, so the card never names it. It
          // speaks only when every account is out, in plain words; it carries on by itself then.
          <div className="cr-limit" data-testid="conductor-account-row">
            <span>Out of usage until {formatReset(s.limitResumeAt)}</span>
          </div>
        )}
        {s.keepNote && !/^needs you\b/i.test(s.keepNote) && s.status !== 'closed' && (
          <span
            className={`cd-kept${/^carried on/i.test(s.keepNote) ? '' : ' warn'}`}
            data-testid="conductor-kept"
            title={s.keepNote}
          >
            {s.keepNote}
          </span>
        )}
        {full && (
          <div className="cr-more">
            {listItems.length > 0 && (
              <ul className="cr-todos" data-testid="card-todos-list">
                {listItems.map((t, i) => (
                  <li key={i} className={`cr-todo cr-todo-${t.status}`}>
                    <span className="cr-todo-dot" aria-hidden />
                    {t.text}
                  </li>
                ))}
              </ul>
            )}
            <CardDetails
              s={s}
              d={det}
              what={running.map((r) => r.label)}
              shown={doing ? summaryLine(doing) : lineInReport ? '' : fallback}
            />
            {files.length > 0 && (
              <ul className="cr-files">
                {files.slice(0, 8).map((f) => (
                  <li key={f}>{f}</li>
                ))}
                {files.length > 8 && <li>+{files.length - 8} more</li>}
              </ul>
            )}
            {peeking === s.chatId && (
              <pre className="cd-peek">{tailWithSent(peekText, sentFrom[s.chatId] ?? [])}</pre>
            )}
            {peeking !== s.chatId && (sentFrom[s.chatId]?.length ?? 0) > 0 && (
              <ul className="cc-sent" data-testid="card-composer-sent">
                {sentFrom[s.chatId]!.map((m) => (
                  <li key={m.id}>
                    {m.text || `${m.pics} picture${m.pics > 1 ? 's' : ''}`}
                    <small>
                      {m.text && m.pics ? `${m.pics} picture${m.pics > 1 ? 's' : ''} · ` : ''}
                      {m.queued ? 'queued · sent when its turn ends' : 'sent'}
                    </small>
                  </li>
                ))}
              </ul>
            )}
            {s.status !== 'closed' && (
              <CardComposer
                chatId={s.chatId}
                label={s.ticket != null ? ticketLabel(s.ticket) : s.title}
                busy={!!b?.generating || s.status === 'working'}
                onSent={onCardSent}
                onFocusChange={onComposerFocus}
              />
            )}
          </div>
        )}
        <span className="cr-actions" onClick={(e) => e.stopPropagation()}>
          {groupOf(s) === 'idle' && !mini && (
            <>
              <button
                className="cr-act txt"
                data-testid="stopped-ask-report"
                data-tip="Ask for a report: send it a short note to end with its status"
                aria-label="Ask for a report"
                onClick={() => void window.cove.conductorAskReport(workspaceId, s.chatId)}
              >
                <span className="cr-act-word">Ask for a report</span>
                <svg
                  className="cr-act-glyph"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                >
                  <path
                    d="M3 3.5h10a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H8l-3 2.5V11.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1Z"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              <button
                className="cr-act txt"
                data-testid="stopped-close"
                data-tip="Close this agent (a follow-up reopens it)"
                aria-label="Close"
                onClick={() => void window.cove.conductorClose(workspaceId, s.chatId)}
              >
                <span className="cr-act-word">Close</span>
                <svg
                  className="cr-act-glyph"
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  aria-hidden="true"
                >
                  <circle
                    cx="8"
                    cy="8"
                    r="5.6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.3"
                  />
                  <path
                    d="M6 6l4 4M10 6l-4 4"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                  />
                </svg>
              </button>
            </>
          )}
          <button
            className="cr-act"
            data-tip={askFolded ? 'Show the question (→)' : full ? 'Hide details' : 'Show details'}
            aria-label={askFolded ? 'Show the question' : full ? 'Hide details' : 'Show details'}
            aria-expanded={askFolded ? false : full}
            onClick={() =>
              askFolded && s.ask
                ? foldAsk(s.chatId, s.ask, false)
                : setExpanded((e) => toggle(e, s.chatId))
            }
          >
            <svg
              viewBox="0 0 16 16"
              width="13"
              height="13"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ transform: full && !askFolded ? 'rotate(180deg)' : 'none' }}
            >
              <path d="M4 6l4 4 4-4" />
            </svg>
          </button>
          {s.status === 'closed' ? (
            <button
              className="cr-act"
              data-tip="Reopen this agent"
              aria-label="Reopen"
              onClick={() => void window.cove.conductorReopen(workspaceId, s.chatId)}
            >
              <svg
                viewBox="0 0 16 16"
                width="13"
                height="13"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M13 8a5 5 0 1 1-1.5-3.5M13 2.5v3h-3" />
              </svg>
            </button>
          ) : (
            <>
              <button
                className="cr-act"
                data-tip={
                  s.keepOff
                    ? 'Keep going: off. Click to have the Conductor tell it to continue when it stops early'
                    : 'Keep going: on. The Conductor tells it to continue when it stops early'
                }
                aria-label={s.keepOff ? 'Keep going: off' : 'Keep going: on'}
                aria-pressed={!s.keepOff}
                data-testid="conductor-keepgoing-toggle"
                onClick={() =>
                  void window.cove.conductorSetKeepGoing(workspaceId, s.chatId, !!s.keepOff)
                }
              >
                <svg
                  viewBox="0 0 16 16"
                  width="13"
                  height="13"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{ opacity: s.keepOff ? 0.45 : 1 }}
                >
                  <path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3" />
                </svg>
              </button>
              <button
                className="cr-act"
                data-tip="Peek at its latest messages"
                aria-label="Peek"
                aria-expanded={peeking === s.chatId}
                onClick={() => {
                  if (!full) setExpanded((e) => toggle(e, s.chatId))
                  peek(s.chatId)
                }}
              >
                <svg
                  viewBox="0 0 16 16"
                  width="13"
                  height="13"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
                  <circle cx="8" cy="8" r="1.8" />
                </svg>
              </button>
              <AgentStateMenu workspaceId={workspaceId} s={s} variant="bar" />
            </>
          )}
          <DeleteAgentButton
            workspaceId={workspaceId}
            s={s}
            running={working || !!busy[s.chatId]?.turnActive}
          />
        </span>
      </div>
    )
  }

  // One view of the column: the cards (id null) or one session. `ghost` is the copy that slides out.
  const view = (id: string | null, ghost = false): React.JSX.Element => (
    <>
      {id && sessions.some((x) => x.chatId === id) ? (
        <SessionInspector
          workspaceId={workspaceId}
          session={sessions.find((x) => x.chatId === id)!}
          sessions={sessions}
          load={state.load}
          ghost={ghost}
          mini={mini}
          onSwitch={switchTo}
          onBack={() => setInspecting(null)}
          onShowGroup={(f) => {
            setFilter(f)
            setInspecting(null)
          }}
          onOpenChat={() => {
            // A modal over the Conductor (its ⤢ header button leaves for the full chat); with the
            // agent's page beside the chat when it has one.
            const st = useStore.getState()
            const hasPage =
              !!st.browsingAt[id] || !!localStorage.getItem(`paneUrl:${workspaceId}::${id}`)
            if (st.dock?.chatId === id) st.setDockBig(id, hasPage)
            else open(id)
          }}
        />
      ) : (
        <div ref={fadeRef} className={`cd-list ${mini ? 'compact' : 'cards'}`}>
          <div className="cd-listhead">
            <span
              className="cd-h2"
              data-testid={activeChatId === state.chatId ? 'conductor-main-here' : undefined}
            >
              Conductor agents{' '}
              <span className="cd-count" data-testid="conductor-agents-count">
                {liveCount}
              </span>
            </span>
            <MacStatus load={state.load} sessions={sessions} />
            {state.unlinked.length > 0 && (
              <button
                className="cd-connect-btn"
                data-testid="conductor-connect-open"
                onClick={() => setConnecting((v) => !v)}
              >
                ↪ Connect agent
              </button>
            )}
            {/* In a narrow list the filter and the search icon move as one: where they do not fit
                beside the heading, the pair takes the next line, never the icon alone. */}
            <span className={mini ? 'cd-head-tools' : 'cd-head-tools wide'}>
              <AgentFilters
                value={filter}
                onChange={(f) => {
                  setFilter(f)
                  setCap(FIRST_CARDS)
                }}
                counts={counts}
                waitingWhy={waitingReasons(sessions)}
                compact={mini}
              />
              {sessions.length > 8 && mini && !searchShown && (
                <button
                  ref={searchIcon}
                  className="cd-search-open"
                  data-testid="agents-search-open"
                  aria-label="Search"
                  title="Search (⌘K)"
                  onClick={() => window.dispatchEvent(new CustomEvent(OPEN_SEARCH))}
                >
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
                    <circle
                      cx="7"
                      cy="7"
                      r="4.75"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                    />
                    <path
                      d="M10.5 10.5 14 14"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                    />
                  </svg>
                </button>
              )}
            </span>
          </div>
          {/* Under the header, on the cards' left edge. */}
          {state.mainBehind && (
            <p className="cd-behind" data-testid="conductor-main-behind">
              <span>
                {state.mainBehind.branch} is {state.mainBehind.behind} commit
                {state.mainBehind.behind === 1 ? '' : 's'} behind{' '}
                {state.mainBehind.remote.split('/')[0]}. Counts are against{' '}
                {state.mainBehind.remote}.
              </span>
              <button
                disabled={pulling}
                onClick={() => {
                  setPulling(true)
                  setPullError('')
                  void window.cove
                    .conductorPullMain(workspaceId)
                    .then((r) => setPullError(r.ok ? '' : (r.error ?? 'Could not pull')))
                    .finally(() => setPulling(false))
                }}
              >
                {pulling ? 'Pulling…' : 'Pull'}
              </button>
              {pullError && <span className="cd-behind-err">{pullError}</span>}
            </p>
          )}
          {connecting && state.unlinked.length > 0 && (
            <div className="cd-connect-pop">
              <div className="cd-h">Chats not connected to the Conductor</div>
              {(allUnlinked ? state.unlinked : state.unlinked.slice(0, 6)).map((c) => (
                <div key={c.chatId} className="cd-row unlinked">
                  <button className="cd-open" onClick={() => open(c.chatId)}>
                    <span className="cd-title">{c.title || 'Untitled'}</span>
                  </button>
                  <span className="cd-actions">
                    <button
                      data-testid="conductor-connect"
                      onClick={() => void window.cove.conductorConnect(workspaceId, c.chatId)}
                    >
                      Connect
                    </button>
                  </span>
                </div>
              ))}
              {!allUnlinked && state.unlinked.length > 6 && (
                <button className="cd-h cd-fold" onClick={() => setAllUnlinked(true)}>
                  ▸ Show all {state.unlinked.length}
                </button>
              )}
            </div>
          )}
          {sessions.length > 8 && searchShown && (
            <input
              className="cd-search"
              type="search"
              placeholder={mini ? 'Search agents' : 'Search agents, #142 or WD-299'}
              aria-label="Search agents"
              data-testid="agents-search"
              autoFocus={mini && searchOpen}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape' || !mini) return
                // Esc folds the box back to its icon here; it never also closes an opened agent.
                e.preventDefault()
                e.stopPropagation()
                setQuery('')
                setSearchOpen(false)
                e.currentTarget.blur()
              }}
              onBlur={(e) => {
                if (mini && !e.currentTarget.value.trim()) setSearchOpen(false)
              }}
            />
          )}
          {!mini && (
            <ConductorCleanupNotices
              workspaceId={workspaceId}
              onReview={(id) => {
                setPicked(id)
                setInspecting(id)
              }}
            />
          )}
          {filter === 'closed' && state.cleanupDays != null && (
            <p className="cc-closed-rule" data-testid="closed-rule">
              <span className="cc-closed-rule-t">
                {closedRuleLine(state.cleanupDays, !!state.cleanupAsks)}
              </span>
              <button
                className="cc-link"
                data-testid="closed-rule-setting"
                onClick={() => {
                  askSettingFocus('cleanup-days')
                  window.dispatchEvent(
                    new CustomEvent('cove:open-settings', { detail: { section: 'conductor' } })
                  )
                }}
              >
                {state.cleanupDays > 0 ? 'Change' : 'Turn on'}
              </button>
            </p>
          )}
          {filter === 'closed' && !mini && (
            <div className="cc-closed-tools">
              <div className="cc-closed-row">
                <button
                  className="cc-link"
                  data-testid="cleanup-open"
                  onClick={() => setCleanOpen((v) => !v)}
                >
                  {cleanOpen ? 'Hide clean-up' : 'Clean up old agents now…'}
                </button>
                {counts.closed > 0 && (
                  <button
                    className="cc-link danger"
                    data-testid="delete-all-closed"
                    title="One confirmation lists every closed agent; you can undo for a few seconds."
                    onClick={() => deleteAllClosed(workspaceId)}
                  >
                    Delete all closed…
                  </button>
                )}
              </div>
              {cleanOpen && <CleanupPreview days={cleanDays} onClose={() => setCleanOpen(false)} />}
            </div>
          )}
          {flat.length === 0 && (
            <p className="cd-hint" data-testid="conductor-empty">
              {searching
                ? filter === 'active'
                  ? 'No agent matches.'
                  : `No match in ${FILTER_LABEL[filter]}.`
                : filter === 'active' && counts.closed > 0
                  ? 'Nothing open right now.'
                  : FILTER_EMPTY[filter]}
            </p>
          )}
          {flat.length > 0 && (
            <div
              ref={treeRef}
              className={`cd-tree cards${mini ? ' compact' : ''}${fresh.length ? ' spawning' : ''}`}
              style={refColumn(flat)}
              data-testid="conductor-tree"
              data-held={frozen ? 'true' : undefined}
              onPointerEnter={() => holdOrder('pointer', true)}
              onPointerLeave={() => holdOrder('pointer', false)}
            >
              <span className="cd-root" title="Conductor" />
              <span className="cd-spine" aria-hidden="true">
                {sessions.some((x) => groupSessions([x])[0]?.key === 'working') && (
                  <i className="cd-spine-flow" />
                )}
              </span>
              {pulses.map((p) => (
                <span
                  key={p.id}
                  className="cd-pulses"
                  aria-hidden="true"
                  data-testid="conductor-pulse"
                >
                  <i
                    className={`cd-pulse ${p.dir}`}
                    style={
                      {
                        '--y': `${p.y}px`,
                        '--x': `${p.x}px`,
                        '--y0': `${p.y0}px`,
                        '--sp': `${p.sp}px`,
                        '--sx': `${p.nx - p.sp}px`,
                        '--dur': `${p.dur}ms`,
                        '--delay': `${p.delay}ms`,
                        '--c': p.color
                      } as React.CSSProperties
                    }
                  />
                  <i
                    className="cd-ping"
                    style={
                      {
                        '--delay': `${p.dir === 'send' ? p.delay : p.delay + p.dur - 120}ms`,
                        '--c': p.color,
                        '--y0': `${p.y0}px`,
                        '--nx': `${p.nx}px`
                      } as React.CSSProperties
                    }
                  />
                </span>
              ))}
              {flat.slice(0, cap).flatMap((s, i) => {
                // A thin quiet label where a group starts (Needs you, Working, Waiting, Done) when
                // the list holds more than one group; not in the compact column or a search.
                // One flat keyed list (flatMap): a card returned inside a nested array when first
                // of its group and bare otherwise was remounted whenever that changed (an agent
                // going from Waiting to Working), which replayed its entrance and dropped its input.
                const g = sectionAt(s)
                const first = i === 0 || sectionAt(flat[i - 1]) !== g
                const custom = g.startsWith('group:') ? groupById.get(g.slice(6)) : undefined
                // The compact column shows only the custom groups' labels.
                if (
                  !first ||
                  query.trim() ||
                  (mini ? !custom : new Set(flat.map(sectionAt)).size < 2)
                )
                  return [row(s)]
                const n = flat.filter((x) => sectionAt(x) === g).length
                const drop = !mini && dragging && dropFor(g)(dragging)
                if (custom)
                  return [
                    <div
                      key={`grp-${g}`}
                      className={`cr-grp-label custom${drop ? ' drop-ok' : ''}${dropOver === g ? ' drop-over' : ''}`}
                      data-motion={`grp-${g}`}
                      data-testid="conductor-group-label"
                      data-group={custom.id}
                      data-by={custom.by}
                      title={`${custom.name} · made by ${custom.by === 'person' ? 'you' : 'the Conductor'}`}
                      onContextMenu={(e) => {
                        e.preventDefault()
                        setGroupMenu({ kind: 'group', g: custom, x: e.clientX, y: e.clientY })
                      }}
                      onDoubleClick={() => {
                        const r = (
                          document.querySelector(
                            `[data-group="${custom.id}"].cr-grp-label`
                          ) as HTMLElement | null
                        )?.getBoundingClientRect()
                        setGroupMenu({
                          kind: 'group',
                          g: custom,
                          x: r?.left ?? 0,
                          y: r?.bottom ?? 0,
                          rename: true
                        })
                      }}
                      {...(mini ? {} : dropProps(g))}
                    >
                      <AgentIcon
                        topic={isAgentTopic(custom.icon) ? custom.icon : 'default'}
                        size={mini ? 14 : 16}
                        named={false}
                      />
                      <span className="cgl-name">{custom.name}</span>
                      <em>{n}</em>
                      {!mini && (
                        <button
                          type="button"
                          className={`cgl-more${groupMenu?.kind === 'group' && groupMenu.g.id === custom.id ? ' open' : ''}`}
                          aria-label={`${custom.name}: rename or delete`}
                          data-testid="conductor-group-more"
                          onClick={(e) => {
                            e.stopPropagation()
                            const r = e.currentTarget.getBoundingClientRect()
                            setGroupMenu({
                              kind: 'group',
                              g: custom,
                              x: r.right - 220,
                              y: r.bottom + 4
                            })
                          }}
                        >
                          <svg
                            viewBox="0 0 16 16"
                            width="13"
                            height="13"
                            fill="currentColor"
                            aria-hidden="true"
                          >
                            <circle cx="3.5" cy="8" r="1.2" />
                            <circle cx="8" cy="8" r="1.2" />
                            <circle cx="12.5" cy="8" r="1.2" />
                          </svg>
                        </button>
                      )}
                    </div>,
                    row(s)
                  ]
                // Held until the Mac has room (2026-12-21, "the queue doesnt show up here?").
                if (g === 'queued')
                  return [
                    <div
                      key="grp-queued"
                      className="cr-grp-label queued"
                      data-motion="grp-queued"
                      data-testid="conductor-group-label"
                      title="Held until the Mac has room: each starts by itself when the load drops, or now with Start now."
                    >
                      Queued
                      <em>{n}</em>
                    </div>,
                    row(s)
                  ]
                const st = g as ReturnType<typeof groupOf>
                return [
                  <div
                    key={`grp-${g}`}
                    className={`cr-grp-label ${st}${drop ? ' drop-ok' : ''}${dropOver === g ? ' drop-over' : ''}`}
                    data-motion={`grp-${g}`}
                    data-testid="conductor-group-label"
                    {...(mini ? {} : dropProps(g))}
                  >
                    {GROUP_LABEL[st]}
                    <em>{n}</em>
                  </div>,
                  row(s)
                ]
              })}
            </div>
          )}
        </div>
      )}
    </>
  )

  return (
    <div
      className="cd"
      data-testid="conductor-panel"
      ref={rootRef}
      onPointerLeave={() => holdOrder('pointer', false)}
    >
      {shown && <Lightbox image={shown} gallery={gallery} onClose={() => setShown(null)} />}
      {live && !mini && <SimModalHost workspaceId={workspaceId} />}
      {groupMenu && (
        <AgentGroupMenu
          workspaceId={workspaceId}
          groups={orderedGroups(state?.groups ?? [])}
          target={groupMenu}
          onClose={closeGroupMenu}
        />
      )}
      <div className="cd-views">
        {leaving && (
          <div
            key={`out-${leaving.id ?? 'list'}`}
            className={`cd-view cd-out ${leaving.dir}${leaving.quick ? ' quick' : ''}`}
            aria-hidden="true"
            inert
          >
            {view(leaving.id, true)}
          </div>
        )}
        <div
          key={`in-${inspecting ?? 'list'}`}
          className={`cd-view ${leaving ? `cd-in ${leaving.dir}${leaving.quick ? ' quick' : ''}` : ''}`}
        >
          {view(inspecting)}
        </div>
      </div>
    </div>
  )
}
