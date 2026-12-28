import { linkPath } from './platform-shell'
import { authFailureIn } from '../shared/auth-expired'
import { app, BrowserWindow, ipcMain, safeStorage, session } from 'electron'
import { signInAgent } from './agent-signin'
import { healthLog } from './health'
import { execFile, spawn } from 'child_process'
import { createHash, randomUUID } from 'crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'fs'
import os from 'os'
import { join } from 'path'
import { agentEnv, findAgy, findClaude, findCodex } from './claude-cli'
import { seedAgyModels } from './antigravity/exec'
import { CodexClient } from './codex/client'
import { broadcastToWindows } from './util'
import { dropKeySpend, keySpendOf, setupKeySpend } from './key-spend'
import type { SpendSummary } from '../shared/key-spend'
import { antigravityWho, codexWho } from '../shared/login-who'
import { agentsToTry } from '../shared/agent-fallback'
import {
  nextInPriority,
  perAgentOrder,
  rankAccounts,
  switchBackTarget
} from '../shared/account-priority'
import { AGENT_PROVIDERS } from '../shared/agent-provider'
import {
  bestAccount,
  setAccountOrderPolicy,
  type AccountOrder,
  earliestReset,
  exhaustedUntil,
  poolExhaustedUntil,
  headroom,
  limitWindowFrom,
  resetFromText,
  limitCarryOn
} from '../shared/account-limits'
import {
  usageFromAntigravity,
  usageFromClaudeApi,
  usageFromClaudeHeaders,
  usageFromCodex,
  creditsFrom,
  type Usage
} from './usage'
import type { AgentProvider } from '../shared/agent-provider'

export type { Usage, UsageWindow } from './usage'

/**
 * More than one subscription per agent, so a chat can carry on when one hits
 * its limit.
 *
 * Each CLI keeps one login of its own — the "login" account below, which is
 * whatever `claude auth login` / `codex login` set up and needs nothing from
 * us. Extra accounts ride on top without disturbing it:
 *
 *  - Claude, signed in fully ('config'): `claude auth login` run with its own
 *    CLAUDE_CONFIG_DIR, a folder of ours whose entries are symlinks back to
 *    ~/.claude except the ones that belong to an account (see linkClaudeConfigDir).
 *    A full login carries every scope, so claude.ai connectors, Claude in Chrome
 *    and Remote Control work on it as on the main login.
 *  - Claude, by token ('token'): a long-lived token from `claude setup-token`,
 *    handed to the CLI as CLAUDE_CODE_OAUTH_TOKEN. Verified against 2.1.283:
 *    the env var wins over the Keychain login, and the config folder stays
 *    shared. Claude Code limits such a token to inference only, so a token
 *    account never sees the claude.ai connectors (they need user:mcp_servers).
 *  - Codex: its own CODEX_HOME folder holding just that account's auth.json;
 *    everything else in it is a symlink back to ~/.codex, so config, skills
 *    and threads are shared the same way.
 *
 * Tokens are safeStorage-encrypted on disk. A limit is remembered until the
 * reset time the CLI reported, so the picker skips that account meanwhile.
 */

export interface Account {
  id: string
  provider: AgentProvider
  name: string
  /**
   * The CLI's own login, an extra Claude token, an extra Codex home, or an
   * extra Claude login in a config folder of its own.
   */
  kind: AccountKind
  /** Epoch ms until which this account is known to be out of allowance. */
  limitedUntil: number | null
  /** Who it is: "campaigns@songpush.com · Max" for a login; when a token was added. */
  detail: string
  /**
   * The CLI refused this account's credentials (a revoked token, a logged-out
   * CLI): the one-line reason, until a session starts on it again.
   */
  needsAuth: string | null
  /**
   * The CLI refused the account as a whole ("Your organization has disabled Claude
   * subscription access…"): its words. The account is skipped like a limited one and tried
   * again when `limitedUntil` passes (BLOCKED_RETRY_MS), never for good.
   */
  blockedReason?: string | null
  /** How much of its allowance is used, as last read — null until it has been. */
  usage: Usage | null
  /** The account new chats of this agent start on (the login unless one was chosen). */
  isDefault: boolean
  /** An API key: what Superagent's own turns on it cost today and this month (main/key-spend.ts). */
  spend?: SpendSummary
}

/** 'apikey': a Claude account run on an Anthropic API key (Console credits), billed per token. */
export type AccountKind = 'login' | 'token' | 'home' | 'config' | 'apikey'

/** Extra accounts, as written to disk. Tokens are stored encrypted. */
interface StoredAccount {
  id: string
  provider: AgentProvider
  name: string
  kind: 'token' | 'home' | 'config' | 'apikey'
  addedAt?: number
  /** base64 of the safeStorage-encrypted token or API key (Claude). */
  token?: string
  /**
   * How an 'apikey' account's key is sent: 'x-api-key' (ANTHROPIC_API_KEY, the Console's
   * sk-ant-api03-…) or 'bearer' (ANTHROPIC_AUTH_TOKEN), as Anthropic accepted it when added.
   */
  keyAuth?: 'x-api-key' | 'bearer'
  /** CODEX_HOME folder (Codex). */
  home?: string
  /** CLAUDE_CONFIG_DIR folder (Claude, signed in fully). */
  configDir?: string
  /** Who it signed in as: "campaigns@songpush.com · Max plan" (config). */
  who?: string
  /**
   * The cookie jar its sign-in window used (config): claude.ai stays signed in
   * there as this account, which is what connecting a connector needs.
   */
  partition?: string
}

export type LimitMode = 'ask' | 'auto'

interface AccountsFile {
  accounts: StoredAccount[]
  mode: LimitMode
  /**
   * The user picked the mode themselves. Until then it is Automatic: asking on every
   * limit was the default for a while, and a file from then says 'ask' without the
   * user ever having chosen it.
   */
  modeChosen: boolean
  /** Which account comes first: 'smart' (default) or the user's own order (see shared/account-limits). */
  pickOrder: AccountOrder
  limits: Record<string, number>
  /** When each per-account model mark (`model:<family>@<account>`) was set: fresher usage numbers beat it. */
  markedAt?: Record<string, number>
  chats: Record<string, string>
  /**
   * Chats moved off an account automatically because it ran out: the agent they
   * were on before the first move, and the account they were moved to. They go
   * back up the order once a preferred account has allowance again. A chat the
   * user moves by hand (its pin no longer `to`) is left where they put it.
   */
  moved: Record<string, { from: AgentProvider; to: string }>
  /**
   * Chats whose account the user picked by hand (the Account pill, the phone).
   * Only these keep their account; every other chat follows the order, so a chat
   * moved down the list by a limit goes back up once the account above is free.
   * Pins alone used to be sticky: eleven chats stayed on the last account in the
   * order long after the first ones had allowance again (2026-11-25).
   */
  picked: Record<string, true>
  /** How often each chat's account was set (`accountSets`). */
  sets?: Record<string, number>
  /** Accounts whose credentials the CLI last refused, with its reason. */
  auth: Record<string, string>
  /** Accounts the CLI refused as a whole (org disabled access…): its words; held with `limits`. */
  blocked: Record<string, string>
  /** What each account last said about its allowance (see usage.ts). */
  usage: Record<string, Usage>
  /** Per agent, the account new chats start on, when the user chose one. */
  defaults: Partial<Record<AgentProvider, string>>
  /** Priority order of account IDs per agent (index 0 is used first). */
  order?: Partial<Record<AgentProvider, string[]>>
  /**
   * One priority order across every agent's accounts, when the user chose one:
   * a chat that runs out moves to the next in it, whichever agent that is.
   */
  priority?: string[]
}

/** What the window is told when an account runs dry. */
export interface LimitNotice {
  chatId: string
  provider: AgentProvider
  account: { id: string; name: string }
  until: number | null
  alternatives: { id: string; name: string }[]
  /** Which window ran out, in the CLI's words ("weekly limit"), when it said. */
  window?: string | null
  /** The account was refused as a whole, not out of allowance: the CLI's words. */
  blocked?: string
  /**
   * The instruction the turn was given, to send again on the new account. The window
   * only knows what it typed itself; a message from the phone or the Conductor was
   * not resent after a switch.
   */
  again?: string
  /** Every account is out: when the first one resets, and the chat carries on by itself. */
  resumeAt?: number | null
  /** Set when the mode is auto and the chat already moved. */
  switchedTo: { id: string; name: string } | null
  /** With an order across agents: the other agent's account the chat moved to. */
  switchedToAccount?: { id: string; name: string } | null
  mode: LimitMode
  /**
   * Other agents that are signed in and have allowance, in the order to try
   * (Claude, Codex, Antigravity, round). Offered when this agent has no account
   * left; in auto mode the first is taken (`switchedToAgent`).
   */
  agents: AgentProvider[]
  switchedToAgent: AgentProvider | null
  /** The chat was pinned to the account that ran out by hand; the note says it moved anyway. */
  pinned?: boolean
  /**
   * What to send once the chat runs again (agent.ts, `limitCarryOn`): a short carry-on for
   * the same conversation, the message itself for a fresh one.
   */
  carryOn?: { text: string; quiet: boolean } | null
}

export const LOGIN_ID: Record<AgentProvider, string> = {
  claude: 'claude:login',
  codex: 'codex:login',
  antigravity: 'antigravity:login'
}
const LOGIN_NAME: Record<AgentProvider, string> = {
  claude: 'Your Claude login',
  codex: 'Your Codex login',
  antigravity: 'Your Antigravity login'
}
/** With no reset time reported, assume the usual five-hour window. */
export const DEFAULT_LIMIT_MS = 5 * 3_600_000
/** An account the CLI refused as a whole is tried again after this: never for good, never in a loop. */
export const BLOCKED_RETRY_MS = 30 * 60_000

let file: AccountsFile | null = null
/** What the CLIs say about their own logins (`claude auth status`, `codex login status`). */
interface LoginState {
  /** "campaigns@songpush.com · Max", "ChatGPT". */
  detail: string
  signedIn: boolean
}
const logins: Partial<Record<AgentProvider, LoginState>> = {}
const SIGN_IN_HINT: Record<AgentProvider, string> = {
  claude: 'Not signed in',
  codex: 'Not signed in',
  antigravity: 'Not signed in'
}

function filePath(): string {
  return join(process.env.COVE_USER_DATA || app.getPath('userData'), 'accounts.json')
}

function load(): AccountsFile {
  if (file) return file
  try {
    const raw = JSON.parse(readFileSync(filePath(), 'utf8')) as Partial<AccountsFile>
    const chosen = raw.modeChosen === true
    file = {
      accounts: Array.isArray(raw.accounts) ? raw.accounts : [],
      mode: chosen && raw.mode !== 'auto' ? 'ask' : 'auto',
      modeChosen: chosen,
      pickOrder: raw.pickOrder === 'manual' ? 'manual' : 'smart',
      limits: raw.limits && typeof raw.limits === 'object' ? raw.limits : {},
      markedAt: raw.markedAt && typeof raw.markedAt === 'object' ? raw.markedAt : {},
      chats: raw.chats && typeof raw.chats === 'object' ? raw.chats : {},
      moved: raw.moved && typeof raw.moved === 'object' ? raw.moved : {},
      picked: raw.picked && typeof raw.picked === 'object' ? raw.picked : {},
      sets: raw.sets && typeof raw.sets === 'object' ? raw.sets : {},
      auth: raw.auth && typeof raw.auth === 'object' ? raw.auth : {},
      blocked: raw.blocked && typeof raw.blocked === 'object' ? raw.blocked : {},
      usage: raw.usage && typeof raw.usage === 'object' ? raw.usage : {},
      defaults: raw.defaults && typeof raw.defaults === 'object' ? raw.defaults : {},
      order: raw.order && typeof raw.order === 'object' ? raw.order : {},
      priority: Array.isArray(raw.priority)
        ? raw.priority.filter((x: unknown) => typeof x === 'string')
        : undefined
    }
  } catch {
    file = {
      accounts: [],
      mode: 'auto',
      modeChosen: false,
      pickOrder: 'smart',
      limits: {},
      chats: {},
      moved: {},
      picked: {},
      auth: {},
      blocked: {},
      usage: {},
      defaults: {},
      order: {}
    }
  }
  setAccountOrderPolicy(file.pickOrder)
  return file
}

