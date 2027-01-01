import { isWatchMessage, watchMessageAllowed } from './watch-message'
import { carriesWatchMessage } from '../shared/watch-message'
import { isLoopRound } from '../shared/loop'
import { noteSend } from './watch-turn'
import { confinedFolder, receivedChatScope } from './user-app-guard'
import { onlyClaude } from './ship-guard'
import { isBeingDeleted, noteStopping } from './chat-stop'
import { interjectionNote } from '../shared/interjection'
import { quietEnd, startWithModelRecovery, type SessionStarter } from './model-recovery'
import { Unanswered } from './unanswered'
import { OwedAnswer } from './owed-answer'
import { noteActivity } from './restart-resume'
import { markAnswers } from '../shared/progress-update'
import { quickReply } from './quick-reply'
import { TurnPhase, type PhaseCall, type PhaseInfo } from '../shared/turn-phase'
import { pressureNow } from './health'
import { askedAgainLine, namesFiles, quickNote, quickPassedOn, saysStop, silentAfterStop, silentNote, stopNote, stoppedLine, waitingWords, withQuickNote, withoutGoOn, type Quick, type StoppedCall } from '../shared/quick-reply'
import { isNudge } from '../shared/system-notice'
import { lastStop, nextPlace, personStopped, placeNow, stopOf, stopOver, stoppedSince, workGiven, workPlace } from './stop-place'
import * as phoneQueue from './phone-queue'
import { ACT_STEP_MAX_MS, MAIN_MOVE_MS, cutStepNote, isActingStep, notReadLine, type CutCall, type CutWhy, type EndStep } from '../shared/queued-interrupt'
import { actingCall, forgetCallIds } from './acting-calls'
import { OpenCalls } from './open-calls'
import { ipcMain, WebContents } from 'electron'
import { noteAttachments } from './attachment-log'
import { broadcastToWindows } from './util'
import { EventEmitter } from 'events'
import { randomUUID } from 'crypto'
import { remoteUserMessage } from './remote-user'
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import { writeWorkspaceMcpConfig } from './mcp'
import { agentLog } from './agent-log'
import { forgetStuckSamples, stepStuck, stopStep } from './stuck-step-watch'
import {
  clearChatSession,
  getDb as getStoreDb,
  getChat,
  swapAgentSession,
  takeCatchUp,
  takeResumeNext,
  loadChatItems,
  getChatProvider,
  setChatProvider,
  setChatSession,
  isChatArchived,
  archiveChats,
  isProjectArchived,
  archiveProject,
  kvGet,
  getChatModel
} from './store'
import type { LegacyItem } from './transcript'
import { askLeanClaude, runModelFor, startClaudeSession, suggestTitleWithClaude } from './claude/session'
import { startRemoteSession } from './remote/remote-session'
import { startAppleSession } from './apple/session'
import { isAppleModel } from '../shared/apple-chat'
import { remoteEnvs, sshBinary } from './remote/remote-ipc'
import { appleTitle } from './apple-model'
import {
  accountEnv,
  accountForChat,
  authFailureFrom,
  accessRefusalFrom,
  authFailureFromEvent,
  LimitGate,
  limitFromEvent,
  type Limit,
  isLimitReply,
  CURRENT_MODEL,
  markAuth,
  markModelLimited,
  markBlocked,
  markLimited,
  agyPoolLimitedUntil,
  recordUsage,
  reportLimit,
  listAccounts,
  pickedByHand,
  limitMarked,
  credentialsWorkAgain,
  moveAfterAuthFailure,
  onAuthRestored,
  type LimitNotice
} from './accounts'
import { forgetKeyProcess, recordKeyTurn } from './key-spend'
import { isBareCompact } from '../shared/conductor-slash'
import { givesWay, madeRoom, ROOM_MAX, tidyDue, tidyingLine } from '../shared/tidy'
import { accountWho, authRefreshedNote, authSwitchNote, signInExpiredText } from '../shared/auth-expired'
import {
  authWaitBus,
  authWaitOf,
  clearAuthWait,
  setAuthWait,
  takeAuthWaitsFor,
  type AuthWait
} from './auth-waits'
import { allOutText, limitCarryOn, switchNote, type CarryOn } from '../shared/account-limits'
import { usageFromClaudeEvent } from './usage'
import { connectorsAskedFor, knownConnectors } from './connectors'
import {
  FALLBACK_PIN_MS,
  fallbackModelFor,
  modelFallbackFrom,
  modelFamily,
  pinAfterFallback,
  pinOver,
  heldModel,
  holdAfterInit,
  type FallbackPin,
  type ModelHold
} from '../shared/model-fallback'
import { CHECK_LIFTED_KEY } from '../shared/spawn-model'
import { isAutoModel } from '../shared/auto-model'
import { noteAutoMessage, resolveAuto } from './auto-model'
import { startCodexSession, suggestTitleWithCodex } from './codex/session'
import { startAntigravitySession, suggestTitleWithAntigravity } from './antigravity/session'
import {
  agyDefaultModel,
  agyModelLabel,
  cachedAgyModelIds,
  noteAgyDefaultModel
} from './antigravity/exec'
import {
  agyFallback,
  agyQuotaPool,
  earliestAgyPoolReset,
  MAX_AGY_FALLBACK_HOPS
} from '../shared/agy-fallback'
import { recapFrom, type RecapItem } from '../shared/recap'
import type {
  AgentBackend,
  AgentImage,
  AgentStartOptions,
  SessionContext,
  SessionHost
} from './agent-backend'
import { shellGapReason } from '../shared/computer-use'
import { setShellGapProbe } from './computer-tools'
import { pastedFolder } from './incognito'
import { isKnownIncognito } from './incognito-ids'
import { conductorOfMain } from './conductor-store'
import {
  decideFold,
  mergeParts,
  stripInterjection,
  windowsFor,
  isFoldableNotice,
  FOLDED_NOTICES_NOTE,
  type FoldPart
} from './fold-sends'
import { DEFAULT_PROVIDER, PROVIDER_LABEL, type AgentProvider } from '../shared/agent-provider'

export type { AgentBackend, AgentImage, AgentStartOptions } from './agent-backend'

/**
 * A chat's agent session — whichever backend is behind it.
 *
 * This file owns what every session shares no matter which CLI runs it: the
 * registry, which window owns a session and what happens when that window goes
 * away, the recap for a session that lost its memory, images pasted into a
 * message, and the bus the renderer, the phone and the transcript all read.
 *
 * It owns nothing about a CLI. Claude Code lives in `claude/session.ts`, Codex
 * in `codex/` and Antigravity in `antigravity/`, behind the `AgentBackend` seam
 * in `agent-backend.ts`; they do not import each other, and the only line where
 * they meet is the `if` at the end of startAgent. A change to one backend cannot
 * regress another.
 */

interface AgentSession {
  id: string
  backend: AgentBackend
  /**
   * The window that drives this session, if any. A session the phone started
   * has none until a window opens its chat and adopts it (see agent:start).
   */
  owner: WebContents | null
  killed?: boolean
  chatId?: string
  workspaceId?: string
  opts: AgentStartOptions
  /** The last `system/init` event, replayed to a window that adopts the session. */
  lastInit?: Record<string, unknown>
  /** The turn of a message that waited is due (noteTurn). */
  begins?: ReturnType<typeof setTimeout>
  /** It has said something: before that it has read nothing. */
  spoke?: boolean
  /** It is about to be replaced and its work sent on (a limit, a sign-in): what is written to it after these goes to the next run. */
  passes?: Set<NextSend>
  /** What was last sent, so a chat no window has open can send it again after a limit. */
  /** `place`: of the work it is (stop-place.ts). */
  lastSend?: { text: string; images: AgentImage[]; midTurn?: boolean; place?: number }
  /** A turn is running: from a message going in until its `result`, and on when another waits. Its events decide in `noteTurn` alone. */
  inTurn?: boolean
  /**
   * Moved to this account while a turn was running (conductor_set_account mid-run): the
   * turn finishes where it started and the agent restarts on this account right after.
   */
  moveAfterTurn?: string
  /** Its model was changed while a turn ran (conductor_set_model): restart on it after the turn. */
  modelAfterTurn?: boolean
  /**
   * Its window let go of it mid-turn (the chat's view went away: a workspace switch, a project
   * closed, any UI change). The turn runs on, owned by main like a phone-run chat, and the process
   * stops once it ends, unless a window shows the chat again first (agent:start adopts it).
   */
  releasedWhy?: string
  /** The account this run is on (its CLAUDE_CONFIG_DIR / token / CODEX_HOME). */
  accountId?: string
  provider?: AgentProvider
  /** The model this process is actually running (updated from `system/init`). */
  runningModel?: string
  /** Held on the model the CLI fell back to, until `until` (shared/model-fallback.ts). */
  fallbackPin?: FallbackPin
  /** Sent to it and not answered yet: a message that takes over carries it along. */
  unanswered: Unanswered<NextSend>
  /** Whether the person still waits for words: which updates are drawn as messages. */
  owed: OwedAnswer
  /** The turn's calls without a result yet, in the order they run. */
  calls: OpenCalls
  /** A Claude CLI on this Mac: the only one that is asked anything on the side (`startQuick`). */
  localClaude?: boolean
  /** What it is doing right now, for the window (`agent:phase`). */
  phase: TurnPhase
  /** Written into the running turn, oldest first: what a quick reply may take back (`resendWith`). */
  mid: MidSend[]
  /** Quick replies of this turn: the conversation does not hold them yet. */
  quicks: { question: string; response: string }[]
  /** Quick replies one after the other; since when one is being looked for. */
  quickLine?: Promise<unknown>
  quickWaiting?: number
  quickSince?: number
  /** Taking messages back and writing them again, one at a time. */
  midLine?: Promise<unknown>
  /** Requests without a word that were ended and made again (`watchSilence`), since the agent last said or did something. */
  reasks?: number
  /** When it last answered a side question: Claude is there. */
  sideAt?: number
  /** What the watch waits with: messages of the person that ask for something. */
  watched?: WeakSet<NextSend>
  watching?: boolean
  /** How often a step was ended to pass on what waited: that takes everything unread along. */
  stepsEnded?: number
  /** Background tasks and sub-agents alive in it, as its CLI says: they end with the process. */
  background?: number
  /** `endStep` is ending its step: what is sent meanwhile waits for that, in order. */
  handing?: boolean
  /** Tokens in the conversation, by its last request; the model's window (shared/tidy.ts). */
  context?: number
  window?: number
  /** When its last turn ended, when the person last wrote, and when anybody else did. */
  turnEndAt?: number
  personAt?: number
  /** What it was given of the person's and no ended turn has read yet (its places, stop-place.ts). */
  given?: number[]
  newsAt?: number
  /** Superagent's own /compact, from the moment it is sent to its result; `ending`: asked to end for a message. */
  tidying?: 'runs' | 'ending'
  tidyEndedAt?: number
  /** It made room. */
  tidyMade?: boolean
  /** The compaction (by its start) a waiting message was told about. */
  tidySaid?: number
  /** Started from Auto (shared/auto-model.ts): its pick is looked at again before each message. */
  auto?: boolean
}

const sessions = new Map<string, AgentSession>()

/** Per chat on Default: the model its last run used, while that cache is warm (shared/model-fallback.ts). */
const modelHolds = new Map<string, ModelHold>()

/**
 * Antigravity quota pools already exhausted & tried for a chat during the
 * current fallback chain. Bounded by MAX_AGY_FALLBACK_HOPS and cleared on any
 * successful turn so fallback can never cycle or retry indefinitely.
 */
const agyFallbackTried = new Map<string, Set<string>>()

/**
 * Everything a session says, for anyone in main who cares — the companion's
 * event log first of all. The renderer bridge below is just one subscriber.
 *
 *  - 'event'       { id, chatId, workspaceId, event }   raw stream-json object
 *  - 'stderr'      { id, chatId, workspaceId, text }
 *  - 'exit'        { id, chatId, workspaceId, code }
 *  - 'resume-lost' { id, chatId, workspaceId }
 *  - 'user'        { id, chatId, workspaceId, text, images, from, localId }
 *  - 'started'     { id, chatId, workspaceId, resume }: `resume` is the conversation it continues, if any
 *  - 'compacting'  { chatId, workspaceId }: its conversation starts to be compacted ('compacted' at the end)
 *  - 'waits-for-room' { chatId, text }: a message of the person waits for that
 *  - 'compacting-ends' { chatId }: that compaction made no room, or gives way to a message
 *  - 'all-read'    { chatId }: a turn ended well with nothing unread
 *  - 'unread'      { chatId }: messages it was given were dropped unread and are sent again
 *  - 'interrupted' { chatId, takingOver?, typed?, closed? }  a deliberate hard interrupt; `typed`: "stop", answered by a turn of its own; `closed` takes the tools whose cards it closed
 *  - 'stopped-idle' { chatId, heard? }                  a Stop with nothing (more) to interrupt
 */
export const agentBus = new EventEmitter()
agentBus.setMaxListeners(50)

export interface AgentSessionInfo {
  id: string
  chatId?: string
  workspaceId?: string
  owned: boolean
}

export function findSessionByChat(chatId: string): AgentSessionInfo | undefined {
  for (const s of sessions.values()) {
    if (s.chatId === chatId)
      return { id: s.id, chatId: s.chatId, workspaceId: s.workspaceId, owned: !!s.owner }
  }
  return undefined
}

/**
 * Switch a chat's running Claude session to another model without a restart (the CLI's `set_model`;
 * null = the CLI's default). Used when a check agent that started on Sonnet is asked for a change
 * (shared/spawn-model.ts). Nothing running: the next start reads the chat's stored pick.
 */
export function setLiveModel(chatId: string, model: string | null): boolean {
  modelHolds.delete(chatId)
  for (const s of sessions.values()) {
    if (s.chatId !== chatId || s.provider !== 'claude' || !s.backend.setModel) continue
    s.fallbackPin = undefined
    s.opts = { ...s.opts, model: model ?? undefined }
    agentLog('model-lift', s.id, `chat=${chatId} -> ${model ?? 'default'}`)
    return s.backend.setModel(runModelFor(model ?? undefined, s.accountId))
  }
  return false
}

/** What a session was started with — to tell whether a requested change needs a restart. */
export function getSessionOpts(id: string): AgentStartOptions | undefined {
  return sessions.get(id)?.opts
}

/** Why this conversation's agent may not use the Mac (shared/computer-use.ts), or null. */
export function shellGapForChat(chatId: string): string | null {
  for (const s of sessions.values())
    if (s.chatId === chatId)
      return shellGapReason(s.opts.provider ?? safeChatProvider(chatId), s.opts.permissionMode)
  return null
}

/** The backend process ids of a conversation's live agents (agent-reclaim.ts records what runs under them). */
export function agentPidsOf(chatId: string, only?: AgentProvider): number[] {
  const out: number[] = []
  for (const s of sessions.values()) {
    if (only && s.provider !== only) continue
    const pid = s.chatId === chatId ? s.backend.pid : undefined
    if (typeof pid === 'number' && pid > 1) out.push(pid)
  }
  return out
}

/** A tool call is open or background work runs. Only Claude says so for certain: any other agent counts as running. */
export function runsSomething(chatId: string): boolean {
  for (const s of sessions.values())
    if (s.chatId === chatId && (s.provider !== 'claude' || s.calls.list().length > 0 || (s.background ?? 0) > 0))
      return true
  return false
}

/** Background work of a chat's agent runs, for certain: only Claude says so, any other agent counts as none. */
export function backgroundRuns(chatId: string): boolean {
  for (const s of sessions.values()) if (s.chatId === chatId && s.provider === 'claude' && (s.background ?? 0) > 0) return true
  return false
}

export function listSessions(): AgentSessionInfo[] {
  return [...sessions.values()].map((s) => ({
    id: s.id,
    chatId: s.chatId,
    workspaceId: s.workspaceId,
    owned: !!s.owner
  }))
}

/**
 * A window takes over a session that was running without one (started from
 * the phone). From here on it streams to that window like any other session,
 * and dies with it on reload — the renderer's own lifecycle rules apply.
 */
function adoptSession(session: AgentSession, owner: WebContents): void {
  session.owner = owner
  session.releasedWhy = undefined
  watchOwner(owner)
  const init = session.lastInit
  if (init) {
    // The renderer waits for init to enable its composer; it already happened.
    setTimeout(() => {
      if (!owner.isDestroyed()) owner.send(`agent:event:${session.id}`, init)
    }, 0)
  }
}

/**
 * Kill every session a renderer owns. A reload tears the page down without running
 * React's effect cleanups, so the chats never get to call agent:stop and their
 * `claude` processes are orphaned — alive, idle on stdin, and unreachable, since
 * the new page has no idea they exist. Left alone each reload (or renderer crash)
 * strands one process per open chat for the life of the app.
 */
function killSessionsOwnedBy(owner: WebContents): void {
  for (const [id, session] of [...sessions]) {
    if (session.owner === owner) stopAgent(id, 'its window reloaded or closed')
  }
}

/**
 * Sessions that died before anyone could hear about it.
 *
 * startAgent returns the id over IPC and the renderer subscribes to
 * agent:exit:<id> only once that round trip lands — but a spawn failure
 * (missing binary, a project folder that no longer exists) arrives on the very
 * next tick, before the subscription exists, so the event went nowhere and the
 * chat span forever saying "Working". Record it here and let the renderer ask.
 */
const deadSessions = new Map<string, { code: number; reason?: string }>()

function markDead(id: string, code: number, reason?: string): void {
  deadSessions.set(id, { code, reason })
  // Long enough for the renderer to ask, short enough not to be a leak.
  setTimeout(() => deadSessions.delete(id), 60_000)
}

/**
 * Same race as deadSessions, for resume-lost: the resume proc can fail before
 * the renderer has subscribed to agent:resume-lost:<id>, dropping the event — so
 * the chat silently continues context-blind with no recap and no notice. Record
 * it so the renderer can ask, exactly like it already asks agent:died.
 */
const resumeLostSessions = new Set<string>()

function markResumeLost(id: string): void {
  resumeLostSessions.add(id)
  setTimeout(() => resumeLostSessions.delete(id), 60_000)
}

/** Renderers we've already wired the teardown handlers onto. */
const watchedOwners = new WeakSet<WebContents>()

function watchOwner(owner: WebContents): void {
  if (watchedOwners.has(owner)) return
  watchedOwners.add(owner)
  // A reload or a navigation away replaces the page that owned these sessions.
  // Same-document navigations (hash changes) keep the page, so they're excluded.
  owner.on('did-start-navigation', (_e, _url, _isInPlace, isMainFrame) => {
    if (isMainFrame) killSessionsOwnedBy(owner)
  })
  owner.on('render-process-gone', () => killSessionsOwnedBy(owner))
  owner.on('destroyed', () => killSessionsOwnedBy(owner))
}

/**
 * Chats whose agent has no memory of what is on screen.
 *
 * A conversation resumes by session id, and Claude comes back with the whole
 * thing. When that session is gone — cleaned up, reinstalled — the fallback is
 * a fresh one, which is better than a dead chat but remembers nothing, while
 * the transcript above it still shows everything. The next message out carries
 * a recap so the reply is not "I don't have prior context".
 *
 * This used to live in the window, which meant a message sent from the phone —
 * companion RPC → main → agent, never through the window — arrived with no
 * history at all. It lives here now, on the one path both clients take.
 */
const contextLost = new Map<string, 'lost' | 'copied'>()

export function markContextLost(chatId: string): void {
  // A copy of another conversation says so, whichever way it is found out.
  if (!contextLost.has(chatId)) contextLost.set(chatId, 'lost')
}

/** A duplicate of another conversation: it has the transcript, and its agent none of the memory. */
export function markContextCopied(chatId: string): void {
  contextLost.set(chatId, 'copied')
}

/**
 * A compact recap of the conversation so far, to re-seed a session that lost
 * its memory. Recent turns only, each clipped — enough for "continue" to mean
 * something without blowing the context window.
 */
/**
 * The recap to put in front of the next message, if this chat's agent has lost
 * its memory — and only in front of ONE message, so the conversation is not
 * re-sent on every turn. Empty when there is nothing to catch up on.
 */
/** Something to put in front of every message to a chat's agent (the Conductor's state); set by index.ts. */
let turnPrefix: (chatId: string, message: string) => string = () => ''
export function setTurnPrefixProbe(fn: (chatId: string, message: string) => string): void {
  turnPrefix = fn
}

