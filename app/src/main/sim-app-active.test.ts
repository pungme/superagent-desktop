import { beforeEach, expect, it, vi } from 'vitest'

/** Whose apps on a shared simulator stay (sim-cleanup.ts `appOwnerActive`). */
const h = vi.hoisted(() => ({ row: undefined as { c: number | null; s: string | null } | undefined, broken: false, wanted: false }))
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
    return { prepare: () => ({ get: () => h.row }) }
  }
}))
vi.mock('./simulator', () => ({}))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./sim-handoff', () => ({ simWanted: () => h.wanted, simWaiters: () => [], simHasWaiters: () => false }))
const { appOwnerActive, setSimAgentProbe } = await import('./sim-cleanup')

const later = Date.now() + 60 * 60_000
let busy = false
beforeEach(() => {
  Object.assign(h, { row: { c: null, s: 'idle' }, broken: false, wanted: false })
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
  for (const s of ['waiting', 'needs-you']) {
    h.row = { c: null, s }
    expect(appOwnerActive('a', later)).toBe(true)
    h.row = { c: 1, s } // closed since
    expect(appOwnerActive('a', later)).toBe(false)
  }
  h.row = { c: null, s: 'done' }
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
