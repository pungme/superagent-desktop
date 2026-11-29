import { describe, expect, it } from 'vitest'
import { stepToward } from './animated-number'

describe('stepToward', () => {
  it('moves toward the target, never past it', () => {
    const next = stepToward(0, 100, 16)
    expect(next).toBeGreaterThan(0)
    expect(next).toBeLessThan(100)
  })

  it('snaps once within 1 of the target', () => {
    expect(stepToward(99.6, 100, 16)).toBe(100)
  })

  it('is frame-rate independent — a bigger dt closes more of the gap', () => {
    const small = stepToward(0, 100, 16)
    const big = stepToward(0, 100, 100)
    expect(big).toBeGreaterThan(small)
  })

  it('handles a target below the current value the same way (closes the gap)', () => {
    const next = stepToward(100, 0, 16)
    expect(next).toBeLessThan(100)
    expect(next).toBeGreaterThan(0)
  })
})

describe('the easing stops when it arrives', () => {
  it('moving is false once the number is there, so no frame is asked for', async () => {
    const { moving, stepToward } = await import('./animated-number')
    expect(moving(100, 100)).toBe(false)
    expect(moving(null, 100)).toBe(false)
    expect(moving(10, 100)).toBe(true)
    // from 0 to 100 at 60 frames a second, it arrives (and stops) within a second
    let d = 0
    let frames = 0
    while (moving(d, 100) && frames < 1000) {
      d = stepToward(d, 100, 16)
      frames++
    }
    expect(d).toBe(100)
    expect(frames).toBeLessThan(70)
  })
})