export function takeRecap(chatId: string | undefined): string {
  const why = chatId ? contextLost.get(chatId) : undefined
  // Back on a thread of its own after another agent had the chat: only what it missed.
  if (chatId && !why) {
    const from = takeCatchUp(chatId)
    if (from === null) return ''
    const missed = buildRecapFrom(chatId, from)
    return missed
      ? '[You are back in this conversation after another agent carried it on for a while. ' +
          'Your own memory of it is intact; here is what happened since your last turn, so you can ' +
          'continue from where it is now.]\n\n' +
          missed +
          '\n\n---\n\n'
      : ''
  }
  if (!chatId || !why) return ''
  contextLost.delete(chatId)
  // The full recap covers what a catch-up would have; do not send that again later.
  takeCatchUp(chatId)
  const recap = buildRecap(chatId)
  if (!recap) return ''
  return (
    (why === 'copied'
      ? '[This conversation is a copy of another one, so you have no memory of it. '
      : '[The earlier session for this conversation was lost, so you have no memory of it. ') +
    'Here is a recap of what was said before — treat it as the conversation so ' +
    'far and continue from it.]\n\n' +
    recap +
    '\n\n---\n\n'
  )
}

/** The recap of what was said from item `from` on: what a returning agent missed. */
function buildRecapFrom(chatId: string, from: number): string {
  let items: LegacyItem[] = []
  try {
    items = loadChatItems(chatId) as LegacyItem[]
  } catch {
    return ''
  }
  const missed = items.slice(Math.max(0, from))
  return missed.length ? recapFrom(missed as RecapItem[]) : ''
}

export function buildRecap(chatId: string): string {
  // The log does not record which agent said each reply, and after a switch the
  // chat's provider is already the NEW one: naming replies after it told Codex or
  // Antigravity that it had said Claude's words (and one answered "I'm Gemini" in
  // a chat Claude had been running). A neutral speaker reads as a transcript.
  // The first request, the latest exchange and what was done between them
  // (shared/recap.ts).
  let items: LegacyItem[] = []
  try {
    items = loadChatItems(chatId) as LegacyItem[]
  } catch {
    return ''
  }
  return recapFrom(items as RecapItem[])
}

/** The chat's recorded backend, tolerating a chat row that isn't there yet. */
function safeChatProvider(chatId: string): AgentProvider {
  try {
    return getChatProvider(chatId)
  } catch {
    return DEFAULT_PROVIDER
  }
}

export function startAgent(owner: WebContents | null, opts: AgentStartOptions): string {
  // An app somebody sent: its agent reads a stranger's files. Claude only, shut in (session.ts),
  // whatever the chat or the window says. Set here alone: nothing a caller passes counts.
  const confined = receivedChatScope(opts.chatId)
  opts = { ...opts, confined }
  if (confined) {
    const claude = !!opts.chatId && safeChatProvider(opts.chatId) === 'claude' && !isAppleModel(opts.model)
    opts = {
      ...opts,
      cwd: confinedFolder(opts.chatId!, confined),
      provider: 'claude',
      permissionMode: 'acceptEdits',
      model: claude ? opts.model : undefined
    }
  }
  // Its limits hold in Claude alone (shared/ship-check.ts), so nothing else runs it, whoever asks.
  if (!confined && onlyClaude(opts.chatId)) {
    const claude = safeChatProvider(opts.chatId!) === 'claude' && !isAppleModel(opts.model)
    if (!claude) setChatProvider(opts.chatId!, 'claude')
    opts = { ...opts, provider: 'claude', model: claude ? opts.model : undefined }
  }
  if (owner) watchOwner(owner)
  const id = randomUUID()
  const meta = { id, chatId: opts.chatId, workspaceId: opts.workspaceId }
  // A project folder that has been moved or deleted fails as a spawn ENOENT
  // naming the *binary*, which reads as "Claude Code is broken" when it isn't.
  // Catch it here so the chat can say what actually happened.
  if (opts.cwd && !existsSync(opts.cwd)) {
    markDead(id, 1, 'missing-cwd')
    setTimeout(() => {
      agentBus.emit('exit', { ...meta, code: 1 })
      if (owner && !owner.isDestroyed()) owner.send(`agent:exit:${id}`, 1)
    }, 0)
    return id
  }
  // Its copy of the project is being kept or removed (companion/chat-delete.ts): nothing may start in
  // there now. The phone's sends wait before they get here; a window that asks tries again by itself.
  if (isBeingDeleted(opts.chatId)) {
    markDead(id, 1, 'This chat is being deleted from your phone.')
    setTimeout(() => {
      agentBus.emit('exit', { ...meta, code: 1 })
      if (owner && !owner.isDestroyed()) owner.send(`agent:exit:${id}`, 1)
    }, 0)
    return id
  }
  // One agent to a conversation. Whoever asks for a new one (the window
  // restarting it, a message from the phone, a loop) means it to take over, and
  // two on one conversation work in the same folder without knowing of each
  // other: each edits, commits and replies as if it were alone.
  if (opts.chatId) {
    for (const [running, s] of [...sessions])
      if (s.chatId === opts.chatId) stopAgent(running, 'replaced by a new agent for the same chat')
  }
  // A check agent lifted back to the usual model (shared/spawn-model.ts): a window that still holds
  // the old Sonnet pick in its state must not start it on Sonnet again.
  if (opts.chatId && opts.model && modelFamily(opts.model) === 'sonnet') {
    try {
      if (kvGet(CHECK_LIFTED_KEY + opts.chatId) && !getChatModel(opts.chatId))
        opts = { ...opts, model: kvGet('cove.model') || undefined }
    } catch {
      // a store that cannot be read starts it as asked
    }
  }
  // Auto is Superagent's word, not a model: from here on it is the one picked for this chat.
  const auto = isAutoModel(opts.model)
  if (auto) {
    let picked: string | undefined
    try {
      picked = (opts.chatId && resolveAuto(opts.chatId)?.id) || undefined
    } catch {
      // a store that cannot be read starts it on Default
    }
    opts = { ...opts, model: picked }
  }
  const mcpConfig =
    opts.mcpConfigPath ||
    (opts.workspaceId ? writeWorkspaceMcpConfig(opts.workspaceId, opts.chatId) : undefined)

  // No session to resume, but this chat already has a reply in it: this process
  // starts blank underneath an existing conversation. That is the silent
  // context loss — nothing failed, so nothing said so. Gate on an ASSISTANT
  // reply rather than any message: a brand-new chat's first send is already in
  // the transcript by now, so "some message exists" is true on the most common
  // path there is.
  // Switched back to an agent that ran this chat before: its own thread, which
  // the window (it cleared its copy at the switch) does not know.
  // The chat's record says which thread is its agent's own; main writes it when
  // a session starts and when the agent is switched. A window can still hold the
  // id of the agent it ran before: the chat was moved to Antigravity from the
  // phone, the open window kept Claude's id, and Antigravity was asked to resume
  // a Claude thread it has never heard of ("could not be resumed", 2026-11-25).
  if (opts.resumeSessionId && opts.chatId) {
    const recorded = getChat(opts.chatId)
    if (recorded && recorded.claudeSessionId !== opts.resumeSessionId) {
      agentLog(
        'resume-corrected',
        '-',
        `chat=${opts.chatId} asked=${opts.resumeSessionId} recorded=${recorded.claudeSessionId ?? '-'}`
      )
      opts = { ...opts, resumeSessionId: recorded.claudeSessionId ?? undefined }
    }
  }
  if (!opts.resumeSessionId && opts.chatId) {
    const back = takeResumeNext(opts.chatId)
    if (back) opts = { ...opts, resumeSessionId: back }
  }
  if (!opts.resumeSessionId && opts.chatId) {
    const items = (() => {
      try {
        return loadChatItems(opts.chatId) as LegacyItem[]
      } catch {
        return [] as LegacyItem[]
      }
    })()
    if (items.some((it) => it.kind === 'msg' && it.msg.role === 'assistant' && !it.msg.system)) {
      markContextLost(opts.chatId)
    }
  }

  const provider = opts.provider ?? (opts.chatId ? safeChatProvider(opts.chatId) : DEFAULT_PROVIDER)
  // Which subscription this run is on. The chat's own pick when it still has
  // allowance, else the first that does; the CLI's own login by default.
  const account = accountForChat(provider, opts.chatId, { switchBack: true })
  /** The CLI said, on stderr, that this account is refused as a whole. */
  let blockedSaid: string | null = null
  /** The CLI said this account's credentials were refused (stderr or the result); acted on once. */
  let authSaid: string | null = null
  let authActed = false
  /** claude.ai connectors the session started without (init says needs-auth). */
  let unconnected: string[] = []
  /** Connectors this run has already offered to connect: once each. */
  const offered = new Set<string>()
  const limits = new LimitGate()
  // A chat on Default starts on the model its last run used while that cache is warm
  // (shared/model-fallback.ts `heldModel`); a picked model ends the hold.
  const onDefault = !opts.model || opts.model === 'default'
  let runOpts = opts
  if (provider === 'claude' && opts.chatId) {
    if (!onDefault) modelHolds.delete(opts.chatId)
    else {
      const held = heldModel(modelHolds.get(opts.chatId), Date.now())
      if (held) {
        runOpts = { ...opts, model: held }
        agentLog('model-hold', id, `chat=${opts.chatId} starts on ${held} (its last run's, cache warm)`)
      }
    }
  }
  let runningModel: string | null = opts.model ?? null
  let localClaude = false

  const host: SessionHost = {
    ready(backend) {
      // A deliberately stopped session whose backend retried on exit must never
      // be re-inserted into `sessions` as a zombie alongside its replacement.
      if (stoppedOnPurpose.has(id)) {
        noteStopping(opts.chatId, backend.pid)
        backend.kill()
        return
      }
      const existing = sessions.get(id)
      // A backend that retried (resume → fresh) hands back a second one; the
      // session is the same conversation, so it adopts it rather than doubling.
      if (existing) {
        existing.backend = backend
        return
      }
      sessions.set(id, {
        id,
        backend,
        owner,
        chatId: opts.chatId,
        workspaceId: opts.workspaceId,
        opts,
        accountId: account.id,
        provider,
        unanswered: new Unanswered(provider === 'claude'),
        owed: owedAnswerOf(opts.chatId),
        calls: new OpenCalls(),
        localClaude,
        phase: new TurnPhase(Date.now(), provider === 'claude' && !isAppleModel(opts.model)),
        mid: [],
        quicks: [],
        ...(auto && provider === 'claude' ? { auto } : {}),
        ...(runningModel ? { runningModel } : {})
      })
      if (opts.chatId) forgetCallIds(opts.chatId)
      agentBus.emit('started', { ...meta, resume: opts.resumeSessionId })
      agentLog(
        'start',
        id,
        `chat=${opts.chatId ?? '-'} by=${owner ? 'window' : 'main'} resume=${opts.resumeSessionId ?? '-'} account=${account.name} model=${runOpts.model ?? '-'}`
      )
    },
    event(event) {
      const session = sessions.get(id)
      // What the CLI says about our own /compact (a limit, an error) is no answer to anybody.
      if (session?.tidying && event?.type === 'assistant' && (event.message as { model?: string } | undefined)?.model === '<synthetic>') {
        if (limitFromEvent(event)) limits.limitSaid()
        return
      }
      /** This result ends our own /compact: nothing was asked, so nothing is ever sent again for it. */
      const own = !!session?.tidying && event?.type === 'result' && !event.parent_tool_use_id
      if (session && event) session.spoke = true
      session?.unanswered.event(event)
      if (event && session?.owed.event(event)) markAnswers(event)
      session?.calls.event(event)
      if (session && event) {
        noteFirstAnswer(session, event)
        if (saysSomething(event)) session.reasks = 0
        session.phase.event(event, session.calls.list().length)
        if (event.type === 'result' && !event.parent_tool_use_id) {
          session.quicks = []
          // Not our own /compact, and not a turn we ended ourselves.
          if (!own && !session.handing && !cutRuns.has(id)) turnRead(session, event.is_error === true)
        }
        noteTurn(session, event)
        noteRoom(session, event)
      }
      if (session && event?.type === 'system' && event.subtype === 'background_tasks_changed')
        session.background = Array.isArray(event.tasks) ? event.tasks.length : 0
      if (event?.type === 'system' && event?.subtype === 'init') {
        if (session) session.lastInit = event
        // Not "the credentials work": init comes before the first request, and an expired
        // login still starts. A turn that ends well clears the refusal (below).
        const servers = (event as { mcp_servers?: { name?: string; status?: string }[] })
          .mcp_servers
        unconnected = (Array.isArray(servers) ? servers : [])
          .filter((m) => m.status === 'needs-auth' && m.name?.startsWith('claude.ai '))
          .map((m) => m.name!.slice('claude.ai '.length))
        // Stamp the backend onto the chat alongside the session id it just
        // issued: a Codex thread id resumed with `claude --resume` finds
        // nothing, and the conversation silently starts over.
        const sid = event.session_id
        if (opts.chatId && typeof sid === 'string' && sid) {
          try {
            setChatSession(opts.chatId, sid, provider)
          } catch {
            // A chat row that no longer exists is not worth failing a turn over.
          }
        }
      }
      const refused = authFailureFromEvent(event)
      if (refused) {
        markAuth(account.id, refused)
        authSaid = refused
      } else if (event?.type === 'result' && event.is_error === false && !own) markAuth(account.id, null)
      // The account's sign-in was refused: never a raw error and silence (2026-12-03). The window
      // hears it before the failed result, so it holds its generic note back; then the chat is sent
      // on with fresh credentials, on another account, or waits on a Sign in card.
      if (
        event?.type === 'result' &&
        event.is_error &&
        !own &&
        authSaid &&
        !authActed &&
        opts.chatId &&
        !limitFromEvent(event)
      ) {
        authActed = true
        startAuthRecovery(id, opts.chatId, provider, account.id, authSaid)
      }
      // A claude.ai connector the turn needed is not signed in: the window
      // offers to connect it there and then, instead of the CLI's "run /mcp".
      if (provider === 'claude' && opts.chatId) {
        const known = [
          ...unconnected,
          ...knownConnectors(account.id)
            .filter((c) => c.status === 'needs-auth')
            .map((c) => c.name)
        ]
        const asked = connectorsAskedFor(event, known).filter((n) => !offered.has(n))
        if (asked.length) {
          asked.forEach((n) => offered.add(n))
          broadcastToWindows('connectors:needs-auth', {
            chatId: opts.chatId,
            accountId: account.id,
            names: asked
          })
        }
      }
      // Which model this session really runs (Default resolves to one here).
      if (event?.type === 'system' && event.subtype === 'init' && typeof event.model === 'string') {
        runningModel = event.model
        if (session) session.runningModel = event.model
        if (provider === 'claude' && opts.chatId && onDefault) {
          const h = holdAfterInit(modelHolds.get(opts.chatId), event.model, Date.now())
          if (h) modelHolds.set(opts.chatId, h)
        }
        if (provider === 'antigravity' && !opts.model && !event.model_fallback)
          noteAgyDefaultModel(event.model)
      }
      // An API key has no allowance windows: what its turns cost is counted instead.
      if (account.kind === 'apikey' && event?.type === 'result')
        recordKeyTurn(account.id, id, event as Record<string, unknown>)
      // Every Claude turn says how much of this account's allowance is used.
      const usage = usageFromClaudeEvent(event)
      if (usage) recordUsage(account.id, usage)
      // The CLI's own "You've hit your 5-hour limit" arrives as an ordinary reply, and
      // a turn can end on it as a success: remember that it was the last word.
      if (event?.type === 'assistant') {
        const msg = event.message as { model?: string } | undefined
        if (msg?.model === '<synthetic>' && limitFromEvent(event)) limits.limitSaid()
        else limits.said()
      }
      // The model ran out, not the account: the CLI carries on with the next
      // one down. Say so (the phone hears it from the bus).
      const fellBack = modelFallbackFrom(event)
      if (fellBack) {
        limits.fellBack()
        // Hold the session there instead of letting the CLI try the first choice
        // again next turn: every switch re-writes the conversation into the other
        // model's cache. Back after FALLBACK_PIN_MS, a restart or the person's pick.
        const held = sessions.get(id)
        let pinnedMs: number | undefined
        if (provider === 'claude' && held?.backend.setModel) {
          const pin = pinAfterFallback(held.fallbackPin, fellBack, runModelFor(runOpts.model, account.id), Date.now())
          if (pin && held.backend.setModel(pin.model)) {
            held.fallbackPin = pin
            pinnedMs = FALLBACK_PIN_MS
            agentLog('model-pin', id, `chat=${opts.chatId ?? '-'} ${fellBack.original || '?'} -> ${pin.model} for ${FALLBACK_PIN_MS / 60_000}m`)
          } else if (held.fallbackPin) pinnedMs = Math.max(0, held.fallbackPin.until - Date.now())
        }
        agentBus.emit('model-fallback', { ...meta, ...fellBack, ...(pinnedMs ? { pinnedMs } : {}) })
      }
      if (event?.type === 'result') {
        const ended = sessions.get(id)
        const hold = opts.chatId ? modelHolds.get(opts.chatId) : undefined
        if (hold && onDefault) hold.lastTurn = Date.now()
        // Ours that never got a result (model-recovery.ts): a limit heard by now is the next turn's, whose result is to come.
        const skipped = own && event.own_skipped === true
        const said = skipped ? null : limits.result(event)
        if (own && !skipped) {
          // Known for the next message, which then moves by itself, once and with its own words.
          if (said) holdOut(id, account.id, said, runningModel)
          else if (blockedSaid) markBlocked(account.id, blockedSaid)
          blockedSaid = authSaid = null
        }
        const out = own ? null : said
        // A clean turn clears any in-flight same-provider fallback chain for this chat.
        if (!out && !event.is_error && opts.chatId) agyFallbackTried.delete(opts.chatId)
        // Moved mid-run and the turn ended well: restart on the new account now. (A turn
        // that ended on a limit is carried on below by carryOnAfterLimit instead.)
        if (ended?.moveAfterTurn && !out) moveAtTurnEnd(id, ended.moveAfterTurn)
        if (ended?.modelAfterTurn) modelAtTurnEnd(id)
        if (out)
          agentLog(
            'limit-acted',
            id,
            `chat=${opts.chatId ?? '-'} provider=${provider} is_error=${String(event.is_error)}`
          )
        // Once per process: a second notice would offer the switch twice.
        if (out && opts.chatId && limitTold.has(id)) waitsAgain(id, opts.chatId)
        else if (out && opts.chatId) {
          limitTold.add(id)
          // Before the result goes to the window, so the card is what it shows
          // for this turn rather than the generic "hit an error" note.
          // A limit that did not name its model is the one this session runs
          // (Default is Fable where the account has it).
          if (out.model === CURRENT_MODEL)
            out.model = provider === 'claude' ? (modelFamily(runningModel) ?? 'fable') : undefined
          // Antigravity's quotas are pooled by model family (Gemini vs Claude/GPT):
          // mark the exhausted pool, bound retries, and move to another pool on the
          // same account before calling the whole account out.
          const agyFrom =
            provider === 'antigravity'
              ? (runningModel ?? agyDefaultModel() ?? cachedAgyModelIds()[0] ?? null)
              : null
          let agyTo: string | null = null
          let agyUntil: number | null = null
          if (agyFrom && !out.blocked) {
            const fromPool = agyQuotaPool(agyFrom)
            agyUntil = markModelLimited(`agy:${fromPool}`, out.until)
            const tried = agyFallbackTried.get(opts.chatId) ?? new Set<string>()
            tried.add(fromPool)
            agyFallbackTried.set(opts.chatId, tried)
            if (tried.size <= MAX_AGY_FALLBACK_HOPS) {
              agyTo = agyFallback(
                agyFrom,
                cachedAgyModelIds(),
                (pool) => tried.has(pool) || !!agyPoolLimitedUntil(pool)
              )
            }
          }
          const fallback = provider === 'claude' && out.model ? fallbackModelFor(out.model) : null
          if (out.blocked) {
            // The account itself is refused: held out for a while, the chat moves on at once.
            carryOnAfterLimit(id, opts.chatId, blockedNotice(id, opts.chatId, provider, account.id, out.blocked))
          } else if (agyFrom && agyTo) {
            const until = agyUntil ?? markModelLimited(`agy:${agyQuotaPool(agyFrom)}`, out.until)
            const fromLabel = agyModelLabel(agyFrom)
            const toLabel = agyModelLabel(agyTo)
            const cutCarry = limitCarryOn(sessions.get(id)?.lastSend, canResume(opts.chatId))
            broadcastToWindows('accounts:model-limit', {
              chatId: opts.chatId,
              model: agyFrom,
              fallback: agyTo,
              until,
              modelLabel: fromLabel,
              fallbackLabel: toLabel,
              ...(sessions.get(id)?.lastSend?.text ? { again: sessions.get(id)!.lastSend!.text } : {}),
              carryOn: cutCarry ? { text: cutCarry.text, quiet: cutCarry.quiet, place: cutCarry.place } : null
            })
            agentBus.emit('model-fallback', {
              ...meta,
              original: agyFrom,
              fallback: agyTo,
              trigger: 'usage_limit'
            })
            carryOnAfterLimit(id, opts.chatId, null, false, { from: fromLabel, to: toLabel })
          } else if (out.model && fallback) {
            // One model is out, not the account: remember it until the reset
            // (runModelFor starts chats on the next one down meanwhile) and
            // have the window restart this one on it and send again.
            const until = markModelLimited(out.model, out.until, account.id)
            const cutCarry = limitCarryOn(sessions.get(id)?.lastSend, canResume(opts.chatId))
            broadcastToWindows('accounts:model-limit', {
              chatId: opts.chatId,
              model: out.model,
              fallback,
              until,
              ...(sessions.get(id)?.lastSend?.text ? { again: sessions.get(id)!.lastSend!.text } : {}),
              carryOn: cutCarry ? { text: cutCarry.text, quiet: cutCarry.quiet, place: cutCarry.place } : null
            })
            agentBus.emit('model-fallback', {
              ...meta,
              original: out.model,
              fallback,
              trigger: 'usage_limit'
            })
            carryOnAfterLimit(id, opts.chatId, null)
          } else {
            agyFallbackTried.delete(opts.chatId)
            const agyAllOutUntil =
              provider === 'antigravity' && agyFrom
                ? earliestAgyPoolReset(
                    new Set([
                      'gemini',
                      '3p',
                      agyQuotaPool(agyFrom),
                      ...cachedAgyModelIds().map(agyQuotaPool)
                    ]),
                    agyPoolLimitedUntil
                  )
                : null
            carryOnAfterLimit(
              id,
              opts.chatId,
              reportLimit(
                opts.chatId,
                provider,
                account.id,
                agyAllOutUntil ?? out.until,
                out.window,
                sessions.get(id)?.lastSend?.text,
                {
                  again: sessions.get(id)?.lastSend,
                  resumable: canResume(opts.chatId)
                }
              )
            )
          }
        }
      }
      if (own && !session?.tidyMade) event = quietEnd(event)
      agentBus.emit('event', { ...meta, event })
      // The CLI finished compacting this conversation (a /compact, or its own at the limit).
      if (event.type === 'system' && event.subtype === 'compact_boundary' && meta.chatId) {
        const cm = (event.compact_metadata ?? {}) as { pre_tokens?: number; post_tokens?: number; trigger?: string }
        agentBus.emit('compacted', {
          chatId: meta.chatId,
          workspaceId: meta.workspaceId,
          pre: cm.pre_tokens,
          post: cm.post_tokens,
          trigger: cm.trigger
        })
      }
      const o = session?.owner
      // Ended for a message that goes in now: the window stays at work, whoever ended it.
      if (o && !o.isDestroyed()) o.send(`agent:event:${id}`, session?.handing && event.type === 'result' ? { ...event, goes_on: true } : event)
      // A turn its window let go of has ended and no window took it back: now it may stop.
      if (event?.type === 'result') {
        const s = sessions.get(id)
        if (s?.releasedWhy && !s.owner && !s.inTurn && !s.backend.kept)
          setTimeout(() => {
            const now = sessions.get(id)
            if (now?.releasedWhy && !now.owner && !now.inTurn)
              stopAgent(id, `${now.releasedWhy}, after its turn ended`)
          }, 0)
      }
    },
    stderr(text) {
      const refused = authFailureFrom(text)
      if (refused) {
        markAuth(account.id, refused)
        authSaid = refused
      }
      // The CLI gave up at start because the account itself is refused (no result follows).
      const noAccess = accessRefusalFrom(text)
      if (noAccess) blockedSaid = noAccess
      agentBus.emit('stderr', { ...meta, text })
      const o = sessions.get(id)?.owner
      if (o && !o.isDestroyed()) o.send(`agent:stderr:${id}`, text)
    },
    exit(code, reason) {
      const session = sessions.get(id)
      // Ended on "organization has disabled … access" with no failed result to act on:
      // move the chat on now, as a result carrying it would have.
      if (blockedSaid && !limitTold.has(id) && opts.chatId && session && !session.killed) {
        limitTold.add(id)
        carryOnAfterLimit(id, opts.chatId, blockedNotice(id, opts.chatId, provider, account.id, blockedSaid))
      }
      sessions.delete(id)
      limitTold.delete(id)
      forgetStuckSamples(id)
      agentLog(
        'exit',
        id,
        `chat=${meta.chatId ?? '-'} code=${code} reason=${reason ?? '-'} asked=${stoppedOnPurpose.has(id) || !!session?.killed}`
      )
      forgetKeyProcess(id)
      if (session?.killed) return
      // Refused before any result came (the CLI gave up at start): the same recovery.
      if (authSaid && !authActed && opts.chatId && session) {
        authActed = true
        startAuthRecovery(id, opts.chatId, provider, account.id, authSaid, session)
      }
      // A quiet stop (stopAgent's `quiet`): the window lets the chat sleep, never restarts it.
      markDead(id, code, quietStops.delete(id) ? 'stopped' : reason)
      // stopAgent has already taken the session out of the map, so `killed`
      // above never sees it: say here that this exit was asked for.
      agentBus.emit('exit', { ...meta, code, deliberate: stoppedOnPurpose.delete(id) })
      const o = session?.owner ?? owner
      if (o && !o.isDestroyed()) o.send(`agent:exit:${id}`, code)
    },
    resumeLost() {
      if (stoppedOnPurpose.has(id)) return
      notifyResumeLost(sessions.get(id)?.owner ?? owner, meta)
    },
    startsOver: (first) => wholeStateFor(opts.chatId, first),
    limit(limit) {
      // Held until the turn's result says whether it ended the turn (LimitGate).
      limits.hold(limit)
      agentLog(
        'limit-seen',
        id,
        `chat=${opts.chatId ?? '-'} provider=${provider} until=${limit.until ?? '-'} model=${limit.model ?? '-'}`
      )
    },
    usage(usage) {
      recordUsage(account.id, usage)
    }
  }

  const ctx: SessionContext = {
    mcpConfigPath: mcpConfig,
    env: accountEnv(account.id),
    accountId: account.id
  }
  // The one place the backends meet. Below this line nothing is shared: each
  // starter owns its own process, its own wire format and its own retry.
  // A chat pinned to a cloud environment runs there, in tmux, and survives this Mac sleeping
  // (main/remote/). Claude only for now, and never a Conductor's Main (it needs this Mac's tools).
  const remoteEnv =
    provider === 'claude' && opts.chatId && !confined
      ? remoteEnvs.envForChat(opts.chatId, !conductorOfMain(getStoreDb(), opts.chatId))
      : null
  // Apple's model picked in the menu (shared/apple-chat.ts): a plain chat on this Mac or Apple's
  // Private Cloud Compute, whichever agent the chat is on, never a CLI.
  if (isAppleModel(opts.model)) startAppleSession(opts, host)
  else if (remoteEnv && opts.chatId) {
    const chatId = opts.chatId
    startRemoteSession(
      {
        env: remoteEnv,
        chatId,
        sshBin: sshBinary(),
        resumeSessionId: opts.resumeSessionId,
        model: opts.model || undefined,
        permissionMode: opts.permissionMode === 'ask' ? undefined : opts.permissionMode,
        store: remoteEnvs.runStore(chatId),
        onLink: (up) =>
          broadcastToWindows('chat:notice', {
            chatId,
            text: up
              ? `Reconnected to ${remoteEnv.name}.`
              : `Lost the link to ${remoteEnv.name}. The agent keeps working there; reconnecting.`
          })
      },
      host
    )
  } else {
    // Every future provider must supply a starter here and uses the same repair boundary.
    const starters: Record<AgentProvider, SessionStarter> = {
      claude: startClaudeSession, codex: startCodexSession, antigravity: startAntigravitySession
    }
    localClaude = provider === 'claude'
    const claudeOpts = isMainChat(opts.chatId) ? { ...runOpts, compactWindow: ROOM_MAX } : runOpts
    startWithModelRecovery(starters[provider], provider === 'claude' ? claudeOpts : opts, ctx, host)
  }
  // What was sent while the run before this one was being interrupted.
  if (opts.chatId) passOn(opts.chatId, 0)
  return id
}

