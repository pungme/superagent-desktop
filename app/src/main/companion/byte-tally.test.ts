import { describe, expect, it } from 'vitest'
import { ByteTally } from './byte-tally'

describe('ByteTally', () => {
  it('logs once a minute, biggest kind first, then starts again', () => {
    let t = 0
    const lines: string[] = []
    const tally = new ByteTally((l) => lines.push(l), () => t, 60_000)
    tally.add('event', 2_000)
    tally.add('chats', 250_000)
    tally.add('chats', 250_000)
    expect(lines).toEqual([])
    t = 61_000
    tally.add('event', 1_000)
    expect(lines).toEqual(['503 KB: chats 500 KB in 2, event 3 KB in 2'])
    tally.flush()
    expect(lines).toHaveLength(1)
  })
})
