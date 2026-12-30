/**
 * Inbox, the app of ours that Superagent draws itself (components/inbox/, main/inbox/): what the
 * window and main say to each other. The rules are in shared/inbox-read.ts.
 */
export const INBOX_ID = 'inbox'
export const isInboxApp = (a: { origin: string; catalogId: string | null }): boolean => a.origin === 'ours' && a.catalogId === INBOX_ID
/** In a draft, where a fact is missing. Neither saved nor sent while it stands there. */
export const GAP = '[?]'

export type CardKind =
  /** Somebody waits for an answer. */
  | 'answer'
  /** Something to do that is no answer: a bill, a deadline, a paper to sign. */
  | 'todo'
  /** It asks for a password, a key, or money to a new account: never answered from here. */
  | 'warn'
  /** The reader gave no usable answer. The person looks. */
  | 'look'
  | 'later'

export interface MailPerson {
  name: string
  address: string
}
/** What a look-up found, waiting for the person's yes. */
export interface Found {
  text: string
  quote: string
  project: string
  file: string
}
export interface Fact {
  question: string
  found?: Found
  /** Looked, and nothing there says so. */
  nothing?: string
}
export interface Card {
  id: string
  kind: CardKind
  from: MailPerson
  subject: string
  at: number
  /** What they want, in one sentence. */
  wants: string
  /** The mail's own words that say so. */
  proof?: string
  /** 2026-01-31 */
  by?: string
  /** Why it stands here, when code put it here and not the reader. */
  note?: string
  /** Earlier mails of the same person in the same conversation. */
  also?: { wants: string; at: number }[]
  draft?: string
  /** The draft as it was written, to learn from what the person changes. */
  wrote?: string
  fact?: Fact
  /** The address it goes to, and the one it goes from. Decided by code, never by the mail's text. */
  to: string
  me: string
  /** Mail's own number for it, to read it again. */
  mail: number
  state: 'open' | 'saved' | 'sent' | 'done' | 'unimportant'
  stateAt?: number
}
/** The person wrote, asked something, and nothing came back. */
export interface Unanswered {
  id: string
  to: MailPerson
  subject: string
  at: number
  asked: string
  me: string
  draft?: string
  wrote?: string
  state: Card['state']
  stateAt?: number
}
export type QuietKind = 'newsletter' | 'notice' | 'information' | 'answered'
export interface QuietMail {
  id: string
  kind: QuietKind
  who: string
  subject: string
  at: number
}

export type InboxStop = 'signin' | 'limit' | 'offline' | 'stopped' | 'mail' | 'mail-permission' | 'failed'
export interface InboxTrouble {
  why: InboxStop
  text: string
}
export interface InboxRun {
  at: number
  /** How many mails are looked at, 0 until Mail has said. */
  of: number
  read: number
  since: number
  /** Whose mail is read right now, newest last. */
  now: string[]
}
export interface InboxDone {
  at: number
  since: number
  read: number
  of: number
  /** Not read in this round: too many at once. */
  left: number
  /** By itself in the morning. */
  own?: true
}
export interface InboxStyle {
  greeting?: string
  signOff?: string
  shorter?: true
}
export interface InboxState {
  supported: boolean
  connected: boolean
  /** The addresses Mail has. Empty: none yet, or not asked. */
  addresses: string[]
  /** Null: no agent is signed in that can read without tools. */
  agent: { id: 'claude' | 'codex'; name: string } | null
  run?: InboxRun
  done?: InboxDone
  trouble?: InboxTrouble
  cards: Card[]
  unanswered: Unanswered[]
  quiet: QuietMail[]
  style: InboxStyle
  /** Folders a look-up may search, chosen by the person. */
  projects: { name: string; path: string }[]
  /** Cards something is being done to right now. */
  busy: Record<string, 'draft' | 'look' | 'save' | 'send'>
}
export type InboxDid = { ok: true; note?: string } | { ok: false; why: string }

export interface InboxApi {
  state: (app: string) => Promise<InboxState | null>
  read: (app: string, o?: { days?: number }) => Promise<InboxDid>
  stop: (app: string) => Promise<void>
  /** One sentence that changes a draft; for somebody who never answered, without words: the first draft. */
  rewrite: (app: string, id: string, words: string, draft: string) => Promise<InboxDid>
  keep: (app: string, id: string, draft: string) => Promise<InboxDid>
  look: (app: string, id: string) => Promise<InboxDid>
  /** The person's word on what was found. */
  found: (app: string, id: string, use: boolean) => Promise<InboxDid>
  save: (app: string, id: string, draft: string) => Promise<InboxDid>
  send: (app: string, id: string, draft: string) => Promise<InboxDid>
  mark: (app: string, id: string, state: Card['state']) => Promise<InboxDid>
  mail: (app: string, id: string) => Promise<{ text: string } | { why: string }>
  setProjects: (app: string, paths: string[]) => Promise<InboxDid>
  forgetStyle: (app: string) => Promise<InboxDid>
  on: (cb: (app: string) => void) => () => void
}
export const INBOX_CALLS = {
  state: 'state', read: 'read', stop: 'stop', rewrite: 'rewrite', keep: 'keep', look: 'look', found: 'found', save: 'save',
  send: 'send', mark: 'mark', mail: 'mail', setProjects: 'projects', forgetStyle: 'forget-style'
} as const
export const INBOX_EVENT = 'inbox:changed'

/** Nobody may send or save while a gap is open or a find waits for the person's yes. */
export function notReady(draft: string, fact?: Fact): string | null {
  if (!draft.trim()) return 'There is nothing written yet.'
  if (fact?.found) return 'Look at what was found first: use it, or leave it out.'
  if (draft.includes(GAP)) return 'Something is still missing in the draft. Fill it in, or take it out.'
  return null
}
export const isOpen = (c: { state: Card['state'] }): boolean => c.state === 'open'
/** Still the person's to look at now, in the order they are shown. */
export const needsYou = (cards: Card[]): Card[] => cards.filter((c) => isOpen(c) && c.kind !== 'later')

/** "4 people need you". People, not mails: two mails of one person are one. */
export function headline(cards: Card[]): string {
  const open = needsYou(cards)
  const people = new Set(open.filter((c) => c.kind === 'answer').map((c) => c.from.address)).size
  const other = open.filter((c) => c.kind !== 'answer').length
  if (!open.length) return 'All answered'
  if (!people) return other === 1 ? 'One thing to look at' : `${other} things to look at`
  return people === 1 ? 'One person needs you' : `${people} people need you`
}
/** What stands between the people in the headline and the number of cards: "And 2 things to look at." Empty when they are the same. */
export function besides(cards: Card[]): string {
  const answers = needsYou(cards).filter((c) => c.kind === 'answer')
  const other = needsYou(cards).length - answers.length
  if (!answers.length) return ''
  const more = answers.length > new Set(answers.map((c) => c.from.address)).size ? `in ${answers.length} mails` : ''
  const words = [more, other ? `and ${other === 1 ? 'one thing' : `${other} things`} to look at` : ''].filter(Boolean).join(', ')
  return words && `${words[0].toUpperCase()}${words.slice(1)}.`
}