/**
 * Put a pasted image on disk and hand back the path.
 *
 * The image also travels inline, which is the fast path and normally all that
 * is needed. But an inline image is attached to one message: if that message
 * arrives mid-turn, or the session is later resumed, the agent can end up
 * unable to see the picture the user is plainly talking about — it went
 * looking for "wherever the app saved it" and there was nothing there. Now
 * there is, and the path travels as text, which nothing drops.
 */
function saveImageForAgent(im: AgentImage, chatId?: string): string | null {
  try {
    const dir = pastedFolder(chatId && isKnownIncognito(chatId) ? chatId : undefined)
    mkdirSync(dir, { recursive: true })
    const ext = (im.mediaType.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '')
    const file = join(dir, `paste-${Date.now()}-${randomUUID().slice(0, 8)}.${ext}`)
    writeFileSync(file, Buffer.from(im.data, 'base64'))
    return file
  } catch {
    return null
  }
}

/**
 * Say when a conversation could not be resumed.
 *
 * Falling back to a fresh session is the right move — better than a dead chat —
 * but it happened silently, so the window went on showing a conversation the
 * model behind it no longer had any of. The one case where "does it still
 * remember?" has a surprising answer, and nothing said so.
 */
function notifyResumeLost(
  owner: WebContents | null,
  meta: { id: string; chatId?: string; workspaceId?: string }
): void {
  markResumeLost(meta.id)
  if (meta.chatId) markContextLost(meta.chatId)
  agentBus.emit('resume-lost', meta)
  if (owner && !owner.isDestroyed()) owner.send(`agent:resume-lost:${meta.id}`)
}

/**
 * A Conductor's conversation is gone and a new one starts with the message that was on its way: that one says only
 * what changed against a block nobody has any more. So everything goes ahead of it.
 */
function wholeStateFor(chatId: string | undefined, first: string): string {
  if (!isMainChat(chatId)) return first
  try {
    // No message: nothing in it is noted as said twice.
    return turnPrefix(chatId!, '') + first
  } catch {
    return first // a state that cannot be read never stops a message
  }
}

/**
 * The quote a reply carries, as the agent is told about it.
 *
 * Built here rather than by each caller, so the desktop and the phone say the
 * same thing to the agent and both record the same clean text beside it. The
 * blockquote is for the agent; devices draw the quote from `replyTo` on the
 * event, which is why this never goes into the transcript.
 */
export function replyPrefix(reply: { role: 'user' | 'assistant'; text: string }): string {
  const quoted = reply.text.replace(/\s+/g, ' ').trim().slice(0, 400)
  // A message that was only a picture quotes as nothing: say so, so the agent looks for the picture.
  if (!quoted && reply.role === 'user')
    return `> Replying to my earlier message, which was a picture with no text. Find it under the recent attachments or the saved images and Read it before answering; do not say nothing is attached.\n\n`
  return `> Replying to ${reply.role === 'user' ? 'my' : 'your'} earlier message:\n> "${quoted}"\n\n`
}

/**
 * What the agent is told about the pictures travelling with a message.
 *
 * The inline images are the fast path, but they do NOT survive a mid-turn
 * message or a resumed session (see saveImageForAgent) — which is when the
 * model would otherwise say "the image didn't come through". So the saved copy
 * is authoritative: instruct a Read, not a maybe-read.
 *
 * A glance is the dot's own picture of the whole screen, taken as the question
 * was typed rather than chosen by the user. It is said differently because the
 * agent must not read it as permission: the picture arrived without anyone
 * being asked, and acting in an app still goes through the computer_* tools.
 */
export function imageNote(paths: string[], glance: boolean): string {
  if (glance)
    return (
      `[Attached: the user's whole screen as it was the moment they asked, taken for them by ` +
      `Superagent. Answer from it — "this", "here" and "that error" mean what is in it. It is a ` +
      `look and nothing more: the user has allowed nothing, so to do anything in an app, ask ` +
      `through the computer_* tools as usual. If you cannot see it inline, Read this path now — ` +
      `do not say the image didn't come through:\n${paths.join('\n')}]`
    )
  const many = paths.length > 1
  return (
    `[The user attached ${many ? 'images' : 'an image'}, saved to disk. If you cannot see ` +
    `${many ? 'them' : 'it'} inline, Read ${many ? 'these paths' : 'this path'} now to see what ` +
    `the user is referring to — do not say the image didn't come through:\n${paths.join('\n')}]`
  )
}

/**
 * The phone's send path, registered by the companion (rpc.ts) to keep this module free of it.
 * Used to send a message again in a chat no window has open.
 */
type Resend = (
  chatId: string,
  text: string,
  images: AgentImage[],
  source?: 'superagent',
  silent?: boolean,
  /** Of the work it carries on: a later stop drops it. */
  place?: number
) => Promise<boolean>
let resendWithoutWindow: Resend | null = null
export function setResendWithoutWindow(fn: Resend): void {
  resendWithoutWindow = fn
}

/** Send what a limit cut off, in a chat no window drives: silent so no second user bubble is logged. */
function resendCarryOn(chatId: string, carry: CarryOn | null): void {
  // Stopped since that work was given: nothing carries it on, and what a phone queued waits for the next turn's end.
  if (stoppedSince(chatId, carry?.place)) {
    phoneQueue.turnStarted(chatId)
    // What the person wrote since, "stop" itself too.
    return passOn(chatId, 0)
  }
  // Nothing to send again: a phone's queued message is what comes next.
  if (!carry || !resendWithoutWindow) return phoneQueue.unpark(chatId)
  void resendWithoutWindow(
    chatId,
    carry.text,
    carry.images,
    carry.quiet ? 'superagent' : undefined,
    true,
    carry.place ?? workPlace(chatId)
  ).catch(() => false)
}

/**
 * The chat's conversation can be resumed as it is (a session id the CLI knows), so a turn
 * cut off by a limit continues with a short carry-on rather than the whole brief again.
 */
function canResume(chatId: string | undefined): boolean {
  if (!chatId) return false
  try {
    return !!getChat(chatId)?.claudeSessionId
  } catch {
    return false
  }
}

/** The account a session runs on, when it is known to be out of allowance now. */
function limitedAccountOf(
  s: AgentSession
): { id: string; name: string; limitedUntil: number; refused: boolean; marked: boolean } | null {
  if (!s.accountId || !s.provider || !s.chatId) return null
  try {
    const a = listAccounts(s.provider).find((x) => x.id === s.accountId)
    return a?.limitedUntil
      ? {
          id: a.id,
          name: a.name,
          limitedUntil: a.limitedUntil,
          refused: !!a.blockedReason,
          // The CLI itself said it is out (not only the usage numbers).
          marked: limitMarked(a.id)
        }
      : null
  } catch {
    return null
  }
}

/** Another account of this agent that could take the chat now. */
function otherAccountCanTake(s: AgentSession, current: string): boolean {
  if (!s.provider) return false
  try {
    return listAccounts(s.provider).some((a) => a.id !== current && !a.limitedUntil && !a.needsAuth)
  } catch {
    return false
  }
}

/** This run is about to be replaced: what is written to it from now on and still unread when it ends goes to the next one (stopAgent). */
function passesOn(s: AgentSession): void {
  s.passes = new Set(s.unanswered.open().map((o) => o.item))
}

/** Chats waiting for an account to reset, with what to send then. One timer each. */
const resumes = new Map<string, { at: number; timer: ReturnType<typeof setTimeout>; carry?: CarryOn }>()

/** The live session of a chat, if any. */
function sessionOfChat(chatId: string): AgentSession | undefined {
  for (const s of sessions.values()) if (s.chatId === chatId && !s.killed) return s
  return undefined
}

/**
 * Every account is out: carry on by itself when the first one resets, once. A second
 * limit, or another "continue", while one is waiting only updates what is sent then:
 * no new notice and no new timer, so nothing loops.
 */
function scheduleResume(chatId: string, at: number, carry: CarryOn | null): boolean {
  const had = resumes.get(chatId)
  if (had) {
    // The newest one is what the person wants next; only a message that no agent has had yet stays before "carry on".
    // With the place of the newest in any case: the older one may be from before a stop (R1, 2026-12-31).
    if (carry && had.carry && !had.carry.quiet && carry.quiet && !stoppedSince(chatId, had.carry.place))
      had.carry.place = carry.place ?? had.carry.place
    else if (carry) had.carry = carry
    return false
  }
  // A minute after the reset, so the account really is free again.
  const delay = Math.max(5_000, at - Date.now() + 60_000)
  const timer = setTimeout(() => {
    const r = resumes.get(chatId)
    resumes.delete(chatId)
    if (!r?.carry) return phoneQueue.unpark(chatId)
    if (stoppedSince(chatId, r.carry.place)) {
      // The run stays: its next limit is a new one.
      const still = sessionOfChat(chatId)
      if (still) limitTold.delete(still.id)
      return phoneQueue.turnStarted(chatId)
    }
    agentLog('limit-resume', chatId.slice(0, 8), `chat=${chatId} quiet=${r.carry.quiet}`)
    const s = sessionOfChat(chatId)
    if (s?.owner && !s.owner.isDestroyed()) {
      // The window restarts its agent and sends it (EasyChat's onAccountsResume).
      broadcastToWindows('accounts:resume', { chatId, text: r.carry.text, quiet: r.carry.quiet, place: r.carry.place })
      return
    }
    if (s) stopAgent(s.id, 'out of allowance: resuming after the reset')
    resendCarryOn(chatId, r.carry)
  }, delay)
  ;(timer as { unref?: () => void }).unref?.()
  resumes.set(chatId, { at, timer, ...(carry ? { carry } : {}) })
  return true
}

/** One quiet line in a chat's log (the phone and the docked agent show it). */
export function noteCarryOn(chatId: string, text: string): void {
  agentLog('carry-on', chatId.slice(0, 8), `chat=${chatId} ${text}`)
  agentBus.emit('carry-on', { chatId, text })
}

/** Runs whose limit was acted on: a second notice for it would offer the switch twice. */
const limitTold = new Set<string>()
/** The same run tried a later message while its chat waits, and was refused again: that one goes on at the reset. */
function waitsAgain(id: string, chatId: string): void {
  const s = sessions.get(id)
  const wait = resumes.get(chatId)
  if (!s || !wait) return
  passesOn(s)
  scheduleResume(chatId, wait.at, limitCarryOn(s.lastSend, canResume(chatId)))
}

/** Waiting for a reset, and when (the phone and the panel can say so). */
export function resumeAtFor(chatId: string): number | null {
  return resumes.get(chatId)?.at ?? null
}

/**
 * A turn ended on the account running out (or a message was about to go to an
 * account that is out). Move the chat and send the interrupted instruction again,
 * once, on the new account.
 *
 * A window that owns the session does the restart itself (EasyChat's
 * onAccountsLimit), with the text carried in the notice: a message the window did not
 * type (from the phone, the Conductor, a nudge) was never in its in-flight slot, so
 * the switch happened and nothing was sent again (2026-11-29). With no window, main
 * stops this agent, and sends the message again on the new one. `notice` null is a
 * model running out (main already starts it on the next model down).
 */
/** The account was refused as a whole: hold it out, pick the best other one, tell the windows. */
function blockedNotice(
  id: string,
  chatId: string,
  provider: AgentProvider,
  accountId: string,
  reason: string
): LimitNotice {
  agentLog('account-refused', id, `chat=${chatId} account=${accountId} reason=${reason.slice(0, 120)}`)
  const s = sessions.get(id)
  return reportLimit(
    chatId,
    provider,
    accountId,
    null,
    null,
    s?.lastSend?.text,
    { again: s?.lastSend, resumable: canResume(chatId) },
    reason
  )
}

