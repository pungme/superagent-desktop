import { describe, expect, it } from 'vitest'
import { CpuMeter, readTicks } from './cpu'

function meter() {
  const s = { at: 1_000_000, busy: 5_000, total: 90_000 }
  const m = new CpuMeter(
    () => ({ busy: s.busy, total: s.total }),
    () => s.at
  )
  /** `ms` go by on ten cores that are this busy. */
  const run = (ms: number, percent: number): void => {
    s.at += ms
    s.total += ms * 10
    s.busy += (ms * 10 * percent) / 100
  }
  return { s, m, run }
}

describe('how busy the Mac is', () => {
  it('says nothing at the first look, then the average since', () => {
    const { m, run } = meter()
    expect(m.percent()).toBeUndefined()
    run(100, 90)
    expect(m.percent()).toBeUndefined() // too short to mean anything
    run(4_900, 42)
    expect(m.percent()).toBe(43)
  })
  it('is the last half minute, not the time since somebody first looked', () => {
    const { m, run } = meter()
    m.look()
    for (let i = 0; i < 60; i++) (run(5_000, 95), m.look())
    for (let i = 0; i < 6; i++) (run(5_000, 10), m.look())
    expect(m.percent()).toBe(10)
  })
  it('a sleep, a clock set back or counters that start again: no number rather than an old one', () => {
    const { s, m, run } = meter()
    for (let i = 0; i < 5; i++) (m.look(), run(5_000, 95))
    run(60_000, 0)
    expect(m.percent()).toBeUndefined()
    run(5_000, 30)
    expect(m.percent()).toBe(30)
    s.at -= 3_600_000
    expect(m.percent()).toBeUndefined()
    run(5_000, 20)
    expect(m.percent()).toBe(20)
    Object.assign(s, { at: s.at + 5_000, busy: 0, total: 10 })
    expect(m.percent()).toBeUndefined()
  })
  it('reads this computer, cheaply', async () => {
    const a = readTicks()
    expect(a.total).toBeGreaterThan(a.busy)
    const m = new CpuMeter()
    await m.fresh()
    const p = m.percent()!
    expect(Number.isInteger(p) && p >= 0 && p <= 100).toBe(true)
  })
})
