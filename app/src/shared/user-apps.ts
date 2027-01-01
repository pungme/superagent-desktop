/**
 * Apps people make in Superagent ("make me an app that…"): the words, limits and shapes the
 * main process, the window and the app's own page agree on. The rules of what an app may do are
 * in main/user-app-files.ts (what it is served) and main/user-app-view.ts (where it runs).
 */

import { DATA_LIMITS } from './user-app-data'
import type { MacState } from './user-app-mac'

/** `sa-app://<app id>/index.html`: an app's own address, answered only inside that app's view. */
export const APP_SCHEME = 'sa-app'

/** An id is a host name in the address above: lower case, nothing that could mean a path. */
export const isAppId = (s: unknown): s is string => typeof s === 'string' && /^[a-z0-9]{12}$/.test(s)

export const APP_LIMITS = {
  /** One served file. */
  fileBytes: 2 * 1024 * 1024,
  /** Everything the agent wrote for one app; past it the app is not served. */
  sourceBytes: 5 * 1024 * 1024,
  sourceFiles: 300,
  /** What the app keeps for the person. */
  ...DATA_LIMITS,
  /** Versions kept for Undo, the oldest dropped. */
  versions: 10,
  /** App pages alive at once; the others are closed and open again from what they saved. */
  live: 2,
  /** An app that is not on screen is closed after this. */
  idleMs: 5 * 60_000
} as const

export const APP_NAME_MAX = 40

/** The colours an app's tile can have, all dark enough for a white glyph. */
export const APP_COLORS = {
  graphite: '#1d1e23',
  green: '#146b49',
  blue: '#2c5590',
  purple: '#5b4396',
  red: '#a13b3b',
  orange: '#a85a1c',
  teal: '#1d6a72',
  pink: '#a03d70'
} as const
export type AppColor = keyof typeof APP_COLORS

export const APP_ICONS = [
  'chart', 'check', 'plane', 'list', 'calendar', 'clock', 'book', 'heart', 'home', 'cart',
  'music', 'star', 'note', 'food', 'run', 'gift', 'camera', 'money', 'leaf', 'app'
] as const
export type AppIcon = (typeof APP_ICONS)[number]

export interface UserApp {
  id: string
  name: string
  icon: AppIcon
  color: AppColor
  /** The conversation that builds and changes it. */
  chatId: string
  /** The workspace (Space) it was made in, like a chat with no project. */
  spaceId: string | null
  position: number
  createdAt: number
  /** Who wrote its files: your agent, us, or someone who sent it to you. */
  origin: 'made' | 'ours' | 'received'
  /** Which of ours it was added from. */
  catalogId: string | null
  /** How many earlier versions Undo can go back to. */
  undo: number
  /** Nothing to show yet: its agent has not written the page. */
  empty: boolean
  /** Its agent is on it right now (main's word: a turn may start without the window). */
  working: boolean
  /** What was entered last is not on disk yet: the write failed and is being tried again. */
  unsaved: boolean
  /** Its agent, from its own chat (main/user-app-agent.ts). Not for one somebody else made. */
  agent?: AppAgentState
  /** When its agent works by itself, once the person has switched that on (main/user-app-own.ts). */
  own?: AppOwnTime
  /** It asks to use this Mac (shared/user-app-mac.ts). Only one the person's own agent made. */
  mac?: MacState
  /** A page here changed entries the phone had changed too: what it had is kept beside them (readAside). */
  aside?: boolean
}

/** One of these at most, or none before its first job. */
export interface AppAgentState {
  /** The step it is on. */
  now?: string
  since?: number
  /** It cannot go on without the person. */
  needs?: 'permission' | 'answer'
  /** What it said when it was last done. */
  /** `open`: it is not finished. `answer`: what it said is not this text, and is worth reading in the chat. */
  last?: { text: string; at: number; open?: true; answer?: true }
  /** Asked then, and it stopped without an answer. */
  stopped?: number
  /** What the person started with one action, while the chat is still about it (shared/app-job.ts). */
  job?: AppJobState
  /** The page's say on which of its buttons stands out now (AppAction.label). */
  next?: string
  /** What a start for a month begins with: the month asked for most likely now, and the folder used last. */
  offer?: { month: string; folder: string; /** Never started yet: `before` is said. */ first?: true }
  /** Nothing is in it yet: its first screen shows instead of an empty page. */
  blank?: true
  /** What waits in the app and was never looked into. */
  open?: AppOpenItem[]
  /** The entry the person chose in the page, whose address or file can be opened. */
  picked?: { text: string; where: string }
}
export interface AppJobState {
  what: string
  at: number
  /** "4 sources" since it started. */
  found?: string
  /** The result so far as Superagent worked it out, for one that stopped. */
  result?: string
  item?: string
  /** The last things it did for this job, oldest first. */
  steps?: { text: string; done: boolean }[]
  /** Cut off, and Superagent is trying again by itself. */
  waits?: string
  trouble?: AppTrouble
}
export interface AppTrouble {
  why: 'signin' | 'limit' | 'offline' | 'stopped' | 'failed'
  text: string
  /** The account that can be signed in again from here. */
  accountId?: string
}
export interface AppOpenItem {
  id: string
  text: string
  /** Never worked on, begun and not finished, or only known to have no result. */
  how?: 'new' | 'begun' | 'open'
}
/** What the person gave an app to start on: words, files or folders, or an entry that waits there. */
export interface AppGiven {
  words?: string
  paths?: string[]
  /** Web addresses, of pages the person ticked. */
  pages?: string[]
  item?: string
  /** A button of the app's (AppAction.label), with the folder in `paths` if it asks for one. */
  action?: string
  /** `words` are a follow-up on the result, said as they are. */
  follow?: true
  /** For an app that starts for a month (AppStart.month): 2026-12, with the folder in `paths`. */
  month?: string
  /** The last one once more. */
  again?: true
}
/** `chat`: it went to a conversation of its own. `mail`: Apple Mail has to be connected first, the panel has the button. */
export type AppStarted = { ok: true; chat?: { id: string; workspace: string } } | { ok: false; why: string; offline?: true; mail?: true }
export interface AppOwnTime {
  /** shared/app-schedule.ts */
  when: string
  on: boolean
  next: number
  /** Why the latest run did not happen. */
  missed?: string
}

