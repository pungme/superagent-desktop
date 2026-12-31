import { NOTHING, ORDER_READ_LINE, quickAfterNote, quickFromSaved, quickNote, quickQuestion, readQuick, shownText, type Quick } from '../shared/quick-reply'

/** One quick reply (shared/quick-reply.ts). Everything it touches is handed in, so the order of things can be tested. */
export interface QuickDeps {
  message: string
  /** It started the turn: a turn that works on it needs no "got it". */
  opens: boolean
  /** It started the turn, and that has taken steps since. */
  working?: () => boolean
  /** The agent list and the running step, as Superagent knows them now. */
  live: () => string
  /** The end of the saved conversation. */
  saved: () => string
  /** An earlier message has a picture or a file it cannot see: it is told so. */
  unseen?: boolean
  /** The running agent's own side question; null: no answer, or it cannot. */
  side: (question: string) => Promise<string | null>
  /** A fresh model with no tools. */
  oneShot: (prompt: string) => Promise<string | null>
  state: () => { compacting: boolean; step: boolean }
  /** The person got words from the turn itself, or the message went elsewhere (a cut, a stop, the end). */
  settled: () => boolean
  /** The person wrote again, and that waits for this one. */
  newer: () => boolean
  /** Take the unread message back and send it again with `note` in front. False: the turn has read it. */
  resend: (note: string, shown: () => void) => Promise<boolean>
  /** Say it to a turn that has the message already. */
  tell: (note: string) => void
  show: (q: Quick, text: string) => void
  /** What to say while other messages wait too; null: enough was said already. Left out: the fixed line. */
  words?: (q: Quick) => string | null
  now?: () => number
  wait?: (ms: number) => Promise<void>
}

/** A side question rereads the whole conversation and takes one to five seconds; one that is silent this long gets company: the saved conversation is asked too. */
export const SIDE_ALONE_MS = 8000
export const QUICK_GIVE_UP_MS = 30_000
const LOOK_MS = 200

/** `quiet`: the message waits, and what there was to say has been said. `nothing`: it asks for nothing. */
export type QuickEnd = 'none' | 'turn' | 'resent' | 'told' | 'quiet' | 'nothing'

export async function quickReply(d: QuickDeps): Promise<QuickEnd> {
  const now = d.now ?? Date.now
  const wait = d.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const began = now()
  let got: Quick | typeof NOTHING | null = null
  let open = 0
  const ask = (p: Promise<string | null>): void => {
    open++
    void p
      .catch(() => null)
      .then((raw) => {
        got ??= readQuick(raw)
      })
      .finally(() => open--)
  }
  let asked = false
  const full = d.state().compacting
  // Never for a message that began the turn: the turn answers that, and a whole reread would be thrown away.
  if (!d.opens && !d.state().compacting) ask(d.side(quickQuestion(d.message, d.live())))
  while (!got) {
    if (d.settled()) return 'turn'
    // A compaction holds the side question back until it is over; so may a slow request.
    if (!asked && (d.state().compacting || open === 0 || now() - began >= SIDE_ALONE_MS)) {
      asked = true
      ask(d.oneShot(quickFromSaved(d.message, d.live(), d.saved(), d.unseen)))
    }
    if ((asked && open === 0 && !got) || now() - began > QUICK_GIVE_UP_MS) return 'none'
    await wait(LOOK_MS)
  }
  if (d.settled()) return 'turn'
  if (got === NOTHING) return 'nothing'
  const q: Quick = got
  const fixed = shownText(q, d.state())
  const text = d.words ? d.words(q) : fixed
  if (text === null) return 'quiet'
  if (await d.resend(quickNote(q, text), () => d.show(q, text))) return 'resent'
  // An order that began the turn is being worked on: "got it" minutes later would seem to be about something else.
  if (d.opens && q.kind !== 'answer' && (!full || d.working?.() || d.newer())) return 'none'
  // Read, and "got it" was said for the messages before it: the next words are the turn's.
  if (q.kind !== 'answer' && text !== fixed) return 'none'
  // It has read it and may be about to answer. Only while it makes room or a step runs can nothing come from
  // it before it reads our word: then the quick answer is shown. Any other time its own answer is on its way.
  for (;;) {
    if (d.settled()) return 'turn'
    const at = d.state()
    if (at.compacting || at.step) break
    if (d.newer() || now() - began > QUICK_GIVE_UP_MS) return 'none'
    await wait(LOOK_MS)
  }
  const { compacting } = d.state()
  // It may be at it already: nothing is said about when.
  const words = q.kind === 'order' && !compacting ? ORDER_READ_LINE : text
  d.show(q, words)
  d.tell(quickAfterNote(d.message, q, words))
  return 'told'
}
