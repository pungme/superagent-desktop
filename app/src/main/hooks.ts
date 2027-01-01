import { isIncognitoSession, isKnownIncognito } from './incognito-ids'
import { isDirectory, realish } from './real-path'
import { UPLOAD_TOOL, forgetUpload, uploadCard } from './upload-approval'
import { riskAfterRead } from '../shared/injection-risk'
import { fixerBeforeShell, fixerBeforeWrite } from './pr-autofix'
import { installBeforeShell } from './agent-folders'
import { mainEditNote } from './main-edits'
import { gate, heavyBeforeTool } from './governor'
import { app, BrowserWindow, Notification, ipcMain } from 'electron'
import { createServer, IncomingMessage, ServerResponse } from 'http'
import { EventEmitter } from 'events'
import { randomBytes, randomUUID } from 'crypto'
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync, chmodSync } from 'fs'
import { join, dirname } from 'path'
import { homedir } from 'os'
import { broadcastToWindows, readJsonBody } from './util'
import {
  getChat,
  getDb,
  kvGet,
  kvSet,
  getWorkspaceName,
  getChatTitleBySession,
  getChatIdBySession,
  getChatProvider,
  inActiveSpace,
  recordEvent,
  tailChatEvents
} from './store'
import { doneLine } from '../shared/done-line'
import type { ShortUse } from '../shared/keys'
import { describeApproval } from '../shared/approval-words'
import { copyBeforeWrite } from './copy-on-write'
import {
  answerBody,
  compactHookSettings,
  createFinishChecker,
  ensureFinishHook,
  findCheckScript,
  readTail,
  runCheck,
  type FinishChecker
} from './finish-check'
import { judgedFile } from './judged-tests'
import { judgedEditRefusal } from '../shared/judged-tests'
import { ASK_TIMEOUT_MS } from './browser-ask'
import { simulatorBeforeShell } from './sim-guard'
import { aboutToStart } from './sim-gate'
import { simulatorsBootedBy } from '../shared/agent-leftovers'
import { computerBeforeShell, computerBeforeWrite } from './computer-guard'
import { screenBeforeShell } from './screen-guard'
import { dataCopyText, liveDataBeforeShell } from './live-data'
import { userAppBeforeTool } from './user-app-guard'
import { shipBeforeAgent } from './ship-guard'
import { invoicesBeforeTool } from './invoices-guard'
import { DEFAULT_PROVIDER, PROVIDER_LABEL } from '../shared/agent-provider'
import { backgroundCapVerdict } from '../shared/bg-tasks'
import { paneLog, allowUserFocus } from './browser'
import {
  classifyTool,
  gateDecision,
  markTainted,
  promptSubmitted,
  trustTurn,
  toolPreview,
  cardText
} from './guardrail'
import { WATCH_CARD_LINE, WATCH_DENY_REASON, isWatchTurn, watchActOf, watchToolAct, watchWhy } from './watch-turn'
import {
  agyDecision,
  agyToolCall,
  agyVerdict,
  noteHookCall,
  toAgyMode,
  PLAN_DENY_REASON,
  USER_DENY_REASON
} from './antigravity/approvals'

/**
 * Receives Claude Code hook events and turns them into workspace status.
 *
 * How it works:
 *  - Superagent spawns `claude` with COVE_HOOK_URL + COVE_WORKSPACE_ID in the env.
 *  - A tiny shell hook (installed once, with consent, into ~/.claude/settings.json)
 *    POSTs the hook JSON to COVE_HOOK_URL/<Event>. It no-ops when the env var is
 *    absent, so non-Superagent claude sessions are unaffected.
 *  - We map events → status and push to the renderer; Notification events also
 *    raise a native notification when the window is unfocused.
 */

export type WorkspaceStatus = 'idle' | 'working' | 'needs-you'

// What deserves a banner. The renderer owns the persisted setting and pushes it
// here on startup and on change — banners pop over whatever the user is doing,
// so "the agent is done" must be optional; "needs you" defaults on but can go too.
export const notifyPrefs = { done: true, needsYou: true }

const EVENT_STATUS: Record<string, WorkspaceStatus> = {
  UserPromptSubmit: 'working',
  Notification: 'needs-you',
  Stop: 'idle',
  TurnFailed: 'idle', // provider failure: no success notification and no invented person ask
  SessionStart: 'idle',
  SubagentStop: 'working'
}

let hookPort = 0
let hookSecret = ''

/**
 * Hook traffic for the rest of main (the companion, first of all):
 *  'event'         { workspaceId, event, status?, sessionId }
 *  'approval'      { requestId, workspaceId, sessionId, toolName, preview, expiresAt }
 *  'approval-end'  { requestId, outcome, by }
 */
export const hookBus = new EventEmitter()
hookBus.setMaxListeners(50)

// --- Prompt-injection gate: held approvals -------------------------------
// When a tainted turn tries to run a machine-acting tool, the PreToolUse hook
// blocks on the app while a human decides. One entry per outstanding prompt.
export interface ShownCard {
  requestId: string
  workspaceId: string
  /** The chat it shows in. */
  sessionId: string
  toolName: string
  preview: string
  kind: ApprovalKind
  card?: ApprovalCard
  /** Why the guard card asks, when it is not that the turn read web content; then it asks each time. */
  why?: string
  /** A saved login's card: why it has no "Always for this project". */
  noAlways?: string
  expiresAt: number
}
interface PendingGate {
  sessionId: string
  resolve: (approved: boolean) => void
  /** Taken away: nobody answered, and it does not come back. */
  close: () => void
  /** A saved login's ask: its second yes ("Always for this project") is not "trust this turn". */
  login?: (rest: boolean) => void
  timer: ReturnType<typeof setTimeout>
  /** A yes has to be given at the Mac itself; a no can come from anywhere. */
  macOnly: boolean
  workspaceId: string
  toolName: string
  preview: string
  /** Claude Code's own permission prompt (decidePermission): the only kind Auto-allow answers. */
  cli: boolean
  kind: ApprovalKind
  expiresAt: number
  /** Asked each time: no "for this turn". */
  eachTime?: boolean
  /** What the window was sent, whole: a window loaded anew asks for it (`openCards`). */
  shown: ShownCard
  /** A yes is for this one thing, never for the turn (ApprovalCard.once). */
  once?: true
  /** The card offers "Allow for 1 hour". */
  hour?: () => boolean
  /** That was the yes (`resolveKeyHour`), or a yes for code that is no longer there: it allowed nothing. */
  forHour?: 'hour' | 'hour-changed'
  /** What "Always allow" on the card does, at the press (`CardLife.onAlways`). */
  always?: () => 'always' | 'once' | 'changed'
  /** Is what the card showed still there? Asked at an "Allow once" (`CardLife.onOnce`). */
  still?: () => boolean
}
const pendingGates = new Map<string, PendingGate>()

/**
 * Requests that only the Mac may say yes to. Letting an agent work the mouse
 * and keyboard is agreed to by someone who can see the screen and reach ⌥Esc,
 * not from a phone in another room.
 */
const MAC_ONLY_TOOLS = new Set([
  'mcp__cove-browser__computer_use',
  // Filling a saved password: said yes to at the Mac, or on the phone after its Face ID.
  'mcp__cove-browser__sign_in',
  'mcp__cove-browser__run_with_key'
])

/** Told whenever a paired phone (after its Face ID) lets an agent use this Mac. */
let phoneAllowedMac: () => void = () => {}
export function onPhoneAllowedMac(fn: () => void): void {
  phoneAllowedMac = fn
}

/**
 * Every request that waits now, exactly as the window was sent it (its id, its whole text, its time): for a
 * window that was loaded anew. To look at only: an answer still goes through its own way in, which checks it.
 */
export function openCards(now = Date.now()): ShownCard[] {
  return [...pendingGates.values()].filter((g) => g.expiresAt > now).map((g) => g.shown)
}

/** Any approval of this chat's agent still waits for an answer (the sleeper never stops one then). */
export function hasPendingGate(chatId: string): boolean {
  for (const g of pendingGates.values())
    if (g.sessionId === chatId || getChatIdBySession(g.sessionId) === chatId) return true
  return false
}

/** The person stopped this chat's agent: what it asked goes unanswered, and a later Allow finds nothing. */
export function closeGates(chatId: string): void {
  for (const g of [...pendingGates.values()])
    if (g.sessionId === chatId || getChatIdBySession(g.sessionId) === chatId) g.close()
}
/** The tools of the cards that wait for a yes in this chat. */
export const gateTools = (chatId: string): string[] =>
  [...pendingGates.values()].filter((g) => g.sessionId === chatId || getChatIdBySession(g.sessionId) === chatId).map((g) => g.toolName)

/**
 * Auto-allow (shared/auto-allow.ts): handed in by conductor-tools (an import would be a cycle).
 * Answers true when this agent's Conductor has the switch on and the request is not a hard floor;
 * it also posts the quiet "Auto-allowed: …" line.
 */
type AutoAllowProbe = (q: {
  workspaceId: string
  sessionId: string
  toolName: string
  preview: string
  macOnly: boolean
  login: boolean
}) => boolean
let autoAllowProbe: AutoAllowProbe = () => false
export function setAutoAllowProbe(fn: AutoAllowProbe): void {
  autoAllowProbe = fn
}

/** Is Auto-allow on for this agent's Conductor? (Handed in by conductor-tools, like the probe above.) */
let autoAllowOnFor: (sessionId: string) => boolean = () => false
export function setAutoAllowOnProbe(fn: (sessionId: string) => boolean): void {
  autoAllowOnFor = fn
}

