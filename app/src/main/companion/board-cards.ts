import { createHash } from 'crypto'
import { CARD_BODY_MAX } from '../../shared/card-limits'
import { kvGet, kvSet, type Card } from '../store'
import { boardCutsKey } from './board-cuts-key'
import { RELAY_FRAME_MAX, sealedLength } from './fit-frame'
import { stringifyForPhone } from './wire-json'

/**
 * A project's Todo list for the phone. It goes whole, unless that is more than one message may be:
 * the list of a folder holding other projects has all their cards too (1,049 cards and 1.5 MB on
 * 2026-12-28, which cut the link). Then long texts are cut and say so, those of Done cards first.
 *
 * The phone saves a card's whole text back, and a card may be on two phones, cut at two lengths. So
 * the line about the cut says itself where it was made and in which text (a count and a short code):
 * a save puts the rest back in the line's place, also after a restart, or is refused. A cut text
 * never replaces the real one.
 */
const LEVELS: { open: number; done: number }[] = [
  ...[2000, 1000, 500, 250, 100].map((done) => ({ open: CARD_BODY_MAX, done })),
  ...[
    3000, 2500, 2000, 1600, 1300, 1000, 800, 650, 500, 450, 400, 360, 320, 280, 250, 220, 190, 160,
    130, 100, 70, 40, 0
  ].map((open) => ({ open, done: Math.min(open, 100) }))
]
/** Room for the rest of the answer around the list. */
const ROOM = 1000

const code = (body: string, keep: number): string =>
  createHash('sha256').update(`${keep}\n${body}`).digest('hex').slice(0, 10)
const restLine = (body: string, keep: number): string =>
  `\n\n… [${(body.length - keep).toLocaleString('en-US')} more characters on the Mac, ${code(body, keep)}]`
const LINE = /\n{0,2}… \[([\d,]+) more characters on the Mac, ([0-9a-f]{10})\]/g

/** Never through the middle of an emoji: its halves do not survive the way to the phone. */
const cutAt = (body: string, keep: number): number =>
  keep > 0 && /[\uD800-\uDBFF]/.test(body[keep - 1]) ? keep - 1 : keep

/**
 * What a phone holds of the cards it was sent cut, per phone. While `cut`, a save from it without the
 * line about the rest cannot be told from one that means to drop the rest, so it is refused. Only
 * sending THAT phone the whole text ends that. `at` stays after it: the last places its copies were
 * cut (the words before and after), as an old copy can still be on its screen: a second list beside
 * this one on an iPad, or an answer that got lost. In the database, to outlive a restart.
 */
interface Held {
  cut: boolean
  at: [before: string, after: string][]
}
const BEFORE = 24
const PIECE = 16
function heldBy(phone: string): Record<string, Held> {
  try {
    return JSON.parse(kvGet(boardCutsKey(phone)) || '{}') as Record<string, Held>
  } catch {
    return {}
  }
}
/** `keep`: where the text went cut; null: it went whole. */
function noteSent(phone: string, sent: { id: string; body: string; keep: number | null }[]): void {
  const held = heldBy(phone)
  let news = false
  for (const { id, body, keep } of sent) {
    const was = held[id]
    if (keep === null) {
      if (!was?.cut) continue
      was.cut = false
    } else {
      const before = body.slice(Math.max(0, keep - BEFORE), keep)
      const after = body.slice(keep, keep + PIECE)
      const at = was?.at ?? []
      const known = at.some(([b, a]) => b === before && a === after)
      if (was?.cut && known) continue
      held[id] = { cut: true, at: known ? at : [...at.slice(-2), [before, after]] }
    }
    news = true
  }
  if (news) kvSet(boardCutsKey(phone), JSON.stringify(held))
}
/** This phone is being sent the card's whole text. */
export const sentWhole = (phone: string, id: string): void =>
  noteSent(phone, [{ id, body: '', keep: null }])

