import { useUserApps } from '../lib/user-apps'
import { joinedTurn, sendAgainOf, withSend, type TurnSend } from '../lib/stopped-by-switch'
import {
  foldOfflineRuns,
  friendlyFailure,
  isOfflineBubble,
  NO_INTERNET_NOTE,
  OFFLINE_PREFIX
} from '../../../shared/network-failure'
import {
  MOVED_LINE,
  MOVE_EVERY_MS,
  MOVE_RETRY_MS,
  PAUSED_LINE,
  STOPPED_LINE,
  notReadLine,
  WAITS_LINE,
  fromCutRun,
  isKeyBoxStep,
  finishingLine,
  mayCutStep,
  pauseLineOf,
  stepRule,
  switchedLine,
  type CutWhy
} from '../../../shared/queued-interrupt'
import { answersPerson, progressUpdates } from '../../../shared/progress-update'
import { interjectionNote, stripInterjection } from '../../../shared/interjection'
import { isAutoAllowLine } from '../../../shared/auto-allow'
import { cmdKey, ctrlKey } from '../lib/platform'
import { plainToolWords } from '../../../shared/claim-check'
import { SignInCard } from './SignInCard'
import { AccountKeyForm } from './AccountKeyForm'
import { spendLine } from '../../../shared/key-spend'
import type { AuthWaitView } from '../../../shared/auth-expired'
import { visiblePoll } from '../lib/sight'
import { mayTakeFocus, refocus } from '../lib/composer-autofocus'
import { useSavedPrompts, type SavedPrompt } from '../lib/saved-prompts'
import { CATALOG } from '../../../shared/app-catalog'
import { describeApproval, SHIP_PAGE_TOOL, SHIP_SEND_TOOL, UPLOAD_TOOL } from '../../../shared/approval-words'
import { isTodosTool, parseTodosCall } from '../../../shared/agent-todos'
import {
  askBlockOf,
  isStatusTool,
  parseStatusCall,
  withoutProtocol,
  type AgentStatusCall
} from '../../../shared/agent-status'
import './approval-ask.css'
import './composer-narrow.css'
import { GhostGlyph } from './GhostGlyph'
import {
  currentStep,
  noteSubagentEvent,
  progressOf,
  type SubActivity
} from '../../../shared/subagent-activity'
import { SavedPromptsBar } from './SavedPrompts'
import { LibraryGlyph, PromptLibraryButton } from './PromptLibraryButton'
import { openPromptLibrary } from '../lib/prompt-library'
import { promptFromMessage } from '../../../shared/prompt-library'
import { floatStatus, plainText } from '../../../shared/float-chat'
import { allOutText, formatReset, switchNote } from '../../../shared/account-limits'
import { groupModelOptions, modelPillLabel } from '../../../shared/model-groups'
import { AUTO_MODEL, autoHint, isAutoModel, type AutoPick } from '../../../shared/auto-model'
import { APPLE_LABEL, appleKindOf, type AppleModelRow } from '../../../shared/apple-chat'
import { promptLink } from '../../../shared/prompt-link'
import { chatNow, liveLine, stepLine, type LiveEntry } from '../../../shared/chat-now'
import { AUTO_PROMPT, saidDone } from '../../../shared/auto-mode'
import { DecisionCard } from './DecisionCard'
import { DecisionPlace, DecisionPointer, useAgentDecision, useInCard, useMovedAsk } from './DecisionPointer'
import { useDecisionStore } from '../lib/decisions-store'
import { BrowserAsk, HandoffAsk, LoginAsk } from './GuardAsks'
import { CleanupCard } from './CleanupCard'
import { ConductorIconOffer } from './ConductorIconOffer'
import { CommandPreview, GUARD_WHY } from './ApprovalAsk'
import { PermissionButtons } from './PermissionButtons'
import { usePressPause } from '../lib/press-pause'
import { usePermissionKeys } from '../lib/use-permission-keys'
import { SystemNoticeRow } from './SystemNotice'
import { isSystemNotice } from '../../../shared/system-notice'
import { applyQuiet, noticeLine, type QuietRow } from '../../../shared/quiet-turns'
import { withMark, type ChatMark } from '../../../shared/chat-marks'
import { oncePer } from '../../../shared/once-per'
import { followRowResizes } from '../lib/row-resize'
import { keepPicture, keptPicture, noteSettling, sizeOfPicture } from '../lib/picture-memory'
import { alignBaseline, itemKeys, mergeTranscripts, storedFromTail, withAdded, type Keyed } from '../../../shared/transcript-merge'
import { TranscriptWriter } from '../../../shared/transcript-writer'
import { lostSends, putBack, withEarly } from '../../../shared/lost-sends'
import { answerNeedsQuestion } from '../../../shared/answer-context'
import { createPortal, flushSync } from 'react-dom'
import { resetLabel } from '../../../shared/usage-reset'
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useCallback,
  useMemo,
  memo
} from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import {
  useStore,
  useOverlayLock,
  onScreenWorkspace,
  TodoItem,
  PermissionMode,
  type Shot
} from '../state'
import { ChatImagesView, Lightbox, SaveCorner, type Shown } from './ChatImages'
import { chatImageRefs, markdownImages, type ChatImageRef } from '../../../shared/chat-images'
import { KNOWN_TOOLS } from '../../../shared/known-tools'
import { CARD_MIME } from './BoardPanel'
import type { Account } from '../../../preload'
import {
  FALLBACK_PIN_MS,
  fallbackNotice,
  modelFallbackFrom,
  modelShift,
  prettyModel
} from '../../../shared/model-fallback'
import { agyModelShift, modelLimitResend, resultErrorHandling } from '../../../shared/agy-fallback'
import { ProviderLogo } from './ProviderLogo'
import { withoutAgentNudge } from '../../../shared/agent-nudge'
import { TasksPanel } from './TasksPanel'
import { Markdown } from './Markdown'
import { PdfCard } from './PdfCard'
import { Choices, LinkedChoices } from './Choices'
import {
  liftAskImages,
  splitAssistant,
  type ChoiceSpec,
  type LiftedImage
} from './assistantSegments'
import { AskImages } from './AskImages'
import { askImageUrl } from '../lib/ask-images'
import { replyingTo } from '../../../shared/reply-quote'
import { loopLabel, splitLoopNote } from '../lib/loop-note'
import {
  ageLabel,
  duplicatesOf,
  groupTasks,
  isQuiet,
  liveShellTasks,
  liveTaskIds,
  reconcileTasks,
  type BgKind,
  type LiveTask
} from '../../../shared/bg-tasks'
import { pollOf, type Poll } from '../../../shared/bg-poll'
import { useArrivingText } from '../lib/use-arriving-text'
import { quietRuns } from '../lib/quiet-rounds'
import { AUTO_RESTART_WINDOW_MS, CARRY_ON_NUDGE, shouldAutoRestart } from '../lib/auto-restart'
import { chatAwaitsPerson, type TailRow } from '../../../shared/awaits-person'
import { COMPACT_QUEUED_NOTICE, compactText, parseConductorSlash } from '../../../shared/conductor-slash'
import { humanInterval, isLoopCommand } from '../../../shared/loop'
import { ChatSettings } from './ChatSettings'
import { useBrowserSetting, useConductorSettings, useUntilDone } from '../hooks/useChatSettings'
import { notableSettings } from '../lib/chat-settings'
import type { ChatLoop } from '../../../preload'
import { visibleTimeIds } from '../lib/message-time-groups'
import { fmtTokens } from '../lib/format-tokens'
import { newTokens, processedTokens } from '../lib/token-usage'
import { useAnimatedNumber } from '../lib/animated-number'
import { seenRows, settleSeen } from '../lib/seen-rows'
import { dictatingInto, dictationBusy, useDictation } from '../lib/dictation'
import { dictationWords } from '../lib/dictation-words'
import { isDictationKey, NBSP, withoutStraySpace } from '../lib/dictation-key'
import { redirectTarget } from '../lib/background'
import {
  AGENT_PROVIDERS,
  startModel,
  modelBelongsTo,
  PROVIDER_LABEL,
  PROVIDER_PRODUCT,
  type AgentProvider
} from '../../../shared/agent-provider'
import { isModelFailure } from '../../../shared/model-failure'
import { bgLabel } from '../lib/bg-label'
import { routedImages, withoutImagePaths } from '../../../shared/routed-images'
import { parseHandover } from '../../../shared/project-handover'
import {
  AgentName,
  ReceiptPictures,
  ReceiptPreview,
  findAgent,
  useAgents,
  type ReceiptRef
} from './ConductorReceipt'
import {
  agentIdOf,
  agentTopic,
  groupOf,
  stateLabel,
  stateTone,
  titleWithoutKey,
  type ConductorSession
} from '../../../shared/conductor'
import { AgentIcon } from './AgentIcon'
import { runAge, runTitle, type RunningItem } from '../../../shared/running-mini'
import { agentStatus } from '../../../shared/conductor-state'
import { SLEEP_KEY, windowSleepMs } from '../../../shared/agent-sleep'
import {
  isRedirectResult,
  outcomeOfResult,
  plainWhy,
  STOPPED_EARLY,
  receiptVerdicts,
  collapseReceipts,
  foldRefusals,
  refusalReason,
  receiptBrief,
  type ReceiptMerge,
  type RefusalFold,
  routingTool,
  type ReceiptOutcome,
  type ReceiptVerdict
} from '../lib/conductor-receipts'
import { composerDisabled } from '../lib/composer-lock'
import { useInputHistory } from '../lib/input-history'
import {
  compactMentions,
  expandMentions,
  pillBefore,
  pillSegments,
  registerMention,
  type MentionMap
} from '../lib/mention-pills'
import {
  AGENT_REF_MIME,
  attachAgent,
  draggedAgent,
  leadingAgentRefs,
  splitAgentRefs,
  takeAgents,
  withAgents,
  type AgentChip,
  type AgentRefMatch
} from '../lib/agent-chips'
import { AgentRef } from './AgentRef'
import { MiniBrowser } from './MiniBrowser'
import { LoginOfferCard } from './LoginOfferCard'
import { KeyCard, KeyUseCard } from './KeyCard'
import type { LoginOffer } from '../../../preload'
import type { QuickKind } from '../../../shared/quick-reply'
import { saysStop } from '../../../shared/quick-reply'
import { PhaseNow, WaitingLine } from './WaitingLine'
import { inWorktree, worktreeProject } from '../../../shared/worktree-path'

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  streaming?: boolean
  images?: string[] // data URLs, for user messages
  /** Pictures whose bytes never reached this window (sent from the phone).
   *  Fetched from the Mac's thumbnail store on first render. */
  imageCount?: number
  replyTo?: { role: 'user' | 'assistant'; text: string } // WhatsApp-style quoted message
  system?: boolean // app-generated notice (e.g. a failed/empty turn), not from Claude
  /** Sent by Superagent itself to the agent (a Conductor notice): drawn as a notice row, never as the person's bubble. */
  source?: 'superagent'
  /** Written by the Conductor and routed to this agent: its own quiet bubble, not the person's. */
  via?: 'conductor' | 'agent'
  /** Said beside the running turn (shared/quick-reply.ts). */
  quick?: QuickKind
  /** Which message of theirs that was said about. */
  quickFor?: string
  /** For a notice: the line it is drawn as (shared/quiet-turns.ts), set only for drawing. */
  noticeLine?: string
  /** Kept at the top of the conversation until unpinned. Saved with the message. */
  pinned?: boolean
  at?: number // when it arrived, for the hover timestamp (absent on older saved chats)
  /** Everything the turn that produced this reply processed (input+cache+output). */
  tokens?: number
  /** What that turn added: output, plus input not read back from cache. This is
   *  the figure shown; absent on replies saved before it was recorded. */
  tokensNew?: number
}

/**
 * Copy on a reply. It says so for a moment afterwards: a button that does its
 * work silently reads as one that did nothing, and gets pressed again.
 */
/** Whether thinking opens in full; the last choice made on any block. */
/** Ship check's own questions: a reason in their own words, asked each time and never for the rest of a turn. */
const SHIP_ASKS: readonly string[] = [SHIP_SEND_TOOL, SHIP_PAGE_TOOL]
const THOUGHT_FULL_KEY = 'cove.thoughtFull'

/**
 * Claude's thinking. Kept to a short box so a long stretch does not push the
 * reply off screen, following the newest line while it is being written; one
 * too tall for the box can be shown in full, and that choice sticks.
 */
function Thought({ text, live }: { text: string; live: boolean }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null)
  const [full, setFull] = useState(() => localStorage.getItem(THOUGHT_FULL_KEY) === '1')
  const [tall, setTall] = useState(false)
  // Scrolled up to read: stop pulling the box down to the newest line.
  const heldRef = useRef(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    setTall(full ? el.scrollHeight > 160 : el.scrollHeight > el.clientHeight + 1)
    if (live && !full && !heldRef.current) el.scrollTop = el.scrollHeight
  }, [text, live, full])
  const toggle = (): void => {
    const next = !full
    setFull(next)
    localStorage.setItem(THOUGHT_FULL_KEY, next ? '1' : '0')
  }
  return (
    <div className="easy-thought-wrap">
      <div
        ref={ref}
        className={`easy-thought${full ? ' full' : ''}`}
        onScroll={(e) => {
          const el = e.currentTarget
          heldRef.current = el.scrollTop + el.clientHeight < el.scrollHeight - 8
        }}
      >
        {text}
      </div>
      {tall && (
        <button className="easy-thought-more" onClick={toggle} aria-expanded={full}>
          {full ? 'Show less' : 'Show all'}
        </button>
      )}
    </div>
  )
}

function CopyReply({ text }: { text: string }): React.JSX.Element {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1400)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <button
      className={`easy-msg-copy ${copied ? 'copied' : ''}`}
      title="Copy"
      aria-live="polite"
      onClick={() => {
        window.cove.clipboardWrite(text)
        setCopied(true)
      }}
    >
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

/** How long the folded settings take to close; the same figure as the CSS. */
const FOLD_OUT_MS = 160

/** A screenshot suggestion lasts this long, and holds at most this many. */

interface PendingImage {
  mediaType: string
  data: string // base64 (no data-URL prefix)
  url: string // data URL for preview
}

type PendingFile = { path: string; name: string }
/** A message with attached files as the chat shows it. */
const withFileNames = (text: string, files: PendingFile[]): string =>
  files.length ? `${text}${text ? '\n' : ''}📎 ${files.map((f) => f.name).join(' · ')}` : text
/** The same for the agent: explicit file references it can read. */
const withFilePaths = (text: string, files: PendingFile[]): string =>
  files.length ? `${text}${text ? '\n\n' : ''}Attached files:\n${files.map((f) => f.path).join('\n')}` : text

interface ToolCall {
  id: string
  name: string
  detail: string
  /** The step in plain words when the agent gave them ("Build the app"): the live line. */
  about?: string
  /** A screenshot tool's own picture, or one Claude's Read opened — fetched
   *  from the Mac's thumbnail store by this same tool id (see RemoteImages),
   *  same as a phone-sent message's pictures. */
  imageCount?: number
  /** A Conductor routing call: what Main sent and to which session, so the receipt can move it. */
  route?: { text: string; ticket?: number; chatId?: string; images?: string[] }
  /** The agent a Conductor routing call points at: from its input, then its result. */
  ref?: ReceiptRef
  /** A routing call's outcome, from its result (lib/conductor-receipts.ts): a refusal is no "Started". */
  outcome?: ReceiptOutcome
  /** Why a routing call failed, in the tool's words. */
  why?: string
  /** A spawn held (Mac busy or the agent cap): its receipt says "Queued", not "Started". */
  queued?: boolean
  /** A spawn Superagent sent to the agent that already had the work: its receipt says "Sent to". */
  redirected?: boolean
  /** What its receipt shows; worked out per transcript in toRows, never stored. */
  verdict?: ReceiptVerdict
  /** The refused closes of its turn it speaks for (foldRefusals); worked out in toRows, never stored. */
  refusals?: RefusalFold
  /** A worker's agent_status call (shared/agent-status.ts): never a row, its ask is a question. */
  agentStatus?: AgentStatusCall
}

interface DiffHunk {
  removed: string[]
  added: string[]
}

interface FileDiff {
  id: string
  file: string
  hunks: DiffHunk[]
}

type Item =
  | { kind: 'msg'; msg: ChatMessage }
  | { kind: 'tool'; tool: ToolCall }
  | { kind: 'diff'; diff: FileDiff }
  | { kind: 'file'; file: { id: string; path: string } }
  | { kind: 'thinking'; id: string; text: string }

/** How shared/quiet-turns.ts reads a row. */
const quietView = oncePer((it: Item): QuietRow =>
  it.kind === 'msg'
    ? {
        role: it.msg.role,
        text: it.msg.text,
        source: it.msg.source,
        streaming: it.msg.streaming,
        at: msgAt(it.msg) ?? undefined,
        endsTurn: it.msg.role === 'assistant' && !!it.msg.tokens
      }
    : { role: 'other' }
)
/** One formatter, not a new one per notice (toLocaleTimeString makes one each time: 40 ms for a long
 *  Conductor, at every streamed word). Made again when the Mac's time zone moves. */
let clockFormat: { zone: number; format: Intl.DateTimeFormat } | null = null
const clockOnly = (ms: number): string => {
  const zone = new Date().getTimezoneOffset()
  if (clockFormat?.zone !== zone)
    clockFormat = { zone, format: new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }) }
  return clockFormat.format.format(ms)
}
/** A message's words without Superagent's protocol, and the item drawn for it: the same one each time. */
const withoutProtocolItem = oncePer((it: Extract<Item, { kind: 'msg' }>): Item => {
  const shown = withoutProtocol(it.msg.text)
  return shown === it.msg.text ? it : { ...it, msg: { ...it.msg, text: shown } }
})
/** A notice with its line: the same object while the line is the same, or its row draws again. */
const linedItems = new WeakMap<Item, Item>()
function withNoticeLine(it: Item, line: string): Item {
  if (it.kind !== 'msg') return it
  const kept = linedItems.get(it)
  if (kept?.kind === 'msg' && kept.msg.noticeLine === line) return kept
  const made: Item = { ...it, msg: { ...it.msg, noticeLine: line } }
  linedItems.set(it, made)
  return made
}
/**
 * What Superagent says to an agent stays the agent's (shared/agent-status.ts): a message's protocol
 * paragraphs ("As in your brief: end with one status line…") are not drawn as the person's words,
 * and a worker's agent_status call is no row of its own: its ask shows as the turn's question (in
 * the turn's last reply, like an ask block the agent wrote) unless that reply already asks.
 */
function protocolItems(items: Item[], from = 0): Item[] {
  let changed = false
  const out: Item[] = []
  let turnStart = 0
  let pendingAsk: AgentStatusCall['ask'] | null = null
  const flushAsk = (): void => {
    if (!pendingAsk) return
    const ask = pendingAsk
    pendingAsk = null
    let last = -1
    for (let n = out.length - 1; n >= turnStart; n--) {
      const it = out[n]
      if (it.kind === 'msg' && it.msg.role === 'assistant' && !it.msg.system) {
        last = n
        break
      }
    }
    for (let n = turnStart; n < out.length; n++) {
      const it = out[n]
      if (it.kind === 'msg' && it.msg.role === 'assistant' && /```ask\b/.test(it.msg.text)) return
    }
    if (last >= 0) {
      const it = out[last] as Extract<Item, { kind: 'msg' }>
      out[last] = { ...it, msg: { ...it.msg, text: `${it.msg.text.replace(/\s+$/, '')}\n\n${askBlockOf(ask)}` } }
    } else
      out.push({
        kind: 'msg',
        msg: { id: `status-ask-${from + out.length}`, role: 'assistant', text: askBlockOf(ask) } as ChatMessage
      })
  }
  for (const it of items) {
    if (it.kind === 'msg' && it.msg.role === 'user' && !it.msg.system) {
      flushAsk()
      const shown = withoutProtocolItem(it)
      if (shown !== it) {
        changed = true
        // A message that was only protocol (an old one-line reminder) is not drawn at all.
        if ((shown.kind === 'msg' && shown.msg.text.trim()) || it.msg.images?.length || it.msg.imageCount)
          out.push(shown)
      } else out.push(it)
      turnStart = out.length
      continue
    }
    if (it.kind === 'tool' && (it.tool.agentStatus || isStatusTool(it.tool.name))) {
      changed = true
      if (it.tool.agentStatus?.ask) pendingAsk = it.tool.agentStatus.ask
      continue
    }
    out.push(it)
  }
  if (pendingAsk) {
    changed = true
    flushAsk()
  }
  return changed ? out : items
}

/** Runs of "can't reach the API server" bubbles (one per retry in older chats) as one line. */
function offlineItems(items: Item[]): Item[] {
  return foldOfflineRuns(
    items,
    (it) => (it.kind === 'msg' && it.msg.role === 'assistant' ? it.msg.text : null),
    (it, line) => (it.kind === 'msg' ? { ...it, msg: { ...it.msg, text: line, system: true } } : it)
  )
}

/** Superagent's notices as one human line each, quiet check-ins folded (shared/quiet-turns.ts). */
function quietItems(items: Item[]): Item[] {
  return applyQuiet(
    items,
    quietView,
    withNoticeLine,
    clockOnly
  )
}

/** The tool_use id a card was drawn from, when it came from one. */
/**
 * Fit the message box to what is in it, up to its CSS max-height.
 *
 * Measured only when it is laid out. A box measured while its chat was hidden
 * reads a scrollHeight of 0, and was set to 0px: it then showed as a sliver
 * that cut the placeholder in half, and stayed that way until something was
 * typed. Hidden, it is left alone; the CSS min-height covers the rest.
 */
const NO_SHOTS: Shot[] = []

let measure: CanvasRenderingContext2D | null = null
/** Whether what is typed needs more than the one line beside the buttons. */
function needsLines(el: HTMLTextAreaElement): boolean {
  if (el.value.includes('\n')) return true
  measure ??= document.createElement('canvas').getContext('2d')
  if (!measure) return false
  const cs = getComputedStyle(el)
  measure.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
  // The single-line box: 12px on the left, 106px kept clear for the prompt library, attach and mic
  // (and 32 more for Save for later, shown once something is typed).
  const save = el.parentElement?.querySelector('.easy-save-later') ? 32 : 0
  return measure.measureText(el.value).width > el.clientWidth - 118 - save
}

function fitInput(el: HTMLTextAreaElement): void {
  if (!el.isConnected || el.offsetParent === null) return
  // On one line the text stops short of the attach and mic buttons. Kept on
  // every line, that margin left a blank column down the right of a longer
  // message; so once it wraps the buttons get a strip of their own under the
  // text and the lines run the full width. Decided from the text's own width,
  // not the box's height, which the padding it changes would feed back into.
  const box = el.parentElement
  if (box) {
    if (needsLines(el)) box.dataset.tall = ''
    else delete box.dataset.tall
  }
  el.style.height = 'auto'
  const h = el.scrollHeight
  el.style.height = h > 0 ? Math.min(h, 160) + 'px' : ''
}

function cardId(item: Item): string | null {
  if (item.kind === 'tool') return item.tool.id
  if (item.kind === 'diff') return item.diff.id
  if (item.kind === 'file') return item.file.id
  return null
}

/**
 * A dev server, as one of the pills that sit beside Model and Mode.
 *
 * It used to be a band floating over the transcript, which covered the last
 * messages and shouted about something you mostly want to glance at. The row
 * under the composer is already where this chat says what it is running on;
 * something the project is running belongs in the same row.
 */
/**
 * The worktrees this chat has, as a quiet pill beside Model and Mode: "2
 * worktrees", and on a click which repos they are of and on which branch. In a
 * folder of many repos a chat is only given a copy of a repo when it is about
 * to change it, and this is where that can be seen, without a line being
 * dropped into the conversation each time. Absent when the chat has none.
 */
function WorktreePill({
  chatId,
  cwd,
  open,
  onToggle
}: {
  chatId: string
  cwd: string
  open: boolean
  onToggle: () => void
}): React.JSX.Element | null {
  const [state, setState] = useState<{
    copies: { name: string; branch: string; path: string }[]
    linked: number
  } | null>(null)
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void window.cove.worktreeCopies?.(cwd).then((r) => {
        if (alive) setState(r)
      })
    }
    load()
    const offCopied = window.cove.onWorktreeCopied?.((p) => {
      if (p.chatId === chatId) load()
    })
    // Kept, thrown away or removed from the sidebar: the list changes too.
    const offProjects = window.cove.onProjectsChanged?.(load)
    return () => {
      alive = false
      offCopied?.()
      offProjects?.()
    }
  }, [chatId, cwd])
  const n = state?.copies.length ?? 0
  if (!state || n === 0) return null
  return (
    <div className="easy-control">
      <button
        className={`easy-control-btn ${open ? 'open' : ''}`}
        onClick={onToggle}
        title="The repos this chat has its own copy of"
      >
        <span className="easy-control-key">Worktrees</span>
        <span className="easy-control-val">{n}</span>
        <svg className="easy-control-caret" width="8" height="8" viewBox="0 0 10 10">
          <path
            d="M2 3.5L5 6.5L8 3.5"
            stroke="currentColor"
            strokeWidth="1.4"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && (
        <div className="easy-control-menu easy-control-menu-wide easy-worktrees" role="dialog">
          <div className="easy-worktrees-head">
            This chat works in its own copy of {n === 1 ? 'this repo' : 'these repos'}. Your
            checkout is untouched until you press Keep.
          </div>
          {state.copies.map((c) => (
            <div key={c.path} className="easy-worktrees-row" title={c.path}>
              <span className="easy-worktrees-name">{c.name}</span>
              <span className="easy-worktrees-branch">⎇ {c.branch || 'no branch'}</span>
            </div>
          ))}
          {state.linked > 0 && (
            <div className="easy-worktrees-foot">
              {state.linked} other {state.linked === 1 ? 'repo is' : 'repos are'} read from your
              checkout, not copied. One is copied only when this chat is about to change it.
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function DevServerPill({
  workspaceId,
  open,
  onToggle
}: {
  workspaceId: string
  open: boolean
  onToggle: () => void
}): React.JSX.Element | null {
  const ports = useStore((s) => s.ports[workspaceId])
  // browserOpen is keyed per chat now, so resolve the project's active chat to
  // tell whether the preview is already showing (and the pill can hide).
  const paneOpen = useStore(
    (s) => s.browserOpen[s.activeChatId[workspaceId] ?? workspaceId] === true
  )
  const openPreview = useStore((s) => s.openPreview)
  const removePort = useStore((s) => s.removePort)
  const [dismissed, setDismissed] = useState(false)
  const port = ports?.[0]
  if (!port || paneOpen || dismissed) return null
  return (
    <div className="easy-control">
      <button
        className={`easy-control-btn ${open ? 'open' : ''}`}
        onClick={onToggle}
        title={`Dev server on localhost:${port}`}
      >
        <span className="easy-run-dot live" />
        <span className="easy-control-key">Server</span>
        <span className="easy-control-val">:{port}</span>
        <svg className="easy-control-caret" width="8" height="8" viewBox="0 0 10 10">
          <path
            d="M2 3.5L5 6.5L8 3.5"
            stroke="currentColor"
            strokeWidth="1.4"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      {open && (
        <div className="easy-control-menu">
          <button
            className="easy-control-item"
            onClick={() => {
              onToggle()
              openPreview(workspaceId, port)
            }}
          >
            <span className="easy-control-item-label">Open preview</span>
            <span className="easy-control-item-hint">Show localhost:{port} in the pane</span>
          </button>
          <button
            className="easy-control-item easy-run-stop"
            onClick={() => {
              onToggle()
              void window.cove.killPort(port)
              removePort(workspaceId, port)
            }}
          >
            <span className="easy-control-item-label">⏹ Stop the server</span>
            <span className="easy-control-item-hint">Kill the process on :{port}</span>
          </button>
          <button
            className="easy-control-item"
            onClick={() => {
              onToggle()
              setDismissed(true)
            }}
          >
            {/* The pill is scraped from the agent's output, so it can name a
                server that isn't ours to kill — something external, shared, or a
                stale detection. Dismiss drops the chip without touching it. */}
            <span className="easy-control-item-label">Dismiss</span>
            <span className="easy-control-item-hint">
              Not my server / not interested — keep it running, drop the pill
            </span>
          </button>
        </div>
      )}
    </div>
  )
}

interface EasyChatProps {
  cwd: string
  workspaceId: string
  /** Which of the project's conversations this is. Owns the transcript + session. */
  chatId: string
  initialSessionId?: string | null
  browserProject?: boolean
  /**
   * Suppress the floating "New chat" pill. The desktop Chat app keeps a list of
   * conversations with its own button, and two of them a few inches apart doing
   * the same thing is one too many.
   */
  hideNewChat?: boolean
  /** Whether this chat's workspace is the one on screen. Background chats stay
      mounted (so switching back is instant) but get their claude process reaped
      once they've been idle a while — see idleReapMs. */
  visible?: boolean
  /**
   * The chat keys, paste, dictation and menu commands go to. The same as
   * `visible` with one chat on screen; in a split several are visible and only
   * the focused window's chat is this.
   */
  focused?: boolean
  /** Changes when the header holding this chat's toolbar slot is a new one (split view). */
  slotKey?: string
  /** Browser first: this chat is hidden behind the page and floats over it (FloatChat). */
  floating?: boolean
  /** This is a project's Conductor Main: its composer says so and offers quick asks. */
  conductorMain?: boolean
  /** What the empty message box says instead of "Message Claude…". */
  hint?: string
  /** The same in a very narrow column, where the box holds a word. */
  hintShort?: string
  /** An app whose agent does part of its work: the chat is there to ask, too. */
  asks?: boolean | string | { says: string }
  /** Main says this chat's agent is at work, on a turn this view did not start (an app being built). */
  working?: boolean
  /** Told when a card in this chat waits for the person, and when it no longer does. */
  onNeedsYou?: (waits: boolean) => void
  /** Where the chat sits relative to the pane, and how to flip it. */
}

// Drop lines shared by the start/end of both sides so only the real change shows.
function trimCommon(removed: string[], added: string[]): DiffHunk {
  let start = 0
  while (start < removed.length && start < added.length && removed[start] === added[start]) start++
  let endR = removed.length
  let endA = added.length
  while (endR > start && endA > start && removed[endR - 1] === added[endA - 1]) {
    endR--
    endA--
  }
  return { removed: removed.slice(start, endR), added: added.slice(start, endA) }
}

// Build a diff card from an Edit/Write/MultiEdit tool's input (returns null for other tools).
function toolDiff(name: string, id: string, input: unknown): FileDiff | null {
  if (!input || typeof input !== 'object') return null
  const o = input as Record<string, unknown>
  const file = typeof o.file_path === 'string' ? (o.file_path.split('/').pop() ?? '') : ''
  // Drop one trailing newline so a spurious empty "+"/"-" line isn't shown.
  const lines = (s: unknown): string[] =>
    typeof s === 'string' && s ? s.replace(/\n$/, '').split('\n') : []
  if (name === 'Edit' && (o.old_string || o.new_string)) {
    return { id, file, hunks: [trimCommon(lines(o.old_string), lines(o.new_string))] }
  }
  if (name === 'Write' && o.content) {
    return { id, file, hunks: [{ removed: [], added: lines(o.content) }] }
  }
  if (name === 'MultiEdit' && Array.isArray(o.edits)) {
    const hunks = (o.edits as Record<string, unknown>[]).map((e) =>
      trimCommon(lines(e.old_string), lines(e.new_string))
    )
    return { id, file, hunks }
  }
  return null
}

/**
 * The "Working Ns" counter, isolated so its 1s tick re-renders only this label —
 * not the whole chat. (Ticking `elapsed` on the parent re-rendered the entire
 * transcript twice a second, pinning the renderer on long turns.)
 */
function WorkingTimer({ label, since }: { label: string; since: number | null }): React.JSX.Element | null {
  const [secs, setSecs] = useState(0)
  useEffect(() => {
    // A turn this view joined began before the view did.
    const start = since ?? Date.now()
    setSecs(Math.floor((Date.now() - start) / 1000))
    // A clock nobody can see does not tick (lib/sight.ts); it catches up when the window is seen.
    const t = visiblePoll(() => setSecs(Math.floor((Date.now() - start) / 1000)), 1000)
    return t
  }, [since])
  if (secs < 1) return null
  return (
    <span className="easy-elapsed">
      {label} {secs}s
    </span>
  )
}

/**
 * The step the agent is in, and for how long: "Running gh run watch … · 4m 12s".
 * Shown once a step has taken two seconds, so quick ones do not flicker.
 */
function StepNow({
  step
}: {
  step: { name: string; detail: string; since: number }
}): React.JSX.Element | null {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = visiblePoll(() => setNow(Date.now()), 1000)
    return t
  }, [])
  const secs = Math.floor((now - step.since) / 1000)
  if (secs < 2) return null
  const { verb } = toolLabel(step.name)
  const took = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`
  return (
    <span className="easy-step-now" title={step.detail}>
      · {verb} <span className="easy-step-detail">{step.detail.slice(0, 80)}</span> · {took}
    </span>
  )
}

/**
 * Messages sent while a step runs reach the agent only when the step returns
 * (Claude reads between steps). Said with what the step is and how long it has
 * run, so a slow build does not look like a frozen chat; past twenty seconds
 * the way out stands out.
 */
function StepWaiting({
  step,
  count,
  waitingSince,
  autoCut,
  approval,
  waits,
  finishing,
  onStop,
  onMove
}: {
  step: { name: string; detail: string; since: number }
  count: number
  /** When the oldest message waiting for this step was sent. */
  waitingSince: number
  /** Main only: the step gives way by itself once the person has waited (shared/queued-interrupt.ts). */
  autoCut?: boolean
  /** A tool of this chat waits for the person's yes: that is no stuck step, whatever its name. */
  approval: boolean
  /** It cannot give way without ending background work: say so, and offer nothing that would. */
  waits: boolean
  /** It acts on an agent and is left to finish: said instead of a button that would do nothing. */
  finishing: boolean
  /** Answers true when the step waits for an approval after all: not now, look again later. */
  onStop: (why: CutWhy) => Promise<boolean>
  /** Move the step to the background if it can; it is never ended by this. */
  onMove: () => void
}): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now())
  const fired = useRef(false)
  const moveTried = useRef(false)
  // Approved just now, it starts only now: its thirty seconds count from there.
  const freeSince = useRef(0)
  useEffect(() => {
    const t = visiblePoll(() => setNow(Date.now()), 1000)
    return t
  }, [])
  useEffect(() => {
    if (approval) {
      freeSince.current = Date.now()
      return
    }
    const waitedMs = now - Math.max(waitingSince, freeSince.current)
    const rule = stepRule({
      conductorMain: !!autoCut,
      waitedMs,
      waiting: count,
      stepMs: now - step.since,
      name: step.name,
      moveTried: moveTried.current,
      cutFired: fired.current
    })
    if (rule === 'move') {
      moveTried.current = true
      onMove()
    } else if (rule === 'cut') {
      fired.current = true
      void onStop('30s-rule').then((later) => {
        if (!later) return
        freeSince.current = Date.now()
        fired.current = false
      })
    }
  })
  const secs = Math.max(0, Math.floor((now - step.since) / 1000))
  const took = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`
  const { verb } = toolLabel(step.name)
  const what = step.detail ? `${verb} ${step.detail.slice(0, 60)}` : verb
  return (
    <div className="easy-step-waiting" role="status">
      <span>
        {count === 1 ? 'Your message waits' : `Your ${count} messages wait`} for this step:{' '}
        <span className="easy-step-waiting-what" title={step.detail}>
          {what}
        </span>{' '}
        · {took}
        {waits && <span className="easy-step-waiting-why">{WAITS_LINE}</span>}
        {!waits && finishing && <span className="easy-step-waiting-why">{finishingLine(step.name)}</span>}
      </span>
      {!waits && !finishing && (
        <button
          className={`easy-step-stop${secs >= 20 ? ' urgent' : ''}`}
          onClick={() => void onStop('answer-button')}
        >
          {autoCut ? 'Answer now' : 'Stop and answer'}
        </button>
      )}
    </div>
  )
}

/**
 * A step that has used no CPU for ten minutes: waiting on something that will not
 * answer (iCloud files not on the Mac, a prompt nobody types into). Says so, and
 * ends just that step: the agent gets an error back and carries on.
 */
function StepStuck({
  stuck,
  onStop
}: {
  stuck: { command: string; idleMins: number }
  onStop: () => Promise<void>
}): React.JSX.Element {
  const [stopping, setStopping] = useState(false)
  const mins = Math.max(10, stuck.idleMins)
  const idle = mins < 120 ? `${mins} min` : `${Math.round(mins / 60)} h`
  return (
    <div className="easy-step-stuck" role="alert" data-testid="step-stuck">
      <span>
        This step looks stuck: nothing has happened for {idle}.{' '}
        <span className="easy-step-waiting-what" title={stuck.command}>
          {stuck.command.slice(0, 80)}
        </span>
      </span>
      <button
        className="easy-step-stop urgent"
        disabled={stopping}
        onClick={() => {
          setStopping(true)
          void onStop().finally(() => setStopping(false))
        }}
      >
        {stopping ? 'Stopping…' : 'Stop this step'}
      </button>
    </div>
  )
}

/** Monochrome line icon, matching the sidebar's — currentColor, no emoji. */
function MicIcon(): React.JSX.Element {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="6" y="1.8" width="4" height="7.4" rx="2" />
      <path d="M3.6 7.2v.8a4.4 4.4 0 0 0 8.8 0v-.8" />
      <path d="M8 12.4v1.8" />
    </svg>
  )
}

/** The name of the newest tool call in a chat's items (the mini browser's live line). */
function lastToolName(items: ReadonlyArray<{ kind: string }>): string | undefined {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i] as { kind: string; tool?: { name: string } }
    if (it.kind === 'tool') return it.tool?.name
  }
  return undefined
}

// Short verb + icon for the noisy internal tool names.
function toolLabel(name: string): { icon: string; verb: string } {
  if (name.startsWith('mcp__cove-browser__browser_')) {
    const action = name.replace('mcp__cove-browser__browser_', '').replace(/_/g, ' ')
    return { icon: '🌐', verb: action }
  }
  if (name.startsWith('mcp__cove-browser__sim_')) {
    const action = name.replace('mcp__cove-browser__sim_', '').replace(/_/g, ' ')
    return { icon: '📱', verb: action }
  }
  const map: Record<string, { icon: string; verb: string }> = {
    // "Terminal", not "Running": this label shows in a finished turn's collapsed
    // summary too ("2 steps · …"), where a gerund read as "still running now".
    Bash: { icon: '⌘', verb: 'Terminal' },
    Read: { icon: '📄', verb: 'Reading' },
    Edit: { icon: '✏️', verb: 'Editing' },
    Write: { icon: '✏️', verb: 'Writing' },
    MultiEdit: { icon: '✏️', verb: 'Editing' },
    Glob: { icon: '🔎', verb: 'Finding files' },
    Grep: { icon: '🔎', verb: 'Searching' },
    WebFetch: { icon: '🌐', verb: 'Fetching' },
    WebSearch: { icon: '🔎', verb: 'Searching the web' },
    TodoWrite: { icon: '✓', verb: 'Planning' },
    Task: { icon: '🤖', verb: 'Sub-agent' },
    ToolSearch: { icon: '🧰', verb: 'Finding tools' }
  }
  // One Conductor handing the person's message to another project's (shared/project-handover.ts).
  if (/^mcp__[a-z0-9-]+__conductor_hand_to_project$/.test(name))
    return { icon: '↪', verb: 'Handed to another project' }
  // The Conductor's rules (shared/conductor-rules.ts): what it did, in words.
  const rule = name.match(/^mcp__[a-z0-9-]+__conductor_rules_(list|add|update|remove)$/)
  if (rule)
    return {
      icon: '§',
      verb: { list: 'Read the rules', add: 'Saved a rule', update: 'Changed a rule', remove: 'Removed a rule' }[
        rule[1] as 'list'
      ]
    }
  // Any other MCP tool: strip the mcp__server__ prefix so it reads as words, not
  // a raw internal id (mcp__cove-browser__sim_list_devices → "list devices").
  const mcp = name.match(/^mcp__[a-z0-9-]+__(.+)$/i)
  if (mcp) return { icon: '🔧', verb: mcp[1].replace(/_/g, ' ') }
  return map[name] ?? { icon: '🔧', verb: name }
}

// Pull the most meaningful field out of a tool's input for a one-line detail.
// A ToolSearch "select:a,b,c" query → a short, human list ("browser navigate, …").
function friendlyToolNames(select: string): string {
  const names = select
    .replace(/^select:/, '')
    .split(',')
    .map((n) =>
      n
        .trim()
        .replace(/^mcp__[a-z0-9-]+__/i, '')
        .replace(/_/g, ' ')
    )
    .filter(Boolean)
  const shown = names.slice(0, 3).join(', ')
  return names.length > 3 ? `${shown} +${names.length - 3}` : shown
}

/** A command the agent backgrounded, tracked until its shell reports it's done. */
interface BackgroundTask {
  /** The tool_use id of the Bash call, used to pick the shell id out of its result. */
  toolUseId: string
  /** Claude's shell handle, once its result tells us. */
  shellId?: string
  command: string
  /**
   * The Bash tool's own `description` — the short "what this does" line the agent
   * writes, and exactly what the terminal shows. Preferred over parsing the
   * command, so the pill reads as "Research US indie lane", not "node".
   */
  description?: string
  startedAt: number
  /** Latest output the agent has polled back, so the strip can show what's happening. */
  output?: string
  outputAt?: number
  /** File the shell streams into; tailed directly for live output. */
  outputPath?: string
  /**
   * Backgrounded with a trailing `&` in a normal Bash call, not the
   * run_in_background flag. We have no shell handle for it, so it can't be
   * polled — it stays until the user dismisses it, or until `expiresAt` if we
   * could work out when it finishes (a `sleep N` timer has a known duration).
   */
  manual?: boolean
  /** When a known-duration job (e.g. `sleep N`) is done, so it auto-clears. */
  expiresAt?: number
  /** The CLI's id for this task (task_started names our tool_use id), to reconcile against its live list. */
  taskId?: string
  /** 'task': a CLI task (run_in_background Bash, Monitor). 'manual': no CLI task behind it. */
  kind?: BgKind
}

/** Seconds a `sleep <n>` waits, if the command is (essentially) just that. */
function sleepDurationSec(command: string): number | null {
  const m = command
    .replace(/&\s*(disown)?\s*;?\s*$/, '')
    .trim()
    .match(/^sleep\s+(\d+)\b/)
  return m ? Number(m[1]) : null
}

/** A shell command backgrounded with a trailing `&` (but not `&&`). */
function isBackgrounded(command: string): boolean {
  const c = command.trim()
  // Ends with a single & (optionally `& disown` / `&;`), and it isn't `&&`.
  return /(^|[^&])&(\s*;?\s*disown)?\s*;?\s*$/.test(c)
}

// The Bash tool answers a backgrounded run with the shell's handle; BashOutput
// reports where that shell got to. Both are plain text, so read them loosely — a
// missed match leaves the pill up a little longer, which beats retiring a task
// that's still going.
const BG_SHELL_ID_RE = /(?:ID|bash_id|shell)[:\s]+([A-Za-z0-9_-]+)/i
// "Output is being written to: /…/tasks/<id>.output" — reading that file is how
// the strip shows live output without waiting for the agent to poll the shell.
const BG_OUTFILE_RE = /written to:\s*(\S+\.output)/i
// A backgrounded shell reports its end several ways: an XML/label status, a
// bare "[killed]"/"[completed]" marker (what BashOutput writes when a shell is
// killed — this one used to slip through, leaving a dead job pinned to the strip
// as "running" forever), or a plain exit-code line.
const BG_DONE_RE =
  /<status>\s*(completed|failed|killed)\s*<\/status>|status:\s*(completed|failed|killed)\b|\[(completed|failed|killed|done)\]|exited? with code\s*-?\d+/i

/**
 * When a message arrived. Transcripts saved before this field existed have no
 * `at`, but their ids were minted as `u-<epoch>` / `a-<epoch>` / `sys-<epoch>`,
 * so the time is recoverable — and null when it genuinely isn't, so the stamp is
 * simply omitted rather than rendering "Invalid Date" over old conversations.
 */
// Tools that change files on disk — after one of these a code preview may
// genuinely look different, so the idle-reload should fire. (Bash is excluded
// on purpose: it's mostly read-only inspection, and reloading on every command
// is the noise we're trying to remove.)
const FILE_WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'edit_file'])

function msgAt(msg: { id: string; at?: number }): number | null {
  if (typeof msg.at === 'number' && Number.isFinite(msg.at)) return msg.at
  const legacy = /^(?:u|a|sys)-(\d{10,})/.exec(msg.id)
  return legacy ? Number(legacy[1]) : null
}

/**
 * The one human-readable line out of a chunk of CLI stderr — Claude's own
 * diagnostic ("Your organization has disabled Claude subscription access…"),
 * not the node warnings and stack frames around it. Kept in sync with the
 * main-process meaningfulStderr(); used to show the real reason a turn failed.
 */
/** Offline: send "continue" by itself once the Mac is back on the network (once per call). */
function retryWhenOnline(submitRef: {
  current?: ((t: string, images: never[], opts: Record<string, unknown>) => void) | null
}): void {
  const retry = (): void => {
    window.removeEventListener('online', retry)
    submitRef.current?.('continue', [], { files: [], reply: null, keepComposer: true })
  }
  if (navigator.onLine) window.setTimeout(retry, 15_000)
  else window.addEventListener('online', retry, { once: true })
}

function meaningfulStderr(raw: string): string | null {
  const noise =
    /^\s*(at\s|node:|\(node:|Debugger|Warning:|\[dotenv|npm warn|npm notice|\{|\}|".*":)/i
  const lines = raw
    // eslint-disable-next-line no-control-regex
    .replace(/\x1b\[[0-9;]*m/g, '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && l.length <= 300 && !noise.test(l))
  return lines.length ? lines[lines.length - 1] : null
}

/** Clock time for a message's hover stamp; the title carries the full date. */
function msgTime(ms: number): string {
  const d = new Date(ms)
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const midnight = new Date()
  midnight.setHours(0, 0, 0, 0)
  const daysAgo = Math.floor((midnight.getTime() - d.getTime()) / 86_400_000) + 1
  // A bare clock is ambiguous the moment a conversation spans days.
  if (d.getTime() >= midnight.getTime()) return `Today ${time}`
  if (daysAgo === 1) return `Yesterday ${time}`
  const sameYear = d.getFullYear() === new Date().getFullYear()
  const date = d.toLocaleDateString(
    [],
    sameYear
      ? { day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: 'numeric' }
  )
  return `${date} ${time}`
}

/** A command's own description ("Build the app"), as Claude Code writes one for each. */
function toolAbout(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const o = input as Record<string, unknown>
  const desc =
    typeof o.description === 'string' && o.description.trim()
      ? o.description.trim()
      : typeof o.toolSummary === 'string' && o.toolSummary.trim()
        ? o.toolSummary.trim()
        : undefined
  return desc ? desc.slice(0, 120) : undefined
}

function toolDetail(input: unknown): string {
  if (!input || typeof input !== 'object') return ''
  const o = input as Record<string, unknown>
  const pick =
    o.query ??
    o.url ??
    o.pattern ??
    o.command ??
    o.prompt ??
    o.description ??
    o.text ??
    o.title ??
    o.task
  if (typeof pick === 'string') {
    if (pick.startsWith('select:')) return friendlyToolNames(pick)
    return pick.replace(/\s+/g, ' ').trim().slice(0, 70)
  }
  if (typeof o.file_path === 'string') return o.file_path.split('/').pop() ?? ''
  if (typeof o.path === 'string') return o.path.split('/').pop() ?? ''
  return ''
}

// Any run of 2+ collapses to one line. Runs only group *consecutive* tool calls, so
// interleaved text/thinking splits them into short fragments — a higher threshold
// left most of those expanded, which is the noise this is meant to hide.
const TOOL_COLLAPSE_MIN = 2

// Task maps per chat — see the `tasks` ref. Module-level so a remounted chat
// picks its map back up.
const taskStores = new Map<string, Map<string, TodoItem>>()

// How long a backgrounded chat may sit idle before its claude process is put to sleep.
// Two minutes at most (was five: each resident agent is 400+ MB, and a busy day of Conductor
// sessions filled the swap file). Long enough that flipping between two projects never restarts
// anything, short enough that a day of clicking around doesn't leave a dozen idle agents resident.
// Settings → Agents can make it sooner, or Never (shared/agent-sleep.ts `windowSleepMs`).
const idleReapMs = (): number | null => windowSleepMs(localStorage.getItem(SLEEP_KEY))

// One-liners for Claude's built-in slash commands, so the "/" menu explains each
// like the terminal does. The session's init event only reports command *names*;
// the user's own skills carry their own descriptions (from SKILL.md), so these
// only fill in the built-ins. /loop's blurb tells the Superagent truth: it becomes
// a Routine here (the cloud/session schedulers can't reach this app's browser).
const BUILTIN_COMMAND_DESCRIPTIONS: Record<string, string> = {
  clear: 'Reset the conversation context, keeping project memory',
  compact: 'Summarize the conversation to free up the context window',
  'code-review': 'Review the current diff for bugs and improvements',
  'security-review': 'Check the current diff for security vulnerabilities',
  review: 'Review the current diff for bugs and improvements',
  simplify: 'Clean up changed code — reuse, simplify, efficiency',
  batch: 'Orchestrate large-scale changes across the codebase',
  loop: 'Repeat a prompt in this chat until you stop — /loop [5m] <prompt>',
  goal: 'Set a goal condition for the session to work toward',
  btw: 'Ask a quick side question without adding it to history',
  model: 'Switch the AI model for this and future sessions',
  effort: 'Set reasoning effort (low / medium / high / xhigh / max)',
  fast: 'Toggle fast mode for quicker responses',
  advisor: 'Enable a second model for guidance',
  cd: 'Move the session to a new working directory',
  'add-dir': 'Add directory access without moving the session',
  branch: 'Branch the conversation to try a different direction',
  fork: 'Copy the conversation into a new background session',
  init: 'Scan the project and write a CLAUDE.md guide',
  mcp: 'Manage MCP server connections',
  config: 'Adjust settings (theme, model, output style)',
  permissions: 'Set approval rules and access controls',
  export: 'Export the conversation as plain text',
  copy: 'Copy the last response to the clipboard',
  doctor: 'Run a setup checkup to diagnose issues',
  debug: 'Enable debug logging and troubleshoot issues',
  rewind: 'Roll code and conversation back to a checkpoint',
  'design-sync': 'Upload your React design system to Claude Design',
  help: 'Show all available commands'
}

// Pull dev-server ports out of a tool's output — "Local: http://localhost:3000",
// "listening on port 5173", "Serving HTTP on 0.0.0.0 port 8000", etc. Used to offer
// a one-click "Open preview" when the agent starts a server. Skips :80/:443.
function extractPorts(text: string): number[] {
  const found = new Set<number>()
  const re =
    /(?:https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0):(\d{2,5}))|(?:\blocalhost:(\d{2,5}))|(?:\bport\s+(\d{2,5}))/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const p = Number(m[1] || m[2] || m[3])
    if (p >= 1024 && p <= 65535) found.add(p)
  }
  return [...found]
}

// Model choices for the composer picker. '' = Claude's own default (whatever the
// CLI is configured to use); the rest are passed as --model at spawn.
// The real list comes from the installed CLI (window.cove.claudeModels — the
// same line-up as its own /model picker, so new models appear on their own).
// This is only the fallback while that's loading or if the CLI can't answer,
// so it names families, never versions, to keep it from going stale.
const MODEL_OPTIONS: { value: string; label: string; hint: string; older?: true }[] = [
  { value: '', label: 'Default', hint: 'Recommended · best for everyday, complex tasks' },
  { value: 'opus[1m]', label: 'Opus', hint: '1M context · everyday, complex tasks' },
  { value: 'fable', label: 'Fable', hint: 'Most capable, for the hardest, longest tasks' },
  { value: 'sonnet', label: 'Sonnet', hint: 'Efficient for routine tasks' },
  { value: 'haiku', label: 'Haiku', hint: 'Fastest for quick answers' }
]

/**
 * "claude-fable-5-20260115" → "Fable". The picker's Default entry shows this so
 * you can see what your account default actually resolves to.
 */
function shortModel(id: string): string {
  const known = ['opus', 'sonnet', 'haiku', 'fable', 'mythos']
  const hit = known.find((k) => id.toLowerCase().includes(k))
  if (!hit) return 'Default'
  // "-5-5" → 5.5, "-4-5-20251001" → 4.5, "-5-20260115" → 5 (a date isn't a minor).
  const version = /-(\d+(?:[.-]\d{1,2})?)(?!\d)/
    .exec(id.toLowerCase().split(hit)[1] ?? '')?.[1]
    ?.replace('-', '.')
  return hit[0].toUpperCase() + hit.slice(1) + (version ? ` ${version}` : '')
}

/** One line on what each agent is, for the picker under the composer. */
const PROVIDER_HINT: Record<AgentProvider, string> = {
  claude: "Anthropic's agent, on your Claude subscription",
  codex: "OpenAI's agent, on your ChatGPT plan",
  antigravity: "Google's agent, on your Google AI plan"
}

// Agent modes (permission-mode). Plan = read-only planning, no changes made.
const MODE_OPTIONS: {
  value: 'bypassPermissions' | 'acceptEdits' | 'plan' | 'ask'
  label: string
  hint: string
}[] = [
  {
    value: 'bypassPermissions',
    label: 'Full',
    hint: 'Runs commands and edits, like your terminal'
  },
  {
    value: 'ask',
    label: 'Ask',
    hint: 'Asks before commands and edits — approve here or on your phone'
  },
  {
    value: 'acceptEdits',
    label: 'Edits',
    hint: 'Applies file edits; some commands may be refused'
  },
  { value: 'plan', label: 'Plan', hint: 'Read-only — plans without changing anything' }
]

// "Running ×9 · Reading ×6" — distinct verbs in first-seen order, so the collapsed
// row still says what the agent actually did.
function summarizeTools(tools: ToolCall[]): string {
  const counts = new Map<string, number>()
  for (const t of tools) {
    const { verb } = toolLabel(t.name)
    counts.set(verb, (counts.get(verb) ?? 0) + 1)
  }
  const parts = [...counts].map(([verb, n]) => (n > 1 ? `${verb} ×${n}` : verb))
  return parts.slice(0, 3).join(' · ') + (parts.length > 3 ? ' · …' : '')
}

// One thing the agent did — a tool call or a file edit. A run of these (only
// broken by a real message) collapses into a single ActivityStrip.
type Activity =
  | { kind: 'tool'; tool: ToolCall }
  | { kind: 'diff'; diff: FileDiff }
  | { kind: 'file'; file: { id: string; path: string } }

/** The Conductor's routing, said as a receipt in Main ("✦ New agent · Fix the header"). */
const RECEIPTS: Record<string, { mark: string; word: string; kind: string }> = {
  conductor_spawn_session: { mark: '✦', word: 'Started', kind: 'new' },
  conductor_send_to_session: { mark: '↳', word: 'Sent to', kind: 'sent' },
  conductor_merge_session: { mark: '⇡', word: 'Merged', kind: 'merged' },
  conductor_close_session: { mark: '✕', word: 'Closed', kind: 'closed' },
  conductor_tidy: { mark: '✕', word: 'Tidied', kind: 'closed' },
  conductor_adopt_session: { mark: '↪', word: 'Connected', kind: 'sent' },
  conductor_rename_session: { mark: '✎', word: 'Renamed', kind: 'renamed' },
  conductor_update_session: { mark: '✎', word: 'Updated', kind: 'updated' },
  conductor_reopen_session: { mark: '↺', word: 'Reopened', kind: 'new' }
}

/** The agent a routing call's input names (number, id, or a new agent's title). */
function refOf(name: string, input: unknown): ReceiptRef | undefined {
  if (!/conductor_[a-z_]+_session$/.test(name) || !input || typeof input !== 'object')
    return undefined
  const o = input as Record<string, unknown>
  return {
    chatId: typeof o.chatId === 'string' ? o.chatId : undefined,
    ticket: typeof o.ticket === 'number' ? o.ticket : undefined,
    title: typeof o.title === 'string' ? o.title : undefined,
    how: typeof o.how === 'string' ? o.how : undefined
  }
}
function receiptOf(name: string): { mark: string; word: string; kind: string } | null {
  const m = name.match(/^mcp__[a-z0-9-]+__(conductor_[a-z_]+)$/i)
  return m ? (RECEIPTS[m[1]] ?? null) : null
}

function routeOf(name: string, input: unknown): ToolCall['route'] {
  if (!/conductor_(send_to|spawn)_session$/.test(name) || !input || typeof input !== 'object')
    return undefined
  const o = input as { text?: unknown; task?: unknown; ticket?: unknown; chatId?: unknown; images?: unknown }
  const raw = typeof o.text === 'string' ? o.text : typeof o.task === 'string' ? o.task : ''
  if (!raw) return undefined
  // The pictures it passed along (its `images`, or pasted ones its text names): shown as
  // thumbnails, their paths out of the preview (shared/routed-images.ts).
  return withRouteImages({
    text: raw,
    images: Array.isArray(o.images) ? o.images.filter((x): x is string => typeof x === 'string') : [],
    ticket: typeof o.ticket === 'number' ? o.ticket : undefined,
    chatId: typeof o.chatId === 'string' ? o.chatId : undefined
  })
}

/**
 * A route with the pictures it carries (its `images`, or pasted ones its text names) and their
 * paths out of its text. Also for routes saved in a transcript before pictures were passed along.
 */
function withRouteImages(r: NonNullable<ToolCall['route']>): NonNullable<ToolCall['route']> {
  const images = routedImages(r.text, r.images ?? [])
  const { images: _drop, ...rest } = r
  void _drop
  if (!images.length) return rest
  return { ...rest, text: withoutImagePaths(r.text, images) || 'See the picture.', images }
}

/**
 * Move ▾ on a "Sent" receipt: send what Main sent to a different session instead, and tell the
 * first one to leave it. For when Main picked the wrong session.
 */
function MoveMenu({
  route,
  workspaceId,
  from
}: {
  route: NonNullable<ToolCall['route']>
  workspaceId: string
  from?: string
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [list, setList] = useState<{ chatId: string; title: string; ticket: number | null }[]>([])
  const [moved, setMoved] = useState<string | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (!open) return
    void window.cove.conductorGet(workspaceId).then((c) =>
      setList(
        (c?.sessions ?? [])
          .filter((x) => x.status !== 'closed')
          .filter((x) => x.chatId !== route.chatId && x.ticket !== route.ticket)
          .map((x) => ({ chatId: x.chatId, title: x.title, ticket: x.ticket }))
      )
    )
  }, [open, workspaceId, route.chatId, route.ticket])
  if (moved)
    return (
      <span className="easy-receipt-moved">
        {from ? `Moved from ${from} to ${moved}` : `Moved to ${moved}`}
      </span>
    )
  const move = async (to: { chatId: string; title: string }): Promise<void> => {
    setOpen(false)
    const r = await window.cove.conductorSend(to.chatId, route.text, undefined, route.images)
    if (!r.ok) return
    setMoved(to.title || 'another session')
    const st = await window.cove.conductorGet(workspaceId)
    const from = st?.sessions.find(
      (x) => x.chatId === route.chatId || (route.ticket != null && x.ticket === route.ticket)
    )
    if (from)
      void window.cove.conductorSend(
        from.chatId,
        `Leave my last request: it belongs to the session "${to.title}" and was moved there.`
      )
  }
  return (
    <span className="easy-receipt-move">
      <button
        ref={btnRef}
        className="easy-receipt-movebtn"
        onClick={() => {
          const r = btnRef.current?.getBoundingClientRect()
          if (r) setAt({ x: r.left, y: r.bottom + 4 })
          setOpen((v) => !v)
        }}
        data-testid="receipt-move"
        title={from ? `Move this message from ${from} to another agent` : 'Move to another agent'}
      >
        Move ▾
      </button>
      {open &&
        at &&
        // Above every message row: drawn inside the list it sat under the next message.
        createPortal(
          <>
            <span className="easy-receipt-scrim" onClick={() => setOpen(false)} />
            <span
              className="easy-receipt-menu"
              style={{ left: at.x, top: at.y }}
              data-testid="receipt-move-menu"
            >
              {from && <span className="easy-receipt-empty">Move from {from} to</span>}
              {list.length === 0 && <span className="easy-receipt-empty">No other session</span>}
              {list.map((x) => (
                <button key={x.chatId} onClick={() => void move(x)}>
                  {x.title || 'Untitled'}
                </button>
              ))}
            </span>
          </>,
          document.body
        )}
    </span>
  )
}

/** A routing receipt: what Main did, to which agent (named, with its icon and number). */
/** A receipt with what its task's group says it shows (collapseReceipts), and never a stub brief. */
function mergedReceipt(
  t: ToolCall,
  verdict: ToolCall['verdict'],
  merge: ReceiptMerge | undefined,
  refusals?: RefusalFold
): ToolCall {
  const pics = t.route ? withRouteImages(t.route) : undefined
  const route = pics
    ? { ...pics, text: merge?.text ? withRouteImages({ ...pics, text: merge.text }).text : receiptBrief(pics.text) }
    : undefined
  return {
    ...t,
    verdict,
    route,
    ...(merge?.ref ? { ref: { ...t.ref, ...merge.ref } } : {}),
    ...(merge?.queued === false ? { queued: false } : {}),
    refusals
  }
}

function Receipt({
  tool: t,
  receipt,
  workspaceId,
  onLightbox
}: {
  tool: ToolCall
  receipt: { mark: string; word: string; kind: string }
  workspaceId?: string
  onLightbox?: (src: string, origin?: string, key?: string) => void
}): React.JSX.Element {
  const agents = useAgents(workspaceId ?? '')
  const ref = t.ref ?? {}
  const agent = agents ? findAgent(agents, ref) : undefined
  const isClose = /close_session$/.test(t.name)
  const word =
    isClose && ref.how === 'merge' ? 'Merged' : t.queued ? 'Queued ·' : receipt.word
  const isRename = /rename_session$/.test(t.name)
  const isSpawn = /spawn_session$/.test(t.name) && !t.redirected
  const text = t.route?.text ?? ''
  const involved = agent?.title || ref.title
  return (
    <span className={`easy-receipt ${receipt.kind}`} title={t.detail} data-testid="receipt">
      <span className="easy-receipt-head">
        <span className="easy-receipt-mark">{receipt.mark}</span>
        <span className="easy-receipt-word">{word}</span>
        {isRename && ref.from && (
          <>
            <span className="easy-receipt-old" title={ref.from}>
              {ref.from}
            </span>
            <span className="easy-receipt-arrow">→</span>
          </>
        )}
        <AgentName
          agent={agent}
          fallback={isSpawn || isRename ? ref.title : ref.ticket != null ? `#${ref.ticket}` : ''}
        />
        {receipt.kind === 'sent' && t.route && workspaceId && /send_to/.test(t.name) && (
          <MoveMenu route={t.route} workspaceId={workspaceId} from={involved} />
        )}
      </span>
      {text && <ReceiptPreview text={text} />}
      {!!t.route?.images?.length && <ReceiptPictures paths={t.route.images} onOpen={onLightbox} />}
    </span>
  )
}

/** What a refused or failed routing call says: quiet, and plainly not a success. */
const NOT_DONE: Record<string, string> = {
  conductor_spawn_session: 'Not started',
  conductor_send_to_session: 'Not sent',
  conductor_merge_session: 'Not merged',
  conductor_close_session: 'Not closed',
  conductor_adopt_session: 'Not connected',
  conductor_rename_session: 'Not renamed',
  conductor_update_session: 'Not changed',
  conductor_reopen_session: 'Not reopened'
}

function FailedReceipt({ tool: t }: { tool: ToolCall }): React.JSX.Element {
  const ref = t.ref ?? {}
  const many = t.refusals
  if (many)
    return (
      <span className="easy-receipt failed folded" title={many.detail} data-testid="receipt-refusals">
        <span className="easy-receipt-head">
          <span className="easy-receipt-word">Not closed</span>
          <span className="easy-receipt-title">{many.names.join(', ')}</span>
        </span>
        {many.why && <ReceiptPreview text={many.why} />}
      </span>
    )
  const what = ref.title || (ref.ticket != null ? `#${ref.ticket}` : '')
  const said = plainWhy(t.why)
  const why = routingTool(t.name) === 'conductor_close_session' ? refusalReason(said) : said
  // Whether it went out is not known then: "Not sent" would claim it.
  const word = said === STOPPED_EARLY ? 'Stopped' : (NOT_DONE[routingTool(t.name) ?? ''] ?? 'Not done')
  return (
    <span className="easy-receipt failed" title={why || t.detail} data-testid="receipt-failed">
      <span className="easy-receipt-head">
        <span className="easy-receipt-word">{word}</span>
        {what && <span className="easy-receipt-title">{what}</span>}
      </span>
      {why && <ReceiptPreview text={why} />}
    </span>
  )
}

function toolChip(
  t: ToolCall,
  cls: string,
  key: string,
  workspaceId?: string,
  onLightbox?: (src: string, origin?: string, key?: string) => void
): React.JSX.Element {
  // A spawn Superagent sent to the agent that already had the work reads as the send it was.
  const receipt = t.redirected ? RECEIPTS.conductor_send_to_session : receiptOf(t.name)
  if (receipt && t.verdict === 'failed') return <FailedReceipt key={key} tool={t} />
  if (receipt && t.verdict !== 'hide')
    return <Receipt key={key} tool={t} receipt={receipt} workspaceId={workspaceId} onLightbox={onLightbox} />
  const { icon, verb } = toolLabel(t.name)
  return (
    <span key={key} className={cls} title={t.detail}>
      <span className="easy-tool-icon">{icon}</span>
      <span className="easy-tool-verb">{verb}</span>
      {t.detail && <span className="easy-tool-detail">{t.detail}</span>}
    </span>
  )
}

// Memoized like MessageRow: settled strips skip re-render during streaming (the
// entries array identity is stable thanks to the rows useMemo, except for the
// strip currently receiving new tool entries).
const ActivityStrip = memo(function ActivityStrip({
  entries,
  workspaceId,
  onLightbox
}: {
  entries: Activity[]
  workspaceId: string
  onLightbox: (src: string, origin?: string, key?: string) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)

  // A lone entry reads fine on its own — a chip for a tool, a card for an edit.
  if (entries.length < TOOL_COLLAPSE_MIN) {
    const e = entries[0]
    if (!e) return <></>
    return e.kind === 'diff' ? (
      <DiffCard diff={e.diff} />
    ) : e.kind === 'file' ? (
      <FileHandoffCard path={e.file.path} workspaceId={workspaceId} onLightbox={onLightbox} />
    ) : (
      <div className="easy-tools">
        {toolChip(e.tool, 'easy-tool', e.tool.id, workspaceId, onLightbox)}
        {!!e.tool.imageCount && (
          <RemoteImages id={e.tool.id} count={e.tool.imageCount} onLightbox={onLightbox} />
        )}
      </div>
    )
  }

  const tools = entries.flatMap((e) => (e.kind === 'tool' ? [e.tool] : []))
  // Routing receipts stay in view: what Main started or sent is the point of its turn.
  const receipts = tools.filter((t) => receiptOf(t.name) && t.verdict !== 'hide')
  const edits = entries.filter((e) => e.kind === 'diff').length
  const parts: string[] = []
  if (tools.length) parts.push(`${tools.length} step${tools.length > 1 ? 's' : ''}`)
  if (edits) parts.push(`${edits} edit${edits > 1 ? 's' : ''}`)

  return (
    <div className="easy-toolgroup">
      {receipts.length > 0 && (
        <div className="easy-receipts">
          {receipts.map((t) => toolChip(t, 'easy-tool', `r-${t.id}`, workspaceId, onLightbox))}
        </div>
      )}
      <button
        className="easy-tools-toggle"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title={open ? 'Hide steps' : 'Show steps'}
      >
        <span className={'easy-tools-caret' + (open ? ' is-open' : '')}>›</span>
        <span className="easy-tools-count">{parts.join(' · ')}</span>
        {!open && tools.length > 0 && (
          <span className="easy-tools-summary">{summarizeTools(tools)}</span>
        )}
      </button>
      {open && (
        <div className="easy-toollist">
          {entries.map((e, i) =>
            e.kind === 'tool' && receipts.includes(e.tool) ? null : e.kind === 'diff' ? (
              <DiffCard key={'d' + i} diff={e.diff} />
            ) : e.kind === 'file' ? (
              <FileHandoffCard
                key={'f' + i}
                path={e.file.path}
                workspaceId={workspaceId}
                onLightbox={onLightbox}
              />
            ) : (
              <Fragment key={'t' + i}>
                {toolChip(e.tool, 'easy-toolrow', e.tool.id + i)}
                {!!e.tool.imageCount && (
                  <RemoteImages id={e.tool.id} count={e.tool.imageCount} onLightbox={onLightbox} />
                )}
              </Fragment>
            )
          )}
        </div>
      )}
    </div>
  )
})

// A file edit — collapsed to one line by default so the chat isn't flooded with
// diffs; click to see the actual change.
/**
 * A file the agent handed to you. Clicking it opens the file the same way the
 * tree does — text in the viewer, PDFs and images in the pane — so the card is
 * still useful long after the moment it was opened.
 */
function FileHandoffCard({
  path,
  workspaceId,
  onLightbox
}: {
  path: string
  workspaceId: string
  onLightbox?: (src: string, origin?: string, key?: string) => void
}): React.JSX.Element {
  const openPath = useStore((s) => s.openPath)
  const name = path.split('/').pop() || path
  // A picture the agent hands over belongs in the conversation, not only in
  // the pane it opened: a card saying "screenshot.png" is a promise to go and
  // look, and the answer was the picture. Fetched as a downscaled JPEG since
  // the chat is HTML and cannot read a path on disk itself.
  const kept = `card\n${path}`
  const [shot, setShot] = useState<string | null>(() => keptPicture(kept) ?? null)
  const cardRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let alive = true
    void window.cove.fileThumbnail?.(path).then(async (im) => {
      if (!im || !('data' in im)) return
      const url = `data:${im.mediaType};base64,${im.data}`
      if (url !== keptPicture(kept)) keepPicture(kept, url, await sizeOfPicture(url))
      if (!alive) return
      noteSettling(cardRef.current)
      setShot(url)
    })
    return () => {
      alive = false
    }
  }, [path])
  if (/\.pdf$/i.test(path))
    return <PdfCard src={path} />
  if (shot) {
    return (
      <button
        className="easy-file-shot"
        onClick={() => (onLightbox ? onLightbox(shot) : openPath(workspaceId, path))}
        title={path}
      >
        <img src={shot} alt={name} />
        <span className="easy-file-shot-name">{name}</span>
      </button>
    )
  }
  return (
    <button
      ref={cardRef}
      className="easy-file-card"
      onClick={() => openPath(workspaceId, path)}
      title={path}
    >
      <span className="easy-file-icon">📄</span>
      <span className="easy-file-name">{name}</span>
      <span className="easy-file-path">{path}</span>
    </button>
  )
}

function DiffCard({ diff }: { diff: FileDiff }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const added = diff.hunks.reduce((n, h) => n + h.added.length, 0)
  const removed = diff.hunks.reduce((n, h) => n + h.removed.length, 0)
  return (
    <div className="easy-diff">
      <button className="easy-diff-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className={'easy-diff-caret' + (open ? ' is-open' : '')}>›</span>
        <span className="easy-diff-file">✏️ {diff.file}</span>
        <span className="easy-diff-stat">
          {added > 0 && <span className="easy-diff-plus">+{added}</span>}
          {removed > 0 && <span className="easy-diff-minus">−{removed}</span>}
        </span>
      </button>
      {open && (
        <pre className="easy-diff-body">
          {diff.hunks.map((h, hi) => (
            <span key={hi}>
              {h.removed.map((l, li) => (
                <span key={'r' + li} className="easy-diff-del">
                  - {l}
                  {'\n'}
                </span>
              ))}
              {h.added.map((l, li) => (
                <span key={'a' + li} className="easy-diff-add">
                  + {l}
                  {'\n'}
                </span>
              ))}
            </span>
          ))}
        </pre>
      )}
    </div>
  )
}

type Row =
  | { kind: 'msg'; msg: ChatMessage }
  | { kind: 'thinking'; id: string; text: string }
  | { kind: 'activity'; entries: Activity[] }
  /** Loop rounds that found nothing to do, folded into a line (lib/quiet-rounds). */
  | { kind: 'quiet'; id: string; rounds: number; open: boolean }

const loopFacts = oncePer((r: Row) => ({
  user: r.kind === 'msg' && r.msg.role === 'user' && !r.msg.system,
  round:
    r.kind === 'msg' &&
    r.msg.role === 'user' &&
    !r.msg.system &&
    splitLoopNote(r.msg.text).note !== null,
  idle:
    r.kind === 'activity' &&
    r.entries.some((e) => e.kind === 'tool' && e.tool.name.endsWith('loop_idle'))
}))

/**
 * Fold each run of quiet loop rounds into one row, except the runs the person
 * opened: those keep their rows, under the same line.
 */
function foldQuietRounds(rows: Row[], opened: ReadonlySet<string>): Row[] {
  const runs = quietRuns(rows.map(loopFacts))
  if (runs.length === 0) return rows
  const out: Row[] = []
  let at = 0
  for (const run of runs) {
    out.push(...rows.slice(at, run.from))
    const first = rows[run.from]
    const id = first.kind === 'msg' ? first.msg.id : String(run.from)
    const open = opened.has(id)
    out.push({ kind: 'quiet', id, rounds: run.rounds, open })
    if (open) out.push(...rows.slice(run.from, run.to))
    at = run.to
  }
  out.push(...rows.slice(at))
  return out
}

// A whole working segment — tool calls AND file edits, in order — collapses into
// one strip. Only a real message breaks the run; thinking is ambient narration,
// so it never ends the run (otherwise one batch fragments into tiny strips).
/** What toRows needs to know of the rest when it is given a part (rowReader). */
interface RowsAround {
  /** Messages already drawn before this part. */
  before?: ReadonlySet<string>
  /** Routing calls after this part: a failed one is not said when a later one did it. */
  after?: ToolCall[]
}
function toRows(items: Item[], around: RowsAround = {}): Row[] {
  const rows: Row[] = []
  // A message that got stored twice under the same id (the phone-retry
  // double-send bug) becomes two React children with the SAME key. React
  // can't reconcile duplicate keys, so on every re-render — i.e. every
  // keystroke in the composer — it leaks a fresh DOM node instead of reusing
  // one, and the transcript grows ~1 bubble per character, shoving content
  // down under the pinned scrollTop: the "jumps up when I type" bug. Drop the
  // second copy so ids stay unique and each row reconciles in place.
  const seenMsg = new Set<string>()
  // Conductor receipts are judged over the whole transcript: a refused spawn that was retried
  // shows nothing, one that was not shows a quiet "Not started" line.
  // One task's calls in one turn (a held spawn, its twin, the brief re-sent, the twin closed) read
  // as one receipt with the real brief (collapseReceipts).
  let turn = 0
  const steps = items.flatMap((it) => {
    if (it.kind === 'msg' && it.msg.role === 'user' && !it.msg.system) turn++
    return it.kind === 'tool' && routingTool(it.tool.name) ? [{ ...it.tool, turn }] : []
  })
  for (const tool of around.after ?? []) steps.push({ ...tool, turn: -1 })
  const collapsed = collapseReceipts(steps, receiptVerdicts(steps))
  const { merges } = collapsed
  const { verdicts, folds } = foldRefusals(steps, collapsed.verdicts)
  const runTarget = (): Row | undefined => {
    let i = rows.length - 1
    while (i >= 0 && rows[i].kind === 'thinking') i--
    return rows[i]
  }
  for (const it of items) {
    if (it.kind === 'msg') {
      if (seenMsg.has(it.msg.id) || around.before?.has(it.msg.id)) continue
      seenMsg.add(it.msg.id)
    }
    // A tool-heavy turn opens text blocks that never receive visible text
    // before the tool call fires — each left a padding-only sliver bubble in
    // the transcript ("... empty like that"). A settled assistant message with
    // nothing to show isn't a message; skip it here so already-saved
    // transcripts are cleaned up too. Streaming bubbles stay (the caret is the
    // content); user messages and system notes always render.
    if (
      it.kind === 'msg' &&
      it.msg.role === 'assistant' &&
      !it.msg.streaming &&
      !it.msg.system &&
      !withoutAgentNudge(it.msg.text).trim() &&
      !(it.msg.images && it.msg.images.length)
    ) {
      continue
    }
    if (it.kind === 'tool' || it.kind === 'diff' || it.kind === 'file') {
      const entry: Activity =
        it.kind === 'tool'
          ? {
              kind: 'tool',
              tool: verdicts.has(it.tool.id)
                ? mergedReceipt(it.tool, verdicts.get(it.tool.id), merges.get(it.tool.id), folds.get(it.tool.id))
                : it.tool
            }
          : it.kind === 'diff'
            ? { kind: 'diff', diff: it.diff }
            : { kind: 'file', file: it.file }
      const target = runTarget()
      if (target && target.kind === 'activity') target.entries.push(entry)
      else rows.push({ kind: 'activity', entries: [entry] })
    } else {
      rows.push(it)
    }
  }
  return rows
}

/** Every pass from saved items to rows. */
export function readRows(items: Item[], from = 0, around?: RowsAround): Row[] {
  return toRows(quietItems(offlineItems(protocolItems(items, from))), around)
}

/**
 * Whether the conversation can be read in two parts split before item `i`: a message the person
 * really wrote, where every fold ends (steps, a turn's receipts, a run of quiet checks, a turn's
 * question), and no run of offline lines still open in front of it.
 */
function splitsAt(items: readonly Item[], i: number): boolean {
  const it = items[i]
  if (it?.kind !== 'msg' || it.msg.role !== 'user' || it.msg.system || isSystemNotice(it.msg)) return false
  const shown = withoutProtocolItem(it)
  if (shown.kind !== 'msg' || !shown.msg.text.trim() || isSystemNotice(shown.msg)) return false
  let before = i - 1
  while (before >= 0 && items[before].kind === 'tool') before--
  const last = items[before]
  return !(last?.kind === 'msg' && last.msg.role === 'assistant' && isOfflineBubble(last.msg.text))
}

const READ_AGAIN = 600
const LEFT_OPEN = 200

/**
 * readRows for a chat that grows at its end. All of it was read again at every streamed word: 50 to
 * 250 ms for a Conductor of a few thousand items, during which nothing else in the window could be
 * drawn, the agent's chat being scrolled beside it included (2026-12-30). What lies before one of the
 * person's messages is settled, so its rows are kept and only the last few hundred items are read.
 */
export function rowReader(readAgain = READ_AGAIN, leftOpen = LEFT_OPEN): (items: Item[]) => Row[] {
  let head: { items: Item[]; rows: Row[]; ids: Set<string>; after: string } | null = null
  return (items) => {
    if (head && (head.items.length > items.length || head.items.some((it, i) => it !== items[i])))
      head = null
    let cut = head?.items.length ?? 0
    if (items.length - cut > readAgain)
      for (let i = items.length - leftOpen; i > cut; i--)
        if (splitsAt(items, i)) {
          cut = i
          break
        }
    if (!cut) return readRows(items)
    const rest = items.slice(cut)
    const after = rest.flatMap((it) => (it.kind === 'tool' && routingTool(it.tool.name) ? [it.tool] : []))
    const said = JSON.stringify(after.map((t) => [t.id, t.name, t.outcome, t.redirected, t.ref]))
    if (!head || head.items.length !== cut || head.after !== said) {
      const settled = items.slice(0, cut)
      head = {
        items: settled,
        rows: readRows(settled, 0, { after }),
        ids: new Set(settled.flatMap((it) => (it.kind === 'msg' ? [it.msg.id] : []))),
        after: said
      }
    }
    return [...head.rows, ...readRows(rest, cut, { before: head.ids })]
  }
}

/**
 * One transcript bubble, memoized. During streaming the transcript re-renders
 * every frame; without this boundary EVERY historical bubble re-ran its
 * splitAssistant regex scan and re-reconciled its whole subtree each time —
 * per-token cost that grew with conversation length. Handlers come in as
 * STABLE callbacks (ref-backed in EasyChat) so memo actually holds; only the
 * row whose `msg` object changed (the streaming one) re-renders.
 */
/**
 * Pictures on a message this window never sent — one that came from the phone.
 * Its bytes went to the agent, not into the log, so the only copy left is the
 * thumbnail the Mac kept beside it. Fetched once, when the row first draws.
 */
/** Pictures already fetched for a message id, newest kept; see RemoteImages. */
const remoteImageCache = new Map<string, { src: string; index: number }[]>()
const REMOTE_IMAGE_CACHE_MAX = 150
/** And in bytes: each entry is a whole picture as base64 (1-4 MB), so 150 of them were hundreds of
 *  MB of the window's heap on a long-lived run. */
const REMOTE_IMAGE_CACHE_BYTES = 24_000_000
let remoteImageBytes = 0
const bytesOf = (urls: { src: string }[]): number => urls.reduce((n, u) => n + u.src.length, 0)
function rememberRemoteImages(id: string, urls: { src: string; index: number }[]): void {
  const old = remoteImageCache.get(id)
  if (old) remoteImageBytes -= bytesOf(old)
  remoteImageCache.delete(id)
  remoteImageCache.set(id, urls)
  remoteImageBytes += bytesOf(urls)
  while (
    remoteImageCache.size > 1 &&
    (remoteImageCache.size > REMOTE_IMAGE_CACHE_MAX || remoteImageBytes > REMOTE_IMAGE_CACHE_BYTES)
  ) {
    const oldest = remoteImageCache.keys().next().value
    if (oldest === undefined) break
    remoteImageBytes -= bytesOf(remoteImageCache.get(oldest) ?? [])
    remoteImageCache.delete(oldest)
  }
}

function RemoteImages({
  id,
  count,
  onLightbox
}: {
  id: string
  count: number
  onLightbox: (src: string, origin?: string, key?: string) => void
}): React.JSX.Element | null {
  const [urls, setUrls] = useState<{ src: string; index: number }[]>(
    () => remoteImageCache.get(id) ?? []
  )
  useEffect(() => {
    // Fetched once per message, not once per mount: the transcript is
    // virtualized, so a row with pictures mounts again every time it scrolls
    // back into view, and each mount used to read the files in main, ship the
    // bytes over IPC and decode them again. The same data URL string also lets
    // Chromium reuse its decoded image.
    const cached = remoteImageCache.get(id)
    if (cached) {
      setUrls(cached)
      return
    }
    let alive = true
    void (async () => {
      const found: { src: string; index: number }[] = []
      for (let i = 0; i < count; i++) {
        const im = await window.cove.chatImage(id, i)
        if (!alive) return
        if (im) found.push({ src: `data:${im.mediaType};base64,${im.data}`, index: i })
      }
      if (found.length) rememberRemoteImages(id, found)
      if (alive && found.length) setUrls(found)
    })()
    return () => {
      alive = false
    }
  }, [id, count])

  if (!urls.length) {
    return (
      <div className="easy-msg-images-pending">
        {count} image{count === 1 ? '' : 's'}
      </div>
    )
  }
  return (
    <div className="easy-msg-images">
      {urls.map(({ src, index }) => (
        <span key={index} className="easy-msg-thumb">
          <img
            src={src}
            alt="attachment"
            onClick={() => onLightbox(src, undefined, `${id}:${index}`)}
          />
          <SaveCorner image={{ src }} />
        </span>
      ))}
    </div>
  )
}

const PASTE_PREVIEW_LINES = 6
const PASTE_TRUNCATE_CHARS = 500

/**
 * A giant paste — a crash log, a stack trace, a spindump — dropped straight
 * into the composer used to render in full, so a single message could push
 * the entire rest of the conversation off screen. Collapse it to a preview
 * with a chip to see the whole thing, the same "quiet until asked for"
 * treatment as a tool step or a diff.
 */
function PastedText({ text }: { text: string }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const lines = useMemo(() => text.split('\n'), [text])
  const isLong = text.length > PASTE_TRUNCATE_CHARS && lines.length > PASTE_PREVIEW_LINES
  if (!isLong) return <>{text}</>
  if (open) {
    return (
      <>
        {text}
        <button className="easy-paste-toggle" onClick={() => setOpen(false)} aria-expanded={true}>
          Show less
        </button>
      </>
    )
  }
  return (
    <>
      {lines.slice(0, PASTE_PREVIEW_LINES).join('\n')}
      <button className="easy-paste-toggle" onClick={() => setOpen(true)} aria-expanded={false}>
        Show all {lines.length.toLocaleString()} lines
      </button>
    </>
  )
}

/**
 * An agent the person dropped on the Conductor, as it sits in a sent message ("agent WD-516 (#251)
 * "title""): its id pill and title as a chip that opens the agent. The text the model got is
 * unchanged; only the bubble draws it. Looked up by number so a rename or close shows.
 */
function SentAgentChip({
  workspaceId,
  match
}: {
  workspaceId: string
  match: AgentRefMatch
}): React.JSX.Element {
  const agents = useAgents(workspaceId)
  const found = agents ? findAgent(agents, { ticket: match.ticket ?? undefined }) : undefined
  const s = found ?? { title: match.title, ticket: match.ticket, key: match.key ?? undefined }
  const title = found ? titleWithoutKey(found.title) : match.title
  const body = (
    <>
      <AgentRef s={s} className="easy-sent-chip-ref" />
      {title && <span className="easy-sent-chip-title">{title}</span>}
    </>
  )
  if (!found?.chatId)
    return (
      <span className="easy-sent-chip plain" data-testid="sent-agent-chip">
        {body}
      </span>
    )
  return (
    <button
      type="button"
      className="easy-sent-chip"
      data-testid="sent-agent-chip"
      data-chat={found.chatId}
      title={`Open ${found.title}`}
      onClick={() =>
        window.dispatchEvent(
          new CustomEvent('cove:conductor-inspect', { detail: { chatId: found.chatId } })
        )
      }
    >
      {body}
    </button>
  )
}

/**
 * An agent attached to the Conductor's message box (dropped from the list), like a dropped file: its
 * icon, id and title, its state dot, an × to take it off. Looked up live, so the dot and the title
 * follow the agent while the message is being written; a click opens it.
 */
function AgentAttachment({
  workspaceId,
  chip,
  onRemove
}: {
  workspaceId: string
  chip: AgentChip
  onRemove: () => void
}): React.JSX.Element {
  const agents = useAgents(workspaceId)
  const found = agents && chip.ticket != null ? findAgent(agents, { ticket: chip.ticket }) : undefined
  const s = found ?? { title: chip.title ?? chip.label, ticket: chip.ticket ?? null, key: chip.key ?? undefined }
  const title = titleWithoutKey(found?.title ?? chip.title ?? '') || 'Untitled'
  const grp = found ? groupOf(found) : null
  return (
    <div
      className="easy-agent-chip"
      data-testid="agent-attachment"
      data-chat={found?.chatId}
      title={`${found?.title ?? chip.title ?? ''}${found ? `\n${stateLabel(found)}` : ''}`}
    >
      <button
        type="button"
        className="easy-agent-chip-open"
        onClick={() =>
          found &&
          window.dispatchEvent(
            new CustomEvent('cove:conductor-inspect', { detail: { chatId: found.chatId } })
          )
        }
      >
        <AgentIcon topic={found ? agentTopic(found) : 'default'} size={15} />
        <AgentRef s={s} className="easy-agent-chip-ref" />
        <span className="easy-agent-chip-title">{title}</span>
        {grp && <i className={`cr-dot easy-agent-chip-dot ${stateTone(found!)}`} aria-label={stateLabel(found!)} />}
      </button>
      <button
        type="button"
        className="easy-attachment-remove"
        data-testid="agent-attachment-remove"
        onClick={onRemove}
        title="Remove"
      >
        ×
      </button>
    </div>
  )
}

/** A sent message's text: agent references drawn as chips, the rest as before (PastedText). */
function UserText({ text, workspaceId }: { text: string; workspaceId: string }): React.JSX.Element {
  // Agents attached in the box come first, one per line: a row of chips above the words.
  const { lead, rest } = useMemo(() => leadingAgentRefs(text), [text])
  if (lead.length > 0)
    return (
      <>
        <span className="easy-sent-agents" data-testid="sent-agents">
          {lead.map((m, i) => (
            <SentAgentChip key={i} workspaceId={workspaceId} match={m} />
          ))}
        </span>
        {rest.trim() && <InlineAgentText text={rest} workspaceId={workspaceId} />}
      </>
    )
  return <InlineAgentText text={text} workspaceId={workspaceId} />
}

function InlineAgentText({ text, workspaceId }: { text: string; workspaceId: string }): React.JSX.Element {
  const parts = useMemo(() => splitAgentRefs(text), [text])
  if (parts.length === 1 && typeof parts[0] === 'string') return <PastedText text={text} />
  return (
    <>
      {parts.map((p, i) =>
        typeof p === 'string' ? (
          <span key={i}>{p}</span>
        ) : (
          <SentAgentChip key={i} workspaceId={workspaceId} match={p.ref} />
        )
      )}
    </>
  )
}

/** A pushpin, drawn upright: the emoji is a different colour on every Mac and
 * font, and a tilted sketch reads as a scribble at 13px. Filled once pinned. */
const PIN_GLYPH = (
  <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" className="pin-glyph">
    <path
      d="M12 17v5M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)

/**
 * An ask block in a chat row. A settled message with a time is one question across its copies (its
 * chat, the agent's card, the Conductor's relayed copy): it draws settled once any copy was
 * answered and a click is claimed before it is sent. A reply still being written keeps the plain
 * options (nothing to claim until it is saved).
 */
function RowChoices({
  chatId,
  at,
  spec,
  streaming,
  bare = false,
  onAnswer,
  media
}: {
  /** The message is the question and nothing else. */
  bare?: boolean
  /** The pictures shown with the question (RowAskImages). */
  media?: React.ReactNode
  chatId?: string
  /** A reply still being written: nothing to claim until it is saved. */
  streaming?: boolean
  at: number | null
  spec: ChoiceSpec
  onAnswer: (text: string, question?: string) => void
}): React.JSX.Element {
  // In a Conductor's chat and its agents' chats an open question is asked in one card only.
  const moved = useMovedAsk(streaming ? undefined : chatId, at, spec, bare)
  if (moved !== undefined)
    return (
      <>
        {media}
        {moved}
      </>
    )
  // A message with no time (newer assistant ids carry none) is still the same question: main
  // finds its time in the chat log (2026-12-01, #224's relayed copy stayed open for this).
  if (!chatId || streaming) return <Choices spec={spec} onAnswer={onAnswer} media={media} />
  return (
    <LinkedChoices req={{ chatId, at, spec }} via="chat" aside onAnswer={onAnswer} media={media} />
  )
}

/**
 * The pictures a reply showed right before its question, inside the question (liftAskImages). A
 * click opens the chat's viewer at that picture, so ← / → go on through the chat's other pictures
 * (its key is the one chatImageRefs gives a markdown picture: `<msg id>:md:<n>`).
 */
function RowAskImages({
  images,
  msgId,
  text,
  cwd,
  onLightbox
}: {
  images: LiftedImage[]
  msgId: string
  text: string
  cwd?: string
  onLightbox: (src: string, origin?: string, key?: string) => void
}): React.JSX.Element {
  return (
    <AskImages
      images={images.map((im) => (im.alt ? im : { src: im.src }))}
      base={cwd}
      onOpen={(src) => {
        const n = markdownImages(text).findIndex((im) => im.src === src)
        void askImageUrl(src, 1600, cwd).then((url) => {
          if (url) onLightbox(url, src, n >= 0 ? `${msgId}:md:${n}` : undefined)
        })
      }}
    />
  )
}

/** The Conductor's chat without "#322 needs you, let me look": the card above the message box says it. */
function withoutNeedsYou(items: Item[]): Item[] {
  return items.filter(
    (it) =>
      it.kind !== 'msg' ||
      it.msg.role !== 'user' ||
      !isSystemNotice(it.msg) ||
      !/ needs you, let me look$/.test(noticeLine(it.msg.text))
  )
}

const MessageRow = memo(function MessageRow({
  msg,
  showEdit,
  showTime,
  onWheelMsg,
  onReply,
  onPin,
  onEdit,
  onAnswer,
  onLightbox,
  cwd,
  answersTo,
  workspaceId,
  chatId,
  plain
}: {
  workspaceId?: string
  /** The Conductor's own chat: tool names never show (plainToolWords). */
  plain?: boolean
  /** The chat this row is in: an ask block is one question across its copies (lib/ask-views.ts). */
  chatId?: string
  msg: ChatMessage
  /** Whether a reply opens by quoting one of the user's messages, and which.
   *  One function for the life of the chat: a new message from the user must
   *  not re-render every row above it. */
  answersTo?: (text: string) => { quote: string; rest: string } | null
  /** The chat's folder: where a relative image path in a reply is looked for. */
  cwd?: string
  /** This is the last user message and no turn is running — offer Edit. */
  showEdit: boolean
  /** iMessage-style clustering: only the last message before a real pause
   *  shows its time. Sending another message right away retires the
   *  previous one's timestamp — faded out, not yanked away, via CSS. */
  showTime: boolean
  onWheelMsg: (e: React.WheelEvent<HTMLDivElement>, msg: ChatMessage) => void
  onReply: (msg: ChatMessage) => void
  onPin: (msg: ChatMessage) => void
  onEdit: (msg: ChatMessage) => void
  /** `from`: the message the choice was in, and what it asked. */
  onAnswer: (a: string, from: { id: string; question: string }) => void
  onLightbox: (src: string, origin?: string, key?: string) => void
}): React.JSX.Element {
  const isAssistant = msg.role === 'assistant'
  // The regex+JSON scan runs once per text change (i.e. once per frame for the
  // streaming row, once ever for settled rows) instead of for all rows.
  // A reply that opens by quoting one of the user's messages is an answer to
  // that message: the quote becomes the chip a messaging app would show.
  // A reply being written is shown at an even pace, a word at a time, each
  // one coming in (lib/stream-words.ts). `said` is what is on screen so far.
  const { text: said, arriving } = useArrivingText(msg.text, isAssistant && !!msg.streaming)
  const answering = useMemo(
    () => (isAssistant && answersTo ? answersTo(said) : null),
    [isAssistant, said, answersTo]
  )
  const segments = useMemo(
    () =>
      isAssistant
        ? liftAskImages(
            splitAssistant(
              withoutAgentNudge(
                plain ? plainToolWords(answering ? answering.rest : said) : answering ? answering.rest : said
              )
            )
          )
        : null,
    [isAssistant, said, answering, plain]
  )
  // The /loop skill appends a mechanical reminder ("run sleep as your last
  // action…") to every round's prompt, in the same plain-text bubble as
  // whatever the user actually asked for — the two read as one run-on
  // sentence. Split it into its own muted note so the request stays legible.
  const loopSplit = useMemo(
    () => (isAssistant ? null : splitLoopNote(msg.text)),
    [isAssistant, msg.text]
  )
  const at = msg.streaming ? null : msgAt(msg)
  // The person's message another project's Conductor handed here (shared/project-handover.ts).
  const handover = !isAssistant && msg.role === 'user' ? parseHandover(msg.text) : null
  // Whether anything hangs under the bubble (see .easy-msg-meta) that the gap
  // to the next row has to make room for.
  const hasMeta = (at !== null && showTime) || (isAssistant && !msg.streaming && !!msg.tokens)
  // Superagent's own notices to the agent are not the person talking: a quiet line, no bubble.
  // An Auto-allowed permission (shared/auto-allow.ts) is the same kind of quiet line.
  // So is a pause or stop of ours: it is not an error (2026-12-23, "why does it says interrupted?").
  const pauseLine = msg.system ? pauseLineOf(msg.text) : null
  if ((!isAssistant && isSystemNotice(msg)) || (msg.system && isAutoAllowLine(msg.text)) || pauseLine)
    return (
      <SystemNoticeRow
        text={msg.text}
        line={msg.noticeLine ?? pauseLine ?? (isAutoAllowLine(msg.text) ? msg.text : undefined)}
        workspaceId={workspaceId}
        at={at}
        timeLabel={at !== null ? msgTime(at) : ''}
      />
    )
  return (
    <div
      className={`easy-msg easy-${msg.role} ${msg.system ? 'easy-system' : ''} ${msg.via && !isAssistant ? 'easy-from-conductor' : ''} ${
        !msg.streaming && !showTime ? 'easy-msg-grouped' : ''
      } ${hasMeta ? 'easy-msg-has-meta' : ''} ${loopSplit?.note ? 'easy-loop-round' : ''}`}
      onWheel={(e) => onWheelMsg(e, msg)}
    >
      {answering && (
        <div className="easy-reply-quote easy-reply-quote-agent">
          <span className="easy-reply-quote-who">You</span>
          <span className="easy-reply-quote-text">{answering.quote.slice(0, 160)}</span>
        </div>
      )}
      {msg.replyTo && (
        <div className="easy-reply-quote">
          <span className="easy-reply-quote-who">
            {msg.replyTo.role === 'user' ? 'You' : 'Agent'}
          </span>
          <span className="easy-reply-quote-text">
            {msg.replyTo.text.replace(/\s+/g, ' ').trim().slice(0, 120)}
          </span>
        </div>
      )}
      {handover && (
        <span
          className="easy-from-conductor-label easy-handover-label"
          title={`Your message, handed over from the ${handover.from} Conductor`}
          data-testid="handover-label"
        >
          <span className="easy-from-conductor-mark" aria-hidden="true">
            ↪
          </span>
          From the {handover.from} Conductor
        </span>
      )}
      {msg.via === 'conductor' && !isAssistant && (
        <span className="easy-from-conductor-label" title="The Conductor sent this to the agent; you did not type it">
          <span className="easy-from-conductor-mark" aria-hidden="true">
            ◆
          </span>
          From the Conductor
        </span>
      )}
      {msg.via === 'agent' && !isAssistant && (
        <span
          className="easy-from-conductor-label"
          title="An agent in another chat wrote this; you did not type it"
        >
          <span className="easy-from-conductor-mark" aria-hidden="true">
            ◆
          </span>
          From an agent
        </span>
      )}
      {msg.images && msg.images.length > 0 ? (
        <div className="easy-msg-images">
          {msg.images.map((src, ii) => (
            <span key={ii} className="easy-msg-thumb">
              <img src={src} alt="attachment" onClick={() => onLightbox(src)} />
              <SaveCorner image={{ src }} />
            </span>
          ))}
        </div>
      ) : msg.imageCount ? (
        <RemoteImages id={msg.id} count={msg.imageCount} onLightbox={onLightbox} />
      ) : null}
      {segments ? (
        segments.map((seg, si) =>
          'md' in seg ? (
            <Markdown
              key={si}
              text={seg.md}
              streaming={msg.streaming || arriving}
              arriving={arriving}
              onImage={onLightbox}
              baseDir={cwd}
            />
          ) : (
            <RowChoices
              key={si}
              chatId={chatId}
              streaming={!!msg.streaming}
              at={msg.streaming ? null : at}
              spec={seg.ask}
              bare={!segments.some((x) => 'md' in x && x.md.trim())}
              media={
                seg.images?.length ? (
                  <RowAskImages
                    images={seg.images}
                    msgId={msg.id}
                    text={msg.text}
                    cwd={cwd}
                    onLightbox={onLightbox}
                  />
                ) : undefined
              }
              onAnswer={(a, question) =>
                onAnswer(a, {
                  id: msg.id,
                  question: question || msg.text.replace(/```ask[\s\S]*?```/g, '').trim()
                })
              }
            />
          )
        )
      ) : (
        <>
          {/* A round the loop sent, not something typed just now: it says so,
              and the instructions that go with it to the agent stay out of
              sight (they are on the chip, for whoever wants them). */}
          {loopSplit?.note && (
            <span className="easy-loop-chip" title={loopSplit.note}>
              <span className="easy-loop-chip-mark" aria-hidden="true">
                ↻
              </span>
              {loopLabel(loopSplit.note)}
            </span>
          )}
          {msg.role === 'user' && msg.text.trim() === AUTO_PROMPT ? (
            <span className="easy-loop-chip" title={AUTO_PROMPT}>
              <span className="easy-loop-chip-mark" aria-hidden="true">
                ↻
              </span>
              Asked whether anything is left
            </span>
          ) : (
            msg.role === 'user' ? (
              <UserText text={handover?.body ?? loopSplit?.main ?? msg.text} workspaceId={workspaceId ?? ''} />
            ) : (
              <PastedText text={loopSplit?.main ?? msg.text} />
            )
          )}
        </>
      )}
      {/* Before the first word: something to say it is coming. After that
          the dot at the end of the text (.md-arriving) does it. */}
      {msg.streaming && !said && <span className="easy-caret" />}
      {!msg.streaming && msg.text && (
        <button
          className="easy-msg-reply"
          title="Reply to this message"
          onClick={() => onReply(msg)}
        >
          ↩
        </button>
      )}
      {!msg.streaming && msg.text && (
        <button
          className={`easy-msg-pin ${msg.pinned ? 'pinned' : ''}`}
          title={msg.pinned ? 'Unpin' : 'Pin to the top of this conversation'}
          aria-label={msg.pinned ? 'Unpin message' : 'Pin message'}
          aria-pressed={!!msg.pinned}
          onClick={() => onPin(msg)}
        >
          {PIN_GLYPH}
        </button>
      )}
      {isAssistant && !msg.streaming && msg.text && <CopyReply text={msg.text} />}
      {showEdit && msg.text && !msg.via && (
        <button className="easy-msg-edit" title="Edit & resend" onClick={() => onEdit(msg)}>
          Edit
        </button>
      )}
      {msg.role === 'user' &&
        !msg.system &&
        msg.via !== 'conductor' &&
        !loopSplit?.note &&
        !!msg.text.trim() &&
        msg.text.trim() !== AUTO_PROMPT && (
          <button
            className="easy-msg-keep"
            title="Save as prompt, to use it again"
            aria-label="Save as prompt"
            onClick={() =>
              openPromptLibrary({
                save: promptFromMessage(leadingAgentRefs(handover?.body ?? msg.text).rest)
              })
            }
          >
            <LibraryGlyph size={13} />
          </button>
        )}
      {(at !== null || (isAssistant && !msg.streaming && !!msg.tokens)) && (
        <span className="easy-msg-meta">
          {isAssistant && !msg.streaming && !!msg.tokens && (
            <span
              className="easy-msg-tokens"
              title={
                msg.tokensNew !== undefined
                  ? `${msg.tokensNew.toLocaleString()} new tokens this turn · ${msg.tokens.toLocaleString()} processed, counting the conversation re-read from cache`
                  : `${msg.tokens.toLocaleString()} tokens processed this turn (input + cache + output)`
              }
            >
              {fmtTokens(msg.tokensNew ?? msg.tokens)}
            </span>
          )}
          {at !== null && (
            <span
              className={`easy-msg-time${showTime ? '' : ' collapsed'}`}
              title={new Date(at).toLocaleString()}
            >
              {msgTime(at)}
            </span>
          )}
        </span>
      )}
    </div>
  )
})

/**
 * Is this tool call starting a sub-agent?
 *
 * By shape, not by name. This matched `name === 'Task'` and nothing else; the
 * tool is called 'Agent' now, so sub-agents stopped being tracked and the one
 * panel that says work continues after a turn ends went quiet. Nothing failed —
 * it just silently stopped being true, which is the worst way for this to break
 * and the reason it survived a release.
 *
 * A rename cannot break a shape. `subagent_type` is the parameter that means
 * "which kind of agent", and no other tool has it; a prompt paired with a short
 * description is what the older form looked like. Names are still accepted so a
 * transcript replayed from any version keeps working.
 */
export function isSubAgentCall(name: string, input: Record<string, unknown>): boolean {
  if (name === 'Task' || name === 'Agent') return true
  if (typeof input.subagent_type === 'string') return true
  return typeof input.prompt === 'string' && typeof input.description === 'string'
}

const KNOWN = new Set<string>(KNOWN_TOOLS)
const warnedTools = new Set<string>()

/**
 * An account's line in the Agent menu: its limits in a few words ("5h 100% · Week 21%"), with
 * when it is back when one is full, the cost of an API key, or why there is nothing to show.
 */
function accountLine(a: Account, canSignIn: boolean): string {
  const now = Date.now()
  if (a.needsAuth)
    return canSignIn ? 'Signed out — click to sign in again' : 'Needs sign-in — see Settings → Agents'
  if (a.limitedUntil && a.limitedUntil > now && !a.usage)
    // Said, not silent: picking it still works.
    return `Hit its limit — back ${resetLabel(a.limitedUntil, now)}. Pick it to try anyway.`
  const line = usageLine(a)
  if (line && a.usage) {
    const full = a.usage.windows.filter(
      (w) => !w.model && w.percent >= 100 && w.resetsAt && w.resetsAt > now
    )
    const back = full.length ? Math.max(...full.map((w) => w.resetsAt!)) : 0
    return back ? `${line} · back ${resetLabel(back, now)}` : line
  }
  if (a.spend) return `API key · ${spendLine(a.spend)}`
  return a.detail || 'Usage not read yet'
}

/** Every limit of an account with when it starts over: the tooltip of its row in the Agent menu. */
function accountWindowsTip(a: Account): string | undefined {
  if (a.needsAuth || !a.usage?.windows.length) return undefined
  const now = Date.now()
  return a.usage.windows
    .map((w) => {
      const over = !!w.resetsAt && w.resetsAt <= now
      const pct = over ? 0 : Math.round(w.percent)
      return `${w.label} ${pct}%${w.resetsAt && !over ? ` · resets ${resetLabel(w.resetsAt, now)}` : ''}`
    })
    .join('\n')
}

/** An account's limits in a few words: "5h 18% · Week 5%", or why there are none. */
function usageLine(a: Account | null | undefined): string | null {
  if (!a) return null
  if (a.needsAuth) return 'Sign-in expired'
  if (!a.usage?.windows.length) return null
  const now = Date.now()
  return a.usage.windows
    .slice(0, 2)
    .map((w) => {
      const label =
        w.label === '5-hour'
          ? '5h'
          : w.label === 'Weekly'
            ? 'Week'
            : w.label.replace(/ weekly$/, '')
      // What is used, counting up, as everywhere else the allowance is shown.
      return `${label} ${w.resetsAt && w.resetsAt <= now ? 0 : Math.round(w.percent)}%`
    })
    .join(' · ')
}

/**
 * Memoized (its props are plain values): the desk around it renders again when its own layout
 * moves (an opened agent sliding into place), and the whole chat with it did nothing new.
 */
export const EasyChat = memo(function EasyChat({
  cwd,
  workspaceId,
  chatId,
  initialSessionId,
  hideNewChat,
  browserProject,
  visible = true,
  focused: focusedProp,
  slotKey,
  floating = false,
  conductorMain = false,
  hint,
  hintShort,
  asks,
  working,
  onNeedsYou
}: EasyChatProps): React.JSX.Element {
  // Keys, paste, dictation and commands: the focused chat only (see the prop).
  const focused = focusedProp ?? visible
  const [items, setItems] = useState<Item[]>([])
  const [input, setInput] = useState('')
  // Finished @mentions sit in the text as short tokens drawn as pills; this
  // holds the full path each one stands for (see lib/mention-pills).
  // One Map for the life of the chat, filled in place — it never needs to
  // re-render anything on its own; the text change beside it already does.
  const [mentionMap] = useState<MentionMap>(() => new Map())
  // Agents dropped on the Conductor's box: attachments above it (lib/agent-chips), sent as one
  // `agent #N "title"` line each at the top of the message.
  const [pendingAgents, setPendingAgents] = useState<AgentChip[]>([])
  const pendingAgentsRef = useRef(pendingAgents)
  pendingAgentsRef.current = pendingAgents
  /** What the box holds, as it would be sent: attached agents first, @mentions expanded. */
  const composed = (text: string): string =>
    withAgents(text.trim() ? expandMentions(text, mentionMap) : '', pendingAgentsRef.current)
  const mirrorRef = useRef<HTMLDivElement>(null)
  // Where the caret belongs after a mention was shortened under it.
  const caretAfterRef = useRef<number | null>(null)
  // ↑ / ↓ walk through what the person sent before (per chat, kept across restarts).
  const itemsForHistory = useRef<Item[]>([])
  itemsForHistory.current = items
  const history = useInputHistory(chatId, () =>
    itemsForHistory.current.flatMap((it) =>
      it.kind === 'msg' && it.msg.role === 'user' && !it.msg.system && it.msg.source !== 'superagent' && it.msg.text.trim()
        ? [it.msg.text.trim()]
        : []
    )
  )
  const [thinking, setThinking] = useState(false)
  const [ready, setReady] = useState(false)
  const readyRef = useRef(false)
  // Once the agent has been ready the box never disables again (see composer-lock).
  const [wasReady, setWasReady] = useState(false)
  useEffect(() => {
    if (ready) setWasReady(true)
  }, [ready])
  useEffect(() => {
    readyRef.current = ready
  }, [ready])
  const [agentFailed, setAgentFailed] = useState<boolean | 'missing-cwd'>(false)
  /** Main's specific reason when the agent could not start (e.g. sign-in or Google verification). */
  const [agentFailReason, setAgentFailReason] = useState<string | null>(null)
  /** The account this chat was on ran dry: the card offering the switch. */
  /** Set when the notice lands ahead of the failed result, so that result's ⚠ note stays quiet. */
  const limitPendingRef = useRef(false)
  // Separate from result suppression: a failed result must not unlock a second handoff.
  const accountHandoffRef = useRef(false)
  /** Main is recovering from a refused sign-in: the failed result passes quietly. */
  const authPendingRef = useRef(false)
  /** This chat waits on a sign-in: the Sign in card shows above the message box. */
  const [authWait, setAuthWait] = useState<AuthWaitView | null>(null)
  /**
   * A claude.ai connector the agent needed is not signed in: the card that
   * connects it here, instead of the CLI's "ask the user to run /mcp".
   */
  const [connectAsk, setConnectAsk] = useState<{
    accountId: string
    names: string[]
    busy: string | null
    error: string | null
  } | null>(null)
  /** Fallbacks already announced in this chat ("fable>opus"). */
  const saidFallbackRef = useRef(new Set<string>())
  /**
   * This chat's agent has been alive at least once.
   *
   * Every exit showed "Make sure it's installed and you're signed in" — the
   * words for a spawn that never got off the ground. A session that ran for an
   * hour and then ended, for any of the ordinary reasons a long-lived process
   * ends, wore the same alarming sentence while its work sat on screen above it.
   * Told apart here rather than guessed at from an exit code, because a clean
   * exit and a failed one both arrive as a number.
   */
  const everStartedRef = useRef(false)
  const [generating, setGenerating] = useState(false)
  /** When the running turn began, if this view did not see that: main said so. */
  const [joinedAt, setJoinedAt] = useState<number | null>(null)
  const generatingRef = useRef(false)
  generatingRef.current = generating
  const [resetKey, setResetKey] = useState(0)
  // No live claude process. Chats START here — opening a project must not cost
  // a process; the first message does (spawning then, resuming any persisted
  // session). The reaper also returns idle background chats to this state.
  // Mirrored in a ref so event handlers can wake without a stale closure.
  const [suspended, setSuspended] = useState(true)
  const suspendedRef = useRef(true)
  const [files, setFiles] = useState<string[]>([])
  /**
   * Seeded with Claude's built-ins rather than starting empty.
   *
   * The list used to be filled from two places only: this project's skill
   * folders, and the running session's init event. With no project skills and
   * no session started yet — a fresh chat, or one whose process was reaped —
   * typing "/" offered nothing at all, which reads as the feature being gone.
   * The session's own list still arrives and merges over this.
   */
  const [commands, setCommands] = useState<string[]>(() =>
    Object.keys(BUILTIN_COMMAND_DESCRIPTIONS).sort()
  )
  // name → one-line description, shown beside each "/" command in the menu.
  const [commandDescs, setCommandDescs] = useState<Record<string, string>>(() => ({
    ...BUILTIN_COMMAND_DESCRIPTIONS
  }))
  /**
   * The "Running in background" strip can be put away as a whole — one line
   * with the dot and a count — and brought back. Nothing is forgotten or
   * stopped by hiding it, which is what made the old per-pill Hide and the
   * Clear button confusing: both silently dropped jobs the app was tracking.
   */
  const [runsHidden, setRunsHidden] = useState(
    () => localStorage.getItem('cove.runsHidden') === '1'
  )
  const toggleRuns = (): void =>
    setRunsHidden((v) => {
      localStorage.setItem('cove.runsHidden', v ? '0' : '1')
      return !v
    })
  const [mentionQuery, setMentionQuery] = useState<string | null>(null)
  const [mentionKind, setMentionKind] = useState<'file' | 'cmd'>('file')
  const [mentionIndex, setMentionIndex] = useState(0)
  /**
   * Filesystem completions for an absolute or ~ path typed after "@", tagged
   * with the prefix they answer so a list for "/Users/a" is never shown for
   * "/Users/b" while the newer one is still on its way.
   */
  const [pathMatches, setPathMatches] = useState<{ prefix: string; list: string[] }>({
    prefix: '',
    list: []
  })
  // The other projects in the sidebar are @-mentionable too: "@levantto" used
  // to find only files in THIS project with "levantto" in their name, when the
  // thing you meant was the levantto project next door. Picking one inserts
  // its absolute path and keeps the menu open on its top level.
  const tree = useStore((s) => s.tree)
  const projectRoot = worktreeProject(cwd)
  const otherProjects = useMemo(
    () =>
      tree
        .flatMap((g) => g.workspaces)
        .filter((w) => w.path && w.path !== projectRoot && w.path !== cwd)
        .map((w) => ({ name: w.name, path: w.path })),
    [tree, projectRoot, cwd]
  )
  useEffect(() => {
    if (mentionKind !== 'file' || !mentionQuery || !/^[~/]/.test(mentionQuery)) return
    let stale = false
    const prefix = mentionQuery
    void window.cove.filesComplete(prefix).then((list) => {
      if (!stale) setPathMatches({ prefix, list })
    })
    return () => {
      stale = true
    }
  }, [mentionKind, mentionQuery])
  const [atBottom, setAtBottom] = useState(true)
  // Read by scroll handlers and observers between renders.
  const atBottomRef = useRef(true)
  atBottomRef.current = atBottom
  /** Until when a scroll counts as asked for (see onScroll). */
  const intentUntilRef = useRef(0)
  /** Until when the wheel or a key is taking the view up. */
  const goingUpUntilRef = useRef(0)
  /** Within 80 px of the end: the ↓ button has nothing to offer there, unless the agent is writing. */
  const [nearEnd, setNearEnd] = useState(true)
  const markIntent = useCallback((ms = 500): void => {
    intentUntilRef.current = Math.max(intentUntilRef.current, performance.now() + ms)
  }, [])
  // Whether this worktree chat has anything unkept (uncommitted edits, or
  // commits past its base) — drives the Keep / Throw away buttons at the top of
  // the transcript. Re-checked when a turn ends; a clean chat shows nothing,
  // there's no decision to make.
  const [wtChanges, setWtChanges] = useState(false)
  // In a folder of repos: the ones this chat changed, so Keep can say where
  // its work will land rather than "the project", which is several places.
  const [wtRepos, setWtRepos] = useState<string[]>([])
  const isWorktreeChat = inWorktree(cwd)
  useEffect(() => {
    if (!isWorktreeChat) return
    const projectPath = worktreeProject(cwd)
    let alive = true
    const check = (): void => {
      window.cove
        .worktreeStatus(projectPath, cwd)
        .then((st) => {
          if (!alive) return
          setWtChanges(st.dirty || st.ahead > 0)
          setWtRepos(st.repos ?? [])
        })
        .catch(() => {})
    }
    check()
    const onIdle = (e: Event): void => {
      if ((e as CustomEvent<{ workspaceId: string }>).detail?.workspaceId === workspaceId) check()
    }
    window.addEventListener('cove:workspace-idle', onIdle)
    return () => {
      alive = false
      window.removeEventListener('cove:workspace-idle', onIdle)
    }
  }, [isWorktreeChat, cwd, workspaceId])
  // The full placeholder lists the affordances, which wraps and clips in a
  // narrow chat column; below this width only the short form fits on one line.
  const [narrowComposer, setNarrowComposer] = useState(false)
  // Too narrow even for a short sentence beside the icons (an app's chat in a small window).
  const [tinyComposer, setTinyComposer] = useState(false)
  const [pendingImages, setPendingImages] = useState<PendingImage[]>([])
  /**
   * Screenshots taken since you last looked, offered above the composer of the
   * chat on screen. The list is the window's (see state.ts shots), so a shot
   * taken in one chat is still offered in the one you switch to; several stack
   * into one suggestion, and they go stale after a few minutes.
   */
  const allShots = useStore((s) => s.shots)
  const dropShots = useStore((s) => s.dropShots)

  // Non-image files dropped on the chat — shown as chips, sent as paths.
  const [pendingFiles, setPendingFiles] = useState<{ path: string; name: string }[]>([])
  // "Send when it's done": messages the user chose (by holding Send) to hold
  // until the running turn finishes, rather than interject mid-task. Flushed by
  // the generating→false effect below. A ref mirror so that effect reads the
  // live list without listing it as a dependency (which would re-run the flush).
  type QueuedMsg = {
    id: string
    text: string
    images: PendingImage[]
    files: { path: string; name: string }[]
    reply: { role: 'user' | 'assistant'; text: string } | null
    /** Between the last stop known then and the next one: it does not end a stop that comes after it. */
    held: number
  }
  const [queued, setQueued] = useState<QueuedMsg[]>([])
  /**
   * The step the agent is in right now: the last tool it called that has not
   * answered. A long one (a deploy, a wait loop) used to leave only "Working
   * 292s" on screen while your messages piled up unread, with nothing saying
   * it was stuck in a step or that they would wait for it.
   */
  const [step, setStep] = useState<{
    id: string
    name: string
    detail: string
    since: number
    /** When the first call of its turn began: a message sent since then waits for all of them. */
    from: number
  } | null>(null)
  /** The turn's calls without a result, in order: Claude runs them one by one, so the first is `step`. */
  const openStepsRef = useRef(new Map<string, { name: string; detail: string }>())
  const stepRef = useRef(step)
  stepRef.current = step
  /** Foreground shell commands running now, by tool call: one can be moved to the background (answerNow). */
  const shellCallsRef = useRef(new Map<string, { command: string; description?: string; startedAt: number; taskId?: string }>())
  /** The current step, when it has used no CPU for ten minutes (stuck-step.ts). */
  const [stuck, setStuck] = useState<{ since: number; command: string; idleMins: number } | null>(
    null
  )
  // The confirm menu shown when you hold Send (or right-click it) while the
  // agent is working: "send now" vs "send when it finishes".
  const [sendMenu, setSendMenu] = useState(false)
  const queuedRef = useRef<QueuedMsg[]>([])
  useEffect(() => {
    queuedRef.current = queued
  }, [queued])
  // Long-press bookkeeping for the Send button.
  const longPressRef = useRef<{ timer: number | null; fired: boolean }>({
    timer: null,
    fired: false
  })
  // Commands the agent left running in the background. Claude mentions them in
  // prose and then moves on, so without this the only sign a deploy/build/server
  // is still going is a sentence that scrolls away.
  /** Which menu is open: 'agent', 'model', 'settings', 'worktrees', 'server', or `bg-<id>`. */
  const [controlMenu, setControlMenu] = useState<string | null>(null)
  // In a narrow column the settings fold into one line; this opens them as a list.
  const [controlsOpen, setControlsOpen] = useState(false)
  // Folding away takes a moment: the rows stay drawn while they close, and are
  // only taken out once they have (see .easy-controls.folding).
  const [controlsFolding, setControlsFolding] = useState(false)
  const foldTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => void (foldTimerRef.current && clearTimeout(foldTimerRef.current)), [])
  const toggleControls = (): void => {
    setControlMenu(null)
    if (foldTimerRef.current) clearTimeout(foldTimerRef.current)
    foldTimerRef.current = null
    // Pressed again mid-fold: open straight back up.
    if (!controlsOpen || controlsFolding) {
      setControlsFolding(false)
      setControlsOpen(true)
      return
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setControlsOpen(false)
      return
    }
    setControlsFolding(true)
    foldTimerRef.current = setTimeout(() => {
      foldTimerRef.current = null
      setControlsFolding(false)
      setControlsOpen(false)
    }, FOLD_OUT_MS)
  }
  const [olderOpen, setOlderOpen] = useState(false)
  // Apple's models in the model menu (shared/apple-chat.ts): asked again each time the menu opens,
  // so a Mac that just turned Apple Intelligence on, or ran out of PCC allowance, says so.
  const [appleRows, setAppleRows] = useState<AppleModelRow[] | null>(null)
  // Fold the older models back away each time the menu opens.
  useEffect(() => {
    if (controlMenu !== 'model') setOlderOpen(false)
  }, [controlMenu])
  // Dismiss an open control menu (model / mode / a background-task pill) when you
  // click anywhere outside it — the expected way out of a popover. Clicks on a
  // trigger button or inside a menu are left alone (they handle themselves).
  useEffect(() => {
    if (!controlMenu) return
    const onDown = (e: MouseEvent): void => {
      const t = e.target as HTMLElement | null
      if (t && (t.closest('.easy-control-btn') || t.closest('.easy-control-menu'))) return
      setControlMenu(null)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [controlMenu])
  const [bgTasks, setBgTasks] = useState<BackgroundTask[]>([])
  const bgTasksRef = useRef<BackgroundTask[]>([])
  /** This process has shown that its shell/Monitor tasks carry our tool_use id (task_started). */
  const bgIdsKnownRef = useRef(false)
  /** The last live list the CLI sent, to re-check pills against as the clock moves. */
  const liveTasksRef = useRef<LiveTask[] | null>(null)
  // Sub-agents (the Task tool) currently running. They live inside the same
  // claude process — we can't see their internal steps, but we can show that one
  // is working: a pill appears when Task starts and clears when its result lands.
  // `background`: launched with run_in_background — its tool result only says
  // "launched", so it runs on until its task_notification; `taskId` is the CLI's
  // id for it (task_started), for reconciling against background_tasks_changed.
  /** Each sub-agent's recent steps, by the tool call that started it (subagent-activity.ts). */
  const subActivityRef = useRef<SubActivity>(new Map())
  const [runningAgents, setRunningAgents] = useState<
    {
      toolUseId: string
      label: string
      startedAt: number
      background?: boolean
      taskId?: string
    }[]
  >([])
  /** Sub-agents still working after their turn handed control back. */
  const bgAgents = runningAgents.filter((a) => a.background).length
  /** Changes when the set of background work does, not on every output line. */
  const bgWhat = [
    ...bgTasks.map((t) => t.toolUseId),
    ...runningAgents.filter((a) => a.background).map((a) => a.toolUseId)
  ].join(',')
  // The in-chat /loop runs on main (main/loops.ts), so the phone sees it too
  // and it outlives this view. This only mirrors it for the bar.
  const [loop, setLoop] = useState<ChatLoop | null>(null)
  useEffect(() => {
    let alive = true
    void window.cove.loopGet(chatId).then((l) => alive && setLoop(l))
    const off = window.cove.onLoopsChanged((c) => {
      if (c.chatId === chatId) setLoop(c.loop)
    })
    return () => {
      alive = false
      off()
    }
  }, [chatId])
  const stopLoop = useCallback((): void => {
    void window.cove.loopStop(chatId)
  }, [chatId])
  // Tail each job's output while one of their pills is open, so you watch it
  // happen rather than waiting for the agent to check on it.
  const bgOpen = controlMenu?.startsWith('bg-') ?? false
  /**
   * A clock for the "53s" in an open job's menu. Read from state rather than
   * called during render: Date.now() in the middle of rendering is impure, and
   * it also meant the age froze at whatever it was when the menu opened.
   */
  const [now, setNow] = useState(() => Date.now())
  // The clock used to run only while a menu was open, so every pill's age froze at
  // the moment the chat mounted and read "1s" for as long as it lived. It now
  // also ticks (slowly: minutes are all the label shows) while any pill is up,
  // and re-checks the pills against the CLI's last live list, so a task that
  // never got an id is dropped once its grace period is over.
  const hasBg = bgTasks.length > 0
  useEffect(() => {
    if (!bgOpen && !hasBg) return
    setNow(Date.now())
    const t = window.setInterval(
      () => {
        const n = Date.now()
        setNow(n)
        const live = liveTasksRef.current
        if (live) setBgTasks((prev) => reconcileTasks(prev, live, n, bgIdsKnownRef.current))
      },
      bgOpen ? 1000 : 10_000
    )
    return () => window.clearInterval(t)
  }, [bgOpen, hasBg])
  // Retire known-duration jobs (a `sleep N` timer) once they're done — otherwise
  // manual tasks, which have no shell to report completion, pile up forever. Runs
  // whether or not the strip's menu is open, so the pills clear on their own.
  const hasExpiring = bgTasks.some((t) => t.expiresAt)
  useEffect(() => {
    if (!hasExpiring) return
    const t = window.setInterval(() => {
      const n = Date.now()
      setBgTasks((prev) => {
        const next = prev.filter((x) => !(x.expiresAt && x.expiresAt <= n))
        return next.length === prev.length ? prev : next
      })
    }, 1000)
    return () => window.clearInterval(t)
  }, [hasExpiring])
  // Tail each backgrounded task's output file: keep its live output fresh AND
  // retire it once the file shows it finished ("[exited with code N]", or a
  // completed/failed/killed status). Runs whenever there's a file to watch — not
  // only while the strip's menu is open — so a job that ends clears its own pill
  // instead of sitting on "running" forever.
  const hasOutfile = bgTasks.some((t) => t.outputPath)
  useEffect(() => {
    if (!bgOpen && !hasOutfile) return
    let alive = true
    const tick = async (): Promise<void> => {
      const paths = bgTasksRef.current.filter((t) => t.outputPath)
      for (const t of paths) {
        const text = await window.cove.bgTail?.(t.outputPath!, 8000)
        if (!alive || typeof text !== 'string') continue
        if (BG_DONE_RE.test(text)) {
          setBgTasks((prev) => prev.filter((p) => p.toolUseId !== t.toolUseId))
          continue
        }
        setBgTasks((prev) =>
          prev.map((p) =>
            p.toolUseId === t.toolUseId ? { ...p, output: text.trim(), outputAt: Date.now() } : p
          )
        )
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), 1500)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [bgOpen, hasOutfile])
  // Context consumed by the last turn (input + cache tokens) — a quiet running
  // gauge of how full the conversation is.
  const [ctxTokens, setCtxTokens] = useState<number | null>(null)
  // Ticks up live while a turn runs (new tokens so far, see lib/token-usage) so the
  // "Working" indicator reads like a real progress readout, not a blank spinner.
  // Cleared once the turn's `result` lands and its total is folded into the
  // matching reply's own `tokens` field.
  const [liveTokens, setLiveTokens] = useState<number | null>(null)
  // Eases toward liveTokens instead of jumping — the estimate updates several
  // times a second while a reply streams, and each jump read as choppy.
  const animatedLiveTokens = useAnimatedNumber(liveTokens)
  // This turn's own SETTLED requests, by message id — a tool-heavy turn makes
  // several (one per round-trip), and the API only reports a message's real
  // usage once, when it completes, so this only ever gains an entry at that
  // point (never updated again for the same id). Summed, it's this turn's
  // running total so far — the same number the per-turn badge settles on once
  // `result` lands. The one still streaming isn't in here yet; see flushStream
  // for how its own live estimate gets added on top.
  const turnUsageRef = useRef<Map<string, number>>(new Map())
  useEffect(() => {
    if (generating) {
      setLiveTokens(null)
      turnUsageRef.current.clear()
    }
  }, [generating])
  // tool_use id of a BashOutput poll → the shell it's asking about, so its result
  // can retire the right task.
  const pollTargets = useRef(new Map<string, string>())
  const [dragOver, setDragOver] = useState(false)
  // An agent card from the list is in hand (lit only on the Conductor's Main): 'ready' anywhere
  // in the window, 'over' while it is above this chat, where a drop puts its chip in the box.
  const [agentDrag, setAgentDrag] = useState<{ chip: AgentChip | null; over: boolean } | null>(null)
  const conductorMainRef = useRef(conductorMain)
  conductorMainRef.current = conductorMain
  // A thumbnail was clicked — show it full-size in a dismissible overlay. The lock
  // hides the native browser view while it's open (a WebContentsView isn't part of
  // the DOM, so it would otherwise draw straight over the HTML lightbox).
  // The agent is coming back up after Stop. The text box stays usable through
  // it: disabled, it dropped the cursor of someone already typing their next
  // message, and did not give it back.
  const [restarting, setRestarting] = useState(false)
  const restartingRef = useRef(false)
  const [lightbox, setShown] = useState<Shown | null>(null)
  // `origin` is the file a picture came from, when the agent named one: what
  // Download saves, rather than the preview on screen.
  const setLightbox = useCallback(
    (src: string | null, origin?: string, key?: string) =>
      setShown(src === null ? null : { src, origin, key }),
    []
  )
  useOverlayLock(lightbox !== null)
  // Every picture in the conversation, for its Images view. Worked out when a
  // message is added or a turn ends, not on every word of a streaming reply.
  const [imagesOpen, setImagesOpen] = useState(false)
  // The corner's ⋯ menu (pictures, Keep / Throw away, New chat).
  const [moreOpen, setMoreOpen] = useState(false)
  // The project's toolbar keeps a place for the chat's own buttons
  // (WorkspaceView); a chat shown without one (Chats, the Computer) has none.
  const [toolbarSlot, setToolbarSlot] = useState<HTMLElement | null>(null)
  useEffect(() => {
    setToolbarSlot(
      document.querySelector<HTMLElement>(`[data-chat-slot="${CSS.escape(chatId)}"]`) ??
        document.querySelector<HTMLElement>(`[data-chat-slot="${CSS.escape(workspaceId)}"]`)
    )
  }, [workspaceId, chatId, visible, slotKey])
  const openImages = (): void => {
    setControlMenu(null)
    setImagesOpen(true)
  }
  const itemsForImages = useRef(items)
  itemsForImages.current = items
  const imageRefs = useMemo(
    () => chatImageRefs(itemsForImages.current),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items.length, generating, imagesOpen]
  )
  // Esc closing the picture (and only the picture, before the composer's Esc
  // stops the agent) is the Lightbox's own: see ChatImages.tsx.
  // A pending permission/guardrail ask belonging to THIS chat — rendered
  // inline, prominently, right above the composer (see the return below).
  const guardrailAsks = useStore((s) => s.guardrailAsks)
  const resolveGuardrailAsk = useStore((s) => s.resolveGuardrailAsk)
  const answerKeyUse = useStore((s) => s.answerKeyUse)
  // A key box can stay open for hours: it has its own place, so a permission asked meanwhile still shows.
  const myGuardrailAsk = guardrailAsks.find((a) => a.sessionId === chatId && a.kind !== 'key')
  const myKeyAsks = guardrailAsks.filter((a) => a.sessionId === chatId && a.kind === 'key')
  // An agent of a Conductor: its requests are answered in the Conductor's one card (DecisionCard.tsx), and
  // this chat only points there. What has to be done in this chat (a key box, a hand-off) stays here.
  const decision = useAgentDecision(workspaceId, chatId, visible && !conductorMain)
  // The Conductor's own chat: all of its requests stand in that card with the agents', these two included.
  const inCard = useInCard(
    [...(myGuardrailAsk ? [myGuardrailAsk] : []), ...myKeyAsks]
      .filter((a) => conductorMain || (decision.agent && a.kind !== 'handoff' && a.kind !== 'key'))
      .map((a) => a.requestId),
    decision.listed
  )
  const guardHere = myGuardrailAsk && !inCard(myGuardrailAsk.requestId) ? myGuardrailAsk : undefined
  const pointsAt =
    !conductorMain &&
    decision.mine &&
    !/__ask_for_key$/.test(decision.mine.approval?.toolName ?? '') &&
    myGuardrailAsk?.kind !== 'handoff'
      ? decision.mine
      : undefined
  const decisionPlace = useMemo(
    () =>
      conductorMain
        ? { in: 'main' as const, workspaceId }
        : decision.agent
          ? { in: 'agent' as const, workspaceId }
          : null,
    [conductorMain, decision.agent, workspaceId]
  )
  const decisionsOpen = useDecisionStore((s) => conductorMain && !!s.of[workspaceId]?.walk.round.length)
  // One is on screen to be read and answered, there or here: the clean-up card gives up its room meanwhile. It stays
  // mounted, so what was ticked in it stays, and comes back once that is answered, put off or folded.
  const decisionUp =
    useDecisionStore((s) => conductorMain && s.of[workspaceId]?.walk.mode === 'card') ||
    !!guardHere ||
    (myKeyAsks.length > 0 && !inCard(myKeyAsks[0].requestId))
  const approvalWaits = !!myGuardrailAsk || (myKeyAsks.length > 0 && isKeyBoxStep(step?.name))
  // "Save this login?" after the person signed in by hand in this chat's browser (main/logins.ts).
  const [loginOffer, setLoginOffer] = useState<LoginOffer | null>(null)
  useEffect(() => {
    const off1 = window.cove.onLoginOffer?.((o) => {
      if (o.chatId === chatId) setLoginOffer(o)
    })
    const off2 = window.cove.onLoginOfferGone?.((id) =>
      setLoginOffer((cur) => (cur?.offerId === id ? null : cur))
    )
    return () => {
      off1?.()
      off2?.()
    }
  }, [chatId])
  // Same reason as the lightbox: the native browser view paints above all
  // HTML, so a card under it would be hidden. But the lock freezes the page
  // into a still picture, and the card normally sits in the chat column BESIDE
  // the browser — locking always froze the browser for as long as the agent
  // waited, including when what it waited for was you, in that browser
  // ("The agent needs you": a login, a captcha). Lock only when the card is
  // actually under a browser pane.
  const guardRef = useRef<HTMLDivElement>(null)
  const keyRef = useRef<HTMLDivElement>(null)
  // Its keys, the same as the Conductor's strip (⌘↩ Allow, ⌘⌫ Deny, Esc on the card), while this
  // chat has the keyboard.
  const guardId =
    myGuardrailAsk && myGuardrailAsk.kind !== 'handoff' &&
    myGuardrailAsk.kind !== 'browser' &&
    myGuardrailAsk.kind !== 'login'
      ? myGuardrailAsk.requestId
      : null
  const guardKeys = focused && visible && !!guardId && !inCard(guardId)
  // It comes up where something else stood (the clean-up card makes room for it): a press meant for that answers
  // nothing. A key's own card waits by itself (KeyUseCard).
  const guardPause = usePressPause(visible && guardHere ? guardHere.requestId : null)
  usePermissionKeys({
    active: guardKeys,
    requestId: guardId,
    box: guardRef,
    act: (a) => {
      if (!guardId || !guardPause.ready()) return
      if (a === 'approve') resolveGuardrailAsk(guardId, true, false)
      else if (a === 'deny') resolveGuardrailAsk(guardId, false, false)
    }
  })
  const [guardCovered, setGuardCovered] = useState(false)
  useLayoutEffect(() => {
    if ((!myGuardrailAsk && !myKeyAsks.length) || !visible) return
    const measure = (): void => {
      const card = (guardRef.current ?? keyRef.current)?.getBoundingClientRect()
      if (!card) return setGuardCovered(false)
      const under = [...document.querySelectorAll('[data-pane-id], [data-native-pane]')].some((el) => {
        const r = el.getBoundingClientRect()
        if (!r.width || !r.height) return false
        return !(
          r.right <= card.left ||
          r.left >= card.right ||
          r.bottom <= card.top ||
          r.top >= card.bottom
        )
      })
      setGuardCovered(under)
    }
    measure()
    window.addEventListener('resize', measure)
    // A pane let go of somewhere else, and windows of a split that glide.
    window.addEventListener('pointerup', measure)
    window.addEventListener('cove:layout-moved', measure)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('pointerup', measure)
      window.removeEventListener('cove:layout-moved', measure)
    }
  }, [myGuardrailAsk, myKeyAsks.length, visible])
  useOverlayLock((!!myGuardrailAsk || myKeyAsks.length > 0) && visible && guardCovered)
  // WhatsApp-style quote-reply: the message the next send will reply to.
  const [replyTarget, setReplyTarget] = useState<{
    role: 'user' | 'assistant'
    text: string
  } | null>(null)
  // Accumulated horizontal wheel delta for the in-progress swipe-to-reply gesture.
  const swipeRef = useRef<{ dx: number; fired: boolean; el: HTMLElement } | null>(null)
  const swipeTimer = useRef<number | null>(null)
  const agentIdRef = useRef<string | null>(null)
  // Once a step has run ten minutes, ask main every minute whether anything it
  // started is still doing work. Nothing to ask before then: a step that short
  // cannot be stuck by this measure.
  const stepSince = step?.since ?? null
  useEffect(() => {
    if (stepSince === null) return
    let alive = true
    // How often to look; main decides what counts as stuck. A test shortens it.
    const every = Number(localStorage.getItem('cove.e2e.stuckPollMs')) || 60_000
    const look = (): void => {
      const id = agentIdRef.current
      if (!id || (every >= 60_000 && Date.now() - stepSince < 9 * 60_000)) return
      void window.cove.agentStepStuck?.(id, stepSince).then((r) => {
        if (!alive) return
        setStuck(
          r
            ? {
                since: stepSince,
                command: r.command,
                idleMins: Math.round((Date.now() - r.idleSince) / 60_000)
              }
            : null
        )
      })
    }
    const t = setInterval(look, every)
    look()
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [stepSince])
  // The last human-readable line the CLI wrote to stderr this turn — Claude's
  // real diagnostic (org access disabled, invalid key…). We show it verbatim
  // when a turn errors, instead of the generic "ended the turn" note. Reset each
  // time a turn starts so a stale reason from a prior failure isn't reused.
  const lastStderrRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const chatRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const streamingIdRef = useRef<string | null>(null)
  // The streamed reply's text, accumulated as deltas arrive — so the done
  // notification can quote the last message. (React state lags a render, so a ref
  // is the reliable source at the finalize point.)
  const streamTextRef = useRef('')
  // Conductor routing calls still waiting for their result (so other tools' results skip the scan).
  const routingPendingRef = useRef(new Set<string>())
  // Coalesce streamed deltas into ONE transcript update per animation frame.
  // Each token used to fire its own setItems — dozens of full re-renders/sec on a
  // long transcript. We buffer deltas and flush on rAF, so re-renders track the
  // display refresh, not the token rate. The finalize path sets the message's
  // full text from streamTextRef, so a not-yet-flushed tail is never lost.
  const pendingTextRef = useRef(false)
  const pendingThinkRef = useRef('')
  const flushRafRef = useRef<number | null>(null)
  // A chat that isn't on screen still streams: it stays mounted so its agent
  // keeps running (see WorkspaceView's mountedChats). Flushing it every frame
  // like the one you're looking at meant each background session re-rendered
  // its whole chat 60 times a second — on the same thread as your typing, so
  // a few busy sessions made the composer lag. Off screen, once a second is
  // plenty; coming back on screen lands whatever is pending at once.
  const flushTimerRef = useRef<number | null>(null)
  const visibleRef = useRef(visible)
  useLayoutEffect(() => {
    visibleRef.current = visible
  }, [visible])
  const lastFlushRef = useRef(0)
  const flushStream = useCallback(() => {
    lastFlushRef.current = performance.now()
    flushRafRef.current = null
    if (flushTimerRef.current !== null) {
      clearTimeout(flushTimerRef.current)
      flushTimerRef.current = null
    }
    const textDirty = pendingTextRef.current
    const addThink = pendingThinkRef.current
    pendingTextRef.current = false
    pendingThinkRef.current = ''
    if (!textDirty && !addThink) return
    if (textDirty) {
      // The API only reports real usage once, when a message completes — there
      // is no per-token count to read meanwhile. Estimate the in-progress
      // message's own cost from how much it's written so far (~4 chars/token),
      // on top of this turn's already-settled messages. (Not its context size:
      // that is the conversation re-read from cache, which the figure leaves
      // out.) Rough, but it climbs with the reply
      // instead of sitting frozen for however long the message takes, and
      // gets corrected to the exact number the moment real usage lands.
      let committed = 0
      for (const v of turnUsageRef.current.values()) committed += v
      const estimate = Math.round(streamTextRef.current.length / 4)
      setLiveTokens(committed + estimate)
    }
    const sid = streamingIdRef.current
    const tid = thinkingIdRef.current
    const fullText = streamTextRef.current
    setItems((prev) =>
      prev.map((it) => {
        if (textDirty && it.kind === 'msg' && it.msg.id === sid) {
          return { ...it, msg: { ...it.msg, text: fullText } }
        }
        if (addThink && it.kind === 'thinking' && it.id === tid) {
          return { ...it, text: it.text + addThink }
        }
        return it
      })
    )
  }, [])
  /**
   * How often a streaming reply is put on screen. A frame per token was a full
   * render of this component — hundreds of hooks, a 7,800-row transcript, an
   * autoscroll measurement — thirty to sixty times a second per streaming
   * chat: profiled 2026-10-21 at 41% of a core for one chat at 30 tokens/s,
   * and the window at 150% with three. Twelve updates a second reads as the
   * same smooth stream (the words animate in anyway) at a fraction of the cost.
   */
  const FLUSH_EVERY_MS = 80
  const scheduleFlush = useCallback(() => {
    if (flushRafRef.current !== null || flushTimerRef.current !== null) return
    if (!visibleRef.current) {
      flushTimerRef.current = window.setTimeout(flushStream, 1000)
      return
    }
    const wait = FLUSH_EVERY_MS - (performance.now() - lastFlushRef.current)
    if (wait > 4) {
      flushTimerRef.current = window.setTimeout(() => {
        flushTimerRef.current = null
        flushRafRef.current = requestAnimationFrame(flushStream)
      }, wait)
      return
    }
    flushRafRef.current = requestAnimationFrame(flushStream)
  }, [flushStream])
  // Flush synchronously NOW (used at block boundaries, before streamTextRef /
  // streamingIdRef are reset for the next block — a buffered tail must land on the
  // block that produced it, not the next one).
  const drainStream = useCallback(() => {
    if (flushRafRef.current !== null) {
      cancelAnimationFrame(flushRafRef.current)
      flushRafRef.current = null
    }
    flushStream()
  }, [flushStream])
  useEffect(
    () => () => {
      if (flushRafRef.current !== null) cancelAnimationFrame(flushRafRef.current)
      if (flushTimerRef.current !== null) clearTimeout(flushTimerRef.current)
    },
    []
  )
  // Switched to: don't make the reader wait out the background interval.
  useEffect(() => {
    if (visible && flushTimerRef.current !== null) drainStream()
  }, [visible, drainStream])
  // Whether a turn is in flight, tracked as a ref so it's correct SYNCHRONOUSLY.
  // The `generating` state lags a render behind, so firing several messages in
  // quick succession made each one read `generating` as still false — so they
  // were treated as brand-new turns instead of interjections, clobbering the
  // in-flight payload and losing messages. The ref is set the instant a send
  // commits and cleared when the turn ends.
  const turnInFlightRef = useRef(false)
  // Whether this turn produced any assistant text/tool activity, so a `result`
  // that yielded nothing visible can be flagged instead of vanishing.
  const streamedThisTurnRef = useRef(false)
  /**
   * The exact payload of the turn in flight, so a turn that produces literally
   * nothing can be sent again once. Long conversations resumed from disk fail
   * their first request now and then — the CLI compacts and the same message
   * works immediately after, which is what the user was doing by hand ("first
   * message after opening is always broken").
   */
  const inFlightSendRef = useRef<{
    text: string
    images: { mediaType: string; data: string }[]
    /** The quote this message answers, so a retry or a wake still carries it. */
    replyTo?: { role: 'user' | 'assistant'; text: string }
  } | null>(null)
  /** Every message the running turn was given, for a switch of agent in the middle of it. */
  const turnSendsRef = useRef<TurnSend[]>([])
  /** What a switch of agent cut off and may be sent again: once, by the person (pickByHand). */
  const [switchOffer, setSwitchOffer] = useState<ReturnType<typeof sendAgainOf>>(null)
  const retriedEmptyTurnRef = useRef(false)
  /** A manual /compact's turn is running: its result ends it, no retry, no note. */
  const compactTurnRef = useRef(false)
  /**
   * The process's `duration_api_ms` at its last result. The CLI keeps it as a
   * running total, so a result that leaves it unchanged is a turn that never
   * reached the model: a queued notice (a background task stopped while the
   * chat slept) that the CLI handled ahead of the message that woke it.
   */
  const apiMsRef = useRef(0)
  // Keep the synchronous turn-in-flight ref in step with the real state: a turn
  // ending (result), being stopped, or crashing all flip `generating` to false,
  // and this clears the ref so the next message is a fresh turn, not a phantom
  // interjection. The submit path still sets it true synchronously for rapid fire.
  useEffect(() => {
    turnInFlightRef.current = generating
    // A turn that starts takes the offer with it, whoever began it: it knows the conversation.
    if (generating) setSwitchOffer(null)
    else turnSendsRef.current = []
  }, [generating])
  /** We stopped it on purpose — the turn's error result isn't news. */
  const interruptedRef = useRef(false)
  /** The run this window interrupted last: nothing it still says is a failure (fromCutRun). */
  const cutIdRef = useRef<string | null>(null)
  /**
   * The place of the last stop in this chat, from any device (main/stop-place.ts). Main drops a carry-on that a stop is
   * newer than; here it only spares the restart one, so the chat does not look at work for it.
   */
  const stopPlaceRef = useRef(0)
  /** An interrupt that carries a message is ending: the chat still counts as working. */
  const takingOverRef = useRef(false)
  const thinkingIdRef = useRef<string | null>(null)
  // Session to resume so context survives restarts; updated once claude reports it.
  const resumeIdRef = useRef<string | null>(initialSessionId ?? null)
  // Messages sent while no process exists (a chat's first message, or anything
  // arriving while reaped); flushed the moment the session is up.
  const pendingSendsRef = useRef<
    {
      text: string
      images: { mediaType: string; data: string }[]
      replyTo?: { role: 'user' | 'assistant'; text: string }
      silent?: boolean
      /** Its id in this chat. */
      msgId?: string
      /** See agentSend: the place of the work a carry-on carries, or the stop known when a message was put aside. */
      place?: number
      held?: number
      /** It is the stop itself: the one it makes does not take it back. */
      stops?: boolean
    }[]
  >([])
  /** A Stop takes back what waits here for the next run, and the chat says which words were not read. */
  const takeBackWaiting = useCallback((before = Infinity): boolean => {
    const waits = pendingSendsRef.current
    // Written after that stop, or the stop itself: that goes in.
    pendingSendsRef.current = waits.filter((m) => !m.silent && (m.stops || (m.held ?? 0) > before))
    const theirs = waits.filter((m) => !pendingSendsRef.current.includes(m) && (!m.silent || m.place === Infinity) && m.text !== CARRY_ON_NUDGE)
    for (const m of pendingSendsRef.current) m.stops = false
    if (theirs.length)
      setItems((prev) => [
        ...prev,
        {
          kind: 'msg',
          msg: {
            id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            at: Date.now(),
            role: 'assistant',
            text: notReadLine(theirs.map((m) => stripInterjection(m.text))),
            system: true
          }
        }
      ])
    return pendingSendsRef.current.length < waits.length
  }, [])
  /** Work goes on in the next run, unless the person stopped it since: `place` is the work's. */
  const carryOnNext = (m: { text: string; images: { mediaType: string; data: string }[]; replyTo?: { role: 'user' | 'assistant'; text: string } }, place?: number): void => {
    if (place !== undefined && stopPlaceRef.current > place) return
    pendingSendsRef.current.push({ text: m.text, images: m.images, replyTo: m.replyTo, silent: true, place })
    setGenerating(true)
    setThinking(true)
  }
  // True once a resume-based retry has already failed, so the next retry drops the
  // resume and starts fresh (a crashed session can leave a stale lock that keeps
  // failing to resume, which would otherwise loop the Retry button).
  const resumeRetriedRef = useRef(false)
  // Sessions restarted without being asked, lately (see autoRestartRef below).
  const autoRestartsRef = useRef<number[]>([])
  const autoRestartRef = useRef<(wasWorking: boolean) => boolean>(() => false)
  const retryRef = useRef<() => void>(() => undefined)
  // Naming happens once per chat, so a rename is never clobbered by a late
  // suggestion; the placeholder is the only title we'll overwrite.
  const aiTitledRef = useRef(false)
  const placeholderTitleRef = useRef<string | null>(null)
  // No per-chat reset needed here: WorkspaceView keys this component by chat id,
  // so switching conversations mounts a fresh one with these refs re-initialised
  // from the incoming chat's own session.
  const registerAgent = useStore((s) => s.registerAgent)
  const isActive = useStore((s) => onScreenWorkspace(s) === workspaceId)
  // Offered in the chat on screen only.
  const shots = isActive && visible ? allShots : NO_SHOTS
  // Model + agent-mode pickers under the composer. Changing either respawns the
  // agent (resuming the conversation) so the new --model / --permission-mode take
  // effect immediately without losing context.
  const model = useStore((s) => s.model)
  const incognito = useStore(
    (s) => s.chats[workspaceId]?.find((c) => c.id === chatId)?.incognito === 1
  )
  /**
   * THIS conversation's model. The picker used to write the one global value
   * that every chat read, so switching the model here switched it under every
   * other open session — same shape as the provider bug, same cure: the choice
   * belongs to the conversation, and the global is only the default for chats
   * that never chose. Null until loaded and null when never chosen; the ref is
   * what the agent-start callback reads, since it runs outside render.
   */
  const [chatModel, setChatModel] = useState<string | null>(null)
  const chatModelRef = useRef<string | null>(null)
  useEffect(() => {
    chatModelRef.current = chatModel
  }, [chatModel])
  const permissionMode = useStore((s) => s.permissionMode)
  const setPermissionMode = useStore((s) => s.setPermissionMode)
  // Which agent runs THIS chat — its own if it has ever run, else the default.
  // Per chat rather than global, because the session id a chat holds belongs to
  // one backend: switching globally would orphan every other open conversation.
  const ownApp = useUserApps((s) => s.apps.find((a) => a.chatId === chatId))
  const receivedApp = !!ownApp && 'origin' in ownApp && ownApp.origin === 'received'
  // Its agent is Claude and stays Claude: somebody else's app, or one whose limits hold nowhere else.
  const claudeOnly = receivedApp || (!!ownApp && !!CATALOG.find((c) => c.id === ownApp.catalogId)?.agent?.only)
  const storedProvider = useStore((s) => s.chatProvider(workspaceId, chatId))
  const provider = claudeOnly ? 'claude' : storedProvider
  const effectiveModel = startModel(provider, undefined, chatModel ?? undefined, model) ?? ''
  const setChatProvider = useStore((s) => s.setChatProvider)
  useEffect(() => {
    if (claudeOnly && storedProvider !== 'claude')
      void setChatProvider(workspaceId, chatId, 'claude', false)
  }, [claudeOnly, storedProvider, workspaceId, chatId, setChatProvider])
  // Read again whenever the agent changes: a switch moves the pick with it (main
  // keeps each agent's own and restores it), whoever made it — the picker here,
  // the phone, or a limit that carried the chat on.
  useEffect(() => {
    let alive = true
    void window.cove.chatGetModel?.(chatId).then((m) => {
      if (alive) setChatModel(m)
    })
    return () => {
      alive = false
    }
  }, [chatId, provider])
  /** What to call the agent in this chat's copy — "Claude", "Codex". */
  // A chat on Apple's model (shared/apple-chat.ts) is spoken of as that model, not the agent CLI.
  const appleChat = appleKindOf(effectiveModel)
  const agentName = appleChat ? APPLE_LABEL[appleChat] : PROVIDER_LABEL[provider]
  /** The model the running session reports (from the agent's init event). */
  const [activeModel, setActiveModel] = useState<string | null>(null)
  /** On Auto: what it picked for this chat and why; null before the first message. */
  const [autoPicked, setAutoPicked] = useState<AutoPick | null>(null)
  const onAuto = isAutoModel(effectiveModel)
  useEffect(() => {
    if (!onAuto) return setAutoPicked(null)
    let alive = true
    void window.cove.chatGetAutoPick?.(chatId).then((p) => alive && setAutoPicked(p))
    const off = window.cove.onChatAutoPick?.((p) => {
      if (p.chatId === chatId) setAutoPicked(p.pick)
    })
    return () => {
      alive = false
      off?.()
    }
  }, [chatId, onAuto])
  /** The context window the running session reports, when it says (Codex does). */
  const [reportedCtxWindow, setReportedCtxWindow] = useState<number | null>(null)
  /**
   * The models the running session says this account can use.
   *
   * Both agents report one, and asking beats hardcoding: the line-up moves, and
   * a baked-in list goes stale silently — the picker would keep offering a model
   * that no longer exists and quietly fall back to the default.
   */
  const [sessionModels, setSessionModels] = useState<
    { value: string; label: string; hint: string; older?: true }[] | null
  >(null)
  /** Antigravity's line-up, asked up front the same way: its session gives the
   * CLI 1.5 s to list them and it is often slower, which left Default alone. */
  const [agyList, setAgyList] = useState<
    { value: string; label: string; hint: string; older?: true }[] | null
  >(null)
  useEffect(() => {
    if (provider !== 'antigravity' || agyList) return
    let alive = true
    void window.cove.agyModels?.().then((list) => {
      if (alive && list?.length)
        setAgyList(list.map((m) => ({ value: m.id, label: m.label, hint: m.hint })))
    })
    return () => {
      alive = false
    }
  }, [provider, agyList])
  /** Claude's line-up asked of the CLI up front, so the picker is right before
   * the first message starts a session. */
  const [claudeModels, setClaudeModels] = useState<
    { value: string; label: string; hint: string; older?: true }[] | null
  >(null)
  useEffect(() => {
    let alive = true
    void window.cove.claudeModels?.().then((list) => {
      if (alive && list?.length)
        setClaudeModels(
          list.map((m) => ({ value: m.id, label: m.label, hint: m.hint, older: m.older }))
        )
    })
    return () => {
      alive = false
    }
    // Asked again with the menu: the CLI updates itself while the app runs (claude/models.ts).
  }, [controlMenu === 'model'])

  // Load files (@-mentions) and skills/commands (/-commands) once.
  useEffect(() => {
    // Directories come back too (trailing '/'), but you mention a file.
    window.cove.filesList(cwd).then((fs) => setFiles(fs.filter((f) => !f.endsWith('/'))))
    const loadSkills = (): void => {
      void window.cove.skillsList(cwd, provider).then((list) => {
        // Merge, never replace: this used to overwrite the pool with the project's
        // own skills, so a project with none — which is most of them — wiped the
        // built-ins straight back out and "/" offered nothing at all.
        setCommands((prev) => Array.from(new Set([...prev, ...list.map((s) => s.name)])).sort())
        setCommandDescs((prev) => {
          const next = { ...prev }
          for (const s of list) if (s.description) next[s.name] = s.description
          return next
        })
      })
    }
    loadSkills()
    // A skill added in the Skills panel is offered in "/" straight away.
    window.addEventListener('cove:skills-changed', loadSkills)
    return () => window.removeEventListener('cove:skills-changed', loadSkills)
    // Re-read when the chat moves agents: the two keep their skills in different
    // places, so the "/" menu would otherwise offer commands this agent can't run.
  }, [cwd, provider])

  // Restore the persisted transcript on mount, then save it (debounced) as it
  // changes — so the conversation is still here after Superagent is reopened.
  const hydratedRef = useRef(false)
  const transcriptWriter = useRef<TranscriptWriter<Item> | null>(null)
  const [persistenceError, setPersistenceError] = useState('')
  const applyMarksRef = useRef<() => void>(() => undefined)
  // The keys of what this window last read or saved: what the Mac holds beyond them was added
  // by someone else (see mergeTranscripts).
  const baseKeysRef = useRef<() => Set<string>>(() => new Set())
  const makeWriter = (saved: Item[], revision: number): TranscriptWriter<Item> => {
    // Worked out only when a merge needs it: every line main appends comes through here.
    let keys: Set<string> | null = null
    baseKeysRef.current = () => (keys ??= itemKeys(saved as unknown as Keyed[]))
    return new TranscriptWriter(
      saved,
      revision,
      (it) =>
        JSON.stringify(
          it.kind === 'msg' && it.msg.streaming
            ? { ...it, msg: { ...it.msg, streaming: false } }
            : it
        ),
      (patch) => window.cove.chatSavePatch(chatId, patch)
    )
  }
  // The last few items, drawn while the whole transcript loads (a long agent's is 6-60 MB and
  // several hundred ms away). Only drawn: `items`, what saves and what reports, stays empty
  // until the whole one lands, as before.
  const [tail, setTail] = useState<Item[] | null>(null)
  /** Once per chat: a message lost that way before this was fixed goes back where it was sent. */
  const restoreLost = async (saved: Item[]): Promise<void> => {
    const flag = `cove.lostSends:${chatId}`
    if (!saved.length || localStorage.getItem(flag)) return
    try {
      const sent = await window.cove.chatSentLog(chatId)
      for (const lost of lostSends(saved as unknown as Keyed[], sent)) {
        const { before, after } = await window.cove.chatLogAround(chatId, lost.seq)
        setItems(
          (prev) =>
            (putBack(prev as unknown as Keyed[], lost, before, after) as unknown as Item[] | null) ?? prev
        )
      }
      localStorage.setItem(flag, '1')
    } catch {
      // Looked for again the next time the chat opens.
    }
  }
  // Messages made before the saved conversation landed are stored at once: a reload, a switch or a
  // quit in those seconds must not lose them either. The load, or the next save, sees them by key.
  const earlySavedRef = useRef(new Set<string>())
  useEffect(() => {
    if (!chatId || hydratedRef.current) return
    const fresh = items.filter(
      (it) => it.kind === 'msg' && !it.msg.streaming && !earlySavedRef.current.has(it.msg.id)
    )
    if (!fresh.length) return
    for (const it of fresh) if (it.kind === 'msg') earlySavedRef.current.add(it.msg.id)
    window.cove.chatAppendEarly(chatId, fresh)
  }, [items, chatId])
  useEffect(() => {
    let alive = true
    // Saving stays blocked until this chat's own transcript has landed, so an
    // empty first render can never be written over real data.
    hydratedRef.current = false
    setTail(null)
    void window.cove
      .chatLoadTail?.(chatId)
      .then((json) => {
        if (!alive || hydratedRef.current || !json) return
        const last = JSON.parse(json) as Item[]
        if (Array.isArray(last) && last.length) setTail(last)
      })
      .catch(() => undefined)
    window.cove
      .chatLoadSnapshot(chatId)
      .then(({ json, revision }) => {
        if (!alive) return
        const saved = JSON.parse(json || '[]') as Item[]
        if (!Array.isArray(saved))
          throw new Error('Saved transcript is unreadable; original retained.')
        transcriptWriter.current = makeWriter(saved, revision)
        setTail(null)
        // What was sent while this loaded stays, after what was saved. Replacing it here wiped the
        // person's message from the chat and from what is saved (2026-12-22, shared/lost-sends.ts).
        setItems((prev) => withEarly(saved as unknown as Keyed[], prev as unknown as Keyed[]) as unknown as Item[])
        // This chat wanted its own checkout but git refused (no commits yet, or
        // an index it won't branch from). Say so once, inline — a small system
        // line beats an alert() the user has to dismiss.
        if (localStorage.getItem(`wtFallback:${chatId}`) === '1') {
          localStorage.removeItem(`wtFallback:${chatId}`)
          setItems((prev) => [
            ...prev,
            {
              kind: 'msg',
              msg: {
                id: `sys-${Date.now()}`,
                at: Date.now(),
                role: 'assistant',
                text: 'This project has no commits yet, so this chat works directly in the folder.',
                system: true
              }
            }
          ])
        }
        hydratedRef.current = true
        applyMarksRef.current()
        setPersistenceError('')
        void restoreLost(saved)
      })
      .catch((error) => {
        if (!alive) return
        setTail(null)
        setPersistenceError(`Could not load conversation: ${error.message}`)
      })
    return () => {
      alive = false
    }
  }, [chatId])

  /**
   * Put what the Mac now holds (the phone drove this conversation while the window sat on an
   * older copy) together with this window's copy, and make that the window's copy.
   */
  const adoptStored = useCallback(async (): Promise<void> => {
    // A line main appended: read only from the last saved item on (one item, not the 8,900 of a
    // long Conductor chat, 243 times in 3 minutes with 8 agents streaming); the whole copy when it does not join.
    const saved = (transcriptWriter.current?.saved() ?? []) as unknown as Keyed[]
    let stored: Item[] | null = null
    /** When the tail joined: what main added after what this window saved, nothing else can be new. */
    let added: Keyed[] | null = null
    let revision = 0
    if (saved.length && window.cove.chatLoadFrom) {
      const tail = await window.cove.chatLoadFrom(chatId, saved.length - 1)
      const items = JSON.parse(tail.json || '[]') as Keyed[]
      if (Array.isArray(items)) {
        stored = storedFromTail(saved, items, tail.from, tail.length) as unknown as Item[] | null
        revision = tail.revision
        if (stored) added = items.slice(1)
      }
    }
    if (!stored) {
      const snap = await window.cove.chatLoadSnapshot(chatId)
      stored = JSON.parse(snap.json || '[]') as Item[]
      revision = snap.revision
    }
    if (!Array.isArray(stored)) throw new Error('Saved transcript is unreadable')
    const base = added ? null : baseKeysRef.current()
    // Asked twice below, mostly for the same list.
    const merge = oncePer(
      (local: Item[]): Item[] =>
        (added || !base
          ? withAdded(added ?? [], local as unknown as Keyed[])
          : mergeTranscripts(
              stored as unknown as Keyed[],
              local as unknown as Keyed[],
              base
            )) as unknown as Item[]
    )
    // Items it already saved keep their identity, so the next save writes only what is new.
    const prev = (transcriptWriter.current?.saved() ?? []) as unknown as Keyed[]
    transcriptWriter.current = makeWriter(
      alignBaseline(prev, stored as unknown as Keyed[]) as unknown as Item[],
      revision
    )
    itemsRef.current = merge(itemsRef.current)
    // From the state itself, not itemsRef: a message sent a moment ago may not be drawn yet.
    setItems(merge)
  }, [chatId])

  /** Save; when the Mac changed under this copy, merge and save again, once. Throws if it cannot. */
  const saveNow = useCallback(async (): Promise<void> => {
    if (!chatId || !hydratedRef.current || !transcriptWriter.current) return
    try {
      await transcriptWriter.current.save(() => itemsRef.current)
    } catch (error) {
      if (!/changed in another window/.test(String((error as Error).message))) throw error
      await adoptStored()
      await transcriptWriter.current.save(() => itemsRef.current)
    }
  }, [chatId, adoptStored])

  const saveTranscript = useCallback((): void => {
    void saveNow().then(
      () => setPersistenceError(''),
      (error: Error) => setPersistenceError(`Conversation not saved: ${error.message}`)
    )
  }, [saveNow])

  // Quitting: the words still waiting to be drawn (up to a second of them in a chat off screen) are
  // put in the list first, or the save would leave them out.
  useEffect(
    () =>
      window.cove.registerTranscriptFlusher(() => {
        flushSync(drainStream)
        return saveNow()
      }),
    [saveNow, drainStream]
  )

  /**
   * The phone can drive this chat while this window sits here with an older
   * copy in memory — and this component writes that copy back, so anything the
   * phone added vanished from the Mac the moment something saved. Main says
   * when the stored transcript grew under us; read it again.
   */
  useEffect(() => {
    return window.cove.onChatAppended?.(({ chatId: id }) => {
      if (id !== chatId || !hydratedRef.current || turnInFlightRef.current) return
      // Merged, not replaced: an edit made in the last moment, not yet saved, stays.
      void adoptStored().catch(() => {
        // Keep what is on screen; the next save reports it if the Mac is unreachable.
      })
    })
  }, [chatId, adoptStored])

  /**
   * A phone pinned a message of this chat, or edited its last one (companion/history-rpc.ts): the same
   * change here as Pin and Edit make. The Mac's copy has it already; without this the window would
   * save its own over it. One that comes while the chat loads waits for it.
   */
  const marksRef = useRef<ChatMark[]>([])
  const applyMarks = useCallback((): void => {
    const marks = marksRef.current.splice(0)
    if (!marks.length) return
    const mark = (all: Item[]): Item[] =>
      marks.reduce((list, m) => withMark(list as unknown as Keyed[], m), all as unknown as Keyed[]) as unknown as Item[]
    // The next save reads this, and it may come before the change is drawn.
    itemsRef.current = mark(itemsRef.current)
    setItems(mark)
  }, [])
  useEffect(() => {
    applyMarksRef.current = applyMarks
  }, [applyMarks])
  useEffect(() => {
    marksRef.current = []
    return window.cove.onChatMarked?.(({ chatId: id, ...mark }) => {
      if (id !== chatId) return
      marksRef.current.push(mark)
      if (hydratedRef.current) applyMarks()
    })
  }, [chatId, applyMarks])

  useEffect(() => {
    // Idle edits (sending, editing, clearing) settle quickly.
    if (!chatId || !hydratedRef.current || generating) return
    const t = setTimeout(saveTranscript, 600)
    return () => clearTimeout(t)
  }, [items, chatId, generating, saveTranscript])

  // A bounded checkpoint window during streaming, independent of history size.
  // Only changed items cross IPC; the worker acknowledges a durable commit.
  useEffect(() => {
    if (!chatId) return
    const iv = setInterval(saveTranscript, 1000)
    return () => {
      clearInterval(iv)
      saveTranscript()
    }
  }, [chatId, saveTranscript])
  useEffect(() => {
    if (!generating) saveTranscript()
  }, [generating, saveTranscript])

  // The sidebar's one-line "what it is at": when a turn ends, the first sentence or
  // two of the agent's last reply, kept by main so it shows for chats that are not
  // open and survives a restart. Free: no model call.
  const wasWorkingRef = useRef(false)
  useEffect(() => {
    const working = generating || thinking
    const ended = wasWorkingRef.current && !working
    wasWorkingRef.current = working
    if (!ended || !chatId) return
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it.kind === 'msg' && it.msg.role === 'assistant' && !it.msg.system && it.msg.text) {
        const line = saidDone(it.msg.text) ? '' : chatNow(it.msg.text)
        if (line)
          void window.cove.chatSetNow(chatId, line).then((changed) => {
            if (changed) window.dispatchEvent(new CustomEvent('cove:workspace-idle'))
          })
        return
      }
      if (it.kind === 'msg' && it.msg.role === 'user') return
    }
  }, [generating, thinking, items, chatId])

  // Paste a screenshot/image into the composer.
  const attachImage = (file: File): void => {
    const reader = new FileReader()
    reader.onload = (): void => {
      const url = reader.result as string
      const data = url.split(',')[1] ?? ''
      setPendingImages((prev) => [...prev, { mediaType: file.type, data, url }])
    }
    reader.readAsDataURL(file)
  }

  const attachShots = (which: typeof shots, thenDelete = false): void => {
    setPendingImages((prev) => [
      ...prev,
      ...which.map((s) => ({ mediaType: s.mediaType, data: s.data, url: s.url }))
    ])
    dropShots(which.map((s) => s.name))
    // The picture is held here now; the file it came from goes to the Trash.
    if (thenDelete) trashShotFiles(which, 'Attached, but')
    inputRef.current?.focus()
  }

  /** Delete: a screenshot that was a mistake goes to the Trash, attached to nothing. */
  const deleteShots = (which: typeof shots): void => {
    dropShots(which.map((s) => s.name))
    trashShotFiles(which, 'Not deleted:')
  }

  const trashShotFiles = (which: typeof shots, lead: string): void => {
    void window.cove.trashScreenshots?.(which.map((s) => s.name)).then((failed) => {
      // Said, not swallowed: a file left on the Desktop with no word was the bug.
      if (failed?.length)
        window.alert(
          `${lead} ${failed.length === 1 ? 'the file' : `${failed.length} files`} could not be moved to the Trash:\n\n` +
            failed.map((f) => `${f.name}: ${f.error}`).join('\n')
        )
    })
  }

  // Cmd+V an image anywhere in the active chat (not only when the input is
  // focused) — a document-level listener, scoped to the visible workspace.
  useEffect(() => {
    // Only the on-screen chat captures document-level paste/dictation/inject
    // events — busy siblings stay mounted but hidden, and must not react.
    if (!isActive || !focused) return
    const onDocPaste = (e: ClipboardEvent): void => {
      const imgItems = [...(e.clipboardData?.items ?? [])].filter((it) =>
        it.type.startsWith('image/')
      )
      if (imgItems.length === 0) return // let normal text paste happen
      e.preventDefault()
      for (const item of imgItems) {
        const file = item.getAsFile()
        if (file) attachImage(file)
      }
    }
    document.addEventListener('paste', onDocPaste)
    return () => document.removeEventListener('paste', onDocPaste)
    // attachImage only closes over stable setState, so re-subscribing per render is unnecessary.
  }, [isActive, focused])

  // ⌘⇧A attaches the screenshots on offer, ⌘⇧D attaches them and trashes the
  // files: the same two buttons, without reaching for the mouse mid-sentence.
  const attachShotsRef = useRef(attachShots)
  attachShotsRef.current = attachShots
  const shotsRef = useRef(shots)
  shotsRef.current = shots
  useEffect(() => {
    if (!isActive || !focused || shots.length === 0) return
    const onKey = (e: KeyboardEvent): void => {
      if (!cmdKey(e) || !e.shiftKey || e.altKey || ctrlKey(e)) return
      if (e.code !== 'KeyA' && e.code !== 'KeyD') return
      if (shotsRef.current.length === 0) return
      e.preventDefault()
      e.stopPropagation()
      attachShotsRef.current(shotsRef.current, e.code === 'KeyD')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [isActive, focused, shots.length])

  // A crop from the snip tool (WorkspaceView) lands here — attach it like a
  // pasted image and drop the cursor in the box so you can describe the problem
  // right away. Only the on-screen chat reacts (busy siblings stay hidden).
  useEffect(() => {
    if (!isActive || !focused) return
    const onSnip = (e: Event): void => {
      const url = (e as CustomEvent<{ url: string }>).detail?.url
      if (!url) return
      void fetch(url)
        .then((r) => r.blob())
        .then((blob) => {
          attachImage(
            new File([blob], `snip-${Date.now()}.png`, { type: blob.type || 'image/png' })
          )
          inputRef.current?.focus()
        })
    }
    window.addEventListener('cove:attach-image', onSnip)
    return () => window.removeEventListener('cove:attach-image', onSnip)
  }, [isActive, focused])

  // Drag a file onto the chat: images attach (like a paste); other files become
  // a file chip in the composer — the same 📎 chip a file dropped from the tree
  // gets — rather than dumping a raw path into the text you're writing.
  // Attach a set of files: images inline (like a paste), other files as a 📎 chip
  // carrying the path the agent can read. Shared by drag-drop and the attach button.
  const attachFiles = (files: File[]): void => {
    if (files.length === 0) return
    const dropped: { path: string; name: string }[] = []
    for (const file of files) {
      if (file.type.startsWith('image/')) attachImage(file)
      else {
        const p = window.cove.getPathForFile?.(file)
        if (p) dropped.push({ path: p, name: file.name || p.split('/').pop() || p })
      }
    }
    if (dropped.length > 0) {
      // Dedupe against what's already staged, so attaching the same file twice
      // doesn't chip it twice.
      setPendingFiles((prev) => {
        const have = new Set(prev.map((f) => f.path))
        return [...prev, ...dropped.filter((f) => !have.has(f.path))]
      })
      inputRef.current?.focus()
    }
  }
  const fileInputRef = useRef<HTMLInputElement>(null)
  // An agent card dropped on the Conductor: its chip goes in the box at the caret (or the end),
  // to be talked about ("what is this one doing?"). Never sent by itself.
  const dropAgent = (chip: AgentChip): void => {
    setPendingAgents((prev) => attachAgent(prev, chip))
    requestAnimationFrame(() => inputRef.current?.focus())
  }
  const onDrop = (e: React.DragEvent): void => {
    const agent = conductorMain ? e.dataTransfer?.getData(AGENT_REF_MIME) : ''
    if (agent) {
      e.preventDefault()
      setAgentDrag(null)
      try {
        const chip = JSON.parse(agent) as AgentChip
        if (chip?.label && chip.sent) dropAgent(chip)
      } catch {
        // Not ours after all: nothing to drop.
      }
      return
    }
    // A card dragged out of Todo: put what it says in the composer rather than
    // sending it. The panel's own "work on this" sends immediately, which is
    // right when the card is the whole instruction and wrong when you want to
    // add a sentence to it first.
    const card = e.dataTransfer?.getData(CARD_MIME)
    if (card) {
      e.preventDefault()
      setDragOver(false)
      setInput((prev) => (prev.trim() ? `${prev.replace(/\s+$/, '')}\n\n${card}` : card))
      inputRef.current?.focus()
      return
    }
    const files = [...(e.dataTransfer?.files ?? [])]
    if (files.length === 0) return
    e.preventDefault()
    setDragOver(false)
    attachFiles(files)
  }

  // Track the drop-hint from the window so it can't get stuck: show it only while a
  // file is dragged over THIS chat, and always clear it on drop/leave/end.
  useEffect(() => {
    const onOver = (e: DragEvent): void => {
      const overChat = !!e.target && chatRef.current?.contains(e.target as Node)
      const carrying =
        !!e.dataTransfer?.types.includes('Files') || !!e.dataTransfer?.types.includes(CARD_MIME)
      setDragOver(!!overChat && carrying)
      if (conductorMainRef.current && e.dataTransfer?.types.includes(AGENT_REF_MIME)) {
        const over = !!overChat
        setAgentDrag((d) => (d && d.over === over ? d : { chip: draggedAgent(), over }))
      }
    }
    const clear = (): void => {
      setDragOver(false)
      setAgentDrag(null)
    }
    const onLeave = (e: DragEvent): void => {
      if (e.relatedTarget === null) {
        setDragOver(false) // pointer left the window
        setAgentDrag((d) => (d ? { ...d, over: false } : d))
      }
    }
    // Capture: the agents list stops its own dragover (a card over a group header), and the hint
    // must still hear it.
    window.addEventListener('dragover', onOver, true)
    window.addEventListener('drop', clear, true)
    window.addEventListener('dragend', clear, true)
    window.addEventListener('dragleave', onLeave, true)
    return () => {
      window.removeEventListener('dragover', onOver, true)
      window.removeEventListener('drop', clear, true)
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('dragleave', onLeave, true)
    }
  }, [])

  // Grow the input with its content, up to the CSS max-height.
  //
  // Resetting height to 'auto' then reading scrollHeight is a write-then-read
  // that forces a synchronous layout. Doing it inline in the keystroke handler
  // reflowed on every character; coalescing into one requestAnimationFrame does
  // it at most once per frame no matter how fast you type, and off the
  // synchronous input path so the keystroke itself isn't blocked. Still handles
  // both growing and shrinking (it always re-measures from 'auto').
  const autoResizeRAF = useRef<number | null>(null)
  const autoResize = (): void => {
    if (autoResizeRAF.current !== null) return
    autoResizeRAF.current = requestAnimationFrame(() => {
      autoResizeRAF.current = null
      if (inputRef.current) fitInput(inputRef.current)
    })
  }
  // Whatever changed the text (typing, paste, dictation, a picked command or
  // mention, cut, a restored draft or queued message) the box is fitted to it.
  // Only some of those paths used to ask for it, so the box stayed one line
  // with the text scrolling inside it.
  useLayoutEffect(() => {
    autoResize()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input])
  // A chat that is not on screen (another chat's tab, a hidden pane) measures
  // nothing, so its box is fitted again the moment it is shown.
  useEffect(() => {
    if (visible) autoResize()
  }, [visible])

  // What is typed and not sent is kept by the app, not by this component: it
  // is there again after a restart, and the phone shows the same words.
  //
  // `draftSyncedRef` is the text the app holds as far as this composer knows
  // (null until it has been read). While what is typed differs from it, there
  // is a write on its way and a draft arriving from elsewhere is ignored:
  // whoever is typing wins. Mentions are stored as their full paths, the way
  // the message would be sent, so the phone sees a real path.
  const draftSyncedRef = useRef<string | null>(null)
  const draftTimerRef = useRef<number | null>(null)
  const inputNowRef = useRef(input)
  inputNowRef.current = input
  const draftText = (text: string): string => composed(text)
  // For the prompt library: one function for the life of the chat, so typing never re-renders its button.
  const boxAsSent = useCallback(() => expandMentions(inputNowRef.current, mentionMap), [mentionMap])

  // Save for later (⌘S): what is being written is set aside for this chat, the
  // box is cleared for another prompt, and "N saved" above the box brings it back.
  const savedPrompts = useSavedPrompts(chatId)
  const setAside = (): boolean => {
    const t = draftText(inputNowRef.current)
    if (!t) return false
    savedPrompts.add(t)
    setInput('')
    setPendingAgents([])
    return true
  }
  const restoreSaved = (p: SavedPrompt): void => {
    savedPrompts.remove(p.id)
    // Whatever is in the box now is set aside in its place, not lost.
    const now = draftText(inputNowRef.current)
    if (now) savedPrompts.add(now)
    const back = conductorMain ? takeAgents(p.text) : { agents: [], text: p.text }
    setPendingAgents(back.agents)
    setInput(back.text)
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(el.value.length, el.value.length)
    })
  }
  const sendSaved = (p: SavedPrompt): void => {
    savedPrompts.remove(p.id)
    submitRef.current?.(p.text, [], { keepComposer: true })
  }
  const restoreSavedRef = useRef(restoreSaved)
  restoreSavedRef.current = restoreSaved
  // Picked in ⌘K: the palette has opened this chat; put the prompt back in its box.
  useEffect(() => {
    const on = (e: Event): void => {
      const d = (e as CustomEvent<{ chatId: string; id: string }>).detail
      if (d?.chatId !== chatId) return
      const p = savedPrompts.saved.find((x) => x.id === d.id)
      if (p) restoreSavedRef.current(p)
    }
    window.addEventListener('cove:use-saved-prompt', on)
    return () => window.removeEventListener('cove:use-saved-prompt', on)
  }, [chatId, savedPrompts.saved])
  const writeDraft = (): void => {
    if (draftTimerRef.current !== null) window.clearTimeout(draftTimerRef.current)
    draftTimerRef.current = null
    const text = draftText(inputNowRef.current)
    if (draftSyncedRef.current === null || text === draftSyncedRef.current) return
    draftSyncedRef.current = text
    window.cove.draftSet(chatId, text)
  }
  const writeDraftRef = useRef(writeDraft)
  writeDraftRef.current = writeDraft
  const showDraft = (text: string): void => {
    draftSyncedRef.current = text
    const back = conductorMain ? takeAgents(text) : { agents: [], text }
    pendingAgentsRef.current = back.agents
    setPendingAgents(back.agents)
    setInput(compactMentions(back.text, back.text.length, mentionMap).text)
    autoResize()
  }
  const showDraftRef = useRef(showDraft)
  showDraftRef.current = showDraft
  useEffect(() => {
    let gone = false
    void window.cove.draftGet(chatId).then((text) => {
      if (gone) return
      // Already typing before it loaded: those words stand, and are written.
      if (inputNowRef.current.trim()) {
        draftSyncedRef.current = text
        writeDraftRef.current()
      } else showDraftRef.current(text)
    })
    const off = window.cove.onDraftChanged((d) => {
      if (d.chatId !== chatId || draftSyncedRef.current === null) return
      const mine = inputNowRef.current
      const typing = composed(mine) !== draftSyncedRef.current
      if (!typing) showDraftRef.current(d.text)
    })
    // Quitting or closing the window inside the pause below must not lose
    // the last few words.
    const flush = (): void => writeDraftRef.current()
    window.addEventListener('beforeunload', flush)
    return () => {
      gone = true
      off()
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [chatId, mentionMap])
  useEffect(() => {
    if (draftSyncedRef.current === null) return
    if (draftTimerRef.current !== null) window.clearTimeout(draftTimerRef.current)
    draftTimerRef.current = null
    // Emptied — sent, or deleted: say so at once, so a message that has gone
    // cannot come back as a draft if the app closes in the next moment.
    if (!input.trim() && pendingAgents.length === 0) writeDraftRef.current()
    else draftTimerRef.current = window.setTimeout(() => writeDraftRef.current(), 400)
  }, [input, pendingAgents])

  // Insert a file reference (clicked in the file tree) into the composer — don't send.
  useEffect(() => {
    const onInsert = (e: Event): void => {
      const detail = (e as CustomEvent).detail as { workspaceId: string; text: string; ifEmpty?: boolean }
      if (detail.workspaceId !== workspaceId || !focused) return
      // `ifEmpty`: words offered to start from never land in what the person is writing.
      setInput((prev) => (detail.ifEmpty && prev.trim() ? prev : prev + (prev && !prev.endsWith(' ') ? ' ' : '') + detail.text))
      const el = inputRef.current
      if (el) {
        el.focus()
        requestAnimationFrame(() => {
          fitInput(el)
          if (detail.ifEmpty) el.setSelectionRange(el.value.length, el.value.length)
        })
      }
    }
    window.addEventListener('cove:insert-reference', onInsert)
    return () => window.removeEventListener('cove:insert-reference', onInsert)
  }, [workspaceId, visible])

  /**
   * "Work on this" from the list: send the item straight through as the prompt.
   * Unlike a file reference this does submit — the button says it will, and a
   * prefilled composer you then have to press Enter on is a worse version of
   * the same thing.
   */
  useEffect(() => {
    const onWorkOn = (e: Event): void => {
      const detail = (e as CustomEvent).detail as { workspaceId: string; text: string }
      if (detail.workspaceId !== workspaceId || !focused) return
      setAtBottom(true)
      submitRef.current?.(detail.text, [], { files: [], reply: null, keepComposer: true })
    }
    window.addEventListener('cove:work-on', onWorkOn)
    return () => window.removeEventListener('cove:work-on', onWorkOn)
  }, [workspaceId, visible])

  // ⌘K's "Ask the Conductor": a message for this chat, sent as if typed here. The sender asks
  // again until one mounted chat takes it (`taken`), so a chat still mounting is not missed.
  useEffect(() => {
    const onSend = (e: Event): void => {
      const d = (e as CustomEvent<{ chatId: string; text: string; taken?: boolean }>).detail
      if (!d || d.taken || d.chatId !== chatId || !submitRef.current) return
      d.taken = true
      setAtBottom(true)
      submitRef.current(d.text, [], { files: [], reply: null, keepComposer: true })
    }
    window.addEventListener('cove:send-to-chat', onSend)
    return () => window.removeEventListener('cove:send-to-chat', onSend)
  }, [chatId])

  // Command palette / ⌘J: jump into the composer of whichever chat is on
  // screen. No workspace/chat check needed beyond `visible` — it is already
  // true for exactly the one mounted <EasyChat> the user is looking at.
  useEffect(() => {
    if (!focused) return
    const onFocus = (): void => inputRef.current?.focus()
    window.addEventListener('cove:command-focus-composer', onFocus)
    return () => window.removeEventListener('cove:command-focus-composer', onFocus)
  }, [focused])

  // Opening a project's Conductor puts the keyboard in its message box: clicking it in the
  // sidebar, switching to another project's Conductor, coming back from an opened agent, a
  // shortcut. Fires only when Main BECOMES the chat on screen with no agent open over it, never on
  // a re-render or a notice, and never takes focus from a field, dialog or menu (`mayTakeFocus`).
  const agentOpen = useStore((s) => conductorMain && s.dock?.ws === workspaceId)
  const conductorShown = conductorMain && focused && !agentOpen
  const focusSoonRef = useRef<() => () => void>(() => () => {})
  focusSoonRef.current = () => {
    let raf = 0
    let tries = 0
    // The desk may still be laying out (display: none → shown) on the first frame.
    const tryFocus = (): void => {
      const el = inputRef.current
      if (el && el.offsetParent !== null) {
        if (mayTakeFocus(el)) {
          el.focus({ preventScroll: true })
          const end = el.value.length
          el.setSelectionRange(end, end)
        }
        return
      }
      if (++tries < 10) raf = requestAnimationFrame(tryFocus)
    }
    raf = requestAnimationFrame(tryFocus)
    return () => cancelAnimationFrame(raf)
  }
  useEffect(() => {
    if (!conductorShown) return
    return focusSoonRef.current()
  }, [conductorShown])
  // Asked for again while already on screen (the sidebar row clicked a second time).
  useEffect(() => {
    if (!conductorShown) return
    let stop = (): void => {}
    const onOpened = (e: Event): void => {
      if ((e as CustomEvent<{ workspaceId?: string }>).detail?.workspaceId !== workspaceId) return
      stop()
      stop = focusSoonRef.current()
    }
    window.addEventListener('cove:conductor-opened', onOpened)
    return () => {
      stop()
      window.removeEventListener('cove:conductor-opened', onOpened)
    }
  }, [conductorShown, workspaceId])

  // ⌘↓ / Chat → Jump to Newest Message: the same as the ↓ button, for the chat with the keys.
  const scrollToBottomRef = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (!focused) return
    const onNewest = (): void => scrollToBottomRef.current()
    window.addEventListener('cove:jump-newest', onNewest)
    return () => window.removeEventListener('cove:jump-newest', onNewest)
  }, [focused])

  // The Conductor opened this agent because it needs the person: land on what it asks (its live
  // ask block, or its permission prompt), scrolled into view and highlighted for a moment.
  useEffect(() => {
    const onShow = (e: Event): void => {
      if ((e as CustomEvent<{ chatId?: string }>).detail?.chatId !== chatId) return
      let tries = 0
      const find = (): void => {
        const live = scrollRef.current?.querySelectorAll<HTMLElement>(
          '.easy-choices:not(.answered):not(.stale)'
        )
        const el =
          guardRef.current ??
          chatRef.current?.querySelector<HTMLElement>('.dec-pointer') ??
          (live?.length ? live[live.length - 1] : null)
        if (!el) {
          if (++tries < 30) setTimeout(find, 100)
          return
        }
        const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        markIntent(1500)
        el.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' })
        el.classList.remove('request-flash')
        void el.offsetWidth
        el.classList.add('request-flash')
        el.dataset.requestShown = '1'
        setTimeout(() => el.classList.remove('request-flash'), 2400)
      }
      find()
    }
    window.addEventListener('cove:show-request', onShow)
    return () => window.removeEventListener('cove:show-request', onShow)
  }, [chatId])

  // A chip in the agents list's mini "running" row (RunningMini) opened this agent: open that
  // sub-agent's or task's pill in "Running in background", so what was clicked is what shows.
  const runsLiveRef = useRef<{
    agents: typeof runningAgents
    tasks: typeof bgTasks
    extra: RunningItem[]
  }>({ agents: [], tasks: [], extra: [] })
  useEffect(() => {
    const onShow = (e: Event): void => {
      const d = (e as CustomEvent<{ chatId?: string; toolUseId?: string; label?: string; kind?: string }>)
        .detail
      if (!d || d.chatId !== chatId) return
      setRunsHidden(false)
      let tries = 0
      const find = (): void => {
        const { agents, tasks, extra } = runsLiveRef.current
        const a =
          d.kind !== 'task'
            ? agents.find((x) => (d.toolUseId && x.toolUseId === d.toolUseId) || x.label === d.label)
            : undefined
        const t = !a
          ? tasks.find(
              (x) =>
                (d.toolUseId && x.toolUseId === d.toolUseId) ||
                (!!d.label && (x.description === d.label || x.command === d.label))
            )
          : undefined
        const x =
          !a && !t
            ? extra.find(
                (r) => (d.toolUseId && r.toolUseId === d.toolUseId) || r.label === d.label
              )
            : undefined
        if (a) setControlMenu(`agent-${a.toolUseId}`)
        else if (x) setControlMenu(`pub-${x.id}`)
        else if (t) {
          // The strip shows one pill per group of copies, keyed on the group's head.
          const head = groupTasks(tasks).find((g) => g.all.includes(t))?.head
          setControlMenu(`bg-${(head ?? t).toolUseId}`)
        } else if (++tries < 30) setTimeout(find, 100)
      }
      find()
    }
    window.addEventListener('cove:show-running', onShow)
    return () => window.removeEventListener('cove:show-running', onShow)
  }, [chatId])

  // Command palette → Copy prompt link: a superagent:// link that opens this
  // prompt drafted, in this project. What is in the box, else the last thing
  // you sent here.
  const [linkCopied, setLinkCopied] = useState(false)
  const promptLinkSourceRef = useRef<() => { text: string; project?: string }>(() => ({ text: '' }))
  promptLinkSourceRef.current = () => {
    const lastSent = [...items]
      .reverse()
      .find((it) => it.kind === 'msg' && it.msg.role === 'user' && !it.msg.system)
    const text =
      input.trim() || (lastSent && lastSent.kind === 'msg' ? lastSent.msg.text.trim() : '')
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.id === workspaceId)
    return { text, project: ws?.name }
  }
  useEffect(() => {
    if (!focused) return
    const onCopy = (): void => {
      const { text, project } = promptLinkSourceRef.current()
      if (!text) {
        inputRef.current?.focus()
        return
      }
      void navigator.clipboard.writeText(promptLink(text, project)).then(() => {
        setLinkCopied(true)
        setTimeout(() => setLinkCopied(false), 1800)
      })
    }
    window.addEventListener('cove:command-copy-prompt-link', onCopy)
    return () => window.removeEventListener('cove:command-copy-prompt-link', onCopy)
  }, [focused])

  // Detect a "/command" at the start, or an "@file" at the caret, for the dropdown.
  const updateMention = (value: string): void => {
    const cmd = /^\/(\S*)$/.exec(value)
    if (cmd) {
      setMentionKind('cmd')
      setMentionQuery(cmd[1])
      setMentionIndex(0)
      return
    }
    const el = inputRef.current
    const caret = el ? el.selectionStart : value.length
    const m = /(^|\s)@([\w./~-]*)$/.exec(value.slice(0, caret))
    setMentionKind('file')
    setMentionQuery(m ? m[2] : null)
    setMentionIndex(0)
  }

  /** One row of the @ / slash menu: what gets inserted, and how it reads. */
  interface Mention {
    text: string
    label: string
    hint?: string
  }
  const mentionMatches: Mention[] =
    mentionQuery === null
      ? []
      : (() => {
          const q = mentionQuery.toLowerCase()
          if (mentionKind === 'cmd') {
            const pool = q === '' ? commands : commands.filter((c) => c.toLowerCase().includes(q))
            return pool.slice(0, 8).map((c) => ({ text: c, label: c }))
          }
          // An absolute or ~ path: the disk, not the project.
          if (/^[~/]/.test(mentionQuery)) {
            // The answer for exactly this prefix; until it lands, the previous
            // list narrowed by what has been typed since.
            const list =
              pathMatches.prefix === mentionQuery
                ? pathMatches.list
                : pathMatches.list.filter((p) => p.toLowerCase().startsWith(q))
            return list.slice(0, 8).map((p) => ({ text: p, label: p }))
          }
          // Other projects rank first — there are few and a name match is
          // almost always the one you meant — then this project's files.
          const projects =
            q === ''
              ? []
              : otherProjects
                  .filter((p) => p.name.toLowerCase().includes(q))
                  .map((p) => ({
                    text: p.path + '/',
                    label: p.name + '/',
                    hint: `project · ${p.path}`
                  }))
          const own = (q === '' ? files : files.filter((f) => f.toLowerCase().includes(q))).map(
            (f) => ({ text: f, label: f })
          )
          return [...projects, ...own].slice(0, 8)
        })()

  const pickMention = (item: Mention): void => {
    if (mentionKind === 'cmd') {
      setInput(`/${item.text} `)
      setMentionQuery(null)
    } else {
      // Replace the trailing "@query" with "@path ". A folder gets no trailing
      // space and keeps the menu open, now listing what's inside it.
      const folder = item.text.endsWith('/')
      // A folder keeps its full path while you're still inside it; a file is
      // done, so it goes in as its pill.
      const shown = folder ? item.text : registerMention(item.text, mentionMap)
      setInput(input.replace(/@[\w./~-]*$/, `@${shown}${folder ? '' : ' '}`))
      setMentionQuery(folder ? item.text : null)
      setMentionIndex(0)
    }
    inputRef.current?.focus()
  }

  // The cleanup pass is told the names it should spell right (projects,
  // chats, agents with their #numbers), the text before the caret and the last
  // lines of this chat. Read when it runs, never on render. It goes to Claude, so an
  // incognito chat has none: its words go in as heard.
  const dictation = useDictation({
    asHeard: () => incognito,
    context: () => {
      const st = useStore.getState()
      const value = inputRef.current?.value ?? ''
      const caret = Math.min(dictateAtRef.current, value.length)
      const recent = itemsRef.current
        .filter((it): it is Extract<Item, { kind: 'msg' }> => it.kind === 'msg')
        .slice(-4)
        .map((it) => `${it.msg.role === 'user' ? 'Person' : 'Agent'}: ${it.msg.text.slice(0, 400)}`)
        .join('\n')
      return {
        words: dictationWords({
          projects: st.tree.flatMap((g) => g.workspaces.map((w) => w.name)),
          chats: st.chats[workspaceId] ?? []
        }),
        before: value.slice(0, caret),
        context: recent,
        chatId
      }
    }
  })
  /** A brief ring on the mic at each cue, so a muted Mac sees what the sound says. */
  const [micCue, setMicCue] = useState<'start' | 'stop' | 'error' | null>(null)
  useEffect(() => {
    if (!focused) return
    let t: ReturnType<typeof setTimeout> | null = null
    const on = (e: Event): void => {
      setMicCue((e as CustomEvent<{ kind: 'start' | 'stop' | 'error' }>).detail.kind)
      if (t) clearTimeout(t)
      t = setTimeout(() => setMicCue(null), 450)
    }
    window.addEventListener('cove:dictation-cue', on)
    return () => {
      window.removeEventListener('cove:dictation-cue', on)
      if (t) clearTimeout(t)
    }
  }, [focused])
  const micTitle =
    dictation.state === 'recording'
      ? 'Listening — release (or click) to transcribe, Esc to discard'
      : dictation.state === 'loading-model'
        ? `Downloading the speech model, one time only${
            dictation.progress > 0 ? ` — ${Math.round(dictation.progress)}%` : ''
          }`
        : dictation.state === 'transcribing'
          ? 'Turning your speech into text…'
          : dictation.state === 'polishing'
            ? 'Cleaning up what you said…'
            : 'Hold to dictate (⌥Space), or click to keep listening'
  // Esc stops the agent from the message box, except in the Conductor's box or an agent opened
  // in it, where Esc means back (onKeyDown below). The Stop tooltip names only what works here.
  const [inDock, setInDock] = useState(false)
  useLayoutEffect(() => {
    const docked = !!inputRef.current?.closest('[data-testid="agent-docked-chat"]')
    if (docked !== inDock) setInDock(docked)
  })
  const escStops = !conductorMain && !inDock
  // The mic's hover tip: its name, its key, and what a click or hold does now.
  const micTip: { name: string; keys?: string; hint?: string } =
    dictation.state === 'recording'
      ? { name: 'Finish dictating', hint: 'Esc throws it away' }
      : dictationBusy(dictation.state)
        ? { name: micTitle }
        : { name: 'Dictate', keys: '⌥Space', hint: 'Hold to talk, or click to keep listening' }

  // Latest transcript for callbacks that must not re-subscribe on every message.
  // Assigned during render, not in an effect: the periodic save reads it from an
  // interval and must never write a transcript that is a render behind.
  const itemsRef = useRef<Item[]>(items)
  itemsRef.current = items
  // The person owes this chat an answer (an open ask block or NEEDS YOU line in its latest message):
  // the window's own carry-ons (a restart mid-reply, a usage-limit switch) never go then
  // (shared/awaits-person.ts, 2026-12-01).
  const awaitsPersonNow = (): boolean => {
    const rows: TailRow[] = []
    for (const it of itemsRef.current.slice(-60))
      if (it.kind === 'msg' && (it.msg.role === 'assistant' || it.msg.role === 'user'))
        rows.push({ kind: it.msg.role, text: it.msg.text, source: it.msg.source, system: it.msg.system })
    return chatAwaitsPerson(rows) !== null
  }

  const nameConversation = useCallback(async (): Promise<void> => {
    const store = useStore.getState()
    const chat = store.chats[workspaceId]?.find((c) => c.id === chatId)
    // Only replace our own placeholder — anything else is the user's wording.
    if (!chat || (chat.title && chat.title !== placeholderTitleRef.current)) return
    // Naming is a run of its own, with a log of its own.
    if (chat.incognito === 1) return

    const firstUser = itemsRef.current.find((it) => it.kind === 'msg' && it.msg.role === 'user')
    const firstReply = itemsRef.current.find(
      (it) => it.kind === 'msg' && it.msg.role === 'assistant' && it.msg.text.trim()
    )
    if (!firstUser || firstUser.kind !== 'msg') return
    const excerpt =
      `User: ${firstUser.msg.text.slice(0, 600)}` +
      (firstReply && firstReply.kind === 'msg'
        ? `\n\nAssistant: ${firstReply.msg.text.slice(0, 600)}`
        : '')

    const title = await window.cove.agentSuggestTitle(cwd, excerpt, provider, chatId)
    if (!title) return
    const latest = useStore.getState().chats[workspaceId]?.find((c) => c.id === chatId)
    if (latest && latest.title !== placeholderTitleRef.current) return // renamed while we waited
    // And asked of the store itself: a rename from the phone or the dot may
    // not have reached this window yet.
    const mine = await window.cove.chatUpdate(chatId, {
      title,
      onlyIfTitle: placeholderTitleRef.current
    })
    if (!mine) return
    // Through renameChat, so a worktree chat's branch follows the title too.
    await useStore.getState().renameChat(workspaceId, chatId, title, { auto: true })
    // `provider` is a dependency: the title is suggested by a one-shot run of
    // this chat's own agent, so a stale capture names it with the other one.
  }, [cwd, workspaceId, chatId, provider])

  // The agent's tasks, accumulated from TaskCreate/TaskUpdate and mirrored (in
  // insertion order) into the store the Tasks panel reads. Kept per chat at
  // module level: a remount (switching chats and back) must not reset the map,
  // because the CLI session resumes with its task ids intact and updates against
  // an empty map would be orphaned.
  const tasks = useRef<Map<string, TodoItem>>(
    taskStores.get(chatId) ?? taskStores.set(chatId, new Map()).get(chatId)!
  )
  // tool_use id of an in-flight TaskCreate → our provisional key, so the tool's
  // RESULT ("Task #7 created") can re-key the entry to the id Claude will
  // actually use in later TaskUpdates.
  const taskCreates = useRef(new Map<string, string>())
  const syncTasks = useCallback((): void => {
    useStore.getState().setTodos(
      chatId,
      [...tasks.current.values()].map((t) => ({ ...t }))
    )
  }, [chatId])

  const handleEvent = useCallback(
    (event: Record<string, unknown>) => {
      const type = event.type as string
      // What a sub-agent does is tagged with the call that started it: keep it, so
      // its pill can open onto it. (The strip redraws every second and reads it then.)
      noteSubagentEvent(subActivityRef.current, event, Date.now())

      // Background sub-agents, as the CLI reports them: started (and moved to the
      // background), finished, and the full list of what's still running. A
      // background agent's tool result only says "launched", so these are what
      // keep its pill up until it's actually done.
      // The model's allowance ran out (or it is overloaded) and the CLI carried
      // the turn on with the next one down. Main holds the session there for
      // FALLBACK_PIN_MS (agent.ts, `set_model`), so it is said once.
      const fellBack = modelFallbackFrom(event)
      if (fellBack) {
        const key = `${fellBack.original}>${fellBack.fallback}`
        if (!saidFallbackRef.current.has(key)) {
          saidFallbackRef.current.add(key)
          setItems((prev) => [
            ...prev,
            {
              kind: 'msg',
              msg: {
                id: `sys-fallback-${Date.now()}`,
                at: Date.now(),
                role: 'assistant',
                text: fallbackNotice(fellBack, FALLBACK_PIN_MS),
                system: true
              }
            }
          ])
        }
        return
      }
      if (type === 'system' && (event.subtype as string) === 'task_started') {
        const toolUseId = event.tool_use_id as string | undefined
        // A shell or Monitor task: its id is how the strip later knows the CLI
        // has let it go (background_tasks_changed below).
        if (toolUseId && event.task_type !== 'local_agent' && typeof event.task_id === 'string') {
          bgIdsKnownRef.current = true
          const taskId = event.task_id
          const shell = shellCallsRef.current.get(toolUseId)
          if (shell) shell.taskId = taskId
          setBgTasks((prev) =>
            prev.some((t) => t.toolUseId === toolUseId && !t.taskId)
              ? prev.map((t) => (t.toolUseId === toolUseId ? { ...t, taskId } : t))
              : prev
          )
        }
        if (toolUseId && event.task_type === 'local_agent')
          setRunningAgents((prev) =>
            prev.map((a) =>
              a.toolUseId === toolUseId
                ? {
                    ...a,
                    taskId: event.task_id as string,
                    background: a.background || event.is_backgrounded === true
                  }
                : a
            )
          )
        return
      }
      if (type === 'system' && (event.subtype as string) === 'task_notification') {
        const toolUseId = event.tool_use_id as string | undefined
        if (toolUseId) {
          setRunningAgents((prev) => prev.filter((a) => a.toolUseId !== toolUseId))
          setBgTasks((prev) =>
            prev.some((t) => t.toolUseId === toolUseId && t.kind === 'task')
              ? prev.filter((t) => t.toolUseId !== toolUseId)
              : prev
          )
        }
        return
      }
      if (type === 'system' && (event.subtype as string) === 'task_updated') {
        const status = (event.patch as { status?: string } | undefined)?.status
        const taskId = event.task_id as string | undefined
        // A step moved to the background while it ran: it gets its pill like any other.
        const moved = (event.patch as { is_backgrounded?: boolean } | undefined)?.is_backgrounded
          ? [...shellCallsRef.current].find(([, c]) => c.taskId === taskId)
          : undefined
        if (moved) {
          const [toolUseId, { command, description, startedAt }] = moved
          setBgTasks((prev) =>
            prev.some((t) => t.toolUseId === toolUseId)
              ? prev
              : [...prev, { toolUseId, taskId, command, description, startedAt, kind: 'task' }]
          )
        }
        if (taskId && (status === 'completed' || status === 'failed' || status === 'killed'))
          setBgTasks((prev) =>
            prev.some((t) => t.taskId === taskId) ? prev.filter((t) => t.taskId !== taskId) : prev
          )
        return
      }
      if (type === 'system' && (event.subtype as string) === 'background_tasks_changed') {
        const liveTasks = liveShellTasks(event as { tasks?: LiveTask[] })
        // Sub-agents included: they are not in the shell list, and checking
        // them against it dropped every background agent as finished.
        const live = liveTaskIds(event as { tasks?: LiveTask[] })
        // The full live set, replace semantics: a pill the CLI no longer lists is
        // a finished (or never-registered) task, not "running".
        setBgTasks((prev) => reconcileTasks(prev, liveTasks, Date.now(), bgIdsKnownRef.current))
        liveTasksRef.current = liveTasks
        setRunningAgents((prev) => {
          const next = prev.filter((a) => !a.background || !a.taskId || live.has(a.taskId))
          return next.length === prev.length ? prev : next
        })
        return
      }

      if (type === 'system' && event.subtype === 'model_recovery') {
        // While offline main sends the same notice again with the count: rewrite that one bubble.
        const noticeId = typeof event.noticeId === 'string' ? event.noticeId : ''
        const id = noticeId ? `sys-model-recovery-${noticeId}` : `sys-model-recovery-${Date.now()}`
        const text = String(event.message)
        const offline = typeof event.offline === 'boolean' ? event.offline : null
        setItems((prev) => {
          const waiting = (it: Item): boolean =>
            it.kind === 'msg' && !!it.msg.system && it.msg.text.startsWith(OFFLINE_PREFIX)
          let at = noticeId ? prev.findIndex((it) => it.kind === 'msg' && it.msg.id === id) : -1
          // A restarted session starts a new notice: take over the line still waiting, never a second one.
          if (at < 0 && offline !== null) at = prev.findLastIndex(waiting)
          if (at < 0) {
            if (offline === false) return prev
            return [...prev, { kind: 'msg', msg: { id, at: Date.now(), role: 'assistant', text, system: true } }]
          }
          const next = prev.map((it, i) =>
            i === at && it.kind === 'msg' ? { ...it, msg: { ...it.msg, id, text } } : it
          )
          // Back online: no other line may still say it waits.
          return offline === false ? next.filter((it, i) => i === at || !waiting(it)) : next
        })
        return
      }

      if (type === 'system' && (event.subtype as string) === 'init') {
        setReady(true)
        // The agent is genuinely up: signed in, session valid. Not the moment
        // the process spawned — a CLI that is missing or logged out spawns and
        // dies without ever reaching this. It is the same signal main uses to
        // tell a good resume from a failed one.
        everStartedRef.current = true
        // And take the failure banner down. It was only ever cleared by the
        // Retry button, so a session that ended and then started again for any
        // other reason — you sent another message, the agent restarted itself —
        // left "Claude stopped" sitting above a conversation that was visibly
        // working. The agent saying hello is the end of that.
        setAgentFailed(false)
        // What the CLI actually resolved to. With the picker on "Default" this
        // is the only way to know which model you are spending — the reason
        // "Default" could silently be Fable and the limit message came as a
        // surprise.
        const m = event.model as string | undefined
        if (m) setActiveModel(m)
        // Codex reports its real context window; Claude doesn't, so the gauge
        // falls back to inferring one from the model id (see ctxWindow below).
        const win = event.context_window
        if (typeof win === 'number' && win > 0) setReportedCtxWindow(win)
        const reported = event.models as
          { id: string; label: string; hint: string; older?: true }[] | undefined
        if (Array.isArray(reported) && reported.length) {
          // Claude's list carries its own Default entry; Codex's doesn't.
          setSessionModels([
            ...(reported.some((m) => m.id === '')
              ? []
              : [{ value: '', label: 'Default', hint: 'Whatever your account uses' }]),
            ...reported.map((m) => ({ value: m.id, label: m.label, hint: m.hint, older: m.older }))
          ])
        }
        // Claude reports every slash command this session can actually run (built-ins
        // like /compact, /review plus the user's own skills; interactive TUI-only ones
        // are already excluded). Fold them into the "/" autocomplete pool so the menu
        // covers all of Claude's commands, not just the skill folders we scanned.
        const slash = event.slash_commands as string[] | undefined
        if (Array.isArray(slash) && slash.length) {
          setCommands((prev) => Array.from(new Set([...prev, ...slash])).sort())
          // Fill in descriptions for the built-ins (skills already brought their own).
          setCommandDescs((prev) => {
            const next = { ...prev }
            for (const name of slash)
              if (!next[name] && BUILTIN_COMMAND_DESCRIPTIONS[name])
                next[name] = BUILTIN_COMMAND_DESCRIPTIONS[name]
            return next
          })
        }
        // Remember the session id so we can resume this conversation next launch.
        const sid = event.session_id as string | undefined
        if (sid && sid !== resumeIdRef.current) {
          resumeIdRef.current = sid
          window.cove.chatUpdate(chatId, { claudeSessionId: sid, provider })
          useStore.getState().touchChat(workspaceId, chatId, { claudeSessionId: sid, provider })
        }
        return
      }

      // The agent started a turn nobody typed (a background task finished, a
      // scheduled wake-up, the agent carrying on after asking): there is no user
      // message to switch "working" on, so the chat filled with steps and showed
      // no spinner. Real output means a turn is running; the result ends it.
      if (!generatingRef.current && type === 'stream_event') {
        const t = (event.event as Record<string, unknown> | undefined)?.type
        if (t === 'message_start' || t === 'content_block_start') {
          setGenerating(true)
          setThinking(true)
        }
      }
      if (
        !generatingRef.current &&
        type === 'assistant' &&
        (event.message as { model?: string } | undefined)?.model !== '<synthetic>'
      ) {
        setGenerating(true)
        setThinking(true)
      }

      if (type === 'stream_event') {
        const ev = event.event as Record<string, unknown>
        const evType = ev?.type as string
        if (evType === 'content_block_start') {
          // Land any buffered tail on the block that's ending before we switch
          // streamingIdRef / reset streamTextRef for the new one.
          drainStream()
          const block = ev.content_block as Record<string, unknown>
          if (block?.type === 'text') {
            // Begin a new streaming assistant message.
            const id = `a-${Date.now()}-${Math.random()}`
            streamingIdRef.current = id
            streamTextRef.current = ''
            streamedThisTurnRef.current = true
            setThinking(false)
            setItems((prev) => [
              ...prev,
              {
                kind: 'msg',
                msg: { id, role: 'assistant', text: '', streaming: true, at: Date.now() }
              }
            ])
          } else if (block?.type === 'thinking') {
            const id = `t-${Date.now()}-${Math.random()}`
            thinkingIdRef.current = id
            setItems((prev) => [...prev, { kind: 'thinking', id, text: '' }])
          }
        } else if (evType === 'content_block_delta') {
          const delta = ev.delta as Record<string, unknown>
          if (delta?.type === 'text_delta') {
            const chunk = delta.text as string
            streamTextRef.current += chunk
            // Buffer; the rAF flush applies streamTextRef's full text to the row
            // (and estimates the live token count from it — see flushStream).
            pendingTextRef.current = true
            scheduleFlush()
          } else if (delta?.type === 'thinking_delta') {
            const chunk = (delta.thinking as string) ?? ''
            pendingThinkRef.current += chunk
            scheduleFlush()
          }
        } else if (evType === 'content_block_stop') {
          // Land the block's buffered tail, then stop appending to a thinking block.
          drainStream()
          thinkingIdRef.current = null
        }
        return
      }

      // Said beside the turn: a message of its own, and no part of what the turn streams.
      if (type === 'assistant' && event.superagent_quick) {
        const m = event.message as { id: string; content: { text: string }[] }
        const said: Item = {
          kind: 'msg',
          msg: { id: m.id, at: Date.now(), role: 'assistant', text: m.content[0].text, quick: event.superagent_quick as QuickKind, quickFor: event.superagent_quick_for as string | undefined }
        }
        setItems((prev) => [...prev, said])
        return
      }
      if (type === 'assistant') {
        const msg = event.message as Record<string, unknown>
        // Per-request usage: input + cache tokens on THIS message is the size of
        // the prompt Claude just carried, i.e. the live context. (The result
        // event's usage sums every request in the turn — a tool-heavy turn can
        // total several times the window, which is how the meter reached 166%.)
        const mu = msg?.usage as Record<string, number> | undefined
        if (mu) {
          const live =
            (mu.input_tokens ?? 0) +
            (mu.cache_read_input_tokens ?? 0) +
            (mu.cache_creation_input_tokens ?? 0)
          if (live > 0) setCtxTokens(live)
          // What THIS request added — the conversation it re-read is not new.
          const spent = newTokens(mu)
          if (spent > 0) {
            const msgId = msg?.id as string | undefined
            if (msgId) {
              turnUsageRef.current.set(msgId, spent)
              let total = 0
              for (const v of turnUsageRef.current.values()) total += v
              setLiveTokens(total)
            } else {
              setLiveTokens(spent)
            }
          }
        }
        const content = (msg?.content as Record<string, unknown>[]) || []
        // An answer said between two steps, but sent as thinking (shared/progress-update.ts): its grey
        // row becomes the message it is. Any other update stays grey.
        for (const text of answersPerson(event) ? progressUpdates(event) : []) {
          streamedThisTurnRef.current = true
          const said: Item = {
            kind: 'msg',
            msg: { id: `a-${Date.now()}-${Math.random()}`, at: Date.now(), role: 'assistant', text }
          }
          // The whole event comes before the block's end: the row may still wait for its last words.
          const row = thinkingIdRef.current
          thinkingIdRef.current = null
          pendingThinkRef.current = ''
          setItems((prev) => {
            const i = prev.findLastIndex((it) => it.kind === 'thinking' && (row ? it.id === row : it.text.trim() === text))
            return i < 0 ? [...prev, said] : [...prev.slice(0, i), said, ...prev.slice(i + 1)]
          })
        }
        // Some assistant messages arrive whole rather than streamed — most notably
        // API-error notices like "You've reached your Fable 5 limit… switch models
        // with /model" (rate_limit). Text normally streams via stream_event, so if
        // a text block shows up here that we never streamed, surface it — otherwise
        // the turn looks empty and the user never sees why it stopped.
        if (!streamingIdRef.current) {
          const wholeText = content
            .filter((b) => b.type === 'text')
            .map((b) => (b.text as string) || '')
            .join('')
            .trim()
          if (wholeText) {
            streamedThisTurnRef.current = true
            const isApiError = msg?.isApiErrorMessage === true
            const friendlyApi = isApiError ? friendlyFailure(wholeText) : null
            if (friendlyApi === NO_INTERNET_NOTE) retryWhenOnline(submitRef)
            setItems((prev) => [
              ...prev,
              {
                kind: 'msg',
                msg: {
                  id: `a-${Date.now()}-${Math.random()}`,
                  at: Date.now(),
                  role: 'assistant',
                  text: isApiError ? `⚠ ${friendlyApi ?? wholeText}` : wholeText,
                  system: isApiError
                }
              }
            ])
          }
        }
        for (const block of content) {
          if (block.type === 'tool_use') {
            setThinking(false)
            streamedThisTurnRef.current = true
            const name = block.name as string
            const id = block.id as string
            // A tool that writes to disk means the preview might genuinely have
            // changed, so the idle-reload should fire. A turn with none of these
            // (a plain question) leaves the flag unset and the page is left alone.
            if (FILE_WRITE_TOOLS.has(name)) {
              useStore.getState().markPreviewDirty(workspaceId)
            }
            // Claude's task tools drive the Tasks panel. TaskCreate adds a task
            // (id assigned in creation order, matching Claude's #N), TaskUpdate
            // moves its status. We accumulate them and mirror into the store.
            if (isTodosTool(name)) {
              // A worker's agent_todos: the whole list, replaced at each call.
              const list = parseTodosCall(block.input)
              if (list) {
                tasks.current.clear()
                list.forEach((t, i) =>
                  tasks.current.set(`todo-${i}`, {
                    content: t.text,
                    status: t.status as TodoItem['status']
                  })
                )
                syncTasks()
              }
            } else if (name === 'TaskCreate') {
              const inp = block.input as { subject?: string; activeForm?: string }
              // Provisional until the tool result reports the real id. Guessing
              // "creation order" here and hoping it matched Claude's numbering is
              // what used to strand the panel at pending: one drifted id and every
              // later TaskUpdate was silently dropped.
              const provisional = `tmp-${id}`
              taskCreates.current.set(id, provisional)
              tasks.current.set(provisional, {
                content: inp.subject ?? '(task)',
                status: 'pending',
                activeForm: inp.activeForm
              })
              syncTasks()
            } else if (name === 'TaskUpdate') {
              const inp = block.input as {
                taskId?: string
                status?: TodoItem['status'] | 'deleted'
                subject?: string
                activeForm?: string
              }
              if (inp.taskId) {
                let t = tasks.current.get(inp.taskId)
                if (!t) {
                  // Unknown id — a task from before this panel was watching. A
                  // placeholder keeps the counts honest; dropping the update is
                  // how the panel gets stuck showing work as pending forever.
                  t = { content: inp.subject ?? `Task #${inp.taskId}`, status: 'pending' }
                  tasks.current.set(inp.taskId, t)
                }
                if (inp.subject) t.content = inp.subject
                if (inp.activeForm) t.activeForm = inp.activeForm
                if (inp.status === 'deleted') tasks.current.delete(inp.taskId)
                else if (inp.status) {
                  if (inp.status === 'completed' && t.status !== 'completed') {
                    window.cove.eventsRecord?.('step-done', workspaceId)
                  }
                  t.status = inp.status
                }
                syncTasks()
              }
            }
            // Backgrounded shells outlive the turn that started them, so track them
            // until something says they're finished.
            const inp = (block.input ?? {}) as Record<string, unknown>
            // The agent's own one-line "what this does", the same text the
            // terminal shows next to the command — far clearer than the command.
            const description =
              typeof inp.description === 'string' && inp.description.trim()
                ? inp.description.trim()
                : undefined
            if (name === 'Bash' && !inp.run_in_background && typeof inp.command === 'string')
              shellCallsRef.current.set(id, { command: inp.command, description, startedAt: Date.now() })
            if (name === 'Bash' && inp.run_in_background) {
              const command = typeof inp.command === 'string' ? inp.command : ''
              // `manual` and `output` come from a backend with no pollable shell
              // handle — Codex hands over what a long-running process printed
              // before the turn ended, because nothing more will arrive.
              const manual = inp.manual === true
              const seeded = typeof inp.output === 'string' ? inp.output : ''
              setBgTasks((prev) =>
                prev.some((t) => t.toolUseId === id)
                  ? prev
                  : [
                      ...prev,
                      {
                        toolUseId: id,
                        command,
                        description,
                        startedAt: Date.now(),
                        kind: manual ? 'manual' : 'task',
                        ...(manual ? { manual: true } : {}),
                        ...(seeded ? { output: seeded, outputAt: Date.now() } : {})
                      }
                    ]
              )
            } else if (
              name === 'Bash' &&
              typeof inp.command === 'string' &&
              isBackgrounded(inp.command)
            ) {
              // Backgrounded the old-fashioned way (`… &`). The shell returns
              // right away but the job keeps going, so without this it runs
              // invisibly — the "it's running in the background but you can't see
              // it" case. No handle to poll, so it's manual-dismiss only.
              const command = inp.command
              const dur = sleepDurationSec(command)
              const startedAt = Date.now()
              // A command that redirects to a file DOES have a handle after all:
              // the file. Tailing it gives the strip live output for a job that
              // would otherwise say there was nothing to read.
              const outputPath = redirectTarget(command)
              setBgTasks((prev) => [
                ...prev,
                {
                  toolUseId: id,
                  command,
                  description,
                  startedAt,
                  manual: true,
                  kind: 'manual',
                  ...(outputPath ? { outputPath } : {}),
                  // A sleep timer finishes at a known time; give it a small
                  // buffer, then it clears itself instead of piling up.
                  ...(dur != null ? { expiresAt: startedAt + dur * 1000 + 1500 } : {})
                }
              ])
            } else if (name === 'BashOutput' && typeof inp.bash_id === 'string') {
              pollTargets.current.set(id, inp.bash_id)
            } else if (name === 'TaskStop' && typeof inp.task_id === 'string') {
              const stopped = inp.task_id
              setBgTasks((prev) => prev.filter((t) => t.taskId !== stopped))
            } else if (name === 'KillShell' && typeof inp.shell_id === 'string') {
              const killed = inp.shell_id
              setBgTasks((prev) => prev.filter((t) => t.shellId !== killed))
            } else if (name === 'Monitor') {
              // Claude Code's Monitor tool: a long-running background watch that
              // is NOT a Bash job, so it wasn't tracked — which meant the idle
              // reaper (guarded on bgTasks.length) didn't know to spare the chat,
              // and the monitor died when you switched away. Track it so its own
              // work keeps the process resident. A non-persistent monitor ends at
              // its timeout and clears then; a persistent one runs until stopped,
              // so it has no expiry (and keeps the chat alive, as intended).
              const label =
                (typeof inp.description === 'string' && inp.description.trim()) || 'monitor'
              const startedAt = Date.now()
              const timeoutMs = typeof inp.timeout_ms === 'number' ? inp.timeout_ms : null
              const persistent = inp.persistent === true
              setBgTasks((prev) => [
                ...prev,
                {
                  toolUseId: id,
                  command: label,
                  description: label,
                  startedAt,
                  manual: true,
                  kind: 'task',
                  ...(!persistent && timeoutMs ? { expiresAt: startedAt + timeoutMs + 2000 } : {})
                }
              ])
            } else if (isSubAgentCall(name, inp)) {
              // A sub-agent just started. Its result block clears the pill.
              //
              // Both names: the tool was 'Task' and is now 'Agent', and a chat
              // resumed from an older session still replays the old one. Only
              // 'Task' was matched, so sub-agents spawned by any current build
              // never appeared in "Running in background" — the one place that
              // says work is still going after a turn ends.
              const label =
                (typeof inp.description === 'string' && inp.description.trim()) ||
                (typeof inp.subagent_type === 'string' && inp.subagent_type) ||
                'sub-agent'
              setRunningAgents((prev) => [
                ...prev,
                { toolUseId: id, label: String(label), startedAt: Date.now() }
              ])
            }
            // A tool this build has never seen. Usually nothing — the agent has many
            // tools and most need no special treatment here. But a tool we DO handle
            // getting renamed looks exactly like this and nothing else: no error, no
            // failed call, just a feature quietly ceasing to work. 'Task' became
            // 'Agent' and sub-agents stopped appearing in "Running in background" for
            // a whole release because nothing said so.
            //
            // Development only, once per name, with the input's keys — which is what
            // tells you whether the newcomer is a renamed old friend.
            if (import.meta.env.DEV && !KNOWN.has(name) && !warnedTools.has(name)) {
              warnedTools.add(name)
              console.warn(
                `[tool-canary] unrecognised tool "${name}" (inputs: ${Object.keys(inp).join(', ') || 'none'}). ` +
                  'If this is a renamed tool this file special-cases, update KNOWN_TOOLS and whatever matched the old name.'
              )
            }
            const diff = toolDiff(name, id, block.input)
            // A file the agent hands over is the point of the turn, not a step
            // in it: it gets a card you can click, here and on the phone, and
            // it survives in the transcript rather than living as a path
            // inside a collapsed tool row.
            const handedOver =
              name.endsWith('open_file') &&
              typeof (block.input as { path?: unknown })?.path === 'string'
                ? String((block.input as { path: string }).path)
                : null
            // A sub-agent's calls are its own: the chat's step is what its messages wait for (main/open-calls.ts).
            const own = !event.parent_tool_use_id
            if (own) openStepsRef.current.set(id, { name, detail: toolDetail(block.input) })
            if (own && openStepsRef.current.size === 1)
              setStep({ id, name, detail: toolDetail(block.input), since: Date.now(), from: Date.now() })
            if (routingTool(name)) routingPendingRef.current.add(id)
            const card: Item = diff
              ? { kind: 'diff', diff }
              : handedOver
                ? { kind: 'file', file: { id, path: handedOver } }
                : {
                    kind: 'tool',
                    tool: {
                      id,
                      name,
                      detail: toolDetail(block.input),
                      about: toolAbout(block.input),
                      route: routeOf(name, block.input),
                      ref: refOf(name, block.input),
                      ...(isStatusTool(name) && parseStatusCall(block.input)
                        ? { agentStatus: parseStatusCall(block.input)! }
                        : {}),
                      ...(routingTool(name) ? { outcome: 'pending' as const } : {})
                    }
                  }
            // Keyed on the tool_use id, so a backend that re-states a call it
            // already announced updates that card instead of drawing a second
            // one. (Codex re-emits a long-running command at the end of the turn
            // to mark it as background work.)
            setItems((prev) => {
              const at = prev.findIndex((it) => cardId(it) === id)
              if (at < 0) return [...prev, card]
              const next = [...prev]
              next[at] = card
              return next
            })
          }
        }
        // Finalize the streaming text message.
        const sid = streamingIdRef.current
        if (sid) {
          // Drop any pending rAF and write the COMPLETE streamed text here — this
          // is the authoritative final state, so a delta buffered but not yet
          // flushed at end-of-turn can't be lost.
          if (flushRafRef.current !== null) {
            cancelAnimationFrame(flushRafRef.current)
            flushRafRef.current = null
          }
          pendingTextRef.current = false
          const fullText = streamTextRef.current
          setItems((prev) =>
            prev.map((it) =>
              it.kind === 'msg' && it.msg.id === sid
                ? { ...it, msg: { ...it.msg, text: fullText, streaming: false } }
                : it
            )
          )
        }
        return
      }

      // Tool results (Bash output etc.) arrive as `user` events. Scan them for a
      // dev server the agent just started and offer a one-click preview.
      if (type === 'user') {
        const content = (event.message as { content?: unknown })?.content
        if (Array.isArray(content)) {
          for (const block of content as Record<string, unknown>[]) {
            if (block.type !== 'tool_result') continue
            const c = block.content
            const text =
              typeof c === 'string'
                ? c
                : Array.isArray(c)
                  ? (c as Record<string, unknown>[])
                      .map((p) => (typeof p.text === 'string' ? p.text : ''))
                      .join('\n')
                  : ''
            for (const port of extractPorts(text)) {
              useStore.getState().addPort(workspaceId, port)
            }
            // Same results carry the background-shell bookkeeping: the starting
            // Bash call answers with the shell's id, and a later BashOutput poll
            // says whether it has finished.
            const resultFor = typeof block.tool_use_id === 'string' ? block.tool_use_id : null
            if (resultFor) shellCallsRef.current.delete(resultFor)
            if (resultFor) {
              openStepsRef.current.delete(resultFor)
              const next = openStepsRef.current.entries().next().value
              setStep((st) =>
                st?.id !== resultFor ? st : next ? { id: next[0], ...next[1], since: Date.now(), from: st.from } : null
              )
            }
            // A Conductor routing result says whether it happened and names the agent it acted
            // on: the receipt reads both (a refused spawn created nothing, so no "Started").
            const named = agentIdOf(text)
            const isError = block.is_error === true
            if (resultFor && routingPendingRef.current.delete(resultFor)) {
              const renamed = named ? /"([^"]*)" to "[^"]*"\.?/.exec(text) : null
              setItems((prev) => {
                const at = prev.findIndex((it) => it.kind === 'tool' && it.tool.id === resultFor)
                if (at < 0) return prev
                const it = prev[at]
                if (it.kind !== 'tool' || !routingTool(it.tool.name)) return prev
                const next = [...prev]
                const { outcome, why } = outcomeOfResult(text, isError)
                next[at] = {
                  ...it,
                  tool: {
                    ...it.tool,
                    outcome,
                    why,
                    queued: outcome === 'ok' && /^Queued: /.test(text) ? true : undefined,
                    redirected:
                      outcome === 'ok' && routingTool(it.tool.name) === 'conductor_spawn_session' && isRedirectResult(text)
                        ? true
                        : undefined,
                    ref: named ? { ...it.tool.ref, chatId: named, from: renamed?.[1] } : it.tool.ref
                  }
                }
                return next
              })
            }
            if (resultFor) {
              // A screenshot tool's own picture, or one Claude's Read opened.
              // The Mac keeps a thumbnail beside the log under this same tool
              // id (see log.ts/attachments.ts) — attach the count to the tool
              // card that made the call so RemoteImages can fetch it.
              const imageCount = Array.isArray(c)
                ? (c as Record<string, unknown>[]).filter((p) => p.type === 'image').length
                : 0
              if (imageCount > 0) {
                setItems((prev) => {
                  const at = prev.findIndex((it) => it.kind === 'tool' && it.tool.id === resultFor)
                  if (at < 0) return prev
                  const next = [...prev]
                  const it = next[at]
                  if (it.kind === 'tool') next[at] = { ...it, tool: { ...it.tool, imageCount } }
                  return next
                })
              }
              // A sub-agent finished — drop its pill. Unless it only went to the
              // background: that result is "Async agent launched", and the agent
              // is working until its task_notification.
              if (/^Async agent launched/.test(text.trim()))
                setRunningAgents((prev) =>
                  prev.map((a) => (a.toolUseId === resultFor ? { ...a, background: true } : a))
                )
              else setRunningAgents((prev) => prev.filter((a) => a.toolUseId !== resultFor))
              // TaskCreate's result carries the assigned id ("Task #7 created…").
              // Re-key our provisional entry to it so later TaskUpdates land.
              const provisional = taskCreates.current.get(resultFor)
              if (provisional) {
                taskCreates.current.delete(resultFor)
                const m = text.match(/Task #?(\d+)/i)
                if (m) {
                  const next = new Map<string, TodoItem>()
                  for (const [k, v] of tasks.current) next.set(k === provisional ? m[1] : k, v)
                  tasks.current = next
                  taskStores.set(chatId, next) // keep the remount-survival copy current
                  syncTasks()
                }
              }
              const polled = pollTargets.current.get(resultFor)
              if (polled) {
                pollTargets.current.delete(resultFor)
                if (BG_DONE_RE.test(text)) {
                  setBgTasks((prev) => prev.filter((t) => t.shellId !== polled))
                } else {
                  // Keep the tail of what the agent last read, so opening the
                  // strip shows what the job is actually doing.
                  const tail = text.trim().slice(-4000)
                  if (tail)
                    setBgTasks((prev) => {
                      // Match on the shell handle when we managed to parse one
                      // out of the Bash result; with a single job in flight the
                      // poll can only be about that one, so don't lose the
                      // output just because the handle never parsed.
                      const byShell = prev.some((t) => t.shellId === polled)
                      return prev.map((t) =>
                        byShell
                          ? t.shellId === polled
                            ? { ...t, output: tail, outputAt: Date.now() }
                            : t
                          : prev.length === 1
                            ? {
                                ...t,
                                shellId: t.shellId ?? polled,
                                output: tail,
                                outputAt: Date.now()
                              }
                            : t
                      )
                    })
                }
              }
              setBgTasks((prev) =>
                prev.map((t) => {
                  if (t.toolUseId !== resultFor) return t
                  const next = { ...t }
                  if (!next.shellId) {
                    const m = text.match(BG_SHELL_ID_RE)
                    if (m) next.shellId = m[1]
                  }
                  if (!next.outputPath) {
                    const f = text.match(BG_OUTFILE_RE)
                    if (f) next.outputPath = f[1]
                  }
                  return next
                })
              )
            }
          }
        }
        return
      }

      // A /compact ran (the Conductor's, or one typed in any chat): its turn has no reply and
      // reuses the last turn's API time, so the result below would be taken for "never asked"
      // (the chat stayed working for good) or for an empty turn (sent /compact a second time).
      if (type === 'system' && event.subtype === 'status') {
        // Main keeps what it does now (shared/turn-phase.ts).
        return
      }
      if (type === 'system' && (event.subtype as string) === 'compact_boundary') {
        const trig = (event.compact_metadata as { trigger?: string } | undefined)?.trigger
        if (trig === 'manual') compactTurnRef.current = true
        return
      }
      if (type === 'result' && compactTurnRef.current) {
        compactTurnRef.current = false
        streamedThisTurnRef.current = false
        streamingIdRef.current = null
        setLiveTokens(null)
        setThinking(false)
        setGenerating(false)
        return
      }
      if (type === 'result') {
        // Not the turn we are waiting for, and nothing to show: the message in
        // flight has not been tried yet. Taking this for its empty answer sent
        // it a second time ("That message came through twice").
        const apiMs = event.duration_api_ms
        const neverAsked = typeof apiMs === 'number' && apiMs === apiMsRef.current
        if (typeof apiMs === 'number') apiMsRef.current = apiMs
        if (
          neverAsked &&
          !streamedThisTurnRef.current &&
          !event.is_error &&
          !interruptedRef.current &&
          !fromCutRun(cutIdRef.current, agentIdRef.current)
        )
          return
        const u = (event as { usage?: Record<string, number> }).usage
        if (u) {
          // Everything this turn processed — the dashboard's chart, not the meter.
          const total = processedTokens(u)
          const added = newTokens(u)
          if (total > 0) window.cove.eventsRecord?.('tokens', workspaceId, total)
          // Stamp the turn's own reply with what it cost — the per-turn badge — and
          // let the running total (computed from every stamped reply) pick it up.
          if (total > 0) {
            setItems((prev) => {
              let idx = -1
              for (let i = prev.length - 1; i >= 0; i--) {
                const it = prev[i]
                if (it.kind === 'msg' && it.msg.role === 'assistant' && !it.msg.system) {
                  idx = i
                  break
                }
              }
              if (idx < 0) return prev
              const next = [...prev]
              const it = next[idx]
              if (it.kind === 'msg')
                next[idx] = { ...it, msg: { ...it.msg, tokens: total, tokensNew: added } }
              return next
            })
          }
        }
        setLiveTokens(null)
        // A completed turn means the session genuinely works — clear the guard so
        // a future crash gets a resume-retry before falling back to fresh.
        resumeRetriedRef.current = false
        streamingIdRef.current = null
        // First turn is done: let the agent name the conversation, replacing the
        // opening-message placeholder. Skipped if the user already renamed it.
        if (!aiTitledRef.current) {
          aiTitledRef.current = true
          void nameConversation()
        }
        // A `result` marks the end of the turn (mid-turn messages steer the same
        // turn, so there's exactly one). Any message sent after this just starts a
        // fresh turn on its own. The end of a run cut for a message is not the end of the work.
        if (event.goes_on === true) {
          openStepsRef.current.clear()
          setStep(null)
          setRunningAgents((prev) => prev.filter((a) => a.background))
        } else if (!takingOverRef.current) {
          setThinking(false)
          setGenerating(false)
        }
        // NB: we deliberately do NOT clear runningAgents here. A sub-agent the
        // agent spawned can keep running after the turn ends (it will say so),
        // and clearing on turn-end hid that work. Pills clear when their own
        // result block arrives, on interrupt/exit, or when the next turn starts.
        // Surface a failed or empty turn. Without this the app silently swallows an
        // error result (usage limit, max turns, an execution/auth error) — so a
        // message like "continue" looks like it did nothing at all.
        const isError =
          (event.is_error as boolean) ||
          (typeof event.subtype === 'string' && event.subtype !== 'success')
        // A turn we cut short reports itself as an error; that's expected, not
        // something to put in front of the user.
        if (
          interruptedRef.current ||
          event.interrupted === true ||
          fromCutRun(cutIdRef.current, agentIdRef.current)
        ) {
          interruptedRef.current = false
          streamedThisTurnRef.current = false
          return
        }
        const sub = event.subtype as string | undefined
        const modelReason = [event.result, ...(Array.isArray(event.errors) ? event.errors : []), lastStderrRef.current]
          .filter((r): r is string => typeof r === 'string').find(isModelFailure)
        if (isError && modelReason) {
          // One visible failure, with an explicit repair action. Do not retry a
          // rejected model or treat it as an empty response worth resending.
          setAgentFailed(true)
          setAgentFailReason(modelReason)
          setRestarting(false)
          restartingRef.current = false
          streamedThisTurnRef.current = false
          return
        }
        const agentId = agentIdRef.current
        // Pending limit/auth handoffs MUST be checked before any auto-retry so a
        // quota-limited turn (which Antigravity reports as error_during_execution)
        // never sends a spurious "continue" onto the dying exhausted process.
        const emptyTurn = !streamedThisTurnRef.current && !event.is_error
        const action = resultErrorHandling({
          limitPending: limitPendingRef.current,
          authPending: authPendingRef.current,
          emptyTurn,
          sub,
          retriedEmptyTurn: retriedEmptyTurnRef.current,
          hasInFlight: !!inFlightSendRef.current,
          hasAgent: !!agentId
        })
        if (action === 'suppress-limit') {
          limitPendingRef.current = false
          streamedThisTurnRef.current = false
          return
        }
        if (action === 'suppress-auth') {
          authPendingRef.current = false
          streamedThisTurnRef.current = false
          return
        }
        if (action === 'retry-empty' && inFlightSendRef.current && agentId) {
          const again = inFlightSendRef.current
          retriedEmptyTurnRef.current = true
          window.cove.agentSend(agentId, again.text, again.images, again.replyTo, false, true)
          setGenerating(true)
          setThinking(true)
          return
        }
        if (action === 'retry-continue' && agentId) {
          retriedEmptyTurnRef.current = true
          window.cove.agentSend(agentId, 'continue', [], undefined, false, true)
          setGenerating(true)
          setThinking(true)
          return
        }
        if (isError || !streamedThisTurnRef.current) {
          // If the CLI wrote a real reason to stderr this turn — an org-access or
          // auth problem, a bad key — that's exactly what the user needs to see,
          // so show it verbatim instead of guessing with the generic note.
          const real = isError ? lastStderrRef.current : null
          const friendly = friendlyFailure(real)
          let note = friendly
            ? friendly
            : real
              ? real
              : `${agentName} ended the turn without a response. Try sending your message again.`
          if (!real && sub === 'error_max_turns')
            note = `${agentName} reached its step limit for this turn. Send “continue” to let it keep going.`
          else if (!real && sub === 'error_during_execution') {
            // Codex puts its actual reason in `result` — "stream disconnected",
            // a context limit, a rate limit — and this note used to discard it
            // and say "hit an error" for all of them. A user hitting the same
            // error "a lot" could not say which error, and nor could anyone
            // helping them, because the only string that answers that was
            // dropped right here.
            const said =
              typeof event.result === 'string' &&
              event.result.trim() &&
              event.result !== 'The turn failed.'
                ? ` — ${event.result.trim().slice(0, 300)}`
                : ''
            note = `${agentName} hit an error partway through this turn${said}. Send “continue” to retry.`
          }
          const errs = event.errors as unknown[] | undefined
          // The CLI's internal diagnostics ([ede_diagnostic] …) mean nothing to
          // the user; only attach error detail for cases where it's actionable,
          // and never when we already have the real stderr reason.
          const detail =
            !real && sub !== 'error_during_execution' && Array.isArray(errs) && errs.length
              ? ' (' +
                errs
                  .map((e) => (typeof e === 'string' ? e : JSON.stringify(e)))
                  .join('; ')
                  .slice(0, 200) +
                ')'
              : ''
          const noteText = `⚠ ${note}${detail}`
          // Offline: try again by itself as soon as the Mac is back on the network.
          if (friendly === NO_INTERNET_NOTE) retryWhenOnline(submitRef)
          setItems((prev) => {
            // Don't stack the same notice twice in a row. A flaky session can end
            // several turns the same empty way; one bubble reads as a state, a
            // column of identical bubbles reads as broken.
            const last = prev[prev.length - 1]
            if (last?.kind === 'msg' && last.msg.system && last.msg.text === noteText) {
              return prev
            }
            return [
              ...prev,
              {
                kind: 'msg',
                msg: {
                  id: `sys-${Date.now()}`,
                  at: Date.now(),
                  role: 'assistant',
                  text: noteText,
                  system: true
                }
              }
            ]
          })
        }
        streamedThisTurnRef.current = false
      }
    },
    // `provider` matters: this handler writes the session id the agent reports,
    // and the id is only resumable by the agent that issued it. Captured stale,
    // a Codex thread id gets filed under Claude and the next spawn resumes
    // nothing — `claude --resume` answers "No conversation found".
    [workspaceId, chatId, nameConversation, syncTasks, provider]
  )

  // The recap that re-seeds a session which lost its memory is built in main
  // (agent.ts), on the one path both this window and the phone take. It used to
  // be here, which meant a message sent from the phone — companion RPC → main →
  // agent, never through this component — arrived with no history at all.
  const sendToAgent = (
    id: string,
    text: string,
    images: { mediaType: string; data: string }[],
    replyTo?: { role: 'user' | 'assistant'; text: string },
    standalone?: boolean,
    silent?: boolean,
    msgId?: string,
    about?: { place?: number; held?: number }
  ): void => {
    // A new turn: forget any stderr reason from a previous failed one, so a
    // fresh error is described by fresh diagnostics, not a stale line.
    lastStderrRef.current = null
    window.cove.agentSend(id, text, images, replyTo, standalone, silent, msgId, about)
  }

  // The agent's lifecycle must not be tied to this callback's identity: the effect
  // below stops the claude process on teardown, so a re-created handleEvent (which
  // is what Fast Refresh hands us on every edit) would kill a generation mid-turn.
  const handleEventRef = useRef(handleEvent)
  useEffect(() => {
    handleEventRef.current = handleEvent
  }, [handleEvent])

  // True while this view is going away for good. Declared before the agent's effect, so on unmount
  // its cleanup runs first and the agent's cleanup can tell "the view closed" (hand a running turn
  // to main: agentRelease) from "the agent restarts" (a model or provider change: agentStop).
  const unmountingRef = useRef(false)
  useEffect(() => {
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
    }
  }, [])

  useEffect(() => {
    // Dormant: nothing to start. wake() clears the flag and bumps resetKey, which
    // re-runs this effect to do the actual spawn.
    if (suspendedRef.current) return
    let disposed = false
    let offEvent: (() => void) | undefined
    let offUser: (() => void) | undefined
    let offStderr: (() => void) | undefined
    let offExit: (() => void) | undefined
    let offResumeLost: (() => void) | undefined

    // A chat cuts its branch here, on the way to its first turn — not when it
    // was opened. The name comes from what was actually asked for, and a chat
    // that never sends anything never makes one. The agent's cwd is fixed for
    // the life of the process, so this has to settle BEFORE agentStart.
    void (async () => {
      const opening =
        itemsRef.current
          .filter((it) => it.kind === 'msg' && it.msg.role === 'user' && !it.msg.system)
          .map((it) => (it.kind === 'msg' ? it.msg.text : ''))
          .find((t) => t && t.trim()) ?? ''
      const cut = await useStore.getState().materializeBranch(workspaceId, chatId, opening)
      if (disposed) return
      // The chat's saved pick, read now: right after a switch of agent (a limit moving the chat
      // from Codex to Claude) the view still held the agent it left's pick, and Main started on
      // Claude's Default (Sonnet) with Opus saved (2026-12-21, "i click opus but it shows sonnet?").
      const saved = await window.cove.chatGetModel?.(chatId).catch(() => undefined)
      if (disposed) return
      if (saved !== undefined && saved !== chatModelRef.current) {
        chatModelRef.current = saved
        setChatModel(saved)
      }
      window.cove
        .agentStart({
          cwd: cut ?? cwd,
          workspaceId,
          chatId,
          resumeSessionId: resumeIdRef.current,
          browserProject,
          provider,
          permissionMode: useStore.getState().permissionMode,
          model: startModel(provider, undefined, chatModelRef.current ?? undefined, useStore.getState().model)
        })
        .then((id) => {
          if (disposed) {
            window.cove.agentStop(id, 'started after its chat view had moved on')
            return
          }
          agentIdRef.current = id
          cutIdRef.current = null
          apiMsRef.current = 0
          registerAgent(workspaceId, id)
          // A new process for this chat: whatever the last one did is history.
          // Its background tasks were its children and died with it; the new
          // process has none, so no pill of the old one may outlive it.
          setBgTasks([])
          setRunningAgents([])
          bgIdsKnownRef.current = false
          liveTasksRef.current = null
          setAgentFailed(false)
          setAgentFailReason(null)
          // Ready as soon as the process is up — in stream-json input mode claude
          // waits for the first user message before it emits anything.
          setReady(true)
          setRestarting(false)
          restartingRef.current = false
          // Asked before anything is sent: is this a turn that runs already, and in which step?
          const joining = window.cove.agentPhase?.(chatId)
          // Anything sent while there was no process goes out now (the first of
          // them carries the recap if this session came up without its memory).
          for (const q of pendingSendsRef.current.splice(0))
            sendToAgent(id, q.text, q.images, q.replyTo, false, q.silent, q.msgId, { place: q.place, held: q.held })
          let turnOver = false
          const returned = new Set<string>()
          let joined = false
          offEvent = window.cove.onAgentEvent(id, (e) => {
            if (!joined && !e.parent_tool_use_id) {
              if (e.type === 'result') turnOver = true
              const parts = (e.message as { content?: unknown } | undefined)?.content
              if (e.type === 'user' && Array.isArray(parts)) for (const p of parts) if (p?.tool_use_id) returned.add(p.tool_use_id)
            }
            handleEventRef.current(e)
          })
          void joining
            ?.then((info) => {
              joined = true
              if (!info?.inTurn || turnOver || disposed || agentIdRef.current !== id) return
              // What was said before this view came is not here: its end is no empty turn.
              streamedThisTurnRef.current = true
              turnSendsRef.current = joinedTurn(turnSendsRef.current)
              turnInFlightRef.current = true
              setGenerating(true)
              setJoinedAt(info.turnAt || null)
              const calls = info.calls.filter((c) => !returned.has(c.id))
              if (!calls.length || openStepsRef.current.size) return
              for (const c of calls) {
                openStepsRef.current.set(c.id, { name: c.name, detail: c.what })
                if (c.name === 'Bash') shellCallsRef.current.set(c.id, { command: c.what, startedAt: c.since })
              }
              const [first] = calls
              setStep({ id: first.id, name: first.name, detail: first.what, since: first.since, from: info.callsFrom })
            })
            .catch(() => undefined)
          // A prompt typed on the paired phone: show it here too, and treat the
          // turn as ours to render (generating/thinking, exactly like a local send).
          offUser = window.cove.onAgentUser?.(id, ({ id: messageId, text, imageCount, source, via }) => {
            setItems((prev) => [
              ...prev,
              {
                kind: 'msg',
                msg: {
                  id: messageId,
                  at: Date.now(),
                  role: 'user',
                  text,
                  ...(imageCount ? { imageCount } : {}),
                  ...(source ? { source, system: true } : {}),
                  ...(via ? { via } : {})
                }
              }
            ])
            const starts = !turnInFlightRef.current
            // Superagent's own words are not the person's to send again.
            if (source !== 'superagent')
              turnSendsRef.current = withSend(turnSendsRef.current, { text, images: [], partial: !!imageCount }, starts)
            else if (starts) turnSendsRef.current = []
            turnInFlightRef.current = true
            setGenerating(true)
            setThinking(true)
          })
          // Keep the CLI's real diagnostic around so a failed turn can quote it
          // instead of the generic note (see the result handler).
          offStderr = window.cove.onAgentStderr?.(id, (chunk) => {
            const line = meaningfulStderr(chunk)
            if (line) lastStderrRef.current = line
          })
          // main only emits agent:exit on a genuine unexpected exit (deliberate
          // stops and the resume→fresh retry are suppressed), so surface it.
          const died = (reason?: string): void => {
            // Only this chat's CURRENT agent may declare the chat dead.
            //
            // The subscription is scoped to one agent id, but everything it
            // sets is shared by the chat — and the reason arrives after an
            // async round-trip to main, so a process that exited before the
            // replacement started can still land after it. That put "This
            // session ended" over a conversation that was visibly working, and
            // clearing the banner when the new agent said hello did not help:
            // the stale exit simply arrived afterwards and raised it again.
            if (disposed || agentIdRef.current !== id) return
            const wasWorking = generatingRef.current
            setReady(false)
            setGenerating(false)
            setThinking(false)
            setRunningAgents([])
            // Stopped on purpose by the app (a removed Conductor's Main): asleep, like the idle
            // reaper's stop. No notice, no restart, no "carry on"; the next message wakes it.
            if (reason === 'stopped') {
              agentIdRef.current = null
              suspendedRef.current = true
              setSuspended(true)
              setRestarting(false)
              restartingRef.current = false
              return
            }
            // A session that was up and then went away is started again here,
            // not left under a banner for someone to find and press Retry on.
            // Unless only the person can fix it (Google's account check can fail
            // seconds after a start that looked fine): a restart hits the same wall.
            const personMustAct =
              !!reason && (/verify your account|not signed in|not installed/i.test(reason) || isModelFailure(reason))
            if (
              reason !== 'missing-cwd' &&
              !personMustAct &&
              everStartedRef.current &&
              autoRestartRef.current(wasWorking)
            )
              return
            setAgentFailed(reason === 'missing-cwd' ? 'missing-cwd' : true)
            setAgentFailReason(reason && reason !== 'missing-cwd' ? reason : null)
            setRestarting(false)
            restartingRef.current = false
            // If a message was in flight when the agent failed to start (for instance
            // right after switching to Antigravity), say why in the transcript so it is
            // never left silently unanswered.
            if (wasWorking && reason && reason !== 'missing-cwd' && !isModelFailure(reason)) {
              setItems((prev) => [
                ...prev,
                {
                  kind: 'msg',
                  msg: {
                    id: `sys-startfail-${Date.now()}`,
                    at: Date.now(),
                    role: 'assistant',
                    text: `⚠ ${reason}`,
                    system: true
                  }
                }
              ])
            }
          }
          // Resuming failed and a fresh session took its place. Main arms the
          // recap (it is the one path both this window and the phone send on);
          // this says so plainly, because a recap is not the same as Claude
          // actually remembering.
          const resumeLost = (): void => {
            if (disposed) return
            setItems((prev) =>
              // Guard against a double notice (event + catch-up both firing).
              prev.some((it) => it.kind === 'msg' && it.msg.id.startsWith('sys-resume-'))
                ? prev
                : [
                    ...prev,
                    {
                      kind: 'msg',
                      msg: {
                        id: `sys-resume-${Date.now()}`,
                        at: Date.now(),
                        role: 'assistant',
                        text:
                          '⚠ The earlier session could not be resumed, so this one starts fresh. ' +
                          'Your next message includes a short recap of the conversation above so ' +
                          `${agentName} can keep going — but details beyond that recap are gone.`,
                        system: true
                      }
                    }
                  ]
            )
          }
          offResumeLost = window.cove.onAgentResumeLost?.(id, resumeLost)
          offExit = window.cove.onAgentExit(id, () => {
            // The exit event carries no reason; main still knows one.
            void window.cove.agentDied?.(id).then((d) => died(d?.reason))
          })
          // A spawn failure — or a resume that was lost — can land before these
          // subscriptions exist. Ask whether we already missed either, or the chat
          // sits on "Working"/context-blind with no notice.
          void window.cove.agentDied?.(id).then((d) => {
            if (!disposed && d) died(d.reason)
          })
          void window.cove.agentResumeLostCheck?.(id).then((lost) => {
            if (!disposed && lost) resumeLost()
          })
        })
    })()

    return () => {
      disposed = true
      offResumeLost?.()
      offEvent?.()
      offUser?.()
      offStderr?.()
      offExit?.()
      if (agentIdRef.current) {
        // No UI change may stop a running turn: a view that goes away hands its agent to main,
        // which lets the turn finish (and save) and stops it after. A restart stops it now.
        if (unmountingRef.current && window.cove.agentRelease)
          window.cove.agentRelease(agentIdRef.current, 'chat view closed')
        else window.cove.agentStop(agentIdRef.current, 'chat view restarting')
      }
    }
    // model and provider are dependencies on purpose: changing either must restart the
    // agent or the picker silently does nothing to the conversation you are in. Model
    // resumes the same session, so context is kept; a provider change cannot — the other
    // agent's thread is not resumable — so the recap carries the conversation across.
    //
    // The permission mode is NOT one. It is a global setting, so it used to restart the
    // agent of EVERY open chat whenever it was changed in any one of them (or in Settings),
    // killing their background monitors and turns in progress. The chat where it is picked
    // restarts itself (pickMode → applyRespawn); the rest keep the mode they started with
    // until they next start.
  }, [cwd, workspaceId, chatId, registerAgent, resetKey, browserProject, model, provider])

  const wake = useCallback((): void => {
    if (!suspendedRef.current) return
    suspendedRef.current = false
    setSuspended(false)
    setResetKey((k) => k + 1)
  }, [])

  // Every workspace you visit stays mounted for the life of the app, and each
  // mounted chat holds a `claude -p` that idles on stdin forever — nothing ever
  // reclaims it. Left alone that's one resident process (and its ~150MB) per
  // project you so much as clicked on, which is how a long-running app ends up
  // with a dozen idle agents and a full swap file. So reap the process once a
  // backgrounded chat has sat idle: the transcript is React state and the session
  // id is persisted, so coming back is a --resume away.
  useEffect(() => {
    // Never reap a chat that has live background work (a Monitor, a long poll, a
    // running server the agent backgrounded). Reaping kills the claude process,
    // and those jobs are its children — so an unseen monitoring session used to
    // die 5 minutes after you switched away to work elsewhere. Its own work
    // keeps it resident; the reaper re-arms once the background pills clear.
    //
    // A sub-agent sent to the background is the same case and was missed: it
    // runs inside this process with no shell to show for it, so a chat that
    // ended its turn to wait for one was reaped five minutes later, the agent
    // died with it, and the report the chat was waiting on never came.
    if (visible || suspended || generating || thinking || bgTasks.length + bgAgents > 0) return
    const after = idleReapMs()
    if (after === null) return
    const timer = window.setTimeout(() => {
      const id = agentIdRef.current
      if (!id) return
      window.cove.agentStop(id, `chat off screen, asleep: idle ${Math.round(after / 60_000)} min`)
      agentIdRef.current = null
      setReady(false)
      suspendedRef.current = true
      setSuspended(true)
      // The reaped process is the only thing that could ever poll a backgrounded
      // shell to "done", so its pills can never clear on their own now. Drop them
      // — otherwise busy.background stays > 0, which pins this chat mounted for
      // the life of the app with a pill stuck on "running" forever.
      setBgTasks([])
    }, after)
    return () => window.clearTimeout(timer)
  }, [visible, suspended, generating, thinking, bgTasks.length, bgAgents])

  // Tell main whether this chat is on screen: an agent the person has open never goes to sleep,
  // even one no window owns (a Conductor agent docked beside Main; companion/reaper.ts).
  useEffect(() => {
    if (!chatId) return
    window.cove.agentOnScreen?.(chatId, visible)
    return () => window.cove.agentOnScreen?.(chatId, false)
  }, [chatId, visible])

  // Actually stop a background job. The app has no direct handle to a job the
  // agent backgrounded (a `&` job has none at all; a run_in_background one is a
  // shell only the agent's KillShell can reach), so we ask the agent to kill it —
  // it started it and can. Drops the pill either way; if the session is already
  // gone the job died with it. (The reliable, agent-free version is task #59.)
  const stopBgTask = (t: BackgroundTask): void => stopBgTasks([t])
  // One or several at once ("Stop duplicates", "Stop all"): ONE message to the
  // agent naming every task, so it does not run a turn per job.
  const stopBgTasks = (list: BackgroundTask[]): void => {
    if (list.length === 0) return
    setControlMenu(null)
    const gone = new Set(list.map((x) => x.toolUseId))
    setBgTasks((cur) => cur.filter((x) => !gone.has(x.toolUseId)))
    const id = agentIdRef.current
    if (!id) return // session gone → the job died with it; just cleared the pill
    const one = (t: BackgroundTask): string =>
      t.taskId
        ? `task ${t.taskId} (\`${t.command.slice(0, 160)}\`): stop it with TaskStop`
        : t.shellId
          ? `shell ${t.shellId} (\`${t.command.slice(0, 160)}\`): stop it with KillShell`
          : `\`${t.command.slice(0, 160)}\`: find its process and kill it (pkill/kill)`
    const instruction =
      list.length === 1
        ? `Stop the background job you started earlier, ${one(list[0])}. Then confirm in one short line that it's stopped.`
        : `Stop these ${list.length} background jobs you started earlier:\n` +
          list.map((t) => `- ${one(t)}`).join('\n') +
          `\nThen confirm in one short line that they are stopped.`
    const label =
      list.length === 1 ? list[0].description || bgLabel(list[0].command) : `${list.length} jobs`
    // Show a clean line in the chat so it's clear this was sent (the agent gets
    // the detailed instruction above).
    setItems((prev) => [
      ...prev,
      {
        kind: 'msg',
        msg: {
          id: `u-stop-${Date.now()}`,
          at: Date.now(),
          role: 'assistant',
          text: `⏹ Stopping background ${list.length === 1 ? 'job' : 'jobs'}: ${label}`,
          system: true
        }
      }
    ])
    window.cove.agentSend(id, instruction, [])
    setGenerating(true)
    setThinking(true)
  }

  // Stop a background sub-agent — from the phone's Running strip, which lists
  // them beside the shell jobs. Only the agent can stop its own sub-agent
  // (TaskStop), so ask it to, the way stopBgTask does for a job.
  const stopAgentRef = useRef<((toolUseId: string) => void) | null>(null)
  useEffect(() => {
    stopAgentRef.current = (toolUseId) => {
      const a = runningAgents.find((x) => x.toolUseId === toolUseId)
      if (!a) return
      setRunningAgents((prev) => prev.filter((x) => x.toolUseId !== toolUseId))
      const id = agentIdRef.current
      if (!id) return
      setItems((prev) => [
        ...prev,
        {
          kind: 'msg',
          msg: {
            id: `u-stop-${Date.now()}`,
            at: Date.now(),
            role: 'assistant',
            text: `⏹ Stopping background agent: ${a.label}`,
            system: true
          }
        }
      ])
      window.cove.agentSend(
        id,
        `Stop the background sub-agent "${a.label}" you started earlier` +
          (a.taskId ? ` (task ${a.taskId})` : '') +
          ' with TaskStop, then confirm in one short line that it has stopped.',
        []
      )
    }
  }, [runningAgents])

  // Main mirrors this small, non-secret status list to paired phones. Stop
  // requests come back to the same function as the desktop button, so both
  // surfaces have identical semantics.
  useEffect(() => {
    window.cove.bgSync(chatId, [
      ...bgTasks.map((t) => ({
        toolUseId: t.toolUseId,
        command: t.command,
        description: t.description,
        startedAt: t.startedAt,
        output: t.output,
        manual: t.manual,
        kind: t.kind ?? ('manual' as const)
      })),
      // Background sub-agents too, so the phone's Running strip shows them.
      ...runningAgents
        .filter((a) => a.background)
        .map((a) => ({
          toolUseId: a.toolUseId,
          command: a.label,
          description: `Agent: ${a.label}`,
          startedAt: a.startedAt,
          kind: 'agent' as const
        }))
    ])
  }, [chatId, bgTasks, runningAgents])
  useEffect(
    () =>
      window.cove.onBgStop((p) => {
        if (p.chatId !== chatId) return
        const task = bgTasksRef.current.find((t) => t.toolUseId === p.toolUseId)
        if (task) stopBgTask(task)
        else stopAgentRef.current?.(p.toolUseId)
      }),
    [chatId]
  )

  /**
   * A turn that finished while you were elsewhere leaves something to read.
   *
   * "Elsewhere" is either another conversation or another app — a reply that
   * lands while you are watching it arrive is not unread. The notification
   * already tells you it finished; this is what is still true tomorrow morning.
   */
  const markUnread = useStore((s) => s.markUnread)
  const markRead = useStore((s) => s.markRead)
  const wasWorking = useRef(false)
  useEffect(() => {
    const working = generating || thinking
    if (wasWorking.current && !working) {
      if (!visible || !document.hasFocus()) markUnread(chatId)
    }
    wasWorking.current = working
  }, [generating, thinking, visible, chatId, markUnread])
  // Looking at it is reading it — including coming back to the window.
  useEffect(() => {
    if (!visible) return
    const clear = (): void => {
      // Not one you marked unread on purpose: that waits until you open it again.
      if (document.hasFocus() && !useStore.getState().heldUnread[chatId]) markRead(chatId)
    }
    clear()
    window.addEventListener('focus', clear)
    return () => window.removeEventListener('focus', clear)
  }, [visible, chatId, markRead])

  // Publish what this chat has in flight, so an app-wide action (installing an
  // update quits the app, which kills every agent) can warn before discarding it.
  // Conductor's published result owns every visible status, including the live line.
  // Local generating/thinking still drive stream assembly and retries, never a second verdict.
  const [publishedStatus, setPublishedStatus] = useState<ConductorSession | null | undefined>()
  useEffect(() => {
    let alive = true
    let revision = 0
    const load = (): void => {
      const requested = ++revision
      void window.cove
        .conductorGet(workspaceId)
        .then((state) => {
          if (alive && requested === revision)
            setPublishedStatus(state?.sessions.find((s) => s.chatId === chatId) ?? null)
        })
        .catch(() => undefined)
    }
    const off = window.cove.onConductorChanged((p) => {
      if (p.workspaceId === workspaceId) load()
    })
    load()
    return () => {
      alive = false
      off()
    }
  }, [workspaceId, chatId])
  // A turn this view never saw start (it was opened, or let go and opened again, while main ran it): only an
  // agent has a published status, so a Conductor's own chat looked idle through it.
  const [mainTurn, setMainTurn] = useState(false)
  const mainTurnRef = useRef(false)
  mainTurnRef.current = mainTurn
  useEffect(() => {
    setMainTurn(false)
    if (generating || !visible) return
    let alive = true
    const look = (): void =>
      void window.cove
        .agentPhase?.(chatId)
        .then((info) => {
          if (!alive) return
          setMainTurn(!!info?.inTurn)
          setJoinedAt((info?.inTurn && info.turnAt) || null)
        })
        .catch(() => undefined)
    look()
    const off = visiblePoll(look, 2000)
    return () => {
      alive = false
      off()
    }
  }, [generating, visible, chatId])
  const localStatus = agentStatus({
    closed: false,
    approval: !!myGuardrailAsk || myKeyAsks.length > 0,
    ask: false,
    // `working`: main started this turn (an app being built), and this view has not joined it.
    generating: generating || mainTurn || !!working,
    background: bgTasks.length + bgAgents,
    subAgents: bgAgents,
    polls: bgTasks.map((t) => pollOf({ description: t.description, command: t.command })).filter((p): p is Poll => !!p)
  })
  const visibleStatus =
    publishedStatus === undefined
      ? null
      : (publishedStatus ?? {
          status: 'idle' as const,
          state: localStatus.state,
          stateWhy: localStatus.why
        })
  const visiblyWorking = visibleStatus?.state === 'working'
  // Work main sees running for this agent (its live task list, the same the cards' mini row shows)
  // that this view never saw start: it was opened after the agent started it. Shown in the strip
  // too, so the opened agent and its card say the same.
  const extraRuns = useMemo((): RunningItem[] => {
    const pub = publishedStatus?.running ?? []
    if (!pub.length) return []
    return pub.filter(
      (r) =>
        !runningAgents.some((a) => !!r.toolUseId && a.toolUseId === r.toolUseId) &&
        !bgTasks.some(
          (t) => (!!r.toolUseId && t.toolUseId === r.toolUseId) || (!!t.taskId && t.taskId === r.id)
        )
    )
  }, [publishedStatus, runningAgents, bgTasks])
  runsLiveRef.current = { agents: runningAgents, tasks: bgTasks, extra: extraRuns }
  const workingLabel = visibleStatus ? stateLabel(visibleStatus) : ''
  const setBusy = useStore((s) => s.setBusy)
  const clearBusy = useStore((s) => s.clearBusy)
  // What this chat is at, in a line, for a warning that names what a restart
  // would stop: the step under way, or the reply as far as it has got, rather
  // than "the agent is replying" three times over.
  const [doing, liveStep] = useMemo((): [string | undefined, string | undefined] => {
    if (!(generating || thinking)) return [undefined, undefined]
    // The last stretch is enough: liveLine only reads this turn.
    const entries: LiveEntry[] = []
    for (const it of items.slice(-40)) {
      if (it.kind === 'msg') {
        if (it.msg.system) continue
        if (it.msg.role === 'user') entries.push({ kind: 'user' })
        else if (it.msg.text) entries.push({ kind: 'say', text: it.msg.text })
      } else if (it.kind === 'tool') {
        const { verb } = toolLabel(it.tool.name)
        // A file name is worth showing ("Editing Sidebar.tsx"); a command line is not.
        const target = /^[\w.@-]+\.[\w]+$/.test(it.tool.detail) ? it.tool.detail : undefined
        entries.push({ kind: 'tool', verb, about: it.tool.about, target })
      } else if (it.kind === 'diff') {
        entries.push({ kind: 'tool', verb: 'Editing', target: it.diff.file.split('/').pop() })
      } else if (it.kind === 'thinking') entries.push({ kind: 'think' })
    }
    return [liveLine(entries), stepLine(entries)]
  }, [items, generating, thinking])
  useEffect(() => {
    bgTasksRef.current = bgTasks
    // Background sub-agents count as background work too: this number is what
    // keeps a hidden chat mounted, and unmounting it stops its process.
    setBusy(chatId, {
      generating: visiblyWorking,
      turnActive: generating || thinking,
      doing,
      step: liveStep,
      background: bgTasks.length + bgAgents,
      // Named, so a warning that restarting stops them can say what they are.
      what: [
        ...bgTasks.map((t) => t.description || t.command.split('\n')[0].slice(0, 80)),
        ...runningAgents.filter((a) => a.background).map((a) => a.label)
      ]
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chatId, visiblyWorking, generating, thinking, doing, liveStep, bgWhat, bgAgents, setBusy])
  useEffect(() => () => clearBusy(chatId), [chatId, clearBusy])

  // A loop round main wants sent from here, as if typed: this view owns the
  // chat's agent, its recap and its retries. Busy while the agent is mid-restart
  // — main holds the round and asks again.
  useEffect(() => {
    return window.cove.onLoopRound(({ chatId: forId, text, nonce }) => {
      if (forId !== chatId) return
      const id = agentIdRef.current
      const canSend = id ? readyRef.current : suspendedRef.current
      window.cove.loopRoundReply(nonce, canSend ? 'taken' : 'busy')
      if (canSend) submitRef.current?.(text, [], { files: [], reply: null, keepComposer: true })
    })
  }, [chatId])

  // Drives the sidebar dot: full while this project has a live claude process,
  // half once it doesn't (reaped while idle, or torn down when the chat closes).
  const setAgentLive = useStore((s) => s.setAgentLive)
  useEffect(() => {
    setAgentLive(workspaceId, chatId, ready && !suspended)
  }, [workspaceId, chatId, ready, suspended, setAgentLive])
  useEffect(
    () => () => setAgentLive(workspaceId, chatId, false),
    [workspaceId, chatId, setAgentLive]
  )

  // Auto-scroll only when the user is already near the bottom, so scrolling up
  // to read scrollback isn't interrupted. Coalesced onto rAF: reading
  // scrollHeight right after React commits forces a synchronous reflow of the
  // whole transcript, and doing that per stream-flush doubled the layout work —
  // one scroll per painted frame is all a human can see anyway. Skipped
  // entirely for background (hidden) chats, where scrolling a display:none
  // transcript is pure waste.
  const scrollRafRef = useRef<number | null>(null)
  useEffect(() => {
    if (!atBottom || !visible) return
    if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current)
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null
      scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
    })
    return () => {
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current)
        scrollRafRef.current = null
      }
    }
  }, [items, thinking, atBottom, visible])

  // Track the composer's width so the placeholder can shed its hints before
  // they wrap. Observing the textarea itself keeps this correct under both
  // window resizes and the draggable chat/browser split.
  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0
      setNarrowComposer(w > 0 && w < 400)
      setTinyComposer(w > 0 && w < 150)
      // A different width wraps the text differently.
      fitInput(el)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Only a scroll somebody asked for leaves the bottom: the person's wheel, touch, keys or
  // scrollbar, or a jump the app makes on purpose (Show in chat, a request scrolled into view).
  // Everything else that moves scrollTop while the view is pinned is the content moving under
  // it: the whole transcript replacing the last few items it drew first, rows measuring, the
  // virtualizer's own size corrections. Those used to read as "scrolled up", unpinned the view,
  // and a Conductor (1,500 rows) opened 140,000 px above its newest message (2026-11-30).
  /** Where the person left a chat they had scrolled up in, for when it shows again. */
  const keptTopRef = useRef<number | null>(null)
  /** The same place as a message and how far into it: `top` is another place once older history
   *  has landed above it (scrolled up before the whole chat was read). */
  const keptRowRef = useRef<{ key: string; into: number } | null>(null)
  const keepPlace = (el: HTMLElement): void => {
    keptTopRef.current = el.scrollTop
    keptRowRef.current = rowAtRef.current(el.scrollTop)
  }
  const rowAtRef = useRef<(top: number) => { key: string; into: number } | null>(() => null)
  const onScroll = (): void => {
    const el = scrollRef.current
    if (!el) return
    const left = el.scrollHeight - el.scrollTop - el.clientHeight
    const near = left < 80
    setNearEnd(near)
    // Going up lets go of the end at once, not after 80 px: with an agent writing, each new word
    // pulled a gentle scroll back down, so the chat could not be left at all (2026-12-30).
    const leaving = left > 0.5 && performance.now() < goingUpUntilRef.current
    if (near && !leaving) {
      keptTopRef.current = null
      atBottomRef.current = true
      setAtBottom(true)
      return
    }
    // A hidden chat's scroller reports nothing worth keeping.
    if (!visible || el.clientHeight === 0) return
    if (performance.now() < intentUntilRef.current) {
      keepPlace(el)
      atBottomRef.current = false
      setAtBottom(false)
      return
    }
    if (atBottomRef.current) el.scrollTop = el.scrollHeight
    else keepPlace(el)
  }
  const goingUp = (up: boolean): void => {
    goingUpUntilRef.current = up ? performance.now() + 500 : 0
  }
  const userScroll = (): void => markIntent()
  const userWheel = (e: React.WheelEvent): void => {
    markIntent()
    if (e.deltaY) goingUp(e.deltaY < 0)
  }
  const userScrollKey = (e: React.KeyboardEvent): void => {
    if (!/^(PageUp|PageDown|Home|End|ArrowUp|ArrowDown| )$/.test(e.key)) return
    markIntent()
    goingUp(/^(PageUp|Home|ArrowUp)$/.test(e.key) || (e.key === ' ' && e.shiftKey))
  }
  // Dragging the scrollbar, or selecting text past the edge: as long as the button is down.
  const userScrollDown = (): void => {
    markIntent(Number.MAX_SAFE_INTEGER / 2)
    const up = (): void => {
      intentUntilRef.current = performance.now() + 300
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const scrollToBottom = (): void => {
    const el = scrollRef.current
    markIntent(1000)
    goingUp(false)
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
    setAtBottom(true)
  }
  scrollToBottomRef.current = scrollToBottom

  // Cleared from the sidebar menu: drop everything and go dormant — the next
  // message starts a fresh session with no carried context.
  useEffect(() => {
    const onCleared = (e: Event): void => {
      const detail = (e as CustomEvent).detail as { chatId: string }
      if (detail.chatId !== chatId) return
      if (agentIdRef.current) {
        window.cove.agentStop(agentIdRef.current, 'chat cleared')
        agentIdRef.current = null
      }
      stopLoop()
      hydratedRef.current = false
      transcriptWriter.current = null
      setItems([])
      void window.cove
        .chatLoadSnapshot(chatId)
        .then(({ revision }) => {
          transcriptWriter.current = makeWriter([], revision)
          hydratedRef.current = true
        })
        .catch((error) => setPersistenceError(error.message))
      tasks.current.clear()
      useStore.getState().clearTodos(chatId)
      resumeIdRef.current = null
      setReady(false)
      suspendedRef.current = true
      setSuspended(true)
    }
    window.addEventListener('cove:chat-cleared', onCleared)
    return () => window.removeEventListener('cove:chat-cleared', onCleared)
  }, [chatId, workspaceId, stopLoop])

  // Messages injected from toolbar actions (e.g. the Skills panel) in Easy mode.
  useEffect(() => {
    const onInjected = (e: Event): void => {
      const detail = (e as CustomEvent).detail as { workspaceId: string; text: string }
      if (detail.workspaceId !== workspaceId || !focused) return
      // The chat owns its agent process — and may have reaped it while it sat in
      // the background — so delivery happens here rather than through a cached id.
      if (agentIdRef.current) window.cove.agentSend(agentIdRef.current, detail.text)
      else {
        pendingSendsRef.current.push({ text: detail.text, images: [], held: stopPlaceRef.current + 0.5 })
        wake()
      }
      setItems((prev) => [
        ...prev,
        {
          kind: 'msg',
          msg: { id: `u-${Date.now()}`, at: Date.now(), role: 'user', text: detail.text }
        }
      ])
      setThinking(true)
      setGenerating(true)
    }
    window.addEventListener('cove:easy-user-message', onInjected)
    return () => window.removeEventListener('cove:easy-user-message', onInjected)
  }, [workspaceId, wake, visible])

  const submitRef = useRef<
    | ((
        t: string,
        images?: PendingImage[],
        opts?: {
          files?: { path: string; name: string }[]
          reply?: { role: 'user' | 'assistant'; text: string } | null
          keepComposer?: boolean
        }
      ) => void)
    | null
  >(null)

  const submit = (
    text: string,
    images: PendingImage[] = [],
    // A queued message replays with the files/reply captured when it was held,
    // not whatever the composer holds now (it was cleared). Absent for the
    // normal path, which reads live composer state exactly as before.
    opts?: {
      files?: { path: string; name: string }[]
      reply?: { role: 'user' | 'assistant'; text: string } | null
      /** This text didn't come from the composer (a choice answer, a
       *  "work on this" card) — leave whatever you're mid-typing there,
       *  attachments and all, alone. Answering a choice used to wipe out a
       *  draft and its attachments because this always cleared them, on the
       *  assumption every send originated from the composer itself. */
      keepComposer?: boolean
      held?: number
    }
  ): void => {
    const id = agentIdRef.current
    const files = opts?.files ?? pendingFiles
    if (!text && images.length === 0 && files.length === 0) return
    // A file open in the editor is written before the agent hears anything, so
    // it works from what you see, not from the last save.
    window.dispatchEvent(new Event('cove:flush-edits'))
    // Cannot send to a folder that was moved or deleted.
    if (agentFailed === 'missing-cwd') return
    // While restarting (provider/model/account switch, interrupt) or after a
    // recoverable startup failure, queue this message for the incoming session
    // rather than dropping it or sending it to the outgoing process.
    const queueForRestart = restartingRef.current || agentFailed === true
    if (!queueForRestart) {
      if (id && !ready) return
      if (!id && !suspendedRef.current) return // already spawning; drop rather than double-send
    }
    // /loop — Superagent's in-chat loop, like the terminal: re-run this prompt in
    // this conversation until you stop. Intercept it here so the literal command
    // is never sent to Claude as a message.
    // Main runs it (main/loops.ts) and sends each round back here to submit.
    if (isLoopCommand(text)) {
      const typed = text
      setInput('')
      void window.cove.loopCommand(chatId, typed).then((said) => {
        // A loop that started says so twice already: its first round lands
        // straight away as a bubble with the prompt, and the loop bar holds it
        // on top. A third copy as a line here was the one too many. Stop,
        // pause and usage still answer here; the phone still gets the line.
        if (!said || said.startsWith('🔁')) return
        setItems((prev) => [
          ...prev,
          {
            kind: 'msg',
            msg: {
              id: `sys-${Date.now()}`,
              at: Date.now(),
              role: 'assistant',
              text: said,
              system: true
            }
          }
        ])
      })
      return
    }
    // Slash commands in a Conductor's box (shared/conductor-slash.ts): /compact is a real compact
    // (main sends it bare, no state block in front); /clear, /help and the rest are answered here
    // and never sent to the model as text.
    if (conductorMain && images.length === 0 && files.length === 0) {
      const slash = parseConductorSlash(text)
      const say = (line: string): void =>
        setItems((prev) => [
          ...prev,
          {
            kind: 'msg',
            msg: { id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, at: Date.now(), role: 'assistant', text: line, system: true }
          }
        ])
      if (slash?.kind === 'local') {
        if (!opts?.keepComposer) setInput('')
        say(slash.reply)
        return
      }
      if (slash?.kind === 'compact' && turnInFlightRef.current) {
        // Mid-turn: wait for the turn to end (a bare command cannot be an interjection).
        if (!opts?.keepComposer) setInput('')
        setCompactQueued(true)
        say(COMPACT_QUEUED_NOTICE)
        return
      }
      if (slash?.kind === 'compact') text = compactText(slash)
    }
    // Sent while a turn is already running — this is a mid-task interjection.
    // Read the ref, not `generating`: two messages fired in the same tick would
    // both see the stale state and race. Mark a turn in flight right now so the
    // next one this tick is correctly treated as an interjection.
    const interjecting = turnInFlightRef.current
    turnInFlightRef.current = true
    const reply = opts && 'reply' in opts ? opts.reply : replyTarget
    if (!opts?.keepComposer) setReplyTarget(null)
    // Name an untitled chat after its opening message, so the sidebar list is
    // scannable without the user having to name anything.
    if (text.trim() && items.length === 0) {
      // Provisional, so the sidebar isn't blank while the turn runs; the agent
      // replaces it with a real summary once it has something to summarize.
      // Only for a chat with no name: one the user named before saying
      // anything keeps it, and is not renamed after the turn either.
      const title = text.trim().replace(/\s+/g, ' ').slice(0, 60)
      const named = !!useStore.getState().chats[workspaceId]?.find((c) => c.id === chatId)?.title
      if (!named) {
        placeholderTitleRef.current = title
        aiTitledRef.current = false
        useStore.getState().touchChat(workspaceId, chatId, { title })
        void window.cove.chatUpdate(chatId, { title, onlyIfTitle: null }).then((written) => {
          if (written) return
          // It had a name after all (given on the phone, say): that one stands.
          placeholderTitleRef.current = null
          aiTitledRef.current = true
          void useStore.getState().refreshChats()
        })
      } else aiTitledRef.current = true
    }
    // Show the message and clear the composer right away.
    const msgId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setItems((prev) => [
      ...prev,
      {
        kind: 'msg',
        msg: {
          id: msgId,
          at: Date.now(),
          role: 'user',
          text: withFileNames(text, files),
          images: images.length ? images.map((im) => im.url) : undefined,
          replyTo: reply ?? undefined
        }
      }
    ])
    if (!opts?.keepComposer) {
      setInput('')
      setPendingImages([])
      setPendingFiles([])
      setPendingAgents([])
      if (inputRef.current) inputRef.current.style.height = 'auto'
    }
    // The quote itself is main's job (see replyPrefix in agent.ts), so the phone
    // and this window say the same thing to the agent and both record the same
    // clean text beside it. What travels from here is `reply`, not a prefix.
    let agentText = withFilePaths(text, files)
    const asWritten = agentText
    // Forward every message to Claude the instant you send it — even mid-turn. It
    // reaches Claude's stdin while it's working (verified), but Claude can still
    // deprioritize a bare interjection when it's mid-task. Flag it explicitly so it
    // stops at the next step, takes the new instruction into account, and doesn't
    // just barrel on to finish what it was doing. Only the wrapper is sent — the
    // chat still shows your clean message.
    // The words, and why they differ per agent: shared/interjection.ts.
    if (interjecting && text.trim()) agentText = interjectionNote(provider) + agentText
    // Only reset the "did this turn produce anything" flag when starting a fresh
    // turn — a mid-turn interjection is part of the turn already in progress.
    if (!interjecting) streamedThisTurnRef.current = false
    // Clear stale sub-agent pills at the START of a fresh turn, not the end of the
    // last one: the agent can leave builders/sub-agents running past a turn (it
    // says so — "running now, I'll pick up as each finishes"), and sweeping them
    // when the turn ended hid genuinely-running work. They persist now until you
    // send the next message.
    // Background sub-agents stay: they're still working, and their own
    // notification clears them.
    if (!interjecting) setRunningAgents((prev) => prev.filter((a) => a.background))
    const payload = images.map((im) => ({ mediaType: im.mediaType, data: im.data }))
    const sent: TurnSend = { text: asWritten, images: payload, replyTo: reply ?? undefined }
    turnSendsRef.current = withSend(turnSendsRef.current, sent, !interjecting)
    // Main may run a turn this view has not joined. Asked before the message goes, so the answer is
    // about before it (`mainTurn` is up to two seconds old: a turn just over would still count).
    if (!interjecting)
      void window.cove
        .agentPhase?.(chatId)
        .then((info) => {
          if (info?.inTurn && turnSendsRef.current[0] === sent) turnSendsRef.current = joinedTurn(turnSendsRef.current)
        })
        .catch(() => undefined)
    setSwitchOffer(null)
    if (!interjecting) {
      inFlightSendRef.current = { text: agentText, images: payload, replyTo: reply ?? undefined }
      retriedEmptyTurnRef.current = false
    } else if (inFlightSendRef.current && !streamedThisTurnRef.current) {
      // Part of the same burst: nothing has come back yet, so an empty-turn
      // retry must carry this message too, not just the first.
      const cur = inFlightSendRef.current
      inFlightSendRef.current = {
        ...cur,
        text: [cur.text, agentText].filter(Boolean).join('\n\n'),
        images: [...cur.images, ...payload]
      }
    }
    // A better account is free again: take it now, at the start of a new turn,
    // unless anything still runs in the background (a restart would end it).
    const back = pendingSwitchBackRef.current
    const backgroundBusy = bgTasks.length > 0 || runningAgents.some((a) => a.background)
    if (queueForRestart) {
      // A bare "stop" between two runs is a Stop: main hears it now, and the next run reads the word.
      const stops = !payload.length && !files.length && saysStop(text)
      if (stops) void window.cove.agentHardInterrupt?.('', false, undefined, { why: 'typed-stop', chatId })
      // Told to main now: the next run may be up before this window hears of a Stop on the phone.
      if (opts?.held === undefined) window.cove.agentWrote?.(msgId)
      pendingSendsRef.current.push({
        text: agentText,
        images: payload,
        replyTo: reply ?? undefined,
        msgId,
        held: opts?.held ?? stopPlaceRef.current + 0.5,
        stops
      })
      if (agentFailed === true) retry()
      else if (suspendedRef.current) wake()
    } else if (id && back && !interjecting && !backgroundBusy) {
      pendingSwitchBackRef.current = null
      applySwitchBack(back, { text: agentText, images: payload, replyTo: reply ?? undefined, msgId })
    } else if (id) {
      sendToAgent(id, agentText, payload, reply ?? undefined, !!opts?.keepComposer, undefined, msgId, { held: opts?.held })
    } else {
      // First message of a dormant chat: this is the moment the session starts.
      pendingSendsRef.current.push({
        text: agentText,
        images: payload,
        replyTo: reply ?? undefined,
        msgId,
        held: opts?.held ?? stopPlaceRef.current + 0.5
      })
      wake()
    }
    setThinking(true)
    setGenerating(true)
  }

  /**
   * Stop what the agent is doing right now — even inside a long tool call —
   * and pick up from the same session. Sending to stdin only reaches Claude
   * between steps, so a message during a 15-minute deploy waited for the
   * deploy; this signals the process instead and resumes with --resume, so
   * nothing about the conversation is lost.
   */
  const interruptNow = useCallback(
    async (
      thenSend?: { text: string; images: { mediaType: string; data: string }[]; msgId?: string },
      // Also without a message of its own: main carries along what was sent and never answered.
      takingOver = !!thenSend,
      why: CutWhy = 'stop'
    ): Promise<void> => {
      const id = agentIdRef.current
      const cutId = cutIdRef.current
      const waited = !takingOver && restartingRef.current && pendingSendsRef.current.length > 0
      if (!takingOver) {
        // Between two runs the next one would start with this: "carry on", mostly.
        if (restartingRef.current) takeBackWaiting()
      }
      if (cutId !== null && fromCutRun(cutId, id)) {
        // A second one while this one ends: its message joins, or Stop takes back what waits.
        if (!takingOver) takeBackWaiting()
        takingOverRef.current = takingOver
        setThinking(takingOver)
        setGenerating(takingOver)
        const how = await window.cove.agentHardInterrupt?.(cutId, takingOver, thenSend, { why, chatId })
        if (!thenSend || how?.took || how?.stopped) return
        const up = agentIdRef.current
        if (up && up !== cutId) window.cove.agentSend(up, thenSend.text, thenSend.images, undefined, undefined, undefined, thenSend.msgId)
        else pendingSendsRef.current.push({ ...thenSend, held: stopPlaceRef.current + 0.5 })
        return
      }
      if (!id) {
        // Main hears it also when nothing waits here yet: a sign-in may be under repair.
        if (!waited && !restartingRef.current && !mainTurnRef.current) return
        void window.cove.agentHardInterrupt?.('', false, undefined, { why, chatId })
        setThinking(false)
        setGenerating(false)
        return
      }
      cutIdRef.current = id
      const cutStep = stepRef.current
      const cutCommand = cutStep && (shellCallsRef.current.get(cutStep.id)?.command ?? `${cutStep.name} ${cutStep.detail}`)
      shellCallsRef.current.clear()
      interruptedRef.current = true
      // With a message to take over the chat stays at work, or Esc and Stop did nothing until the next
      // run was up (about 2 s).
      takingOverRef.current = takingOver
      setThinking(takingOver)
      setGenerating(takingOver)
      openStepsRef.current.clear()
      setStep(null)
      setRunningAgents([])
      setBgTasks([])
      const how = await window.cove.agentHardInterrupt?.(id, takingOver, thenSend, {
        why,
        // The run may be gone already (an account or model switch): main marks the chat then.
        chatId,
        ...(conductorMainRef.current && takingOver && cutCommand ? { step: cutCommand } : {})
      })
      if (how?.stopped) takeBackWaiting()
      else if (thenSend && !how?.took) pendingSendsRef.current.push({ ...thenSend, held: stopPlaceRef.current + 0.5 })
      const goesOn = takingOver && !how?.stopped
      takingOverRef.current = false
      // An account switch that was due has started the next run already: a second start would end it, and what it was given.
      const replaced = !!agentIdRef.current && agentIdRef.current !== id
      if (!replaced) {
        agentIdRef.current = null
        setReady(false)
        setRestarting(true)
        restartingRef.current = true
      }
      setItems((prev) => [
        ...prev,
        {
          kind: 'msg',
          msg: {
            id: `sys-${Date.now()}`,
            at: Date.now(),
            role: 'assistant',
            text: goesOn ? PAUSED_LINE : STOPPED_LINE,
            system: true
          }
        }
      ])
      if (replaced) return
      // Respawn against the same session; queued sends flush once it's up.
      suspendedRef.current = true
      setSuspended(true)
      wake()
      if (goesOn || pendingSendsRef.current.length) {
        setThinking(true)
        setGenerating(true)
      } else if (how?.stopped) {
        setThinking(false)
        setGenerating(false)
      }
    },
    [wake, chatId, takeBackWaiting]
  )

  /** The step that cannot give way to a message without ending background work (StepWaiting says so). */
  const [waitsForStep, setWaitsForStep] = useState<string | null>(null)
  /** The step that acts on an agent and is finished first (`acting`). */
  const [finishesStep, setFinishesStep] = useState<string | null>(null)
  /** The answer being made way for, and for which step: asked again meanwhile, it is the same one. */
  const answeringRef = useRef<{ step?: string; done: Promise<boolean> } | null>(null)
  /** The early move under way (up to 3 s), and for which step. */
  const movingRef = useRef<{ step: string; done: Promise<boolean> } | null>(null)
  /**
   * What waits is read without losing work. A Conductor's step moves to the background and runs on. One
   * that cannot move is ended: alone while anything runs in the background (that dies with the process),
   * else with the run. When ending it alone is not possible the message waits. True: ask again later.
   */
  const answerNow = async (why: CutWhy): Promise<boolean> => {
    const id = agentIdRef.current
    const at = stepRef.current
    if (!id || cutIdRef.current === id) return false
    const busy = answeringRef.current
    if (busy) {
      if (busy.step === at?.id) return busy.done
      // Still busy with the step before: this one is looked at after it, if it is still there.
      await busy.done
      return at && stepRef.current?.id === at.id ? answerNow(why) : false
    }
    const done = makeWay(id, at, why).finally(() => {
      if (answeringRef.current?.done === done) answeringRef.current = null
    })
    answeringRef.current = { step: at?.id, done }
    return done
  }
  const makeWay = async (id: string, at: typeof step, why: CutWhy): Promise<boolean> => {
    const still = (): boolean =>
      agentIdRef.current === id && cutIdRef.current !== id && stepRef.current?.id === at?.id
    const say = (text: string): void =>
      setItems((prev) => [
        ...prev,
        { kind: 'msg', msg: { id: `sys-${Date.now()}`, at: Date.now(), role: 'assistant', text, system: true } }
      ])
    try {
      // Asked to move already: its answer first. Moved: done. If not, this goes on where that stopped.
      const moving = movingRef.current
      if (moving) {
        const moved = await moving.done
        if ((moved && moving.step === at?.id) || !still()) return false
      }
      if (at && conductorMain) {
        // A shell step cannot move in its first seconds: ask again before anything is ended.
        const until = shellCallsRef.current.has(at.id) ? Date.now() + MOVE_RETRY_MS : 0
        for (;;) {
          if (await window.cove.agentBackgroundStep?.(id, at.id, why)) {
            say(MOVED_LINE)
            return false
          }
          // It ended by itself, or somebody stopped it, while we asked: the message is being read already.
          if (!still()) return false
          if (Date.now() >= until) break
          await new Promise((r) => setTimeout(r, MOVE_EVERY_MS))
          if (!still()) return false
        }
      }
      const step = at && (shellCallsRef.current.get(at.id)?.command ?? `${at.name} ${at.detail}`)
      // The end of the cut turn is not the end of the work: the message is on its way in.
      takingOverRef.current = true
      const how = await window.cove.agentEndStep?.(id, {
        why,
        tool: at?.name,
        background: bgTasks.length + runningAgents.filter((a) => a.background).length,
        ...(conductorMain && step ? { step } : {})
      })
      if (how === 'ended') {
        if (agentIdRef.current !== id || cutIdRef.current === id) return false
        openStepsRef.current.clear()
        setStep(null)
        setRunningAgents((prev) => prev.filter((a) => a.background))
        say(PAUSED_LINE)
        return false
      }
      takingOverRef.current = false
      if (how === 'acting') setFinishesStep(at?.id ?? null)
      if (how === 'approval' || how === 'acting') return true
      if (how === 'waits') setWaitsForStep(at?.id ?? null)
      if ((how && how !== 'end-run') || !still()) return false
      await interruptNow(undefined, true, why)
      return false
    } finally {
      takingOverRef.current = false
    }
  }

  /** Long before a step would be cut: a shell step that can run on in the background does. */
  const moveStep = (): void => {
    const id = agentIdRef.current
    const at = stepRef.current
    if (!id || !at || !shellCallsRef.current.has(at.id) || cutIdRef.current === id || answeringRef.current || movingRef.current) return
    const done = Promise.resolve(window.cove.agentBackgroundStep?.(id, at.id, 'early-move'))
      .then((moved) => {
        if (!moved) return false
        setItems((prev) => [
          ...prev,
          { kind: 'msg', msg: { id: `sys-${Date.now()}`, at: Date.now(), role: 'assistant', text: MOVED_LINE, system: true } }
        ])
        return true
      })
      .catch(() => false)
      .finally(() => {
        movingRef.current = null
      })
    movingRef.current = { step: at.id, done }
  }

  // Command palette / ⌘.: stop whichever chat is on screen. A no-op if
  // nothing is running — interruptNow itself bails when there's no live agent.
  // A line from Superagent itself, into this chat: it was given its own copy
  // of a repo, for one. Whether or not the chat is the one on screen.
  useEffect(() => {
    return window.cove.onChatNotice?.((p) => {
      if (p.chatId !== chatId) return
      setItems((prev) => [
        ...prev,
        {
          kind: 'msg',
          msg: {
            id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            at: Date.now(),
            role: 'assistant',
            text: p.text,
            system: true
          }
        }
      ])
    })
  }, [chatId])

  useEffect(() => {
    if (!focused) return
    const onStop = (): void => void interruptNow()
    window.addEventListener('cove:command-stop-agent', onStop)
    return () => window.removeEventListener('cove:command-stop-agent', onStop)
  }, [focused, interruptNow])

  const pillRuns = useMemo(() => pillSegments(input, mentionMap), [input, mentionMap])
  // After a mention was shortened under the caret, put the caret back where
  // the typing was; and keep the pill layer scrolled (and gutter-matched) with
  // the textarea it sits over.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    if (caretAfterRef.current !== null) {
      el.setSelectionRange(caretAfterRef.current, caretAfterRef.current)
      caretAfterRef.current = null
    }
    const mirror = mirrorRef.current
    if (mirror) {
      mirror.style.overflowY = el.scrollHeight > el.clientHeight + 1 ? 'scroll' : 'hidden'
      mirror.scrollTop = el.scrollTop
    }
  }, [input])

  // You just sent something, so you want to see it — even if you'd scrolled up
  // to read. Pinning to the bottom lets the auto-scroll effect follow the new
  // message and the reply after it. Only where YOU send: a loop round or a
  // held message going out on its own must not yank you away from reading.
  /**
   * Put the cursor back in the composer after a send. Clicking Send moved
   * focus to the button, and the composer is disabled for a moment while an
   * agent starts (a new chat's first message) — a disabled field drops focus
   * — so the cursor was sometimes there after sending and sometimes not.
   */
  const refocusAfterSendRef = useRef(false)
  const send = (): void => {
    setAtBottom(true)
    history.record(composed(input.trim()))
    submit(composed(input.trim()), pendingImages)
    refocusAfterSendRef.current = true
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (el && !el.disabled) {
        el.focus()
        refocusAfterSendRef.current = false
      }
    })
  }
  // The composer came back from being disabled: finish that refocus, unless
  // you have since clicked into something else.
  useEffect(() => {
    if (!refocusAfterSendRef.current || !(ready || suspended) || !visible) return
    const active = document.activeElement
    refocusAfterSendRef.current = false
    if (active && active !== document.body && active !== inputRef.current) return
    inputRef.current?.focus()
  }, [ready, suspended, visible])
  submitRef.current = (t, images, opts) => submit(t, images, opts)

  // Browser first: what the floating chat shows (the last messages, whether it
  // works and on what), sent up a few times a second at most; and what is typed
  // there comes back here, to be sent like anything typed in this composer.
  const floatNeedsYou = !!myGuardrailAsk || myKeyAsks.length > 0 || !!connectAsk || !!authWait
  // Before paint: a card is never drawn in a chat that is folded away.
  useLayoutEffect(() => onNeedsYou?.(floatNeedsYou), [floatNeedsYou, onNeedsYou])
  useEffect(() => {
    if (!floating) return
    const t = setTimeout(() => {
      const messages = items
        .filter((it): it is Extract<Item, { kind: 'msg' }> => it.kind === 'msg' && !it.msg.system)
        .slice(-40)
        .map((it) => ({
          id: it.msg.id,
          me: it.msg.role === 'user',
          text: plainText(it.msg.text) || (it.msg.images?.length ? '[picture]' : '')
        }))
        .filter((m) => m.text)
      const lastTool = [...items].reverse().find((it) => it.kind === 'tool')
      const status =
        doing ??
        (lastTool && lastTool.kind === 'tool'
          ? floatStatus(toolLabel(lastTool.tool.name).verb, lastTool.tool.detail)
          : thinking
            ? 'Thinking'
            : 'Working')
      window.cove.floatState({
        chatId,
        agent: agentName,
        provider,
        messages,
        working: visiblyWorking,
        status: visiblyWorking ? workingLabel : status,
        needsYou: floatNeedsYou
      })
    }, 120)
    return () => clearTimeout(t)
  }, [
    floating,
    items,
    generating,
    thinking,
    doing,
    chatId,
    agentName,
    provider,
    floatNeedsYou,
    visiblyWorking,
    workingLabel
  ])

  // "Until done": sent on until it says it is done. Main does it (shared/keep-until-done.ts).
  const [untilDone, setUntilDone] = useUntilDone(chatId)
  // Compact was asked for while the agent was working: it runs when the turn ends.
  const [compactQueued, setCompactQueued] = useState(false)
  const compactWasWorkingRef = useRef(false)
  useEffect(() => {
    const working = generating || thinking
    const ended = compactWasWorkingRef.current && !working
    compactWasWorkingRef.current = working
    if (!ended || !compactQueued) return
    // Cleared when it fires, not now: clearing it here re-ran this effect and cancelled the timer.
    const t = setTimeout(() => {
      setCompactQueued(false)
      if (generatingRef.current || !readyRef.current) return
      submitRef.current?.('/compact', [], { files: [], reply: null, keepComposer: true })
    }, 500)
    return () => clearTimeout(t)
  }, [generating, thinking, compactQueued])
  useEffect(() => {
    if (!floating) return
    const onSend = (e: Event): void => {
      const d = (e as CustomEvent<{ chatId: string; text: string }>).detail
      if (d?.chatId === chatId) submitRef.current?.(d.text, [], { keepComposer: true })
    }
    window.addEventListener('cove:float-send', onSend)
    return () => window.removeEventListener('cove:float-send', onSend)
  }, [floating, chatId])

  // Hold Send while the agent is working to send AFTER it finishes, instead of
  // interjecting mid-task. Captures the composer as-is and clears it; the pill
  // above the composer shows what's waiting, and the generating→false effect
  // sends it. Holding while idle is just a normal send (nothing to wait for).
  const queueForLater = (): void => {
    const text = composed(input.trim())
    if (!text && pendingImages.length === 0 && pendingFiles.length === 0) return
    setQueued((q) => [
      ...q,
      {
        id: `q-${Date.now()}-${Math.random()}`,
        text,
        images: pendingImages,
        files: pendingFiles,
        reply: replyTarget,
        held: stopPlaceRef.current + 0.5
      }
    ])
    setInput('')
    setPendingImages([])
    setPendingFiles([])
    setPendingAgents([])
    setReplyTarget(null)
    if (inputRef.current) inputRef.current.style.height = 'auto'
  }
  const cancelQueued = (id: string): void => setQueued((q) => q.filter((m) => m.id !== id))
  /** The queued message opened to its full text, if any. */
  const [openQueued, setOpenQueued] = useState<string | null>(null)

  // Send the held messages once the turn is over. Covers every way a turn can
  // end (result, exit, crash) since all flip `generating`. Not after a manual
  // Stop — interrupting is a decision to take over, so held messages wait for
  // the user rather than firing into the interrupt.
  useEffect(() => {
    if (generating) return
    setJoinedAt(null)
    openStepsRef.current.clear()
    setStep(null)
  }, [generating])
  useEffect(() => {
    if (generating) return
    const q = queuedRef.current
    if (q.length === 0 || interruptedRef.current || fromCutRun(cutIdRef.current, agentIdRef.current)) return
    setQueued([])
    for (const m of q) submit(m.text, m.images, { files: m.files, reply: m.reply, held: m.held })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [generating])

  // The Send button's press: a plain click sends now; a hold (450ms) while the
  // agent is working opens a small menu to confirm sending AFTER it finishes,
  // rather than queueing silently. `fired` suppresses the click that follows a
  // hold. Holding when idle is just a normal send — nothing to wait for.
  const onSendPointerDown = (): void => {
    longPressRef.current.fired = false
    if (longPressRef.current.timer) window.clearTimeout(longPressRef.current.timer)
    longPressRef.current.timer = window.setTimeout(() => {
      longPressRef.current.fired = true
      if (generating) setSendMenu(true)
      else send()
    }, 450)
  }
  const onSendPointerEnd = (): void => {
    if (longPressRef.current.timer) {
      window.clearTimeout(longPressRef.current.timer)
      longPressRef.current.timer = null
    }
  }
  const onSendClick = (): void => {
    if (longPressRef.current.fired) {
      longPressRef.current.fired = false
      return // the hold already acted
    }
    send()
  }

  const beginReply = (msg: ChatMessage): void => {
    setReplyTarget({ role: msg.role, text: msg.text })
    inputRef.current?.focus()
  }

  // Edit your last message (e.g. after Stop): put it back in the composer and drop
  // it — and anything after it — from the transcript, so you can fix it and resend.
  const editMessage = (msg: ChatMessage): void => {
    setInput(msg.text)
    setItems((prev) => {
      const idx = prev.findIndex((it) => it.kind === 'msg' && it.msg.id === msg.id)
      return idx >= 0 ? prev.slice(0, idx) : prev
    })
    requestAnimationFrame(() => {
      autoResize()
      inputRef.current?.focus()
    })
  }

  // The most recent user message — it gets an Edit affordance when idle.
  let lastUserId: string | null = null
  for (let k = items.length - 1; k >= 0; k--) {
    const it = items[k]
    if (it.kind === 'msg' && it.msg.role === 'user' && !it.msg.system && !isSystemNotice(it.msg)) {
      lastUserId = it.msg.id
      break
    }
  }
  // iMessage-style time clustering: a message shows its timestamp only when
  // the NEXT one is a real pause away (or there is no next one) — so sending
  // a follow-up right after retires the previous message's timestamp instead
  // of stamping every single message.
  const timeIds = useMemo(() => {
    const msgs = items.filter((it) => it.kind === 'msg').map((it) => it.msg)
    return visibleTimeIds(msgs, msgAt)
  }, [items])
  // Two-finger trackpad swipe-right on a message to reply to it (like WhatsApp).
  // A wheel gesture — not a click-drag — so it never fights text selection. The
  // gesture has no "end" event, so a short quiet timer snaps the bubble back.
  const onMsgWheel = (e: React.WheelEvent<HTMLDivElement>, msg: ChatMessage): void => {
    // Ignore vertical scroll; only act on clearly horizontal swipes.
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return
    const el = e.currentTarget
    let s = swipeRef.current
    if (!s || s.el !== el) {
      s = { dx: 0, fired: false, el }
      swipeRef.current = s
    }
    // Natural scrolling reports fingers-moving-right as negative deltaX; mirror
    // that as the bubble sliding right.
    s.dx += -e.deltaX
    const slide = Math.max(0, Math.min(s.dx, 72))
    el.style.transition = 'none'
    el.style.transform = `translateX(${slide}px)`
    if (!s.fired && s.dx > 44) {
      s.fired = true
      beginReply(msg)
    }
    if (swipeTimer.current) clearTimeout(swipeTimer.current)
    swipeTimer.current = window.setTimeout(() => {
      el.style.transition = ''
      el.style.transform = ''
      swipeRef.current = null
      swipeTimer.current = null
    }, 140)
  }

  const stop = (): void => {
    void interruptNow()
  }

  // STABLE row handlers: MessageRow is memoized, and a fresh arrow prop per
  // render would defeat that. The identities below never change; they read the
  // live closures through a ref updated each render-commit.
  /** Pin or unpin: saved with the message, so it is pinned on every device and after a restart. */
  const togglePin = (msg: ChatMessage): void => {
    setItems((prev) =>
      prev.map((it) =>
        it.kind === 'msg' && it.msg.id === msg.id
          ? { ...it, msg: { ...it.msg, pinned: !it.msg.pinned } }
          : it
      )
    )
    // Once it is drawn and saved: a phone with this chat open asks for the pins again.
    setTimeout(() => {
      void saveNow().then(
        () => window.cove.chatPinsChanged?.(chatId),
        () => undefined
      )
    }, 60)
  }
  const rowFnsRef = useRef({ onMsgWheel, beginReply, editMessage, submit, setLightbox, togglePin })
  useEffect(() => {
    rowFnsRef.current = { onMsgWheel, beginReply, editMessage, submit, setLightbox, togglePin }
  })
  const onRowWheel = useCallback(
    (e: React.WheelEvent<HTMLDivElement>, m: ChatMessage) => rowFnsRef.current.onMsgWheel(e, m),
    []
  )
  const onRowReply = useCallback((m: ChatMessage) => rowFnsRef.current.beginReply(m), [])
  const onRowPin = useCallback((m: ChatMessage) => rowFnsRef.current.togglePin(m), [])
  const onRowEdit = useCallback((m: ChatMessage) => rowFnsRef.current.editMessage(m), [])
  // A choice picked in an older message goes with that message's question
  // quoted, the way Reply sends one. Sent bare, "Push and cut beta.15" read
  // as an answer to whatever the agent said last — not to the question five
  // messages up that it was actually picked from.
  const onRowAnswer = useCallback((a: string, from: { id: string; question: string }) => {
    setAtBottom(true)
    // Also when the user has written since, or a turn is running: the answer
    // then arrives out of place, and has to say what it answers.
    const said = itemsRef.current.flatMap((it) =>
      it.kind === 'msg' && !it.msg.system ? [{ id: it.msg.id, role: it.msg.role }] : []
    )
    const older = answerNeedsQuestion(said, from.id, generatingRef.current)
    rowFnsRef.current.submit(a, [], {
      files: [],
      reply: older ? { role: 'assistant', text: from.question.slice(0, 600) } : null,
      keepComposer: true
    })
  }, [])
  // The Conductor's own question, answered in the card above its message box: its newest one.
  const answerOwnAsk = useCallback(
    (a: string, question?: string) => {
      // The message that asked this very question; an ask that came after it is another one.
      const words = question ? JSON.stringify(question).slice(1, -1) : ''
      const last = [...itemsRef.current]
        .reverse()
        .find((it) => it.kind === 'msg' && it.msg.role === 'assistant' && it.msg.text.includes('```ask') && it.msg.text.includes(words))
      onRowAnswer(a, { id: last?.kind === 'msg' ? last.msg.id : '', question: question ?? '' })
    },
    [onRowAnswer]
  )
  const openDecisionImage = useCallback((src: string) => {
    void askImageUrl(src, 1600).then((url) => url && rowFnsRef.current.setLightbox(url, src))
  }, [])
  const onRowLightbox = useCallback(
    (src: string, origin?: string, key?: string) => rowFnsRef.current.setLightbox(src, origin, key),
    []
  )
  // The transcript rows, recomputed only when the items actually change — not on
  // every keystroke/timer render of the surrounding component.
  const shownItems = useMemo(
    () => (tail ? withEarly(tail as unknown as Keyed[], items as unknown as Keyed[]) as unknown as Item[] : items),
    [tail, items]
  )
  // Superagent's notices read as one human line; quiet check-ins fold into it.
  const [readChat] = useState(() => rowReader())
  const rows = useMemo(() => readChat(conductorMain ? withoutNeedsYou(shownItems) : shownItems), [readChat, shownItems, conductorMain])

  // --- Transcript virtualization -------------------------------------------
  // A long session is thousands of rows; drawing them all left ~3300 DOM nodes
  // in the scroller, which is what made opening, scrolling and even typing in a
  // long chat feel heavy. Mount only the rows near the viewport instead. Rows
  // vary wildly in height (a one-line reply vs a giant code block) and the
  // streaming row grows token by token, so each row's height is MEASURED live
  // rather than assumed — @tanstack/react-virtual watches every mounted row.
  const [openQuiet, setOpenQuiet] = useState<ReadonlySet<string>>(() => new Set())
  const toggleQuiet = useCallback((id: string) => {
    setOpenQuiet((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  }, [])
  const vrows = useMemo(
    () =>
      foldQuietRounds(
        rows.filter((r) => !(r.kind === 'thinking' && !r.text)),
        openQuiet
      ),
    [rows, openQuiet]
  )
  // One stable, guaranteed-unique key per row. A duplicate key makes both React
  // and the virtualizer leak/misplace nodes; toRows already drops duplicate
  // messages, and this dedups any remaining id collision (tool/diff/file) once.
  const rowKeys = useMemo(() => {
    const seen = new Set<string>()
    const uniq = (k: string): string => {
      if (!seen.has(k)) {
        seen.add(k)
        return k
      }
      let n = 2
      while (seen.has(`${k}#${n}`)) n++
      const u = `${k}#${n}`
      seen.add(u)
      return u
    }
    return vrows.map((row) => {
      if (row.kind === 'msg') return uniq(row.msg.id)
      if (row.kind === 'thinking') return uniq(row.id)
      if (row.kind === 'quiet') return uniq('quiet-' + row.id)
      const first = row.entries[0]
      return uniq(
        'act-' +
          (first.kind === 'tool'
            ? first.tool.id
            : first.kind === 'diff'
              ? first.diff.id
              : first.file.id)
      )
    })
  }, [vrows])

  const listRef = useRef<HTMLDivElement>(null)
  // The virtualized list doesn't start at the top of the scroller — the "New
  // chat / Keep / Throw" header sits above it. scrollMargin tells the
  // virtualizer that offset so row positions and scroll math stay correct.
  const [listMargin, setListMargin] = useState(0)
  // The virtualizer redraws its rows synchronously while you scroll, so none shows blank. A view
  // that was hidden and is shown again re-measures for the first time (its scroller had no size):
  // that burst is not a scroll, and drawn synchronously it was 28 ms of the click. Not for 400 ms
  // after it appears.
  const shownAt = useRef(0)
  const wasVisible = useRef(visible)
  if (visible !== wasVisible.current) {
    wasVisible.current = visible
    if (visible) shownAt.current = performance.now()
  }
  const virtualizer = useVirtualizer({
    useFlushSync: performance.now() - shownAt.current > 400,
    count: vrows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 88,
    overscan: 10,
    // This flat gap sits on top of .easy-msg's own margin-bottom (6px normal,
    // 3px for a grouped burst) — at 12 it dwarfed that difference so badly a
    // "collapsed" pair (3+12=15px) barely read any closer than an ordinary
    // one (10+12=22px). Small enough now that the CSS margin actually does
    // the talking, for message bubbles and for the gap before a tool card.
    gap: 4,
    scrollMargin: listMargin,
    // Its first window of rows is the end of the list, where the view opens (see the
    // layout effect after the size observer), not the top.
    initialOffset: () => (atBottomRef.current ? Number.MAX_SAFE_INTEGER / 2 : 0),
    getItemKey: (i) => rowKeys[i] ?? i
  })
  // A row above that changes height never moves what is being read, scrolling up included.
  const [, drawRows] = useReducer((n: number) => n + 1, 0)
  followRowResizes(virtualizer, () => {
    if (performance.now() - shownAt.current > 400) flushSync(drawRows)
  })
  // The first message in the view; a strip of steps can have another key once older ones join it.
  rowAtRef.current = (top) => {
    // By position, not by what is drawn: after a jump the drawn rows are still those of the old place.
    const first = virtualizer.getVirtualItemForOffset(top)
    if (!first) return null
    let i = first.index
    while (i < vrows.length - 1 && i < first.index + 10 && vrows[i].kind !== 'msg') i++
    const at = vrows[i]?.kind === 'msg' ? virtualizer.measurementsCache[i] : first
    return { key: String(at.key), into: top - at.start }
  }
  // "Show in chat" from the Images view: the row a picture came from is
  // scrolled into the middle and lit for a moment, so it can be picked out.
  const [flashRow, setFlashRow] = useState<number | null>(null)
  const revealRow = (index: number): void => {
    if (index < 0) return
    markIntent(1500)
    virtualizer.scrollToIndex(index, { align: 'center' })
    setFlashRow(index)
    setTimeout(() => setFlashRow((cur) => (cur === index ? null : cur)), 1800)
  }
  /** A message by id, scrolled to the middle and lit for a moment. */
  const revealMessage = (id: string): void =>
    revealRow(vrows.findIndex((r) => r.kind === 'msg' && r.msg.id === id))
  const showInChat = (image: ChatImageRef): void => {
    const id = image.kind === 'remote' ? image.id : image.key.split(':')[0]
    revealRow(
      vrows.findIndex((r) =>
        r.kind === 'msg'
          ? r.msg.id === id
          : r.kind === 'activity' && r.entries.some((e) => e.kind === 'tool' && e.tool.id === id)
      )
    )
  }
  // The pinned strip: what is pinned, in conversation order, and which one it
  // shows. A click shows that message and moves on to the next pin, so several
  // pins can be walked through from the strip without a list.
  const pins = useMemo(
    () => items.flatMap((it) => (it.kind === 'msg' && it.msg.pinned ? [it.msg] : [])),
    [items]
  )
  const [pinCursor, setPinCursor] = useState(0)
  const pinAt = pins.length ? ((pinCursor % pins.length) + pins.length) % pins.length : 0
  const shownPin = pins.length ? pins[pinAt] : null

  useLayoutEffect(() => {
    const scrollEl = scrollRef.current
    const listEl = listRef.current
    if (!scrollEl || !listEl) return
    const m =
      listEl.getBoundingClientRect().top - scrollEl.getBoundingClientRect().top + scrollEl.scrollTop
    setListMargin((prev) => (Math.abs(prev - m) > 0.5 ? m : prev))
  })

  // The arrival animation (easy-msg-in) should play when a message first shows,
  // not every time a row scrolls back into the window and remounts. Remember
  // which message rows have already been mounted; a row already seen renders
  // with the animation off. Marking happens post-commit so React's double
  // render in dev doesn't pre-mark a row before its first real paint.
  // Kept per chat for the life of the window, not per mount: opening the Conductor, coming back
  // from an agent, another project or a refocus remounts this chat, and rows that were already in
  // the transcript must not play their entrance again. The first draw of a chat that has rows is
  // its baseline (all of it counts as seen); only rows that arrive after it animate, once.
  const animatedRef = useRef<Set<string>>(seenRows(chatId))
  if (animatedRef.current !== seenRows(chatId)) animatedRef.current = seenRows(chatId)
  const seenLenRef = useRef(0)
  settleSeen(chatId, rowKeys, seenLenRef.current)
  seenLenRef.current = rowKeys.length
  useEffect(() => {
    for (const vi of virtualizer.getVirtualItems()) {
      if (vrows[vi.index]) animatedRef.current.add(rowKeys[vi.index])
    }
  })

  // The person's newest message, still without an answer, and what goes on meanwhile (WaitingLine).
  const newest = generating || visiblyWorking ? items.findLast((it) => it.kind === 'msg' && !it.msg.system) : undefined
  const openSince =
    newest?.kind === 'msg' && newest.msg.role === 'user' && !newest.msg.text.startsWith('/compact') ? (newest.msg.at ?? null) : null
  // Keeping the view pinned to the bottom is harder with measured rows: a row's
  // real height only lands after it mounts and is measured, which grows the list
  // AFTER the normal scroll-to-bottom effect has already run its frame. Watch the
  // list's height and, whenever it grows while the user is at the bottom (chat
  // just opened and rows are measuring, or the streaming reply is expanding),
  // re-pin to the new bottom. It never acts when the user has scrolled up.
  useEffect(() => {
    const listEl = listRef.current
    const scrollEl = scrollRef.current
    if (!listEl || !scrollEl) return
    const ro = new ResizeObserver(() => {
      if (atBottomRef.current && visible) scrollEl.scrollTo({ top: scrollEl.scrollHeight })
      else if (visible) setNearEnd(scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 80)
    })
    ro.observe(listEl)
    // The window onto the list shrinking counts too: a queued message or a
    // reply bar taking room below would otherwise hide the newest lines.
    ro.observe(scrollEl)
    return () => ro.disconnect()
  }, [visible, vrows.length > 0])
  // The "Working" row came (also with no new message: it tidies up its memory in a quiet moment), or "Your message
  // waits" got a second line: they are below the list, so nothing above sees them grow.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && (visiblyWorking || waitsForStep || finishesStep) && atBottomRef.current) el.scrollTop = el.scrollHeight
  }, [visiblyWorking, waitsForStep, finishesStep])
  const pinWaiting = useCallback(() => {
    const el = scrollRef.current
    if (el && atBottomRef.current) el.scrollTop = el.scrollHeight
  }, [])

  // Opening a chat (mounting it, showing it again, or its whole transcript replacing the last
  // few items drawn first) lands on the newest message on the very first painted frame: the
  // effect above waits a frame, so the first paint was the top or an old offset and the view
  // visibly scrolled. Here, before every paint while it opens, the scroller is put at the end
  // and the virtualizer told at once (a scroll event of its own would only arrive next frame,
  // painting the old rows' window over an empty end). A chat the person had scrolled up in gets
  // its place back instead, as it always kept it.
  const openUntilRef = useRef(0)
  useLayoutEffect(() => {
    if (visible) openUntilRef.current = performance.now() + 1500
  }, [visible, chatId, tail])
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !visible || !vrows.length || performance.now() > openUntilRef.current) return
    if (el.clientHeight === 0) return
    const kept = keptRowRef.current
    const keptAt = !atBottomRef.current && kept ? rowKeys.indexOf(kept.key) : -1
    // Rows measured in this same commit are not in the list's starts until it is asked again.
    if (keptAt >= 0) virtualizer.getTotalSize()
    const target = atBottomRef.current
      ? el.scrollHeight - el.clientHeight
      : keptAt >= 0
        ? (virtualizer.measurementsCache[keptAt]?.start ?? 0) + kept!.into
        : keptTopRef.current
    if (target === null || Math.abs(el.scrollTop - target) <= 1) return
    el.scrollTop = target
    el.dispatchEvent(new Event('scroll'))
  })

  // Kept beside the rows rather than passed as a value: see MessageRow.
  // Recomputed when a message is added, not on every streamed token: this scan
  // of every item ran per render and was 4% of a streaming chat's CPU alone.
  const userTextsRef = useRef<string[]>([])
  userTextsRef.current = useMemo(
    () =>
      items.flatMap((it) =>
        it.kind === 'msg' && it.msg.role === 'user' && !it.msg.system ? [it.msg.text] : []
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items.length, lastUserId]
  )
  const answersTo = useCallback((text: string) => replyingTo(text, userTextsRef.current), [])
  const renderRow = (row: Row): React.JSX.Element => {
    if (row.kind === 'msg') {
      const isLastUser = row.msg.role === 'user' && row.msg.id === lastUserId
      return (
        <MessageRow
          msg={row.msg}
          showEdit={isLastUser && !generating}
          showTime={timeIds.has(row.msg.id)}
          onWheelMsg={onRowWheel}
          onReply={onRowReply}
          onPin={onRowPin}
          onEdit={onRowEdit}
          onAnswer={onRowAnswer}
          onLightbox={onRowLightbox}
          cwd={cwd}
          answersTo={answersTo}
          workspaceId={workspaceId}
          chatId={chatId}
          plain={conductorMain}
        />
      )
    }
    if (row.kind === 'thinking') {
      return <Thought text={row.text} live={row.id === thinkingIdRef.current} />
    }
    if (row.kind === 'quiet') {
      return (
        <button
          className={`easy-quiet-rounds ${row.open ? 'open' : ''}`}
          onClick={() => toggleQuiet(row.id)}
          aria-expanded={row.open}
        >
          <span className="easy-quiet-caret" aria-hidden="true">
            ›
          </span>
          {row.rounds === 1
            ? 'Checked once, nothing to do'
            : `Checked ${row.rounds} times, nothing to do`}
        </button>
      )
    }
    return (
      <ActivityStrip entries={row.entries} workspaceId={workspaceId} onLightbox={onRowLightbox} />
    )
  }

  /** When the mic went down, and whether this is a hands-free (tapped) session. */
  const micDownAtRef = useRef(0)
  const handsFreeRef = useRef(false)
  const lastMicKeyRef = useRef(0)

  /** Where the words go: the caret when dictation started. */
  const dictateAtRef = useRef(0)
  const startDictation = useCallback((): void => {
    if (dictation.state !== 'idle') return
    const el = inputRef.current
    dictateAtRef.current = el ? (el.selectionStart ?? el.value.length) : input.length
    // A new dictation: the last one's Undo is no longer what the person is looking at.
    setDictationUndo(null)
    void dictation.start()
  }, [dictation, input.length])

  // Insert at the caret rather than appending, so you can dictate into the
  // middle of something you already typed.
  const finishDictation = useCallback((): void => {
    if (dictation.state !== 'recording') return
    void dictation.stop().then((text) => {
      if (!text) return
      const el = inputRef.current
      const at = Math.min(dictateAtRef.current, input.length)
      let start = at
      setInput((prev) => {
        const before = prev.slice(0, at)
        const after = prev.slice(at)
        const spacer = before && !/\s$/.test(before) ? ' ' : ''
        start = at + spacer.length
        return before + spacer + text + after
      })
      // The cleaned text went in: offer the words as they were heard.
      const last = dictation.lastResult()
      if (last && last.text === text) setDictationUndo({ ...last, at: start })
      requestAnimationFrame(() => {
        if (!refocus(el)) return
        const end = start + text.length
        el?.setSelectionRange(end, end)
      })
    })
  }, [dictation, input.length])

  /** The cleaned dictation that just went in, and where, so Undo can put back the raw words. */
  const [dictationUndo, setDictationUndo] = useState<{
    raw: string
    text: string
    at: number
  } | null>(null)
  useEffect(() => {
    if (!dictationUndo) return
    const t = setTimeout(() => setDictationUndo(null), 10_000)
    return () => clearTimeout(t)
  }, [dictationUndo])
  const undoCleanup = useCallback((): void => {
    const u = dictationUndo
    setDictationUndo(null)
    if (!u) return
    setInput((prev) =>
      prev.slice(u.at, u.at + u.text.length) === u.text
        ? prev.slice(0, u.at) + u.raw + prev.slice(u.at + u.text.length)
        : prev
    )
    inputRef.current?.focus()
  }, [dictationUndo])

  // The window going away mid-hold means no keyup and no pointerup is ever
  // coming: transcribe what we have rather than recording into the void.
  useEffect(() => {
    if (!focused) return
    const onBlur = (): void => {
      if (dictation.state === 'recording') finishDictation()
    }
    window.addEventListener('blur', onBlur)
    return () => window.removeEventListener('blur', onBlur)
  }, [dictation.state, finishDictation, focused])

  // Hold ⌥Space to dictate from anywhere in the window; release to transcribe.
  // Only the on-screen chat listens — a hidden busy sibling must not grab the mic.
  // Every event of the gesture is swallowed, in the capture phase so no field
  // sees it first: ⌥Space types a no-break space on a Mac, and the key repeats
  // of a held press used to get through and push the text over (dictation-key.ts).
  useEffect(() => {
    if (!focused) return
    /** Space is down as the dictation key: its repeats and release are ours too. */
    let held = false
    const swallow = (e: Event): void => {
      e.preventDefault()
      e.stopPropagation()
    }
    const down = (e: KeyboardEvent): void => {
      if (!(isDictationKey(e) || (held && e.code === 'Space'))) return
      swallow(e)
      if (e.repeat || held) return
      held = true
      // Backstop: if a space got into the field anyway, take it back out.
      const field = document.activeElement
      if (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) {
        const before = field.value
        const caret = field.selectionStart ?? before.length
        setTimeout(() => {
          const fixed = withoutStraySpace(before, caret, field.value)
          if (fixed === null) return
          if (field === inputRef.current) setInput(fixed)
          else field.value = fixed
          field.setSelectionRange(caret, caret)
        }, 0)
      }
      const now = Date.now()
      // Double-tap = hands-free, so a long dictation doesn't mean a long hold.
      if (now - lastMicKeyRef.current < 400) handsFreeRef.current = true
      else handsFreeRef.current = false
      lastMicKeyRef.current = now
      startDictation()
    }
    const up = (e: KeyboardEvent): void => {
      if (e.code === 'Space' && held) swallow(e)
      // Releasing either key ends the gesture — holding ⌥ and letting go of
      // Space (or vice versa) should both stop, not leave the mic open.
      if (e.code === 'Space' || e.key === 'Alt') {
        if (e.code === 'Space') held = false
        if (!handsFreeRef.current) finishDictation()
      }
    }
    // A text field's own input event, in case a key event slipped past.
    const beforeInput = (e: InputEvent): void => {
      if (held && e.inputType === 'insertText' && (e.data === NBSP || e.data === ' ')) swallow(e)
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('beforeinput', beforeInput, true)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('beforeinput', beforeInput, true)
    }
  }, [startDictation, finishDictation, focused])

  // Adds a sibling conversation rather than wiping this one — the previous chat
  // keeps its transcript and stays resumable from the sidebar.
  const newChat = (): void => {
    setInput('')
    setPendingImages([])
    setPendingAgents([])
    setMentionQuery(null)
    tasks.current.clear()
    // No clearTodos here: todos are per-chat now, so the new chat already starts
    // empty and the previous one keeps its list along with its transcript.
    useStore.getState().newChat(workspaceId)
  }

  // Restart the agent after an unexpected exit — keeps the conversation. Resumes
  // the session, but if a resume-retry already failed, start fresh so a stale
  // session lock can't loop the Retry button.
  const retry = (): void => {
    setAgentFailed(false)
    setAgentFailReason(null)
    suspendedRef.current = false
    setSuspended(false)
    setReady(false)
    setRestarting(true)
    restartingRef.current = true
    if (resumeRetriedRef.current && resumeIdRef.current) {
      resumeIdRef.current = null
      window.cove.chatUpdate(chatId, { claudeSessionId: null })
    }
    resumeRetriedRef.current = true
    setResetKey((k) => k + 1)
  }

  // The same restart, taken without being asked when a session that was
  // running ends by itself. It used to stop there: a banner, a Retry button, and
  // whatever the agent was in the middle of left undone until someone came back
  // to the Mac and pressed it — a loop sat on "run 7" for good. Now the chat
  // says what happened, starts the session again, and, when it was cut off
  // mid-reply, asks it to carry on. A loop sends its own next round, so it gets
  // no nudge. Not without limit: a session that keeps dying gets the banner.
  autoRestartRef.current = (wasWorking: boolean): boolean => {
    const now = Date.now()
    const recent = autoRestartsRef.current.filter((t) => now - t < AUTO_RESTART_WINDOW_MS)
    if (!shouldAutoRestart(recent.length)) return false
    recent.push(now)
    autoRestartsRef.current = recent
    const asks = wasWorking && !loop && !awaitsPersonNow()
    setRestarting(true)
    restartingRef.current = true
    // Main knows whether a stop stands: then nothing carries on, and the line does not say so. Well before the restart.
    void Promise.resolve(asks && window.cove.agentStoppedSince?.(chatId)).then((stopped) => {
      const carryOn = asks && !stopped
      setItems((prev) => [
        ...prev,
        {
          kind: 'msg',
          msg: {
            id: `sys-restart-${now}`,
            at: now,
            role: 'assistant',
            text: carryOn
              ? `↻ The ${agentName} session ended in the middle of a reply. Restarted it and asked it to carry on.`
              : `↻ The ${agentName} session ended by itself. Restarted it; nothing in the conversation is lost.`,
            system: true
          }
        }
      ])
      if (carryOn) carryOnNext({ text: CARRY_ON_NUDGE, images: [] })
    })
    // A moment longer each time, so a session dying on arrival is not respawned in a blur.
    window.setTimeout(() => retryRef.current(), 1000 * recent.length)
    return true
  }
  retryRef.current = retry

  // Apply a new model or mode: persist it, then respawn the agent (resuming this
  // conversation) so the flag takes effect now. Stops any in-flight turn first.
  /**
   * Which subscription this chat runs on, and the others it could: shown on the
   * Account pill once there is more than one, so "which account is this
   * spending" is answered where the chat is rather than in Settings.
   */
  const [accounts, setAccounts] = useState<{
    all: Account[]
    current: Account | null
    /** Every agent's accounts, for the one Agent menu that lists them under their agent. */
    byProvider: Partial<Record<AgentProvider, Account[]>>
  }>({
    all: [],
    current: null,
    byProvider: {}
  })
  /** One line of usage per agent, for the agent menu: what switching would land on. */
  const [agentUsage, setAgentUsage] = useState<Partial<Record<AgentProvider, string>>>({})
  /** Read the accounts again: the Account menu does it as it opens, so it is never a stale list. */
  const reloadAccountsRef = useRef<() => void>(() => {})
  /** The Account menu's own "Add API key…" form is open. */
  const [keyFormOpen, setKeyFormOpen] = useState(false)
  // Opened again, the menu starts on its list.
  useEffect(() => {
    if (controlMenu !== 'agent') setKeyFormOpen(false)
  }, [controlMenu])
  useEffect(() => {
    let alive = true
    const load = (): void => {
      void Promise.all([
        window.cove.accountsList(),
        window.cove.accountsForChat(provider, chatId)
      ]).then(([list, current]) => {
        if (!alive) return
        setAccounts({ all: list[provider] ?? [], current, byProvider: list })
        const lines: Partial<Record<AgentProvider, string>> = {}
        for (const p of AGENT_PROVIDERS) {
          // The account a chat on that agent would start on: its default.
          const start = list[p]?.find((a) => a.isDefault) ?? list[p]?.[0]
          const line = usageLine(p === provider ? (current ?? start) : start)
          if (line) lines[p] = line
        }
        setAgentUsage(lines)
      })
    }
    load()
    reloadAccountsRef.current = load
    const off = window.cove.onAccountsChanged?.(load)
    return () => {
      alive = false
      off?.()
    }
  }, [provider, chatId])
  /** The account window nearest its limit: for the ring round the logo and the Account row. */
  const limitWindow = (() => {
    const now = Date.now()
    const live = (accounts.current?.usage?.windows ?? []).filter(
      (w) => !w.model && (!w.resetsAt || w.resetsAt > now)
    )
    return live.length ? live.reduce((a, b) => (b.percent > a.percent ? b : a)) : null
  })()
  const limitPct = limitWindow ? Math.round(limitWindow.percent) : null
  /** Full, but extra usage pays for the turns: say so instead of a red 100%. */
  const onCredits = !!accounts.current?.usage?.credits && limitPct !== null && limitPct >= 100
  const applyRespawnRef = useRef<() => void>(() => {})
  const applyRespawn = (): void => {
    setControlMenu(null)
    if (agentIdRef.current) window.cove.agentInterrupt(agentIdRef.current)
    setReady(false)
    if (!suspendedRef.current) {
      setRestarting(true)
      restartingRef.current = true
    }
    setGenerating(false)
    setThinking(false)
    setResetKey((k) => k + 1)
  }
  /**
   * Carry on as another account: pin the chat to it, restart the agent (it
   * resumes the same session, now with that account's login) and send the
   * message that ran into the limit again, once the new process is up.
   */
  /**
   * Chosen from the Account pill. The chat is pinned to it at once; the agent
   * is only restarted when it is idle — a turn in flight finishes on the
   * account it started on, and the next one starts on the new one.
   */
  const pickAccount = (accountId: string): void => {
    setControlMenu(null)
    // Your pick wins over a switch-back waiting for your next message.
    pendingSwitchBackRef.current = null
    if (accountId === accounts.current?.id) return
    void window.cove.accountsPick(chatId, accountId).then(() => {
      if (!generating) applyRespawnRef.current()
    })
  }
  // The sidebar's usage footer moves a chat by asking the chat itself, so the
  // agent restarts the same way it does from the Account pill.
  const pickAccountRef = useRef(pickAccount)
  pickAccountRef.current = pickAccount
  useEffect(() => {
    const on = (e: Event): void => {
      const d = (e as CustomEvent<{ chatId: string; accountId: string }>).detail
      if (d?.chatId === chatId) pickAccountRef.current(d.accountId)
    }
    window.addEventListener('cove:pick-account', on)
    // The phone picks one too, through main.
    const off = window.cove.onAccountsPicked?.((p) => {
      if (p.chatId === chatId) pickAccountRef.current(p.accountId)
    })
    return () => {
      window.removeEventListener('cove:pick-account', on)
      off?.()
    }
  }, [chatId])
  const switchAccount = (
    accountId: string,
    fallbackText?: string,
    carryOn?: { text: string; quiet: boolean; place?: number } | null,
    /** Main already put the chat on its account (a refused sign-in): only restart and send. */
    placed = false
  ): void => {
    pendingSwitchBackRef.current = null
    limitPendingRef.current = false
    if (!placed) void window.cove.accountsSwitch(chatId, accountId)
    // The same conversation resumes on the new account: a short carry-on (main's
    // `limitCarryOn`), never the whole brief again. Without a session to resume, what was
    // typed here, else what main says the turn was given (a message from the phone or the
    // Conductor never went through this window's in-flight slot).
    const again = carryOn?.quiet && awaitsPersonNow()
      ? null
      : carryOn?.quiet && resumeIdRef.current
        ? { text: carryOn.text, images: [], replyTo: undefined }
        : (inFlightSendRef.current ??
          (fallbackText ? { text: fallbackText, images: [], replyTo: undefined } : null))
    if (again) carryOnNext(again, carryOn?.place)
    applyRespawn()
  }
  const switchAccountRef = useRef(switchAccount)
  switchAccountRef.current = switchAccount
  /**
   * The model this chat is on has used up its allowance (the account has
   * not). Main already starts it on the next one down until the reset; say
   * so, restart the agent and send the message that hit the limit again.
   */
  useEffect(() => {
    return window.cove.onModelLimit?.((n) => {
      if (n.chatId !== chatId) return
      limitPendingRef.current = true
      // Capture synchronously before the failed `result` event clears it: when
      // tools or text already ran, the resumed fallback session gets a carry-on
      // instead of replaying the full initial prompt.
      const midTurn = streamedThisTurnRef.current
      const at = formatReset(n.until)
      setItems((prev) => [
        ...prev,
        {
          kind: 'msg',
          msg: {
            id: `sys-model-limit-${Date.now()}`,
            at: Date.now(),
            role: 'assistant',
            text: `↻ ${n.modelLabel ?? prettyModel(n.model)} has used up its allowance until about ${at} — continuing on ${n.fallbackLabel ?? prettyModel(n.fallback)}. New messages go back to ${n.modelLabel ?? prettyModel(n.model)} after that.`,
            system: true
          }
        }
      ])
      // Let the failed result pass quietly first; then the same resend as a
      // switch of account, minus the pin.
      setTimeout(() => {
        limitPendingRef.current = false
        const again = modelLimitResend({
          midTurn,
          resumable: !!resumeIdRef.current,
          awaitsPerson: awaitsPersonNow(),
          inFlight: inFlightSendRef.current,
          carryOn: n.carryOn,
          again: n.again
        })
        if (again) carryOnNext(again, n.carryOn?.place)
        applyRespawnRef.current()
      }, 300)
    })
  }, [chatId])
  useEffect(() => {
    return window.cove.onConnectorsNeedAuth?.((n) => {
      if (n.chatId !== chatId) return
      setConnectAsk((prev) => ({
        accountId: n.accountId,
        names: [...new Set([...(prev?.accountId === n.accountId ? prev.names : []), ...n.names])],
        busy: null,
        error: null
      }))
    })
  }, [chatId])
  const connectConnector = async (name: string): Promise<void> => {
    if (!connectAsk) return
    const { accountId } = connectAsk
    setConnectAsk((c) => c && { ...c, busy: name, error: null })
    const r = await window.cove.connectorsConnect(accountId, name)
    if (!r.ok) {
      setConnectAsk(
        (c) => c && { ...c, busy: null, error: r.error ?? `${name} is not connected yet.` }
      )
      return
    }
    // The running agent dials it again; the next message can use it.
    void window.cove.agentMcpReconnect(chatId, `claude.ai ${name}`)
    setItems((prev) => [
      ...prev,
      {
        kind: 'msg',
        msg: {
          id: `sys-connected-${Date.now()}`,
          at: Date.now(),
          role: 'assistant',
          text: `✓ ${name} is connected. Ask again and the agent can use it.`,
          system: true
        }
      }
    ])
    setConnectAsk((c) => {
      if (!c) return c
      const names = c.names.filter((n) => n !== name)
      return names.length ? { ...c, names, busy: null } : null
    })
  }
  useEffect(() => {
    return window.cove.onChatStopped?.((n) => {
      if (n.chatId !== chatId) return
      stopPlaceRef.current = Math.max(stopPlaceRef.current, n.place)
      const took = !n.dropped && takeBackWaiting(n.place)
      if ((!n.dropped && !took) || pendingSendsRef.current.length) return
      // A message that went in right behind the dropped work runs now: then the chat is at work, and Stop stays.
      void Promise.resolve(window.cove.agentPhase?.(chatId)).then((info) => {
        if (info?.inTurn || pendingSendsRef.current.length) return
        setGenerating(false)
        setThinking(false)
      })
    })
  }, [chatId, takeBackWaiting])
  useEffect(() => {
    return window.cove.onAccountsLimit?.((n) => {
      if (n.chatId !== chatId) return
      if (accountHandoffRef.current) return
      accountHandoffRef.current = !!(n.switchedTo || n.switchedToAgent)
      limitPendingRef.current = true
      const to = n.switchedTo
      if (to) {
        // Auto mode: main already moved the chat; say so quietly and carry on.
        setItems((prev) => [
          ...prev,
          {
            kind: 'msg',
            msg: {
              id: `sys-limit-${Date.now()}`,
              at: Date.now(),
              role: 'assistant',
              text: `↻ ${switchNote({ to: to.name, from: n.account.name, window: n.window, until: n.until, pinned: n.pinned, blocked: n.blocked })}`,
              system: true
            }
          }
        ])
        // The failed result may still be on its way; let it pass quietly.
        setTimeout(() => {
          accountHandoffRef.current = false
          switchAccountRef.current(to.id, n.again, n.carryOn)
        }, 300)
        return
      }
      if (!n.switchedToAgent) {
        // Every account is out (or, rarely, nowhere was found to go): one line, never a
        // question; main carries the turn on by itself at the first reset.
        limitPendingRef.current = false
        setItems((prev) =>
          prev.some((it) => it.kind === 'msg' && it.msg.id.startsWith(`sys-allout-${n.resumeAt}`))
            ? prev
            : [
                ...prev,
                {
                  kind: 'msg',
                  msg: {
                    id: `sys-allout-${n.resumeAt}-${Date.now()}`,
                    at: Date.now(),
                    role: 'assistant',
                    text: `⏸ ${allOutText(n.resumeAt ?? n.until ?? null, undefined, undefined, n.blocked)}`,
                    system: true
                  }
                }
              ]
        )
        setGenerating(false)
        setThinking(false)
        return
      }
      const agent = n.switchedToAgent
      if (agent) {
        // Every account of this agent is out: another agent takes the chat on.
        const when = n.until ? ` until ${formatReset(n.until)}` : ''
        setItems((prev) => [
          ...prev,
          {
            kind: 'msg',
            msg: {
              id: `sys-limit-${Date.now()}`,
              at: Date.now(),
              role: 'assistant',
              text: n.switchedToAccount
                ? `↻ ${n.account.name} is out of allowance${when} — continuing on ${PROVIDER_LABEL[agent]} · ${n.switchedToAccount.name}, which has the conversation so far.`
                : `↻ ${PROVIDER_LABEL[n.provider]} is out of allowance${when} — continuing on ${PROVIDER_LABEL[agent]}, which has the conversation so far.`,
              system: true
            }
          }
        ])
        setTimeout(() => {
          accountHandoffRef.current = false
          moveToAgentRef.current(agent, n.again, n.carryOn?.place)
        }, 300)
      }
    })
  }, [chatId])
  useEffect(() => {
    // A refused sign-in (2026-12-03): renewed or moved, say so in one line and carry on; nothing
    // worked, the Sign in card (below) takes the error's place.
    const off = window.cove.onAccountsAuth?.((n) => {
      if (n.chatId !== chatId) return
      if (n.phase === 'checking') {
        authPendingRef.current = true
        return
      }
      if (n.note && n.phase !== 'waiting')
        setItems((prev) => [
          ...prev,
          {
            kind: 'msg',
            msg: {
              id: `sys-auth-${Date.now()}`,
              at: Date.now(),
              role: 'assistant',
              text: `↻ ${n.note}`,
              system: true
            }
          }
        ])
      if (n.phase === 'waiting') {
        setGenerating(false)
        setThinking(false)
        void window.cove.authWaitOf?.(chatId).then((w) => w && setAuthWait(w))
        return
      }
      if (!n.byWindow) return
      const to = n.switchedTo?.id ?? n.account.id
      setTimeout(() => switchAccountRef.current(to, undefined, n.carryOn, true), 300)
    })
    const offWait = window.cove.onAuthWait?.((n) => {
      if (n.chatId === chatId) setAuthWait(n.wait)
    })
    void window.cove.authWaitOf?.(chatId).then((w) => setAuthWait(w ?? null))
    return () => {
      off?.()
      offWait?.()
    }
  }, [chatId])
  useEffect(() => {
    // An account reset after every one was out: restart on it and send the
    // instruction that was cut off.
    return window.cove.onAccountsResume?.((n) => {
      if (n.chatId !== chatId) return
      setAuthWait(null)
      // Main's carry-on (quiet) continues the same conversation; otherwise the message.
      const again =
        n.quiet || !inFlightSendRef.current
          ? { text: n.text, images: [], replyTo: undefined }
          : inFlightSendRef.current
      carryOnNext(again, n.place)
      applyRespawnRef.current()
    })
  }, [chatId])
  applyRespawnRef.current = applyRespawn
  /**
   * What the last start reported no longer says what runs once a model is picked: the row
   * names the running model (`runningLabel`), and the restarted agent only reports its own at
   * its next turn, so a pick of Opus left the row on Fable 5.2 as if nothing changed
   * (2026-12-21, "i changed and nothing changed"). Until the new run reports, the pick is it.
   */
  const forgetRunningModel = (): void => {
    setActiveModel(null)
    setReportedCtxWindow(null)
  }
  const pickModel = (value: string): void => {
    if (!modelBelongsTo(value, provider)) return
    if (value !== effectiveModel) {
      // The ref too: the restart below reads it, outside render.
      chatModelRef.current = value
      setChatModel(value)
      void window.cove.chatSetModel?.(chatId, value || null)
    }
    // Always, even when the pick is unchanged: the menu marks the pick, the row names what ran,
    // and picking Opus again on a chat that ran Sonnet restarted it on Opus while the row kept
    // "Sonnet 5.5" until the next turn (2026-12-21, "i click opus but it shows sonnet?").
    forgetRunningModel()
    applyRespawn()
  }
  // The Conductor set this chat's model (conductor_set_model): the same as a pick here.
  // Main says when to restart: now when idle, after the turn when one was running.
  useEffect(() => {
    return window.cove.onChatModelChanged?.((p) => {
      if (p.chatId !== chatId) return
      if (p.model !== null) {
        chatModelRef.current = p.model
        setChatModel(p.model)
        setActiveModel(null)
        setReportedCtxWindow(null)
      }
      if (p.restart) applyRespawnRef.current()
    })
  }, [chatId])
  const pickMode = (value: PermissionMode): void => {
    if (value !== permissionMode) setPermissionMode(value)
    applyRespawn()
  }
  /**
   * Move this chat to the other agent.
   *
   * Unlike model and mode, this cannot resume: the session id on the chat is the
   * old agent's and the new one has never heard of it. setChatProvider clears it,
   * and main's recap hands the incoming agent the conversation so far — so the
   * chat continues rather than starting blank.
   */
  const pickProvider = (value: AgentProvider): void => {
    if (claudeOnly && value !== 'claude') return
    setControlMenu(null)
    if (value === provider) return
    resumeIdRef.current = null
    // The new provider has not started yet: never carry the old provider's
    // "ever started" flag across, or a startup failure loops auto-restart.
    everStartedRef.current = false
    autoRestartsRef.current = []
    setAgentFailed(false)
    setAgentFailReason(null)
    setActiveModel(null)
    setReportedCtxWindow(null)
    setSessionModels(null)
    if (!suspendedRef.current) {
      setReady(false)
      setRestarting(true)
      restartingRef.current = true
      setGenerating(false)
      setThinking(false)
      turnInFlightRef.current = false
    }
    // The picked model belongs to the agent being left — "opus[1m]" means
    // nothing to Codex. Main keeps it for when this agent comes back and gives
    // the new one the pick it had (or its own default) as part of the switch;
    // the effect on `provider` below reads what main decided. This chat's
    // choice, not the app's: clearing the global here was another way one
    // session reached into all the others.
    void setChatProvider(workspaceId, chatId, value, !ownApp)
  }
  /**
   * The person picks another agent in the menu. In the middle of a request that ends it, unfinished,
   * and nobody was told (2026-12-28): the chat says so and offers to send it again. Never by itself:
   * the agent left may have done half of it. What still waits for the next run goes to the new agent
   * anyway (a takeover, a message sent during a restart), so then nothing is offered.
   */
  const pickByHand = (value: AgentProvider): void => {
    const cut =
      value !== provider &&
      !(claudeOnly && value !== 'claude') &&
      turnInFlightRef.current &&
      !takingOverRef.current &&
      !pendingSendsRef.current.length
    const again = cut ? sendAgainOf(turnSendsRef.current) : null
    pickProvider(value)
    if (!cut) return
    turnSendsRef.current = []
    setItems((prev) => [
      ...prev,
      {
        kind: 'msg',
        msg: { id: `sys-switched-${Date.now()}`, at: Date.now(), role: 'assistant', text: switchedLine(PROVIDER_LABEL[value]), system: true }
      }
    ])
    setSwitchOffer(again)
  }
  /** Only once: the offer is gone with the press, before anything else can press it again. */
  const switchOfferRef = useRef(switchOffer)
  switchOfferRef.current = switchOffer
  const sendCutOff = (): void => {
    const again = switchOfferRef.current
    if (!again || turnInFlightRef.current) return
    switchOfferRef.current = null
    setSwitchOffer(null)
    turnSendsRef.current = [again]
    turnInFlightRef.current = true
    streamedThisTurnRef.current = false
    inFlightSendRef.current = again
    retriedEmptyTurnRef.current = false
    const id = agentIdRef.current
    // Its words are in the chat already: no second bubble, here or on the phone.
    if (id && ready && !restartingRef.current) sendToAgent(id, again.text, again.images, again.replyTo, false, true, undefined, { place: Infinity })
    else {
      pendingSendsRef.current.push({ ...again, silent: true, place: Infinity })
      if (agentFailed === true) retry()
      else if (suspendedRef.current) wake()
    }
    setGenerating(true)
    setThinking(true)
  }
  /**
   * An account picked in the Agent menu, of this agent or another. Another agent's account
   * is pinned first and then the chat moves to that agent: IPC is ordered, so main has the
   * pick before the new agent asks which account to start on.
   */
  const pickAccountOf = (p: AgentProvider, accountId: string): void => {
    if (p === provider) return pickAccount(accountId)
    setControlMenu(null)
    pendingSwitchBackRef.current = null
    void window.cove.accountsPick(chatId, accountId)
    pickByHand(p)
  }
  /**
   * Out of allowance on every account of this agent: carry on with another agent.
   * The conversation goes along as a recap (see pickProvider), and the message that
   * hit the limit is sent again, as a switch of account does.
   */
  const moveToAgent = (agent: AgentProvider, fallbackText?: string, place?: number): void => {
    limitPendingRef.current = false
    pendingSwitchBackRef.current = null
    // Main carries messages sent outside this view (phone, Conductor, adopted
    // sessions). They are not necessarily in the composer's in-flight slot.
    const local = inFlightSendRef.current
    const again =
      fallbackText && fallbackText !== local?.text
        ? { text: fallbackText, images: [], replyTo: undefined }
        : local
    // A view can already name the destination while its adopted process still
    // runs the exhausted provider. Picking the same value is a no-op, leaving
    // the retry queued forever and repeating the notice on every later send.
    if (agent === provider) {
      resumeIdRef.current = null
      // Repair the persisted selection too; the outgoing thread may belong to
      // the exhausted provider. IPC writes precede the replacement's start.
      void window.cove.chatUpdate(chatId, { provider: agent, claudeSessionId: null })
      applyRespawn()
    } else pickProvider(agent)
    if (again) {
      carryOnNext(again, place)
      if (suspendedRef.current) wake()
    }
  }
  const moveToAgentRef = useRef(moveToAgent)
  moveToAgentRef.current = moveToAgent
  /**
   * An account this chat was moved off (it had run out) has allowance again, or
   * one higher in the priority order does. Never acted on then and there: a
   * restart to change account kills whatever is running, background tasks and
   * sub-agents included, even with no reply on screen (a real chat lost its
   * work this way). It is remembered, and taken when you next send a message,
   * the moment a new turn starts anyway, and only if nothing runs in the
   * background (see submit).
   */
  const pendingSwitchBackRef = useRef<{
    provider: AgentProvider
    account: { id: string; name: string }
  } | null>(null)
  const switchBack = (n: {
    provider: AgentProvider
    account: { id: string; name: string }
  }): void => {
    pendingSwitchBackRef.current = n
  }
  /** Go back now, carrying the message that is being sent. */
  const applySwitchBack = (
    n: { provider: AgentProvider; account: { id: string; name: string } },
    send: {
      text: string
      images: { mediaType: string; data: string }[]
      replyTo?: { role: 'user' | 'assistant'; text: string }
      msgId?: string
    }
  ): void => {
    const from = accounts.current?.name
    // IPC is ordered: main has the pin before the restarted agent asks for its account.
    void window.cove.accountsSwitch(chatId, n.account.id)
    setItems((prev) => [
      ...prev,
      {
        kind: 'msg',
        msg: {
          id: `sys-switch-back-${Date.now()}`,
          at: Date.now(),
          role: 'assistant',
          text:
            n.provider === provider
              ? `↻ ${n.account.name} has allowance again — back on it${from ? ` from ${from}` : ''}.`
              : `↻ ${PROVIDER_LABEL[n.provider]} · ${n.account.name} has allowance again — back on it, with the conversation so far.`,
          system: true
        }
      }
    ])
    if (n.provider !== provider) pickProvider(n.provider)
    else applyRespawnRef.current()
    pendingSendsRef.current.push({ ...send, held: stopPlaceRef.current + 0.5 })
  }
  const switchBackRef = useRef(switchBack)
  switchBackRef.current = switchBack
  useEffect(() => {
    return window.cove.onAccountsSwitchBack?.((n) => {
      if (n.chatId === chatId) switchBackRef.current(n)
    })
  }, [chatId])
  /**
   * Never show one agent's models while another is running. Codex's arrive with
   * its init event; until they do, a Codex chat offers Default alone rather than
   * Claude's line-up, which it cannot run.
   */
  const modelOptions = (
    (provider === 'claude' ? claudeModels : null) ??
    sessionModels ??
    (provider === 'claude'
      ? MODEL_OPTIONS
      : provider === 'antigravity' && agyList
        ? [{ value: '', label: 'Default', hint: 'Whatever your account uses' }, ...agyList]
        : [MODEL_OPTIONS[0]])
  ).filter((m) => modelBelongsTo(m.value, provider))
  // Superagent's own Auto, right under Default (shared/auto-model.ts). Claude only: the others do not
  // say which of their models is the small one.
  if (provider === 'claude')
    modelOptions.splice(modelOptions[0]?.value === '' ? 1 : 0, 0, {
      value: AUTO_MODEL,
      label: 'Auto',
      hint: autoHint(autoPicked, conductorMain)
    })
  /**
   * The CLI lists every version still available (Opus 4.6 up to 5.5); the menu
   * shows the current one per family and keeps the rest behind "Older models",
   * open only when asked for or when this chat is pinned to one of them.
   */
  const olderModels = modelOptions.filter((m) => m.older)
  const showOlder = olderOpen || olderModels.some((m) => m.value === effectiveModel)
  // A chat pinned to a model the line-up no longer lists (an old "sonnet[1m]")
  // still runs on it — name it rather than claiming Default.
  const appleKind = appleKindOf(effectiveModel)
  // "Auto · Sonnet 5.6": the model that runs, else the one picked for the next turn.
  const autoRuns = activeModel ? shortModel(activeModel) : autoPicked?.label
  const modelLabel = appleKind
    ? APPLE_LABEL[appleKind]
    : onAuto
      ? ['Auto', autoRuns].filter(Boolean).join(' · ')
      : (modelPillLabel(modelOptions, effectiveModel) ??
      (effectiveModel ? shortModel(effectiveModel) : 'Default'))
  // The pick is not always what runs: when a model's allowance is used up, or it is
  // overloaded, a lower one carries the chat until it is back. The pill says what is
  // running, and what was asked for, instead of quietly showing the pick.
  const shift = appleKind
    ? null
    : provider === 'antigravity'
      ? agyModelShift(
          effectiveModel,
          activeModel,
          agyList?.[0]?.value,
          (id) => modelPillLabel(modelOptions, id) ?? id
        )
      : modelShift(effectiveModel, activeModel)
  // What every surface names (the Model row, the box's hover card): the model actually running.
  // One value, so they never disagree (2026-12-21: the hover said Fable 5.2, the row
  // "Opus 5.5 · not Fable"). The pick stays marked in the picker's menu.
  const runningLabel = shift ? shift.running : modelLabel
  /**
   * How much of the agent's memory this conversation fills. The window depends on
   * the model running — read from the id it reports at startup.
   *
   * Opus 5 and Fable 5 are 1M-context models whether or not the id carries the
   * [1m] tag: sessions were measured running with far more than 200K tokens in
   * them (376K on Opus, 846K on Fable), which cannot fit a 200K window and still
   * run — so plain claude-opus-5 / claude-fable-5 were under-reported as 200K and
   * the gauge sat pinned at 100% on a conversation using a fraction of its room.
   * The [1m] tag still forces 1M for the models that offer it as a choice
   * (Sonnet), and everything else is the 200K baseline.
   */
  const guessedWindow =
    reportedCtxWindow ??
    (activeModel && (/\[1m\]/i.test(activeModel) || /opus-?5|opus\b|fable/i.test(activeModel))
      ? 1_000_000
      : 200_000)
  // More in the conversation than the window we guessed can hold: the guess is too small (a
  // model with the 1M window), not a conversation at 420%. Believe the number we measured.
  const ctxWindow =
    (ctxTokens ?? 0) > guessedWindow ? Math.max(1_000_000, guessedWindow) : guessedWindow
  const ctxPercent = Math.min(100, Math.round(((ctxTokens ?? 0) / ctxWindow) * 100))
  // Every stamped reply's new tokens, summed — this chat's running total across
  // its whole lifetime (it's saved on the message, so it survives reloads), plus
  // whatever the in-flight turn has added so far, so the number keeps climbing
  // live instead of jumping only when a turn lands. The amount processed (cache
  // reads included) rides along for the tooltip, and stands in for replies saved
  // before the new-token figure was recorded.
  const sessionUsage = useMemo(() => {
    let added = liveTokens ?? 0
    let processed = 0
    let legacy = false
    for (const it of items) {
      if (it.kind !== 'msg' || !it.msg.tokens) continue
      processed += it.msg.tokens
      if (it.msg.tokensNew === undefined) legacy = true
      else added += it.msg.tokensNew
    }
    return { added, processed, legacy }
  }, [items, liveTokens])
  const sessionTokens = sessionUsage.added || sessionUsage.processed
  const modeLabel = receivedApp
    ? 'Only this agent'
    : (MODE_OPTIONS.find((m) => m.value === permissionMode)?.label ?? 'Full')
  const conductorSettings = useConductorSettings(workspaceId, chatId, conductorMain)
  const browserSetting = useBrowserSetting(
    workspaceId,
    chatId,
    !browserProject && workspaceId !== '__desktop_chat__'
  )
  // What the settings button names, and the folded logo's hover card (lib/chat-settings.ts).
  const notable = notableSettings({
    mode: permissionMode,
    confined: receivedApp,
    untilDone,
    routing: conductorSettings.routing,
    selfAnswer: conductorSettings.selfAnswer,
    ownBrowser: browserSetting.ownName
  })
  const changedSettings = notable.filter((n) => n.changed && n.id !== 'mode')

  // The chat's ⋯ menu: in the project's header when there is one (never over
  // the conversation), in the transcript's corner only where there is none.
  const renderMore = (inToolbar: boolean): React.JSX.Element => (
    <div className={`easy-more${inToolbar ? ' in-toolbar' : ''}`}>
      <button
        className={`easy-more-btn ${moreOpen ? 'open' : ''}`}
        aria-label="More"
        aria-haspopup="menu"
        aria-expanded={moreOpen}
        title="More"
        onClick={() => setMoreOpen((v) => !v)}
      >
        <svg viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="3.5" cy="8" r="1.3" />
          <circle cx="8" cy="8" r="1.3" />
          <circle cx="12.5" cy="8" r="1.3" />
        </svg>
      </button>
      {moreOpen && (
        <>
          <div className="easy-more-scrim" onClick={() => setMoreOpen(false)} />
          <div className="easy-more-menu" role="menu">
            {!hideNewChat && (
              <button
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false)
                  newChat()
                }}
              >
                New chat
              </button>
            )}
            {imageRefs.length > 0 && (
              <button
                role="menuitem"
                onClick={() => {
                  setMoreOpen(false)
                  openImages()
                }}
              >
                Images<span className="easy-more-count">{imageRefs.length}</span>
              </button>
            )}
            {!hideNewChat && isWorktreeChat && wtChanges && (
              <>
                <div className="easy-more-sep" />
                <button
                  role="menuitem"
                  title={
                    wtRepos.length > 0
                      ? `Adds everything this chat changed to ${wtRepos.join(', ')}, then closes the chat.`
                      : 'Adds everything this chat changed to the project as one change, then closes the chat.'
                  }
                  onClick={() => {
                    setMoreOpen(false)
                    window.cove.chatKeepRequest({
                      chatId,
                      workspaceId,
                      projectPath: worktreeProject(cwd),
                      wtPath: cwd
                    })
                  }}
                >
                  Keep changes
                </button>
                <button
                  role="menuitem"
                  className="danger"
                  title="Deletes everything this chat changed — its branch and its working copy, unless another chat works there too. Can't be undone."
                  onClick={() => {
                    setMoreOpen(false)
                    window.cove.chatThrowRequest({ chatId, workspaceId })
                  }}
                >
                  Throw away changes…
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
  // Not on the Conductor's Main: New chat there left the Conductor for a plain chat (the
  // sidebar's + does that), and its pictures open from the transcript, where the viewer steps
  // through all of them.
  const showMore = !conductorMain && items.length > 0 && (!hideNewChat || imageRefs.length > 0)

  return (
    <DecisionPlace.Provider value={decisionPlace}>
    <div
      ref={chatRef}
      className={`easy-chat ${dragOver ? 'drag-over' : ''} ${narrowComposer ? 'narrow' : ''}${
        agentDrag ? ` agent-drag${agentDrag.over ? ' agent-drag-over' : ''}` : ''
      }`}
      data-chat-view={chatId}
      data-user-app={ownApp ? '' : undefined}
      data-conductor-main={conductorMain ? '' : undefined}
      data-selected={focused ? '' : undefined}
      data-floating={floating ? '' : undefined}
      onDragOver={(e) => {
        // Allow the drop (default would block it); the window effect shows the hint.
        if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes(CARD_MIME))
          e.preventDefault()
        else if (conductorMain && e.dataTransfer.types.includes(AGENT_REF_MIME)) {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={onDrop}
    >
      {persistenceError && (
        <div role="alert" className="easy-error">
          <span>{persistenceError}</span>
          <button onClick={saveTranscript}>Retry save</button>
        </div>
      )}
      {dragOver && <div className="easy-drop-hint">Drop a file to add it</div>}
      {agentFailed && (
        <div className="easy-error">
          <span>
            {agentFailed === 'missing-cwd' ? (
              <>
                ⚠ This project&rsquo;s folder isn&rsquo;t there any more — it was moved or deleted.
              </>
            ) : agentFailReason ? (
              <>⚠ {agentFailReason}</>
            ) : everStartedRef.current ? (
              <>
                ⚠ This {agentName} session ended. Retry picks it up where it left off — nothing in
                the conversation is lost.
              </>
            ) : (
              <>
                ⚠ {agentName} could not start. Make sure {PROVIDER_PRODUCT[provider]} is installed
                and you&rsquo;re signed in.
              </>
            )}
          </span>
          <button onClick={() => {
            if (!isModelFailure(agentFailReason)) return retry()
            // Explicit provider Default bypasses the app-wide model, preserves
            // the resume id, and resends only after the person requests it.
            chatModelRef.current = 'default'
            setChatModel('default')
            void window.cove.chatSetModel?.(chatId, 'default')
            if (!pendingSendsRef.current.length)
              pendingSendsRef.current.push(inFlightSendRef.current
                ? { ...inFlightSendRef.current, silent: true, place: Infinity }
                : { text: CARRY_ON_NUDGE, images: [], silent: true, place: Infinity })
            setAgentFailed(false)
            setAgentFailReason(null)
            applyRespawnRef.current()
          }}>{isModelFailure(agentFailReason) ? 'Use provider default and retry' : 'Retry'}</button>
        </div>
      )}
      {/* The tasks/dev-server strip stays in normal flow — floating the pills
          over it is the old bug. The pills themselves live inside the
          transcript below, pinned to its top, so they float over the messages
          and nothing else. */}
      <div className="easy-topstack">
        {loop && (
          <div className={`easy-loop-bar ${loop.paused ? 'paused' : ''}`}>
            <span className="easy-loop-spin" />
            <span className="easy-loop-text">
              {loop.needsUser ? 'Waiting for you' : loop.paused ? 'Paused' : 'Looping'}
              {loop.intervalMs ? ` every ${humanInterval(loop.intervalMs)}` : ''} · run {loop.count}
              {!loop.paused && loop.quiet
                ? ` · nothing to do${loop.quiet > 1 ? ` ×${loop.quiet}` : ''}${
                    loop.nextAt
                      ? `, next at ${new Date(loop.nextAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                      : ''
                  }`
                : ''}
              <span className="easy-loop-prompt"> — “{loop.prompt}”</span>
            </span>
            <button
              className="easy-loop-stop"
              onClick={() => void window.cove.loopPause(chatId, !loop.paused)}
              title={
                loop.paused
                  ? 'Carry on with the next round'
                  : 'Hold the next round. The one running now finishes.'
              }
            >
              {loop.paused ? 'Resume' : 'Pause'}
            </button>
            <button className="easy-loop-stop" onClick={stopLoop}>
              Stop
            </button>
          </div>
        )}
        <TasksPanel chatId={chatId} workspaceId={workspaceId} />
      </div>
      {/* Top right of the project's toolbar: about the chat, out of the
          conversation's way. Only the chat on screen puts its button there. */}
      {toolbarSlot && visible && showMore && createPortal(renderMore(true), toolbarSlot)}
      <div className="easy-transcript">
        {shownPin && (
          <div className="easy-pins" role="region" aria-label="Pinned messages">
            <button
              className="easy-pins-jump"
              title={pins.length > 1 ? 'Show this pin, then the next' : 'Show the pinned message'}
              onClick={() => {
                revealMessage(shownPin.id)
                if (pins.length > 1) setPinCursor((c) => c + 1)
              }}
            >
              <span className="easy-pins-mark" aria-hidden="true">
                {PIN_GLYPH}
              </span>
              <span className="easy-pins-label">
                Pinned{pins.length > 1 ? ` ${pinAt + 1} of ${pins.length}` : ''}
              </span>
              <span className="easy-pins-text">{shownPin.text.replace(/\s+/g, ' ').trim()}</span>
            </button>
            <button
              className="easy-pins-unpin"
              title="Unpin"
              aria-label="Unpin this message"
              onClick={() => togglePin(shownPin)}
            >
              ×
            </button>
          </div>
        )}
        <div
          className="easy-scroll"
          ref={scrollRef}
          onScroll={onScroll}
          onWheelCapture={userWheel}
          onTouchMoveCapture={userScroll}
          onKeyDownCapture={userScrollKey}
          onPointerDown={userScrollDown}
        >
          {incognito && (
            <div className="incognito-notice" data-testid="incognito-notice">
              <GhostGlyph size={15} />
              <span>
                <b>Incognito.</b> Superagent keeps its messages in memory only: the chat and its browser
                are gone when you delete it, quit or update, and cannot be brought back. Your agent
                keeps its own log in a file while the chat is open; it is deleted then too, or at the
                next start after a crash. The chat never shows on your phone, and its browser starts
                signed out. What stays: what your agent makes (files, todos, dates, routines),
                what you download, keys you give your agent (until you remove them in Settings →
                Logins), and what Codex or Antigravity note themselves. Your agent&rsquo;s provider still
                receives what you write.
              </span>
              <button
                onClick={() =>
                  void useStore
                    .getState()
                    .removeChat(workspaceId, chatId, true)
                    .then((stays) => stays && window.alert(`The chat is deleted. ${stays}`))
                }
              >
                Delete now
              </button>
            </div>
          )}
          {showMore && !(toolbarSlot && visible) && renderMore(false)}
          {shownItems.length === 0 && (ready || suspended) && (
            <div className="easy-empty">
              <p>
                {typeof asks === 'object'
                  ? asks.says
                  : asks
                  ? typeof asks === 'string'
                    ? `${agentName} does the work here: ${asks[0].toLowerCase()}${asks.slice(1)}. Tell it what to start with.`
                    : `Ask ${agentName} to do the work here, in the words on its page or your own.`
                  : `Tell ${agentName} what you’d like to build or change.`}
              </p>
            </div>
          )}
          {shownItems.length === 0 && !ready && !suspended && !agentFailed && (
            <div className="easy-empty">Starting Claude…</div>
          )}
          {vrows.length > 0 && (
            <div
              ref={listRef}
              className="easy-virt"
              data-count={vrows.length}
              style={{ height: virtualizer.getTotalSize(), position: 'relative', flex: 'none' }}
            >
              {virtualizer.getVirtualItems().map((vi) => {
                const row = vrows[vi.index]
                const key = rowKeys[vi.index]
                const found = flashRow === vi.index
                const seen = animatedRef.current.has(key)
                return (
                  <div
                    key={key}
                    data-index={vi.index}
                    ref={virtualizer.measureElement}
                    className={`easy-vrow${seen ? ' no-anim' : ''}${found ? ' easy-vrow-found' : ''}`}
                    style={{
                      position: 'absolute',
                      top: 0,
                      left: 0,
                      width: '100%',
                      transform: `translateY(${vi.start - virtualizer.options.scrollMargin}px)`
                    }}
                  >
                    {renderRow(row)}
                  </div>
                )
              })}
            </div>
          )}
          {visiblyWorking && (
            <div className="easy-thinking" data-agent-state={visibleStatus?.state}>
              {/* The brand mark, thinking: a light dot orbiting inside the black
                  tile — the app's own icon, in motion. */}
              <span className="easy-think-mark" aria-hidden="true">
                <span className="easy-think-dot" />
              </span>
              <WorkingTimer label={workingLabel} since={joinedAt} />
              {liveTokens !== null && (
                <span className="easy-live-tokens">
                  {fmtTokens(Math.round(animatedLiveTokens ?? liveTokens))} tokens
                </span>
              )}
              {step ? <StepNow step={step} /> : openSince === null && <PhaseNow chatId={chatId} />}
            </div>
          )}
          {openSince !== null && <WaitingLine key={openSince} chatId={chatId} askedAt={openSince} stepShown={!!step} onGrow={pinWaiting} />}
          {generating && step && stuck && stuck.since === step.since && (
            <StepStuck
              stuck={stuck}
              onStop={async () => {
                const id = agentIdRef.current
                if (id) await window.cove.agentStopStep(id, step.since)
                setStuck(null)
              }}
            />
          )}
          {generating &&
            step &&
            (() => {
              // What you said while it was inside this step: it reaches the agent
              // only when the step returns, so say so, and offer to stop it.
              // One answered on the side waits for nothing any more; the others still do.
              const done = new Set(items.map((it) => (it.kind === 'msg' && it.msg.quick === 'answer' ? it.msg.quickFor : undefined)))
              const waiting = items.filter(
                (it) =>
                  it.kind === 'msg' &&
                  !done.has(it.msg.id) &&
                  it.msg.role === 'user' &&
                  !it.msg.system &&
                  (it.msg.at ?? 0) > step.from
              )
              if (!waiting.length) return null
              return (
                <StepWaiting
                  key={step.id}
                  step={step}
                  count={waiting.length}
                  waitingSince={Math.min(...waiting.map((it) => (it.kind === 'msg' ? it.msg.at ?? Date.now() : Date.now())))}
                  autoCut={conductorMain}
                  approval={approvalWaits}
                  waits={waitsForStep === step.id}
                  finishing={finishesStep === step.id}
                  onStop={answerNow}
                  onMove={moveStep}
                />
              )
            })()}
          {switchOffer && !generating && (
            <div className="easy-step-waiting" role="status" data-testid="switch-offer">
              <span>Shall {agentName} do it instead?</span>
              <button className="easy-step-stop" onClick={sendCutOff}>
                Send it again
              </button>
            </div>
          )}
        </div>
        {/* Floats over the transcript's bottom edge on a transparent fade (no opaque strip that
          cut the last line off hard); the fade keeps it off the text it sits over. */}
        {!atBottom && !(nearEnd && !generating) && shownItems.length > 0 && (
          <div className="easy-scrolldown-bar">
            <button
              className="easy-scrolldown"
              onClick={scrollToBottom}
              title="Jump to the newest message (⌘↓)"
            >
              ↓
            </button>
          </div>
        )}
        {/* An agent opened in the Conductor: its page in a small live picture while it browses. */}
        {inDock && (
          <MiniBrowser
            workspaceId={workspaceId}
            chatId={chatId}
            toolName={lastToolName(items)}
          />
        )}
      </div>
      {dictationUndo && (
        <div className="easy-dictation-undo" role="status">
          <span className="easy-dictation-undo-what">Cleaned up what you said</span>
          <button
            className="easy-link-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={undoCleanup}
            title={`Put back: ${dictationUndo.raw}`}
          >
            Undo
          </button>
          <button
            className="easy-link-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => setDictationUndo(null)}
            aria-label="Keep it"
          >
            Keep
          </button>
        </div>
      )}
      {dictation.error && (
        <div className="easy-dictation-error" role="status">
          Dictation failed: {dictation.error}
          {dictation.micDenied && (
            <button className="easy-link-btn" onClick={() => void window.cove.micOpenSettings()}>
              Open System Settings
            </button>
          )}
          {/* A line with no way off the screen is a defect of its own. */}
          <button className="easy-link-btn" onClick={dictation.dismiss} aria-label="Dismiss">
            Dismiss
          </button>
        </div>
      )}
      {/* A pending permission/guardrail ask for THIS chat, prominent right above
          where you're about to type — not a window-wide modal blocking every
          other chat over one project's decision. A chat you aren't looking at
          shows "Needs you" in the sidebar instead (Sidebar.tsx), so nothing
          waits silently; this is just where you actually answer it. */}
      {/* The agent is stuck on something only a person can do — a captcha, a
          login, a two-factor code — and waits for you to do it. Same place and
          plumbing as a permission ask (sidebar "Needs you", the phone), with
          Done / Skip instead of Approve / Deny. */}
      {authWait && <SignInCard wait={authWait} />}
      {connectAsk && (
        <div className="easy-guard easy-connect" role="alertdialog" aria-modal="false">
          <div className="easy-guard-head">
            <strong>
              {connectAsk.names.length === 1
                ? `${connectAsk.names[0]} is not connected`
                : `${connectAsk.names.join(', ')} are not connected`}
            </strong>
          </div>
          <p className="easy-handoff-what">
            {connectAsk.error ??
              'Connect it here. You sign in to the service in a window of Superagent’s.'}
          </p>
          <div className="easy-guard-actions">
            <button className="easy-guard-deny" onClick={() => setConnectAsk(null)}>
              Not now
            </button>
            <div className="easy-guard-spacer" />
            {connectAsk.names.slice(0, 3).map((n) => (
              <button
                key={n}
                className="easy-guard-trust"
                disabled={!!connectAsk.busy}
                onClick={() => void connectConnector(n)}
              >
                {connectAsk.busy === n ? 'Connecting…' : `Connect ${n}`}
              </button>
            ))}
          </div>
        </div>
      )}
      {guardHere?.kind === 'handoff' && (
        <div className={`easy-pause${guardPause.waiting ? ' wait' : ''}`} {...guardPause.handlers}>
          <HandoffAsk
            ask={guardHere}
            agentName={agentName}
            boxRef={guardRef}
            onAnswer={(yes) => resolveGuardrailAsk(guardHere.requestId, yes, false)}
          />
        </div>
      )}
      {/* The agent needs a key: pasted here, never seen by it (main/keys.ts). */}
      {myKeyAsks.length > 0 && !inCard(myKeyAsks[0].requestId) && (
        <KeyCard
          key={myKeyAsks[0].requestId}
          ask={myKeyAsks[0]}
          agentName={agentName}
          more={myKeyAsks.length - 1}
          boxRef={keyRef}
        />
      )}
      {guardHere?.kind === 'login' && guardHere.card && (
        <KeyUseCard
          key={guardHere.requestId}
          ask={guardHere}
          agentName={agentName}
          boxRef={guardRef}
          onAnswer={(yes, how) => answerKeyUse(guardHere, yes, how)}
        />
      )}
      {guardHere?.kind === 'login' && !guardHere.card && (
        <div className={`easy-pause${guardPause.waiting ? ' wait' : ''}`} {...guardPause.handlers}>
          <LoginAsk
            ask={guardHere}
            agentName={agentName}
            boxRef={guardRef}
            onAnswer={(yes, always) => resolveGuardrailAsk(guardHere.requestId, yes, always)}
          />
        </div>
      )}
      {loginOffer && (
        <LoginOfferCard
          offer={loginOffer}
          onDone={() => setLoginOffer(null)}
        />
      )}
      {guardHere?.kind === 'browser' && (
        <div className={`easy-pause${guardPause.waiting ? ' wait' : ''}`} {...guardPause.handlers}>
          <BrowserAsk
            ask={guardHere}
            agentName={agentName}
            boxRef={guardRef}
            onAnswer={(yes) => resolveGuardrailAsk(guardHere.requestId, yes, false)}
          />
        </div>
      )}
      {guardHere && guardHere.kind !== 'handoff' &&
    guardHere.kind !== 'browser' &&
    guardHere.kind !== 'login' && (
        <div ref={guardRef} className="easy-guard" role="alertdialog" aria-modal="false">
          <div className="easy-guard-head">
            <span className="easy-guard-shield" aria-hidden>
              🛡️
            </span>
            {(() => {
              // What it is about, in words, before Approve (shared with the Conductor's cards).
              const words = describeApproval(guardHere.preview, guardHere.toolName)
              // A question of its own words.
              if (guardHere.toolName === SHIP_PAGE_TOOL)
                return <strong data-testid="guard-line">{guardHere.preview.split('\n')[0]}</strong>
              return (
                <strong data-testid="guard-line">
                  {guardHere.card?.once ?? agentName} {words.line.replace(/^Wants/, 'wants')}
                  {words.risk && (
                    <span className="apx-careful" title={`Careful: ${words.risk}`}>
                      careful · {words.risk}
                    </span>
                  )}
                </strong>
              )
            })()}
          </div>
          <p className="easy-guard-why">
            {/* Ship check's questions have their reason in their own words. */}
            {SHIP_ASKS.includes(guardHere.toolName)
              ? guardHere.preview.split('\n').slice(1).filter((l) => !l.startsWith('First: ')).join(' ')
              : guardHere.why
              ? guardHere.why
              : guardHere.card?.once
                ? guardHere.card.note
                : guardHere.kind === 'permission'
                  ? 'This chat is in Ask mode, so the agent checks with you before it acts. You can also answer this from your phone.'
                  : GUARD_WHY}
          </p>
          {/* An upload's line has said where; what is left to see is the files. */}
          {!SHIP_ASKS.includes(guardHere.toolName) && <CommandPreview
            key={guardHere.requestId}
            open={!!guardHere.card?.once || guardHere.kind === 'guardrail'}
            command={
              (guardHere.toolName === UPLOAD_TOOL &&
                describeApproval(guardHere.preview, UPLOAD_TOOL).command) ||
              guardHere.preview
            }
          />}
          <div className={`easy-guard-actions${guardPause.waiting ? ' wait' : ''}`} {...guardPause.handlers}>
            {/* The same answer as on the Conductor's strip and the agent's card (PermissionButtons):
                Deny left, Allow right, with the keys, and "for the rest of this turn" before Allow, quieter. */}
            <PermissionButtons
              keys
              keysLive={guardKeys}
              testid="guard"
              onAllow={() => resolveGuardrailAsk(guardHere.requestId, true, false)}
              onDeny={() => resolveGuardrailAsk(guardHere.requestId, false, false)}
              extra={
                guardHere.why || guardHere.card?.once || SHIP_ASKS.includes(guardHere.toolName) ? undefined : (
                  <button
                    type="button"
                    className="perm-extra"
                    title="Allow this and anything else it asks until its turn ends"
                    onClick={() => resolveGuardrailAsk(guardHere.requestId, true, true)}
                    data-testid="guard-allow-turn"
                  >
                    Allow for this turn
                  </button>
                )
              }
            />
          </div>
        </div>
      )}
      {/* Pending attachments sit in their own row above the composer, in normal
          flow so they reserve space — they used to float over the transcript and
          cover the last messages. */}
      {(pendingFiles.length > 0 || pendingImages.length > 0 || pendingAgents.length > 0) && (
        <div className="easy-attachments">
          {pendingAgents.map((a) => (
            <AgentAttachment
              key={a.sent}
              workspaceId={workspaceId}
              chip={a}
              onRemove={() => {
                setPendingAgents((prev) => prev.filter((x) => x.sent !== a.sent))
                inputRef.current?.focus()
              }}
            />
          ))}
          {pendingFiles.map((f, idx) => (
            <div key={f.path} className="easy-file-chip" title={f.path}>
              <span className="easy-file-chip-icon">📄</span>
              <span className="easy-file-chip-name">{f.name}</span>
              <button
                className="easy-attachment-remove"
                onClick={() => setPendingFiles((prev) => prev.filter((_, i) => i !== idx))}
                title="Remove"
              >
                ×
              </button>
            </div>
          ))}
          {pendingImages.map((img, idx) => (
            <div key={idx} className="easy-attachment">
              {/* Click to look at it full size before sending. */}
              <img
                src={img.url}
                alt="pasted"
                title="Click to view"
                style={{ cursor: 'zoom-in' }}
                onClick={() => setLightbox(img.url)}
              />
              <button
                className="easy-attachment-remove"
                onClick={() => setPendingImages((prev) => prev.filter((_, i) => i !== idx))}
                title="Remove"
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      {/* In the layout, not floating over it: the chip used to cover the last
          message and the "Working" line. The conversation gives up the room. */}
      {linkCopied && (
        <div className="easy-link-copied" role="status">
          Prompt link copied. Anyone with Superagent who opens it gets this prompt drafted, not
          sent.
        </div>
      )}
      {(queued.length > 0 || replyTarget || shots.length > 0) && (
        <div className="easy-above-input">
          {shots.length > 0 && (
            <div className="easy-shots" role="group" aria-label="Screenshot suggestion">
              <div className="easy-shots-thumbs">
                {shots.map((s) => (
                  <div key={s.name} className="easy-shot" title={s.name}>
                    {/* A look first: the thumbnail is too small to tell which
                        screenshot it is, and attaching on a click meant finding
                        out by sending it. Attach is the button beside. */}
                    <img
                      src={s.url}
                      alt={s.name}
                      title={`${s.name} — click to see it`}
                      onClick={() => setLightbox(s.url)}
                    />
                    <button
                      className="easy-shot-remove"
                      title="Not this one"
                      aria-label="Not this one"
                      onClick={() => dropShots([s.name])}
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <span className="easy-shots-text">
                {shots.length === 1 ? 'Screenshot just taken' : `${shots.length} screenshots`}
              </span>
              <div className="easy-shots-actions">
                <button
                  className="easy-shots-attach"
                  title="⌘⇧A"
                  aria-label={shots.length === 1 ? 'Attach' : 'Attach all'}
                  onClick={() => attachShots(shots)}
                >
                  {shots.length === 1 ? 'Attach' : 'Attach all'}
                  <kbd className="easy-shots-key">⌘⇧A</kbd>
                </button>
                <button
                  className="easy-shots-attach-delete"
                  aria-label={shots.length === 1 ? 'Attach & delete' : 'Attach all & delete'}
                  title={
                    shots.length === 1
                      ? 'Attach it, and move the file to the Trash (⌘⇧D)'
                      : 'Attach them, and move the files to the Trash (⌘⇧D)'
                  }
                  onClick={() => attachShots(shots, true)}
                >
                  {shots.length === 1 ? 'Attach & delete' : 'Attach all & delete'}
                  <kbd className="easy-shots-key">⌘⇧D</kbd>
                </button>
                <button
                  className="easy-shots-attach-delete"
                  aria-label="Delete"
                  title={
                    shots.length === 1
                      ? 'Move the file to the Trash, without attaching it'
                      : 'Move the files to the Trash, without attaching them'
                  }
                  onClick={() => deleteShots(shots)}
                >
                  {shots.length === 1 ? 'Delete' : 'Delete all'}
                </button>
                <button
                  className="easy-shots-dismiss"
                  title="Dismiss"
                  aria-label="Dismiss"
                  onClick={() => dropShots(shots.map((p) => p.name))}
                >
                  ×
                </button>
              </div>
            </div>
          )}
          {queued.length > 0 && (
            <div className="easy-queued">
              {queued.map((m) => (
                <div
                  key={m.id}
                  className={`easy-queued-item ${openQueued === m.id ? 'open' : ''}`}
                  title={openQueued === m.id ? 'Click to fold' : 'Click to see all of it'}
                  onClick={() => setOpenQueued((v) => (v === m.id ? null : m.id))}
                >
                  <span className="easy-queued-icon">⏱</span>
                  {/* One line until clicked; then the whole message, as written. */}
                  <span className="easy-queued-text">
                    {openQueued === m.id
                      ? m.text || (m.images.length ? '🖼 image' : '📎 files')
                      : (m.text || (m.images.length ? '🖼 image' : '📎 files'))
                          .replace(/\s+/g, ' ')
                          .trim()
                          .slice(0, 200)}
                  </span>
                  {/* What it sends with it: the text alone read as if the
                      picture had been lost. Click one to see it full size. */}
                  {m.images.length > 0 && (
                    <span className="easy-queued-thumbs">
                      {m.images.map((img, i) => (
                        <img
                          key={i}
                          src={img.url}
                          alt="attached"
                          title="Click to see it"
                          onClick={(e) => {
                            e.stopPropagation()
                            setLightbox(img.url)
                          }}
                        />
                      ))}
                    </span>
                  )}
                  <span className="easy-queued-when">sends when done</span>
                  <button
                    className="easy-queued-cancel"
                    title="Don't send this"
                    onClick={(e) => {
                      e.stopPropagation()
                      cancelQueued(m.id)
                    }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          {replyTarget && (
            <div className="easy-reply-bar">
              <span className="easy-reply-bar-icon">↩</span>
              <span className="easy-reply-bar-text">
                {replyTarget.text.replace(/\s+/g, ' ').trim().slice(0, 160)}
              </span>
              <button
                className="easy-reply-bar-cancel"
                title="Cancel reply"
                onClick={() => setReplyTarget(null)}
              >
                ×
              </button>
            </div>
          )}
        </div>
      )}
      <SavedPromptsBar
        saved={savedPrompts.saved}
        onUse={restoreSaved}
        onSend={sendSaved}
        onRemove={(p) => savedPrompts.remove(p.id)}
      />
      {pointsAt && (
        <DecisionPointer
          workspaceId={workspaceId}
          d={pointsAt}
          docked={inDock}
          onScreen={decision.onScreen}
        />
      )}
      {/* Main: what the person has to decide sits right above the message box, in the layout, so the
          conversation gives up the room and nothing covers its last message. */}
      {conductorMain && (
        <DecisionCard
          workspaceId={workspaceId}
          chatId={chatId}
          active={focused}
          visible={visible}
          onAnswerOwn={answerOwnAsk}
          onImage={openDecisionImage}
        />
      )}
      <CleanupCard active={focused && !decisionUp} />
      <ConductorIconOffer workspaceId={workspaceId} active={conductorMain && !decisionsOpen} />
      <div className="easy-input-row">
        {mentionMatches.length > 0 && (
          <div className="easy-mention-menu">
            {mentionMatches.map((f, idx) => (
              <button
                key={f.text}
                className={`easy-mention-item ${idx === mentionIndex ? 'active' : ''}`}
                onMouseEnter={() => setMentionIndex(idx)}
                onClick={() => pickMention(f)}
              >
                {mentionKind === 'cmd' ? (
                  <>
                    <span className="easy-mention-name">/{f.text}</span>
                    {commandDescs[f.text] && (
                      <span className="easy-mention-desc">{commandDescs[f.text]}</span>
                    )}
                  </>
                ) : f.hint ? (
                  <>
                    <span className="easy-mention-name">{f.label}</span>
                    <span className="easy-mention-desc">{f.hint}</span>
                  </>
                ) : (
                  f.label
                )}
              </button>
            ))}
          </div>
        )}
        <div className="easy-input-box">
          {agentDrag && (
            <div className="easy-agent-drop" data-testid="agent-drop-hint" aria-hidden="true">
              <span>{agentDrag.over ? 'Drop to attach ' : 'Drop on the chat to attach '}</span>
              <b>{agentDrag.chip?.label ?? 'this agent'}</b>
            </div>
          )}
          {/* Narrow (a split window, a column beside a page): the chat's
              settings are this logo at the front of the box, not a line of
              their own under it. Pressing it lays them out below. */}
          <button
            type="button"
            className={`easy-input-agent${limitPct !== null && limitPct >= 75 ? ' warm' : ''}${controlsOpen && !controlsFolding ? ' on' : ''}`}
            aria-expanded={controlsOpen && !controlsFolding}
            aria-label={controlsOpen ? 'Hide the settings' : 'Show the settings'}
            onClick={toggleControls}
          >
            {/* How much of the account's usage limit is used, as a ring round
                the logo that fills as it is spent, like the sidebar. */}
            {limitPct !== null && (
              <svg className="easy-input-ring" viewBox="0 0 28 28" aria-hidden="true">
                <circle className="track" cx="14" cy="14" r="12" pathLength="100" />
                <circle
                  className={`fill${limitPct >= 90 ? ' hot' : limitPct >= 75 ? ' warm' : ''}`}
                  cx="14"
                  cy="14"
                  r="12"
                  pathLength="100"
                  strokeDasharray={`${Math.max(2, Math.min(100, limitPct))} 100`}
                />
              </svg>
            )}
            <ProviderLogo provider={provider} size={14} />
            {/* On hover: the details the ring stands for. */}
            {!controlsOpen && (
              <span className="easy-input-tip" role="tooltip">
                {limitPct !== null && (
                  <>
                    <span className="tip-row">
                      <b>Usage limit</b>
                      <span>
                        {limitPct}%{limitWindow?.label ? ` · ${limitWindow.label}` : ''}
                      </span>
                    </span>
                    <span className="tip-bar">
                      <i
                        className={limitPct >= 90 ? 'hot' : limitPct >= 75 ? 'warm' : ''}
                        style={{ width: `${Math.max(2, Math.min(100, limitPct))}%` }}
                      />
                    </span>
                    {limitWindow?.resetsAt ? (
                      <span className="tip-hint">
                        Resets{' '}
                        {new Date(limitWindow.resetsAt).toLocaleString([], {
                          weekday: 'short',
                          hour: 'numeric',
                          minute: '2-digit'
                        })}
                      </span>
                    ) : null}
                  </>
                )}
                {ctxTokens !== null && (
                  <span className="tip-row">
                    <b>Memory</b>
                    <span>
                      {ctxPercent}% · {fmtTokens(ctxTokens)} of {fmtTokens(ctxWindow)}
                    </span>
                  </span>
                )}
                <span className="tip-row">
                  <b>Agent</b>
                  <span>
                    {[PROVIDER_PRODUCT[provider], runningLabel].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className="tip-row">
                  <b>Mode</b>
                  <span>{modeLabel}</span>
                </span>
                {changedSettings.length > 0 && (
                  <span className="tip-row">
                    <b>Also on</b>
                    <span>{changedSettings.map((n) => n.text).join(' · ')}</span>
                  </span>
                )}
                {accounts.current && (
                  <span className="tip-row">
                    <b>Account</b>
                    <span>{accounts.current.name}</span>
                  </span>
                )}
                <span className="tip-hint">Click for the settings</span>
              </span>
            )}
          </button>
          <textarea
            ref={inputRef}
            className={`easy-input${pillRuns.some((r) => r.pill) ? ' has-pills' : ''}${
              dictation.state === 'polishing' ? ' dictation-polishing' : ''
            }`}
            value={dictatingInto(input, dictateAtRef.current, dictation.partial)}
            readOnly={!!dictation.partial}
            data-dictating={dictation.state === 'idle' ? undefined : ''}
            placeholder={
              ready || suspended || restarting
                ? hint
                  ? tinyComposer
                    ? (hintShort ?? hint)
                    : hint
                  : tinyComposer
                  ? 'Message…'
                  : narrowComposer || appleChat
                  ? `Message ${agentName}…`
                  : `Message ${agentName}…  (/ commands · @ files · paste an image)`
                : 'Starting…'
            }
            rows={1}
            disabled={composerDisabled({ ready, suspended, restarting, wasReady })}
            onChange={(e) => {
              const el = e.target
              const c = compactMentions(el.value, el.selectionStart, mentionMap)
              if (c.text !== el.value) caretAfterRef.current = c.caret
              history.edited()
              setInput(c.text)
              autoResize()
              updateMention(c.text)
            }}
            onScroll={(e) => {
              if (mirrorRef.current) mirrorRef.current.scrollTop = e.currentTarget.scrollTop
            }}
            onKeyDown={(e) => {
              if (cmdKey(e) && !ctrlKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
                e.preventDefault()
                setAside()
                return
              }
              if (e.key === 'Backspace' && !cmdKey(e) && !e.altKey) {
                const el = e.currentTarget
                if (el.selectionStart === 0 && el.selectionEnd === 0 && pendingAgents.length > 0) {
                  // At the very start of the box, Backspace takes off the last attached agent.
                  e.preventDefault()
                  setPendingAgents((prev) => prev.slice(0, -1))
                  return
                }
                if (el.selectionStart === el.selectionEnd) {
                  const start = pillBefore(input, el.selectionStart, mentionMap)
                  if (start !== null) {
                    e.preventDefault()
                    caretAfterRef.current = start
                    setInput(input.slice(0, start) + input.slice(el.selectionStart))
                    setMentionQuery(null)
                    return
                  }
                }
              }
              if (mentionMatches.length > 0) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  setMentionIndex((i) => (i + 1) % mentionMatches.length)
                  return
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  setMentionIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length)
                  return
                }
                // A whole Conductor command (/compact, /help, /clear…) sends on Enter: completing
                // it first made the person press Enter twice for a command already typed.
                const wholeCmd =
                  e.key === 'Enter' && conductorMain && mentionKind === 'cmd' && !!parseConductorSlash(input)
                if (wholeCmd) setMentionQuery(null)
                else if (e.key === 'Enter' || e.key === 'Tab') {
                  e.preventDefault()
                  pickMention(mentionMatches[mentionIndex])
                  return
                }
                if (e.key === 'Escape') {
                  e.preventDefault()
                  setMentionQuery(null)
                  return
                }
              }
              // ↑ / ↓ / Esc walk through earlier messages (only at the caret's start / end).
              if (
                !dictation.partial &&
                history.onKey(e, (text, caret) => {
                  const el = e.currentTarget
                  caretAfterRef.current = caret === 'start' ? 0 : text.length
                  setInput(text)
                  requestAnimationFrame(() => {
                    const at = caret === 'start' ? 0 : text.length
                    el.setSelectionRange(at, at)
                    autoResize()
                  })
                })
              )
                return
              // Typing while dictated words are being polished: take them as
              // heard, now, rather than make the person wait for the cleanup.
              if (dictation.state === 'polishing' && !cmdKey(e) && !e.altKey) {
                dictation.skipPolish()
                if (e.key === 'Escape') {
                  e.preventDefault()
                  return
                }
              }
              // Esc drops a recording first: if the mic is open that's what the
              // user means by "stop".
              if (e.key === 'Escape' && dictation.state === 'recording') {
                e.preventDefault()
                handsFreeRef.current = false
                dictation.cancel()
                return
              }
              // Esc stops the agent where it is — the terminal's Ctrl-C, and the
              // only thing that reaches it inside a long tool call. Not in the
              // Conductor or an agent opened in it: there Esc means "back" (to the
              // list, or out of the box) and a stop must never happen by accident;
              // ⌘. stops there.
              if (
                e.key === 'Escape' &&
                (generating || thinking) &&
                !conductorMain &&
                !e.currentTarget.closest('[data-testid="agent-docked-chat"]')
              ) {
                e.preventDefault()
                void interruptNow()
                return
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                // ⌘⏎ (or ⌥⏎) while it's working: stop what it's doing and take
                // this message now, instead of queueing it behind the current step.
                // "stop" to a Conductor is no message to take over with: main ends the turn (agent.ts stopTurn),
                // and nothing is told to start the cut step again.
                const onlyStop = conductorMain && !pendingImages.length && !pendingFiles.length && saysStop(input)
                if ((cmdKey(e) || e.altKey) && (generating || thinking) && !onlyStop) {
                  const text = composed(input.trim())
                  const [images, files] = [pendingImages, pendingFiles]
                  if (text || images.length || files.length) {
                    if (text) history.record(text)
                    const msgId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`
                    setItems((prev) => [
                      ...prev,
                      {
                        kind: 'msg',
                        msg: {
                          id: msgId,
                          at: Date.now(),
                          role: 'user',
                          text: withFileNames(text, files),
                          images: images.length ? images.map((im) => im.url) : undefined
                        }
                      }
                    ])
                    setInput('')
                    setPendingImages([])
                    setPendingFiles([])
                    setPendingAgents([])
                    const message = {
                      text: withFilePaths(text, files),
                      images: images.map(({ mediaType, data }) => ({ mediaType, data })),
                      msgId
                    }
                    const up = agentIdRef.current
                    const backgroundLive = bgTasks.length > 0 || runningAgents.some((a) => a.background)
                    if (
                      up &&
                      cutIdRef.current !== up &&
                      (backgroundLive || (conductorMain && step && mayCutStep(step.name)))
                    ) {
                      window.cove.agentSend(up, message.text, message.images, undefined, undefined, undefined, msgId)
                      void answerNow('cmd-enter')
                    } else void interruptNow(message, true, 'cmd-enter')
                    return
                  }
                }
                send()
              }
            }}
          />
          {pillRuns.some((r) => r.pill) && (
            <div ref={mirrorRef} className="easy-input-mirror" aria-hidden="true">
              {pillRuns.map((r, i) =>
                r.pill ? (
                  <span
                    key={i}
                    className={`easy-input-pill${r.agent ? ' agent' : ''}`}
                    data-testid={r.agent ? 'agent-chip' : undefined}
                  >
                    {r.text}
                  </span>
                ) : (
                  <Fragment key={i}>{r.text}</Fragment>
                )
              )}
              {/* A trailing newline lays out as a line in the textarea but not
                  in a div; this keeps the two the same height. */}
              {'\u200b'}
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            multiple
            style={{ display: 'none' }}
            onChange={(e) => {
              attachFiles([...(e.target.files ?? [])])
              e.target.value = '' // allow re-picking the same file
            }}
          />
          {input.trim() && (
            <button
              className="easy-attach easy-save-later"
              onClick={() => setAside()}
              data-keytip="Save for later"
              data-keytip-keys="⌘S"
              data-keytip-hint="Set this aside and write another"
              aria-label="Save for later"
              aria-keyshortcuts="Meta+S"
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinejoin="round"
              >
                <path d="M4.5 2.5h7a1 1 0 0 1 1 1v10l-4.5-3-4.5 3v-10a1 1 0 0 1 1-1z" />
              </svg>
            </button>
          )}
          <PromptLibraryButton box={inputRef} text={boxAsSent} />
          <button
            className="easy-attach"
            onClick={() => fileInputRef.current?.click()}
            disabled={!ready && !suspended && !restarting && agentFailed !== true}
            data-keytip="Attach a file or image"
            aria-label="Attach a file"
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21.44 11.05l-9.19 9.19a5 5 0 0 1-7.07-7.07l9.19-9.19a3.5 3.5 0 0 1 4.95 4.95l-9.2 9.19a1.5 1.5 0 0 1-2.12-2.12l8.49-8.49" />
            </svg>
          </button>
          <button
            className={`easy-mic ${dictation.state === 'recording' ? 'recording' : ''}${
              micCue ? ` cue-${micCue}` : ''
            }`}
            onPointerEnter={dictation.prepare}
            // Hold to talk, or tap for hands-free — the shape Wispr Flow settled
            // on, and the reason a stuck mic used to have no way out.
            onPointerDown={() => {
              if (dictation.state === 'recording') {
                finishDictation()
                return
              }
              micDownAtRef.current = Date.now()
              handsFreeRef.current = false
              startDictation()
            }}
            onPointerUp={() => {
              // A tap (rather than a hold) means "keep listening until I say stop".
              if (Date.now() - micDownAtRef.current < 350) {
                handsFreeRef.current = true
                return
              }
              finishDictation()
            }}
            disabled={dictationBusy(dictation.state)}
            data-keytip={micTip.name}
            data-keytip-keys={micTip.keys}
            data-keytip-hint={micTip.hint}
            aria-label={micTitle}
            aria-keyshortcuts="Alt+Space"
          >
            {dictation.state === 'recording' ? (
              // Bars that move with your voice: the one affordance that answers
              // "is it hearing me?" without a word of explanation. Clicking
              // stops — the button is a toggle once it's listening.
              <span className="easy-mic-wave" aria-hidden="true">
                {[0, 1, 2, 3].map((i) => (
                  <i
                    key={i}
                    style={{
                      height: `${Math.min(
                        13,
                        3 + dictation.level * 22 * (i === 1 || i === 2 ? 1 : 0.6)
                      )}px`
                    }}
                  />
                ))}
              </span>
            ) : dictationBusy(dictation.state) ? (
              <span className="easy-mic-spin" />
            ) : (
              <MicIcon />
            )}
          </button>
        </div>
        {(generating || mainTurn) && (
          <button
            className="easy-stop"
            // Keep the cursor in the composer: a click would move focus here,
            // and the button is gone a moment later.
            onMouseDown={(e) => e.preventDefault()}
            onClick={stop}
            data-keytip="Stop"
            data-keytip-keys={escStops ? '⌘.|Esc' : '⌘.'}
            aria-label="Stop"
            aria-keyshortcuts={escStops ? 'Meta+Period Escape' : 'Meta+Period'}
          >
            <span className="easy-stop-square" />
          </button>
        )}
        {/* Send is shown even while generating IF there's something to send, so a
            mid-run message can be sent now (click, interjects) or held until the
            agent finishes (hold ~½s). Idle, it's the normal send. */}
        {(!generating ||
          !!input.trim() ||
          pendingImages.length > 0 ||
          pendingFiles.length > 0 ||
          pendingAgents.length > 0) && (
          <div className="easy-send-wrap" data-agent-off="">
            <button
              className="easy-send"
              // Keep the cursor in the composer: a click would move focus here.
              onMouseDown={(e) => e.preventDefault()}
              onClick={onSendClick}
              onPointerDown={onSendPointerDown}
              onPointerUp={onSendPointerEnd}
              onPointerLeave={onSendPointerEnd}
              onContextMenu={(e) => {
                // Right-click is the other way to reach the confirm menu, while
                // working. Idle, let the normal context menu be.
                if (!generating) return
                e.preventDefault()
                setSendMenu(true)
              }}
              disabled={
                // The same states submit accepts: switching or a failed start
                // queues the message for the next session (Enter did, the
                // button did not).
                (!ready && !suspended && !restarting && agentFailed !== true) ||
                (!input.trim() &&
                  pendingImages.length === 0 &&
                  pendingFiles.length === 0 &&
                  pendingAgents.length === 0)
              }
              data-keytip={generating ? 'Send now' : 'Send'}
              data-keytip-keys="↩"
              data-keytip-hint={
                generating
                  ? `Hold or right-click to send when it finishes · ⌘↩ ${conductorMain ? 'gets an answer now' : 'stops it and sends'}`
                  : undefined
              }
              aria-label="Send message"
              aria-keyshortcuts="Enter"
            >
              ↑
            </button>
            {sendMenu && (
              <>
                <div className="easy-send-menu-backdrop" onClick={() => setSendMenu(false)} />
                <div className="easy-send-menu" role="menu">
                  <button
                    role="menuitem"
                    onClick={() => {
                      setSendMenu(false)
                      queueForLater()
                    }}
                  >
                    <span className="easy-send-menu-icon">⏱</span>
                    Send when it finishes
                  </button>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setSendMenu(false)
                      send()
                    }}
                  >
                    <span className="easy-send-menu-icon">↑</span>
                    Send now
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
      <div
        className={`easy-controls ${controlsOpen ? 'unfolded' : ''} ${controlsFolding ? 'folding' : ''}`}
      >
        {/* One control for who runs this chat: the agent and, once it has more than one,
            the account. The menu lists each agent with its accounts under it. */}
        <div className="easy-control">
          <button
            className={`easy-control-btn ${controlMenu === 'agent' ? 'open' : ''}`}
            onClick={() => {
              // The numbers are asked for again as the menu opens, so it is never a stale list.
              if (controlMenu !== 'agent') {
                void window.cove.accountsRefreshUsage()
                reloadAccountsRef.current()
              }
              setControlMenu((m) => (m === 'agent' ? null : 'agent'))
            }}
            title="Which agent and account run this chat"
            aria-haspopup="menu"
            aria-expanded={controlMenu === 'agent'}
          >
            {/* Wide, the pill shows the agent's logo and no key. Narrow, the
                logo is the button in the message box that opens this list, so
                here the row is "Agent  Claude Code" like every other row: one
                mark, one job. */}
            <span className="easy-control-key easy-control-key-agent">Agent</span>
            <span className="easy-control-logo">
              <ProviderLogo provider={provider} size={13} />
            </span>
            <span className="easy-control-val">{PROVIDER_PRODUCT[provider]}</span>
            {/* The account, only once there is a choice of them. */}
            {accounts.all.length > 1 && accounts.current && (
              <span className="easy-control-account" data-testid="pill-account">
                {accounts.current.name}
              </span>
            )}
            {/* How much is used, as the sidebar's usage menu and the ring say it. */}
            {limitPct !== null && (
              <span
                className={`easy-account-used ${
                  onCredits ? '' : limitPct >= 90 ? 'high' : limitPct >= 75 ? 'warn' : ''
                }`}
                title={
                  onCredits
                    ? 'The plan allowance is used up; extra usage credits pay for the turns'
                    : undefined
                }
              >
                {onCredits ? 'Credits' : `${limitPct}%`}
              </span>
            )}
            <svg className="easy-control-caret" width="8" height="8" viewBox="0 0 10 10">
              <path
                d="M2 3.5L5 6.5L8 3.5"
                stroke="currentColor"
                strokeWidth="1.4"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {controlMenu === 'agent' && (
            <div className="easy-control-menu easy-control-menu-wide easy-agent-menu" role="menu">
              {AGENT_PROVIDERS.filter((p) => !claudeOnly || p === 'claude').map((p) => {
                const list = p === provider ? accounts.all : (accounts.byProvider[p] ?? [])
                // An agent with a single account needs no row of its own for it.
                const nested = list.length > 1
                return (
                  <div key={p} className="easy-agent-group" data-provider={p}>
                    <button
                      role="menuitem"
                      className={`easy-control-item easy-agent-row${
                        // With its accounts listed, the one in use carries the mark.
                        p === provider && !nested ? ' on' : ''
                      }${p === provider ? ' current' : ''}`}
                      aria-current={p === provider ? 'true' : undefined}
                      onClick={() => pickByHand(p)}
                    >
                      <ProviderLogo provider={p} size={17} />
                      <span className="easy-control-item-text">
                        <span className="easy-control-item-label">{PROVIDER_PRODUCT[p]}</span>
                        {/* How much is left on it, when known: the thing you are
                            choosing between agents on. The description otherwise. */}
                        <span className="easy-control-item-hint">
                          {agentUsage[p] ?? PROVIDER_HINT[p]}
                        </span>
                      </span>
                    </button>
                    {nested &&
                      list.map((a) => {
                        const on = p === provider && a.id === accounts.current?.id
                        // Signed out: the row signs it in again here rather than sending you to Settings.
                        const canSignIn = !!a.needsAuth && a.provider !== 'antigravity'
                        return (
                          <button
                            key={a.id}
                            role="menuitem"
                            className={`easy-control-item easy-account-row${on ? ' on' : ''}${
                              a.needsAuth ? ' needs-auth' : ''
                            }`}
                            onClick={() => {
                              if (!a.needsAuth) return pickAccountOf(p, a.id)
                              setControlMenu(null)
                              void window.cove.accountsSignIn(a.id).then((r) => {
                                if (r.ok) pickAccountOf(p, a.id)
                              })
                            }}
                            disabled={!!a.needsAuth && !canSignIn}
                            title={accountWindowsTip(a)}
                          >
                            <span className="easy-control-item-text">
                              <span className="easy-control-item-label">
                                {a.name}
                                {a.isDefault && <span className="easy-account-default">Default</span>}
                              </span>
                              {/* One line, as the agent rows say it; the whole list of limits with
                                  their reset times is the row's tooltip. */}
                              <span className="easy-control-item-hint easy-account-line">
                                {accountLine(a, canSignIn)}
                              </span>
                            </span>
                          </button>
                        )
                      })}
                    {p === 'claude' &&
                      (keyFormOpen ? (
                        <AccountKeyForm
                          onCancel={() => setKeyFormOpen(false)}
                          onAdded={(id) => {
                            setKeyFormOpen(false)
                            pickAccountOf('claude', id)
                          }}
                        />
                      ) : (
                        <button
                          role="menuitem"
                          className="easy-control-item easy-account-row easy-account-add"
                          onClick={() => setKeyFormOpen(true)}
                        >
                          <span className="easy-control-item-text">
                            <span className="easy-control-item-label">Add API key…</span>
                            <span className="easy-control-item-hint">
                              Run this chat on an Anthropic API key (Console credits)
                            </span>
                          </span>
                        </button>
                      ))}
                  </div>
                )
              })}
            </div>
          )}
        </div>
        <div className="easy-control">
          <button
            className={`easy-control-btn ${controlMenu === 'model' ? 'open' : ''}`}
            onClick={() => {
              if (controlMenu !== 'model')
                void window.cove.appleModels?.(true).then(setAppleRows, () => setAppleRows(null))
              setControlMenu((m) => (m === 'model' ? null : 'model'))
            }}
            title="Model"
          >
            <span className="easy-control-key">Model</span>
            {/* The model actually running, as the box's hover card says it: no "· not X" beside it. */}
            <span className="easy-control-val" data-testid={shift ? 'model-shifted' : undefined}>
              {runningLabel}
            </span>
            <svg className="easy-control-caret" width="8" height="8" viewBox="0 0 10 10">
              <path
                d="M2 3.5L5 6.5L8 3.5"
                stroke="currentColor"
                strokeWidth="1.4"
                fill="none"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
          {controlMenu === 'model' && (
            <div className="easy-control-menu easy-control-menu-wide">
              {groupModelOptions(modelOptions.filter((o) => !o.older || showOlder)).map((row) =>
                row.kind === 'efforts' ? (
                  // One model, one row: Antigravity lists it once per effort.
                  <div
                    key={`efforts-${row.label}`}
                    className={`easy-control-item easy-model-efforts ${row.efforts.some((e) => e.option.value === effectiveModel) ? 'on' : ''}`}
                  >
                    <span className="easy-control-item-label">{row.label}</span>
                    <span className="easy-effort-chips">
                      {row.efforts.map((e) => (
                        <button
                          key={e.option.value}
                          className={`easy-effort-chip ${e.option.value === effectiveModel ? 'on' : ''}`}
                          onClick={() => pickModel(e.option.value)}
                          title={`${row.label}, ${e.effort} effort`}
                        >
                          {e.effort}
                        </button>
                      ))}
                    </span>
                  </div>
                ) : (
                  <button
                    key={row.option.value || 'default'}
                    className={`easy-control-item ${row.option.value === effectiveModel ? 'on' : ''} ${row.option.older ? 'older' : ''}`}
                    onClick={() => pickModel(row.option.value)}
                  >
                    <span className="easy-control-item-label">{row.option.label}</span>
                    <span className="easy-control-item-hint">
                      {/* Naming the resolution here rather than on the pill: the
                        pill showing "Opus 5" while the menu said Default read
                        as though Opus had been picked. */}
                      {row.option.value === '' && activeModel && (!effectiveModel || effectiveModel === 'default')
                        ? `${row.option.hint} — right now ${modelPillLabel(modelOptions, activeModel) ?? shortModel(activeModel)}`
                        : row.option.hint}
                    </span>
                  </button>
                )
              )}
              {olderModels.length > 0 && !showOlder && (
                <button
                  className="easy-control-item easy-control-more"
                  onClick={() => setOlderOpen(true)}
                >
                  <span className="easy-control-item-label">Older models…</span>
                  <span className="easy-control-item-hint">
                    {olderModels.map((m) => m.label).join(', ')}
                  </span>
                </button>
              )}
              {!claudeOnly && appleRows && appleRows.length > 0 && (
                <>
                  <div className="easy-model-section" data-testid="apple-models">
                    Apple
                  </div>
                  {appleRows.map((row) => (
                    <button
                      key={row.value}
                      data-testid={`model-${row.value}`}
                      className={`easy-control-item easy-apple-model ${row.value === effectiveModel ? 'on' : ''} ${row.available ? '' : 'unavailable'} ${row.fix ? 'fixable' : ''}`}
                      aria-disabled={!row.available}
                      onClick={() => {
                        if (row.available) return pickModel(row.value)
                        if (row.fix === 'apple-intelligence-settings') window.cove.appleOpenSettings?.()
                      }}
                    >
                      <span className="easy-control-item-label">{row.label}</span>
                      <span className="easy-control-item-hint">{row.hint}</span>
                    </button>
                  ))}
                </>
              )}
            </div>
          )}
        </div>
        {/* Mode, Until done, Routing, Answers and Browser: one button that names what matters. */}
        <ChatSettings
          open={controlMenu === 'settings'}
          onOpen={(o) => setControlMenu(o ? 'settings' : null)}
          notable={notable}
          mode={permissionMode}
          confined={receivedApp}
          modeChoices={MODE_OPTIONS}
          onPickMode={pickMode}
          untilDone={untilDone}
          onUntilDone={setUntilDone}
          costKnown={provider === 'claude'}
          conductor={conductorSettings}
          browser={browserSetting}
        />
        <WorktreePill
          chatId={chatId}
          cwd={cwd}
          open={controlMenu === 'worktrees'}
          onToggle={() => setControlMenu((m) => (m === 'worktrees' ? null : 'worktrees'))}
        />
        <DevServerPill
          workspaceId={workspaceId}
          open={controlMenu === 'server'}
          onToggle={() => setControlMenu((m) => (m === 'server' ? null : 'server'))}
        />
        {/* Grouped so the two readouts wrap onto a new line TOGETHER when the
            pane is narrow, instead of each independently landing on its own
            near-empty line — Memory alone, then a stray "31.3M tokens" below
            it with nothing else around it. */}
        {(ctxTokens !== null || sessionTokens > 0) && (
          <span className="easy-stats">
            {ctxTokens !== null && (
              <span
                className={`easy-ctx ${ctxPercent >= 75 ? 'warm' : ''}`}
                tabIndex={0}
                role="group"
                aria-label={`Memory ${ctxPercent}% full`}
              >
                {/* Our own tooltip rather than title=""; the native one waits about
                    a second and cannot show the numbers as numbers. */}
                <span className="easy-ctx-tip" role="tooltip">
                  <b>
                    Memory: {ctxTokens.toLocaleString()} of {ctxWindow.toLocaleString()} tokens
                  </b>
                  <span>
                    {activeModel ? `${shortModel(activeModel)} · ` : ''}
                    {ctxWindow >= 1_000_000 ? '1M context window' : '200K context window'}
                  </span>
                  <span>
                    When it fills, older turns are summarised automatically — nothing is lost, but
                    detail fades. /compact does it now, on your terms.
                  </span>
                  {sessionTokens > 0 && (
                    <span>
                      {sessionUsage.added
                        ? `${fmtTokens(sessionUsage.added)} new tokens in this chat so far.`
                        : `${fmtTokens(sessionUsage.processed)} tokens processed in this chat so far.`}
                    </span>
                  )}
                </span>
                <span className="easy-ctx-label">Memory</span>
                <span className="easy-ctx-track">
                  <span
                    className="easy-ctx-fill"
                    style={{ width: `${Math.min(100, ctxPercent)}%` }}
                  />
                </span>
                <span className="easy-ctx-pct">{ctxPercent}%</span>
                {/* The bar only ever reported the problem. Past three quarters it
                    offers the fix too — /compact summarises the conversation and
                    hands the room back, which is otherwise something you have to
                    know to type. */}
                {ctxPercent >= 75 && provider === 'claude' && (
                  <button
                    className={`easy-ctx-compact${compactQueued ? ' queued' : ''}`}
                    data-testid="compact-button"
                    title={
                      generating || thinking
                        ? compactQueued
                          ? 'Compacting as soon as this turn ends (click to cancel)'
                          : 'Claude is working: compact as soon as this turn ends'
                        : 'Summarise the conversation so far to free up memory (/compact)'
                    }
                    onClick={() => {
                      if (generating || thinking) {
                        // Not a dead button while the agent works (a chat on Auto or a loop is
                        // nearly always working): it runs right after this turn.
                        setCompactQueued((q) => !q)
                        return
                      }
                      setAtBottom(true)
                      submitRef.current?.('/compact', [], {
                        files: [],
                        reply: null,
                        keepComposer: true
                      })
                    }}
                  >
                    {compactQueued ? 'Compact next' : 'Compact'}
                  </button>
                )}
              </span>
            )}
            {sessionTokens > 0 && (
              <span
                className="easy-session-tokens"
                title={
                  (sessionUsage.added
                    ? `${sessionUsage.added.toLocaleString()} new tokens in this chat: what the agent wrote, plus what was added to the conversation. `
                    : '') +
                  (sessionUsage.processed
                    ? `${sessionUsage.processed.toLocaleString()} processed in total — every request re-reads the conversation so far from cache, at a fraction of the price.`
                    : '') +
                  (sessionUsage.legacy && sessionUsage.added
                    ? ' Earlier turns were recorded as a total only, so they count towards the second figure and not the first.'
                    : '')
                }
              >
                {sessionUsage.added
                  ? `${fmtTokens(sessionUsage.added)} tokens`
                  : `${fmtTokens(sessionUsage.processed)} processed`}
              </span>
            )}
          </span>
        )}
      </div>
      {/* Running work lives on its own row under the controls, not crammed into
          the Model/Mode line where a handful of jobs would wrap and shove the
          memory gauge around. Background commands the agent left running, plus
          any live sub-agent. Only present when there's something running. */}
      {(() => {
        // A bare `sleep N` with no description is the agent's own wait/poll
        // plumbing, not work worth a pill each — a run of them just drowns out
        // the real jobs, so collapse those into ONE quiet pill. Anything with a
        // description (what the terminal shows) is meaningful and shows
        // individually, as do real jobs and sub-agents.
        const isBareWait = (t: BackgroundTask): boolean =>
          sleepDurationSec(t.command) != null && !t.description
        const waits = bgTasks.filter(isBareWait)
        const jobs = bgTasks.filter((t) => !isBareWait(t))
        if (
          jobs.length === 0 &&
          waits.length === 0 &&
          runningAgents.length === 0 &&
          extraRuns.length === 0
        )
          return null
        const remainMs = waits.length
          ? Math.max(0, ...waits.map((t) => (t.expiresAt ?? now) - now))
          : 0
        const remainS = Math.ceil(remainMs / 1000)
        const remainLabel = remainS >= 60 ? `${Math.round(remainS / 60)}m` : `${remainS}s`
        const groups = groupTasks(jobs)
        const dupes = duplicatesOf(jobs)
        // One quiet action for the strip: copies first (keeps the newest of each),
        // and only when there is no copy, a way to end a crowd of three or more.
        const sweep = dupes.length > 0 ? dupes : jobs.length >= 3 ? jobs : []
        const count =
          groups.length + runningAgents.length + extraRuns.length + (waits.length ? 1 : 0)
        if (runsHidden) {
          return (
            <div className="easy-runs collapsed">
              <button
                className="easy-runs-toggle"
                onClick={toggleRuns}
                title="Show what's running in the background"
              >
                <span className="easy-runs-label-pulse" />
                {count} running in background
                <span className="easy-runs-toggle-hint">Show</span>
              </button>
            </div>
          )
        }
        return (
          <div className="easy-runs">
            <span className="easy-runs-label">
              <span className="easy-runs-label-pulse" />
              Running in background
            </span>
            {groups.map((g) => {
              const t = g.head
              const copies = g.all.length
              const key = `bg-${t.toolUseId}`
              // The agent's description is what the terminal shows and what a
              // person understands ("Research US indie lane"); else the command.
              const name = t.description || bgLabel(t.command)
              const ageText = ageLabel(t.startedAt, now)
              const quiet = isQuiet(t, now)
              return (
                <div className="easy-control" key={t.toolUseId}>
                  <button
                    className={`easy-control-btn easy-run-pill ${controlMenu === key ? 'open' : ''}`}
                    onClick={() => setControlMenu((m) => (m === key ? null : key))}
                    title={t.command}
                  >
                    <span className="easy-run-dot" />
                    <span className="easy-control-val">{name}</span>
                    {copies > 1 && <span className="easy-run-age-inline">×{copies}</span>}
                    <span className="easy-run-age-inline">{ageText}</span>
                  </button>
                  {controlMenu === key && (
                    <div className="easy-control-menu easy-run-menu">
                      {t.description && <div className="easy-run-desc">{t.description}</div>}
                      <div className="easy-run-head">
                        <code>{t.command}</code>
                        <span className="easy-run-age">{ageText}</span>
                      </div>
                      {quiet && (
                        <div className="easy-run-desc">
                          No output for {Math.round((now - (t.outputAt ?? t.startedAt)) / 60000)}{' '}
                          min, and nothing tells Superagent whether it is still running.
                        </div>
                      )}
                      <pre className="easy-run-out">
                        {t.output?.trim() ||
                          (t.manual ? 'No handle to read its output.' : 'Waiting for output…')}
                      </pre>
                      <button
                        className="easy-control-item easy-run-stop"
                        onClick={() => stopBgTasks(g.all)}
                      >
                        <span className="easy-control-item-label">
                          ⏹ {copies > 1 ? `Stop all ${copies}` : 'Stop it'}
                        </span>
                        <span className="easy-control-item-hint">Ask the agent to kill it</span>
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
            {extraRuns.map((r) => {
              // Started before this view opened: main's live list names it (no steps or output here).
              const key = `pub-${r.id}`
              const age = runAge(r.startedAt, now)
              return (
                <div className="easy-control" key={key}>
                  <button
                    className={`easy-control-btn ${r.kind === 'agent' ? 'easy-run-agent' : 'easy-run-pill'} ${controlMenu === key ? 'open' : ''}`}
                    data-testid={r.kind === 'agent' ? 'subagent-pill' : 'bg-pill'}
                    onClick={() => setControlMenu((m) => (m === key ? null : key))}
                    title={runTitle(r, now)}
                  >
                    {r.kind === 'agent' ? (
                      <span className="status-spinner easy-run-agent-spin" />
                    ) : (
                      <span className="easy-run-dot" />
                    )}
                    <span className="easy-control-val">
                      {r.kind === 'agent' ? `🤖 ${r.label}` : r.label}
                    </span>
                    {r.kind === 'task' && age && (
                      <span className="easy-run-age-inline">{age}</span>
                    )}
                  </button>
                  {controlMenu === key && (
                    <div
                      className="easy-control-menu easy-run-menu easy-agent-menu"
                      data-testid={r.kind === 'agent' ? 'subagent-menu' : 'bg-menu'}
                    >
                      <div className="easy-run-head">
                        <b>{r.label}</b>
                        {age && <span className="easy-run-age">{age}</span>}
                      </div>
                      <div className="easy-run-desc">
                        {r.kind === 'agent' ? 'Sub-agent' : 'Background task'} started before this
                        chat was opened, so its steps are not shown here. It is still running.
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
            {runningAgents.map((a) => {
              const key = `agent-${a.toolUseId}`
              const steps = subActivityRef.current.get(a.toolUseId)
              const doing = currentStep(steps)
              const secs = Math.max(1, Math.round((now - a.startedAt) / 1000))
              return (
                <div className="easy-control" key={a.toolUseId}>
                  <button
                    className={`easy-control-btn easy-run-agent ${controlMenu === key ? 'open' : ''}`}
                    data-testid="subagent-pill"
                    onClick={() => setControlMenu((m) => (m === key ? null : key))}
                    title={
                      `Sub-agent working · ${a.label} · ${secs}s` +
                      (doing
                        ? ` · ${doing.name ? `${doing.name} ` : ''}${doing.detail.slice(0, 80)}`
                        : '') +
                      ' — click to see what it is doing'
                    }
                  >
                    <span className="status-spinner easy-run-agent-spin" />
                    <span className="easy-control-val">🤖 {a.label}</span>
                  </button>
                  {controlMenu === key && (
                    <div
                      className="easy-control-menu easy-run-menu easy-agent-menu"
                      data-testid="subagent-menu"
                    >
                      <div className="easy-run-head">
                        <b>{a.label}</b>
                        <span className="easy-run-age">
                          {secs < 120 ? `${secs}s` : `${Math.round(secs / 60)} min`}
                        </span>
                      </div>
                      {(() => {
                        const pr = progressOf(steps)
                        if (!pr.calls && !pr.tasks) return null
                        return (
                          <div className="easy-agent-progress" data-testid="subagent-progress">
                            {pr.tasks && (
                              <span className="easy-agent-bar" aria-hidden="true">
                                <span
                                  style={{
                                    width: `${Math.round((pr.tasks.done / Math.max(1, pr.tasks.total)) * 100)}%`
                                  }}
                                />
                              </span>
                            )}
                            <span>
                              {pr.tasks
                                ? `${pr.tasks.done} of ${pr.tasks.total} tasks done${pr.tasks.now ? ` · on: ${pr.tasks.now}` : ''}`
                                : `${pr.calls} ${pr.calls === 1 ? 'step' : 'steps'}${pr.waiting ? ` · ${pr.waiting} running` : ''}`}
                            </span>
                          </div>
                        )
                      })()}
                      {!steps?.length && (
                        <div className="easy-run-desc">
                          Working. No steps from it have come through.
                        </div>
                      )}
                      <ol className="easy-agent-steps">
                        {(steps ?? []).map((st) => (
                          <li
                            key={st.id}
                            className={`easy-agent-step ${st.kind} ${
                              st.kind === 'tool' ? (st.done ? (st.ok ? 'ok' : 'bad') : 'now') : ''
                            }`}
                          >
                            {st.kind === 'tool' ? (
                              <>
                                <span className="easy-agent-step-mark">
                                  {st.done ? (st.ok ? '✓' : '✕') : '…'}
                                </span>
                                <span className="easy-agent-step-name">
                                  {toolLabel(st.name).verb}
                                </span>
                                <code title={st.detail}>{st.detail}</code>
                              </>
                            ) : st.kind === 'thinking' ? (
                              <span className="easy-agent-step-think">Thinking: {st.detail}</span>
                            ) : (
                              <span className="easy-agent-step-said">{st.detail}</span>
                            )}
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              )
            })}
            {/* All the agent's wait timers, as one calm pill. Not a spinning
              "running" dot — it's deliberately idle time, not work. */}
            {waits.length > 0 && (
              <div className="easy-control">
                <span
                  className="easy-control-btn easy-run-wait"
                  title={
                    `${waits.length} wait timer${waits.length > 1 ? 's' : ''} the agent set` +
                    (remainMs > 0 ? ` · up to ${remainLabel} left` : '')
                  }
                >
                  <span className="easy-wait-dot" />
                  <span className="easy-control-val">
                    waiting{waits.length > 1 ? ` · ${waits.length}` : ''}
                  </span>
                  {remainMs > 0 && <span className="easy-run-age-inline">{remainLabel}</span>}
                </span>
              </div>
            )}
            {/* Put the whole strip away. Nothing is stopped or forgotten: it
                folds to one line with a count, and Show brings it back. */}
            {sweep.length > 0 && (
              <button
                className="easy-runs-clear easy-runs-sweep"
                title={
                  dupes.length > 0
                    ? 'Ask the agent to stop the older copies and keep the newest of each'
                    : 'Ask the agent to stop all of these'
                }
                onClick={() => stopBgTasks(sweep)}
              >
                {dupes.length > 0 ? 'Stop duplicates' : 'Stop all'}
              </button>
            )}
            <button
              className="easy-runs-clear"
              title="Hide this strip — nothing is stopped; it folds to a one-line count"
              onClick={toggleRuns}
            >
              Hide
            </button>
          </div>
        )
      })()}
      {imagesOpen && (
        <ChatImagesView
          images={imageRefs}
          cwd={cwd}
          covered={lightbox !== null}
          onOpen={(shown) => setLightbox(shown.src, shown.origin, shown.key)}
          onClose={() => setImagesOpen(false)}
          onShowInChat={(image) => {
            setImagesOpen(false)
            showInChat(image)
          }}
        />
      )}
      {lightbox && (
        <Lightbox
          image={lightbox}
          gallery={imageRefs}
          cwd={cwd}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
    </DecisionPlace.Provider>
  )
})