function carryOnAfterLimit(
  id: string,
  chatId: string,
  notice: LimitNotice | null,
  undelivered = false,
  modelMove?: { from: string; to: string }
): void {
  const s = sessions.get(id)
  if (!s) return
  // What this agent was given is sent again from here, before anything a phone has queued.
  phoneQueue.carriedOn(chatId)
  // The same conversation goes on (another account of this agent, or the same one after
  // its reset): a short carry-on. Another agent, or a message that never reached the
  // agent, gets the message itself.
  const fresh = undelivered || !!notice?.switchedToAgent || !canResume(chatId)
  const carry = limitCarryOn(s.lastSend, !fresh)
  passesOn(s)
  if (notice && !notice.switchedTo && !notice.switchedToAgent && notice.resumeAt) {
    phoneQueue.park(chatId)
    const first = scheduleResume(chatId, notice.resumeAt, carry)
    if (first && !(s.owner && !s.owner.isDestroyed())) {
      const said = allOutText(notice.resumeAt, undefined, undefined, notice.blocked)
      agentLog('limit-wait', id, `chat=${chatId} until=${notice.resumeAt}`)
      agentBus.emit('carry-on', { chatId, text: `⏸ ${said}` })
    }
    return
  }
  if (s.owner && !s.owner.isDestroyed()) return phoneQueue.windowRestarts(chatId)
  let said: string
  if (notice === null)
    said = modelMove
      ? `${modelMove.from} has used up its allowance; continuing on ${modelMove.to}.`
      : 'The model ran out of allowance; continuing on the next one down.'
  else if (notice.switchedTo)
    said = switchNote({
      to: notice.switchedTo.name,
      from: notice.account.name,
      window: notice.window,
      until: notice.until,
      pinned: notice.pinned,
      blocked: notice.blocked
    })
  else if (notice.switchedToAgent) {
    // As the phone's own "switch agent" does: the new agent gets the conversation as a recap.
    // One that ran this chat before resumes its own thread and is told what it missed.
    const back = swapAgentSession(chatId, notice.switchedToAgent)
    setChatProvider(chatId, notice.switchedToAgent)
    if (back) setChatSession(chatId, back, notice.switchedToAgent)
    else {
      clearChatSession(chatId)
      markContextLost(chatId)
    }
    said = notice.switchedToAccount
      ? `${notice.account.name} is out of allowance; continuing on ${PROVIDER_LABEL[notice.switchedToAgent]} · ${notice.switchedToAccount.name}, which has the conversation so far.`
      : `${PROVIDER_LABEL[notice.provider]} is out of allowance; continuing on ${PROVIDER_LABEL[notice.switchedToAgent]}, which has the conversation so far.`
  } else return phoneQueue.park(chatId)
  agentLog('carry-on', id, `chat=${chatId} ${said} resend=${carry ? (carry.quiet ? 'carry-on' : 'message') : 'none'}`)
  agentBus.emit('carry-on', { chatId, text: `↻ ${said}` })
  // After the failed result has gone by, as the window waits before it switches.
  const release = phoneQueue.hold(chatId)
  setTimeout(() => {
    stopAgent(id, 'out of allowance: carrying on')
    resendCarryOn(chatId, carry)
    release()
  }, 300)
}

/**
 * Move a chat to another account now (the Conductor's tool, the panel's Account pill,
 * "Move all limited agents"). The conversation goes on under the new account: the
 * account folders share ~/.claude/projects, so `--resume` finds it. A session that is
 * idle is stopped so the next turn starts on the new account; with `resend`, the
 * instruction it was given last is sent again (it ended on a limit).
 */
export function applyAccountMove(
  chatId: string,
  accountId: string,
  resend: boolean,
  busy = false
): 'window' | 'restarted' | 'next-turn' {
  const s = sessionOfChat(chatId)
  const pending = resumes.get(chatId)
  if (pending) {
    clearTimeout(pending.timer)
    resumes.delete(chatId)
  }
  // What a turn cut off by a limit gets once it runs again: a short carry-on in the same
  // conversation; the last instruction only when there is nothing to resume.
  const carry: CarryOn | null =
    pending?.carry ??
    limitCarryOn(s?.lastSend ?? (canResume(chatId) ? undefined : lastInstruction(chatId)), canResume(chatId))
  agentLog(
    'account-move',
    (s?.id ?? chatId).slice(0, 8),
    `chat=${chatId} to=${accountId} resend=${resend && !!carry} by=${s?.owner ? 'window' : 'main'}`
  )
  if (s && resend && carry) s.passes ??= new Set()
  if (s?.owner && !s.owner.isDestroyed()) {
    // The window restarts its own agent: with the carry-on when it ended on a limit.
    if (resend && carry)
      broadcastToWindows('accounts:resume', { chatId, text: carry.text, quiet: carry.quiet, place: carry.place })
    else if (busy) {
      // Mid-run: the turn finishes where it started; the window restarts it right after.
      s.moveAfterTurn = accountId
      return 'next-turn'
    } else broadcastToWindows('accounts:picked', { chatId, accountId })
    return 'window'
  }
  if (s && busy && !resend) {
    // Mid-run: never cut a working turn; it restarts on the new account when it ends.
    s.moveAfterTurn = accountId
    return 'next-turn'
  }
  if (s) stopAgent(s.id, 'account changed')
  if (resend && carry && resendWithoutWindow) {
    resendCarryOn(chatId, carry)
    return 'restarted'
  }
  // The wait for the reset is over, and nothing is sent again: what a phone queued goes on this account.
  if (pending) phoneQueue.unpark(chatId)
  return s ? 'restarted' : 'next-turn'
}

/**
 * A chat's model changed from outside its window (the Conductor's `conductor_set_model`), after
 * `chats.model` was written: exactly what a pick in the header does. Every window hears the new
 * model (the picker shows it); the agent restarts on it, resuming the same conversation: now when
 * idle, after its turn when one is running (never cut off). Nothing running: the next start reads it.
 */
export function applyModelChange(
  chatId: string,
  model: string,
  busy: boolean
): 'restarted' | 'after-turn' | 'next-start' {
  const s = sessionOfChat(chatId)
  const owned = !!s?.owner && !s.owner.isDestroyed()
  const restartNow = !!s && !busy
  agentLog('model-change', (s?.id ?? chatId).slice(0, 8), `chat=${chatId} model=${model || 'default'} busy=${busy}`)
  // The window restarts its own agent (`restart`), as pickModel does; it re-reads the model either way.
  broadcastToWindows('chat:model-changed', { chatId, model, restart: owned && restartNow })
  if (!s) return 'next-start'
  if (busy) {
    s.modelAfterTurn = true
    return 'after-turn'
  }
  if (!owned) stopAgent(s.id, 'model changed')
  return 'restarted'
}

/** The restart a mid-run model change waited for. */
function modelAtTurnEnd(id: string): void {
  const s = sessions.get(id)
  if (!s) return
  s.modelAfterTurn = undefined
  setTimeout(() => {
    const now = sessions.get(id)
    if (!now || now.killed) return
    if (now.inTurn) {
      now.modelAfterTurn = true
      return
    }
    agentLog('model-change', id, `chat=${now.chatId ?? '-'} at=turn-end`)
    if (now.owner && !now.owner.isDestroyed())
      broadcastToWindows('chat:model-changed', { chatId: now.chatId, model: null, restart: true })
    else stopAgent(id, 'model changed at the end of its turn')
  }, 600)
}

/** When each chat last tried its own account again after a refusal: once in ten minutes. */
const authRetried = new Map<string, number>()
const AUTH_RETRY_EVERY_MS = 10 * 60_000

function whoOf(provider: AgentProvider, accountId: string): string {
  try {
    const a = listAccounts(provider).find((x) => x.id === accountId)
    return a ? accountWho(a) : accountId
  } catch {
    return accountId
  }
}

function authWaitView(w: AuthWait): import('../shared/auth-expired').AuthWaitView {
  return { chatId: w.chatId, accountId: w.accountId, provider: w.provider, who: w.who, since: w.since }
}

/** The chat's Sign in card and the agents' cards follow the list of waits. */
authWaitBus.on('changed', (chatId: string, w: AuthWait | null) => {
  broadcastToWindows('accounts:auth-wait', { chatId, wait: w ? authWaitView(w) : null })
})

/** The chat waits on a sign-in: its card asks for one (window reload, the docked agent). */
export function authWaitFor(chatId: string): import('../shared/auth-expired').AuthWaitView | null {
  const w = authWaitOf(chatId)
  return w ? authWaitView(w) : null
}

/**
 * An account works again (signed in from a card, Settings or the phone, or a turn on it ended
 * well): every chat that waited on it is sent on, once, with what was refused.
 */
onAuthRestored((accountId) => {
  for (const w of takeAuthWaitsFor(accountId)) {
    agentLog('auth-restored', w.chatId.slice(0, 8), `chat=${w.chatId} account=${accountId}`)
    const stopped = stoppedSince(w.chatId, w.carry?.place)
    noteCarryOn(w.chatId, `✓ Signed in as ${w.who}${stopped ? '.' : '; carrying on.'}`)
    const s = sessionOfChat(w.chatId)
    if (s?.owner && !s.owner.isDestroyed()) {
      if (stopped) phoneQueue.turnStarted(w.chatId)
      else if (w.carry)
        broadcastToWindows('accounts:resume', {
          chatId: w.chatId,
          text: w.carry.text,
          quiet: w.carry.quiet,
          place: w.carry.place
        })
      else phoneQueue.unpark(w.chatId)
      continue
    }
    if (s) stopAgent(s.id, 'signed in again: carrying on')
    resendCarryOn(w.chatId, w.carry ?? null)
  }
})

/**
 * A turn ended because the account's sign-in was refused ("Failed to authenticate: this login
 * reached its time limit and cannot be renewed", 401, an expired or invalid OAuth token). In
 * order: the same account again when its stored sign-in works now (renewed by another process
 * or in Terminal), another signed-in account of the agent, else wait on the person's Sign in,
 * saying so in the chat, on the agent's card, to the Conductor and the phone. Never silence.
 */
function startAuthRecovery(
  id: string,
  chatId: string,
  provider: AgentProvider,
  accountId: string,
  reason: string,
  ended?: AgentSession
): void {
  const s = sessions.get(id) ?? ended
  const byWindow = !!(s?.owner && !s.owner.isDestroyed())
  const carry = limitCarryOn(s?.lastSend ?? lastInstruction(chatId), canResume(chatId))
  if (s) passesOn(s)
  /** Asked when the line is written: a stop meanwhile, and nothing is sent again. */
  const stopped = (): boolean => stoppedSince(chatId, carry?.place)
  const who = whoOf(provider, accountId)
  agentLog('auth-refused', id, `chat=${chatId} account=${accountId} reason=${reason.slice(0, 120)}`)
  const tell = (n: Omit<import('../shared/auth-expired').AuthNotice, 'chatId' | 'account' | 'byWindow'>): void =>
    broadcastToWindows('accounts:auth', { chatId, account: { id: accountId, who }, byWindow, ...n })
  tell({ phase: 'checking' })
  phoneQueue.carriedOn(chatId)
  const release = phoneQueue.hold(chatId)
  /** Restart on the chat's account now and send again (main's side; the window does its own). */
  const sendOn = (said: string): void => {
    if (byWindow) {
      phoneQueue.windowRestarts(chatId)
      return release()
    }
    noteCarryOn(chatId, `↻ ${said}`)
    setTimeout(() => {
      const now = sessions.get(id)
      if (now) stopAgent(id, 'sign-in refused: carrying on')
      resendCarryOn(chatId, carry)
      release()
    }, 300)
  }
  void (async () => {
    const last = authRetried.get(chatId) ?? 0
    if (Date.now() - last > AUTH_RETRY_EVERY_MS && (await credentialsWorkAgain(accountId))) {
      authRetried.set(chatId, Date.now())
      markAuth(accountId, null)
      const note = authRefreshedNote(who, stopped())
      agentLog('auth-recovered', id, `chat=${chatId} how=renewed`)
      tell({ phase: 'refreshed', note, carryOn: carry ? { text: carry.text, quiet: carry.quiet, place: carry.place } : null })
      sendOn(note)
      return
    }
    const to = moveAfterAuthFailure(chatId, provider, accountId)
    if (to) {
      const toWho = accountWho(to)
      const note = authSwitchNote(who, toWho, stopped())
      agentLog('auth-recovered', id, `chat=${chatId} how=moved to=${to.id}`)
      tell({
        phase: 'switched',
        switchedTo: { id: to.id, who: toWho },
        note,
        carryOn: carry ? { text: carry.text, quiet: carry.quiet, place: carry.place } : null
      })
      sendOn(note)
      return
    }
    agentLog('auth-wait', id, `chat=${chatId} account=${accountId}`)
    phoneQueue.park(chatId)
    release()
    setAuthWait({
      chatId,
      accountId,
      provider,
      who,
      reason,
      since: Date.now(),
      carry: carry ? { text: carry.text, images: carry.images, quiet: carry.quiet, place: carry.place } : null
    })
    tell({ phase: 'waiting', note: signInExpiredText(who) })
    // The chat's line for those who see it without the card (the phone's chat, the saved log).
    noteCarryOn(chatId, `🔑 ${signInExpiredText(who)}`)
  })().catch(release)
}

/** The restart a mid-run move waited for: never while another turn has started. */
function moveAtTurnEnd(id: string, accountId: string): void {
  const s = sessions.get(id)
  if (!s) return
  s.moveAfterTurn = undefined
  setTimeout(() => {
    const now = sessions.get(id)
    if (!now || now.killed) return
    if (now.inTurn) {
      // A queued message started the next turn: wait for that one to end.
      now.moveAfterTurn = accountId
      return
    }
    agentLog('account-move', id, `chat=${now.chatId ?? '-'} to=${accountId} at=turn-end`)
    if (now.owner && !now.owner.isDestroyed())
      broadcastToWindows('accounts:picked', { chatId: now.chatId, accountId })
    else stopAgent(id, 'account changed at the end of its turn')
  }, 600)
}

/**
 * A Conductor agent follows its Main chat's account. When Main moved, a live run of
 * the agent on another account is restarted on Main's (from its next turn; never
 * mid-turn: `busy` says to wait) and its chat gets one quiet line saying so. Returns
 * what happened: nothing running or already there ('same'), wait for the turn to end
 * ('busy'), or moved.
 */
export function followAccount(
  chatId: string,
  to: { id: string; name: string },
  busy: boolean
): 'same' | 'busy' | 'moved' {
  const s = sessionOfChat(chatId)
  if (!s?.accountId || s.accountId === to.id) return 'same'
  if (busy) return 'busy'
  const from = s.provider ? listAccounts(s.provider).find((a) => a.id === s.accountId) : undefined
  applyAccountMove(chatId, to.id, false, false)
  const said = `Switched to ${to.name} with the Conductor${
    from?.limitedUntil ? ` — ${from.name} hit its limit` : ''
  }.`
  agentLog('account-follow', chatId.slice(0, 8), `chat=${chatId} ${said}`)
  agentBus.emit('carry-on', { chatId, text: `↻ ${said}` })
  return 'moved'
}

/** The last thing the person (or the Conductor) asked in a chat, from its transcript. */
function lastInstruction(chatId: string): { text: string; images: AgentImage[]; place: number } | undefined {
  try {
    const items = loadChatItems(chatId) as LegacyItem[]
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it.kind === 'msg' && it.msg.role === 'user' && !it.msg.system && it.msg.text.trim())
        return { text: it.msg.text, images: [], place: workPlace(chatId) }
    }
  } catch {
    // no transcript: nothing to send again
  }
  return undefined
}

/**
 * The chat's last word is the CLI's limit message and nothing came after it: the turn
 * was cut off and is waiting to be sent again.
 */
export function endedOnLimit(chatId: string): boolean {
  try {
    const items = loadChatItems(chatId) as LegacyItem[]
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it.kind !== 'msg') continue
      if (it.msg.system || it.msg.source === 'superagent') continue
      if (it.msg.role === 'user') return false
      return isLimitText(it.msg.text)
    }
  } catch {
    // unreadable: not known to be stuck
  }
  return false
}

/** The CLI's own "you've hit your limit" words. */
export function isLimitText(text: string): boolean {
  return isLimitReply(text)
}

