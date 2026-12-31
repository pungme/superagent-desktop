/**
 * A failed review is followed up without the person (2026-12-28, "so many agent said needs fixes can u check it
 * all please", "i have to say this all the time can we not"). On the real data 24 open cards said "needs fixes":
 * every one had its findings, had answered them and most were on main, but nothing ever asked anybody to look.
 * Pure rules: when the Conductor is woken for a card, what it is told, and what the card says meanwhile. The
 * findings themselves are judged in main/review-check.ts; nothing here clears a card.
 */

/** Kept per author when the Conductor was asked to look at its findings. */
export interface ReviewTold {
  /** The failed review this was about. */
  reviewer: string
  at: number
  /** Checks recorded by then: a new one opens the question again. */
  checks: number
  landed: boolean
  /** The author's commit then ("gone" without a folder); '' when the Conductor was only told to send the findings. */
  head: string
  /** When the author last answered the review in words, as known then. */
  answer?: number
  /** The day for looking is over: a clock set back does not bring it back. */
  expired?: boolean
}

/** The last message to a project's Conductor, kept until its turn on it has ended well. */
export interface FollowBatch {
  at: number
  /** The Conductor's turn on it has not ended yet: cut short or failed, its cards count as not told. */
  pending: boolean
  cards: string[]
  /** The reviews it named. */
  reviews: number[]
  /** The one agent started to check them. */
  checker?: string
}

export type FollowKind =
  /** The author answered: look at the findings. */
  | 'check'
  /** The same, but the findings cannot be checked off one by one: it takes one more review. */
  | 'rereview'
  /** Its author never got the findings. */
  | 'unsent'
  /** A fix that was checked has been taken back on main. */
  | 'undone'
  /** Its author was deleted: nobody is left to answer. */
  | 'orphan'

export interface FollowCard {
  chatId: string
  title: string
  ticket: number | null
  reviewer: string
  review: number
  kind: FollowKind
  checks: number
  landed: boolean
  head: string
  /** When the author last answered the review in words. */
  answer?: number
  /** Its review named no finding: Superagent starts the one more review itself. */
  nothingListed?: boolean
  /** It found no problem; only a run is missing. */
  untested?: boolean
  /** It was a check of main itself: the reviewer's own card, without an author. */
  ofMain?: boolean
}

/** More commits on the branch count as news again only after this long: an author commits all day. */
export const SAME_CARD_MS = 6 * 60 * 60_000
/** A project's Conductor hears of cards in batches, this far apart. */
export const BATCH_EVERY_MS = 10 * 60_000
/** Asked to look, and nothing recorded for a day: nobody is checking it, the card says "needs fixes" again. */
export const CHECKING_MS = 24 * 60 * 60_000
/** Cards named in one message; the rest come with the next. */
export const BATCH_MAX = 30
/** Reviews past the cap a project may start in a day; they also run one at a time. */
export const EXTRA_PER_DAY = 6

/** Is there something the Conductor was not told yet? Never twice for the same facts. */
export function isNews(c: Omit<FollowCard, 'title' | 'ticket' | 'review'>, told: ReviewTold | null, now: number): boolean {
  if (!told || told.reviewer !== c.reviewer || told.checks !== c.checks) return true
  if ((c.answer ?? 0) > (told.answer ?? 0)) return true
  if (c.kind === 'unsent' || c.kind === 'undone' || told.landed) return false
  if (c.landed || !told.head) return true
  return c.head !== told.head && now - told.at >= SAME_CARD_MS
}

/** The author's words are about the review ("the finding is not a problem", "#281"), not about other work. */
export const aboutReview = (text: string, ticket: number | null): boolean =>
  /\bfindings?\b|\b(?:the|this|that|your|my) (?:re-?)?review(?:er)?\b/i.test(text) || (ticket != null && new RegExp(`#${ticket}\\b`).test(text))

/** Findings whose day for fixing was seen to be over: no clock set back brings "being fixed" back for them. */
const fixingOver = new Set<string>()

export type ReviewPhase = 'fixing' | 'checking'