function save(): void {
  const f = load()
  mkdirSync(join(filePath(), '..'), { recursive: true })
  writeFileSync(filePath(), JSON.stringify(f, null, 2), { mode: 0o600 })
}

function encrypt(text: string): string {
  return (
    safeStorage.isEncryptionAvailable()
      ? safeStorage.encryptString(text)
      : Buffer.from(text, 'utf8')
  ).toString('base64')
}

/**
 * A stored token in the clear, or null when it cannot be read. safeStorage blobs start with
 * "v10"/"v11"; when one of those cannot be decrypted (Keychain locked, key changed) its bytes
 * must never be used as the token: read as UTF-8 they became "Invalid Authorization header …
 * replacement character (U+FFFD)" in the chat (2026-12-17). Only a token stored while
 * encryption was unavailable is plain text, and it must look like one.
 */
export function decryptToken(
  b64: string,
  enc: Pick<typeof safeStorage, 'isEncryptionAvailable' | 'decryptString'> = safeStorage
): string | null {
  const raw = Buffer.from(b64, 'base64')
  const sealed = /^v1[01]/.test(raw.subarray(0, 3).toString('latin1'))
  let text: string | null = null
  try {
    if (enc.isEncryptionAvailable()) text = enc.decryptString(raw)
  } catch {
    text = null
  }
  // Not decrypted: plain text only when it is not a sealed blob.
  if (text === null && !sealed) text = raw.toString('utf8')
  text = text?.trim() ?? null
  return text && /^[\x21-\x7e]+$/.test(text) ? text : null
}

function decrypt(b64: string): string | null {
  return decryptToken(b64)
}

/** Why the CLI refused this account as a whole, while that hold lasts. */
function blockedReasonOf(id: string): string | null {
  return limitedUntil(id) ? (load().blocked[id] ?? null) : null
}

function limitedUntil(id: string): number | null {
  const f = load()
  // What the account's own numbers say: a window at 100% until it starts over. A
  // chat used to have to fail on an account before Superagent would skip it, even
  // with Settings showing it full (2026-11-29).
  const full = exhaustedUntil(f.usage[id])
  const until = f.limits[id]
  if (until && until <= Date.now()) {
    delete f.limits[id]
    delete f.blocked[id]
    save()
    return full
  }
  if (!until) return full
  return Math.max(until, full ?? 0)
}

/** Every account for a provider, the CLI's own login first. */
export function listAccounts(provider: AgentProvider): Account[] {
  const f = load()
  const state = logins[provider]
  const chosen = defaultAccountId(provider)
  const login: Account = {
    id: LOGIN_ID[provider],
    provider,
    name: LOGIN_NAME[provider],
    kind: 'login',
    limitedUntil: limitedUntil(LOGIN_ID[provider]),
    detail: state ? (state.signedIn ? state.detail : '') : 'Checking…',
    needsAuth:
      state && !state.signedIn ? SIGN_IN_HINT[provider] : (f.auth[LOGIN_ID[provider]] ?? null),
    blockedReason: blockedReasonOf(LOGIN_ID[provider]),
    usage: f.usage[LOGIN_ID[provider]] ?? null,
    isDefault: chosen === LOGIN_ID[provider]
  }
  const all = [
    login,
    ...f.accounts
      .filter((a) => a.provider === provider)
      .map((a) => ({
        id: a.id,
        provider,
        name: a.name,
        kind: a.kind,
        limitedUntil: limitedUntil(a.id),
        detail:
          a.kind === 'config' && a.who
            ? a.who
            : a.kind === 'home' && codexHomeWho(a.home)
              ? codexHomeWho(a.home)
              : (a.kind === 'token' ? 'Token' : a.kind === 'apikey' ? 'API key' : 'Signed in') +
                (a.addedAt ? ` · added ${new Date(a.addedAt).toLocaleDateString()}` : ''),
        needsAuth: f.auth[a.id] ?? null,
        blockedReason: blockedReasonOf(a.id),
        usage: f.usage[a.id] ?? null,
        isDefault: chosen === a.id,
        ...(a.kind === 'apikey' ? { spend: keySpendOf(a.id) } : {})
      }))
  ]
  const order = f.order?.[provider]
  if (order && order.length > 0) {
    const map = new Map(all.map((a) => [a.id, a]))
    const ordered: Account[] = []
    for (const id of order) {
      const item = map.get(id)
      if (item) {
        ordered.push(item)
        map.delete(id)
      }
    }
    for (const item of map.values()) {
      ordered.push(item)
    }
    return ordered
  }
  return all
}

/**
 * Always Automatic. "Ask" (a dialog offering other accounts on every limit) was removed
 * on 2026-11-30: "that should not even be asked". A file that still says 'ask' is read
 * as Automatic; the setting is kept only so an older window's call does nothing harmful.
 */
export function limitMode(): LimitMode {
  return 'auto'
}

/** Smart (default) or the user's own order: how every pick of an account is made. */
export function accountOrder(): AccountOrder {
  return load().pickOrder
}

export function setAccountOrder(order: AccountOrder): void {
  load().pickOrder = order === 'manual' ? 'manual' : 'smart'
  setAccountOrderPolicy(load().pickOrder)
  save()
  broadcastToWindows('accounts:changed')
}

export function setLimitMode(mode: LimitMode): void {
  load().mode = mode === 'ask' ? 'ask' : 'auto'
  load().modeChosen = true
  save()
}

/**
 * The account new chats of this agent start on: the one the user chose, while
 * it still exists, else the CLI's own login.
 */
function defaultAccountId(provider: AgentProvider): string {
  const f = load()
  const order = f.order?.[provider]
  if (order && order.length > 0) {
    const valid = new Set([
      LOGIN_ID[provider],
      ...f.accounts.filter((a) => a.provider === provider).map((a) => a.id)
    ])
    const top = order.find((id) => valid.has(id))
    if (top) return top
  }
  const id = f.defaults[provider]
  if (id && f.accounts.some((a) => a.id === id && a.provider === provider)) return id
  return LOGIN_ID[provider]
}

/** Choose which account new chats of this agent start on. */
export function setDefaultAccount(provider: AgentProvider, accountId: string): void {
  const f = load()
  if (accountId === LOGIN_ID[provider]) delete f.defaults[provider]
  else if (f.accounts.some((a) => a.id === accountId && a.provider === provider))
    f.defaults[provider] = accountId
  else throw new Error('No such account.')
  if (f.order?.[provider]) {
    const curr = f.order[provider]!.filter((id) => id !== accountId)
    f.order[provider] = [accountId, ...curr]
  }
  save()
  broadcastToWindows('accounts:changed')
}

/** Reorder accounts for a provider. The first account is used first (becomes default). */
export function reorderAccounts(provider: AgentProvider, accountIds: string[]): void {
  const f = load()
  const validIds = new Set([
    LOGIN_ID[provider],
    ...f.accounts.filter((a) => a.provider === provider).map((a) => a.id)
  ])
  const filtered: string[] = []
  for (const id of accountIds) {
    if (validIds.has(id) && !filtered.includes(id)) filtered.push(id)
  }
  for (const id of validIds) {
    if (!filtered.includes(id)) filtered.push(id)
  }
  if (!f.order) f.order = {}
  f.order[provider] = filtered
  // The order across agents keeps its slots for this agent, filled in the new order.
  if (f.priority?.length) {
    const mine = new Set(filtered)
    const queue = [...filtered]
    f.priority = f.priority.map((id) => (mine.has(id) ? (queue.shift() ?? id) : id))
  }
  if (filtered.length > 0) {
    const topId = filtered[0]
    if (topId === LOGIN_ID[provider]) delete f.defaults[provider]
    else f.defaults[provider] = topId
  }
  save()
  broadcastToWindows('accounts:changed')
}

/**
 * Which account a chat runs on: its own pick while that has allowance, else
 * the default the user chose while that has, else the first that has (the
 * CLI's own login first). With every account out: the pick, else the default.
 */
export function accountForChat(
  provider: AgentProvider,
  chatId: string | undefined,
  opts: { switchBack?: boolean } = {}
): Account {
  // Starting the agent: a chat moved off an account that has allowance again goes back now.
  if (chatId && opts.switchBack) {
    const back = switchBackFor(chatId)
    if (back && back.provider === provider) {
      pinChatAccount(chatId, back.id)
      return back
    }
  }
  // A Conductor agent runs on its Main chat's account while that has room, and so stays
  // in step when Main moves. Only when Main's account is out does the agent go its own
  // way (moved by its limit, else the best). There is no per-agent control any more.
  const f = load()
  const all = listAccounts(provider)
  const pinned = chatId ? all.find((a) => a.id === f.chats[chatId]) : undefined
  // Picked on purpose (the Conductor's conductor_set_account, the phone): that one, while
  // it has allowance, until Main itself moves (announceMainMoved drops the pick). It beats
  // following Main: otherwise Main's move of an agent was undone at its next start whenever
  // Main's own account still had room.
  // A pick by hand wins over the usage numbers (2026-12-18: with one account on credits, every
  // pick of a full one snapped back to it); only the CLI's own refusal since the pick (a mark;
  // picking clears it) makes it give way.
  if (
    pinned &&
    chatId &&
    f.picked[chatId] &&
    !pinned.needsAuth &&
    !((f.limits[pinned.id] ?? 0) > Date.now())
  )
    return pinned
  const followed = chatId ? followedAccount(provider, chatId) : null
  if (followed) return followed
  // Moved there because the account before ran out: it stays while it has room. The
  // order used to be walked again here, so a chat announced as "continuing on
  // campaigns@" started on the first account in the order that was not yet marked,
  // which had run out too (2026-11-29).
  if (
    pinned &&
    chatId &&
    f.moved[chatId]?.to === pinned.id &&
    !pinned.limitedUntil &&
    !pinned.needsAuth
  )
    return pinned
  // Otherwise the preferred account (the default) while it has room, else the one
  // with the most room.
  const chosen = all.find((a) => a.isDefault)
  return bestAccount(all) ?? all.find((a) => !a.limitedUntil) ?? pinned ?? chosen ?? all[0]
}

/**
 * Who a Conductor agent follows: its Main chat, and Main's agents. Handed in by
 * conductor-tools (no store import here: unit tests load this module bare).
 */
export interface FollowProbe {
  /** The Main chat a worker reports to, or null for any other chat. */
  mainOf(chatId: string): string | null
  /** The open workers of a Main chat (empty for any other chat). */
  workersOf(chatId: string): string[]
  /** A chat's agent kind (the store's getChatProvider). */
  providerOf(chatId: string): AgentProvider
  /** Main's account changed to `accountId`: bring its idle workers along. */
  mainMoved(mainId: string, accountId: string): void
}
let follow: FollowProbe | null = null
export function setFollowProbe(p: FollowProbe | null): void {
  follow = p
}

/** Main's account, when `chatId` is a Conductor agent of the same agent kind and it has room. */
function followedAccount(provider: AgentProvider, chatId: string): Account | null {
  let mainId: string | null = null
  try {
    mainId = follow?.mainOf(chatId) ?? null
  } catch {
    return null
  }
  if (!mainId || mainId === chatId) return null
  let mainProvider: AgentProvider
  try {
    mainProvider = follow!.providerOf(mainId)
  } catch {
    return null
  }
  if (mainProvider !== provider) return null
  const main = accountForChat(provider, mainId)
  return usableAccount(main) ? main : null
}

/** Tell the followers of a Main chat that its account changed. */
function announceMainMoved(chatId: string, accountId: string): void {
  try {
    const workers = follow ? follow.workersOf(chatId) : []
    if (follow && workers.length) {
      // Main moved: its agents follow it again, whatever was picked for one of them before.
      const f = load()
      let dropped = false
      for (const w of workers)
        if (f.picked[w]) {
          delete f.picked[w]
          countSet(f, w)
          dropped = true
        }
      if (dropped) save()
      follow.mainMoved(chatId, accountId)
    }
  } catch {
    // Following is a convenience: a failure here must not stop the move itself.
  }
}

/** Each time a chat's account is set, the same one too: away and back by hand is not "untouched". */
const countSet = (f: AccountsFile, chatId: string): void =>
  void ((f.sets ??= {})[chatId] = (f.sets[chatId] ?? 0) + 1)
export const accountSets = (chatId: string): number => load().sets?.[chatId] ?? 0