export function sendToAgent(
  id: string,
  text: string,
  images: AgentImage[] = [],
  origin: {
    from: 'desktop' | 'ios'
    localId?: string
    /** WhatsApp-style quote. The agent gets a blockquote; the log gets this. */
    replyTo?: { role: 'user' | 'assistant'; text: string }
    /** Not typed in the window that owns the session (a /loop round): show it there too. */
    notifyOwner?: boolean
    /**
     * The attached image is the screen as it was when the question was asked
     * at the dot, not something the user picked out and attached. Changes what
     * the agent is told about it: it is a look, and nothing has been allowed.
     */
    glance?: boolean
    /** Sent by Superagent itself (a Conductor notice), not typed by the person: shown as a notice. */
    source?: 'superagent'
    /** Written by the Conductor and routed to this agent: shown as its own bubble, never as the person's. */
    via?: 'conductor' | 'agent'
    /** Answers a question the agent asked (a choice, a card): never folded into a burst. */
    standalone?: boolean
    /**
     * Re-delivering a prompt that is already in the transcript (after an account/model/provider
     * switch, reset resume, or empty-turn retry): deliver it and mark the turn active without
     * recording a second user bubble or re-triggering user-spoke listeners.
     */
    silent?: boolean
    /** Announced already (it waited for the next run, holdForNextRun): deliver it, show it once. */
    announced?: boolean
    /** Its quick reply is on screen: the note that says so, for the agent (shared/quick-reply.ts). */
    quick?: string
    /** That reply said it is taken up next: a restart must not lose it (promisedOf). */
    promised?: boolean
    /** The person wrote it: its place in what they wrote and stopped (stop-place.ts). */
    nth?: number
    /** A request of an earlier run carried it: it is in the conversation. */
    read?: boolean
    /** The place of the work this is, when that is not now (a carry-on): a later stop drops it. Infinity: pressed by the person. */
    place?: number
  } = { from: 'desktop' }
): boolean {
  const live = sessions.get(id)
  const cut = cutRuns.get(id)?.session ?? (live?.handing ? live : undefined)
  const session = live ?? cut
  if (!session || (!cut && !session.backend.writable && !session.backend.blocked)) return false
  if (isWatchMessage(text)) {
    if (!session.chatId || !watchMessageAllowed(session.chatId)) return false
    // Never queued for a later run: a question could open before it is read.
    if (cut && !origin.announced) return false
    // Codex takes on what it asks about when a turn starts, not in the middle of one (codex/session.ts).
    if (session.provider === 'codex' && session.inTurn && !origin.announced) return false
    // Never invokes person-spoke / authorization handling, including after a retry.
    origin = { ...origin, source: 'superagent', standalone: true }
  }
  // Every way work is sent on by itself ends here (stop-place.ts): a stop newer than that work drops it.
  const chat = session.chatId ?? ''
  const again = !!origin.silent && origin.from === 'desktop' && !origin.announced
  if (origin.place === Infinity) {
    stopOver(chat)
    origin = { ...origin, place: nextPlace() }
  } else if ((origin.place !== undefined || again) && stoppedSince(chat, origin.place)) {
    agentLog('stopped-since', id, `chat=${chat} not sent: ${text.slice(0, 80).replace(/\s+/g, ' ')}`)
    // Its window looks at work already.
    if (!origin.silent) sayNotRead(chat, [{ text, images, origin }])
    if (origin.from === 'desktop' && !session.inTurn) broadcastToWindows('chat:stopped', { chatId: chat, place: lastStop(chat), dropped: true })
    return false
  }
  // The person wrote something new to a chat waiting on a sign-in: that is what goes next, not
  // the message that was refused (a success would otherwise send both).
  if (session.chatId && origin.source !== 'superagent' && !origin.silent && authWaitOf(session.chatId))
    clearAuthWait(session.chatId)
  // A message to an archived chat brings it back into the lists (from this Mac, the phone or the
  // Conductor): work going on in it should never be out of sight.
  if (session.chatId && !origin.silent && isChatArchived(session.chatId)) archiveChats([session.chatId], false)
  // …and the person writing in a chat of an archived project (from the phone) brings the project
  // back. Superagent's own notices do not: a project put away stays put away.
  if (session.chatId && origin.source !== 'superagent' && !origin.silent) {
    const ws = getChat(session.chatId)?.workspaceId
    if (ws && isProjectArchived(ws)) archiveProject(ws, false)
  }
  // A bare "stop" with no turn to end stops what would be carried on: a limit or a sign-in under repair, a run that
  // is being replaced (T1 to T3, 2026-12-31). With a turn it is stopTurn's, with a run being cut holdForNextRun's; one that waited in a
  // window (it has a place) was heard when it was written.
  if (chat && !cut && !session.inTurn && origin.place === undefined && !images.length && !origin.source && !origin.via && !origin.silent && !origin.standalone && !origin.announced && !origin.notifyOwner && saysStop(stripInterjection(text))) {
    takeBackSends(chat)
    agentBus.emit('interrupted', { chatId: chat, takingOver: false, typed: true, closed: [] })
  }
  // A message that waited keeps the place it had.
  if (origin.nth === undefined && origin.place === undefined && !origin.source && !origin.via && !origin.silent && !origin.announced && !origin.notifyOwner)
    origin = { ...origin, nth: nextPlace() }
  const place = origin.place ?? (again ? workPlace(chat) : placeNow())
  if (!origin.source) workGiven(chat, place)
  if (cut) return holdForNextRun(cut, text, images, origin)
  // An older one is on its way into this run ("stop", for one): it is read first, this one right behind it.
  if (startingWith.has(chat) && origin.nth !== undefined) return holdForNextRun(session, text, images, origin)
  // What waited for this run was sent before this message: it is read first, or an old request
  // would land after the correction that replaced it.
  if (session.chatId && forNextRun.has(session.chatId) && !startingWith.has(session.chatId)) handOver(session)
  const outAcct = limitedAccountOf(session)
  // The person's own message to an account Superagent holds as out, with no other account to
  // move to: send it anyway (2026-12-18, "the app should be able to use the model when in using
  // credit"). What Superagent knows can be stale: credits bought or extra usage turned on since,
  // a window that started over early. Asking costs nothing; a refusal comes straight back as the
  // usual limit, and a turn that runs on credits clears the hold. Superagent's own carry-ons and
  // nudges still wait for the reset, so nothing loops.
  const personTyped = !origin.source && !origin.via && !origin.silent
  // An account picked by hand is tried too: the pick is the person's say-so.
  const tryIt =
    !!outAcct &&
    !outAcct.refused &&
    ((!!session.chatId && pickedByHand(session.chatId) && !outAcct.marked) ||
      (personTyped && !otherAccountCanTake(session, outAcct.id)))
  const blocked = tryIt ? null : outAcct
  if (outAcct && !blocked)
    agentLog('limit-try-anyway', id, `chat=${session.chatId} account=${outAcct.name}`)
  // Read before this message marks the turn as running.
  const turnRunning = !!session.inTurn
  // Before the agent can act on it: what it may do on this message alone (watch-turn.ts).
  if (session.chatId)
    noteSend(session.chatId, {
      watch: carriesWatchMessage(text),
      // A bare /compact asks for nothing.
      person: personTyped && !origin.notifyOwner && !isLoopRound(text) && !isBareCompact(text),
      conductor: origin.via === 'conductor',
      running: turnRunning
    })
  // An already-initialized, idle Antigravity session whose running model's
  // quota pool is already known to be exhausted (from another chat or live
  // `/usage`) routes to an available pool before sending, avoiding a doomed
  // roundtrip. Never runs before `system/init`: a newly spawned fallback
  // session hasn't reported its launched model yet and must receive its first
  // turn directly instead of triggering another respawn.
  const agyPreLimit =
    !blocked &&
    !turnRunning &&
    session.provider === 'antigravity' &&
    session.chatId &&
    !!session.lastInit
      ? (() => {
          const cur = session.runningModel ?? agyDefaultModel() ?? cachedAgyModelIds()[0] ?? null
          if (!cur) return null
          const pool = agyQuotaPool(cur)
          const until = agyPoolLimitedUntil(pool)
          return until ? { cur, pool, until } : null
        })()
      : null
  const skipWrite = !!blocked || !!agyPreLimit
  const held = heldSends.get(id)
  // A routine agent-event notice to a Conductor's Main folds with the ones next to it.
  const foldNotice =
    origin.source === 'superagent' && !origin.standalone && isFoldableNotice(text) && isMainChat(session.chatId)
  const heldWins = windowsFor(!!held && held.notices)
  const action = skipWrite
    ? 'write-now'
    : decideFold({
        // A choice answer, a silent resend, a Conductor notice and a bare /compact each stand alone.
        // What waited out an interrupt (announced) goes in as one message, whatever it is: see passOn.
        standalone:
          isBareCompact(text) ||
          (!origin.announced &&
            (!!origin.standalone || !!origin.silent || (origin.source === 'superagent' && !foldNotice))),
        turnRunning,
        held: !!held,
        heldForMs: held ? Date.now() - held.firstAt : 0,
        maxMs: heldWins.maxMs
      })
  // A folded message adds to what a limit would have to send again.
  const prior = session.lastSend
  session.lastSend =
    action === 'fold' && prior
      ? {
          text: [prior.text, text].filter(Boolean).join('\n\n'),
          images: [...prior.images, ...images],
          midTurn: prior.midTurn,
          place
        }
      : { text, images, midTurn: turnRunning, place }
  // The fallback pin ran out: back to the first choice before this message, between turns only.
  if (!skipWrite && !turnRunning) unpinIfOver(session)
  if (session.auto && !blocked && !origin.announced) autoBeforeSend(session, text, turnRunning, origin)
  if (!skipWrite) session.phase.sent(turnRunning)
  if (!skipWrite) session.inTurn = true
  // A message of the person's own: not a notice, a Conductor's order, a silent retry or a /compact.
  if (personTyped && !isBareCompact(text)) {
    origin = { ...origin, localId: origin.localId ?? newMessageId() }
    session.owed.asked(turnRunning, origin.localId!, images.length > 0 || namesFiles(text))
  }
  const origText = text
  announceSend(session, text, images, origin)
  if (!personTyped && !origin.silent) session.newsAt = Date.now()
  if (personTyped && !skipWrite) {
    session.personAt = Date.now()
    endTidying(session)
    sayTidying(session)
  }
  // The account this session runs on is out (a "continue" typed after the limit, a
  // nudge, a message from the phone): move first and send it there, rather than
  // asking the same account again and getting the same limit line back.
  if (blocked && session.chatId) {
    agentLog('limit-before-send', id, `chat=${session.chatId} account=${blocked.name}`)
    // It never reached the agent: the message itself goes, not a carry-on.
    const notice = reportLimit(session.chatId, session.provider!, blocked.id, blocked.limitedUntil, null, text, {
      again: { text, images, place },
      resumable: false
    })
    carryOnAfterLimit(id, session.chatId, notice, true)
    // Held until a reset: nothing is running, so nothing should look busy.
    if (!notice.switchedTo && !notice.switchedToAgent)
      agentBus.emit('held', { chatId: session.chatId, workspaceId: session.workspaceId })
    return true
  }
  if (agyPreLimit && session.chatId) {
    const lineUp = cachedAgyModelIds()
    const agyTo = agyFallback(
      agyPreLimit.cur,
      lineUp,
      (pool) => pool === agyPreLimit.pool || !!agyPoolLimitedUntil(pool)
    )
    if (agyTo) {
      const fromLabel = agyModelLabel(agyPreLimit.cur)
      const toLabel = agyModelLabel(agyTo)
      agentLog(
        'limit-before-send',
        id,
        `chat=${session.chatId} provider=antigravity model=${agyPreLimit.cur} fallback=${agyTo}`
      )
      broadcastToWindows('accounts:model-limit', {
        chatId: session.chatId,
        model: agyPreLimit.cur,
        fallback: agyTo,
        until: agyPreLimit.until,
        modelLabel: fromLabel,
        fallbackLabel: toLabel,
        again: text,
        carryOn: null
      })
      agentBus.emit('model-fallback', {
        id,
        chatId: session.chatId,
        workspaceId: session.workspaceId,
        original: agyPreLimit.cur,
        fallback: agyTo,
        trigger: 'usage_limit'
      })
      carryOnAfterLimit(id, session.chatId, null, true, { from: fromLabel, to: toLabel })
      return true
    }
    const allPools = new Set(['gemini', '3p', agyPreLimit.pool, ...lineUp.map(agyQuotaPool)])
    const until = earliestAgyPoolReset(allPools, agyPoolLimitedUntil) ?? agyPreLimit.until
    agentLog('limit-before-send', id, `chat=${session.chatId} provider=antigravity pools=all-out`)
    const notice = reportLimit(
      session.chatId,
      'antigravity',
      session.accountId!,
      until,
      null,
      text,
      { again: { text, images, place }, resumable: false }
    )
    carryOnAfterLimit(id, session.chatId, notice, true)
    if (!notice.switchedTo && !notice.switchedToAgent)
      agentBus.emit('held', { chatId: session.chatId, workspaceId: session.workspaceId })
    return true
  }
  // The agent behind this chat has no memory of what is on screen. Hand it the
  // conversation, once, ahead of the message. The `user` event above already
  // carries your words alone, so the recap goes to the agent and not into the
  // transcript.
  // The quote goes to the agent only. `text` above — the words in the log and
  // on every screen — is what the person typed and nothing else.
  // A bare /compact is a command for the CLI: anything in front of it (quote, recap, the
  // Conductor's state block) turns it into ordinary text the model answers in words.
  // A message that starts or joins a held burst is not mid-turn, whatever the window thought.
  if (action !== 'write-now') text = stripInterjection(text)
  const bareCompact = isBareCompact(text)
  if (origin.replyTo && !bareCompact) text = replyPrefix(origin.replyTo) + text
  // The window notes this itself; a message from the phone went in bare and was worked past. One whose
  // quick reply is on screen already (`quick`) carries that instead.
  if (origin.quick && action === 'write-now' && turnRunning && !bareCompact) text = withQuickNote(text, origin.quick)
  else if (action === 'write-now' && turnRunning && origin.from !== 'desktop' && origin.source !== 'superagent' && (!origin.standalone || origin.replyTo) && !origin.silent && !bareCompact && origText.trim())
    text = interjectionNote(session.provider) + text
  if (!bareCompact) text = takeRecap(session.chatId) + text
  // A message joining a held burst rides on the first one's state block.
  if (session.chatId && !bareCompact && action !== 'fold') {
    try {
      text = turnPrefix(session.chatId, origText) + text
    } catch {
      // a state that cannot be read never stops a message
    }
  }
  let paths: string[] = []
  if (images.length > 0) {
    paths = images.map((im) => saveImageForAgent(im, session.chatId)).filter((p): p is string => !!p)
    if (paths.length > 0) {
      if (session.chatId) noteAttachments(session.chatId, origText, paths)
      // The inline image below is the fast path, but it does NOT survive a
      // mid-turn message or a resumed session (see saveImageForAgent) — which is
      // when the model would otherwise say "the image didn't come through". So
      // the saved copy is authoritative: instruct a Read, not a maybe-read.
      text = `${text}${text ? '\n\n' : ''}${imageNote(paths, !!origin.glance)}`
    }
  }
  // The window's own retry is not a message of anybody's, and a command is never sent again.
  const sent: NextSend | null =
    bareCompact || (origin.silent && origin.from === 'desktop') ? null : { text: origText, images, origin }
  if (action === 'write-now') {
    flushHeld(id)
    const took = writeTo(session, { text, images, paths, sent }, turnRunning)
    if (took && sent) {
      session.unanswered.add(sent, { opens: !turnRunning && !held })
      noteGiven(session, sent)
    }
    if (took && sent && personTyped) {
      if (turnRunning) void aheadOfNews(session, sent)
      if (!(turnRunning && stopTurn(session, sent))) startQuick(session, sent, turnRunning)
    }
    return took
  }
  if (action === 'flush-then-hold') flushHeld(id)
  holdPart(session, { text, images, paths }, foldNotice, sent)
  if (sent && personTyped) startQuick(session, sent, turnRunning)
  return true
}

/** A message in the running turn, kept so it can be taken back while the agent has not read it. */
interface MidSend {
  uuid: string
  /** Written then: a request that began before does not have it. */
  at: number
  text: string
  images: AgentImage[]
  paths: string[]
  sent: NextSend | null
}

/** To the agent, or kept by its recovery while an old process of it is still there (model-recovery.ts). */
function put({ backend }: AgentSession, m: FoldPart, uuid: string, news = false): boolean {
  if (backend.blocked) return backend.keep?.(m.text, m.images, m.paths, uuid, news) ?? false
  return news ? backend.send(m.text, m.images, m.paths, uuid, false, true) : backend.send(m.text, m.images, m.paths, uuid)
}

/** Write to the agent. Mid-turn the message can be taken back until it is read. */
function writeTo(session: AgentSession, m: Omit<MidSend, 'uuid' | 'at'>, midTurn: boolean): boolean {
  const uuid = randomUUID()
  if (!put(session, m, uuid, m.sent?.origin.source === 'superagent')) return false
  if (!midTurn) session.mid = []
  else session.mid = [...session.mid, { ...m, uuid, at: Date.now() }].slice(-20)
  return true
}

/** The end of a Conductor's saved conversation, and its agents now, handed in by index.ts. */
let quickContext: { saved: (chatId: string) => string; live: (chatId: string) => string } | null = null
export function setQuickContext(probe: typeof quickContext): void {
  quickContext = probe
}

/**
 * How long a request waited for its first word, when that was long: what the limit for a dead connection is
 * chosen from (claude/retry-policy.ts). And each time the CLI itself gave one up.
 */
function noteFirstAnswer(session: AgentSession, e: Record<string, unknown>): void {
  if (e.parent_tool_use_id) return
  const asked = session.phase.requestAt
  const began = e.type === 'stream_event' && (e.event as { type?: string } | undefined)?.type === 'message_start'
  if (began && asked && Date.now() - asked >= SLOW_ANSWER_MS)
    agentLog('first-answer', session.id, `chat=${session.chatId ?? '-'} ms=${Date.now() - asked} tokens=${session.context ?? 0}`)
  else if (e.type === 'system' && e.subtype === 'api_retry')
    agentLog('api-retry', session.id, `chat=${session.chatId ?? '-'} attempt=${e.attempt ?? '-'} status=${e.error_status ?? '-'} ms=${asked ? Date.now() - asked : 0} tokens=${session.context ?? 0}`)
  else if (e.type === 'system' && e.subtype === 'model_recovery')
    agentLog('recovery', session.id, `chat=${session.chatId ?? '-'} ${String(e.message ?? '').slice(0, 80)}`)
}
const SLOW_ANSWER_MS = 10_000

/** Keep how full the conversation is, and say when it starts to be compacted. */
function noteRoom(session: AgentSession, event: Record<string, unknown>): void {
  if (event.parent_tool_use_id) return
  const { chatId, workspaceId } = session
  if (event.type === 'assistant') {
    const u = (event.message as { usage?: Record<string, number> } | undefined)?.usage
    const tokens = (u?.input_tokens ?? 0) + (u?.cache_read_input_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0)
    if (tokens) session.context = tokens
  } else if (event.type === 'result') {
    // One that made room has said so before its turn's result (`compacted`).
    agentBus.emit('compacting-ends', { chatId })
    // A pause, or a Stop between two retries, only looks like a turn that ended well (quietEnd).
    if (!session.tidying && !event.interrupted && !event.is_error && event.subtype === 'success' && !session.unanswered.open().length) agentBus.emit('all-read', { chatId })
    if (session.tidying) tidyOver(session)
    else session.turnEndAt = Date.now()
    const windows = Object.values((event.modelUsage ?? {}) as Record<string, { contextWindow?: number }>).map((m) => m?.contextWindow ?? 0)
    // A small model beside it (titles) has a small window: the conversation is on the largest.
    if (windows.some((w) => w > 0)) session.window = Math.max(...windows)
  } else if (event.type === 'system' && event.subtype === 'compact_boundary') {
    session.context = (event.compact_metadata as { post_tokens?: number } | undefined)?.post_tokens ?? 0
    if (session.tidying) session.tidyMade = madeRoom({ tokens: session.context, window: session.window })
  } else if (event.type === 'system' && event.subtype === 'status' && event.status === 'compacting') {
    if (session.tidySaid !== undefined && session.tidySaid !== session.phase.since) session.tidySaid = undefined
    agentBus.emit('compacting', { chatId, workspaceId })
    sayTidying(session)
  }
}

/** A message of the person waits for a compaction: said in the chat, once, so the phone shows it too. */
function sayTidying(session: AgentSession): void {
  const { chatId, phase } = session
  if (!chatId || phase.phase !== 'compacting' || !session.owed.waiting || session.tidySaid === phase.since) return
  if (!isMainChat(chatId)) return
  // Ours is being ended for them: they are next at once. One that goes on is said (endTidying).
  if (session.tidying === 'ending' && Date.now() - session.tidyEndedAt! < GIVE_WAY_MS) return
  session.tidySaid = phase.since
  agentBus.emit('waits-for-room', { chatId, text: tidyingLine(phase.since) })
}

/** The person wrote while Superagent's own compaction runs, and there is room: it gives way to them. */
function endTidying(session: AgentSession): void {
  if (session.tidying !== 'runs' || !givesWay({ tokens: session.context ?? 0, window: session.window })) return
  session.tidying = 'ending'
  session.tidyEndedAt = Date.now()
  agentLog('tidy-ended', session.id, `chat=${session.chatId} tokens=${session.context}`)
  // Its turn ends (`Compaction canceled`), the conversation stays as it was, and the message is read next.
  // Said first: that message needs no whole state block, which would fill the room it gives way for.
  agentBus.emit('compacting-ends', { chatId: session.chatId })
  session.backend.interrupt()
  setTimeout(() => sessions.get(session.id) === session && session.tidying === 'ending' && sayTidying(session), GIVE_WAY_MS)
}

/**
 * Per chat, over restarts: the last compaction of ours and how many in a row made no room, whatever ended them
 * (an error, "Not compacted", a limit, a message, Stop, a dead process). Without it one that failed was sent
 * again every five seconds (2026-12-28).
 */
const tidyTries = new Map<string, { at: number; failed: number }>()

function tidyOver(session: AgentSession): void {
  const { id, chatId, tidyMade } = session
  session.tidying = undefined
  const failed = tidyMade ? 0 : (tidyTries.get(chatId!)?.failed ?? 1)
  tidyTries.set(chatId!, { at: Date.now(), failed })
  agentLog('tidy-over', id, `chat=${chatId} ${tidyMade ? 'made room' : `no room, ${failed} in a row`}`)
}

/** A limit our own /compact ran into: noted, nothing moved, nothing said, nothing sent. */
function holdOut(id: string, accountId: string, limit: Limit, model: string | null): void {
  agentLog('tidy-limit', id, `account=${accountId} model=${limit.model ?? '-'} until=${limit.until ?? '-'}`)
  if (limit.blocked) markBlocked(accountId, limit.blocked)
  else if (limit.model) markModelLimited(limit.model === CURRENT_MODEL ? (modelFamily(model) ?? 'fable') : limit.model, limit.until, accountId)
  else markLimited(accountId, limit.until)
  broadcastToWindows('accounts:changed')
}

/** Conductors whose conversation got long are compacted now, if this is a quiet moment (shared/tidy.ts). */
export function tidyPass(now = Date.now(), quietMs?: number): void {
  for (const s of [...sessions.values()]) {
    const { id, chatId } = s
    if (!chatId || !s.localClaude || s.inTurn || s.killed || s.handing || s.moveAfterTurn || s.modelAfterTurn) continue
    if (s.phase.phase !== 'idle' || !s.backend.writable || s.backend.kept || cutRuns.has(id) || heldSends.has(id) || forNextRun.has(chatId)) continue
    if (!tidyDue({ tokens: s.context ?? 0, window: s.window, now, turnEndAt: s.turnEndAt ?? 0, personAt: s.personAt ?? 0, newsAt: s.newsAt, triedAt: tidyTries.get(chatId)?.at, failed: tidyTries.get(chatId)?.failed, quietMs })) continue
    if (!isMainChat(chatId) || authWaitOf(chatId) || limitedAccountOf(s)) continue
    agentLog('tidy', id, `chat=${chatId} tokens=${s.context}`)
    // Counted before it runs: one that takes its process along counts too.
    tidyTries.set(chatId, { at: now, failed: (tidyTries.get(chatId)?.failed ?? 0) + 1 })
    unpinIfOver(s)
    // Not a message (sendToAgent): nothing may ever send it, or the one before it, again.
    s.tidying = 'runs'
    s.tidyMade = false
    s.inTurn = true
    s.mid = []
    s.phase.sent(false)
    agentBus.emit('resend', { id, chatId, workspaceId: s.workspaceId })
    if (s.backend.send('/compact', [], [], randomUUID(), true)) continue
    s.tidying = undefined
    s.inTurn = false
  }
}

