import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  asComputerTool,
  basePaneOf,
  computerActing,
  heldPages,
  holdHooks,
  holdPage,
  isHeld,
  letGo
} from './login-hold'

const was = { ...holdHooks }
afterEach(() => {
  heldPages.clear()
  Object.assign(holdHooks, was)
})
const run = (): Promise<string> =>
  asComputerTool(
    async () => 'ran',
    (why) => why
  )

describe('a page the person just filled', () => {
  it('holds the chat’s pane and all its tabs, no other chat', () => {
    expect(basePaneOf('w::c::t2')).toBe('w::c')
    holdPage('w::c', { since: 1 })
    expect(isHeld('w::c')).toBe(true)
    expect(isHeld('w::c::t2')).toBe(true)
    expect(isHeld('w::c2')).toBe(false)
  })
  it('keeps the chat closed until every filled page of it is through', async () => {
    const [one, two] = [{ since: 1 }, { since: 2 }]
    holdPage('w::c', one)
    holdPage('w::c', two)
    letGo('w::c', two)
    expect(isHeld('w::c')).toBe(true)
    expect(await run()).toMatch(/signing in/)
    letGo('w::c', two)
    expect(isHeld('w::c')).toBe(true)
    letGo('w::c', one)
    expect(isHeld('w::c')).toBe(false)
    expect(heldPages.size).toBe(0)
  })
  it('computer tools wait for every chat’s pages, each settled first', async () => {
    const a = { since: 1 }
    const b = { since: 1 }
    holdPage('w::a', a)
    holdPage('w::b', b)
    holdHooks.settle = async (base) => (base === 'w::a' ? letGo('w::a', a) : undefined)
    expect(await run()).toMatch(/signing in/)
    expect([...heldPages.keys()]).toEqual(['w::b'])
    holdHooks.settle = async () => letGo('w::b', b)
    expect(await run()).toBe('ran')
  })
  it('a computer tool counts as acting for as long as it runs, and its end counts again', async () => {
    const used = vi.fn()
    holdHooks.computerUsed = used
    let end = (): void => {}
    const long = asComputerTool(
      () => new Promise<string>((r) => (end = () => r('ran'))),
      (why) => why
    )
    await new Promise((r) => setTimeout(r, 5))
    expect(computerActing()).toBe(true)
    expect(used).toHaveBeenCalledTimes(1)
    end()
    expect(await long).toBe('ran')
    expect(computerActing()).toBe(false)
    expect(used).toHaveBeenCalledTimes(2)
    await expect(
      asComputerTool(
        async () => {
          throw new Error('no')
        },
        () => undefined as never
      )
    ).rejects.toThrow('no')
    expect(computerActing()).toBe(false)
  })
})