/**
 * An old cut copy with its line taken away: it has the words before the cut and nothing at all of
 * what follows them in the card. A text the phone had whole keeps some of that, unless it is dropped
 * from that very place on.
 */
function isOldCut(body: string, sent: string, [before, after]: Held['at'][number]): boolean {
  if (before.length < BEFORE || !sent.includes(before)) return false
  const there = body.indexOf(before + after)
  // (Changed on the Mac right after the cut: the words before it still show the place.)
  const keep = (there >= 0 ? there : body.lastIndexOf(before)) + BEFORE
  if (keep < BEFORE || body.length - keep < PIECE) return false
  const shown = body.slice(0, keep)
  for (let i = keep; i + PIECE <= body.length; i += PIECE) {
    const piece = body.slice(i, i + PIECE)
    if (sent.includes(piece) && !shown.includes(piece)) return false
  }
  return true
}

export function boardForPhone(cards: Card[], max = RELAY_FRAME_MAX - ROOM, phone = ''): Card[] {
  const fits = (list: Card[]): boolean => sealedLength(stringifyForPhone(list)) <= max
  type Level = (typeof LEVELS)[number]
  /** Where a text is cut; null: it goes whole, not worth a line as long as what it stands for. */
  const keepOf = (c: Card, { open, done }: Level): number | null => {
    const keep = cutAt(c.body, c.status === 'done' ? done : open)
    return c.body.length - keep <= 80 ? null : keep
  }
  const cutTo = (level: Level): Card[] =>
    cards.map((c) => {
      const keep = keepOf(c, level)
      return keep === null ? c : { ...c, body: c.body.slice(0, keep) + restLine(c.body, keep) }
    })
  let level: Level | null = null
  let list: Card[] | null = fits(cards) ? cards : null
  // The first level that fits: each one is shorter than the one before.
  for (let from = 0, to = LEVELS.length - 1; !(list === cards) && from <= to;) {
    const mid = (from + to) >> 1
    const tried = cutTo(LEVELS[mid])
    if (fits(tried)) {
      list = tried
      level = LEVELS[mid]
      to = mid - 1
    } else from = mid + 1
  }
  // Too much even so: the answer is refused (fit-frame.ts), and the phone keeps what it has.
  if (!list) return cards
  noteSent(
    phone,
    cards.map((c) => ({ id: c.id, body: c.body, keep: level && keepOf(c, level) }))
  )
  return list
}

/** The text a phone's save means, given the card as it is now; null: not certain, do not save. */
export function bodyFromPhone(
  card: { id: string; body: string },
  sent: string,
  phone = ''
): string | null {
  // (A card may have such a line as its own words.)
  const lines = [...sent.matchAll(LINE)].filter((m) => !card.body.includes(m[0].trim()))
  if (lines.length === 1) {
    const [line] = lines
    const keep = card.body.length - Number(line[1].replace(/,/g, ''))
    if (!(keep >= 0) || code(card.body, keep) !== line[2]) return null
    // What was written after the line stays after the rest.
    const after = sent.slice(line.index + line[0].length)
    const gap = after && !/^\s/.test(after) ? '\n' : ''
    return sent.slice(0, line.index) + card.body.slice(keep) + (after.trim() ? gap + after : '')
  }
  if (lines.length > 1) return null
  if (sent === card.body) return sent
  const held = heldBy(phone)[card.id]
  if (!held) return sent
  return held.cut || held.at.some((at) => isOldCut(card.body, sent, at)) ? null : sent
}
export const CUT_WORDS =
  'Not saved: the phone has only a part of this text, or it changed on the Mac meanwhile. Reload the list and keep the line that counts the characters on the Mac, or edit it on the Mac.'
export const tooLongWords = (length: number): string =>
  `Not saved: with this the text has ${length.toLocaleString('en-US')} characters, and a card holds ${CARD_BODY_MAX.toLocaleString('en-US')}. The end would be lost. Shorten it on the Mac first.`
