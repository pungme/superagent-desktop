import { describe, expect, it } from 'vitest'
import { createPauseController } from './review-pause'

function rig() {
  const shown: { id: string; what: string; ms: number }[] = []
  const hidden: string[] = []
  const timers: { fn: () => void; ms: number; live: boolean }[] = []
  const c = createPauseController(
    { show: (p) => shown.push(p), hide: (id) => hidden.push(id) },
    {
      setTimeout: (fn, ms) => {
        const t = { fn, ms, live: true }
        timers.push(t)
        return t
      },
      clearTimeout: (t) => {
        ;(t as { live: boolean }).live = false
      }
    }
  )
  return { c, shown, hidden, timers }
}

describe('review pause controller', () => {
  it('goes ahead when the countdown runs out', async () => {
    const { c, shown, timers, hidden } = rig()
    const p = c.review('Click "Send"', 4000)
    expect(shown[0].ms).toBe(4000)
    expect(timers[0].ms).toBe(4000)
    timers[0].fn()
    expect(await p).toBe('go')
    expect(hidden).toEqual([shown[0].id])
  })
  it('Cancel never goes ahead, and the timer is cleared', async () => {
    const { c, shown, timers } = rig()
    const p = c.review('x', 4000)
    expect(c.answer(shown[0].id, 'cancel')).toBe(true)
    expect(await p).toBe('cancel')
    expect(timers[0].live).toBe(false)
    expect(c.answer(shown[0].id, 'now')).toBe(false)
  })
  it('Do now goes at once; Stop ends every countdown as stopped', async () => {
    const { c, shown } = rig()
    const a = c.review('a', 4000)
    const b = c.review('b', 4000)
    expect(c.openCount()).toBe(2)
    c.answer(shown[0].id, 'now')
    expect(await a).toBe('go')
    c.stopAll()
    expect(await b).toBe('stopped')
    expect(c.openCount()).toBe(0)
  })
})