/** The switch was just turned on: answer Allow to every open prompt it covers. How many it answered. */
export function autoAllowOpenGates(): number {
  let n = 0
  for (const [id, g] of [...pendingGates]) {
    if (!g.cli) continue
    const q = {
      workspaceId: g.workspaceId,
      sessionId: g.sessionId,
      toolName: g.toolName,
      preview: g.preview,
      macOnly: g.macOnly,
      login: !!g.login
    }
    if (autoAllowProbe(q) && resolveGate(id, true, false, 'desktop', false, true)) n++
  }
  return n
}

export function gateIsMacOnly(requestId: string): boolean {
  return pendingGates.get(requestId)?.macOnly ?? false
}

/**
 * The person's answer to a key's card in the app's own window (keys:use-answer): in the agent's chat, on
 * its Conductor card or in Main's strip. `shown` is the text that copy of the card drew: a yes counts
 * only for exactly what waits here under this id, once, and not after its time. 'gone': there is nothing
 * left to answer; 'no': it still waits.
 */
export function answerKeyUse(
  requestId: string,
  shown: string,
  approve: boolean,
  always: boolean
): 'ok' | 'gone' | 'no' {
  const p = pendingGates.get(requestId)
  if (!p) return 'gone'
  if (!isKeyUse(p.toolName) || p.preview !== shown) return 'no'
  return resolveGate(requestId, approve, approve && always, 'desktop') ? 'ok' : 'no'
}
/**
 * An answer from the dot's window (dot:answer), which shows neither the agent's quote nor the warning of a
 * key's card and says not what it showed: a No counts, a Yes to the use of a key does not (Open instead).
 */
export function answerFromDot(requestId: string, approve: boolean): boolean {
  const gate = pendingGates.get(requestId)
  if (approve && (gate?.login || isKeyUse(gate?.toolName ?? ''))) return false
  return resolveGate(requestId, approve, false, 'desktop')
}
const isKeyUse = (toolName: string): boolean => /__run_with_key$/.test(toolName)

/** Use of a key or a saved login: answered at the Mac, or by a phone through resolveSecureGate only. */
export function gateIsLogin(requestId: string): boolean {
  return !!pendingGates.get(requestId)?.login
}
// If nobody answers, deny — an unattended machine should not run a command that
// a web page may have planted. Bounded so the agent never hangs indefinitely.
const GATE_TIMEOUT_MS = 120_000

/** Whether a phone is paired (handed in by the companion): a card a person can reach from there waits longer. */
let phonePaired: () => boolean = () => false
export function setPhonePairedProbe(fn: () => boolean): void {
  phonePaired = fn
}

/** `handoff`: the agent is stuck on something only a person can do (a captcha,
 *  a login, a two-factor code) and waits for them to do it and say Done.
 *  `browser`: the agent asks to move this conversation to the user's own
 *  browser (browser_use, browser-ask.ts); no is "Stay here". */
export type ApprovalKind = 'guardrail' | 'permission' | 'handoff' | 'browser' | 'login'

/** What a card says beside the preview (a key's use, keys.ts). */
export interface ApprovalCard {
  note: string
  /** What the agent says it is for: its claim, shown as a quote of it. */
  says: string
  /** "Always allow" is offered, on the Mac only, and what it covers. */
  always?: string
  /** Why it is not. */
  noAlways?: string
  /** "Allow for 1 hour" is offered, on the Mac only, and what it covers (key-hour.ts). */
  hour?: string
  /** The same in a few lines (shared/keys.ts `shortUse`); the preview and the note stay the whole of it. */
  short?: ShortUse
  /**
   * Superagent's own app asks, by this name, after the person's press (Inbox): all of the text is open from the
   * start, and there is no "for this turn", which a yes to one thing of a chat's agent would otherwise give.
   */
  once?: string
}

/** How long a card waits when it is not what its kind says, and whether it outlives its call (secure-ask.ts). */
export interface CardLife {
  waitMs?: number
  /** It stays up after the agent's call and turn, and can be put up once more when nobody answered. */
  outlives?: boolean
  /** Its id, the moment it is up. */
  onOpen?: (requestId: string) => void
  /** The guard card's own reason, when it is not that the turn read web content. Never for the whole turn. */
  why?: string
  /** "Allow for 1 hour" was pressed (`resolveKeyHour`): gives the hour now, or false when what the card showed changed. */
  onHour?: () => boolean
  /**
   * "Always allow" was pressed on a key's card: keeps it now and says what came of it. 'once': it could not be
   * written, so the yes is for this once; 'changed': what the card showed is not there any more, nothing is allowed.
   */
  onAlways?: () => 'always' | 'once' | 'changed'
  /** "Allow once" was pressed on a key's card, here or on a phone: false when what it showed is not there any more. */
  onOnce?: () => boolean
}

/**
 * May this command have a kept key (keys.ts)? The login card's rules: answered at the Mac or by a
 * phone's signed answer (resolveSecureGate), never by Auto-allow; yes or no, for this once.
 * `signal` takes the card away.
 */
export function requestKeyUseApproval(
  workspaceId: string,
  sessionId: string,
  preview: string,
  card: ApprovalCard,
  signal: AbortSignal,
  life?: CardLife
): Promise<'once' | 'hour' | 'changed' | 'always' | 'deny' | 'expired'> {
  let rest = false
  let press: 'hour' | 'changed' | undefined
  return requestApprovalOutcome(
    workspaceId,
    sessionId,
    'mcp__cove-browser__run_with_key',
    preview,
    'login',
    (r) => {
      rest = r
    },
    false,
    signal,
    card,
    {
      ...life,
      onHour: () => {
        const given = life?.onHour?.() ?? false
        press = given ? 'hour' : 'changed'
        return given
      },
      ...(card.always && life?.onAlways
        ? {
            onAlways: () => {
              const r = life.onAlways!()
              if (r === 'changed') press = r
              return r
            }
          }
        : {}),
      onOnce: () => {
        const still = life?.onOnce?.() ?? true
        if (!still) press = 'changed'
        return still
      }
    }
  ).then((o) => {
    if (press) return press
    if (o !== 'yes') return o === 'no' ? 'deny' : 'expired'
    return rest && card.always ? 'always' : 'once'
  })
}

/**
 * `login`: may the agent sign in with a saved login (logins.ts). Three answers:
 * Allow once, Always for this project (the gate's second yes), Deny.
 */
export function requestLoginApproval(
  workspaceId: string,
  sessionId: string,
  preview: string,
  signal?: AbortSignal,
  life?: CardLife,
  /** Why "Always" is not offered; then a yes is for once, whatever the window answers. */
  noAlways?: string
): Promise<'once' | 'always' | 'deny' | 'expired'> {
  let rest = false
  return requestApprovalOutcome(
    workspaceId,
    sessionId,
    'mcp__cove-browser__sign_in',
    preview,
    'login',
    (r) => {
      rest = r
    },
    false,
    signal,
    undefined,
    life,
    noAlways
  ).then((o) => (o === 'expired' ? 'expired' : o === 'no' ? 'deny' : rest && !noAlways ? 'always' : 'once'))
}

// A real permission prompt can wait as long as a person might be away from
// both screens; the injection gate self-denies sooner (an unattended machine
// should not run a planted command).
const PERMISSION_TIMEOUT_MS = 580_000
/**
 * With a phone paired, both wait this long: up to 191 of 392 requests in two weeks ran out before anyone
 * could reach them (2026-12-27). NEVER longer than the hook that asks: a hook that gives up says
 * nothing, and nothing reads as "allowed". So it says how long it waits (HOOK_WAIT_S, its own
 * argument, sent as x-cove-wait), and a caller that does not say gets the old time.
 */
const PHONE_WAIT_MS = 29 * 60_000
export const HOOK_WAIT_S = 1790
const HOOK_MARGIN_MS = 50_000

/** Pure: how long a hook's question waits. `saysS`: what the hook said it can wait, if it did. */
export function hookWait(saysS: unknown, paired: boolean): CardLife | undefined {
  const s = typeof saysS === 'string' && /^\d{1,5}$/.test(saysS) ? Number(saysS) : 0
  const room = s * 1000 - HOOK_MARGIN_MS
  return paired && room > PERMISSION_TIMEOUT_MS ? { waitMs: Math.min(PHONE_WAIT_MS, room) } : undefined
}

export function requestApproval(
  workspaceId: string,
  sessionId: string,
  toolName: string,
  preview: string,
  kind: ApprovalKind = 'guardrail',
  onLoginRest?: (rest: boolean) => void,
  cli = false,
  life?: CardLife
): Promise<boolean> {
  return requestApprovalOutcome(
    workspaceId,
    sessionId,
    toolName,
    preview,
    kind,
    onLoginRest,
    cli,
    undefined,
    undefined,
    life
  ).then((o) => o === 'yes')
}

/**
 * A question of one of our own tools, asked so that it outlives the call (secure-ask.ts, handed in by
 * mcp.ts for the call that is running): null when this one does not.
 */
export type AskOutliving = (q: {
  workspaceId: string
  sessionId: string
  toolName: string
  preview: string
  open: (signal: AbortSignal, life: CardLife) => Promise<'yes' | 'no' | 'expired'>
}) => Promise<'yes' | 'no' | 'expired'> | null
let askOutliving: AskOutliving = () => null
export function setAskOutliving(fn: AskOutliving): void {
  askOutliving = fn
}

/**
 * How long a card raised INSIDE one of our own tool calls may wait. Claude Code aborts a tool call
 * that sends nothing for 300 s ("sent no response or progress for 300s"), and sends no progress
 * token to keep it alive: a 580 s wait there was a silent hang that ended in a timeout the agent
 * could only guess at (2026-12-19, app_new_chat from a Conductor). The card goes before that, and
 * the tool says nobody answered (`requestApprovalOutcome` 'expired').
 */
