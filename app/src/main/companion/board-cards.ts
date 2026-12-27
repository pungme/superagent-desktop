import { createHash } from 'crypto'
import type { Card } from '../store'
import { RELAY_FRAME_MAX, sealedLength } from './fit-frame'
import { stringifyForPhone } from './wire-json'

/**
 * A project's Todo list for the phone. It goes whole, unless that is more than one message may be:
 * the list of a folder holding other projects has all their cards too (1,049 cards and 1.5 MB on
 * 2026-12-28, which cut the link). Then the long texts are cut, all to the same length, and say so.
 *
 * The phone saves a card's whole text back, so what was cut is remembered: a save puts the rest back
 * where the line about it stands, and is refused when that is not certain. A cut text never replaces
 * the real one.
 */
const KEEPS = [4000, 2000, 1000, 500, 250, 120, 0]
/** Room for the rest of the answer around the list. */
const ROOM = 1000

const restLine = (n: number): string =>
  `\n\n… [${n.toLocaleString('en-US')} more characters on the Mac]`
const digest = (body: string): string => createHash('sha1').update(body).digest('base64')

/** The cards whose text a phone was sent cut: how much of it went, and of which text. */
const cut = new Map<string, { keep: number; of: string }>()

export function boardForPhone(cards: Card[], max = RELAY_FRAME_MAX - ROOM): Card[] {
  const fits = (list: Card[]): boolean => sealedLength(stringifyForPhone(list)) <= max
  if (fits(cards)) {
    for (const c of cards) cut.delete(c.id)
    return cards
  }
  let list = cards
  for (const keep of KEEPS) {
    list = cards.map((c) => {
      const rest = c.body.length - keep
      // Not worth a line that is as long as what it stands for.
      if (rest <= 60) {
        cut.delete(c.id)
        return c
      }
      cut.set(c.id, { keep, of: digest(c.body) })
      return { ...c, body: c.body.slice(0, keep) + restLine(rest) }
    })
    if (fits(list)) break
  }
  return list
}

/** The text a phone's save means, given the card as it is now; null: not certain, do not save. */
export function bodyFromPhone(card: { id: string; body: string }, sent: string): string | null {
  const was = cut.get(card.id)
  const line = /\n*… \[[\d,]+ more characters on the Mac\]\s*$/
  if (!was) return line.test(sent) ? null : sent
  if (was.of !== digest(card.body) || !line.test(sent)) return null
  return sent.replace(line, '') + card.body.slice(was.keep)
}
/** The phone now has this card's whole text. */
export const sentWhole = (id: string): void => void cut.delete(id)
export const CUT_WORDS =
  'This text is longer than the phone shows, and the rest would be lost. Edit it on the Mac, or reload the list and leave its last line in place.'
