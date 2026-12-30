import { beforeEach, expect, it, vi } from 'vitest'

interface Row { c: number | null; s: string | null; at: number }
/** Whose apps on a shared simulator stay (sim-cleanup.ts `appOwnerActive`). */
const h = vi.hoisted(() => ({ row: undefined as Row | undefined, all: [] as (Row & { id: string })[], broken: false, wanted: false }))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  dialog: {},
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] }
}))
vi.mock('./store', () => ({
  kvGet: () => null,
  kvSet: () => undefined,
  getChat: () => undefined,
  getDb: () => {
    if (h.broken) throw new Error('database is busy')
    return { prepare: () => ({ get: () => h.row, all: () => h.all }) }
  }
}))
vi.mock('./simulator', () => ({}))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./sim-handoff', () => ({ simWanted: () => h.wanted, simWaiters: () => [], simHasWaiters: () => false }))
const { activeAppOwners, appOwnerActive, setSimAgentProbe } = await import('./sim-cleanup')

const later = Date.now() + 60 * 60_000
const DAY = 24 * 60 * 60_000
/** Its last turn was two days ago. */
const old = later - 2 * DAY
let busy = false
beforeEach(() => {
  Object.assign(h, { row: { c: null, s: 'idle', at: old }, all: [], broken: false, wanted: false })
  busy = false
  setSimAgentProbe(() => busy)
})
it('stays while the agent works, wants a simulator, or waits for something or somebody', () => {
  expect(appOwnerActive('a', later)).toBe(false)
  busy = true
  expect(appOwnerActive('a', later)).toBe(true)
  busy = false
  h.wanted = true
  expect(appOwnerActive('a', later)).toBe(true)
  h.wanted = false
  for (const s of ['waiting', 'needs-you', 'ready']) {
    h.row = { c: null, s, at: old }
    expect(appOwnerActive('a', later)).toBe(true)
    h.row = { c: 1, s, at: later } // closed since
    expect(appOwnerActive('a', later)).toBe(false)
  }
  h.row = { c: null, s: 'done', at: later }
  expect(appOwnerActive('a', later)).toBe(false)
  h.row = undefined // deleted
  expect(appOwnerActive('a', later)).toBe(false)
})
it('stays when it cannot be told: the database does not answer, or Superagent has only just started', () => {
  h.broken = true
  expect(appOwnerActive('a', later)).toBe(true)
  h.broken = false
  expect(appOwnerActive('a')).toBe(true)
})
it.each([null, 'idle', 'later'])('state %s says nothing about a question: it may wait for a day after its last turn', (s) => {
  h.row = { c: null, s, at: later - DAY + 1000 }
  expect(appOwnerActive('a', later)).toBe(true)
  h.row = { c: null, s, at: later - DAY }
  expect(appOwnerActive('a', later)).toBe(false)
})
it('the possible owners of an unknown app are all of these agents, or cannot be told', () => {
  h.all = [
    { id: 'asks', c: null, s: 'needs-you', at: old }, { id: 'ready', c: null, s: 'ready', at: old },
    { id: 'chat', c: null, s: null, at: later }, { id: 'old chat', c: null, s: null, at: old },
    { id: 'done', c: null, s: 'done', at: later }, { id: 'closed', c: 1, s: 'waiting', at: later }
  ]
  expect(activeAppOwners(later)).toEqual(['asks', 'ready', 'chat'])
  expect(activeAppOwners()).toBeNull() // only just started
  h.broken = true
  expect(activeAppOwners(later)).toBeNull()
})