export const TOOL_WAIT_MS = 240_000

/** Whether a card is raised from inside one of Superagent's own MCP tool calls. */
export function insideToolCall(toolName: string, kind: ApprovalKind, cli: boolean): boolean {
  if (cli) return false // Claude Code's own permission prompt: the hook waits, not a tool call
  if (kind === 'handoff' || kind === 'login') return true
  return kind === 'permission' && toolName.startsWith('mcp__cove-browser__')
}

/** The card's answer: yes, no, or nobody answered in time ('expired'). */
export function requestApprovalOutcome(
  workspaceId: string,
  sessionId: string,
  toolName: string,
  preview: string,
  kind: ApprovalKind = 'guardrail',
  onLoginRest?: (rest: boolean) => void,
  cli = false,
  signal?: AbortSignal,
  card?: ApprovalCard,
  life?: CardLife,
  noAlways?: string
): Promise<'yes' | 'no' | 'expired'> {
  if (signal?.aborted) return Promise.resolve('expired')
  // Whoever asks (Codex, Antigravity, a tool of ours): nothing hidden or turned round on the card.
  preview = cardText(toolName, preview)
  // Mail, deleting a chat and the like: Claude Code ends a silent call after five minutes, so with a
  // phone paired the card stays longer than the call does. Computer use asks step by step, in the call.
  if (
    kind === 'permission' &&
    !cli &&
    !life &&
    phonePaired() &&
    insideToolCall(toolName, kind, cli) &&
    !MAC_ONLY_TOOLS.has(toolName)
  ) {
    const later = askOutliving({
      workspaceId,
      sessionId,
      toolName,
      preview,
      open: (s, l) =>
        requestApprovalOutcome(workspaceId, sessionId, toolName, preview, kind, onLoginRest, cli, s, card, l)
    })
    if (later) return later
  }
  // Claude Code's own permission prompt (the hook or the permission_prompt tool) and its Conductor
  // has Auto-allow on: yes at once, no card, one quiet line in Main's chat (shared/auto-allow.ts).
  if (
    cli &&
    kind === 'permission' &&
    autoAllowProbe({
      workspaceId,
      sessionId,
      toolName,
      preview,
      macOnly: MAC_ONLY_TOOLS.has(toolName),
      login: false
    })
  )
    return Promise.resolve('yes')
  // A card is about to be shown: keep one line of why, so "it still asks me" can be counted
  // (agents.log, event approval-card; the Auto-allow gaps log their own, auto-allow-held).
  if (kind === 'guardrail' || kind === 'permission')
    void import('./agent-log')
      .then(({ agentLog }) =>
        agentLog(
          'approval-card',
          // Whole: agentLog cuts it, and knows an incognito chat's session only by all of it.
          getChatIdBySession(sessionId) ?? sessionId,
          `${kind === 'guardrail' ? 'injection-check' : cli ? 'cli-permission' : 'permission'} tool=${toolName}`
        )
      )
      .catch(() => undefined)
  return new Promise<'yes' | 'no' | 'expired'>((settle) => {
    const close = (): void => expire(true)
    const finish = (outcome: 'yes' | 'no' | 'expired'): void => {
      signal?.removeEventListener('abort', close)
      settle(outcome)
    }
    const resolve = (yes: boolean): void => finish(yes ? 'yes' : 'no')
    // Render under the chat id; keep the provider session id for per-turn trust.
    const displaySessionId = getChatIdBySession(sessionId) ?? sessionId
    // Never used again: a phone's late answer, or one meant for another of its Macs, finds nothing.
    const requestId = `gate-${randomUUID()}`
    // A person asked to act (answer a prompt, solve a check) gets the long wait.
    // Moving to the user's browser is a convenience: unanswered, it stays put.
    // A hook's card waits longer only when the hook said it can (`life`): Antigravity's and the Windows
    // one say nothing. The browser one is inside our own tool call, whose length we know.
    const base =
      kind === 'guardrail'
        ? GATE_TIMEOUT_MS
        : kind === 'browser'
          ? phonePaired()
            ? TOOL_WAIT_MS
            : ASK_TIMEOUT_MS
          : PERMISSION_TIMEOUT_MS
    const timeoutMs =
      life?.waitMs ?? (insideToolCall(toolName, kind, cli) ? Math.min(base, TOOL_WAIT_MS) : base)
    const expiresAt = Date.now() + timeoutMs
    const expire = (gone = false): void => {
      if (!pendingGates.delete(requestId)) return
      clearTimeout(timer)
      broadcastToWindows('guardrail:resolved', { requestId })
      hookBus.emit('approval-end', {
        requestId,
        outcome: 'expired',
        by: 'desktop',
        // Its time ran out, and it was not taken away: the phone may put it up again.
        ...(life?.outlives && !gone && !signal?.aborted ? { again: true } : {})
      })
      finish('expired')
    }
    const timer = setTimeout(() => expire(), timeoutMs)
    const macOnly = MAC_ONLY_TOOLS.has(toolName)
    const shown: ShownCard = {
      requestId,
      workspaceId,
      sessionId: displaySessionId,
      toolName,
      preview,
      kind,
      ...(card ? { card } : {}),
      ...(life?.why ? { why: life.why } : {}),
      ...(noAlways ? { noAlways } : {}),
      expiresAt
    }
    pendingGates.set(requestId, {
      shown,
      sessionId,
      resolve,
      close,
      timer,
      macOnly,
      workspaceId,
      toolName,
      preview,
      cli: cli && kind === 'permission',
      kind,
      expiresAt,
      ...(life?.why ? { eachTime: true } : {}),
      ...(card?.once ? { once: true as const } : {}),
      ...(card?.hour && life?.onHour ? { hour: life.onHour } : {}),
      ...(life?.onAlways ? { always: life.onAlways } : {}),
      ...(life?.onOnce ? { still: life.onOnce } : {}),
      ...(kind === 'login' ? { login: onLoginRest ?? (() => {}) } : {})
    })
    signal?.addEventListener('abort', close, { once: true })
    life?.onOpen?.(requestId)
    broadcastToWindows('guardrail:ask', shown)
    hookBus.emit('approval', {
      requestId,
      workspaceId,
      sessionId: displaySessionId,
      toolName,
      preview,
      kind,
      // The phone shows it, and can say no, but the yes is the Mac's to give.
      ...(macOnly ? { macOnly: true } : {}),
      // A phone knows a card's extra words only for a key or a login.
      ...(card && !card.once ? { card } : {}),
      ...(life?.outlives ? { outlives: true } : {}),
      ...(life?.why ? { why: life.why } : {}),
      expiresAt
    })
  })
}

/**
 * The PermissionRequest verdict for chats in "Ask" mode. Unlike the gate, a
 * denial here is the user's plain answer, so the message stays neutral.
 */
async function decidePermission(
  workspaceId: string,
  body: Record<string, unknown>,
  life?: CardLife
): Promise<string> {
  const sessionId = typeof body.session_id === 'string' ? body.session_id : ''
  const toolName = typeof body.tool_name === 'string' ? body.tool_name : ''
  if (!sessionId || !toolName) return ''
  const upload =
    toolName === UPLOAD_TOOL
      ? await uploadCard(workspaceId, getChatIdBySession(sessionId), body.tool_input)
      : null
  const preview = upload?.preview ?? toolPreview(toolName, body.tool_input)
  // The agent's Conductor has Auto-allow on: yes at once, no strip, one quiet line in Main's chat.
  if (
    autoAllowProbe({
      workspaceId,
      sessionId,
      toolName,
      preview,
      macOnly: MAC_ONLY_TOOLS.has(toolName),
      login: false
    })
  ) {
    upload?.allowed()
    return JSON.stringify({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } }
    })
  }
  // A heavy command took its build slot in PreToolUse; nobody else should wait while the person
  // decides. Given back now, taken again (in turn) only if they say yes.
  const chatId = toolName === 'Bash' ? getChatIdBySession(sessionId) : null
  const paused = chatId ? gate.pauseChat(chatId) : []
  const approved = await requestApproval(
    workspaceId,
    sessionId,
    toolName,
    preview,
    'permission',
    undefined,
    true,
    life
  )
  if (approved) upload?.allowed()
  if (approved) for (const j of paused) await gate.acquire(j).catch(() => undefined)
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PermissionRequest',
      decision: approved
        ? { behavior: 'allow' }
        : { behavior: 'deny', message: 'The user declined this action in Superagent.' }
    }
  })
}

/**
 * Answer a held approval — from the window or from a paired phone. First
 * answer wins; a late one reports false so the caller can say "already
 * decided". `trustRest` waves through the rest of this (tainted) turn.
 */
