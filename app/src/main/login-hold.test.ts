import { afterEach, describe, expect, it, vi } from 'vitest'
import { basePaneOf, computerHeld, heldPages, holdHooks, isHeld } from './login-hold'

const was = { ...holdHooks }
afterEach(() => {
  heldPages.clear()
  Object.assign(holdHooks, was)
})

describe('a page the person just filled', () => {
  it('holds the chat’s pane and all its tabs, no other chat', () => {
    expect(basePaneOf('w::c::t2')).toBe('w::c')
    heldPages.set('w::c', { since: 1 })
    expect(isHeld('w::c')).toBe(true)
    expect(isHeld('w::c::t2')).toBe(true)
    expect(isHeld('w::c2')).toBe(false)
  })
  it('every computer tool takes the offer off the screen first, and waits while a page is held', async () => {
    const used = vi.fn()
    holdHooks.computerUsed = used
    expect(await computerHeld()).toBeNull()
    expect(used).toHaveBeenCalledTimes(1)
    heldPages.set('w::c', { since: 1 })
    expect(await computerHeld()).toMatch(/signing in/)
    holdHooks.settle = async (b) => void heldPages.delete(b)
    expect(await computerHeld()).toBeNull()
  })
})
