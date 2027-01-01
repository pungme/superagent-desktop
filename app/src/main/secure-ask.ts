import type { CardLife } from './hooks'
import { namesIncognito } from './incognito-ids'

/**
 * A question that waits longer than the agent's call can: about a key or a saved login, and from our
 * other tools that ask first (mail, deleting a chat, tool-call.ts).
 *
 * Claude Code ends a silent tool call after five minutes, and the command needs some of them, so the
 * card used to go after 2.5 minutes: too short for someone reaching for a phone (2026-12-27, it ran
 * out twice). Now the card stays QUESTION_MS and the call returns before it. A yes that comes later is
 * kept for the same question only (`mark`: the exact command, program and keys, or the login and its
 * page), once and for GRANT_MS, in memory; the agent is told to call again, and that call uses it up.
 * Nobody answered: it can be put up again from the phone for AGAIN_MS.
 */
export const QUESTION_MS = 15 * 60_000
export const GRANT_MS = 10 * 60_000
export const AGAIN_MS = 24 * 60 * 60_000
export const QUESTIONS_PER_CHAT = 3

type Answer = 'once' | 'hour' | 'changed' | 'always' | 'deny' | 'expired'
export type AskResult = 'once' | 'hour' | 'changed' | 'always' | 'deny' | 'waiting' | 'cancelled' | 'full'

export interface Question {
  chatId: string
  workspaceId: string
  /** What a yes is for, to the letter. */
  mark: string
  /** Puts the card up. */
  open: (signal: AbortSignal, life: CardLife) => Promise<Answer>
  /** For the agent's message: `use of the key “x”`. */
  about: string
  /** What the agent does with a late yes. */
  thenCall: string
  /** "Always", chosen on the Mac after the call had ended: keeps it, and says whether it is kept. A key's is kept at the press (`CardLife.onAlways`). */
  onAlways?: () => boolean
  /** What it uses (key ids): an unused yes goes when one of them is replaced, deleted or taken back. */
  refs?: string[]
  /** Only a phone that can sign its answer may bring it back (keys, logins). */
  signed?: boolean
  /** Before it is put up again: is it still the same question? */
  still?: () => boolean
  /** What it was about is gone (its key was replaced): a yes after the call had ended is for nothing. */
  void?: () => boolean
}

interface Open {
  q: Question
  requestId: string
  ctl: AbortController
  waiter?: (r: AskResult) => void
}

const open = new Map<string, Open>()
const grants = new Map<string, { until: number; refs: string[]; workspaceId: string }>()
/** Questions nobody answered in time, by the request id their card had. */
const lapsed = new Map<string, { q: Question; until: number }>()

const keyOf = (q: Pick<Question, 'chatId' | 'mark'>): string => `${q.chatId}\n${q.mark}`

/** Where a question nobody answered yet stays open, for its agent. An incognito chat's is on no phone. */
export const openOn = (...chat: (string | null | undefined)[]): string =>
  chat.some(namesIncognito) ? 'on the Mac' : "on the Mac and on the person's phone"

/** A message from Superagent into a chat (index.ts hands in the phone's own way of sending). */
let tell: (chatId: string, text: string) => Promise<unknown> = async () => undefined
export function setSecureAskMessenger(fn: (chatId: string, text: string) => Promise<unknown>): void {
  tell = fn
}