export function resolveGate(
  requestId: string,
  approve: boolean,
  trustRest: boolean,
  by: 'desktop' | 'ios',
  /** The phone checked its owner (Face ID or passcode) for this very request. */
  phoneVerified = false,
  /** Auto-allow answered it, not the person. */
  auto = false
): boolean {
  const p = pendingGates.get(requestId)
  if (!p) return false
  // Left waiting: it can still be answered at the Mac. A paired phone may say yes
  // too, but only after its own Face ID, and never to trust the rest of the turn.
  if (p.macOnly && approve && by !== 'desktop' && !phoneVerified) return false
  // A key or a saved login: a phone's word is not enough, only its signature (resolveSecureGate).
  if (p.login && by !== 'desktop') return false
  // "For this turn" is the injection check's answer; from a phone it covers nothing else.
  if (by !== 'desktop' && (p.macOnly || p.kind !== 'guardrail')) trustRest = false
  if (p.eachTime || p.once) trustRest = false
  // Its time is up, though a sleeping Mac's timer has not fired yet: no.
  if (approve && Date.now() >= p.expiresAt) return false
  pendingGates.delete(requestId)
  clearTimeout(p.timer)
  // "Always allow" for a key: kept before anybody is told, so that what they are told is what happened.
  const always = approve && trustRest ? p.always?.() : undefined
  if (always === 'once') trustRest = false
  const lost = approve && !always && !p.forHour && p.still?.() === false
  if (always === 'changed' || lost) approve = false
  if (p.login) p.login(!!approve && trustRest)
  else if (approve && trustRest) trustTurn(p.sessionId)
  p.resolve(!!approve)
  // Whoever didn't answer sees it settle.
  // A yes for code that changed is neither a yes nor a no of the person's.
  const changed = lost
    ? 'once-changed'
    : always === 'changed'
      ? 'always-changed'
      : p.forHour === 'hour-changed'
        ? p.forHour
        : undefined
  const outcome = changed ? 'expired' : approve ? 'approved' : 'denied'
  const kept = p.forHour ? p.forHour : trustRest ? (p.login ? 'always' : 'turn') : undefined
  const how = auto ? 'auto' : approve ? kept : changed
  broadcastToWindows('guardrail:resolved', { requestId, outcome, by, how })
  hookBus.emit('approval-end', { requestId, outcome, by, ...(how ? { how } : {}) })
  if (p.macOnly && approve && by !== 'desktop') phoneAllowedMac()
  return true
}

/**
 * "Allow for 1 hour", pressed on a key's card in the app's own window (keys.ts `keys:allow-hour`, which checks
 * that): an answer of its own, so no other yes can become one. `shown`: the text that card drew. Only where
 * the card offered it, for what waits here now. The same words back as from `answerKeyUse`: 'ok' is answered,
 * also when the code had changed and it allowed nothing (`how: 'hour-changed'` says so).
 */
export function resolveKeyHour(requestId: string, shown: string): 'ok' | 'gone' | 'no' {
  const p = pendingGates.get(requestId)
  if (!p) return 'gone'
  if (!p.hour || !p.login || p.preview !== shown || Date.now() >= p.expiresAt) return 'no'
  p.forHour = p.hour() ? 'hour' : 'hour-changed'
  return resolveGate(requestId, p.forHour === 'hour', false, 'desktop') ? 'ok' : 'no'
}

/**
 * A phone's answer to a key's or a login's card. Called by companion/secure-approvals.ts alone, after
 * it checked the phone's signature over this request and over what its card showed. `preview` is what
 * was signed: it has to be what is waiting here. For this once, never "always"; not after its time,
 * also when a sleeping Mac's timer has not fired yet. 'changed': answered, but what the card showed is not there
 * any more, so nothing was allowed.
 */
export function resolveSecureGate(requestId: string, preview: string, approve: boolean): boolean | 'changed' {
  const p = pendingGates.get(requestId)
  if (!p?.login || p.preview !== preview || Date.now() >= p.expiresAt) return false
  pendingGates.delete(requestId)
  clearTimeout(p.timer)
  const lost = approve && p.still?.() === false
  p.login(false)
  p.resolve(approve && !lost)
  const outcome = lost ? 'expired' : approve ? 'approved' : 'denied'
  const how = lost ? { how: 'once-changed' } : {}
  broadcastToWindows('guardrail:resolved', { requestId, outcome, by: 'ios', ...how })
  hookBus.emit('approval-end', { requestId, outcome, by: 'ios', ...how })
  return lost ? 'changed' : true
}

/**
 * How many Bash/Monitor background tasks a chat has running, as its window
 * last reconciled them (bg:sync). Set by files.ts at startup rather than
 * imported, so this file does not pull in the window layer.
 */
let backgroundCount: (chatId: string) => number = () => 0
export function setBackgroundCountProbe(fn: (chatId: string) => number): void {
  backgroundCount = fn
}

/**
 * Refuses a NEW background Bash or Monitor while the chat already has the
 * most it may (MAX_BACKGROUND_TASKS). Claude only: Codex and Antigravity have
 * no such hook for this and get the prompt rule alone.
 */
export function backgroundCapBeforeTool(
  toolName: string,
  input: unknown,
  chatId: string | null | undefined
): string | null {
  if (!chatId) return null
  return backgroundCapVerdict(toolName, input, backgroundCount(chatId))
}

const DENY_JSON = (reason: string): string =>
  JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason: reason
    }
  })

/**
 * The PreToolUse verdict. Returns '' to allow (the common path), or a deny JSON
 * to block. Fail-open: anything we can't reason about is allowed, so the gate can
 * never wedge the agent.
 */
async function decidePreTool(
  workspaceId: string,
  body: Record<string, unknown>,
  gone: () => boolean = () => false,
  life?: CardLife
): Promise<string> {
  const verdict = await judgePreTool(workspaceId, body, life)
  // Allowed, and heavy (a build, a test suite, an install…): it waits for a shared slot first, so
  // eight agents do not build at once (governor.ts). Ordinary commands never wait.
  if (verdict === '' && body.tool_name === 'Bash') {
    const sessionId = typeof body.session_id === 'string' ? body.session_id : ''
    // `simctl boot <UDID>` from the agent's shell: the device is this agent's from now on, so Superagent
    // shuts it down when the agent is done (agent-reclaim.ts). A free device only; never one held by another.
    const cmd = (body.tool_input as { command?: unknown } | undefined)?.command
    const bootChat = sessionId ? getChatIdBySession(sessionId) : null
    if (bootChat && typeof cmd === 'string' && cmd.includes('simctl'))
      void import('./agent-reclaim').then((m) => m.claimBootedBy(bootChat, cmd)).catch(() => undefined)
    await heavyBeforeTool(
      'Bash',
      body.tool_input,
      sessionId ? getChatIdBySession(sessionId) : null,
      body.tool_use_id,
      gone
    ).catch(() => undefined)
    // Last, so nothing is moved out of that device between this yes and the start (sim-gate.ts).
    if (typeof cmd === 'string' && cmd.includes('simctl')) await aboutToStart(simulatorsBootedBy(cmd))
  }
  return verdict
}

/** Commands (tool_use_id) that needed a person's yes and have not got one. */
const heldByHook = new Set<string>()