let tidyTimer: ReturnType<typeof setInterval> | undefined
export function startTidying(): void {
  // Test-only: COVE_E2E_* is stripped from a packaged build (harden.ts).
  const quiet = Number(process.env.COVE_E2E_TIDY_QUIET_MS) || undefined
  tidyTimer ??= setInterval(() => tidyPass(Date.now(), quiet), quiet ? 500 : 5000)
}

/** An ended compaction is over in a moment; one that is not gets the quick reply after all. */
const GIVE_WAY_MS = 3000
/** How long the turn after it may take to begin. */
const TURN_BEGINS_MS = 30_000

const isShell = (name: string | undefined): boolean => name === 'Bash'
/**
 * What the person writes to a Conductor is answered beside its turn (shared/quick-reply.ts), whoever sent it:
 * the window or the phone, with a window open or none. The message itself goes in as always.
 *
 * Only by a Claude that runs on this Mac: a conversation with Codex, Antigravity, Apple's model or a remote
 * machine is never given to anybody else, and nobody else speaks for it.
 */
function startQuick(session: AgentSession, sent: NextSend, midTurn: boolean): void {
  const { id, chatId } = session
  const { origin } = sent
  if (!session.localClaude) return
  // A press on a choice is no question, and a loop's round is not the person.
  if (!chatId || !quickContext || origin.announced || origin.standalone || origin.notifyOwner || !sent.text.trim()) return
  if (!isMainChat(chatId)) return
  const at = Date.now()
  const { stepsEnded } = session
  const { answers } = session.owed
  const mine = origin.localId ?? ''
  /** The turn has read it: then the next words of the turn are its answer. */
  let read = !midTurn
  // Cut, stopped, or carried to another turn: whoever did that passes the message on.
  const same = (): boolean => sessions.get(id) === session && !cutRuns.has(id) && session.stepsEnded === stepsEnded
  if (midTurn) moveForPhone(session, at)
  // What it shows is not seen on the side.
  if (sent.images.length || namesFiles(sent.text)) return watchSilence(session, sent)
  const text = (origin.replyTo ? replyPrefix(origin.replyTo) : '') + stripInterjection(sent.text)
  const newer = (): boolean => (session.quickWaiting ?? 1) > 1
  // Superagent's own compaction gives way to it (endTidying): once that is over, it begins the next turn.
  const gaveWay = session.tidying === 'ending'
  /** The conversation makes room, or is about to: a /compact that was sent starts before it says so. */
  const making = (): boolean => session.phase.phase === 'compacting' || !!session.tidying
  const run = async (): Promise<void> => {
    let opens = !midTurn
    let beginsBy = 0
    // One that goes on, whatever became of the interrupt, is waited for no longer than this.
    if (gaveWay) {
      while (session.tidying === 'ending' && Date.now() - session.tidyEndedAt! < GIVE_WAY_MS) await new Promise((r) => setTimeout(r, 100))
      if (!session.tidying) {
        opens = true
        beginsBy = Date.now() + TURN_BEGINS_MS
      }
    }
    // A message that starts a turn is answered by the turn: a quick reply helps only when that makes room first,
    // at its start or some steps in.
    while (opens && !making()) {
      if (!same() || !session.owed.open(mine) || newer() || (!session.inTurn && Date.now() > beginsBy)) return
      await new Promise((r) => setTimeout(r, 200))
    }
    if (!same() || !session.owed.open(mine)) return
    // "What is wrong here?" after a picture nobody has looked at yet: the side would be guessing.
    // Making room, nothing is looked at for minutes, and silence is worse: it is answered with that said
    // ("Answer me" behind a picture stood there for three minutes, 2026-12-28).
    const roomy = making()
    const unseen = session.owed.unseenBefore(mine, roomy)
    if (unseen && !roomy) return watchSilence(session, sent)
    session.quickSince = Date.now()
    let key: string | undefined
    try {
      const end = await quickReply({
        message: text,
        unseen,
        opens,
        working: () => opens && session.phase.callsFrom >= at,
        live: () => [runsNow(session), quickContext!.live(chatId)].filter(Boolean).join('\n'),
        saved: () => quickContext!.saved(chatId),
        side: (q) => askSide(session, q),
        oneShot: (p) => askLeanClaude(p, session.provider === 'claude' && session.accountId ? accountEnv(session.accountId) : {}),
        state: () => ({ compacting: making(), step: !!session.calls.running() }),
        settled: () => !same() || !session.owed.open(mine) || (read && session.owed.answers > answers),
        newer,
        resend: async (note, shown) => {
          const took = await resendWith(session, sent, note, shown)
          read = !took
          return took
        },
        tell: (note) => void writeTo(session, { text: note, images: [], paths: [], sent: null }, true),
        words: (q) => {
          const said = waitingWords(q, { compacting: making(), step: !!session.calls.running(), what: session.calls.running()?.what }, session.owed.told, session.owed.unread)
          key = said?.key
          return said?.text ?? null
        },
        show: (q, words) => {
          if (key) session.owed.told.add(key)
          showQuick(session, sent, q, words)
        }
      })
      agentLog('quick-reply', id, `chat=${chatId} end=${end} ms=${Date.now() - at}`)
      // "thanks!" waits for nothing.
      if (end !== 'nothing' && end !== 'turn') watchSilence(session, sent)
    } finally {
      session.quickSince = undefined
    }
  }
  session.quickWaiting = (session.quickWaiting ?? 0) + 1
  session.quickLine = (session.quickLine ?? Promise.resolve())
    .then(run)
    .catch(console.error)
    .finally(() => (session.quickWaiting = (session.quickWaiting ?? 1) - 1))
}

/** The running step, in words for the side question. */
function runsNow(session: AgentSession): string {
  if (session.phase.phase === 'compacting' || session.tidying) return 'The Conductor tidies up its memory (one to three minutes), then goes on.'
  const at = session.calls.running()
  return at ? `A step runs since ${Math.round((Date.now() - at.since) / 1000)} s, no result yet: ${at.what.slice(0, 300)}` : ''
}

/**
 * Take the unread message back and send it again with what was already said, so it is never answered twice.
 * What was sent after it is taken back first and follows it: nothing changes places. False: it was read.
 */
function resendWith(session: AgentSession, sent: NextSend, note: string, shown: () => void): Promise<boolean> {
  return midAlone(session, () => resendNow(session, sent, note, shown))
}

/** Two at once would take each other's messages back and mix up their order. */
function midAlone<T>(session: AgentSession, work: () => Promise<T>): Promise<T> {
  const done = (session.midLine ?? Promise.resolve()).then(work)
  session.midLine = done.catch(() => undefined)
  return done
}

async function resendNow(session: AgentSession, sent: NextSend, note: string, shown: () => void): Promise<boolean> {
  const { id } = session
  const from = session.mid.findIndex((m) => m.sent === sent)
  if (from < 0 || !session.backend.takeBack) return false
  const ended = session.stepsEnded
  const back: MidSend[] = []
  // The newest first: if the agent starts to read in between, it has the older ones already.
  for (const m of session.mid.slice(from).reverse()) {
    if (!(await session.backend.takeBack(m.uuid).catch(() => false))) break
    back.unshift(m)
  }
  const got = back[0]?.sent === sent
  while (session.handing) await new Promise((r) => setTimeout(r, 50))
  // Cut or ended meanwhile: whoever did that carries everything unread to the next run. Stopped: nobody does.
  if (cutRuns.has(id) || session.killed || session.stepsEnded !== ended) return false
  session.mid = session.mid.filter((m) => !back.includes(m))
  notDueFor(session, back)
  if (got) shown()
  // The turn may have ended while it was taken back: then this begins the next one.
  writeAgain(session, back, (m) => (got && m.sent === sent ? withQuickNote(m.text, session.inTurn ? note : quickPassedOn(note)) : m.text))
  return got
}

/** What was taken back goes in again, in this order. */
function writeAgain(session: AgentSession, back: MidSend[], textOf: (m: MidSend) => string): void {
  const { id } = session
  const lost: NextSend[] = []
  for (const m of back) {
    const text = textOf(m)
    if (!lost.length && sessions.get(id) === session && writeTo(session, { ...m, text }, true)) {
      if (!session.inTurn) session.phase.sent(false)
      session.inTurn = true
    } else if (m.sent) lost.push(m.sent)
  }
  // The process died with nothing of these in it: they go to the next run, in order.
  if (lost.length && session.chatId) {
    for (const item of lost) session.unanswered.drop(item)
    forNextRun.set(session.chatId, [...lost.map((s) => forTakeover(s)), ...(forNextRun.get(session.chatId) ?? [])])
    passOn(session.chatId, WINDOW_RESTART_MS)
  }
}

const isNews = (s: NextSend | null | undefined): boolean => s?.origin.source === 'superagent'
/** The person's words first, each side in the order it was sent. */
const personFirst = (list: NextSend[]): NextSend[] => [...list.filter((s) => !isNews(s)), ...list.filter(isNews)]

/** Superagent's notices the agent has not read yet go behind what the person just wrote to a Conductor. */
function aheadOfNews(session: AgentSession, sent: NextSend): Promise<void> {
  if (!isMainChat(session.chatId) || !session.mid.some((m) => isNews(m.sent))) return Promise.resolve()
  return midAlone(session, async () => {
    const { id } = session
    const at = session.mid.findIndex((m) => m.sent === sent)
    const news = session.mid.slice(0, Math.max(at, 0)).filter((m) => isNews(m.sent))
    if (!news.length || !session.backend.takeBack) return
    const ended = session.stepsEnded
    const back: MidSend[] = []
    // The newest first: once one was read, the older ones were too.
    for (const m of news.reverse()) {
      if (!(await session.backend.takeBack(m.uuid).catch(() => false))) break
      back.unshift(m)
    }
    while (session.handing) await new Promise((r) => setTimeout(r, 50))
    // As in resendNow: whoever cut or ended it carries everything unread along.
    if (cutRuns.has(id) || session.killed || session.stepsEnded !== ended) return
    session.mid = session.mid.filter((m) => !back.includes(m))
    notDueFor(session, back)
    writeAgain(session, back, (m) => m.text)
  })
}

/** A model's own words or a step: the request was answered. */
const saysSomething = (e: Record<string, unknown>): boolean =>
  !e.parent_tool_use_id &&
  ((e.type === 'assistant' && (e.message as { model?: string } | undefined)?.model !== '<synthetic>') ||
    (e.type === 'stream_event' && (e.event as { type?: string } | undefined)?.type === 'message_start'))

async function askSide(session: AgentSession, question: string): Promise<string | null> {
  const said = (await session.backend.sideQuestion?.(question, session.quicks.slice(-5))) ?? null
  if (said) session.sideAt = Date.now()
  return said
}

/** Without a word for this long the request is made again: the first time, and once more. After that it may take what it takes. */
const SILENT_REQUEST_MS = [20_000, 90_000]
/** Whether Claude is there at all is asked this often, and no more than three times per request. */
const PROBE_EVERY_MS = 30_000
const PROBES_MAX = 3
const PROBE = 'Reply with the one word OK and nothing else.'

/**
 * "I take this up next" has to hold (2026-12-30): a message is read only by the next request, and the running one
 * had no word from Claude for 189 s, while quick replies in the same chat came back in 11 to 24 s. So a silent request
 * is ended and made again with everything unread, but only once the same conversation did get an answer on the side,
 * never while Claude Code is retrying by itself, and twice at most: a request that is only slow would never get
 * through (review of 18afa490). One watch per run, for everything that waits.
 */
function watchSilence(session: AgentSession, sent: NextSend): void {
  if (!session.localClaude || !isMainChat(session.chatId)) return
  ;(session.watched ??= new WeakSet()).add(sent)
  if (session.watching) return
  session.watching = true
  void silenceOver(session)
    .catch(console.error)
    .finally(() => (session.watching = false))
}

async function silenceOver(session: AgentSession): Promise<void> {
  const { id, phase } = session
  const chatId = session.chatId!
  let probes = { of: 0, n: 0, at: 0 }
  /** In the request that was made again (`reasks`), or written since the running one began. */
  const waits = (): boolean =>
    session.reasks
      ? session.unanswered.open().some(({ item }) => !isNews(item))
      : session.mid.some((m) => !!m.sent && !!session.watched?.has(m.sent) && m.at >= phase.requestAt)
  const limit = (): number | undefined => SILENT_REQUEST_MS[session.reasks ?? 0]
  const silent = (): boolean =>
    phase.phase === 'thinking' && !!phase.requestAt && !phase.answering && !phase.retry && !session.tidying && !session.handing &&
    !session.calls.list().length && Date.now() - phase.requestAt >= limit()!
  for (;;) {
    if (sessions.get(id) !== session || cutRuns.has(id) || !limit()) return
    // Between the ended turn and the new one nothing runs for a moment.
    const between = session.handing || heldSends.has(id) || forNextRun.has(chatId)
    if (!between && (!session.inTurn || !waits())) return
    if (!between && silent()) {
      if ((session.sideAt ?? 0) > phase.requestAt) {
        const quiet = Math.round((Date.now() - phase.requestAt) / 1000)
        const waiting = session.unanswered.open().filter(({ item }) => !isNews(item)).length
        const newest = session.unanswered.open().filter(({ item }) => !isNews(item)).at(-1)?.item
        const nth = (session.reasks ?? 0) + 1
        session.reasks = nth
        // Said once, it holds until its answer is there: "go on" would undo it (re-check of 30259a54, R1).
        if (stopWaits(session) && !stopOf(chatId)) personStopped(chatId)
        const stopped = !!stopOf(chatId)
        const after = stopped ? silentAfterStop : silentNote
        if ((await endStep(id, { why: 'silent-request', background: 1, note: after(quiet), stopped })) !== 'ended') return
        // Said once, however often it is tried.
        if (nth === 1 && newest) sayQuick(session, newest, 'order', askedAgainLine(quiet, waiting))
      } else {
        if (probes.of !== phase.requestAt) probes = { of: phase.requestAt, n: 0, at: 0 }
        if (probes.n < PROBES_MAX && Date.now() - probes.at >= PROBE_EVERY_MS) {
          probes = { ...probes, n: probes.n + 1, at: Date.now() }
          // Looked at again after it: the request may have been answered meanwhile.
          await askSide(session, PROBE).catch(() => null)
          continue
        }
      }
    }
    await new Promise((r) => setTimeout(r, 500))
  }
}

const nthsOpen = (session: AgentSession): Set<number | undefined> => new Set(session.unanswered.open().map(({ item }) => item.origin.nth))
/** The run has this message of the person now. */
function noteGiven(session: AgentSession, sent: NextSend | null): void {
  if (sent?.origin.nth) (session.given ??= []).push(sent.origin.nth)
}
/**
 * A turn ended by itself: what it had read of the person's is over, and with it a stop from before that. A turn that
 * read only a notice, or a message written before the stop, leaves the stop: Claude was told "Nobody stopped your work".
 */
function turnRead(session: AgentSession, failed: boolean): void {
  const { chatId } = session
  const open = nthsOpen(session)
  const read = (session.given ?? []).filter((n) => !open.has(n))
  session.given = session.given?.filter((n) => open.has(n))
  const stop = chatId ? stopOf(chatId) : undefined
  if (stop !== undefined && !failed && read.some((n) => n > stop)) stopOver(chatId!)
}
/** A bare "stop" the agent has not answered. */
const stopWaits = (session: AgentSession): boolean =>
  session.unanswered.open().some(({ item }) => !isNews(item) && saysStop(stripInterjection(item.text)))

/** An order to an agent that is on its way gets this long to arrive before a stop ends the turn. */
const STOP_WAITS_MS = 3000

/** Changes nothing: whether it still finishes does not matter. */
const LOOKS_ONLY = /^(Read|Grep|Glob|LS|ToolSearch|WebSearch|WebFetch|TodoWrite)$/

/** Any other call (Agent, Task, Skill, whatever comes next) may run tools of its own, and ask for them. */
const runsNoTools = (name: string): boolean => LOOKS_ONLY.test(name) || isShell(name) || /^(Edit|MultiEdit|Write|NotebookEdit|mcp__.+)$/.test(name)

/** What became of the calls that were open at a stop. Only a command of its own surely ends with the turn. */
function stoppedCalls(session: AgentSession, open: PhaseCall[], closed: string[], helpers: boolean): StoppedCall[] {
  return open.map((c, i) => {
    // A card for this tool was closed: the call that waited for it never started. But a sub-agent's card names the
    // same chat, and of two calls only one may have waited: then it is not known which.
    if (closed.includes(c.name)) {
      const its = !helpers && !open.some((o) => o.id !== c.id && (o.name === c.name || !runsNoTools(o.name)))
      return its ? { what: c.what, ran: 'never' } : { what: c.what, ran: 'unknown', may: i === 0 && !LOOKS_ONLY.test(c.name) }
    }
    if (isActingStep(c.name)) {
      const { ran = 'unknown', answer } = actingCall(session.chatId, c.id)
      return { what: c.what, ran, answer, may: i === 0 && ran === 'unknown' }
    }
    if (i === 0 && isShell(c.name)) return { what: c.what, ran: 'ended' }
    return { what: c.what, ran: 'unknown', may: i === 0 && !LOOKS_ONLY.test(c.name) }
  })
}

/**
 * The person wrote "stop" to a Conductor at work: its turn ends now, and the next one answers them. It used to be
 * an order like any other, read when the running request was over (2026-12-30: "i sad stop", "stop"). Loops, "Until
 * done", open questions and the phone's queue hear it as they hear the Stop button. False: it is no stop.
 */
function stopTurn(session: AgentSession, sent: NextSend): boolean {
  const { id, chatId } = session
  const { origin } = sent
  if (!chatId || origin.announced || origin.standalone || origin.notifyOwner || sent.images.length) return false
  if (!saysStop(stripInterjection(sent.text)) || !isMainChat(chatId)) return false
  const mine = origin.localId ?? ''
  const tool = session.calls.running()?.name
  const asked = approvalOpen(chatId, tool)
  // One that waited in a window counts from when it was written, and was heard then: what stands behind it is newer.
  if (origin.place === undefined) personStopped(chatId)
  // The answer to it is new work: a limit on the way there does not lose it.
  workGiven(chatId, placeNow())
  if (session.lastSend) session.lastSend.place = placeNow()
  // Now: a helper's end can be reported while the turn is being ended.
  const helpers = !!session.background
  // Whoever closes the questions says which tools they were for.
  const closed: string[] = []
  agentBus.emit('interrupted', { chatId, takingOver: false, typed: true, closed })
  const question = !asked ? undefined : approvalOpen(chatId, tool) ? 'open' : 'closed'
  let line = stoppedLine([])
  const tell = (open: PhaseCall[]): void => {
    const calls = stoppedCalls(session, open, closed, helpers)
    line = stoppedLine(calls)
    origin.quick = stopNote(calls, question)
  }
  void (async () => {
    const until = Date.now() + STOP_WAITS_MS
    const about = { why: 'typed-stop', background: 1, onEnded: tell } as const
    let how = await endStep(id, { ...about, evenActing: asked })
    while (how === 'acting') {
      await new Promise((r) => setTimeout(r, 200))
      if (sessions.get(id) !== session || !session.owed.open(mine)) return
      how = await endStep(id, { ...about, evenActing: Date.now() >= until })
    }
    // A CLI that cannot end only its turn: the run ends, and the next one reads everything unread.
    if (how === 'waits') {
      tell(session.calls.list())
      how = (await hardInterruptAgent(id, { takingOver: true, why: 'typed-stop' })) ? 'ended' : 'busy'
    }
    if (how === 'ended') sayQuick(session, sent, 'order', line)
  })().catch(console.error)
  return true
}

/** The quick reply, as the Conductor's own words: in the window, the log and on the phone. */
function showQuick(session: AgentSession, sent: NextSend, q: Quick, words: string): void {
  // That message only: an order sent before it still waits, and still gets its own words.
  if (q.kind === 'answer') session.owed.paid(sent.origin.localId ?? '')
  else {
    sent.origin.promised = true
    noteActivity()
  }
  session.quicks.push({ question: sent.text.slice(0, 2000), response: words })
  // A run that takes over is told the same.
  sent.origin.quick = quickNote(q, words)
  sayQuick(session, sent, q.kind, words)
}

