import { createHash } from 'crypto'
import { kvGet, kvSet, type Card } from '../store'
import { RELAY_FRAME_MAX, sealedLength } from './fit-frame'
import { stringifyForPhone } from './wire-json'

/**
 * A project's Todo list for the phone. It goes whole, unless that is more than one message may be:
 * the list of a folder holding other projects has all their cards too (1,049 cards and 1.5 MB on
 * 2026-12-28, which cut the link). Then the long texts are cut, all to the same length, and say so.
 *
 * The phone saves a card's whole text back, and a card may be on two phones, cut at two lengths. So
 * the line about the cut says itself where it was made and in which text (a count and a short code):
 * a save puts back the rest that belongs to THAT send, also after a restart, or is refused. A cut text
 * never replaces the real one.
 */
const KEEPS = [4000, 2000, 1000, 500, 250, 120, 0]
/** Room for the rest of the answer around the list. */
const ROOM = 1000

const code = (body: string, keep: number): string =>
  createHash('sha256').update(`${keep}\n${body}`).digest('hex').slice(0, 10)
const restLine = (body: string, keep: number): string =>
  `\n\n… [${(body.length - keep).toLocaleString('en-US')} more characters on the Mac, ${code(body, keep)}]`
const MARK = /… \[[\d,]+ more characters on the Mac, [0-9a-f]{10}\]/
const LINE = /\n{0,2}… \[([\d,]+) more characters on the Mac, ([0-9a-f]{10})\]\s*$/

/** Never through the middle of an emoji: its halves do not survive the way to the phone. */
const cutAt = (body: string, keep: number): number =>
  keep > 0 && /[\uD800-\uDBFF]/.test(body[keep - 1]) ? keep - 1 : keep

/**
 * How much of a card's text a phone was ever sent with a line about the rest (the most, per card).
 * Only for a save that comes WITHOUT that line: did the person delete it, or did the phone have the
 * whole text from another list? Kept in the database, as a card can stay open over a restart.
 */
const CUTS_KEY = 'companion.boardCuts'
function cuts(): Record<string, number> {
  try {
    return JSON.parse(kvGet(CUTS_KEY) ?? '{}') as Record<string, number>
  } catch {
    return {}
  }
}

export function boardForPhone(cards: Card[], max = RELAY_FRAME_MAX - ROOM): Card[] {
  const fits = (list: Card[]): boolean => sealedLength(stringifyForPhone(list)) <= max
  if (fits(cards)) return cards
  let list = cards
  let made = new Map<string, number>()
  for (const most of KEEPS) {
    made = new Map()
    list = cards.map((c) => {
      const keep = cutAt(c.body, most)
      // Not worth a line that is as long as what it stands for.
      if (c.body.length - keep <= 80) return c
      made.set(c.id, keep)
      return { ...c, body: c.body.slice(0, keep) + restLine(c.body, keep) }
    })
    if (fits(list)) break
  }
  const known = cuts()
  let news = false
  for (const [id, keep] of made) {
    if (known[id] !== undefined && known[id] >= keep) continue
    known[id] = keep
    news = true
  }
  if (news) kvSet(CUTS_KEY, JSON.stringify(known))
  return list
}

/** Some of the text beyond `keep` is in `sent`: the phone had more than the cut text. */
function hasMoreThanCut(body: string, keep: number, sent: string): boolean {
  const shown = body.slice(0, keep)
  for (let i = keep; i + 40 <= body.length; i += 40) {
    const piece = body.slice(i, i + 40)
    if (sent.includes(piece) && !shown.includes(piece)) return true
  }
  return false
}

/** The text a phone's save means, given the card as it is now; null: not certain, do not save. */
export function bodyFromPhone(card: { id: string; body: string }, sent: string): string | null {
  const line = LINE.exec(sent)
  // (A card may have such a line as its own words.)
  if (line && !card.body.includes(line[0].trim())) {
    const keep = card.body.length - Number(line[1].replace(/,/g, ''))
    if (!(keep >= 0) || code(card.body, keep) !== line[2]) return null
    const edited = sent.slice(0, line.index)
    // The line twice: which one counts is not certain.
    return MARK.test(edited) && !MARK.test(card.body) ? null : edited + card.body.slice(keep)
  }
  const keep = cuts()[card.id]
  if (keep === undefined || card.body.length <= keep || sent === card.body) return sent
  return hasMoreThanCut(card.body, keep, sent) ? sent : null
}
export const CUT_WORDS =
  'Not saved: the phone has only a part of this text, or it changed on the Mac meanwhile. Reload the list and leave the last line of the text as it is, or edit it on the Mac.'
