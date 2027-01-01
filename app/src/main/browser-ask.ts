/**
 * Whether the agent's browser_use('yours') may move a conversation to the
 * user's own browser (Brave, Chrome, Edge).
 *
 * The agent switches by itself when a site needs the person's sign-ins (no saved
 * login fits, the built-in pane is signed out) and leaves one quiet line in the
 * chat ("Switched to Brave for namecheap.com"); the Browser setting follows, and the
 * person can switch back. Never "NEEDS YOU: switch the pill" (the person, 2026-12-12:
 * "agent should be able to switch the browser!"). Two things still keep it where it
 * is: the person said the page is open here in the pane, or said not to use their
 * browser.
 *
 * Pure: no Electron, so the decision and the words are unit-tested as they are.
 */

import { isSystemNotice } from '../shared/system-notice'

/** How long a permission-style gate on the browser waits (hooks.ts). */
export const ASK_TIMEOUT_MS = 120_000

export type BrowserUseDecision =
  /** This conversation is on the user's browser already (the pill, or an earlier switch). */
  | 'already'
  /** The user pointed at the built-in pane ("it's open in the superagent browser"): stay. */
  | 'pane'
  /** The user said not to use their browser: stay. */
  | 'refused'
  /** The wording is ambiguous: ask through the existing permission card. */
  | 'ask'
  /** Switch now. */
  | 'switch'

const browserPreferences = new Map<string, string>()
const unclearRequests = new Map<string, boolean>()
const preferenceVersions = new Map<string, number>()
export function browserPreferenceVersion(chatId: string): number { return preferenceVersions.get(chatId) ?? 0 }
function changedPreference(chatId: string): void { preferenceVersions.set(chatId, browserPreferenceVersion(chatId) + 1) }
function setUnclear(chatId: string, value: boolean): void {
  unclearRequests.set(chatId, value)
  preferenceStore?.set(`browserClarification:${chatId}`, value ? 'yes' : 'no')
}
export function browserNeedsClarification(chatId: string | null): boolean {
  return !!chatId && (unclearRequests.get(chatId) ?? (preferenceStore?.get(`browserClarification:${chatId}`) === 'yes'))
}
let preferenceStore: { get: (key: string) => string | null | undefined; set: (key: string, value: string) => void } | undefined
/** Wired to the store at startup; restrictions survive a Superagent restart too. */
export function setBrowserPreferenceStore(store: typeof preferenceStore): void { preferenceStore = store }
const preferenceKey = (chatId: string): string => `browserPreference:${chatId}`
function savedPreference(chatId: string): string | undefined {
  const saved = preferenceStore?.get(preferenceKey(chatId))
  return saved === 'refused' ? "Don't use my browser" : saved === 'pane' ? 'Stay in the built-in browser' : saved === 'yours' ? 'Use my browser' : undefined
}
/** A standing refusal/pane request survives unrelated messages, until an explicit contrary choice. */
export function browserPreference(chatId: string | null): string | undefined {
  return chatId ? browserPreferences.get(chatId) ?? savedPreference(chatId) ?? lastUserMessage(chatId) : undefined
}
export function clearBrowserPreference(chatId: string): void {
  changedPreference(chatId)
  setUnclear(chatId, false)
  browserPreferences.set(chatId, 'Use my browser')
  preferenceStore?.set(preferenceKey(chatId), 'yours')
}

export function noteBuiltinBrowserChoice(chatId: string): void {
  changedPreference(chatId)
  setUnclear(chatId, false)
  browserPreferences.set(chatId, 'Stay in the built-in browser')
  preferenceStore?.set(preferenceKey(chatId), 'pane')
}