/** Put a chat on an account for now (a limit moved it, or it went back): the order still rules. */
export function pinChatAccount(chatId: string, accountId: string): void {
  const f = load()
  const was = f.chats[chatId]
  f.chats[chatId] = accountId
  delete f.picked[chatId]
  countSet(f, chatId)
  save()
  if (was !== accountId) announceMainMoved(chatId, accountId)
}

/** Whether the CLI itself reported this account out (a mark that has not passed). */
export function limitMarked(accountId: string): boolean {
  return (load().limits[accountId] ?? 0) > Date.now()
}

/** Whether this chat's account was picked by hand (or by conductor_set_account) and not moved since. */
export function pickedByHand(chatId: string): boolean {
  return !!load().picked[chatId]
}

/** The user picked this chat's account: it stays there until they pick another or it runs out. */
export function pickChatAccount(chatId: string, accountId: string): void {
  const f = load()
  const was = f.chats[chatId]
  f.chats[chatId] = accountId
  f.picked[chatId] = true
  delete f.moved[chatId]
  countSet(f, chatId)
  save()
  if (was !== accountId) announceMainMoved(chatId, accountId)
}

/** The env additions that make a CLI run as this account. None for its own login. */
export function accountEnv(accountId: string): Record<string, string> {
  const stored = load().accounts.find((a) => a.id === accountId)
  if (!stored) return {}
  if (stored.kind === 'token' && stored.token) {
    const t = decrypt(stored.token)
    // Unreadable: no token at all (the CLI then says it is signed out and the sign-in
    // recovery takes over) rather than garbage in the Authorization header.
    return t ? { CLAUDE_CODE_OAUTH_TOKEN: t } : {}
  }
  if (stored.kind === 'apikey' && stored.token) {
    const k = decrypt(stored.token)
    if (!k) return {}
    return stored.keyAuth === 'bearer' ? { ANTHROPIC_AUTH_TOKEN: k } : { ANTHROPIC_API_KEY: k }
  }
  if (stored.kind === 'home' && stored.home) {
    linkCodexHome(stored.home)
    return { CODEX_HOME: stored.home }
  }
  if (stored.kind === 'config' && stored.configDir) {
    linkClaudeConfigDir(stored.configDir)
    return { CLAUDE_CONFIG_DIR: stored.configDir }
  }
  return {}
}

/**
 * The environment a CLI process gets: `base` with the account's additions.
 *
 * An account in its own config folder must never also carry a token: Claude
 * Code takes CLAUDE_CODE_OAUTH_TOKEN over any login, so a token left in
 * Superagent's own environment would run that chat on the token's account,
 * with inference-only scopes, and the full login would be ignored in silence.
 */
export function withAccountEnv(
  base: NodeJS.ProcessEnv,
  extra: Record<string, string>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, ...extra }
  if (extra.CLAUDE_CONFIG_DIR) delete env.CLAUDE_CODE_OAUTH_TOKEN
  // An API-key account runs on that key alone: a bearer token in the environment would be
  // taken first (ANTHROPIC_AUTH_TOKEN) or muddle which account pays.
  if (extra.ANTHROPIC_API_KEY) {
    delete env.ANTHROPIC_AUTH_TOKEN
    delete env.CLAUDE_CODE_OAUTH_TOKEN
  }
  if (extra.ANTHROPIC_AUTH_TOKEN) {
    delete env.ANTHROPIC_API_KEY
    delete env.CLAUDE_CODE_OAUTH_TOKEN
  }
  return env
}

/**
 * Remember that an account is out until `until` (epoch ms; null means the
 * CLI said nothing, so the usual window is assumed).
 */
export function markLimited(accountId: string, until: number | null): number {
  const at = until && until > Date.now() ? until : Date.now() + DEFAULT_LIMIT_MS
  load().limits[accountId] = at
  save()
  return at
}

/**
 * The CLI refused this account as a whole (an organization that disabled subscription
 * access, a suspended plan): hold it out for a while and keep the reason for Settings.
 * Short, unlike a usage limit: an admin may fix it, and it is tried again then.
 */
export function markBlocked(accountId: string, reason: string): number {
  const at = markLimited(accountId, Date.now() + BLOCKED_RETRY_MS)
  load().blocked[accountId] = reason
  save()
  broadcastToWindows('accounts:changed')
  return at
}

/**
 * One model out of allowance, until the reset. A Claude model's allowance belongs to ONE account
 * (each plan has its own weekly Fable), so its mark is per account (`model:fable@<account>`).
 * It used to be one mark for the whole Mac: a single account's Fable limit put every chat picked
 * to Fable on Opus until the reset, on accounts with all their Fable left (2026-12-21, the
 * person's "Opus 5.5 · not Fable" with every account at 0% of its weekly Fable). Antigravity's
 * pools (`agy:…`) keep their own keys.
 */
export function markModelLimited(family: string, until: number | null, accountId?: string): number {
  const key = accountId && !family.startsWith('agy:') ? `model:${family}@${accountId}` : `model:${family}`
  const at = markLimited(key, until)
  if (key.includes('@')) {
    const f = load()
    f.markedAt = { ...(f.markedAt ?? {}), [key]: Date.now() }
    save()
  }
  return at
}

/**
 * Whether `family` is out on `accountId`: its own window in the account's usage numbers says
 * 100% (until the reset), or a limit message marked it and no usage read since says otherwise.
 * The old Mac-wide mark (`model:fable`, no account) is dropped: it was never true for all accounts.
 */
export function modelLimitedUntil(family: string | null, accountId?: string | null): number | null {
  if (!family) return null
  const f = load()
  if (f.limits[`model:${family}`] !== undefined && !family.startsWith('agy:')) {
    delete f.limits[`model:${family}`]
    save()
  }
  if (!accountId) return null
  const key = `model:${family}@${accountId}`
  const usage = f.usage[accountId]
  const win = usage?.windows?.find((w) => w.model === family)
  const now = Date.now()
  const full = win && win.percent >= 100 && win.resetsAt && win.resetsAt > now ? win.resetsAt : null
  const marked = limitedUntil(key)
  // Numbers read after the mark that show room left: the mark is over.
  if (marked && win && win.percent < 100 && usage.at > (f.markedAt?.[key] ?? 0)) {
    delete f.limits[key]
    if (f.markedAt) delete f.markedAt[key]
    save()
    return full
  }
  if (!marked) return full
  return Math.max(marked, full ?? 0)
}

/**
 * Whether an Antigravity shared quota pool (`'gemini'`, `'3p'`) is exhausted:
 * either marked from a runtime quota error (`model:agy:<pool>`) OR shown at 100%
 * in live `agy -p /usage` numbers. Returns the reset epoch ms, or null.
 */
export function agyPoolLimitedUntil(pool: string | null): number | null {
  if (!pool) return null
  const marked = limitedUntil(`model:agy:${pool}`)
  const fromUsage = poolExhaustedUntil(load().usage[LOGIN_ID.antigravity], pool)
  if (!marked) return fromUsage
  if (!fromUsage) return marked
  return Math.max(marked, fromUsage)
}

export function clearLimit(accountId: string): void {
  delete load().limits[accountId]
  save()
}

/** The CLI refused (or, with null, accepted again) this account's credentials. */
export function markAuth(accountId: string, reason: string | null): void {
  const f = load()
  const loginProvider = (Object.keys(LOGIN_ID) as AgentProvider[]).find(
    (p) => LOGIN_ID[p] === accountId
  )
  const loginWasDown = !reason && !!loginProvider && !logins[loginProvider]?.signedIn
  if (reason) f.auth[accountId] = reason
  else if (!(accountId in f.auth) && !loginWasDown) return
  else delete f.auth[accountId]
  if (loginWasDown && loginProvider) {
    // A turn on the CLI's own login just succeeded, so it is signed in now even if
    // the startup probe failed or said otherwise (e.g. Google verification cleared later).
    logins[loginProvider] = {
      detail:
        loginProvider === 'antigravity'
          ? antigravityLogWho() || 'Google account'
          : loginProvider === 'codex'
            ? codexHomeWho() || 'ChatGPT'
            : 'Signed in',
      signedIn: true
    }
  }
  save()
  broadcastToWindows('accounts:changed')
  if (!reason) for (const fn of restoredListeners) fn(accountId)
}

const restoredListeners: ((accountId: string) => void)[] = []
/** Called whenever an account that was refused works again (agent.ts sends the waiting chats on). */
export function onAuthRestored(fn: (accountId: string) => void): void {
  restoredListeners.push(fn)
}

/**
 * Another account of the same agent that can take a chat whose account was refused: signed in,
 * not out of allowance, the best first. The chat is moved to it (as a limit moves it). Null when
 * there is none.
 */
export function moveAfterAuthFailure(
  chatId: string,
  provider: AgentProvider,
  accountId: string
): Account | null {
  const open = listAccounts(provider).filter((a) => a.id !== accountId && usableAccount(a))
  const to = bestAccount(open) ?? open[0] ?? null
  if (!to) return null
  pinChatAccount(chatId, to.id)
  noteMoved(chatId, provider, accountId, to.id)
  return to
}

/** How credentials are checked again without a sign-in: the real one in the app, a fake in tests. */
type CredentialProbe = (accountId: string) => Promise<boolean>
let credentialProbe: CredentialProbe = async (accountId) => {
  // Another Claude process (or the person in Terminal) may have renewed the login since this
  // one started: Claude Code keeps it in the Keychain, and a CLI that started before the
  // renewal holds a refresh token that no longer works ("cannot be renewed"). A fresh token
  // there that Anthropic accepts means a new process will sign in by itself.
  const a = listAccounts('claude').find((x) => x.id === accountId)
  if (!a) return false
  const token = await claudeAccountToken(accountId)
  if (!token) return false
  return !!(await claudeUsage(token, accountId))
}
export function _setCredentialProbeForTests(fn: CredentialProbe | null): void {
  credentialProbe =
    fn ??
    (async () => {
      return false
    })
}

/** True when the account's stored sign-in works again now (renewed elsewhere). Never refreshes it. */
export async function credentialsWorkAgain(accountId: string): Promise<boolean> {
  // A test run can say what the probe finds: a file holding "ok" (COVE_E2E_AUTH_FRESH).
  const fake = process.env.COVE_E2E_AUTH_FRESH
  if (fake && (process.env.COVE_USER_DATA || process.env.VITEST)) {
    try {
      return readFileSync(fake, 'utf8').trim() === 'ok'
    } catch {
      return false
    }
  }
  try {
    return await credentialProbe(accountId)
  } catch {
    return false
  }
}

/**
 * Sign one account in again, in Superagent's sign-in window, the way it was added: the CLI's own
 * login for the login, its own config folder for a full extra login, a full login in place of a
 * setup-token (a token cannot be renewed by signing in), Codex's own home for an extra Codex.
 * On success its refusal is cleared, which sends on every chat that waited for it.
 */
