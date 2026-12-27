import { describe, expect, it } from 'vitest'
import type { Card } from '../store'
import { boardForPhone, bodyFromPhone, sentWhole } from './board-cards'
import { RELAY_FRAME_MAX, sealedLength } from './fit-frame'

const text = (i: number): string => `${i} start ${'word '.repeat(300)}THE END ${i}`
const cards = (n: number): Card[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `k${i}`,
    workspaceId: 'w',
    title: `Card ${i}`,
    body: i % 10 === 0 ? 'short' : text(i),
    status: 'todo',
    chatId: null,
    branch: null,
    images: [],
    tags: [],
    position: i,
    createdAt: 1,
    updatedAt: 1
  }))

describe('boardForPhone', () => {
  it('a board that fits goes whole, and saves as it is sent', () => {
    const list = cards(20)
    expect(boardForPhone(list)).toBe(list)
    expect(bodyFromPhone(list[1], 'new words')).toBe('new words')
  })
  it('a board over one message keeps every card, its long texts cut and saying so', () => {
    const list = cards(1200)
    expect(sealedLength(JSON.stringify(list))).toBeGreaterThan(RELAY_FRAME_MAX)
    const out = boardForPhone(list)
    expect(out).toHaveLength(1200)
    expect(sealedLength(JSON.stringify(out))).toBeLessThan(RELAY_FRAME_MAX)
    expect(out[10].body).toBe('short')
    expect(out[1].body).toMatch(/^1 start .*more characters on the Mac\]$/s)
  })
  it('a save never replaces the real text by a cut one', () => {
    const list = cards(1200)
    const out = boardForPhone(list)
    // Only the title changed: the phone sends the text along as it got it.
    expect(bodyFromPhone(list[1], out[1].body)).toBe(text(1))
    // Words changed or added before the line: the rest follows them.
    expect(bodyFromPhone(list[1], out[1].body.replace('1 start', 'ONE'))).toBe(
      text(1).replace('1 start', 'ONE')
    )
    // The line taken away, or the card changed on the Mac since: not certain, so not saved.
    expect(bodyFromPhone(list[1], 'all new')).toBeNull()
    expect(bodyFromPhone({ ...list[1], body: 'changed' }, out[1].body)).toBeNull()
    // Cut before Superagent was restarted: nothing is known of it any more.
    sentWhole('k1')
    expect(bodyFromPhone(list[1], out[1].body)).toBeNull()
    expect(bodyFromPhone(list[1], 'all new')).toBe('all new')
  })
})