export function decideBrowserUse(o: {
  /** This conversation's browser now: 'builtin' or the user's. */
  current: string
  /** The user's last message in this conversation, if one is known. */
  lastUserText: string | undefined
}): BrowserUseDecision {
  const t = o.lastUserText
  if (t && classifyBrowserRequest(t) === 'unclear') return 'ask'
  // Refusal anywhere in the message wins.
  if (t && userAskedForTheirBrowser(t)) return 'switch'
  // "It's open in the superagent browser", "you are logged in here": the pane has it.
  if (t && userPointedAtPane(t)) return 'pane'
  if (t && userRefusedTheirBrowser(t)) return 'refused'
  return o.current !== 'builtin' ? 'already' : 'switch'
}

/** A browser named, or "my browser" and its kin. Edge only where it is the
 *  browser: "edge case" is common in a coding chat. */
const ASKS_FOR =
  /\b(brave|chrome|chromium|(microsoft|ms)\s+edge|edge\s+browser|(in|use|open|with|to)\s+edge\b(?!\s+cases?)|(my|own|real|regular|normal|everyday|usual)\s+browser)\b/i
/** "don't use Brave", "not in Chrome", "without my browser", "stay out of Edge". */
const REFUSES =
  /\b(don'?t|do\s+not|never|not|no|without|stop|instead\s+of|avoid|rather\s+than|out\s+of)\b[^.!?\n]{0,40}\b(brave|chrome|chromium|edge|browser)\b/i

export type BrowserRequest = 'instruction' | 'refusal' | 'unclear' | 'none'

/** Consume a grammar phrase, leaving the rest for a separate decision. */
function consume(words: string[], phrase: string): boolean {
  const head = phrase.split(' ')
  if (!head.every((word, i) => words[i] === word)) return false
  words.splice(0, head.length)
  return true
}
function consumeOne(words: string[], phrases: string[]): boolean {
  return phrases.some(phrase => consume(words, phrase))
}

/** A deliberately small command grammar. Unknown continuations are doubt, not consent. */
function sentenceRequest(sentence: string): BrowserRequest {
  if (!ASKS_FOR.test(sentence)) return 'none'
  if (/["“”]/.test(sentence) || /(^|\s)'/.test(sentence)) return 'unclear'
  const words = sentence.toLowerCase().match(/[a-z]+(?:'[a-z]+)?/g) ?? []
  // These are questions about previous behaviour, not requests to change permission.
  if (['why', 'who', 'did', 'when', 'where', 'how', 'what'].includes(words[0] ?? '')) return 'none'
  consumeOne(words, ['okay', 'ok', 'yes'])
  consumeOne(words, ['for this task', 'for this job'])
  consume(words, 'please')
  consumeOne(words, ['can you', 'could you', 'would you', 'will you'])
  consume(words, 'please')
  const action = words.shift()
  switch (action) {
    case 'use': case 'try': case 'retry': case 'reopen': break
    case 'switch': case 'connect':
      consume(words, 'back')
      if (!consume(words, 'to')) return 'unclear'
      break
    case 'open':
      if (consumeOne(words, ['it', 'this', 'that']) && !consume(words, 'in')) return 'unclear'
      break
    case 'do':
      if (!consumeOne(words, ['it', 'this', 'that']) || !consume(words, 'in')) return 'unclear'
      break
    case 'log':
      if (!consume(words, 'in') || !consumeOne(words, ['with', 'in'])) return 'unclear'
      break
    default: return 'unclear'
  }
  consume(words, 'the')
  if (!consumeOne(words, ['microsoft edge', 'ms edge', 'edge browser', 'brave', 'chrome', 'chromium', 'edge'])) {
    const mine = consume(words, 'my')
    const own = consumeOne(words, ['own', 'real', 'regular', 'normal', 'everyday', 'usual'])
    if ((!mine && !own) || !consume(words, 'browser')) return 'unclear'
  }
  // A retrospective statement such as “use Brave was a mistake” is not an imperative.
  if (['was', 'were', 'is', 'means'].includes(words[0] ?? '')) return 'none'
  while (consumeOne(words, ['now', 'again', 'please'])) { /* optional timing/politeness */ }
  consumeOne(words, ['for this task', 'for this job', 'for this', 'not here'])
  return words.length === 0 ? 'instruction' : 'unclear'
}

/** Refusal anywhere wins. Otherwise only a complete instruction sentence grants consent. */
export function classifyBrowserRequest(text: string): BrowserRequest {
  text = text.replace(/[’‘]/g, "'")
  if (!ASKS_FOR.test(text)) return 'none'
  const sentences = text.match(/[^.!?\n]+[.!?]?/g) ?? []
  const shortRefusals = new Set(["don't", 'do not', 'no', 'never', 'stop', "don't do that", 'do not do that'])
  if (sentences.some(sentence => shortRefusals.has(sentence.toLowerCase().replace(/[.!?]/g, '').trim()))) return 'refusal'
  if (REFUSES.test(text) || /\bstay\b[^.!?\n]{0,40}\b(here|pane|built[- ]?in)\b/i.test(text)) return 'refusal'
  const decisions = sentences.map(sentenceRequest)
  if (decisions.includes('instruction')) return 'instruction'
  return decisions.includes('unclear') ? 'unclear' : 'none'
}

/** The last complete instruction sentence, excluding mere mentions in other sentences. */
export function browserInstruction(text: string): string | undefined {
  text = text.replace(/[’‘]/g, "'")
  if (classifyBrowserRequest(text) !== 'instruction') return undefined
  return (text.match(/[^.!?\n]+[.!?]?/g) ?? []).filter(sentence => sentenceRequest(sentence) === 'instruction').at(-1)
}

export function userAskedForTheirBrowser(text: string): boolean {
  return classifyBrowserRequest(text) === 'instruction'
}

/** "don't use Brave", "not in my browser": the person said to keep their browser out of it. */
export function userRefusedTheirBrowser(text: string): boolean {
  return classifyBrowserRequest(text) === 'refusal'
}

const POINTS_AT_PANE =
  /\bsuper\s?agent\s+browser\b|\bbuilt[- ]?in\s+(browser|pane)\b|\bstay\b[^.!?\n]{0,20}\b(pane|here)\b|\b(open|logged\s+in|signed\s+in)\b[^.!?\n]{0,20}\b(here|in\s+the\s+(pane|app))\b|\b(here|in\s+the\s+pane)\b[^.!?\n]{0,20}\b(open|logged\s+in|signed\s+in)\b/i

/**
 * Whether the user's message says the page is in Superagent's own pane: "in superagent browser",
 * "you are logged in here", "it's open here". Then the agent reads the pane's tab (browser_tabs,
 * browser_read_page) instead of moving to their Brave. Asking for their browser by name wins.
 */
export function userPointedAtPane(text: string): boolean {
  return POINTS_AT_PANE.test(text) && !userAskedForTheirBrowser(text)
}

// --- What the conversation remembers (in memory, until the app quits) -------

const lastUserText = new Map<string, string>()

/**
 * A Conductor's brief or follow-up to one of its agents (conductor-tools). It
 * reaches the agent as a plain user message, so without this a brief that
 * merely mentioned "Chrome" or "my browser" counted as the person asking, and
 * the agent moved to their real browser without a card (2026-12-01: "default
 * should be superagent browser", agents' Brave at 1.8 GB). Kept by text, a
 * short while, until the message's own 'user' event goes by.
 */
const conductorSends = new Map<string, { text: string; at: number }[]>()
const CONDUCTOR_SEND_MS = 10 * 60_000

export function noteConductorSend(chatId: string, text: string): void {
  const now = Date.now()
  const kept = (conductorSends.get(chatId) ?? []).filter((x) => now - x.at < CONDUCTOR_SEND_MS)
  kept.push({ text: String(text).trim(), at: now })
  conductorSends.set(chatId, kept.slice(-20))
}

/** Whether a message the agent got was written by the Conductor, not the person. */
function fromConductor(chatId: string, text: string): boolean {
  const sent = conductorSends.get(chatId)
  if (!sent?.length) return false
  const t = text.trim()
  const now = Date.now()
  // Queued sends can arrive joined with others, or with a line added: a brief inside counts.
  return sent.some((x) => now - x.at < CONDUCTOR_SEND_MS && !!x.text && t.includes(x.text))
}

/**
 * The user sent a message in this chat (agentBus 'user'). A notice or a Conductor send is not them.
 * Says whether it was them.
 */
export function noteUserMessage(
  chatId: string | undefined,
  text: string | undefined,
  source?: string
): boolean {
  if (!chatId) return false
  const t = String(text ?? '')
  if (isSystemNotice({ text: t, source }) || !!source || fromConductor(chatId, t)) return false
  changedPreference(chatId)
  if (classifyBrowserRequest(t) === 'unclear') setUnclear(chatId, true)
  // Mentioning Brave in a question ("why did Brave fail?") is not a contrary choice.
  if (userAskedForTheirBrowser(t)) clearBrowserPreference(chatId)
  else if (userPointedAtPane(t) || userRefusedTheirBrowser(t)) {
    setUnclear(chatId, false)
    browserPreferences.set(chatId, t)
    preferenceStore?.set(preferenceKey(chatId), userRefusedTheirBrowser(t) ? 'refused' : 'pane')
  }
  lastUserText.set(chatId, t)
  return true
}

export function lastUserMessage(chatId: string | null | undefined): string | undefined {
  return chatId ? lastUserText.get(chatId) : undefined
}

/** For tests. */
export function resetBrowserAsk(): void {
  lastUserText.clear()
  browserPreferences.clear()
  unclearRequests.clear()
  preferenceVersions.clear()
  preferenceStore = undefined
  conductorSends.clear()
}

// --- Words ------------------------------------------------------------------

/** The host of a site the agent names ("namecheap.com", a URL), or ''. */
export function siteHost(site: string | undefined): string {
  const t = String(site ?? '').trim()
  if (!t) return ''
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?([^\s/?#:]+)/i.exec(t)
  const host = (m?.[1] ?? '').replace(/^www\./i, '').toLowerCase()
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || host === 'localhost' ? host : ''
}

/** The one quiet line the chat gets when the agent moves the browser. */
export function switchLine(name: string | null, site?: string): string {
  const host = siteHost(site)
  if (name === null) return "Switched back to Superagent's browser" + (host ? ` for ${host}` : '')
  return `Switched to ${name}` + (host ? ` for ${host}` : '')
}

export function switchedText(name: string): string {
  return (
    `Browser tools now drive ${name}, the user's own browser app, with a ` +
    'Superagent profile separate from their everyday one: they sign in there once, or use ' +
    '"Bring sign-ins over…" in the Browser setting under the message box to copy chosen sites\' logins from their ' +
    'everyday browser. It opens on your next browser_navigate. Superagent already told the user in the chat; do not ask them to switch anything. When a page wants a login, ' +
    'captcha or 2FA, call browser_ask_user rather than asking in chat.'
  )
}

/** The agent asked for their browser while the user had just said the pane has the page. */
export function paneText(): string {
  return (
    "Not switched: the user said the page is open or logged in here, in Superagent's built-in " +
    'browser pane. Stay in it: browser_tabs shows the page it has open, browser_read_page reads it ' +
    'at once (no navigating), and a sign-in the user made in the pane persists. If a login or check ' +
    'blocks you, call browser_ask_user.'
  )
}

/** The user said not to use their browser. */
export function refusedText(name: string): string {
  return (
    `Not switched: the user said not to use ${name}. Keep working in Superagent's built-in ` +
    'browser, and call browser_ask_user if a page needs them to sign in there. If they ask ' +
    'for their browser later, call browser_use again.'
  )
}