async function judgePreTool(
  workspaceId: string,
  body: Record<string, unknown>,
  life?: CardLife
): Promise<string> {
  const sessionId = typeof body.session_id === 'string' ? body.session_id : ''
  const toolName = typeof body.tool_name === 'string' ? body.tool_name : ''
  if (!sessionId || !toolName) return ''
  const useId = typeof body.tool_use_id === 'string' ? body.tool_use_id : ''
  const askHeld = async (what: string, why?: string, as?: string): Promise<boolean> => {
    if (useId) heldByHook.add(useId)
    const yes = await requestApproval(
      workspaceId,
      sessionId,
      as ?? toolName,
      what,
      // Words of its own, and no "for this turn".
      as ? 'permission' : 'guardrail',
      undefined,
      false,
      why ? { ...life, why } : life
    )
    // A no stays on the list a while: the hook may be about to ask what became of it.
    if (yes) heldByHook.delete(useId)
    else setTimeout(() => heldByHook.delete(useId), 60 * 60_000).unref?.()
    return yes
  }

  // A chat in a folder of repos has a worktree only of the repos it has
  // changed. This is the moment one is about to be: cut it first, and have the
  // agent do the same thing again in its own copy (copy-on-write.ts).
  // Never the live stores from an agent's shell: it gets a copy instead (live-data.ts).
  const live = liveDataBeforeShell(toolName, body.tool_input)
  if (live) return DENY_JSON(live)
  const chatId = getChatIdBySession(sessionId)
  // What the person keeps in their apps is not read off the disk (shared/user-app-guard.ts).
  const kept = userAppBeforeTool(toolName, body.tool_input, chatId, body.cwd)
  if (kept) return DENY_JSON(kept)
  // Ship check looks and tries: no push, no release, no edit of the project (shared/ship-check.ts).
  const checking = shipBeforeAgent(chatId, toolName, body.tool_input, typeof body.cwd === 'string' ? body.cwd : undefined)
  if (checking && 'no' in checking) return DENY_JSON(checking.no)
  const bills = invoicesBeforeTool(chatId, toolName, body.tool_input)
  if (bills) return DENY_JSON(bills)
  // A test this agent is judged by is never edited by it (shared/judged-tests.ts).
  const judged = chatId ? judgedEditBefore(chatId, toolName, body.tool_input) : null
  if (judged) return DENY_JSON(judgedEditRefusal(judged))
  const held = await copyBeforeWrite(
    toolName,
    body.tool_input,
    (chatId ? getChat(chatId)?.cwd : undefined) ?? undefined,
    typeof body.cwd === 'string' ? body.cwd : undefined,
    chatId
  ).catch(() => null)
  if (held) return DENY_JSON(held)
  // An install in an agent's copy: share the main checkout's node_modules instead of a 1 GB install
  // per agent (agent-folders.ts).
  if (toolName === 'Bash') {
    const cmd = (body.tool_input as { command?: unknown } | undefined)?.command
    const installCwd =
      typeof body.cwd === 'string' ? body.cwd : chatId ? getChat(chatId)?.cwd : undefined
    const shared =
      typeof cmd === 'string'
        ? await installBeforeShell(cmd, installCwd ?? undefined).catch(() => null)
        : null
    if (shared) return DENY_JSON(shared)
  }
  // A PR auto-fix agent stays on its PR branch: no merge, no force push, no push elsewhere (pr-autofix.ts).
  const fixing =
    fixerBeforeShell(toolName, body.tool_input, chatId) ??
    fixerBeforeWrite(toolName, body.tool_input, chatId)
  if (fixing) return DENY_JSON(fixing)
  // A watcher too many: the agent is told to stop one first.
  const crowded = backgroundCapBeforeTool(toolName, body.tool_input, chatId)
  if (crowded) return DENY_JSON(crowded)
  // Its shell stays off another conversation's simulator (sim-guard.ts).
  const sim = await simulatorBeforeShell(toolName, body.tool_input, chatId)
  if (sim) return DENY_JSON(sim)
  // Nor is it a second way to the mouse, the keyboard or the screen (computer-guard.ts).
  const hands = computerBeforeShell(toolName, body.tool_input)
  if (hands) return DENY_JSON(hands)
  // The person is using this screen: the headless way instead (screen-guard.ts).
  const front = screenBeforeShell(toolName, body.tool_input)
  if (front) return DENY_JSON(front)
  // A script that would do the same, about to be written: the user decides.
  const script = computerBeforeWrite(toolName, body.tool_input)
  if (script && !(await askHeld(script)))
    return DENY_JSON(
      'Blocked by Superagent: the user did not allow writing code that works the mouse, the keyboard or the screen outside the computer_* tools. Do not write it another way; say what you wanted to do.'
    )

  // An Apple Watch message started this turn: a release, deploy, merge, push to a main branch or
  // deletion is asked about, once, whatever the turn read (watch-turn.ts).
  const act = watchAct(chatId, toolName, body.tool_input, body.cwd)
  const line = act ? WATCH_CARD_LINE : ''
  // Not on Ship check's short list, and nothing that is always refused: the person says, each time.
  if (checking?.as) return (await askHeld(checking.ask, undefined, checking.as)) ? '' : DENY_JSON(SHIP_DENY_REASON)
  if (checking) return (await askHeld(line + toolPreview(toolName, body.tool_input) + (checking.note ? `\n# ${checking.note}` : ''), act ? watchWhy(act) : undefined)) ? '' : DENY_JSON(SHIP_DENY_REASON)
  if (act) {
    const yes = await askHeld(WATCH_CARD_LINE + toolPreview(toolName, body.tool_input), watchWhy(act))
    return yes ? '' : DENY_JSON(WATCH_DENY_REASON)
  }

  const cls = classifyTool(toolName)
  if (cls === 'taint') {
    markTainted(sessionId)
    return ''
  }
  if (cls === 'allow') return ''
  // A gated tool. Only asks when the turn is tainted and not yet trusted.
  if (gateDecision(sessionId, toolName) === 'allow') {
    if (toolName === UPLOAD_TOOL) forgetUpload(workspaceId, chatId, body.tool_input)
    return ''
  }
  // Auto-allow is on and the action is ordinary (an edit or a plain command inside the project):
  // no card. Everything else keeps asking (shared/injection-risk.ts).
  if (autoAllowOnFor(sessionId)) {
    const root = (chatId ? getChat(chatId)?.cwd : undefined) ?? ''
    const risk = riskAfterRead(toolName, body.tool_input, root ? { root, resolve: realish, isDir: isDirectory } : null)
    if (risk === null) {
      void import('./agent-log')
        .then(({ agentLog }) => agentLog('injection-quiet', (chatId ?? sessionId).slice(0, 8), `tool=${toolName}`))
        .catch(() => undefined)
      return ''
    }
  }

  const upload =
    toolName === UPLOAD_TOOL ? await uploadCard(workspaceId, chatId, body.tool_input) : null
  const preview = upload?.preview ?? toolPreview(toolName, body.tool_input)
  const approved = await askHeld(preview)
  if (approved) upload?.allowed()
  if (approved) return ''
  return DENY_JSON(GATE_DENY_REASON)
}

const SHIP_DENY_REASON =
  'Not allowed by the person. Do not try it another way: put what you could not do into "skipped", and go on.'
/** What this tool call would do that the Watch message behind the turn does not allow, or null. */
function watchAct(
  chatId: string | null | undefined,
  toolName: string,
  input: unknown,
  cwd: unknown
): ReturnType<typeof watchActOf> {
  if (!chatId || !isWatchTurn(chatId)) return null
  if (toolName !== 'Bash' && toolName !== 'Monitor') return watchToolAct(toolName)
  const i = (input ?? {}) as { command?: unknown; cwd?: unknown; Cwd?: unknown }
  if (typeof i.command !== 'string') return null
  const at = [cwd, i.cwd, i.Cwd].find((d): d is string => typeof d === 'string' && !!d)
  return watchActOf(chatId, i.command, at ?? getChat(chatId)?.cwd ?? undefined)
}

const GATE_DENY_REASON =
  'Blocked by Superagent: this turn read untrusted content (web, email or an agent’s page), and the user did not ' +
  'approve this action. Do not retry it. Tell the user plainly what you were about to do ' +
  'and let them decide.'

/**
 * The verdict for one Antigravity tool call.
 *
 * Antigravity's `PreToolUse` hook is one question — may this run? — where Claude
 * Code asks two (the injection gate, then the permission prompt). So both are
 * answered here, in that order: the gate first, because a planted command is
 * worth stopping in every mode, then what the chat's permission mode says about
 * the call (antigravity/approvals.ts). The call is judged under the names the
 * rest of the app knows it by, which is what lets the gate and the prompt treat
 * an Antigravity `run_command` exactly like a Claude `Bash`.
 */
async function decideAntigravityTool(
  workspaceId: string,
  mode: string | null,
  chatId: string | null,
  body: Record<string, unknown>
): Promise<string> {
  const call = agyToolCall(body)
  // Fail-open, like the gate: a payload we cannot read must not wedge the agent.
  if (!call) return agyDecision('allow')
  const upload =
    call.name === UPLOAD_TOOL ? await uploadCard(workspaceId, chatId, call.input) : null
  const preview = upload?.preview ?? toolPreview(call.name, call.input)
  // What the approval is filed under. The window draws a prompt inside the chat
  // whose id it carries, so the chat's id it is — the hook was written with it —
  // and Antigravity's own conversation id only when there is no chat.
  const key = chatId || call.sessionId
  // On the record before anything is decided: the session checks that a gated
  // tool was put to this hook, and stops a process that ran one without asking.
  noteHookCall(key, call.stepIdx)

  // The same cut-before-write as Claude's hook, see decidePreTool.
  const held = await copyBeforeWrite(
    call.name,
    call.input,
    (chatId ? getChat(chatId)?.cwd : undefined) ?? undefined,
    undefined,
    chatId
  ).catch(() => null)
  if (held) return agyDecision('deny', held)
  const live = liveDataBeforeShell(call.name, call.input)
  if (live) return agyDecision('deny', live)
  const kept = userAppBeforeTool(call.name, call.input, chatId, undefined)
  if (kept) return agyDecision('deny', kept)
  const checking = shipBeforeAgent(chatId, call.name, call.input)
  if (checking && 'no' in checking) return agyDecision('deny', checking.no)
  const bills = invoicesBeforeTool(chatId, call.name, call.input)
  if (bills) return agyDecision('deny', bills)
  if (checking) return (await (checking.as ? requestApproval(workspaceId, key, checking.as, checking.ask, 'permission') : requestApproval(workspaceId, key, call.name, preview))) ? agyDecision('allow') : agyDecision('deny', SHIP_DENY_REASON)
  const sim = await simulatorBeforeShell(call.name, call.input, chatId)
  if (sim) return agyDecision('deny', sim)
  const hands = computerBeforeShell(call.name, call.input)
  if (hands) return agyDecision('deny', hands)
  const front = screenBeforeShell(call.name, call.input)
  if (front) return agyDecision('deny', front)

  // As for Claude above. The person sees this exact call, so nothing below asks about it again; what
  // the chat's mode forbids stays forbidden.
  const act = watchAct(chatId, call.name, call.input, undefined)
  if (act) {
    const yes = await requestApproval(
      workspaceId,
      key,
      call.name,
      WATCH_CARD_LINE + preview,
      'guardrail',
      undefined,
      false,
      { why: watchWhy(act) }
    )
    if (!yes) return agyDecision('deny', WATCH_DENY_REASON)
  }

  if (key) {
    const cls = classifyTool(call.name)
    if (cls === 'taint') markTainted(key)
    else if (!act && cls === 'gate' && gateDecision(key, call.name) === 'ask') {
      const approved = await requestApproval(workspaceId, key, call.name, preview)
      if (approved) upload?.allowed()
      // A person just looked at this exact call; the mode has nothing to add.
      return approved ? agyDecision('allow') : agyDecision('deny', GATE_DENY_REASON)
    }
  }

  const verdict = agyVerdict(toAgyMode(mode), call.raw, call.args, call.artifactDir)
  if (verdict === 'allow') {
    if (upload) forgetUpload(workspaceId, chatId, call.input)
    return agyDecision('allow')
  }
  if (verdict === 'deny') return agyDecision('deny', PLAN_DENY_REASON)
  if (act) return agyDecision('allow')

  // The turn is blocked on a person now — the beat Claude's Notification hook
  // reports, so the badge and the phone say so here too.
  reportAgentLifecycle('Notification', workspaceId, {
    session_id: call.sessionId,
    message: describeApproval(preview, call.name).line.slice(0, 200)
  })
  const approved = await requestApproval(workspaceId, key, call.name, preview, 'permission')
  if (approved) upload?.allowed()
  reportAgentLifecycle('UserPromptSubmit', workspaceId, { session_id: call.sessionId })
  return approved ? agyDecision('allow') : agyDecision('deny', USER_DENY_REASON)
}

/**
 * Which agent a notification is about, so it is named correctly. Falls back to
 * the default rather than guessing when the session isn't on a chat we know.
 */