/** Shown under the message, in the Conductor's name; the agent is told nothing. */
function sayQuick(session: AgentSession, sent: NextSend, kind: Quick['kind'], words: string): void {
  const event = {
    type: 'assistant',
    superagent_quick: kind,
    superagent_quick_for: sent.origin.localId,
    message: { id: `quick-${randomUUID()}`, role: 'assistant', content: [{ type: 'text', text: words }] }
  }
  agentBus.emit('event', { id: session.id, chatId: session.chatId, workspaceId: session.workspaceId, owned: !!session.owner, event })
  const o = session.owner
  if (o && !o.isDestroyed()) o.send(`agent:event:${session.id}`, event)
}

/** What a chat was told is taken up next and its agent has not begun: a restart hands it on (shared/restart-resume.ts). */
export function promisedOf(chatId: string): string[] {
  const s = sessionOfChat(chatId)
  return [...(s?.unanswered.open().map((o) => o.item) ?? []), ...(forNextRun.get(chatId) ?? [])]
    .filter((m) => m.origin.promised)
    .map((m) => stripInterjection(m.text))
}

/** With no window on the chat nobody asks its step to give way (EasyChat StepWaiting): nine minutes on one test run. */
function moveForPhone(session: AgentSession, at: number): void {
  const { id } = session
  setTimeout(() => {
    const step = session.calls.running()
    if (sessions.get(id) !== session || session.owner || !step || !isShell(step.name) || !session.unanswered.open().length) return
    if (session.calls.list().length && Date.now() - at >= MAIN_MOVE_MS) void backgroundStep(id, step.id, 'early-move')
  }, MAIN_MOVE_MS)
}

/** What the chat's agent does now, or null: it has no run. */
export function phaseOf(chatId: string): PhaseInfo | null {
  const s = sessionOfChat(chatId)
  // One that is being replaced says nothing about the next.
  if (!s || cutRuns.has(s.id)) return null
  const p = pressureNow()
  return {
    phase: s.phase.phase,
    since: s.phase.since,
    requestAt: s.phase.requestAt,
    ...(s.phase.answering ? { answering: true } : {}),
    calls: s.calls.list().slice(0, 20),
    callsFrom: s.phase.callsFrom,
    turnAt: s.phase.turnAt,
    ...(s.phase.tellsRead ? {} : { readUnknown: true }),
    inTurn: !!s.inTurn,
    ...(s.phase.retry ? { retry: s.phase.retry } : {}),
    ...(s.quickSince !== undefined ? { quickSince: s.quickSince } : {}),
    ...(p === 'ok' ? {} : { pressure: p === 'overloaded' ? 'busy' : 'memory' })
  }
}

/** Hold a message for the burst to finish (fold-sends.ts), joining what is held already. */
function holdPart(session: AgentSession, part: FoldPart, notice: boolean, sent: NextSend | null): void {
  const { id } = session
  if (sent) session.unanswered.add({ ...sent, part }, { held: true })
  noteGiven(session, sent)
  const cur = heldSends.get(id)
  // The person's words stand before Superagent's notices that wait here too.
  const news = isNews(sent)
  if (cur) {
    const at = news ? -1 : cur.parts.findIndex((p) => p.news)
    cur.parts.splice(at < 0 ? cur.parts.length : at, 0, { ...part, news })
    cur.notices = cur.notices && notice
    clearTimeout(cur.timer)
    cur.timer = setTimeout(() => flushHeld(id), windowsFor(cur.notices).windowMs)
  } else {
    heldSends.set(id, {
      parts: [{ ...part, news }],
      notices: notice,
      firstAt: Date.now(),
      timer: setTimeout(() => flushHeld(id), windowsFor(notice).windowMs)
    })
  }
}

