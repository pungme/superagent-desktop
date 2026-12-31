import { afterEach, expect, it, vi } from 'vitest'
import { SimOwners } from './sim-owners'
import { SimAppCleanup } from './sim-app-cleanup-core'
import { beforeSimAppUse, setSimAppActivity } from './sim-app-activity'
const U = '00000000-0000-4000-8000-00000000FA4E' // made up: no such device
const state = vi.hoisted(() => ({ owners: null as unknown as SimOwners, released: (() => undefined) as (udid: string) => void }))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./store', () => ({ getChat: (id: string) => ({ id, title: id }),
  getDb: () => ({ prepare: () => ({ get: (id: string) => ({ title: id }) }) }) }))
vi.mock('./simulator', () => ({
  get simOwners() { return state.owners },
  chatsOnSimulator: (u: string) => [state.owners.ownerOf(u)].filter(Boolean),
  listDevices: async () => [], isMirroring: () => false,
  releaseSimulatorClaims: (u: string) => { state.owners.forgetDevice(u); state.released(u) }
}))
vi.mock('./sim-cleanup', () => ({
  isAgentBusy: (c: string) => c !== 'holder',
  chatFacts: () => ({ done: false, closed: false }),
  namedByCommands: async () => new Set(), scanSimulators: async () => [],
  noteSimWaiting: () => undefined, clearSimWaiting: () => undefined
}))
import { afterRelease, startSimLine, simHasWaiters, reserveSimulator, waitForSimulator } from './sim-handoff'
afterEach(() => { state.released = () => undefined; setSimAppActivity(undefined); vi.useRealTimers() })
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
it.each([false, true])('the first in line gets it although its call stops waiting during the clean-up (cleaner: %s)', async (on) => {
  state.owners = new SimOwners()
  startSimLine({ load: () => JSON.stringify({ [U]: [
    { chatId: 'first', since: Date.now() - 2_000 }, { chatId: 'second', since: Date.now() - 1_000 }
  ] }), save: () => undefined, now: Date.now, stopped: () => false, tell: async () => ({ ok: true }) })
  state.released = afterRelease
  state.owners.claim('holder', U)
  const id = 'x.xctrunner'
  if (on) setSimAppActivity(new SimAppCleanup({ now: Date.now, log: () => undefined, unused: async () => true,
    unclaimed: () => !state.owners.ownerOf(U),
    simctl: async (args) => {
      await new Promise((r) => setTimeout(r, 30))
      return args[0] === 'listapps' ? JSON.stringify({ [id]: { ApplicationType: 'User', CFBundleIdentifier: id } }) : ''
    } }))
  const r = await waitForSimulator('first', { udid: U, name: 'iPad' })
  await beforeSimAppUse(U)
  expect(r.took).toBe(true)
  expect(reserveSimulator('first', U)).toBe(true)
  await new Promise((r) => setTimeout(r, 50))
  expect(state.owners.ownerOf(U)).toBe('first')
})
