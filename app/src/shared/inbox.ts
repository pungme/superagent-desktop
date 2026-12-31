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
  /** What the files are searched for. The reader chose them with a stranger's mail before it, so they are shown. */
  words?: string[]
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
  /** Earlier mails of the same person in the same conversation, each with its own card and draft. */
  also?: { wants: string; at: number; card: Card }[]
  /** Taken out of `also` by the person: it stays a card of its own. */
  apart?: true
  draft?: string
  /** The draft as it was written, to learn from what the person changes. */
  wrote?: string
  fact?: Fact
  /** What a look-up put into the draft. From then on no mail stands beside the draft in a question to a model. */
  looked?: string
  /** The address it goes to: who wrote the mail, unless the person pressed "Answer there instead". */
  to: string
  /** Where the mail asks for answers to go, when that is not who wrote it. */
  elsewhere?: string[]
  /** The mail service's own check says it may not come from this address. */
  unproven?: true
  /** The address of the person's it goes from. */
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
  /** How many of those are known to be automatic. */
  leftAuto?: number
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
  /** When the earlier cards could not be opened: their file was kept aside, and these are new ones. */
  lost?: number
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
  /** Where the answer goes: to the other address the mail names, or back to who wrote it. */
  answerThere: (app: string, id: string, there: boolean) => Promise<InboxDid>
  /** An earlier mail that was put under a newer one becomes a card of its own again. */
  apart: (app: string, id: string, earlier: string) => Promise<InboxDid>
  mail: (app: string, id: string) => Promise<{ text: string } | { why: string }>
  setProjects: (app: string, paths: string[]) => Promise<InboxDid>
  forgetStyle: (app: string) => Promise<InboxDid>
  /** The person has seen that the earlier cards could not be opened. */
  lostSeen: (app: string) => Promise<InboxDid>
  on: (cb: (app: string) => void) => () => void
}
export const INBOX_CALLS = {
  state: 'state', read: 'read', stop: 'stop', rewrite: 'rewrite', keep: 'keep', look: 'look', found: 'found', save: 'save',
  send: 'send', mark: 'mark', answerThere: 'answer-there', apart: 'apart', mail: 'mail', setProjects: 'projects', forgetStyle: 'forget-style', lostSeen: 'lost-seen'
} as const
export const INBOX_EVENT = 'inbox:changed'

/** Nobody may send or save while a gap is open or a find waits for the person's yes. */
export function notReady(draft: string, fact?: Fact): string | null {
  if (!draft.trim()) return 'There is nothing written yet.'
  if (fact?.found) return 'Look at what was found first: use it, or leave it out.'
  if (draft.includes(GAP)) return 'Something is still missing in the draft. Fill it in, or take it out.'
  return null
}
const SHOWN = 5
const isStrange = (address: string): boolean => /[^\x20-\x7e]/.test(address)
/** Said on every kind of card and on the send question, whenever a mail asks for its answers to go elsewhere. */
export function replyNote(c: Pick<Card, 'kind' | 'from' | 'to' | 'elsewhere' | 'draft'>): string | null {
  if (!c.elsewhere?.length) return null
  const more = c.elsewhere.length - SHOWN
  const strange = c.elsewhere.some(isStrange) ? ' It has letters that may only look like plain ones.' : ''
  const there = `${c.elsewhere.slice(0, SHOWN).join(', ')}${more > 0 ? ` and ${more} more` : ''}`
  if (c.to !== c.from.address) return `This answer goes to ${c.to}, as you chose. The mail came from ${c.from.address || 'an unknown address'}.${strange}`
  const asks = `Careful: this mail wants its answers sent to ${there}, not to ${c.from.address || 'who wrote it'}.${strange}`
  return c.kind === 'answer' || c.draft ? `${asks} Yours goes to who wrote it.` : asks
}
/** What is in doubt about who wrote it. */
export const unprovenNote = (c: Pick<Card, 'from' | 'unproven'>): string | null =>
  [
    c.unproven && `Careful: your mail service could not confirm that this mail comes from ${c.from.address || 'who it says'}.`,
    isStrange(c.from.address) && `Careful: ${c.from.address} has letters that may only look like plain ones.`
  ].filter(Boolean).join(' ') || null
/** The person changed it, so it is theirs and is never put under another card. */
export const isEdited = (c: Pick<Card, 'draft' | 'wrote'>): boolean => (c.draft ?? '') !== (c.wrote ?? '')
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
/** "90 more mails are not read yet." Empty when all are: one of them may hold somebody who waits. */
export function notRead(done?: InboxDone): string {
  if (!done?.left) return ''
  const { left, leftAuto } = done
  const auto = !leftAuto ? '' : leftAuto < left ? `, at least ${leftAuto} of them newsletters and notices` : left === 1 ? ', a newsletter or notice' : ', all newsletters and notices'
  return `${left} more ${left === 1 ? 'mail is' : 'mails are'} not read yet${auto}.`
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