const newMessageId = (): string => `u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

/** How long a run gets to begin the turn of a message that waited behind the last one. */
const NEXT_TURN_MS = 5000
/**
 * What the run says about its turn, read here and nowhere else. A turn begins with its request, not with its first word:
 * a request can stay without one for minutes, and "stop" and the silent-request watch did nothing meanwhile (2026-12-31).
 * A result ends it, unless a message that no request has carried waits: Claude makes that a turn of its own at once. If
 * it does not after all, nothing runs. A failed turn, and one we end ourselves, leave no such message behind; our own
 * /compact does, however it ends (`mid`: written while it ran, Superagent's silent notices too).
 */
function noteTurn(session: AgentSession, event: Record<string, unknown>): void {
  if (event.type === 'assistant') session.inTurn = true
  else if (event.type === 'system' && event.subtype === 'status' && event.status === 'requesting' && !event.parent_tool_use_id) session.inTurn = true
  else if (event.type !== 'result') return
  else {
    const waits = session.unanswered.open().some((o) => !o.held)
    session.inTurn = !session.handing && !cutRuns.has(session.id) && (session.tidying ? waits || session.mid.length > 0 : event.is_error !== true && waits)
    if (!session.inTurn) return
    clearTimeout(session.begins)
    session.begins = setTimeout(() => {
      session.begins = undefined
      session.inTurn = false
      // Its window let go of it (releaseAgent): nothing is left that would end it later.
      if (session.releasedWhy && !session.owner && !session.backend.kept && sessions.get(session.id) === session) {
        // What waited never began a turn here, and this process ends: the next run gets it, once.
        leaveForNextRun(session, true)
        stopAgent(session.id, `${session.releasedWhy}, after its turn ended`)
        if (session.chatId) passOn(session.chatId, 0)
      }
    }, NEXT_TURN_MS)
    session.begins.unref?.()
    return
  }
  clearTimeout(session.begins)
  session.begins = undefined
}
/** These were taken back out of the run: a turn that was due for them alone does not come. */
function notDueFor(session: AgentSession, back: MidSend[]): void {
  if (!session.begins || session.unanswered.open().some(({ item, held }) => !held && !back.some((m) => m.sent === item))) return
  clearTimeout(session.begins)
  session.begins = undefined
  session.inTurn = false
}

type SendOrigin = NonNullable<Parameters<typeof sendToAgent>[3]>

/** Tell the log and the window about a message, and mark the turn running. */
function announceSend(session: AgentSession, text: string, images: AgentImage[], origin: SendOrigin): void {
  const id = session.id
  if (origin.silent || origin.announced) {
    // Re-delivering a prompt that is already in the transcript: mark the turn active
    // without logging a duplicate user bubble or echoing it back to any device.
    agentBus.emit('resend', { id, chatId: session.chatId, workspaceId: session.workspaceId })
    return
  }
  // One id for the durable event, its saved thumbnails, and the live renderer
  // notification. Previously the live path had no id at all, so an image sent
  // from the iOS share sheet could not ask main for its thumbnail.
  const messageId = origin.localId ?? newMessageId()
  // Announce before writing, so the log has the prompt ahead of any reply.
  agentBus.emit('user', {
    id,
    chatId: session.chatId,
    workspaceId: session.workspaceId,
    text,
    images: images.map((im) => ({ mediaType: im.mediaType, size: im.data.length })),
    // The bytes ride along to the listener only so it can keep a thumbnail
    // under the id it is about to mint. They do not go into the log.
    raw: images,
    from: origin.from,
    localId: messageId,
    replyTo: origin.replyTo,
    ...(origin.source ? { source: origin.source } : {}),
    ...(origin.via ? { via: origin.via } : {})
  })
  // A prompt from the phone also has to reach the window showing this chat.
  if (origin.from !== 'desktop' || origin.notifyOwner) {
    const o = session.owner
    if (o && !o.isDestroyed())
      o.send(`agent:user:${id}`, remoteUserMessage(messageId, text, images.length, origin.source, origin.via))
  }
}

/**
 * Runs a hard interrupt is ending, or ended moments ago (CUT_KEEP_MS: a send on its way to the old
 * id still counts). Nothing may reach them: a message sent to a dying run was taken for a lost
 * provider, which started a second process beside the chat's new one (2026-12-22).
 */
interface CutRun {
  session: AgentSession
  done?: Promise<boolean>
  over: boolean
  /** Stopped while a message was taking over: that message is taken back (the window asks). */
  stopped?: boolean
}
const cutRuns = new Map<string, CutRun>()
const CUT_KEEP_MS = 10_000
/** How long a window gets to start its chat again before main delivers what waits by itself. */
const WINDOW_RESTART_MS = 3000

/** Per chat: what was sent while its run was being interrupted, for the next run, once. */
interface NextSend {
  text: string
  images: AgentImage[]
  origin: SendOrigin
  /** Already dressed for the agent (a fold cut off before it was written): goes in as it is. */
  part?: FoldPart
  /** Superagent's word about the step that was cut (cutStepNote), not the person's. */
  note?: boolean
  /** How often a run refused it. */
  refused?: number
}
const forNextRun = new Map<string, NextSend[]>()

const isNudgeSend = (s: { text: string; origin: SendOrigin }): boolean =>
  s.origin.source === 'superagent' && isNudge(s.text)

function holdForNextRun(
  session: AgentSession,
  text: string,
  images: AgentImage[],
  origin: SendOrigin
): boolean {
  const chatId = session.chatId
  // The window's own retry of the turn that was just cut: there is nothing to retry.
  // Nor does a run that is being interrupted need a nudge to go on.
  if (!chatId || (origin.silent && origin.from === 'desktop') || isNudgeSend({ text, origin })) return false
  announceSend(session, text, images, origin)
  agentLog('held-for-next', session.id, `chat=${chatId}`)
  if (origin.source !== 'superagent' && origin.place === undefined && saysStop(stripInterjection(text))) personStopped(chatId)
  forNextRun.set(chatId, [...(forNextRun.get(chatId) ?? []), { text, images, origin }])
  if (cutRuns.get(session.id)?.over) passOn(chatId, sessionOfChat(chatId) ? 0 : WINDOW_RESTART_MS)
  return true
}

/**
 * Said in front of a message the cut run had been given: the conversation holds it, unanswered. It
 * must not order it done: "Answer it too" made Claude do the very work the person had just replaced.
 */
const STILL_OPEN = '[Sent before you were interrupted, not answered yet. A later message may replace it.]\n\n'

/** In front of a message older than a "stop" that is passed on with it: a quick reply's note would say "do what it asks". */
const BEFORE_STOP = '[Sent before you were interrupted, and before they said stop. Answer a question in it, but do not start any work it asks for.]\n\n'
/** STILL_OPEN, or a quick reply's or a stop's note (PASSED_ON in quick-reply.ts). No `]` stands before its end. */
const NOTE_IN_FRONT = /^\[Sent before you were interrupted[^\]]*\]\n\n/
/** What the person wrote, without anything of Superagent's in front of it. */
function ownWords(text: string): string {
  const words = stripInterjection(text)
  return NOTE_IN_FRONT.test(words) ? ownWords(words.replace(NOTE_IN_FRONT, '')) : words
}

/** As the next run is given it: with what a quick reply already said, so it is not answered a second time. */
function forTakeover(item: NextSend, workGoesOn = false, read = item.origin.read, stop?: number): NextSend {
  if (item.origin.source === 'superagent') return item
  const { quick, ...rest } = item.origin
  const origin = { ...rest, read }
  const own = ownWords(item.text)
  if (stop !== undefined && item.origin.nth !== undefined && item.origin.nth < stop && !saysStop(own))
    return { ...item, origin, part: undefined, text: BEFORE_STOP + own }
  const text = stripInterjection(item.text)
  if (NOTE_IN_FRONT.test(text)) return { ...item, origin: { ...item.origin, read }, part: undefined, text: workGoesOn ? text : withoutGoOn(text) }
  return { ...item, origin, part: undefined, text: (quick ? quickPassedOn(quick, workGoesOn) : STILL_OPEN) + text }
}

/** What an interrupted run leaves for the next one, ahead of anything sent since. */
function leaveForNextRun(
  session: AgentSession,
  takingOver: boolean,
  cutStep?: string | CutCall[],
  open = session.unanswered.take(),
  /** Superagent's word ahead of them: nothing was cut. `goesOn`: and the work goes on. */
  about?: { note: string; goesOn: boolean }
): void {
  const { chatId } = session
  if (!chatId) return
  const left = open
    // A plain Stop takes the person's words back; Superagent's own notices always go on.
    .filter(({ item, held }) => takingOver || (held && item.origin.source === 'superagent'))
    .filter(({ item }) => !isNudgeSend(item))
    .map(({ item, held, read }) => {
      if ((held && !item.origin.quick) || item.note || item.origin.source === 'superagent') return item
      return forTakeover(item, !!about?.goesOn, item.origin.read || (read && !!session.spoke), stopOf(chatId))
    })
  // `silent`: nobody waits for an answer to it, and it is never passed on a second time.
  if (about) left.unshift({ text: about.note, images: [], origin: { from: 'desktop', silent: true }, note: true })
  // Not as a notice of Superagent's: those go in alone, and this is one message with the person's words.
  if (takingOver && cutStep)
    left.unshift({ text: cutStepNote(cutStep), images: [], origin: { from: 'desktop' }, note: true })
  // The run had these before anything that still waits was sent.
  if (left.length) forNextRun.set(chatId, [...left, ...(forNextRun.get(chatId) ?? [])])
}

/** Stopped: what the person sent for the next run is taken back. True when something was. */
export function takeBackSends(chatId: string, unread: NextSend[] = []): boolean {
  // The Stop buttons end here: the phone's and the dot's also between two runs, the Mac's through hardInterruptAgent,
  // which knows the chat when the window still names a run that is gone.
  personStopped(chatId)
  const waiting = forNextRun.get(chatId) ?? []
  const keep = waiting.filter((w) => w.origin.source === 'superagent')
  sayNotRead(chatId, [...waiting, ...unread])
  if (keep.length) forNextRun.set(chatId, keep)
  else forNextRun.delete(chatId)
  // On its way into a run that is being started: `stoppedSince` drops it there.
  return keep.length < waiting.length || startingWith.has(chatId) || phoneQueue.onItsWay(chatId)
}

/** A Stop took these back before an agent had read them: the chat says so, in the window and on the phone. */
function sayNotRead(chatId: string, items: NextSend[]): void {
  // An order of the Conductor's is not the person's to send again; "stop" itself has done its work.
  // One that an agent has read is in the conversation.
  const theirs = items.filter((w) => !w.origin.source && !w.origin.via && !w.note && !w.origin.read && !saysStop(ownWords(w.text)))
  if (!theirs.length) return
  const text = notReadLine(theirs.map((w) => ownWords(w.text)))
  agentBus.emit('carry-on', { chatId, text })
  broadcastToWindows('chat:notice', { chatId, text })
}

/**
 * What waits, without what a stop has overtaken: that leaves the line here, once, and is named if nobody read it. No run
 * takes it any more, and first in line it kept everything behind it out (2026-12-31).
 */
function stillWanted(chatId: string, waiting: NextSend[]): NextSend[] {
  const gone = waiting.filter((w) => !isNews(w) && w.origin.place !== undefined && stoppedSince(chatId, w.origin.place))
  if (!gone.length) return waiting
  sayNotRead(chatId, gone)
  // A "stop" is heard, and still wants its answer.
  const stays = waiting.filter((w) => !gone.includes(w) || (!w.origin.read && saysStop(ownWords(w.text))))
  return stays.map((w) => (gone.includes(w) ? { ...w, origin: { ...w.origin, place: undefined } } : w))
}

/** Refused this often, the chat says so and the message waits for the next run, however it starts. */
const REFUSED_MAX = 3

/** These did not get in: they stay, first in line, and are tried again a few times. */
function keepForNextRun(chatId: string, items: NextSend[]): void {
  // The chat was deleted: nobody to deliver to, nobody to tell.
  if (!getChat(chatId)) {
    forNextRun.delete(chatId)
    return
  }
  const refused = (items[0].refused ?? 0) + 1
  forNextRun.set(chatId, [{ ...items[0], refused }, ...items.slice(1), ...(forNextRun.get(chatId) ?? [])])
  if (refused < REFUSED_MAX) return passOn(chatId, WINDOW_RESTART_MS * refused)
  if (refused > REFUSED_MAX) return
  const text = 'Your message has not reached the agent yet. It goes in when the agent runs again; if you quit Superagent before that, send it again.'
  agentBus.emit('carry-on', { chatId, text })
  agentBus.emit('held', { chatId })
  broadcastToWindows('chat:notice', { chatId, text })
}

/** Hand what waits to the chat's live run after `wait` ms; with none by then, start one. */
function passOn(chatId: string, wait: number): void {
  if (!forNextRun.has(chatId)) return
  setTimeout(() => {
    const waiting = personFirst(stillWanted(chatId, forNextRun.get(chatId) ?? []))
    if (!waiting.length) return void forNextRun.delete(chatId)
    // An older one is on its way in: the end of that passes on the rest.
    if (startingWith.has(chatId)) return
    // Being interrupted again: the end of that one passes it on.
    for (const c of cutRuns.values()) if (!c.over && c.session.chatId === chatId) return
    const next = sessionOfChat(chatId)
    // endStep hands it over itself, once the turn has ended.
    if (next?.handing) return
    if (next) {
      handOver(next)
      return
    }
    if (!resendWithoutWindow) return
    // All of it is one message: with the older one alone, the agent did what the correction behind it
    // had just replaced (2026-12-23, 5 of 5). Only a bare /compact goes in by itself, and a Watch
    // message: joined to the person's own words it would pass for one of them.
    const alone = waiting.findIndex((w) => isBareCompact(w.text) || isWatchMessage(w.text))
    const first = waiting.slice(0, alone < 0 ? undefined : Math.max(alone, 1))
    const rest = waiting.slice(first.length)
    if (rest.length) forNextRun.set(chatId, rest)
    else forNextRun.delete(chatId)
    const said = first
      .map((w) => w.part?.text ?? (w.origin.replyTo ? replyPrefix(w.origin.replyTo) : '') + w.text)
      .filter(Boolean)
      .join('\n\n')
    const source = first.every((w) => w.origin.source === 'superagent') ? 'superagent' : undefined
    startingWith.add(chatId)
    // A Stop while that run is being started takes the person's words back like those that still wait.
    const place = placeNow()
    void resendWithoutWindow(chatId, said, first.flatMap((w) => w.images), source, true, source ? undefined : place)
      .catch(() => false)
      .then((ok) => {
        startingWith.delete(chatId)
        if (ok) return passOn(chatId, 0)
        if (!source && stoppedSince(chatId, place)) {
          sayNotRead(chatId, first)
          const news = first.filter((w) => w.origin.source === 'superagent')
          if (news.length) forNextRun.set(chatId, [...news, ...(forNextRun.get(chatId) ?? [])])
          return passOn(chatId, 0)
        }
        agentLog('held-not-sent', chatId.slice(0, 8), `chat=${chatId}`)
        // A notice of Superagent's is refused on purpose (the agent waits on the person).
        if (source) passOn(chatId, 0)
        else keepForNextRun(chatId, first)
      })
  }, wait)
}

/** The place of each message that waits in a window for the next run (stop-place.ts). */
const wroteAt = new Map<string, number>()

/** Chats whose next run is being started with what waited: anything left follows it. */
const startingWith = new Set<string>()

/** Everything that waits for the chat goes to its run as one message, in the order it was sent. */
function handOver(next: AgentSession): void {
  const chatId = next.chatId!
  const waiting = personFirst(stillWanted(chatId, forNextRun.get(chatId) ?? []))
  forNextRun.delete(chatId)
  for (const [i, w] of waiting.entries()) {
    // A question opened while it waited: it is dropped, and never holds up what the person wrote after it.
    if (isWatchMessage(w.text) && !watchMessageAllowed(chatId)) {
      agentLog('watch-dropped', next.id, `chat=${chatId}`)
      continue
    }
    if (deliver(next, w)) continue
    // It ended in this very moment: the rest waits for the run after it.
    keepForNextRun(chatId, waiting.slice(i))
    return
  }
}

/** Give a waiting message to the run, without showing it a second time. False: it did not take it. */
function deliver(next: AgentSession, w: NextSend): boolean {
  const origin = { ...w.origin, announced: true }
  if (!w.part) return sendToAgent(next.id, w.text, w.images, origin)
  if (!next.backend.writable) return false
  if (next.inTurn && !heldSends.has(next.id)) {
    if (!writeTo(next, { ...w.part, sent: null }, true)) return false
    next.unanswered.add({ ...w, part: undefined }, {})
    noteGiven(next, w)
  } else holdPart(next, w.part, false, w)
  next.inTurn = true
  announceSend(next, w.text, w.images, origin)
  return true
}

/** Whether this chat is a project's Conductor (Main). A store that cannot be read says no. */
function isMainChat(chatId: string | undefined): boolean {
  if (!chatId) return false
  try {
    return !!conductorOfMain(getStoreDb(), chatId)
  } catch {
    return false
  }
}

/** Whether each chat's person is owed an answer. It outlives a run: one cut to answer them still owes it. */
const owedAnswers = new Map<string, OwedAnswer>()
function owedAnswerOf(chatId: string | undefined): OwedAnswer {
  const owed = (chatId && owedAnswers.get(chatId)) || new OwedAnswer()
  if (chatId) owedAnswers.set(chatId, owed)
  owed.newRun()
  return owed
}

/** Messages held for a burst to finish, per session (see fold-sends.ts). */
const heldSends = new Map<
  string,
  { parts: (FoldPart & { news?: boolean })[]; notices: boolean; firstAt: number; timer: NodeJS.Timeout }
>()

/** Write what is held as one message. Safe to call with nothing held. */
function flushHeld(id: string): void {
  const h = heldSends.get(id)
  if (!h) return
  clearTimeout(h.timer)
  heldSends.delete(id)
  const merged = mergeParts(h.parts)
  if (h.notices && h.parts.length > 1) merged.text = `${merged.text}\n\n${FOLDED_NOTICES_NOTE}`
  const session = sessions.get(id)
  if (session) put(session, merged, randomUUID(), h.notices)
  session?.unanswered.written()
}

/**
 * A chat on Auto: judged on its first message when nothing was picked at the start; later messages can
 * only move it up (stuck work). The switch waits for the turn to end, like every other one.
 */
function autoBeforeSend(
  session: AgentSession,
  text: string,
  turnRunning: boolean,
  origin: { source?: 'superagent'; silent?: boolean }
): void {
  const chatId = session.chatId
  if (!chatId) return
  try {
    const later = !!session.lastInit || !!session.opts.resumeSessionId
    const theirs = !origin.source && !origin.silent
    const pick = (later && theirs && noteAutoMessage(chatId, text)) || resolveAuto(chatId, text)
    if (pick && !turnRunning && pick.id !== (session.opts.model ?? ''))
      setLiveModel(chatId, pick.id || null)
  } catch {
    // the pick is a saving, never a reason to lose the message
  }
}

/** The fallback pin ran out: back to the first choice before this message, between turns only. */
function unpinIfOver(session: AgentSession): void {
  const pin = session.fallbackPin
  if (!pin || !pinOver(pin, Date.now(), false)) return
  session.fallbackPin = undefined
  session.backend.setModel?.(pin.original)
  agentLog('model-unpin', session.id, `chat=${session.chatId ?? '-'} back to ${pin.original}`)
}

/** Kept back to go in with the next message: the agent does not have it yet. */
export function isFolding(id: string): boolean {
  return heldSends.has(id)
}

/** Forget what is held without sending — the session is going away. */
function dropHeld(id: string): void {
  const h = heldSends.get(id)
  if (h) clearTimeout(h.timer)
  heldSends.delete(id)
}

/** Interrupt the current generation without ending the session (keeps context). */
export function interruptAgent(id: string): void {
  flushHeld(id)
  sessions.get(id)?.backend.interrupt()
}

interface CutBy {
  /** The chat it is about, for a run that is gone already. */
  chatId?: string
  window?: boolean
  takingOver?: boolean
  /** Who or what asked, for agents.log. */
  why?: CutWhy
  /** A Conductor's step that ends with it: it is told to take that up again. */
  step?: string
}

/** Let the agent read what waits without ending its step: the step goes on in the background. */
export async function backgroundStep(id: string, toolUseId: string, why: CutWhy): Promise<boolean> {
  const session = sessions.get(id)
  if (!session || cutRuns.has(id)) return false
  flushHeld(id)
  // Claude runs the calls of one turn one by one: only the first open one runs, and only that can move.
  const running = session.calls.running()?.id ?? toolUseId
  const moved = (await session.backend.backgroundStep?.(running).catch(() => false)) ?? false
  agentLog('background-step', id, `chat=${session.chatId ?? '-'} why=${why} moved=${moved}`)
  return moved
}

/** Whether the running step (`tool`) waits for the person's approval (a permission, a key, a send), handed in by index.ts. */
let approvalOpen: (chatId: string, tool?: string) => boolean = () => false
export function setApprovalOpenProbe(fn: typeof approvalOpen): void {
  approvalOpen = fn
}

/** What a Conductor is told it lost: every call still open, and of an order to an agent whether it ran. */
function cutCallsOf(session: AgentSession, step: string | undefined): string | CutCall[] | undefined {
  // The window names a step only for a Conductor.
  if (!step) return undefined
  const open = session.calls.list()
  if (!open.length) return step
  return open.map((c) => ({ what: c.what, ...(isActingStep(c.name) ? actingCall(session.chatId, c.id) : {}) }))
}

/** How long the cut turn gets to report its end before what waits goes in anyway. */
const STEP_END_MS = 2000

/**
 * A question must never end work that already runs in the background, and that work dies with the
 * process (2026-12-23). So while there is any, only the step ends and the same process reads what
 * waits, as one message; a CLI that cannot do that is left alone and the message waits.
 */
export async function endStep(
  id: string,
  about: { why: CutWhy; step?: string; tool?: string; background?: number; evenActing?: boolean; note?: string; stopped?: boolean; onEnded?: (open: PhaseCall[]) => void }
): Promise<EndStep> {
  const session = sessions.get(id)
  if (cutRuns.has(id) || session?.handing) return 'busy'
  // Nothing of it runs any more: the window starts the chat again, as it always did.
  if (!session) return 'end-run'
  const { chatId } = session
  // The person is being asked about this very step: it is not stuck, and nobody pressed anything.
  if (about.why === '30s-rule' && chatId && approvalOpen(chatId, about.tool)) return 'approval'
  // It is acting on an agent and finishes by itself; cut, Claude would take an order that went out for refused.
  const at = session.calls.running()
  // Not while it waits for the person's yes: then nothing has been sent, and a press may end it.
  const asks = !!chatId && approvalOpen(chatId, at?.name)
  if (at && !asks && !about.evenActing && isActingStep(at.name) && Date.now() - at.since < ACT_STEP_MAX_MS) return 'acting'
  if (!session.background && !about.background) return 'end-run'
  if (!chatId) return 'waits'
  flushHeld(id)
  // Read now: the failed result of the cut turn counts as an answer to them.
  const open = session.unanswered.open()
  const unread = nthsOpen(session)
  // Before the step ends: the cut answers every open call.
  const lost = cutCallsOf(session, about.step)
  const calls = session.calls.list()
  session.handing = true
  const ended = (await session.backend.endStep?.().catch(() => false)) ?? false
  agentLog('end-step', id, `chat=${chatId} why=${about.why} ended=${ended}`)
  // Stopped meanwhile: that decides about everything that waited.
  if (cutRuns.has(id) || sessions.get(id) !== session) return 'busy'
  if (ended) {
    session.unanswered.take()
    // These are given again; what the turn took up already stays with it.
    session.given = session.given?.filter((n) => !unread.has(n))
    // The state block in front of them went with them.
    agentBus.emit('unread', { chatId })
    session.stepsEnded = (session.stepsEnded ?? 0) + 1
    session.mid = []
    about.onEnded?.(calls)
    leaveForNextRun(session, true, lost, open, about.note ? { note: about.note, goesOn: !about.stopped } : undefined)
    for (const until = Date.now() + STEP_END_MS; session.inTurn && Date.now() < until; )
      await new Promise((r) => setTimeout(r, 50))
    if (cutRuns.has(id) || sessions.get(id) !== session) return 'busy'
  }
  session.handing = false
  if (forNextRun.has(chatId)) handOver(session)
  return ended ? 'ended' : 'waits'
}

/**
 * Interrupt that works even mid-tool-call, so a mid-turn message is never left
 * waiting on a step that will not finish for another quarter of an hour.
 */
export function hardInterruptAgent(
  id: string,
  by: CutBy = {}
): Promise<boolean> {
  const running = cutRuns.get(id)
  const session = running?.session ?? sessions.get(id)
  if (!session) {
    // An account or model switch ended that run and the window has not heard of the next one yet.
    if (by.takingOver || !by.chatId) return Promise.resolve(true)
    const next = sessionOfChat(by.chatId)
    if (next?.inTurn) return hardInterruptAgent(next.id, by)
    takeBackSends(by.chatId)
    agentBus.emit('interrupted', { chatId: by.chatId, takingOver: false })
    return Promise.resolve(true)
  }
  if (!by.takingOver && session.chatId)
    takeBackSends(session.chatId, session.spoke ? session.unanswered.unread() : session.unanswered.open().map((o) => o.item))
  if (running?.done) {
    // The cut under way was "stop, and do this instead"; this one is a plain Stop.
    if (!by.takingOver && !running.stopped && session.chatId) agentBus.emit('stopped-idle', { chatId: session.chatId })
    running.stopped = !by.takingOver
    return running.done
  }
  const cut: CutRun = { session, over: false }
  cutRuns.set(id, cut)
  cut.done = cutRun(session, cut, by)
  return cut.done
}

async function cutRun(
  session: AgentSession,
  cut: { over: boolean },
  by: CutBy
): Promise<boolean> {
  const { id, chatId } = session
  leaveForNextRun(session, !!by.takingOver, cutCallsOf(session, by.step))
  dropHeld(id)
  session.killed = true // a deliberate interrupt is not a crash
  agentLog('interrupt', id, `chat=${chatId ?? '-'} why=${by.why ?? 'unspecified'}`)
  agentBus.emit('interrupted', { chatId, takingOver: !!by.takingOver })
  noteStopping(chatId, session.backend.pid)
  const ended = await session.backend.hardInterrupt().catch(() => true)
  if (!ended) {
    session.killed = false
    cutRuns.delete(id)
    if (chatId) passOn(chatId, 0)
    return false
  }
  sessions.delete(id)
  forgetStuckSamples(id)
  forgetKeyProcess(id)
  cut.over = true
  setTimeout(() => cutRuns.delete(id), CUT_KEEP_MS).unref?.()
  // The process's own exit was swallowed while `killed` was set, so nothing told the rest of
  // the app that this session ended: a phone chat could stay "generating", its queued sends
  // waiting for a stop that never came.
  agentBus.emit('exit', { id, chatId, workspaceId: session.workspaceId, code: null, deliberate: true })
  const o = session.owner && !session.owner.isDestroyed() ? session.owner : null
  // Stopped from the phone or the dot: the window showing the chat lets it sleep (reason
  // `stopped`), or its next message would go to a run that is gone.
  if (o && !by.window) {
    markDead(id, 0, 'stopped')
    o.send(`agent:exit:${id}`, 0)
  }
  // A window that interrupted starts its chat again by itself; nobody else does.
  if (chatId) passOn(chatId, o && by.window ? WINDOW_RESTART_MS : 0)
  return true
}

/** Sessions stopAgent ended, until their process reports its exit. */
const stoppedOnPurpose = new Set<string>()
/** Stops the owning window takes as "asleep" (reason `stopped`): no notice, no restart, no carry-on. */
const quietStops = new Set<string>()

/** `final`: the chat is going away with its agent, so what a phone queued starts no other one. */
export function stopAgent(id: string, why = 'unspecified', opts: { quiet?: boolean; final?: boolean } = {}): void {
  const session = sessions.get(id)
  dropHeld(id)
  if (session) {
    agentLog('stop', id, `chat=${session.chatId ?? '-'} why=${why}`)
    session.killed = true // don't trigger the resume→fresh fallback on a deliberate stop
    stoppedOnPurpose.add(id)
    if (opts.quiet) quietStops.add(id)
    sessions.delete(id)
    forgetStuckSamples(id)
    noteStopping(session.chatId, session.backend.pid)
    // A switch of account or model during a recovery pause: what was kept goes to the next run, as it was.
    const kept = opts.final ? [] : (session.backend.takeKept?.() ?? [])
    const { passes } = session
    const late = passes && !opts.final && !kept.length ? session.unanswered.take().filter(({ item }) => !passes.has(item) && !isNudgeSend(item)) : []
    if (session.chatId && late.length)
      forNextRun.set(session.chatId, [
        ...late.map(({ item, held, read }) => (held || item.origin.source ? item : forTakeover(item, false, item.origin.read || (read && !!session.spoke)))),
        ...(forNextRun.get(session.chatId) ?? [])
      ])
    if (session.chatId && kept.length)
      forNextRun.set(session.chatId, [
        ...kept.map((part) => ({ text: part.text, images: part.images, part, origin: { from: 'desktop' as const, silent: true, announced: true } })),
        ...(forNextRun.get(session.chatId) ?? [])
      ])
    session.backend.kill()
    if (session.chatId && opts.final) phoneQueue.park(session.chatId)
    else if (session.chatId && session.owner && !session.owner.isDestroyed()) phoneQueue.windowRestarts(session.chatId)
    // Publish cancellation now: an idle replacement may exist before the process exits. A phone's queue
    // does not go out on it here, inside the caller, but once the switch is complete (phone-queue.ts).
    agentBus.emit('turn-cancelled', { id, chatId: session.chatId, workspaceId: session.workspaceId })
  }
}

/**
 * A chat's view went away (any UI action: switching workspace, project or view). A UI change must
 * never stop a running turn (2026-12-15, "switch workspace cause the other agent in another
 * workspace to stop", "this should never happen"): mid-turn the agent is handed to main, which
 * keeps it running and saving like a chat no window has open, and stops it when the turn ends.
 * Idle, it stops now, as before.
 */
export function releaseAgent(id: string, why = 'unspecified'): void {
  const session = sessions.get(id)
  if (!session) return
  if (!session.inTurn && !session.backend.kept) {
    stopAgent(id, why)
    return
  }
  agentLog('release', id, `chat=${session.chatId ?? '-'} why=${why} (turn running: kept)`)
  session.owner = null
  session.releasedWhy = why
}

export function killAllAgents(): void {
  tidyTries.clear()
  forNextRun.clear()
  for (const id of [...sessions.keys()]) stopAgent(id, 'the app is quitting')
  phoneQueue.stopPhoneQueue()
}

/**
 * Names a conversation the way its own agent would describe it, via a throwaway
 * one-shot run of that chat's own CLI. Deliberately separate from the chat's
 * session so the request never lands in the transcript, and a failure is silent:
 * the caller keeps its fallback title.
 */
export function suggestTitle(
  cwd: string,
  excerpt: string,
  provider: AgentProvider = DEFAULT_PROVIDER,
  chatId?: string
): Promise<string | null> {
  // The run would leave a log of its own with the conversation's words in it.
  if (chatId && isKnownIncognito(chatId)) return Promise.resolve(null)
  return appleTitle(
    'Summarize what this conversation is about as a title of at most 6 words.\n\n' + excerpt
  ).then((quick) => {
    // Apple's on-device model answers in under a second, offline, without a CLI start or a
    // subscription turn; where it cannot (no Apple Intelligence), the chat's own CLI as before.
    if (quick) return quick
    if (provider === 'antigravity') return suggestTitleWithAntigravity(cwd, excerpt)
    return provider === 'codex'
      ? suggestTitleWithCodex(cwd, excerpt)
      : suggestTitleWithClaude(cwd, excerpt)
  })
}

/**
 * A one-shot title is text in, text out — so it never needs the app server. The
 * simpler `codex exec` is the right tool for it, and for routines.
 */

export function registerAgentIpc(): void {
  // A step that has done nothing for a long time (stuck-step-watch.ts). Asked by
  // the window while one of its steps runs long; the pid is the session's own.
  // A chat's Sign in card after a reload or for a docked agent: does it wait on a sign-in?
  ipcMain.handle('accounts:auth-wait-of', (_e, chatId: string) => authWaitFor(String(chatId)))
  ipcMain.handle('agent:step-stuck', (_e, id: string, stepSince: number) => {
    const s = sessions.get(String(id))
    return stepStuck(String(id), s?.backend.pid, Number(stepSince))
  })
  ipcMain.handle('agent:stop-step', (_e, id: string, stepSince: number) => {
    const s = sessions.get(String(id))
    return stopStep(s?.backend.pid, Number(stepSince))
  })
  ipcMain.handle(
    'agent:suggestTitle',
    (_e, cwd: string, excerpt: string, provider?: AgentProvider, chatId?: string) =>
      suggestTitle(cwd, excerpt, provider ?? DEFAULT_PROVIDER, chatId)
  )
  setShellGapProbe(shellGapForChat)
  ipcMain.handle('agent:start', (e, opts: AgentStartOptions) => {
    // The phone (or main) may already be running this chat's agent. Adopt it rather than
    // spawning a second process on the same conversation — ONLY if it is the same provider.
    // Switching a chat to another provider (e.g. Claude → Antigravity) must replace it.
    if (opts.chatId) {
      const wantProvider = opts.provider ?? safeChatProvider(opts.chatId)
      for (const s of sessions.values()) {
        if (s.chatId === opts.chatId && !s.owner && !s.killed && s.provider === wantProvider) {
          adoptSession(s, e.sender)
          return s.id
        }
      }
    }
    return startAgent(e.sender, opts)
  })
  // Asked once, right after the renderer subscribes: did this session already
  // die in the gap? Returns the exit code, or null if it's alive.
  ipcMain.handle('agent:died', (_e, id: string) => deadSessions.get(id) ?? null)
  // Same catch-up question for a resume that failed before the renderer could
  // subscribe: consume it (delete) so a later re-query doesn't re-fire it.
  ipcMain.handle('agent:resume-lost-check', (_e, id: string) => {
    const lost = resumeLostSessions.has(id)
    resumeLostSessions.delete(id)
    return lost
  })
  ipcMain.on(
    'agent:send',
    (
      _e,
      id: string,
      text: string,
      images?: AgentImage[],
      replyTo?: { role: 'user' | 'assistant'; text: string },
      standalone?: boolean,
      silent?: boolean,
      msgId?: string,
      about?: { place?: number; held?: number }
    ) => {
      // Written while the chat had no run: its place is of then, so a stop in between takes it back.
      const wrote = msgId ? wroteAt.get(msgId) : undefined
      if (msgId) wroteAt.delete(msgId)
      sendToAgent(id, text, images ?? [], {
        from: 'desktop',
        replyTo,
        standalone,
        silent,
        ...(msgId ? { localId: msgId } : {}),
        ...(about?.place !== undefined ? { place: about.place } : {}),
        ...(about?.held !== undefined ? { nth: about.held } : {}),
        ...(wrote !== undefined ? { place: wrote, nth: wrote } : {})
      })
    }
  )
  ipcMain.on('agent:wrote', (_e, msgId: string) => void wroteAt.set(String(msgId), nextPlace()))
  ipcMain.on('agent:interrupt', (_e, id: string) => interruptAgent(id))
  // A claude.ai connector was just connected from the chat's card: the agent
  // dials it again, so the next message can use it without a restart.
  ipcMain.handle('agent:mcp-reconnect', (_e, chatId: string, serverName: string) => {
    let done = false
    for (const s of sessions.values())
      if (s.chatId === chatId && s.backend.reconnectMcp?.(serverName)) done = true
    return done
  })
  ipcMain.on('agent:stop', (_e, id: string, why?: string) => {
    // The window sees an idle chat; its Conductor is making room (tidyPass). Stopped, that work was lost and
    // done again later: it ends first, then the agent stops.
    const asleep = !!sessions.get(id)?.tidying && !!why?.includes('asleep: idle')
    ;(asleep ? releaseAgent : stopAgent)(id, `window: ${why ?? 'unspecified'}`)
  })
  ipcMain.on('agent:release', (_e, id: string, why?: string) =>
    releaseAgent(id, `window: ${why ?? 'unspecified'}`)
  )
  ipcMain.handle('agent:stopped-since', (_e, chatId: string) => stoppedSince(String(chatId)))
  ipcMain.handle('agent:phase', (_e, chatId: string) => phaseOf(chatId))
  ipcMain.handle('agent:background-step', (_e, id: string, toolUseId: string, why: CutWhy) =>
    backgroundStep(id, toolUseId, why)
  )
  ipcMain.handle(
    'agent:end-step',
    (_e, id: string, about: { why: CutWhy; step?: string; tool?: string; background?: number }) => endStep(id, about)
  )
  ipcMain.handle(
    'agent:hard-interrupt',
    async (
      _e,
      id: string,
      takingOver?: boolean,
      message?: { text: string; images: AgentImage[] },
      about?: { why?: CutWhy; step?: string; chatId?: string }
    ) => {
      const ending = hardInterruptAgent(id, { ...about, window: true, takingOver: !!takingOver })
      // Straight into the one queue for the next run, behind what was sent before it.
      const took = !!message && sendToAgent(id, message.text, message.images)
      await ending
      return { stopped: !!cutRuns.get(id)?.stopped, took }
    }
  )
}