function agentNameFor(sessionId: string | undefined): string {
  if (!sessionId) return PROVIDER_LABEL[DEFAULT_PROVIDER]
  try {
    const chatId = getChatIdBySession(sessionId)
    return PROVIDER_LABEL[chatId ? getChatProvider(chatId) : DEFAULT_PROVIDER]
  } catch {
    return PROVIDER_LABEL[DEFAULT_PROVIDER]
  }
}

/**
 * The line a "done" notification shows, from the finishing chat's own log
 * (shared/done-line.ts). Never another chat's: the old per-project line came
 * from whichever chat was open on the Mac, so background agents sent it too.
 */
function stopLine(sessionId: string | undefined): string | undefined {
  if (!sessionId) return undefined
  try {
    const chatId = getChatIdBySession(sessionId) ?? (getChat(sessionId) ? sessionId : undefined)
    return chatId ? doneLine(tailChatEvents(chatId, 60)) : undefined
  } catch {
    return undefined
  }
}

function incognitoSession(sessionId: string | undefined): boolean {
  if (!sessionId) return false
  if (isIncognitoSession(sessionId)) return true
  try {
    return isKnownIncognito(getChatIdBySession(sessionId) ?? '')
  } catch {
    return false
  }
}

/**
 * Report one agent lifecycle beat: the workspace's status badge, the companion's
 * event feed, and the desktop notifications for "needs you" and "is done".
 *
 * Claude Code reaches this through the hook server above — the shell hook it
 * installs POSTs here. Codex has no hooks and does not need any: its session
 * calls this directly off the protocol, and so does Antigravity's. So the two backends stay separate while
 * the product behaviour they drive stays one implementation, and a Codex chat
 * gets the same badge and the same "is done" ping as a Claude one.
 */
export function reportAgentLifecycle(
  event: string,
  workspaceId: string,
  body: Record<string, unknown> = {}
): void {
  const status = EVENT_STATUS[event]
  const sessionId = typeof body.session_id === 'string' ? body.session_id : undefined
  // macOS keeps its notifications: one about an incognito chat says no word of it, also after a delete.
  const secret = incognitoSession(sessionId)

  broadcastToWindows('hook:event', { workspaceId, event, status, sessionId, body })
  hookBus.emit('event', {
    workspaceId,
    event,
    status,
    sessionId,
    detail:
      event === 'Notification' && typeof body.message === 'string'
        ? body.message
        : event === 'Stop'
          ? stopLine(sessionId)
          : undefined
  })

  if (event === 'Notification') {
    const focused = BrowserWindow.getFocusedWindow()
    if (!focused && Notification.isSupported() && notifyPrefs.needsYou && inActiveSpace(workspaceId)) {
      const agent = agentNameFor(sessionId)
      const message =
        !secret && typeof body.message === 'string' ? body.message : `${agent} needs your input`
      const name = getWorkspaceName(workspaceId)
      const about = secret ? 'An incognito chat' : sessionId ? getChatTitleBySession(sessionId) : undefined
      // Which project, and which conversation within it — with several agents
      // running, "needs you" alone doesn't say where to look.
      const n = new Notification({
        title: name ? `${agent} needs you — ${name}` : `Superagent — ${agent} needs you`,
        subtitle: about,
        body: message
      })
      n.on('click', () => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win) {
          if (win.isMinimized()) win.restore()
          paneLog('notification-click-focus', workspaceId)
          allowUserFocus() // deliberate: don't bounce this one back
          win.focus()
          win.webContents.send('hook:focus-workspace', workspaceId)
        }
      })
      n.show()
    }
  }

  // Agent finished a turn: if the user has switched to another app, ping them
  // with a notification instead of pulling the window forward. Click focuses
  // the project. (When the app is already frontmost, stay quiet.)
  if (event === 'Stop') {
    recordEvent('turn', workspaceId)
    const focused = BrowserWindow.getFocusedWindow()
    if (!focused && Notification.isSupported() && notifyPrefs.done && inActiveSpace(workspaceId)) {
      const name = getWorkspaceName(workspaceId)
      // Chats name themselves after what they turned out to be about, so the
      // title is the closest thing we have to "what was it about".
      const about = secret ? 'An incognito chat' : sessionId ? getChatTitleBySession(sessionId) : undefined
      const reply = secret ? undefined : stopLine(sessionId)
      const agent = agentNameFor(sessionId)
      const n = new Notification({
        title: name ? `${agent} is done — ${name}` : `Superagent — ${agent} is done`,
        subtitle: about,
        // The reply's opening line is the closest thing to "what happened";
        // when there's none (a turn that ended on tool calls, say), invite the
        // click rather than saying "finished its turn", which means nothing to
        // a person.
        body: reply || 'Tap to see what it did.'
      })
      n.on('click', () => {
        const win = BrowserWindow.getAllWindows()[0]
        if (win) {
          if (win.isMinimized()) win.restore()
          paneLog('notification-click-focus', workspaceId)
          allowUserFocus() // deliberate: don't bounce this one back
          win.focus()
          win.webContents.send('hook:focus-workspace', workspaceId)
        }
      })
      n.show()
    }
  }
}

export function startHookServer(): Promise<string> {
  hookSecret = randomBytes(12).toString('hex')
  const base = `/hook/${hookSecret}`

  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== 'POST' || !req.url?.startsWith(base)) {
      res.writeHead(404).end()
      return
    }
    const event = req.url.slice(base.length + 1).split('?')[0] || 'unknown'
    const workspaceId = (req.headers['x-cove-workspace'] as string) || ''
    const body = await readJsonBody(req)

    // The one event we answer synchronously: the tool gate. The verdict body is
    // read by Claude Code ('' = allow, deny JSON = block). Everything else is a
    // fire-and-forget status ping answered with 'ok'.
    if (event === 'PreToolUse') {
      // The agent went away while its command waited for a build slot (killed, crashed, curl gave
      // up): its place in the queue goes too, so nobody waits behind a command that will never run.
      const toolUseId = typeof body.tool_use_id === 'string' ? body.tool_use_id : ''
      let gone = false
      res.on('close', () => {
        if (res.writableFinished) return
        gone = true
        if (toolUseId) gate.cancel(toolUseId)
      })
      const life = hookWait(req.headers['x-cove-wait'], phonePaired())
      // The hook gave up before anyone answered (the Mac slept past both clocks) and asks what it
      // should make of that: a command that waited for a yes did not get one.
      if (req.headers['x-cove-late']) {
        res
          .writeHead(200, { 'content-type': 'application/json' })
          .end(heldByHook.has(toolUseId) ? DENY_JSON(GATE_DENY_REASON) : '')
        return
      }
      // Allowed: a Conductor that keeps editing files is reminded, in words only, that agents build.
      const verdict = (await decidePreTool(workspaceId, body, () => gone, life)) || mainEditNote(body)
      res.writeHead(200, { 'content-type': 'application/json' }).end(verdict)
      return
    }
    // `curl -s -X POST "$COVE_HOOK_URL/DataCopy"`: the folder of a consistent copy of the live stores,
    // for an agent's real-data test (live-data.ts). `?fresh=1` takes a new one.
    if (event === 'DataCopy') {
      const q = new URL(req.url, 'http://127.0.0.1').searchParams
      const fresh = q.get('fresh') === '1'
      const who = q.get('chat')
      try {
        res.writeHead(200, { 'content-type': 'text/plain' }).end(
          (await dataCopyText(fresh, who && /^[\w-]{8,64}$/.test(who) ? who : undefined)) + '\n'
        )
      } catch (e) {
        res.writeHead(500, { 'content-type': 'text/plain' }).end(`Could not copy: ${(e as Error)?.message ?? e}\n`)
      }
      return
    }
    // The finish check (Stop hook, finish-check.ts): may this agent stop? First line the exit code.
    if (event === 'FinishCheck') {
      let a
      try {
        a = await finishChecker().answer(body)
      } catch {
        a = { code: 0 as const, tries: 0 }
      }
      res.writeHead(200, { 'content-type': 'text/plain' }).end(answerBody(a))
      return
    }
    if (event === 'PermissionRequest') {
      if (req.headers['x-cove-late']) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(
          JSON.stringify({
            hookSpecificOutput: {
              hookEventName: 'PermissionRequest',
              decision: { behavior: 'deny', message: 'Nobody answered in time.' }
            }
          })
        )
        return
      }
      const verdict = await decidePermission(
        workspaceId,
        body,
        hookWait(req.headers['x-cove-wait'], phonePaired())
      )
      res.writeHead(200, { 'content-type': 'application/json' }).end(verdict)
      return
    }
    // Antigravity's tool hook (antigravity/sidecar.ts). Its answer is the whole
    // decision, so unlike the two above it always says something.
    if (event === 'AgyPreToolUse') {
      const query = new URL(req.url, 'http://127.0.0.1').searchParams
      const verdict = await decideAntigravityTool(
        workspaceId,
        query.get('mode'),
        query.get('chat'),
        body
      )
      res.writeHead(200, { 'content-type': 'application/json' }).end(verdict)
      return
    }
    res.writeHead(200).end('ok')

    // A fresh user turn clears any untrusted-web-content taint from the last one.
    if (event === 'UserPromptSubmit') {
      const sid = typeof body.session_id === 'string' ? body.session_id : ''
      if (sid) promptSubmitted(sid, body.prompt, isWatchTurn(getChatIdBySession(sid)))
      if (sid) finishChecker().newTurn(sid)
    }

    reportAgentLifecycle(event, workspaceId, body)
  })

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      hookPort = typeof addr === 'object' && addr ? addr.port : 0
      const url = `http://127.0.0.1:${hookPort}${base}`
      // Host:port only — `base` carries the per-launch secret; keep it out of logs.
      console.log(`[hooks] listening on 127.0.0.1:${hookPort}`)
      resolve(url)
    })
  })
}

