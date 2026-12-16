import { describe, it, expect } from 'vitest'
import { panesToSleep, isRoutinePane, PANE_IDLE_MS, type PaneLook } from './pane-sleep'

const MIN = 60_000
const base: PaneLook = {
  id: 'ws::chat',
  visible: false,
  compositing: false,
  usedAt: 0,
  audible: false,
  big: false,
  routine: false,
  alive: true
}

describe('panesToSleep', () => {
  it('closes a page hidden and unused for the idle time', () => {
    expect(panesToSleep([{ ...base, hiddenAt: 0 }], PANE_IDLE_MS)).toEqual(['ws::chat'])
    expect(panesToSleep([{ ...base, hiddenAt: 0 }], PANE_IDLE_MS - 1)).toEqual([])
  })

  it('a background page never shown counts from its last use', () => {
    expect(panesToSleep([{ ...base, usedAt: 10 * MIN }], 20 * MIN)).toEqual([])
    expect(panesToSleep([{ ...base, usedAt: 10 * MIN }], 25 * MIN)).toEqual(['ws::chat'])
  })

  it('an agent using a hidden page keeps it', () => {
    expect(panesToSleep([{ ...base, hiddenAt: 0, usedAt: 14 * MIN }], 20 * MIN)).toEqual([])
  })

  it('never closes a page on screen, parked for a picture, playing sound, big or a routine', () => {
    const now = 60 * MIN
    for (const p of [
      { visible: true },
      { compositing: true },
      { audible: true },
      { big: true },
      { routine: true },
      { alive: false }
    ])
      expect(panesToSleep([{ ...base, ...p }], now)).toEqual([])
  })

  it('takes several at once and leaves the fresh ones', () => {
    const now = 40 * MIN
    expect(
      panesToSleep(
        [
          { ...base, id: 'a', hiddenAt: 0 },
          { ...base, id: 'b', hiddenAt: 30 * MIN },
          { ...base, id: 'c::t1', usedAt: 1 }
        ],
        now
      )
    ).toEqual(['a', 'c::t1'])
  })

  it('knows a routine page', () => {
    expect(isRoutinePane('ws::routine')).toBe(true)
    expect(isRoutinePane('ws::chat')).toBe(false)
  })
})