export async function signInAccount(
  accountId: string,
  parent: BrowserWindow | null
): Promise<{ ok: true } | { ok: false; cancelled?: boolean; error: string }> {
  const provider = (Object.keys(LOGIN_ID) as AgentProvider[]).find((p) => LOGIN_ID[p] === accountId)
  try {
    if (provider) {
      const r = await signInAgent(provider, parent)
      if (!r.ok) return r
      await probeLogins(true)
      markAuth(accountId, null)
      return { ok: true }
    }
    const stored = load().accounts.find((a) => a.id === accountId)
    if (!stored) return { ok: false, error: 'That account is no longer here.' }
    if (stored.kind === 'config' && stored.configDir) {
      linkClaudeConfigDir(stored.configDir)
      const env = { CLAUDE_CONFIG_DIR: stored.configDir }
      const r = await signInAgent('claude', parent, {
        env,
        ...(stored.partition ? { partition: stored.partition } : {})
      })
      if (!r.ok) return r
      const who = await probeClaudeLogin(env)
      if (who && !who.signedIn)
        return { ok: false, error: 'Claude did not finish signing in. Try again.' }
      if (who?.detail) {
        stored.who = who.detail
        save()
      }
      markAuth(accountId, null)
      return { ok: true }
    }
    if (stored.kind === 'token') {
      // Signed in fully in its place: its chats move to the new login, which the waiting chats use.
      const added = await addClaudeLogin(
        stored.name,
        (env, partition) => signInAgent('claude', parent, { env, partition }),
        (env) => probeClaudeLogin(env),
        accountId
      )
      for (const w of restoredListeners) w(accountId)
      markAuth(added.id, null)
      return { ok: true }
    }
    if (stored.kind === 'apikey')
      return {
        ok: false,
        error:
          'Anthropic refused this API key. Make a new one at console.anthropic.com, remove this account and add the new key.'
      }
    if (stored.kind === 'home' && stored.home) {
      const r = await signInAgent('codex', parent, { env: { CODEX_HOME: stored.home } })
      if (!r.ok) return r
      markAuth(accountId, null)
      return { ok: true }
    }
    return {
      ok: false,
      error: 'This account cannot be signed in from here. Add it again in Settings.'
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/**
 * A result or stderr line that means the credentials were refused, not that
 * the account is out — that's `limitFromEvent`. The reason, trimmed, or null.
 */
export function authFailureFrom(text: string): string | null {
  return authFailureIn(text)
}

export function authFailureFromEvent(event: Record<string, unknown>): string | null {
  if (event.type !== 'result' || !event.is_error) return null
  const text = [event.result, ...((event.errors as unknown[]) ?? [])]
    .map((e) => (typeof e === 'string' ? e : JSON.stringify(e ?? '')))
    .join('\n')
  return authFailureFrom(text)
}

/** Signed in, not out of allowance, and its allowance known. */
function usableAccount(a: Account): boolean {
  return !a.limitedUntil && !a.needsAuth && a.detail !== 'Checking…'
}

/** Every account of every agent, in the priority order across agents. */
export function priorityList(): Account[] {
  const per = Object.fromEntries(AGENT_PROVIDERS.map((p) => [p, listAccounts(p)])) as Record<
    AgentProvider,
    Account[]
  >
  return rankAccounts(per, load().priority)
}

/** The person made that order themselves; false: each agent's accounts in turn. */
export function usesOwnPriority(): boolean {
  return !!load().priority?.length
}

/**
 * Put every account in one order across agents. Each agent's own order (and the
 * account its new chats start on) follows it. An empty list goes back to "each
 * agent in turn".
 */
export function setPriority(ids: string[]): void {
  const f = load()
  if (!ids.length) {
    delete f.priority
  } else {
    f.priority = rankAccounts(
      Object.fromEntries(AGENT_PROVIDERS.map((p) => [p, listAccounts(p)])) as Record<
        AgentProvider,
        Account[]
      >,
      ids
    ).map((a) => a.id)
    const ranked = priorityList()
    if (!f.order) f.order = {}
    for (const p of AGENT_PROVIDERS) {
      const own = perAgentOrder(ranked, p)
      if (!own.length) continue
      f.order[p] = own
      if (own[0] === LOGIN_ID[p]) delete f.defaults[p]
      else f.defaults[p] = own[0]
    }
  }
  save()
  broadcastToWindows('accounts:changed')
}

/** Remember an automatic move, keeping the agent the chat was on before the first one. */
function noteMoved(chatId: string, provider: AgentProvider, from: string, to: string): void {
  const f = load()
  const prev = f.moved[chatId]
  // Moved again from where the last move put it: still the same chain.
  f.moved[chatId] = { from: prev?.to === from ? prev.from : provider, to }
  save()
}

/**
 * Where a chat that was moved automatically should go back to now, or null: it
 * is on the best account it can have, or it was not moved (or the user moved it
 * since, which ends the arrangement).
 */
export function switchBackFor(chatId: string): Account | null {
  const f = load()
  const m = f.moved[chatId]
  if (!m) return null
  if (f.chats[chatId] !== m.to || limitMode() !== 'auto') {
    delete f.moved[chatId]
    save()
    return null
  }
  const preferred: Account[] = f.priority?.length ? priorityList() : listAccounts(m.from)
  const current = preferred.find((a) => a.id === m.to)
  // Back up the order only to an account with at least as much room as the one the
  // chat is on: a chat moved by headroom would otherwise go straight back to a
  // nearly-full account above it.
  const roomy = (a: Account): boolean =>
    usableAccount(a) &&
    (!current || !!current.limitedUntil || headroom(a.usage) >= headroom(current.usage))
  const target = switchBackTarget(preferred, m.to, roomy)
  if (!target && preferred[0]?.id === m.to) {
    // Back on the top account: nothing left to go back to.
    delete f.moved[chatId]
    save()
  }
  return target
}

/** What a window is told when a chat it shows can go back to a preferred account. */
export interface SwitchBackNotice {
  chatId: string
  provider: AgentProvider
  account: { id: string; name: string }
}

/** Every chat that can go back now; the windows move the ones they show. */
function announceSwitchBacks(): void {
  for (const chatId of Object.keys(load().moved)) {
    const to = switchBackFor(chatId)
    if (to)
      broadcastToWindows('accounts:switch-back', {
        chatId,
        provider: to.provider,
        account: { id: to.id, name: to.name }
      } satisfies SwitchBackNotice)
  }
}

/** Whether an agent has an account that is signed in and not out of allowance. */
function agentHasAllowance(p: AgentProvider): boolean {
  return listAccounts(p).some((a) => !a.limitedUntil && !a.needsAuth && a.detail !== 'Checking…')
}

/**
 * An account ran dry mid-chat. Decide what happens — move the chat now (auto)
 * or leave the choice to the user (ask) — and tell the windows either way.
 */
/** Chats that only ever run on the agent they are on (somebody else's app). */
let staysOnAgent: (chatId: string) => boolean = () => false
export function setStaysOnAgent(fn: (chatId: string) => boolean): void {
  staysOnAgent = fn
}

export function reportLimit(
  chatId: string,
  provider: AgentProvider,
  accountId: string,
  until: number | null,
  window?: string | null,
  again?: string,
  cut?: {
    again?: { text: string; images: { mediaType: string; data: string }[]; midTurn?: boolean }
    resumable: boolean
  },
  blocked?: string
): LimitNotice {
  // Pinned by hand (the Account pill, the phone): it still moves, and the note says so.
  const pinned = !!load().picked[chatId] && load().chats[chatId] === accountId
  const at = blocked ? markBlocked(accountId, blocked) : markLimited(accountId, until)
  const all = listAccounts(provider)
  const account = all.find((a) => a.id === accountId) ?? all[0]
  // Every account that can take the chat, the best one first (preferred while it has
  // room, else the most headroom).
  const open = all.filter((a) => a.id !== accountId && !a.limitedUntil)
  const best = bestAccount(open)
  const alternatives = best ? [best, ...open.filter((a) => a !== best)] : open
  // A refused account is never a question to ask: the chat moves on whatever the mode.
  const mode: LimitMode = blocked ? 'auto' : limitMode()
  let switchedTo: Account | null = null
  let switchedToAgent: AgentProvider | null = null
  let switchedToAccount: Account | null = null
  let agents: AgentProvider[]
  if (load().priority?.length) {
    // An order across agents: the next account in it, whichever agent it is.
    const next = nextInPriority(priorityList(), accountId, usableAccount)
    const stays = staysOnAgent(chatId)
    agents = next && next.provider !== provider && !stays ? [next.provider] : []
    if (mode === 'auto' && next && !(stays && next.provider !== provider)) {
      pinChatAccount(chatId, next.id)
      noteMoved(chatId, provider, accountId, next.id)
      if (next.provider === provider) switchedTo = next
      else {
        switchedToAgent = next.provider
        switchedToAccount = next
      }
    }
  } else {
    if (mode === 'auto' && alternatives.length) {
      switchedTo = alternatives[0]
      pinChatAccount(chatId, switchedTo.id)
      noteMoved(chatId, provider, accountId, switchedTo.id)
    }
    // No account of this agent left: another agent that can take the chat.
    agents =
      alternatives.length || staysOnAgent(chatId) ? [] : agentsToTry(provider, agentHasAllowance)
    switchedToAgent = mode === 'auto' && !switchedTo && agents.length ? agents[0] : null
    if (switchedToAgent) {
      // The new agent's account is the one it picks when it starts.
      const to = accountForChat(switchedToAgent, undefined)
      pinChatAccount(chatId, to.id)
      noteMoved(chatId, provider, accountId, to.id)
    }
  }
  const nothingLeft = !switchedTo && !switchedToAgent && !switchedToAccount && !alternatives.length
  const notice: LimitNotice = {
    chatId,
    provider,
    account: { id: account.id, name: account.name },
    until: at,
    window: window ?? null,
    ...(blocked ? { blocked } : {}),
    ...(again ? { again } : {}),
    resumeAt: nothingLeft ? (earliestReset(all) ?? at) : null,
    alternatives: alternatives.map((a) => ({ id: a.id, name: a.name })),
    switchedTo: switchedTo ? { id: switchedTo.id, name: switchedTo.name } : null,
    switchedToAccount: switchedToAccount
      ? { id: switchedToAccount.id, name: switchedToAccount.name }
      : null,
    mode,
    agents,
    switchedToAgent,
    ...(pinned ? { pinned: true } : {}),
    ...(cut
      ? (() => {
          const c = limitCarryOn(cut.again, cut.resumable && !switchedToAgent)
          return { carryOn: c ? { text: c.text, quiet: c.quiet } : null }
        })()
      : {})
  }
  broadcastToWindows('accounts:limit', notice)
  return notice
}

// --- what the CLIs say when they run dry -------------------------------------

/**
 * A stream-json event that means "this account is out", with the reset time
 * if the CLI gave one. Claude sends `rate_limit_event` (status rejected,
 * resetsAt in epoch seconds) ahead of the failed result; both CLIs put the
 * reason in the result text.
 */
export interface Limit {
  until: number | null
  /** "weekly limit", "5-hour limit": the window the CLI named. */
  window?: string
  /**
   * Set when only one model is out ("You've reached your Fable limit"), not the
   * account: the chat moves to the next model down rather than to another
   * account. The CLI's --fallback-model does not cover usage limits — only a
   * model that is overloaded or unavailable — so Superagent makes the move.
   */
  model?: string
  /** The account itself is refused (not out of allowance): the CLI's words. */
  blocked?: string
}

/**
 * What the CLIs say when an account cannot be used at all, however much allowance it has;
 * only another account helps. The real line (2026-12-13, an agent chat that looped on it):
 * "Your organization has disabled Claude subscription access for Claude Code · Use an
 * Anthropic API key instead, or ask your admin to enable access". Also: "This organization
 * has been disabled", "Your account does not have access to Claude Code", a cancelled or
 * suspended plan, an API balance that is gone.
 */
const ACCESS_REFUSED =
  /organi[sz]ation (?:has )?(?:been )?disabled|disabled (?:claude )?subscription access|ask your admin to enable|(?:does not|doesn't) have access to claude code|(?:subscription|plan|account) (?:has )?(?:expired|been (?:cancell?ed|suspended|disabled|deactivated))|account (?:is )?(?:suspended|disabled|deactivated)|credit balance is too low/i

/** The line that says the account is refused as a whole, or null. */
export function accessRefusalFrom(text: string): string | null {
  const m = text ? ACCESS_REFUSED.exec(text) : null
  if (!m) return null
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.toLowerCase().includes(m[0].toLowerCase()))
  // eslint-disable-next-line no-control-regex
  return (line ?? m[0]).replace(/\x1b\[[0-9;]*m/g, '').slice(0, 200)
}

/** A model limit that does not name the model: the one the session is running. */
export const CURRENT_MODEL = 'current'

const RATE_LIMIT_WINDOWS: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'weekly limit'
}

const MODEL_LIMIT_TYPES: Record<string, string> = {
  seven_day_opus: 'opus',
  seven_day_sonnet: 'sonnet',
  seven_day_overage_included: 'fable'
}

export function limitFromEvent(event: Record<string, unknown>): Limit | null {
  if (event.type === 'rate_limit_event') {
    const info = event.rate_limit_info as
      | {
          status?: string
          resetsAt?: number
          rateLimitType?: string
          overageStatus?: string
          isUsingOverage?: boolean
        }
      | undefined
    if (info?.status !== 'rejected') return null
    // The plan's window is full but extra usage (credits) carries the turn on: not a limit.
    if (creditsFrom(info.overageStatus, info.isUsingOverage)) return null
    const model = MODEL_LIMIT_TYPES[info.rateLimitType ?? '']
    const window = RATE_LIMIT_WINDOWS[info.rateLimitType ?? '']
    return {
      until: epochMs(info.resetsAt),
      ...(model ? { model } : {}),
      ...(window ? { window } : {})
    }
  }
  // The failed result, or the synthetic assistant message the CLI puts the
  // same words in.
  let text = ''
  if (event.type === 'result' && event.is_error)
    text = [event.result, ...((event.errors as unknown[]) ?? [])]
      .map((e) => (typeof e === 'string' ? e : JSON.stringify(e ?? '')))
      .join('\n')
  else if (event.type === 'assistant') {
    const msg = event.message as { model?: string; content?: { text?: string }[] } | undefined
    if (msg?.model === '<synthetic>') text = (msg.content ?? []).map((c) => c.text ?? '').join('\n')
  }
  if (!text) return null
  // Context-window / prompt-length overflow is NOT quota exhaustion: never mark
  // a model or account out of allowance, and never cycle models on it.
  if (isContextOverflowError(text)) return null
  const refused = accessRefusalFrom(text)
  if (refused) return { until: null, blocked: refused }
  const model = /reached your (fable|mythos|opus|sonnet|haiku) limit/i.exec(text)?.[1]
  if (model) return { until: null, model: model.toLowerCase() }
  // "You're out of usage credits. Switch to another model to continue.": the
  // model the chat is on, not the account (which can be far from its limit).
  // It does not say which; the session knows (CURRENT_MODEL).
  if (/switch to (another|a different) model/i.test(text))
    return { until: null, model: CURRENT_MODEL }
  // Antigravity (and the Gemini API under it): "Individual quota reached. Please upgrade
  // your subscription to increase your limits. Resets in 141h17m16s." It was not matched,
  // so the chat stopped on the error instead of moving on (2026-11-20).
  const quota =
    /quota (has been )?(reached|exceeded|exhausted)|resource[_ ]exhausted|model[_ ]capacity[_ ]exhausted|exhausted your (?:capacity|quota)|no remaining quota|upgrade your subscription to increase your limits/i.test(
      text
    )
  if (quota) {
    const resetMs = resetInMs(text)
    // Clears in a few minutes: a passing rate limit the CLI retries, not the account out.
    if (resetMs !== null && resetMs < 10 * 60_000) return null
    return { until: resetMs === null ? null : Date.now() + resetMs }
  }
  // Claude also names the exhausted window: "hit your 5-hour limit".
  // Keep this specific to allowance windows; arbitrary prose is not a limit.
  if (
    /hit your (?:(?:usage|weekly|daily|\d+[- ](?:hour|day|week)) )?limit|usage limit|out of (usage|credits)|limit reached/i.test(
      text
    )
  ) {
    // "You've hit your weekly limit · resets Nov 30 at 9pm (Europe/Berlin)": the time
    // is in the words, and with no rate_limit_event ahead of it, it is all there is.
    const window = limitWindowFrom(text)
    return { until: resetFromText(text), ...(window ? { window } : {}) }
  }
  return null
}

/**
 * Context-window / prompt-length / max-token overflow errors. Distinct from
 * usage quota exhaustion: switching models on the same long prompt would not
 * clear quota and must not mark the current model's quota pool exhausted.
 */
export function isContextOverflowError(text: string): boolean {
  return /context (?:window|length|size|limit)|prompt(?: is)? too long|too many (?:input )?tokens|maximum (?:context|input|prompt|token) (?:length|limit|size)|input token count exceeds|exceeds? (?:the )?(?:max(?:imum)? )?(?:context|token|input) (?:length|limit|window)/i.test(
    text
  )
}

/**
 * The CLI's own "you've hit your limit" message as a whole reply, never an agent's report that only
 * mentions a limit. 2026-12-01: a finished agent's short "nothing was lost to the usage limit" was
 * read as a limit stop, and the stall watcher resumed it three times; with no length cap at all, a
 * report about limits was also saved as "Waiting · usage limit". The real ones are one or two short
 * lines ("You've hit your weekly limit · resets Nov 30 at 9pm (Europe/Berlin)", "Claude AI usage
 * limit reached|1764540000", "Individual quota reached. Please upgrade … Resets in 141h17m16s.").
 */
export function isLimitReply(text: string): boolean {
  const t = (text ?? '').trim()
  if (!t || t.length > 300) return false
  // An agent's own words: a status line, markdown, several lines or several sentences.
  if (/^(?:DONE|NEEDS YOU|WAITING|READY (?:TO|FOR)|STATUS)\b/im.test(t)) return false
  if (/[`*#]|\]\(/.test(t)) return false
  if (t.split('\n').filter((l) => l.trim()).length > 2) return false
  if (t.split(/[.!?](?:\s|$)/).filter((x) => x.trim()).length > 3) return false
  // Limit words only inside quotes are someone else's ("the card says \"usage limit reached\"").
  const bare = t.replace(/"[^"]*"|“[^”]*”/g, ' ')
  return limitFromEvent({ type: 'result', is_error: true, result: bare }) !== null
}

/** "Resets in 141h17m16s" / "reset after 4 hours, 35 minutes" as milliseconds, or null. */
function resetInMs(text: string): number | null {
  const m =
    /resets?\s+(?:in|after)\s+((?:\d+\s*(?:days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])(?![a-z])[\s,]*)+)/i.exec(
      text
    )
  if (!m) return null
  const unit: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000 }
  let ms = 0
  for (const [, n, u] of m[1].matchAll(
    /(\d+)\s*(days?|hours?|hrs?|minutes?|mins?|seconds?|secs?|[dhms])(?![a-z])/gi
  ))
    ms += Number(n) * unit[u[0].toLowerCase()]
  return ms || null
}

/**
 * Whether a limit the CLI reported actually ended the turn.
 *
 * "Rejected" is about one request. With a fallback model behind it the CLI
 * carries the turn on (Fable's allowance gone, Opus takes over), and offering
 * another account then would be answering a question nobody asked. So a
 * reported limit is held until the turn's result: a failed turn means the
 * account is out; a fallback, or a turn that finished, means it is not.
 */
export class LimitGate {
  private held: Limit | null = null
  /** The limit came as the CLI's own message ("You've hit your 5-hour limit"). */
  private fromText = false
  /** Nothing but that message has been said since. */
  private lastWord = false

  hold(limit: Limit): void {
    // The first report of a turn carries the reset time; the text carries
    // which model. Keep both, whichever order they come in.
    const until = this.held?.until ?? limit.until
    const model = this.held?.model ?? limit.model
    const window = this.held?.window ?? limit.window
    const blocked = this.held?.blocked ?? limit.blocked
    this.held = {
      until,
      ...(model ? { model } : {}),
      ...(window ? { window } : {}),
      ...(blocked ? { blocked } : {})
    }
  }

  /**
   * The limit was the CLI's own message, said as an ordinary reply. A turn can
   * end on it as a success (the limit hit while a long step ran), with no failed
   * result to act on — the account was out and nothing moved the chat on, so the
   * next message went to the same account and failed again (2026-11-25).
   */
  limitSaid(): void {
    this.fromText = true
    this.lastWord = true
  }

  /** The agent said or did something real after that: the turn went on, the account is not out. */
  said(): void {
    this.lastWord = false
  }

  fellBack(): void {
    this.held = null
    this.fromText = false
    this.lastWord = false
  }

  /** The turn's result: the limit to act on, or null. Clears what was held. */
  result(event: Record<string, unknown>): Limit | null {
    const held = this.held
    const endedOnIt = this.fromText && this.lastWord
    this.held = null
    this.fromText = false
    this.lastWord = false
    if (event.type !== 'result') return null
    if (event.is_error) return held
    // A turn that "succeeded" with the limit message as its last word is out all the same.
    return held && endedOnIt ? held : null
  }
}

/** Codex's `account/rateLimits/updated`: out when a window is fully used. */
export function limitFromCodexRateLimits(
  params: Record<string, unknown>
): { until: number | null } | null {
  const limits = params.rateLimits as
    Record<string, { usedPercent?: number; resetsAt?: number } | undefined> | undefined
  if (!limits) return null
  for (const key of ['primary', 'secondary']) {
    const w = limits[key]
    if (w && typeof w.usedPercent === 'number' && w.usedPercent >= 100)
      return { until: epochMs(w.resetsAt) }
  }
  return null
}

/** Seconds or milliseconds since the epoch → milliseconds. */
export function epochMs(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null
  return value < 1e12 ? Math.round(value * 1000) : Math.round(value)
}

// --- adding accounts ------------------------------------------------------------

export const CLAUDE_TOKEN_RE = /^sk-ant-oat01-[A-Za-z0-9_-]{20,}$/
/**
 * An Anthropic key that is not a setup-token: the Console's sk-ant-api03-…, and newer kinds
 * (sk-ant-usr-…, 2026-12-18: refused by the first version of this, "still not working").
 */
export const CLAUDE_API_KEY_RE = /^sk-ant-(?!oat)[a-z]+\d*-[A-Za-z0-9_-]{20,}$/

/** A `claude setup-token` token, or an Anthropic API key (billed to its Console credits). */
export function addClaudeToken(
  name: string,
  token: string,
  keyAuth: 'x-api-key' | 'bearer' = 'x-api-key'
): Account {
  const clean = token.trim()
  const apiKey = CLAUDE_API_KEY_RE.test(clean)
  if (!apiKey && !CLAUDE_TOKEN_RE.test(clean))
    throw new Error(
      'That does not look like a Claude key: an API key starts with sk-ant- (sk-ant-api03-…, sk-ant-usr-…), a `claude setup-token` token with sk-ant-oat01-.'
    )
  const id = `claude:${randomUUID()}`
  const addedAt = Date.now()
  load().accounts.push({
    id,
    provider: 'claude',
    name: name.trim() || (apiKey ? 'API key' : 'Claude account'),
    kind: apiKey ? 'apikey' : 'token',
    addedAt,
    token: encrypt(clean),
    ...(apiKey ? { keyAuth } : {})
  })
  save()
  // Every open chat's Account menu reloads its list: without this a key added in
  // Settings stayed out of the menu of a chat opened before it (2026-12-18).
  broadcastToWindows('accounts:changed')
  return listAccounts('claude').find((a) => a.id === id)!
}

/**
 * How Anthropic takes this key, asked once with a call that runs no model (GET /v1/models):
 * as x-api-key, else as a bearer token. Refused both ways: the key is not added, with Anthropic's
 * words. No answer at all (offline): x-api-key, the Console's way.
 */
export async function keyAuthFor(
  key: string,
  get: (headers: Record<string, string>) => Promise<{ status: number; text: string }> = async (
    headers
  ) => {
    const res = await fetch('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'anthropic-version': '2023-06-01', ...headers },
      signal: AbortSignal.timeout(10_000)
    })
    return { status: res.status, text: await res.text().catch(() => '') }
  }
): Promise<'x-api-key' | 'bearer'> {
  let said = ''
  for (const [how, headers] of [
    ['x-api-key', { 'x-api-key': key }],
    ['bearer', { Authorization: `Bearer ${key}` }]
  ] as const) {
    try {
      const r = await get(headers)
      if (r.status < 400 || r.status === 429) return how
      if (r.status !== 401 && r.status !== 403) return how
      said ||= (/"message"\s*:\s*"([^"]+)"/.exec(r.text)?.[1] ?? `HTTP ${r.status}`)
    } catch {
      return 'x-api-key'
    }
  }
  throw new Error(`Anthropic refused this key: ${said}`)
}

function codexHomeRoot(): string {
  return join(process.env.COVE_USER_DATA || app.getPath('userData'), 'codex-accounts')
}

/**
 * Make `home` a Codex home that shares everything with ~/.codex except the
 * login: every entry there but auth.json is symlinked in. Safe to repeat —
 * anything ~/.codex gained since is linked next time.
 */
export function linkCodexHome(home: string, source = join(os.homedir(), '.codex')): void {
  mkdirSync(home, { recursive: true })
  if (!existsSync(source)) return
  for (const entry of readdirSync(source)) {
    if (entry === 'auth.json') continue
    const target = join(home, entry)
    if (existsSync(target)) continue
    try {
      linkPath(join(source, entry), target)
    } catch {
      // A file Codex already wrote here of its own; leave it.
    }
  }
}

/**
 * Sign a second Codex account in: `codex login` with its own CODEX_HOME opens
 * the browser and writes auth.json there when the user is through.
 */
export function addCodexAccount(name: string): Promise<Account> {
  const id = `codex:${randomUUID()}`
  const home = join(codexHomeRoot(), id.replace(':', '-'))
  linkCodexHome(home)
  return new Promise((resolve, reject) => {
    const proc = spawn(findCodex(), ['login'], {
      env: agentEnv(findCodex(), { ...process.env, CODEX_HOME: home }),
      cwd: os.homedir(),
      shell: false
    })
    let out = ''
    const fail = (why: string): void => {
      clearTimeout(timer)
      try {
        rmSync(home, { recursive: true, force: true })
      } catch {
        // best effort
      }
      reject(new Error(why))
    }
    const timer = setTimeout(() => {
      proc.kill()
      fail('The sign-in took too long. Try again.')
    }, 10 * 60_000)
    proc.stdout.on('data', (c: Buffer) => (out += c.toString('utf8')))
    proc.stderr.on('data', (c: Buffer) => (out += c.toString('utf8')))
    proc.on('error', (e) => fail(e.message))
    proc.on('exit', (code) => {
      clearTimeout(timer)
      if (code !== 0 || !existsSync(join(home, 'auth.json'))) {
        fail(
          out
            .split('\n')
            .map((l) => l.trim())
            .filter(Boolean)
            .pop() ?? 'Codex did not finish signing in.'
        )
        return
      }
      const account: StoredAccount = {
        id,
        provider: 'codex',
        name: name.trim() || 'Codex account',
        kind: 'home',
        addedAt: Date.now(),
        home
      }
      load().accounts.push(account)
      save()
      broadcastToWindows('accounts:changed')
      resolve(listAccounts('codex').find((a) => a.id === id)!)
    })
  })
}

// --- Claude accounts signed in fully, each in a config folder of its own -------

function claudeConfigRoot(): string {
  return join(process.env.COVE_USER_DATA || app.getPath('userData'), 'claude-accounts')
}

/**
 * What in ~/.claude belongs to one account and is never linked into another's
 * folder. Read from Claude Code 2.1.314, which keeps here (with
 * CLAUDE_CONFIG_DIR set, in that folder instead):
 *  - .credentials.json: the login itself when the Keychain cannot be used;
 *  - .claude.json / .config.json (and the -staging/-local/-custom-oauth
 *    variants): the global config, holding oauthAccount, the userID and the
 *    account's cached feature flags; backups/ holds copies of it;
 *  - .storage-write: the lock round writes to that account's credentials;
 *  - policy-limits.json, remote-settings.json (and their .signature/.stamp
 *    files), teams/: what the account's organisation set;
 *  - mcp-needs-auth-cache.json, mcp-discovery-cache: the account's own claude.ai
 *    connectors; statsig/, cache/ (the model list is per plan), state/,
 *    remote-control, remote, daemon, chrome, the locks and session tokens.
 * Everything else (settings, CLAUDE.md, skills, agents, commands, plugins,
 * hooks, projects/ with every transcript, history, todos) is shared, so a chat
 * resumes on any account and behaves the same on each.
 */
export const CLAUDE_NOT_SHARED = new Set([
  '.credentials.json',
  '.claude.json',
  '.claude.json.backup',
  '.config.json',
  '.storage-write',
  '.device-keys.json',
  '.session_ingress_token',
  'backups',
  'teams',
  'statsig',
  'cache',
  'state',
  'mcp-needs-auth-cache.json',
  'mcp-discovery-cache',
  'hfi-auth.json',
  'remote-control',
  'remote',
  'daemon',
  'chrome',
  'server-sessions.json',
  'usage-data',
  'stats-cache.json'
])

export function claudeEntryShared(name: string): boolean {
  if (CLAUDE_NOT_SHARED.has(name)) return false
  // The global config's per-environment twins, and the organisation's files
  // with their signatures and stamps.
  if (/^\.claude.*\.json/.test(name)) return false
  if (/^(policy-limits|remote-settings)\.json/.test(name)) return false
  if (name.endsWith('.lock')) return false
  return true
}

/**
 * Make `dir` a Claude config folder that shares everything with ~/.claude but
 * what belongs to an account (CLAUDE_NOT_SHARED): every other entry there is a
 * symlink. Safe to repeat; anything ~/.claude gained since is linked next time.
 * projects/ is made in ~/.claude first if it is missing, so the transcripts of
 * every account land in the one place.
 *
 * The global config file is not linked: it holds who is signed in, and
 * `claude auth login` writes it. The user's MCP servers in it are copied in
 * instead (syncClaudeGlobalConfig).
 */
export function linkClaudeConfigDir(
  dir: string,
  source = join(os.homedir(), '.claude'),
  globalConfig = join(os.homedir(), '.claude.json')
): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (existsSync(source)) {
    try {
      mkdirSync(join(source, 'projects'), { recursive: true })
    } catch {
      // read-only or odd; the account then keeps its own
    }
    for (const entry of readdirSync(source)) {
      if (!claudeEntryShared(entry)) continue
      const target = join(dir, entry)
      if (existsSync(target)) continue
      try {
        linkPath(join(source, entry), target)
      } catch {
        // A file Claude Code already wrote here of its own; leave it.
      }
    }
  }
  syncClaudeGlobalConfig(dir, globalConfig)
}

/** The MCP settings Claude Code keeps per project in its global config. */
const PROJECT_MCP_KEYS = [
  'mcpServers',
  'enabledMcpjsonServers',
  'disabledMcpjsonServers',
  'enableAllProjectMcpServers'
] as const

/**
 * Copy the user's MCP servers from ~/.claude.json into the account's own
 * .claude.json: the user-level ones (`mcpServers`) and each project's
 * (`projects[path].mcpServers` and its .mcp.json approvals). ~/.claude.json
 * stays the one the user edits; the account's file keeps everything else of
 * its own (oauthAccount above all). Written only when something changed.
 */
export function syncClaudeGlobalConfig(dir: string, globalConfig: string): void {
  let main: Record<string, unknown>
  try {
    main = JSON.parse(readFileSync(globalConfig, 'utf8')) as Record<string, unknown>
  } catch {
    return
  }
  const mine = join(dir, '.claude.json')
  let own: Record<string, unknown> = {}
  let before = ''
  try {
    before = readFileSync(mine, 'utf8')
    own = JSON.parse(before) as Record<string, unknown>
  } catch {
    if (before) return // there, but half-written: never overwrite what we cannot read
  }
  const next: Record<string, unknown> = { ...own }
  if (main.mcpServers && typeof main.mcpServers === 'object') next.mcpServers = main.mcpServers
  else delete next.mcpServers
  const mainProjects = (main.projects ?? {}) as Record<string, Record<string, unknown>>
  if (mainProjects && typeof mainProjects === 'object') {
    const projects = { ...((own.projects ?? {}) as Record<string, Record<string, unknown>>) }
    for (const [path, p] of Object.entries(mainProjects)) {
      if (!p || typeof p !== 'object') continue
      const picked = Object.fromEntries(
        PROJECT_MCP_KEYS.filter((k) => p[k] !== undefined).map((k) => [k, p[k]])
      )
      if (!Object.keys(picked).length && !projects[path]) continue
      projects[path] = { ...projects[path], ...picked }
    }
    next.projects = projects
  }
  const text = JSON.stringify(next, null, 2)
  if (before && JSON.stringify(own, null, 2) === text) return
  const tmp = `${mine}.superagent-${process.pid}`
  writeFileSync(tmp, text, { mode: 0o600 })
  renameSync(tmp, mine)
}

/**
 * The Keychain item Claude Code keeps a config folder's login in. Read from
 * 2.1.314: "Claude Code-credentials", and with CLAUDE_CONFIG_DIR set, "-" and
 * the first 8 hex characters of the SHA-256 of that path exactly as given
 * (NFC), not resolved. The item's account is $USER.
 */
export function claudeCredentialService(configDir: string): string {
  const hash = createHash('sha256').update(configDir.normalize('NFC')).digest('hex').slice(0, 8)
  return `Claude Code-credentials-${hash}`
}

/** $USER as Claude Code names the Keychain item's account. */
function keychainAccount(): string {
  let user: string
  try {
    user = process.env.USER || os.userInfo().username
  } catch {
    user = 'claude-code-user'
  }
  return /^[a-zA-Z0-9._-]+$/.test(user) ? user : 'claude-code-user'
}

/** The Keychain as accounts.ts uses it; a fake in tests. */
export interface Keychain {
  read(service: string, account: string): Promise<string>
  remove(service: string, account: string): Promise<void>
}

/** The real one; a test instance of the app never opens it (see liveUsage). */
const realKeychain: Keychain = {
  read: async (service, account) =>
    liveUsage()
      ? run('/usr/bin/security', ['find-generic-password', '-a', account, '-s', service, '-w'])
      : '',
  remove: async (service, account) => {
    // Never the main login's item: only an account folder's has a suffix.
    if (!liveUsage() || service === 'Claude Code-credentials') return
    await run('/usr/bin/security', ['delete-generic-password', '-a', account, '-s', service])
  }
}
let keychain: Keychain = realKeychain

/** Tests: a Keychain of their own. */
export function _setKeychainForTests(k: Keychain | null): void {
  keychain = k ?? realKeychain
}

/**
 * The access token in a stored Claude login, while it is still good. Claude
 * Code writes it as JSON, which `security -w` prints as is, or as hex when it
 * would not print.
 */
export function accessTokenFrom(raw: string, now = Date.now()): string | null {
  let text = raw.trim()
  if (!text) return null
  if (/^[0-9a-f]+$/i.test(text) && text.length % 2 === 0)
    text = Buffer.from(text, 'hex').toString('utf8')
  try {
    const o = (JSON.parse(text) as { claudeAiOauth?: { accessToken?: string; expiresAt?: number } })
      .claudeAiOauth
    if (!o?.accessToken) return null
    if (o.expiresAt && o.expiresAt < now + 60_000) return null
    return o.accessToken
  } catch {
    return null
  }
}

/**
 * The access token of an account signed in in its own config folder: its
 * Keychain item, else the .credentials.json Claude Code falls back to. Like
 * the main login's, never refreshed from here: refreshing hands out a new
 * refresh token and the one Claude Code holds would stop working.
 */
export async function claudeConfigToken(configDir: string): Promise<string | null> {
  const fromKeychain = accessTokenFrom(
    await keychain.read(claudeCredentialService(configDir), keychainAccount()).catch(() => '')
  )
  if (fromKeychain) return fromKeychain
  try {
    return accessTokenFrom(readFileSync(join(configDir, '.credentials.json'), 'utf8'))
  } catch {
    return null
  }
}

/** How a sign-in is run: agent-signin.ts in the app, a fake in tests. */
export type ClaudeSignIn = (
  env: Record<string, string>,
  partition: string
) => Promise<{ ok: true } | { ok: false; cancelled?: boolean; error: string }>
/** Who a config folder is signed in as: `claude auth status` in the app. */
export type ClaudeWhoAmI = (env: Record<string, string>) => Promise<LoginState | null>

/**
 * Sign another Claude account in fully: `claude auth login` with a config
 * folder of its own, in Superagent's sign-in window. Named after who signed in
 * ("campaigns@songpush.com · Max plan") unless a name was given.
 *
 * With `replaces`, a token account of the same person is swapped for it: its
 * chats move to the new one, as does its place as the default, and the token
 * is forgotten. Nothing is left behind when the sign-in does not finish.
 */
export async function addClaudeLogin(
  name: string,
  signIn: ClaudeSignIn,
  whoAmI: ClaudeWhoAmI,
  replaces?: string
): Promise<Account> {
  const id = `claude:${randomUUID()}`
  const configDir = join(claudeConfigRoot(), id.replace(':', '-'))
  const env = { CLAUDE_CONFIG_DIR: configDir }
  // A jar of its own, new and empty: the main one is signed in to claude.ai as
  // the main account and would hand that one straight back.
  const partition = `persist:claude-${id.slice('claude:'.length)}`
  const forget = async (): Promise<void> => {
    await keychain.remove(claudeCredentialService(configDir), keychainAccount()).catch(() => {})
    clearJar(partition)
    try {
      rmSync(configDir, { recursive: true, force: true })
    } catch {
      // best effort
    }
  }
  try {
    linkClaudeConfigDir(configDir)
    const res = await signIn(env, partition)
    if (!res.ok) throw new Error(res.error)
    const who = await whoAmI(env)
    if (!who?.signedIn) throw new Error('Claude did not finish signing in. Try again.')
    const email = who.detail.split(' · ')[0]
    const main = logins.claude
    if (email && main?.signedIn && main.detail.split(' · ')[0] === email)
      throw new Error(`${email} is already your Claude login.`)
    const f = load()
    if (email && f.accounts.some((a) => a.kind === 'config' && a.who?.split(' · ')[0] === email))
      throw new Error(`${email} is already added.`)
    const old = replaces ? f.accounts.find((a) => a.id === replaces) : undefined
    f.accounts.push({
      id,
      provider: 'claude',
      name: name.trim() || old?.name || email || 'Claude account',
      kind: 'config',
      addedAt: Date.now(),
      configDir,
      who: who.detail,
      partition
    })
    if (old) moveAccount(old.id, id)
    save()
    broadcastToWindows('accounts:changed')
    return listAccounts('claude').find((a) => a.id === id)!
  } catch (e) {
    await forget()
    throw e
  }
}

/**
 * Hand everything of one account to another (a token account signed in fully):
 * the chats on it, its place as the default, then forget it.
 */
function moveAccount(from: string, to: string): void {
  const f = load()
  for (const [chatId, acct] of Object.entries(f.chats)) if (acct === from) {
    f.chats[chatId] = to
    countSet(f, chatId)
  }
  for (const p of Object.keys(f.defaults) as AgentProvider[])
    if (f.defaults[p] === from) f.defaults[p] = to
  if (f.order) {
    for (const p of Object.keys(f.order) as AgentProvider[]) {
      if (f.order[p]) {
        f.order[p] = f.order[p]!.map((id) => (id === from ? to : id))
      }
    }
  }
  f.accounts = f.accounts.filter((a) => a.id !== from)
  delete f.limits[from]
  delete f.auth[from]
  delete f.usage[from]
}

export function removeAccount(id: string): void {
  const f = load()
  const stored = f.accounts.find((a) => a.id === id)
  if (!stored) return
  f.accounts = f.accounts.filter((a) => a.id !== id)
  delete f.limits[id]
  for (const [chatId, acct] of Object.entries(f.chats))
    if (acct === id) {
      delete f.chats[chatId]
      delete f.picked[chatId]
      countSet(f, chatId)
    }
  if (f.defaults[stored.provider] === id) delete f.defaults[stored.provider]
  if (f.order?.[stored.provider]) {
    f.order[stored.provider] = f.order[stored.provider]!.filter((x) => x !== id)
    if (f.order[stored.provider]!.length > 0) {
      const top = f.order[stored.provider]![0]
      if (top === LOGIN_ID[stored.provider]) delete f.defaults[stored.provider]
      else f.defaults[stored.provider] = top
    } else {
      delete f.order[stored.provider]
    }
  }
  // The folder holds symlinks into ~/.codex or ~/.claude: rm removes the links,
  // never what they point at.
  for (const folder of [stored.home, stored.configDir]) {
    if (!folder) continue
    try {
      rmSync(folder, { recursive: true, force: true })
    } catch {
      // best effort
    }
  }
  if (stored.configDir)
    void keychain
      .remove(claudeCredentialService(stored.configDir), keychainAccount())
      .catch(() => {})
  if (stored.partition) clearJar(stored.partition)
  if (stored.kind === 'apikey') dropKeySpend(id)
  save()
  broadcastToWindows('accounts:changed')
}

/** Sign an account's sign-in window out of everything: its cookies go with it. */
function clearJar(partition: string): void {
  try {
    void session?.fromPartition(partition).clearStorageData()
  } catch {
    // no session to clear (tests), or already gone
  }
}

// --- the CLIs' own logins, by name -----------------------------------------------

/** "campaigns@songpush.com · Max" from `claude auth status`; signedIn false when it says so. */
export function probeClaudeLogin(env?: Record<string, string>): Promise<LoginState | null> {
  return new Promise((resolve) => {
    let out = ''
    let proc: ReturnType<typeof spawn>
    try {
      proc = spawn(findClaude(), ['auth', 'status'], {
        cwd: os.homedir(),
        shell: false,
        ...(env ? { env: withAccountEnv(agentEnv(findClaude()), env) } : {})
      })
    } catch {
      return resolve(null)
    }
    const timer = setTimeout(() => {
      proc.kill()
      resolve(null)
    }, 15_000)
    proc.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')))
    proc.on('error', () => resolve(null))
    proc.on('exit', () => {
      clearTimeout(timer)
      try {
        const j = JSON.parse(out) as {
          email?: string
          subscriptionType?: string
          loggedIn?: boolean
        }
        if (!j.loggedIn) return resolve({ detail: '', signedIn: false })
        const plan = j.subscriptionType
          ? `${j.subscriptionType[0].toUpperCase()}${j.subscriptionType.slice(1)} plan`
          : ''
        resolve({ detail: [j.email, plan].filter(Boolean).join(' · '), signedIn: true })
      } catch {
        resolve(null)
      }
    })
  })
}

/** Who a Codex home (CODEX_HOME, or ~/.codex) is signed in as; '' when unknown. */
function codexHomeWho(home?: string): string {
  try {
    const dir = home || process.env.CODEX_HOME || join(os.homedir(), '.codex')
    return codexWho(readFileSync(join(dir, 'auth.json'), 'utf8'))
  } catch {
    return ''
  }
}

/** The account Antigravity's last run signed in with, from its log; '' when unknown. */
function antigravityLogWho(): string {
  try {
    return antigravityWho(
      readFileSync(join(os.homedir(), '.gemini', 'antigravity-cli', 'cli.log'), 'utf8')
    )
  } catch {
    return ''
  }
}

/** "Logged in using ChatGPT" from `codex login status`; signedIn false on "Not logged in". */
function probeCodexLogin(): Promise<LoginState | null> {
  return new Promise((resolve) => {
    let out = ''
    let proc: ReturnType<typeof spawn>
    try {
      proc = spawn(findCodex(), ['login', 'status'], {
        cwd: os.homedir(),
        env: agentEnv(findCodex()),
        shell: false
      })
    } catch {
      return resolve(null)
    }
    const timer = setTimeout(() => {
      proc.kill()
      resolve(null)
    }, 15_000)
    proc.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')))
    proc.stderr?.on('data', (c: Buffer) => (out += c.toString('utf8')))
    proc.on('error', () => resolve(null))
    proc.on('exit', () => {
      clearTimeout(timer)
      const line = out.trim().split('\n')[0]?.trim() ?? ''
      if (/not logged in/i.test(line)) return resolve({ detail: '', signedIn: false })
      if (/logged in/i.test(line))
        return resolve({
          detail: codexHomeWho() || line.replace(/^Logged in (using|with) /i, ''),
          signedIn: true
        })
      resolve(null)
    })
  })
}

/**
 * Antigravity has no "who am I" command, but `agy models` only answers for a
 * signed-in account: a list on stdout, or "Please sign in" and a non-zero exit.
 */
function probeAntigravityLogin(): Promise<LoginState | null> {
  return new Promise((resolve) => {
    let out = ''
    let err = ''
    let proc: ReturnType<typeof spawn>
    try {
      proc = spawn(findAgy(), ['models'], {
        cwd: os.homedir(),
        env: agentEnv(findAgy()),
        shell: false
      })
    } catch {
      return resolve(null)
    }
    const timer = setTimeout(() => {
      proc.kill()
      resolve(null)
    }, 15_000)
    proc.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')))
    proc.stderr?.on('data', (c: Buffer) => (err += c.toString('utf8')))
    proc.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    proc.on('exit', (code) => {
      clearTimeout(timer)
      if (
        /verify your account|not eligible|eligibility check|sign ?in|not logged in|authenticat/i.test(
          err
        )
      )
        return resolve({ detail: '', signedIn: false })
      if (code === 0 && out.trim()) {
        seedAgyModels(out)
        return resolve({ detail: antigravityLogWho() || 'Google account', signedIn: true })
      }
      resolve(null)
    })
  })
}

let probed: Promise<void> | null = null
/**
 * Ask each CLI who it is signed in as — once, or again with `force`.
 *
 * Each answer is kept, and the windows told, as it lands. The three are not
 * equally quick: `claude auth status` answers in a tenth of a second and
 * `agy models` can take six, and waiting for all of them kept every account
 * off the screen until the slowest agent had spoken.
 */
export function probeLogins(force = false): Promise<void> {
  if (!probed || force) {
    const land =
      (provider: AgentProvider) =>
      (state: LoginState | null): void => {
        if (!state) return
        logins[provider] = state
        broadcastToWindows('accounts:changed')
      }
    probed = Promise.all([
      probeClaudeLogin().then(land('claude')),
      probeCodexLogin().then(land('codex')),
      probeAntigravityLogin().then(land('antigravity'))
    ]).then(() => undefined)
  }
  return probed
}

// --- how much of each allowance is used ----------------------------------------

/**
 * Remember what an account last said about its allowance. Called from every
 * Claude turn and every Codex rate-limit update, so it only tells the windows
 * when a number they would show has moved.
 */
export function recordUsage(accountId: string, usage: Usage): void {
  const f = load()
  const before = f.usage[accountId]
  // A model's own window is only reported on a turn of that model (Fable's
  // comes back on a Fable request), so a turn on another model would wipe it.
  // Keep it until it starts over or is read again.
  // The same for the account's own windows: a report that names only the weekly
  // window (an older CLI's warning, a header read) said nothing about the 5-hour one.
  // Dropping it, and then the mark, sent chats back to an account that was out until
  // 9:20pm (2026-11-29). A window is kept until its own reset.
  const kept = (before?.windows ?? []).filter(
    (w) =>
      !usage.complete &&
      !!w.resetsAt &&
      w.resetsAt > usage.at &&
      !usage.windows.some((n) => n.label === w.label)
  )
  if (kept.length) usage = { ...usage, windows: [...usage.windows, ...kept] }
  // Whether extra usage is on is said now and then (a rate-limit event, the usage endpoint):
  // a report that says nothing keeps what was said last.
  const saidCredits = usage.credits
  if (saidCredits === undefined && before?.credits !== undefined)
    usage = { ...usage, credits: before.credits }
  f.usage[accountId] = usage
  // Extra usage on, said just now: a mark from a full window is stale, the credits pay for the
  // turns. A refusal of the account as a whole (blocked) stays.
  if (saidCredits === true && f.limits[accountId] && !f.blocked[accountId]) {
    delete f.limits[accountId]
    broadcastToWindows('accounts:changed')
  }
  // Fresh numbers with every allowance below its limit: whatever mark says the
  // account is out is stale. A mark that outlived its reason (set to the
  // weekly reset when only the 5-hour window had run out) kept the account
  // unpickable for days with 0% of its 5-hour allowance used. A model's own
  // week does not count: running that out moves a chat to another model.
  const counted = usage.windows.filter((w) => !w.model)
  const pooled = counted.filter((w) => !!w.pool)
  if (pooled.length > 0 && pooled.length === counted.length) {
    // Pooled account (Antigravity): clear stale per-pool marks whose live windows are below 100%,
    // and clear a stale whole-account mark whenever at least one pool has allowance left.
    const pools = new Set(pooled.map((w) => w.pool!))
    let anyPoolOpen = false
    for (const pool of pools) {
      const ws = pooled.filter((w) => w.pool === pool)
      if (ws.every((w) => w.percent < 100)) {
        anyPoolOpen = true
        delete f.limits[`model:agy:${pool}`]
      }
    }
    if (f.limits[accountId] && anyPoolOpen) {
      delete f.limits[accountId]
      broadcastToWindows('accounts:changed')
    }
  } else if (
    f.limits[accountId] &&
    (counted.length > 0 || usage.complete) &&
    counted.every((w) => w.percent < 100)
  ) {
    delete f.limits[accountId]
    broadcastToWindows('accounts:changed')
  }
  save()
  const shown = (u: Usage | undefined): string =>
    JSON.stringify(u?.windows.map((w) => [w.label, w.percent, w.resetsAt]) ?? null)
  if (shown(before) !== shown(usage) || before?.credits !== usage.credits)
    broadcastToWindows('accounts:changed')
}

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) =>
    execFile(cmd, args, { timeout: 5000 }, (err, stdout) => resolve(err ? '' : stdout.trim()))
  )

/**
 * The access token of Claude's own login, as Claude Code keeps it in the
 * keychain. Only while it is still good: it is never refreshed from here —
 * refreshing hands out a new refresh token, and the one Claude Code holds
 * would stop working, which signs it out.
 */
async function claudeLoginToken(): Promise<string | null> {
  if (!liveUsage()) return null
  const raw = await run('/usr/bin/security', [
    'find-generic-password',
    '-s',
    'Claude Code-credentials',
    '-w'
  ])
  return accessTokenFrom(raw)
}

/** Which windows Anthropic last named for each account, to log only a change. */
const reportedWindows = new Map<string, string>()

/**
 * Note in the app's log which usage windows Anthropic sent for an account (their
 * names only, never a token or a number), once per change. Some accounts come
 * back with no 5-hour window at all; this is how to tell why from the outside.
 */
function noteWindows(who: string, source: string, body: unknown): void {
  if (!body || typeof body !== 'object') return
  const named = Object.entries(body as Record<string, unknown>)
    .filter(([, v]) => v !== null && v !== undefined)
    .map(([k]) => k)
    .sort()
    .join(',')
  const line = `${source}: ${named || '(nothing)'}`
  if (reportedWindows.get(who) === line) return
  reportedWindows.set(who, line)
  healthLog(`usage windows ${who} ${line}`)
}

/** Ask Anthropic what `/usage` would say for this token; null if it will not. */
async function claudeUsage(token: string, who = 'claude:login'): Promise<Usage | null> {
  try {
    const res = await fetch('https://api.anthropic.com/api/oauth/usage', {
      headers: { Authorization: `Bearer ${token}`, 'anthropic-beta': 'oauth-2025-04-20' },
      signal: AbortSignal.timeout(10_000)
    })
    // A setup-token may not be allowed to ask: its numbers come from its turns.
    if (!res.ok) {
      noteWindows(who, `oauth/usage ${res.status}`, {})
      return null
    }
    const body: unknown = await res.json()
    noteWindows(who, 'oauth/usage', body)
    return usageFromClaudeApi(body)
  } catch {
    return null
  }
}

/** How old a token account's numbers may be before it is asked again. */
const PROBE_EVERY_MS = 10 * 60_000

/**
 * A token from `claude setup-token` may run the model and nothing else, so it
 * cannot be asked for its usage — but every answer says it in its headers. One
 * message, one token out: a few dozen tokens of the
 * account's allowance, which is why it is only done when the numbers are
 * missing or old. An account that is out answers 429 with the same headers.
 */
async function claudeUsageByMessage(token: string): Promise<Usage | null> {
  // Asked on Fable first: its answer carries Fable's own week as well as the
  // account's. A plan without Fable, or an answer with no numbers, asks Haiku.
  for (const model of ['claude-fable-5-1', 'claude-haiku-4-5-20251001']) {
    const u = await claudeUsageAsking(token, model)
    if (u) return u
  }
  return null
}

async function claudeUsageAsking(token: string, model: string): Promise<Usage | null> {
  try {
    const res = await fetch('https://api.anthropic.com/v1/messages?beta=true', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        // What a subscription token is for; without it the request is refused.
        system: [
          { type: 'text', text: "You are Claude Code, Anthropic's official CLI for Claude." }
        ],
        messages: [{ role: 'user', content: 'hi' }]
      }),
      signal: AbortSignal.timeout(15_000)
    })
    return usageFromClaudeHeaders((name) => res.headers.get(name))
  } catch {
    return null
  }
}

/** Antigravity's own /usage, as JSON. No model call, so free to ask. */
function antigravityUsage(): Promise<Usage | null> {
  return new Promise((resolve) => {
    let out = ''
    let proc: ReturnType<typeof spawn>
    try {
      proc = spawn(findAgy(), ['-p', '/usage', '--output-format', 'json'], {
        cwd: os.homedir(),
        env: agentEnv(findAgy()),
        shell: false
      })
    } catch {
      return resolve(null)
    }
    const timer = setTimeout(() => {
      proc.kill()
      resolve(null)
    }, 20_000)
    proc.stdout?.on('data', (c: Buffer) => (out += c.toString('utf8')))
    proc.on('error', () => {
      clearTimeout(timer)
      resolve(null)
    })
    proc.on('exit', () => {
      clearTimeout(timer)
      try {
        resolve(usageFromAntigravity(JSON.parse(out)))
      } catch {
        resolve(null)
      }
    })
  })
}

/** Ask a Codex account's own server, briefly, for its rate limits. */
async function codexUsage(env: Record<string, string>): Promise<Usage | null> {
  const client = new CodexClient({ ...process.env, ...env })
  const timer = setTimeout(() => client.stop(), 15_000)
  try {
    await client.start(app.getVersion())
    const res = await client.request('account/rateLimits/read', {})
    return usageFromCodex(res.rateLimits)
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    client.stop()
  }
}

let usageRead: { at: number; done: Promise<void> } | null = null

/** A test instance never reads the real keychain or starts the real Codex,
 *  unless it asks to (COVE_E2E_USAGE=1, to see the real numbers). */
const liveUsage = (): boolean => !process.env.COVE_USER_DATA || process.env.COVE_E2E_USAGE === '1'

/**
 * Read every account's allowance now, where it can be asked: Claude's login,
 * any Claude token Anthropic will answer for, and every Codex account. At most
 * once a minute; Settings asks on opening.
 */
export function refreshUsage(force = false): Promise<void> {
  if (usageRead && !force && Date.now() - usageRead.at < 60_000) return usageRead.done
  const jobs: Promise<void>[] = []
  const put = (id: string, u: Usage | null): void => {
    if (u) recordUsage(id, u)
  }
  jobs.push(
    claudeLoginToken().then(async (t) => put(LOGIN_ID.claude, t ? await claudeUsage(t) : null))
  )
  for (const a of load().accounts) {
    if (a.provider === 'claude' && a.kind === 'token' && a.token && liveUsage()) {
      const token = decrypt(a.token)
      if (!token) continue
      const known = load().usage[a.id]
      const fresh = known && Date.now() - known.at < PROBE_EVERY_MS
      jobs.push(
        claudeUsage(token, a.id).then(async (u) =>
          put(a.id, u ?? (fresh ? null : await claudeUsageByMessage(token)))
        )
      )
    }
    // A full login may ask for its usage, as the main one does.
    if (a.provider === 'claude' && a.kind === 'config' && a.configDir && liveUsage()) {
      const dir = a.configDir
      jobs.push(
        claudeConfigToken(dir).then(async (t) => put(a.id, t ? await claudeUsage(t, a.id) : null))
      )
    }
  }
  if (logins.antigravity?.signedIn !== false && liveUsage())
    jobs.push(antigravityUsage().then((u) => put(LOGIN_ID.antigravity, u)))
  if (logins.codex?.signedIn !== false && liveUsage()) {
    jobs.push(codexUsage({}).then((u) => put(LOGIN_ID.codex, u)))
    for (const a of load().accounts.filter((x) => x.provider === 'codex' && x.home))
      jobs.push(codexUsage(accountEnv(a.id)).then((u) => put(a.id, u)))
  }
  const done = Promise.all(jobs).then(() => undefined)
  usageRead = { at: Date.now(), done }
  return done
}

export function registerAccountsIpc(): void {
  setupKeySpend(process.env.COVE_USER_DATA || app.getPath('userData'), () =>
    broadcastToWindows('accounts:changed')
  )
  // Limits end at a time, not on an event: look once a minute for chats that can go back.
  setInterval(() => {
    announceSwitchBacks()
    // A plan upgrade can remove a window before its old reset time. Blocked
    // Codex accounts have no running turns to send fresh rate-limit events.
    if (listAccounts('codex').some((account) => account.limitedUntil)) {
      void refreshUsage()
        .then(announceSwitchBacks)
        .catch(() => undefined)
    }
  }, 60_000).unref?.()
  ipcMain.handle('accounts:list', async (_e, recheck?: boolean) => {
    // Asked to re-check, the answer waits for the checks. Otherwise the list
    // goes back at once — a login not heard from yet says "Checking…" — and
    // each check announces itself when it lands (see probeLogins).
    const probing = probeLogins(recheck === true)
    if (recheck === true) await probing
    return {
      claude: listAccounts('claude'),
      codex: listAccounts('codex'),
      antigravity: listAccounts('antigravity'),
      mode: limitMode(),
      order: accountOrder()
    }
  })
  // Settings opening: read the allowances, then the list says what they are.
  ipcMain.handle('accounts:refresh-usage', (_e, force?: boolean) => refreshUsage(force === true))
  ipcMain.handle('accounts:add-claude', async (_e, name: string, token: string) => {
    const clean = (token ?? '').trim()
    if (!CLAUDE_API_KEY_RE.test(clean)) return addClaudeToken(name, clean)
    return addClaudeToken(name, clean, await keyAuthFor(clean))
  })
  ipcMain.handle('accounts:add-codex', (_e, name: string) => addCodexAccount(name))
  // Another Claude account, signed in fully in Superagent's sign-in window; or
  // a token account of the same person signed in fully (`replaces`).
  ipcMain.handle('accounts:add-claude-login', (e, name: string, replaces?: string) =>
    addClaudeLogin(
      name,
      (env, partition) =>
        signInAgent('claude', BrowserWindow.fromWebContents(e.sender), { env, partition }),
      (env) => probeClaudeLogin(env),
      replaces
    )
  )
  // "Sign in" on a chat's expired-sign-in card, the agent's card, Settings and the phone.
  ipcMain.handle('accounts:sign-in', (e, id: string) =>
    signInAccount(String(id), BrowserWindow.fromWebContents(e.sender))
  )
  ipcMain.handle('accounts:set-default', (_e, provider: AgentProvider, id: string) =>
    setDefaultAccount(provider, id)
  )
  ipcMain.handle('accounts:reorder', (_e, provider: AgentProvider, ids: string[]) =>
    reorderAccounts(provider, ids)
  )
  ipcMain.handle('accounts:priority', () => ({
    custom: usesOwnPriority(),
    list: priorityList()
  }))
  ipcMain.handle('accounts:set-priority', (_e, ids: string[]) =>
    setPriority(Array.isArray(ids) ? ids.filter((x) => typeof x === 'string') : [])
  )
  ipcMain.handle('accounts:remove', (_e, id: string) => removeAccount(id))
  ipcMain.handle('accounts:set-order', (_e, order: AccountOrder) => setAccountOrder(order))
  ipcMain.handle('accounts:set-mode', (_e, mode: LimitMode) => setLimitMode(mode))
  ipcMain.handle('accounts:switch', (_e, chatId: string, id: string) => {
    pinChatAccount(chatId, id)
    // The chat's Account pill says which one it is on.
    broadcastToWindows('accounts:changed')
  })
  ipcMain.handle('accounts:for-chat', (_e, provider: AgentProvider, chatId: string) =>
    accountForChat(provider, chatId)
  )
  // Picked by hand from the chat's Account pill: the chat goes to it, and a
  // pick is announced like any other change so every pill redraws.
  ipcMain.handle('accounts:pick', (_e, chatId: string, id: string) => {
    pickChatAccount(chatId, id)
    // Picked by hand: the chat goes to it. A mark saying the account is out
    // used to override the pick in silence (accountForChat skips a limited
    // account), so the click did nothing. If it really is out, the CLI says
    // so on the next turn and the usual move to another account follows.
    clearLimit(id)
    broadcastToWindows('accounts:changed')
  })
}

/** What connectors.ts needs to know of a Claude account: where it lives. */
export function claudeAccountPlace(
  accountId: string
): { kind: AccountKind; configDir?: string; partition?: string } | null {
  if (accountId === LOGIN_ID.claude) return { kind: 'login', partition: 'persist:agent-signin' }
  const a = load().accounts.find((x) => x.id === accountId && x.provider === 'claude')
  return a ? { kind: a.kind, configDir: a.configDir, partition: a.partition } : null
}

/** A Claude account's access token, where one can be read (login and config). */
export async function claudeAccountToken(accountId: string): Promise<string | null> {
  const place = claudeAccountPlace(accountId)
  if (!place) return null
  if (place.kind === 'login') return claudeLoginToken()
  if (place.kind === 'config' && place.configDir && liveUsage())
    return claudeConfigToken(place.configDir)
  return null
}

/** Tests: forget the cached file so the next call re-reads it. */
export function _resetAccountsForTests(): void {
  file = null
  for (const p of Object.keys(logins) as AgentProvider[]) delete logins[p]
}

/** What a CLI says about its own login, without asking it. */
export function _setLoginForTests(provider: AgentProvider, state: LoginState | null): void {
  if (state) logins[provider] = state
  else delete logins[provider]
}