/** What a card that still owes a failed review says; undefined is the plain "needs fixes". */
export function reviewPhase(i: {
  now: number
  reviewer: string
  told: ReviewTold | null
  /** When a check of the findings was last recorded. */
  lastCheckAt: number | null
  /** When the author last got the findings (after that check, if there was one). */
  sentAt: number | null
  working: boolean
}): ReviewPhase | undefined {
  const t = i.told
  // A moment that lies ahead (the clock was set back) shows nothing.
  const fresh = (at: number): boolean => i.now >= at && i.now - at < CHECKING_MS
  if (t?.head && !t.expired && t.reviewer === i.reviewer && t.at > (i.lastCheckAt ?? 0) && fresh(t.at)) return 'checking'
  const episode = `${i.reviewer} ${i.sentAt}`
  if (i.working && i.sentAt != null && i.now - i.sentAt >= CHECKING_MS) fixingOver.add(episode)
  if (fixingOver.has(episode)) return undefined
  if (i.working && i.sentAt != null && i.sentAt > (i.lastCheckAt ?? 0) && fresh(i.sentAt)) return 'fixing'
  return undefined
}

const name = (c: FollowCard): string => `${c.ticket != null ? `#${c.ticket} ` : ''}"${c.title || 'Untitled'}"`

/** One message for all cards of a project that have news. */
export function followText(cards: FollowCard[]): string {
  const list = (kind: FollowKind): FollowCard[] => cards.filter((c) => c.kind === kind)
  const line = (c: FollowCard): string => `- review #${c.review} of ${c.ofMain ? 'main, ' : ''}${name(c)}${c.untested ? ', no problem found, but one run is missing' : ''}${c.landed ? ', on main' : c.kind === 'unsent' || c.kind === 'orphan' ? '' : ', on its branch'}`
  const check = list('check')
  const again = list('rereview')
  const unsent = list('unsent')
  const undone = list('undone')
  const orphan = list('orphan')
  return [
    `[Superagent] Review findings to settle: ${cards.length} card${cards.length === 1 ? '' : 's'}. This is yours; do not ask the person.`,
    check.length
      ? `ANSWERED BY THE AUTHOR, CHECKED BY NOBODY. These cards keep saying "needs fixes" until the findings are looked at:\n${check.map(line).join('\n')}\n` +
        `For each: call conductor_check_review with the review's number for its numbered findings, look at every one in the current code, and record it there: fixed, not a problem, or open. ` +
        `An agent saying "fixed" is no proof. What is still there you record as open, and send it to its author.` +
        (check.length > 3
          ? ' They are many: start ONE agent for all of them (conductor_spawn_session, role reviewer), one that wrote none of this work, and give it this list; it records with its own agent_check_review tool.'
          : '')
      : '',
    again.length
      ? `ANSWERED, BUT THE FINDINGS CANNOT BE CHECKED OFF ONE BY ONE (no readable list, or the reviewed version is not known any more):\n${again.map(line).join('\n')}\n` +
        `For each: call conductor_review for that agent${again.some((c) => c.ofMain) ? " (target 'main' where the review was of main)" : ''} with rereview_of set to the review's number. One more review is allowed for this; Superagent names the next one when it is done.`
      : '',
    undone.length
      ? `A CHECKED FIX WAS TAKEN BACK ON MAIN, so the finding is open again:\n${undone.map(line).join('\n')}\nFor each: conductor_check_review with the number shows which; send it to the author.`
      : '',
    orphan.length
      ? `THE AUTHOR WAS DELETED, AND NOBODY LOOKED AT THE FINDINGS SINCE:\n${orphan.map(line).join('\n')}\n` +
        `For each: conductor_check_review with the review's number, look at every finding in the current main and record it there. Start an agent for what is still wrong on main; if that work never reached main, record the finding as open and say so.`
      : '',
    unsent.length
      ? `THE AUTHOR DOES NOT SEEM TO HAVE THE FINDINGS:\n${unsent.map(line).join('\n')}\nIf you have not sent them, send them now (conductor_send_to_session); if you have, do nothing.`
      : '',
    'Nothing is merged, closed or released because of this. Tell the person only about a blocker or major that is really still open; otherwise no message.'
  ]
    .filter(Boolean)
    .join('\n\n')
}
