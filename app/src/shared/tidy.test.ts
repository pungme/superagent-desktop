import { describe, expect, it } from 'vitest'
import { givesWay, tidyDue, tidyingLine } from './tidy'

const MIN = 60_000
const at = { now: 100 * MIN, turnEndAt: 99 * MIN, personAt: 90 * MIN, window: 1_000_000 }

describe('when a Conductor makes room', () => {
  it.each([
    ['not long yet', { ...at, tokens: 279_000 }, false],
    ['long, the person quiet', { ...at, tokens: 281_000 }, true],
    ['long, the person just wrote', { ...at, tokens: 281_000, personAt: 98 * MIN }, false],
    ['nearly full: a minute of quiet is enough', { ...at, tokens: 345_000, personAt: 99 * MIN }, true],
    ['a turn that ended this second', { ...at, tokens: 345_000, turnEndAt: at.now - 1000 }, false],
    ['no turn yet in this run', { ...at, tokens: 345_000, turnEndAt: 0 }, false],
    ['size unknown', { ...at, tokens: 0 }, false],
    ['ended for a message two minutes ago', { ...at, tokens: 290_000, endedAt: 98 * MIN }, false],
    ['ended six minutes ago', { ...at, tokens: 290_000, endedAt: 94 * MIN }, true],
    ['a small window is full sooner', { ...at, tokens: 145_000, window: 200_000 }, true]
  ])('%s', (_, o, due) => expect(tidyDue(o)).toBe(due))

  it('gives way while there is room', () => {
    expect(givesWay({ tokens: 330_000, window: 1_000_000 })).toBe(true)
    expect(givesWay({ tokens: 350_000, window: 1_000_000 })).toBe(false)
  })
  it('says it in plain words, with the time', () => {
    expect(tidyingLine(0, () => '19:13')).toBe('Tidying up its memory, your message is next. This takes one to three minutes (since 19:13).')
  })
})
