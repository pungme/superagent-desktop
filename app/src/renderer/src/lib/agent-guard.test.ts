// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest'

/** When this window says that it shows none of the person's lists (main/self-guard.ts, listsMayShow). */
const said: boolean[] = []
let frames: (() => void)[] = []
const frame = (): void => frames.splice(0).forEach((f) => f())
beforeEach(() => {
  said.length = 0
  frames = []
  vi.resetModules()
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f))
  Object.assign(window, { cove: { agentLists: (on: boolean) => said.push(on) } })
})

it('a page just loaded says so after its first paint, not before', async () => {
  ;(await import('./agent-guard')).installAgentGuard()
  expect(said).toEqual([])
  frame()
  expect(said).toEqual([])
  frame()
  expect(said).toEqual([false])
})

it('and not at all when a list opened with it', async () => {
  const guard = await import('./agent-guard')
  guard.installAgentGuard()
  guard.markUnseen(document.body, true)
  frame()
  frame()
  expect(said).toEqual([true])
})
