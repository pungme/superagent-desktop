import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { beforeEach, expect, it, vi } from 'vitest'

interface Row { c: number | null; s: string | null; at: number }
/** Whose apps on a shared simulator stay (sim-cleanup.ts `appOwnerActive`). */
const h = vi.hoisted(() => ({ row: undefined as Row | undefined, all: [] as (Row & { id: string; event?: number | null })[], broken: false, wanted: false, first: {} as Record<string, number>, cleared: '' }))
vi.mock('electron', () => ({
  ipcMain: { handle: () => undefined },
  dialog: {},
  BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] }
}))
vi.mock('./store', () => ({
  clearedKey: (id: string) => id,
  kvGet: (k: string) => (k === h.cleared ? '1' : null),
  kvSet: () => undefined,
  getChat: () => undefined,
  getDb: () => {
    if (h.broken) throw new Error('database is busy')
    return { prepare: () => ({ get: () => h.row, all: () => h.all }) }
  }
}))
vi.mock('./transcripts', () => ({ firstMessageAt: (id: string) => h.first[id] ?? null }))
vi.mock('./simulator', () => ({}))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./sim-handoff', () => ({ simWanted: () => h.wanted, simWaiters: () => [], simHasWaiters: () => false }))
const { activeAppOwners, appChangedAt, appInstalledAt, appOwnerActive, appOwnerSpans, setSimAgentProbe } = await import('./sim-cleanup')

const later = Date.now() + 60 * 60_000
const DAY = 24 * 60 * 60_000
/** Its last turn was two days ago. */
const old = later - 2 * DAY
let busy = false
beforeEach(() => {
  Object.assign(h, { row: { c: null, s: 'idle', at: old }, all: [], broken: false, wanted: false, first: {}, cleared: '' })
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
it('when agents began and had their last turn', () => {
  h.all = ['a', 'b', 'c'].map((id, i) => ({ id, c: null, s: 'waiting', at: 100 + i, event: i + 1 }))
  h.first = { a: 1, b: 2, c: 3 }
  h.cleared = 'b'
  expect([...appOwnerSpans(['a', 'b'])]).toEqual([['a', { began: 1, last: 100 }], ['b', { began: null, last: 101 }]])
  busy = true // its turn goes on: it always counts
  expect(appOwnerSpans(['a']).size).toBe(0)
  busy = false
  h.wanted = true
  expect(appOwnerSpans(['a']).size).toBe(0)
  h.wanted = false
  h.broken = true
  expect(appOwnerSpans(['a']).size).toBe(0)
})
it('an app is as old as its folder, unless that was copied here', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sim-app-'))
  try {
    const folder = join(root, 'Containers/Bundle/Application/00000000-0000-4000-8000-0000000000AA')
    const bundle = pathToFileURL(join(folder, 'A b.app')).href + '/'
    expect(await appInstalledAt(bundle)).toBeNull() // gone
    mkdirSync(join(folder, 'A b.app'), { recursive: true })
    const at = await appInstalledAt(bundle)
    expect(Math.abs(Date.now() - (at ?? 0))).toBeLessThan(60_000)
    expect(await appInstalledAt(pathToFileURL(root).href)).toBeNull()
    expect(await appInstalledAt('nonsense')).toBeNull()
    expect(await appChangedAt('nonsense')).toBeNull()
    // A new build put into the same, two days old folder.
    const before = new Date(Date.now() - 48 * 60 * 60_000)
    utimesSync(folder, before, before)
    rmSync(join(folder, 'A b.app'), { recursive: true })
    mkdirSync(join(folder, 'A b.app'))
    writeFileSync(join(folder, 'A b.app', 'A'), 'new build')
    expect(Math.abs(Date.now() - ((await appChangedAt(bundle)) ?? 0))).toBeLessThan(60_000)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
it.each<[string, number, number | null, number | null]>([
  ['its first message was edited and sent again later', 900, 1, 1],
  ['the first message is the earlier one', 1, 5, 1],
  ['its events are gone', 1, null, null]
])('when a chat began: %s', (_name, message, event, began) => {
  h.all = [{ id: 'a', c: null, s: 'waiting', at: 1000, event }]
  h.first = { a: message }
  expect(appOwnerSpans(['a']).get('a')).toEqual({ began, last: 1000 })
})