export function getHookUrl(): string {
  return hookPort ? `http://127.0.0.1:${hookPort}/hook/${hookSecret}` : ''
}

const HOOK_SCRIPT = `#!/bin/sh
# Installed by Superagent. Forwards Claude Code hook events to the Superagent app.
# No-ops entirely unless COVE_HOOK_URL is set (i.e. this claude was launched by Superagent).
[ -z "$COVE_HOOK_URL" ] && exit 0
if [ "$1" = "PreToolUse" ] || [ "$1" = "PermissionRequest" ]; then
  # Decision hook. The app replies with an empty body to allow the tool, or a
  # PreToolUse permissionDecision JSON to block it — forward that verbatim to
  # stdout, which is how Claude Code reads the verdict. The app not running (curl 7: could
  # not connect, so nothing was asked; 126/127: no curl) prints nothing and the tool proceeds,
  # so the guardrail can never wedge the agent. Once the question went out, silence is a no:
  # the app quit, crashed or hung while a person may have been looking at the card.
  refuse() {
    why="Superagent stopped before this was answered, so it was not run. Do not run it again: tell the person that Superagent stopped."
    if [ "$1" = "PermissionRequest" ]; then
      printf '{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"%s"}}}' "$why"
    else
      printf '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"%s"}}' "$why"
    fi
    exit 0
  }
  # -q --noproxy: not the user's ~/.curlrc and no proxy. One line written there
  # (by an agent, say) would send this nowhere, and nowhere reads as "allowed".
  # $2: how long this hook may wait, as its settings entry says; the app answers before that.
  wait="\${2:-590}"
  body=$(cat)
  resp=$(printf '%s' "$body" | curl -q --noproxy '*' -sS --fail -X POST "$COVE_HOOK_URL/$1" \\
    -H "x-cove-workspace: \${COVE_WORKSPACE_ID:-}" \\
    -H "x-cove-wait: $2" \\
    -H "content-type: application/json" \\
    --max-time "$wait" --data-binary @- 2>/dev/null)
  # 28: the time was up with no answer (the Mac slept). Not a yes: ask whether a person was being asked.
  code=$?
  if [ $code -eq 28 ]; then
    resp=$(printf '%s' "$body" | curl -q --noproxy '*' -sS --fail -X POST "$COVE_HOOK_URL/$1" \\
      -H "x-cove-workspace: \${COVE_WORKSPACE_ID:-}" \\
      -H "x-cove-late: 1" \\
      -H "content-type: application/json" \\
      --max-time 8 --data-binary @- 2>/dev/null) || refuse "$1"
  else
    case $code in
      0) ;;
      7|126|127) exit 0 ;;
      *) refuse "$1" ;;
    esac
  fi
  [ -n "$resp" ] && printf '%s' "$resp"
  exit 0
fi
curl -q --noproxy '*' -sS -X POST "$COVE_HOOK_URL/$1" \\
  -H "x-cove-workspace: \${COVE_WORKSPACE_ID:-}" \\
  -H "content-type: application/json" \\
  --max-time 2 -d @- >/dev/null 2>&1
exit 0
`

/**
 * The same hook for Windows, in PowerShell: there is no `sh` a Windows user can
 * be assumed to have, and PowerShell is on every Windows 10/11. Same contract:
 * forward the event, print the app's verdict for the decision events, say nothing
 * when the app is not there to connect to, and refuse once the question went out.
 */
export const HOOK_SCRIPT_PS1 = `# Installed by Superagent. Forwards Claude Code hook events to the Superagent app.
param([string]$HookEvent)
if (-not $env:COVE_HOOK_URL) { exit 0 }
$body = [Console]::In.ReadToEnd()
$decision = ($HookEvent -eq 'PreToolUse') -or ($HookEvent -eq 'PermissionRequest')
$timeout = if ($decision) { 590 } else { 2 }
$sent = $false
try {
  Add-Type -AssemblyName System.Net.Http
  $client = New-Object System.Net.Http.HttpClient((New-Object System.Net.Http.HttpClientHandler -Property @{ UseProxy = $false }))
  $client.Timeout = [TimeSpan]::FromSeconds($timeout)
  $content = New-Object System.Net.Http.StringContent($body, [System.Text.Encoding]::UTF8, 'application/json')
  $req = New-Object System.Net.Http.HttpRequestMessage([System.Net.Http.HttpMethod]::Post, "$($env:COVE_HOOK_URL)/$HookEvent")
  $req.Content = $content
  [void]$req.Headers.TryAddWithoutValidation('x-cove-workspace', "$($env:COVE_WORKSPACE_ID)")
  $sent = $true
  $resp = $client.SendAsync($req).GetAwaiter().GetResult()
  $text = $resp.Content.ReadAsStringAsync().GetAwaiter().GetResult()
  if (-not $resp.IsSuccessStatusCode) { throw 'refused' }
  if ($decision -and $text) { [Console]::Out.Write($text) }
} catch {
  # Refused at the door means the app is not running and nothing was asked. Anything else is a no.
  $closed = $false
  for ($e = $_.Exception; $e; $e = $e.InnerException) {
    if (($e -is [System.Net.Sockets.SocketException]) -and ($e.SocketErrorCode -eq [System.Net.Sockets.SocketError]::ConnectionRefused)) { $closed = $true }
  }
  if ($decision -and $sent -and -not $closed) {
    $why = 'Superagent stopped before this was answered, so it was not run. Do not run it again: tell the person that Superagent stopped.'
    if ($HookEvent -eq 'PermissionRequest') {
      [Console]::Out.Write('{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"deny","message":"' + $why + '"}}}')
    } else {
      [Console]::Out.Write('{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"' + $why + '"}}')
    }
  }
}
exit 0
`

/** The hook script and its file name for this OS. */
export function hookScriptFor(platform: NodeJS.Platform = process.platform): {
  name: string
  body: string
} {
  return platform === 'win32'
    ? { name: 'cove-hook.ps1', body: HOOK_SCRIPT_PS1 }
    : { name: 'cove-hook.sh', body: HOOK_SCRIPT }
}

