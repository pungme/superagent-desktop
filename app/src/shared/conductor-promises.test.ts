import { describe, it, expect } from 'vitest'
import {
  STALE_AFTER_MS,
  describePromises,
  formatPromise,
  isStale,
  parsePromise,
  promiseKey,
  promisesWaitingOn
} from './conductor-promises'

const make = (
  what: string,
  waitingOn: string,
  updatedAt: number
): ReturnType<typeof parsePromise> =>
  parsePromise({
    key: promiseKey(what),
    text: formatPromise({ what, waitingOn, doneWhen: 'the files exist' }),
    updatedAt
  })

describe('promises: the loop the Conductor closes by itself', () => {
  it('round-trips what, who it waits on and what done looks like', () => {
    const p = make('Show the sidebar screenshots', '#106', 1000)
    expect(p).toMatchObject({
      key: 'promise: Show the sidebar screenshots',
      what: 'Show the sidebar screenshots',
      waitingOn: '#106',
      doneWhen: 'the files exist'
    })
  })

  it('finds the promises that wait on a session, by number or chat id, and no others', () => {
    const list = [
      make('Show the screenshots', '#106', 1),
      make('Cut the beta', 'both agents, #106 and #107', 1),
      make('Rename it', '#10', 1),
      make('By id', 'session abcd1234', 1)
    ]
    expect(promisesWaitingOn(list, { ticket: 106, chatId: 'zzzz' }).map((p) => p.what)).toEqual([
      'Show the screenshots',
      'Cut the beta'
    ])
    expect(promisesWaitingOn(list, { ticket: 10, chatId: 'zzzz' }).map((p) => p.what)).toEqual([
      'Rename it'
    ])
    expect(promisesWaitingOn(list, { ticket: null, chatId: 'abcd1234-ffff' })).toHaveLength(1)
  })

  it('lists open promises for the state block and marks a stale one', () => {
    const now = 10 * STALE_AFTER_MS
    const fresh = make('Show the screenshots', '#106', now - 3_600_000)
    const old = make('Cut the beta', '#107', now - 2 * STALE_AFTER_MS)
    expect(isStale(fresh, now)).toBe(false)
    expect(isStale(old, now)).toBe(true)
    const text = describePromises([fresh, old], now)
    expect(text).toContain(
      'Show the screenshots (waiting on: #106; done when: the files exist; 1 h old)'
    )
    expect(text).toContain('Cut the beta')
    expect(text).toContain(', STALE')
    expect(text).toContain('tell the person its status in one line')
    expect(describePromises([fresh], now)).not.toContain('STALE')
    expect(describePromises([], now)).toBe('')
  })
})
