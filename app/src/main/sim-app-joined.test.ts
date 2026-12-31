import { existsSync } from 'fs'
import { join } from 'path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SimOwners } from './sim-owners'
import { SimAppCleanup } from './sim-app-cleanup-core'
import { setSimAppActivity } from './sim-app-activity'

/**
 * Joined test runs (#810, main/sim-joined.ts) and the app clean-up: an agent whose tests another one runs has left the
 * line, and its app must stay until the results are in. The two merge without a conflict, so this wakes up as soon as
 * sim-joined.ts is here and fails until `simWants` (sim-handoff.ts) lists the runs' agents too.
 */
const U = '00000000-0000-4000-8000-00000000FA4E' // made up: no such device
const st = vi.hoisted(() => ({ owners: null as unknown as SimOwners }))
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./store', () => ({
  getChat: (id: string) => ({ id, title: id }),
  getDb: () => ({ prepare: () => ({ get: (id: string) => ({ title: id }) }) })
}))
vi.mock('./simulator', () => ({
  get simOwners() {
    return st.owners
  },
  chatsOnSimulator: (u: string) => [st.owners.ownerOf(u)].filter(Boolean),
  listDevices: async () => [],
  isMirroring: () => false,
  simForChat: () => null,
  releaseSimulatorClaims: (u: string) => st.owners.forgetDevice(u)
}))
vi.mock('./sim-cleanup', () => ({
  isAgentBusy: () => true,
  chatFacts: () => ({ done: false, closed: false }),
  namedByCommands: async () => new Set(),
  scanSimulators: async () => [],
  noteSimWaiting: () => undefined,
  clearSimWaiting: () => undefined
}))
import { afterRelease, reserveSimulator, simWaiters, simWanted, startSimLine } from './sim-handoff'
afterEach(() => setSimAppActivity(undefined))

describe.skipIf(!existsSync(join(__dirname, 'sim-joined.ts')))('A is covered by the joined run of B', () => {
  const start = (): void => {
    st.owners = new SimOwners()
    const now = Date.now()
    const deps = {
      load: () => JSON.stringify({ [U]: [{ chatId: 'B', since: now - 2_000 }, { chatId: 'C', since: now - 1_000 }] }),
      loadRuns: () => JSON.stringify([{ udid: U, by: 'B', at: now, covers: [{ chatId: 'A', since: now - 2_000 }] }]),
      save: () => undefined,
      saveRuns: () => undefined,
      now: Date.now,
      stopped: () => false,
      runs: () => false,
      tell: async () => ({ ok: true })
    }
    startSimLine(deps)
  }
  it('its runner stays when the device goes to B', async () => {
    start()
    const id = 'a.xctrunner'
    const apps: Record<string, unknown> = {}
    const removed: string[] = []
    const cleaner = new SimAppCleanup({
      now: Date.now,
      log: () => undefined,
      unused: async () => true,
      unclaimed: () => !st.owners.ownerOf(U),
      waiting: simWaiters,
      active: () => false,
      simctl: async (args) => {
        if (args[0] === 'listapps') return JSON.stringify(apps)
        removed.push(args[2])
        return ''
      }
    })
    await cleaner.sweep({ udid: U, shared: true, booted: true })
    cleaner.used(U, 'A')
    apps[id] = { ApplicationType: 'User', CFBundleIdentifier: id, Bundle: 'file:///a' }
    cleaner.released(U, 'A')
    setSimAppActivity(cleaner)
    afterRelease(U)
    await vi.waitFor(() => expect(st.owners.ownerOf(U)).toBe('B'))
    expect(removed).toEqual([])
  })
  it('it still counts as waiting after B began, until the results are in', () => {
    start()
    afterRelease(U)
    expect(reserveSimulator('B', U)).toBe(true)
    expect(simWaiters(U)).toContain('A')
    expect(simWanted('A')).toBe(true)
  })
})
