import { afterEach, expect, it, vi } from 'vitest'
import { SimOwners } from './sim-owners'
import { SimAppCleanup } from './sim-app-cleanup-core'
import { setSimAppActivity } from './sim-app-activity'
const U = 'D3ACAEA0-8250-470C-AE50-432B0C6E4EE2'
const state = vi.hoisted(() => ({ owners: null as unknown as SimOwners }))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./store', () => ({ getChat: (id: string) => ({ id, title: id }),
  getDb: () => ({ prepare: () => ({ get: (id: string) => ({ title: id }) }) }) }))
vi.mock('./simulator', () => ({
  get simOwners() { return state.owners },
  chatsOnSimulator: (u: string) => [state.owners.ownerOf(u)].filter(Boolean),
  listDevices: async () => [], isMirroring: () => false,
  releaseSimulatorClaims: (u: string) => state.owners.forgetDevice(u)
}))
vi.mock('./sim-cleanup', () => ({
  isAgentBusy: () => true,
  chatFacts: () => ({ done: false, closed: false }),
  namedByCommands: async () => new Set(), scanSimulators: async () => [],
  noteSimWaiting: () => undefined, clearSimWaiting: () => undefined
}))
import { afterRelease, startSimLine, simHasWaiters } from './sim-handoff'
afterEach(() => { setSimAppActivity(undefined); vi.useRealTimers() })
it('two simultaneous queued handovers share one cleanup lease and grant only the first agent', async () => {
  vi.useFakeTimers()
  state.owners = new SimOwners()
  startSimLine({ load: () => JSON.stringify({ [U]: [
    { chatId: 'first', since: Date.now() }, { chatId: 'second', since: Date.now() + 1 }
  ] }), save: () => undefined, now: Date.now, stopped: () => false, tell: async () => ({ ok: true }) })
  const id = 'example.test.xctrunner'
  let installed = true
  let finish!: () => void
  const simctl = vi.fn(async (args: string[]) => {
    if (args[0] === 'listapps') return JSON.stringify({ [id]: { ApplicationType: 'User', CFBundleIdentifier: id } })
    return new Promise<string>((resolve) => { finish = () => { installed = false; resolve('') } })
  })
  const cleaner = new SimAppCleanup({ now: Date.now, log: () => undefined, simctl,
    unused: async (_u, handoff) => !state.owners.ownerOf(U) && (!!handoff || !simHasWaiters(U)),
    unclaimed: (_u, handoff) => !state.owners.ownerOf(U) && (!!handoff || !simHasWaiters(U)) })
  setSimAppActivity(cleaner)
  afterRelease(U); afterRelease(U)
  await vi.waitFor(() => expect(simctl).toHaveBeenCalledTimes(2))
  expect(state.owners.ownerOf(U)).toBeNull()
  expect(state.owners.claim('outsider', U)).toBe(false)
  finish()
  await vi.waitFor(() => expect(state.owners.ownerOf(U)).toBe('first'))
  expect(installed).toBe(false)
  installed = true // The first agent installs a NEW copy after acquiring ownership.
  await cleaner.sweep({ udid: U, shared: true, booted: true })
  expect(installed).toBe(true)
  expect(state.owners.claim('second', U)).toBe(false)
  expect(simctl.mock.calls.filter(([args]) => args[0] === 'uninstall')).toHaveLength(1)
})
