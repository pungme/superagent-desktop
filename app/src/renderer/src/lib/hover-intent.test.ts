import { describe, expect, it } from 'vitest'
import { createHoverIntent } from './hover-intent'

/** A fake clock: timers fire only when the test moves time. */
function clock(): {
  now: () => number
  tick: (ms: number) => void
  timers: { set: (f: () => void, ms: number) => unknown; clear: (h: unknown) => void }
} {
  let t = 0
  let next = 1
  const q = new Map<number, { at: number; f: () => void }>()
  return {
    now: () => t,
    tick(ms) {
      const end = t + ms
      for (;;) {
        const due = [...q.entries()]
          .filter(([, v]) => v.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0]
        if (!due) break
        q.delete(due[0])
        t = due[1].at
        due[1].f()
      }
      t = end
    },
    timers: {
      set: (f, ms) => {
        const id = next++
        q.set(id, { at: t + ms, f })
        return id
      },
      clear: (h) => void q.delete(h as number)
    }
  }
}

function setup(): {
  c: ReturnType<typeof clock>
  log: (string | null)[]
  h: ReturnType<typeof createHoverIntent>
} {
  const c = clock()
  const log: (string | null)[] = []
  const h = createHoverIntent((id) => log.push(id), { showMs: 100, hideMs: 250 }, c.timers)
  return { c, log, h }
}

describe('hover intent for the card toolbar', () => {
  it('shows only after the pointer rests', () => {
    const { c, log, h } = setup()
    h.enter('a')
    c.tick(90)
    expect(log).toEqual([])
    c.tick(20)
    expect(log).toEqual(['a'])
  })

  it('a sweep down the list shows nothing', () => {
    const { c, log, h } = setup()
    for (const id of ['a', 'b', 'c', 'd']) {
      h.enter(id)
      c.tick(60)
      h.leave(id)
      c.tick(10) // the gap between cards
    }
    c.tick(1000)
    expect(log).toEqual([])
  })

  it('crossing the gap and coming back keeps it, no blink', () => {
    const { c, log, h } = setup()
    h.enter('a')
    c.tick(150)
    h.leave('a')
    c.tick(200)
    h.enter('a')
    c.tick(1000)
    expect(log).toEqual(['a'])
  })

  it('hands over to the next card at once once one is up', () => {
    const { c, log, h } = setup()
    h.enter('a')
    c.tick(150)
    h.leave('a')
    c.tick(30)
    h.enter('b')
    expect(log).toEqual(['a', 'b'])
    c.tick(1000)
    expect(log).toEqual(['a', 'b'])
  })

  it('hides after the grace once the pointer is gone', () => {
    const { c, log, h } = setup()
    h.enter('a')
    c.tick(150)
    h.leave('a')
    c.tick(240)
    expect(h.current()).toBe('a')
    c.tick(20)
    expect(log).toEqual(['a', null])
  })

  it('entering the same card again (a re-render) changes nothing', () => {
    const { c, log, h } = setup()
    h.enter('a')
    c.tick(150)
    h.enter('a')
    h.enter('a')
    c.tick(500)
    expect(log).toEqual(['a'])
  })

  it('clear drops it now', () => {
    const { c, log, h } = setup()
    h.enter('a')
    c.tick(150)
    h.clear()
    expect(log).toEqual(['a', null])
  })
})
