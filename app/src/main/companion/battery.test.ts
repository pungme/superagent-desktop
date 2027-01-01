import { describe, it, expect, vi } from 'vitest'
import { freshBattery, latestBattery, noteBattery, toWireBattery, watchBattery } from './battery'
import { parseBattery } from '../../shared/battery-floor'

describe('toWireBattery', () => {
  it('reads the percent and the charger from pmset', () => {
    const on =
      "Now drawing from 'AC Power'\n -InternalBattery-0 (id=1)\t83%; charging; 1:02 remaining"
    const off =
      "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t41%; discharging; 3:10 remaining"
    expect(toWireBattery(parseBattery(on))).toEqual({ percent: 83, pluggedIn: true })
    expect(toWireBattery(parseBattery(off))).toEqual({ percent: 41, pluggedIn: false })
  })
  it('says nothing for a Mac with no battery', () => {
    expect(toWireBattery(parseBattery("Now drawing from 'AC Power'\n"))).toBeNull()
  })
})

describe('the last reading', () => {
  it('is current for a few minutes only; a change read for the card also reaches the phones', async () => {
    vi.useFakeTimers()
    vi.stubEnv('COVE_E2E_BATTERY', '55')
    try {
      expect(latestBattery()).toBeUndefined()
      const told: unknown[] = []
      watchBattery(
        () => 0,
        (b) => told.push(b)
      )
      noteBattery({ percent: 56, pluggedIn: false })
      await freshBattery() // read this minute already
      expect(latestBattery()).toEqual({ percent: 56, pluggedIn: false })
      await freshBattery(true)
      expect(latestBattery()).toEqual({ percent: 55, pluggedIn: false })
      expect(told).toEqual([{ percent: 55, pluggedIn: false }])
      vi.setSystemTime(Date.now() + 10 * 60_000) // the Mac slept
      expect(latestBattery()).toBeUndefined()
      await freshBattery()
      expect(latestBattery()).toEqual({ percent: 55, pluggedIn: false })
      expect(told).toHaveLength(1)
    } finally {
      vi.unstubAllEnvs()
      vi.useRealTimers()
    }
  })
})