/** The command line Claude Code runs for one hook event. */
export function hookCommand(
  scriptPath: string,
  event: string,
  platform: NodeJS.Platform = process.platform
): string {
  if (platform === 'win32') {
    // Forward slashes and double quotes: the same line works whether Claude Code
    // hands it to Git Bash or to cmd.exe.
    const p = scriptPath.replace(/\\/g, '/')
    return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${p}" ${event}`
  }
  // Single-quote the path — userData lives under "~/Library/Application Support" (has a space).
  return `sh '${scriptPath.replace(/'/g, `'\\''`)}' ${event}`
}

/** Marks an entry as ours, whichever OS wrote it. */
const isCove = (e: unknown): boolean => /cove-hook\.(sh|ps1)/.test(JSON.stringify(e))

/** Other programs' tools that merge, ship or delete by their name: looked at in a turn from the Watch. */
const WATCHED_MCP = 'mcp__(?!cove-browser__).*([Mm]erge|[Dd]eploy|[Rr]elease|[Pp]ublish|[Pp]romote|[Rr]ollback|[Pp]ush|[Dd]elete|[Rr]emove|[Dd]rop|[Tt]runcate|[Dd]estroy).*|RemoteTrigger'

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Notification', 'Stop', 'SubagentStop']

type HookSettings = { hooks?: Record<string, unknown[]> } & Record<string, unknown>

const PRE_TOOLS =
  'Bash|Write|Edit|MultiEdit|NotebookEdit|Grep|Glob|Monitor|mcp__cove-browser__browser_read_page|mcp__cove-browser__browser_upload_file|mcp__cove-browser__ship_look|mcp__cove-browser__invoices_(look|open)|mcp__cove-browser__mail_(accounts|search|read|draft|send)'

/**
 * Ship check's own conversation: every other tool is asked about too, whatever server or later version of
 * the CLI brings it. Only there: each asked tool costs every chat a moment.
 */
export function everyToolHook(scriptPath = hookScriptPath(), platform: NodeJS.Platform = process.platform): Record<string, unknown> {
  const longer = platform !== 'win32'
  const cmd = hookCommand(scriptPath, 'PreToolUse', platform)
  return { PreToolUse: [{ matcher: `^(?!(${PRE_TOOLS})$).+$`, hooks: [{ type: 'command', command: longer ? `${cmd} ${HOOK_WAIT_S}` : cmd, timeout: longer ? HOOK_WAIT_S * 2 : 600 }] }] }
}

/** Pure: additively merge Superagent's hooks into a settings object. Idempotent; preserves the user's own hooks. */
export function mergeCoveHooks(
  settings: HookSettings,
  scriptPath: string,
  platform: NodeJS.Platform = process.platform
): HookSettings {
  const next: HookSettings = { ...settings, hooks: { ...(settings.hooks ?? {}) } }
  const cmd = (event: string): string => hookCommand(scriptPath, event, platform)
  // Windows keeps the ten minutes: its script does not take the longer wait.
  const longer = platform !== 'win32'
  const asking = (event: string): { type: string; command: string; timeout: number } => ({
    type: 'command',
    command: longer ? `${cmd(event)} ${HOOK_WAIT_S}` : cmd(event),
    // Well past the script's own time, so that it, and not Claude Code, is the one to give up.
    timeout: longer ? HOOK_WAIT_S * 2 : 600
  })
  const addEntry = (event: string, entry: unknown): void => {
    const existing = Array.isArray(next.hooks![event]) ? next.hooks![event] : []
    const withoutCove = existing.filter((e) => !isCove(e))
    next.hooks![event] = [...withoutCove, entry]
  }
  for (const event of HOOK_EVENTS) {
    addEntry(event, { hooks: [{ type: 'command', command: cmd(event) }] })
  }
  // The prompt-injection gate. Fires only for the web-read tool (to taint the
  // turn) and the machine-acting tools (to gate them); the same script routes on
  // the 'PreToolUse' arg and forwards the app's verdict. Generous timeout so a
  // held human approval isn't cut off (the app self-denies well before this).
  // Grep and Glob are here for a chat in a folder of repos, whose search would
  // otherwise pass over every repo it only links to (copy-on-write.ts).
  addEntry('PreToolUse', {
    matcher: `${PRE_TOOLS}|${WATCHED_MCP}`,
    hooks: [asking('PreToolUse')]
  })
  // Real tool approvals, for chats running in the "Ask" mode: Claude Code asks
  // the app instead of a terminal prompt, and the app asks the user — on the
  // Mac or on a paired phone. Other modes never emit this event.
  addEntry('PermissionRequest', {
    hooks: [asking('PermissionRequest')]
  })
  return next
}

/** Pure: strip every Superagent hook back out, dropping now-empty event arrays. */
export function removeCoveHooks(settings: HookSettings): HookSettings {
  if (!settings.hooks) return settings
  const hooks: Record<string, unknown> = {}
  for (const [event, arr] of Object.entries(settings.hooks)) {
    if (!Array.isArray(arr)) {
      // Preserve anything we don't recognize rather than silently dropping it.
      hooks[event] = arr
      continue
    }
    const kept = arr.filter((e) => !isCove(e))
    if (kept.length > 0) hooks[event] = kept
  }
  return { ...settings, hooks: hooks as HookSettings['hooks'] }
}

// ---- the finish check and judged tests --------------------------------------------------------

const kvStore = { get: (k: string) => kvGet(k), set: (k: string, v: string) => kvSet(k, v) }

/** The Stop hook script's path (written on first use), for claude/session.ts; null on Windows. */
export function finishHookPath(): string | null {
  try {
    return ensureFinishHook(app.getPath('userData'))
  } catch {
    return null
  }
}

/** The hook that keeps a Conductor's compaction short; none when it cannot be written. */
export function compactHook(): Record<string, unknown> {
  try {
    return compactHookSettings(app.getPath('userData'))
  } catch {
    return {}
  }
}

let checker: FinishChecker | null = null
function finishChecker(): FinishChecker {
  if (checker) return checker
  checker = createFinishChecker({
    chatOf: (sid) => getChatIdBySession(sid) ?? null,
    cwdOf: (chatId) => getChat(chatId)?.cwd ?? null,
    checkGated: (chatId) => {
      try {
        const row = getDb()
          .prepare('SELECT keepUntilDone, conductorParentId FROM chats WHERE id = ?')
          .get(chatId) as { keepUntilDone: number | null; conductorParentId: string | null } | undefined
        if (!row) return false
        // Agents only: a plain chat or Main with "Until done" on is not checked at every DONE.
        return !!row.conductorParentId && (row.keepUntilDone === 1 || kvGet('finishCheck.allWorkers') === '1')
      } catch {
        return false
      }
    },
    kv: kvStore,
    run: (cwd, script) => runCheck(cwd, script),
    findScript: findCheckScript,
    tail: (p) => readTail(p),
    notice: (chatId, line) => {
      broadcastToWindows('chat:notice', { chatId, text: line })
      void import('./companion/log')
        .then(({ record }) => record(chatId, { kind: 'notice', text: line }))
        .catch(() => undefined)
    },
    log: (line) => void import('./agent-log').then(({ agentLog }) => agentLog('finish-check', '', line)).catch(() => undefined)
  })
  return checker
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])

/** The judged file an edit tool is about to change, or null. */
function judgedEditBefore(chatId: string, toolName: string, input: unknown): string | null {
  if (!EDIT_TOOLS.has(toolName)) return null
  const i = (input ?? {}) as { file_path?: unknown; notebook_path?: unknown }
  const file = typeof i.file_path === 'string' ? i.file_path : typeof i.notebook_path === 'string' ? i.notebook_path : ''
  if (!file) return null
  try {
    return judgedFile(kvStore, chatId, getChat(chatId)?.cwd, file)
  } catch {
    return null
  }
}

function hookScriptPath(): string {
  return join(app.getPath('userData'), hookScriptFor().name)
}

function claudeSettingsPath(): string {
  return join(homedir(), '.claude', 'settings.json')
}

/** Write settings.json atomically (temp + rename) so a crash mid-write can never
 * leave the user's real Claude config truncated. */
function writeSettingsAtomic(settingsPath: string, settings: HookSettings): void {
  const tmp = `${settingsPath}.cove-tmp`
  writeFileSync(tmp, JSON.stringify(settings, null, 2))
  renameSync(tmp, settingsPath)
}

export function hooksInstalled(): boolean {
  const path = claudeSettingsPath()
  if (!existsSync(path)) return false
  try {
    const settings = JSON.parse(readFileSync(path, 'utf8'))
    // Require the PreToolUse gate too, not just the status hooks — so an install
    // from a version that predates the guardrail reads as "not current" and gets
    // re-merged (idempotently) on launch, picking up the gate.
    const stop = settings?.hooks?.Stop
    const pre = settings?.hooks?.PreToolUse
    const perm = settings?.hooks?.PermissionRequest
    return (
      isCove(stop ?? '') &&
      isCove(pre ?? '') &&
      JSON.stringify(pre ?? '').includes('mail_(accounts|search|read|draft|send)') &&
      JSON.stringify(pre ?? '').includes('|Grep|Glob|Monitor|') &&
      JSON.stringify(pre ?? '').includes(WATCHED_MCP) &&
      isCove(perm ?? '')
    )
  } catch {
    return false
  }
}

/**
 * Whether the hooks are in place exactly as this app wrote them, putting them
 * back first if they are not. The guards on an agent's shell live in them, and
 * an agent could edit them away; computer use asks this before it is allowed.
 * A test instance never touches the user's settings, so it is not asked.
 */
export function hooksIntact(): boolean {
  if (process.env.COVE_USER_DATA) return true
  const sound = (): boolean => {
    try {
      return hooksInstalled() && readFileSync(hookScriptPath(), 'utf8') === hookScriptFor().body
    } catch {
      return false
    }
  }
  if (sound()) return true
  installHooks()
  return sound()
}

/** Additively merge Superagent's hooks into ~/.claude/settings.json. Reversible via uninstallHooks. */
export function installHooks(): { ok: boolean; error?: string } {
  // A test instance keeps everything in a throwaway folder (COVE_USER_DATA) —
  // except this, which is the user's own ~/.claude/settings.json. Installing
  // from one pointed every hook on the machine at a script in a folder the
  // test deleted a minute later, and the real app, finding "its" hooks there,
  // never put them back. The hooks the real app installed serve a test too:
  // the script goes wherever COVE_HOOK_URL says.
  if (process.env.COVE_USER_DATA) return { ok: true }
  try {
    const scriptPath = hookScriptPath()
    writeFileSync(scriptPath, hookScriptFor().body, { mode: 0o755 })
    if (process.platform !== 'win32') chmodSync(scriptPath, 0o755)

    const settingsPath = claudeSettingsPath()
    mkdirSync(dirname(settingsPath), { recursive: true })
    const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {}

    writeSettingsAtomic(settingsPath, mergeCoveHooks(settings, scriptPath))
    console.log('[hooks] installed into', settingsPath)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

export function uninstallHooks(): void {
  const settingsPath = claudeSettingsPath()
  if (!existsSync(settingsPath)) return
  try {
    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'))
    writeSettingsAtomic(settingsPath, removeCoveHooks(settings))
  } catch {
    // best effort
  }
}

/** `trusted` (logins.ts): the message comes from the app's own window, its top frame. */
export function registerHookIpc(
  trusted: (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) => boolean
): void {
  // Module scope must stay Electron-free (tests import this file): IPC wiring
  // belongs here, at registration time.
  ipcMain.on('notify:prefs', (_e, prefs: { done?: boolean; needsYou?: boolean }) => {
    if (typeof prefs.done === 'boolean') notifyPrefs.done = prefs.done
    if (typeof prefs.needsYou === 'boolean') notifyPrefs.needsYou = prefs.needsYou
  })
  // The user answered a prompt-injection gate. `trustRest` waves through the rest
  // of this (tainted) turn so a legitimate browse-then-code flow isn't a tap per
  // command.
  ipcMain.on('guardrail:resolve', (e, requestId: string, approve: boolean, trustRest: boolean) => {
    // Any yes to a login does: a page or the dot shows none of what it signs in to. A No counts from anywhere.
    if (approve && pendingGates.get(requestId)?.login && !trusted(e)) return
    // A yes to the use of a key says what it was for (below); without that it is none.
    if (approve && isKeyUse(pendingGates.get(requestId)?.toolName ?? '')) return
    resolveGate(requestId, approve, trustRest, 'desktop')
  })
  ipcMain.handle('keys:use-answer', (e, id: unknown, shown: unknown, yes: unknown, always: unknown) =>
    trusted(e) ? answerKeyUse(String(id), String(shown), yes === true, always === true) : 'no'
  )
  // Only the app's own window: a page or the dot gets nothing.
  ipcMain.handle('guardrail:pending', (e) => (trusted(e) ? openCards() : []))
  ipcMain.handle('hooks:status', () => hooksInstalled())
  ipcMain.handle('hooks:install', () => installHooks())
  ipcMain.handle('hooks:uninstall', () => {
    uninstallHooks()
    return false
  })
}
