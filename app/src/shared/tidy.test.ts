import { describe, expect, it } from 'vitest'
import { givesWay, tidyDue, tidyingLine } from './tidy'

const MIN = 60_000
const at = { now: 100 * MIN, turnEndAt: 99 * MIN, personAt: 90 * MIN, window: 1_000_000 }

describe('when a Conductor makes room', () => {
  it.each([
    ['not long yet', { ...at, tokens: 174_000 }, false],
    ['long, the person quiet', { ...at, tokens: 176_000 }, true],
    ['long, the person just wrote', { ...at, tokens: 176_000, personAt: 98 * MIN }, false],
    ['nearly full: a minute of quiet is enough', { ...at, tokens: 215_000, personAt: 99 * MIN }, true],
    ['a turn that ended this second', { ...at, tokens: 215_000, turnEndAt: at.now - 1000 }, false],
    ['no turn yet in this run', { ...at, tokens: 215_000, turnEndAt: 0 }, false],
    ['size unknown', { ...at, tokens: 0 }, false],
    ['one ended two minutes ago', { ...at, tokens: 180_000, triedAt: 98 * MIN, failed: 1 }, false],
    ['the same, nearly full', { ...at, tokens: 215_000, triedAt: 98 * MIN, failed: 1 }, false],
    ['ended six minutes ago', { ...at, tokens: 180_000, triedAt: 94 * MIN, failed: 1 }, true],
    ['the second in a row six minutes ago', { ...at, tokens: 180_000, triedAt: 94 * MIN, failed: 2 }, false],
    ['the third, no turn since', { ...at, tokens: 180_000, triedAt: 20 * MIN, failed: 3, turnEndAt: 19 * MIN }, false],
    ['the third, a turn since', { ...at, tokens: 180_000, triedAt: 20 * MIN, failed: 3 }, true],
    ['one that made room a minute ago', { ...at, tokens: 180_000, triedAt: 99 * MIN, failed: 0 }, false],
    ['a report half a minute ago', { ...at, tokens: 180_000, newsAt: 99.5 * MIN }, false],
    ['a report half a minute ago, nearly full', { ...at, tokens: 215_000, newsAt: 99.5 * MIN }, true],
    ['a small window is full sooner', { ...at, tokens: 106_000, window: 150_000 }, true]
  ])('%s', (_, o, due) => expect(tidyDue(o)).toBe(due))

  it('gives way while there is room', () => {
    expect(givesWay({ tokens: 195_000, window: 1_000_000 })).toBe(true)
    expect(givesWay({ tokens: 205_000, window: 1_000_000 })).toBe(false)
  })
  it('says it in plain words, with the time', () => {
    expect(tidyingLine(0, () => '19:13')).toBe('Tidying up its memory, your message is next. This takes one to three minutes (since 19:13).')
  })
})
