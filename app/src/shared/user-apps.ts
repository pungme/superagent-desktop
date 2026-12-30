/**
 * Apps people make in Superagent ("make me an app that…"): the words, limits and shapes the
 * main process, the window and the app's own page agree on. The rules of what an app may do are
 * in main/user-app-files.ts (what it is served) and main/user-app-view.ts (where it runs).
 */

import { DATA_LIMITS } from './user-app-data'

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
}

/** One of these at most, or none before its first job. */
export interface AppAgentState {
  /** The step it is on. */
  now?: string
  since?: number
  /** It cannot go on without the person. */
  needs?: 'permission' | 'answer'
  /** What it said when it was last done. */
  last?: { text: string; at: number }
  /** Asked then, and it stopped without an answer. */
  stopped?: number
  /** What the person started with one action, while the chat is still about it (shared/app-job.ts). */
  job?: AppJobState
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
}
/** What the person gave an app to start on: words, files or folders, or an entry that waits there. */
export interface AppGiven {
  words?: string
  paths?: string[]
  item?: string
  /** A button of the app's (AppAction.label), with the folder in `paths` if it asks for one. */
  action?: string
  /** `words` are a follow-up on the result, said as they are. */
  follow?: true
  /** The last one once more. */
  again?: true
}
export type AppStarted = { ok: true } | { ok: false; why: string; offline?: true }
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
      .replace(/^(app|tool)\s+(that|which|to|for)\s+/i, '')
      .split(/[.,:;!?\n]/)[0]
  )
    .split(' ')
    .slice(0, 3)
    .join(' ')
  return words ? words[0].toUpperCase() + words.slice(1) : 'New app'
}

/** What the window hears when anything about the apps changed. */
export const APPS_CHANGED = 'user-apps:changed'