function raise(q: Question): Open {
  const key = keyOf(q)
  const o: Open = { q, requestId: '', ctl: new AbortController() }
  open.set(key, o)
  // A question answered another way since is not one to bring back.
  for (const [id, l] of lapsed) if (keyOf(l.q) === key || l.until < Date.now()) lapsed.delete(id)
  void q
    .open(o.ctl.signal, { waitMs: QUESTION_MS, outlives: true, onOpen: (id) => (o.requestId = id) })
    .then((a) => {
      if (open.get(key) === o) open.delete(key)
      if (o.ctl.signal.aborted) return o.waiter?.('cancelled')
      if (a === 'expired') {
        lapsed.set(o.requestId, { q, until: Date.now() + AGAIN_MS })
        return o.waiter?.('waiting')
      }
      if (o.waiter) return o.waiter(a)
      // The call that asked is over: the yes waits for the next one, the agent is told either way.
      if (a === 'changed' || (a !== 'deny' && q.void?.())) {
        const late = `The person allowed ${q.about}, but what it was for was ${a === 'changed' ? 'changed or ' : ''}replaced meanwhile, so that yes does not count. ${q.thenCall}`
        void tell(q.chatId, `[Superagent] ${late}`).catch(() => undefined)
        return
      }
      const hour = a === 'hour'
      const kept = hour || (a === 'always' && (q.onAlways?.() ?? true))
      // A kept Always answers the next call by itself. A spare yes beside it would outlive taking it back.
      if (a !== 'deny' && !kept)
        grants.set(key, {
          until: Date.now() + GRANT_MS,
          refs: q.refs ?? [],
          workspaceId: q.workspaceId
        })
      const text =
        a === 'deny'
          ? `The person said no to ${q.about}. Do not ask again for this; carry on without it or ask them what to do.`
          : hour
            ? `The person allowed ${q.about}, for one hour from now. ${q.thenCall}`
            : kept
              ? `The person allowed ${q.about}, also from now on. ${q.thenCall}`
              : `The person allowed ${q.about}, once. ${q.thenCall} The yes is good for ten minutes and for exactly that.`
      void tell(q.chatId, `[Superagent] ${text}`).catch(() => undefined)
    })
  return o
}

/** Ask, or join the same question when it is up already; back within `waitMs`. */
export function askSecure(q: Question, signal: AbortSignal, waitMs: number): Promise<AskResult> {
  const key = keyOf(q)
  const until = grants.get(key)?.until
  grants.delete(key)
  if (signal.aborted) return Promise.resolve('cancelled')
  if (until !== undefined && Date.now() < until) return Promise.resolve('once')
  let o = open.get(key)
  if (!o) {
    if ([...open.values()].filter((x) => x.q.chatId === q.chatId).length >= QUESTIONS_PER_CHAT)
      return Promise.resolve('full')
    o = raise(q)
  }
  const mine = o
  return new Promise((done) => {
    // A second call for the same question takes over the waiting.
    mine.waiter?.('waiting')
    const end = (r: AskResult): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', gone)
      if (mine.waiter === end) mine.waiter = undefined
      done(r)
    }
    // The person stopped the agent while it waited: the question goes with the call.
    const gone = (): void => mine.ctl.abort()
    const timer = setTimeout(() => end('waiting'), waitMs)
    mine.waiter = end
    signal.addEventListener('abort', gone, { once: true })
  })
}

/** Put a question nobody answered in time up once more. The person asked for it, on a paired phone. */
export function askAgain(requestId: string, canSign: boolean): 'open' | 'gone' {
  const l = lapsed.get(requestId)
  if (l?.q.signed && !canSign) return 'gone'
  if (!l || l.until < Date.now() || l.q.still?.() === false) {
    lapsed.delete(requestId)
    return 'gone'
  }
  lapsed.delete(requestId)
  if (!open.has(keyOf(l.q))) raise(l.q)
  return 'open'
}

/** This key was replaced, deleted or taken back: no unused yes for it is left. */
export function dropGrants(ref: string): void {
  for (const [k, g] of grants) if (g.refs.includes(ref)) grants.delete(k)
}

/** The conversation is gone, or the person stopped its agent: its questions, its unused yes and what could come back go too. */
export function dropSecureAsks(chatOrWorkspace: string): void {
  const of = (q: Question): boolean =>
    q.chatId === chatOrWorkspace || q.workspaceId === chatOrWorkspace
  for (const o of [...open.values()]) {
    if (!of(o.q)) continue
    grants.delete(keyOf(o.q))
    open.delete(keyOf(o.q))
    o.ctl.abort()
  }
  for (const [k, g] of [...grants])
    if (g.workspaceId === chatOrWorkspace || k.startsWith(`${chatOrWorkspace}\n`)) grants.delete(k)
  for (const [id, l] of lapsed) if (of(l.q)) lapsed.delete(id)
}