/** One line of text for a name: no line breaks, no direction marks that could disguise it. */
export function cleanAppName(raw: unknown): string {
  // Out of a file or a tool it can be anything, also something that cannot be made into words.
  return (typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, APP_NAME_MAX)
    .trim()
}

/** Letters that look like another one, as that one; i, l and 1 are one letter. Accents and wide forms go before. */
const LOOKS: Record<string, string> = {
  а: 'a', ɑ: 'a', α: 'a', '@': 'a', '4': 'a', ᴀ: 'a', в: 'b', с: 'c', ϲ: 'c', ᴄ: 'c', ԁ: 'd', ɗ: 'd', ᴅ: 'd', е: 'e', ε: 'e', ҽ: 'e', '3': 'e', є: 'e', ᴇ: 'e',
  ɡ: 'g', ց: 'g', '6': 'g', '9': 'g', ɢ: 'g', һ: 'h', н: 'h', η: 'n', հ: 'h', ʜ: 'h', і: 'l', ı: 'l', ι: 'l', i: 'l', '1': 'l', '|': 'l', '!': 'l', ӏ: 'l', ɪ: 'l', ʟ: 'l', м: 'm', ᴍ: 'm',
  п: 'n', ո: 'n', ɴ: 'n', о: 'o', ο: 'o', օ: 'o', σ: 'o', '0': 'o', ᴏ: 'o', р: 'p', ρ: 'p', ᴘ: 'p', г: 'r', ʀ: 'r', ѕ: 's', '$': 's', '5': 's', ꜱ: 's', т: 't', τ: 't', '7': 't', ᴛ: 't',
  ս: 'u', υ: 'u', ʋ: 'u', ц: 'u', ᴜ: 'u', ѵ: 'v', ν: 'v'
}
const looksLike = (s: string): string =>
  [...s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/Ν/g, 'n').replace(/Η/g, 'h').toLowerCase()].map((c) => LOOKS[c] ?? c).join('')
/** Of Superagent itself, and of who makes the Mac and the agents. An app is called something else. */
const WHOLE = ['apple', 'claude', 'macos', 'codex', 'openai', 'chatgpt', 'system settings'].map(looksLike)
const ANYWHERE = ['superagent', 'anthropic'].map(looksLike)
/**
 * Whether an app of this name could be taken for Superagent, Apple or Claude in a question. Spaces,
 * signs and look-alike letters do not help; a word that mixes alphabets is no word anybody needs.
 */
export function reservedName(name: string): boolean {
  if ((name.match(/\p{L}+/gu) ?? []).some((w) => /\p{Script=Latin}/u.test(w) && /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Armenian}\p{Script=Cherokee}]/u.test(w))) return true
  const like = looksLike(name)
  const words = like.split(/[^\p{L}\p{N}]+/u).filter(Boolean)
  const all = words.join('')
  return ANYWHERE.some((n) => all.includes(n)) || WHOLE.some((n) => words.includes(n) || all === n.replace(/ /g, '') || words.includes(`${n}s`))
}
export const RESERVED_NAME = 'An agent cannot be called like Superagent, Apple, Claude or their systems. Choose another name.'

export const toAppIcon = (v: unknown): AppIcon =>
  APP_ICONS.includes(v as AppIcon) ? (v as AppIcon) : 'app'
export const toAppColor = (v: unknown): AppColor =>
  typeof v === 'string' && Object.hasOwn(APP_COLORS, v) ? (v as AppColor) : 'graphite'

/** A first name from what the person typed, until its agent gives it a better one. */
export function nameFromWords(text: string): string {
  const words = cleanAppName(
    text
      .replace(/^\s*(please\s+)?((can|could) you\s+)?(make|build|create|give)\s+(me\s+)?/i, '')
      .replace(/^\s*(an?|the|my)\s+/i, '')
      .replace(/^(little|small|simple|tiny)\s+/i, '')
      .replace(/^(app|tool|agent)\s+(that|which|to|for)\s+/i, '')
      .split(/[.,:;!?\n]/)[0]
  )
    .split(' ')
    .slice(0, 3)
    .join(' ')
  return words ? words[0].toUpperCase() + words.slice(1) : 'New agent'
}

/** What the window hears when anything about the apps changed. */
export const APPS_CHANGED = 'user-apps:changed'
