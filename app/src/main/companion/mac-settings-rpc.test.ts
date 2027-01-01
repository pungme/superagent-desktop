import { beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({
  kv: {} as Record<string, string>,
  sent: [] as string[],
  did: [] as unknown[][],
  events: [] as Record<string, unknown>[],
  routines: [] as Record<string, unknown>[],
  ready: null as string | null,
  update: { state: 'idle' } as { state: string; next?: string; percent?: number; problem?: string },
  allowed: false,
  lid: false,
  clock: 1
}))

vi.mock('electron', () => ({
  app: { getVersion: () => '2.1.36' },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))
vi.mock('../hooks', () => ({ notifyPrefs: { done: true, needsYou: true } }))
vi.mock('../util', () => ({ broadcastToWindows: (c: string) => s.sent.push(c) }))
vi.mock('../store', () => ({
  DESKTOP_WORKSPACE_ID: '__desktop_chat__',
  kvGet: (k: string) => s.kv[k],
  kvSet: (k: string, v: string) => (s.kv[k] = v),
  addCalendarEvent: (e: object) => {
    const ev = { ...e, id: `e${s.events.length + 1}`, updatedAt: s.clock++ }
    s.events.push(ev)
    return ev
  },
  updateCalendarEvent: (id: string, patch: object) => {
    const i = s.events.findIndex((e) => e.id === id)
    return (s.events[i] = { ...s.events[i], ...patch, updatedAt: s.clock++ })
  },
  removeCalendarEvent: (id: string) => (s.events = s.events.filter((e) => e.id !== id)),
  listCalendarEvents: () => s.events,
  getDashboard: async (days: number) => ({ days }),
  getWorkspace: (id: string) => (id === 'w1' ? { id, path: '/p' } : undefined),
  listAllChats: () => [{ id: 'busy' }, { id: 'quiet', incognito: 1 }]
}))
vi.mock('../accounts', () => ({
  accountOrder: () => 'smart',
  usesOwnPriority: () => false,
  listAccounts: (p: string) =>
    p === 'claude'
      ? [
          { id: 'login', provider: p, name: 'Claude', kind: 'login', detail: 'me@x.com', needsAuth: null },
          { id: 'tok', provider: p, name: 'Work', kind: 'token', detail: '', needsAuth: 'expired: sk-secret' }
        ]
      : [],
  priorityList: () => [{ id: 'tok', provider: 'claude', name: 'Work', needsAuth: 'expired: sk-secret' }],
  reorderAccounts: (...a: unknown[]) => s.did.push(['reorder', ...a]),
  setAccountOrder: (...a: unknown[]) => s.did.push(['order', ...a]),
  setPriority: (...a: unknown[]) => s.did.push(['line', ...a])
}))
vi.mock('../cloud-cli', () => ({
  cloudStatus: async () => [
    { provider: 'aws', installed: true, signedIn: false, issue: 'token AKIASECRET is bad' },
    { provider: 'gcloud', installed: true, signedIn: true, account: 'me@x.com', scope: 'shop' },
    { provider: 'azure', installed: false, signedIn: false }
  ]
}))
vi.mock('../connectors', () => ({
  listConnectors: async () => [],
  knownConnectors: () => [
    { name: 'Slack', url: 'https://mcp.slack.com/?key=SECRET', status: 'needs-auth' }
  ]
}))
let governor = { holdBack: true, slots: 'auto', maxAgents: 12 }
vi.mock('../governor', () => ({
  governorSettings: () => governor,
  saveGovernorSettings: (n: typeof governor) => (governor = n)
}))
vi.mock('../lid-awake', () => ({
  LID_AT_THE_MAC: 'at the Mac',
  batteryFloor: () => 20,
  lidAwakeAllowed: () => s.allowed,
  lidAwakeEnabled: () => s.lid,
  macHasLid: async () => true,
  setBatteryFloor: (n: number) => s.did.push(['floor', n]),
  setLidAwakeFromPhone: async (on: boolean) => {
    s.did.push(['lid', on])
    s.lid = on
    return { ok: true, enabled: on }
  }
}))
vi.mock('../mail', () => ({ mailStatus: () => ({ supported: true, connected: true }) }))
vi.mock('../routines', () => ({
  createRoutine: (ws: string, path: string, prompt: string, intervalMs: number) => {
    const r = { id: `r${s.routines.length + 1}`, workspaceId: ws, path, prompt, intervalMs }
    s.routines.push(r)
    return r
  },
  updateRoutineAndTell: (id: string, patch: object) => {
    const r = s.routines.find((x) => x.id === id)
    if (r) Object.assign(r, patch)
    return !!r
  },
  deleteRoutine: (id: string) => (s.routines = s.routines.filter((r) => r.id !== id)),
  listRoutines: () => s.routines,
  listRoutineRuns: (id: string) => [{ id: 'run', routineId: id }]
}))
vi.mock('../skills', () => ({
  prepareSkills: async (...a: unknown[]) => {
    s.did.push(['prepare', ...a])
    return { error: 'No skill there.' }
  },
  installPrepared: vi.fn(),
  removeSkill: async () => ({ error: "This one can't be removed from here." })
}))
vi.mock('../updater', () => ({
  updateReadyVersion: () => s.ready,
  updateStatus: () => s.update,
  checkForUpdateNow: () => {
    s.did.push(['check'])
    s.update = { state: 'checking' }
  },
  installUpdateNow: () => s.did.push(['install'])
}))
vi.mock('./log', () => ({ isGenerating: (id: string) => id === 'busy' }))
vi.mock('./reaper', () => ({ backgroundOfChat: () => 0, subAgentsOfChat: () => 0 }))

import { notifyPrefs } from '../hooks'
import { startNotifyPrefs } from '../notify-prefs'
import { macSettingsRpc } from './mac-settings-rpc'

const ask = async (m: string, p?: unknown): Promise<unknown> => {
  const r = await macSettingsRpc(m, p)
  return r?.ok ? r.result : r && !r.ok ? r.error.code : null
}
const event = {
  title: 'Dentist',
  start: '2026-12-29T09:00',
  end: '2026-12-29T09:30',
  allDay: false,
  notes: '',
  color: '#3b82f6'
}

beforeEach(() => {
  Object.assign(s, { kv: {}, sent: [], did: [], events: [], routines: [], ready: null, allowed: false, lid: false })
  startNotifyPrefs()
})

describe('notifications', () => {
  it('switches one off for the pushes, keeps it, and tells the Mac', async () => {
    expect(await ask('mac.notifications', { done: false })).toEqual({ done: false, needsYou: true })
    expect(notifyPrefs.done).toBe(false)
    expect(s.kv).toEqual({ 'notify.done': '0' })
    expect(s.sent).toContain('mac-settings:changed')
    notifyPrefs.done = true
    startNotifyPrefs() // the app starts again
    expect(notifyPrefs.done).toBe(false)
  })
  it('only reads when nothing is given', async () => {
    await ask('mac.notifications')
    expect(s.sent).toEqual([])
  })
  it('takes over what the window had saved before', () => {
    s.kv = { 'cove.notifyNeedsYou': '0' }
    startNotifyPrefs()
    expect(notifyPrefs).toEqual({ done: true, needsYou: false })
    s.kv['notify.needsYou'] = '1' // the newer choice wins over the old key
    startNotifyPrefs()
    expect(notifyPrefs.needsYou).toBe(true)
  })
})

describe('calendar', () => {
  it('adds an event once however often its answer is lost', async () => {
    const a = (await ask('mac.calendarSave', { key: 'k1', ...event })) as { id: string }
    const b = (await ask('mac.calendarSave', { key: 'k1', ...event })) as { id: string }
    expect(b.id).toBe(a.id)
    expect(s.events).toHaveLength(1)
    expect(s.sent).toContain('calendar:changed')
  })
  it('does not write over a change made on the Mac meanwhile, nor bring back a deleted one', async () => {
    const a = (await ask('mac.calendarSave', { key: 'k2', ...event })) as { id: string; updatedAt: number }
    const save = { id: a.id, base: a.updatedAt, ...event, title: 'Later' }
    expect(await ask('mac.calendarSave', save)).toMatchObject({ title: 'Later' })
    expect(await ask('mac.calendarSave', save)).toBe('gone')
    await ask('mac.calendarRemove', { id: a.id })
    expect(await ask('mac.calendarSave', { id: a.id, ...event })).toBe('gone')
  })
  it("keeps an agent's own colour, takes no new one that is not hex", async () => {
    s.events.push({ id: 'a1', ...event, color: 'blue', updatedAt: 7 })
    const save = { id: 'a1', base: 7, ...event, color: 'blue', title: 'Later' }
    expect(await ask('mac.calendarSave', { ...save, color: 'url(x)' })).toBe('bad-params')
    expect(await ask('mac.calendarSave', save)).toMatchObject({ title: 'Later', color: 'blue' })
    expect(await ask('mac.calendarSave', { key: 'c1', ...event, color: 'red' })).toBe('bad-params')
  })
  it('cuts a long title and long notes, never through an emoji', async () => {
    const long = { title: `a${'🎉'.repeat(150)}`, notes: `a${'🎉'.repeat(3000)}` }
    const e = (await ask('mac.calendarSave', { key: 'c2', ...event, ...long })) as typeof long
    expect(e.title).toBe(`a${'🎉'.repeat(99)}`)
    expect(e.notes).toBe(`a${'🎉'.repeat(1999)}`)
  })
  it('refuses days that do not exist, an end before the start, and an event with no way to know it again', async () => {
    for (const wrong of [
      { start: '2026-02-31T09:00' },
      { end: '2026-12-29T08:00' },
      { allDay: true },
      { key: undefined }
    ])
      expect(await ask('mac.calendarSave', { key: 'k3', ...event, ...wrong })).toBe('bad-params')
    expect(s.events).toEqual([])
  })
})

describe('routines', () => {
  it('adds once, edits, and removes', async () => {
    const add = { key: 'q1', workspaceId: 'w1', prompt: ' Check the build ', intervalMinutes: 60 }
    await ask('mac.routineSave', add)
    const r = (await ask('mac.routineSave', add)) as { id: string }
    expect(s.routines).toHaveLength(1)
    expect(await ask('mac.routineSave', { id: r.id, prompt: 'New words' })).toMatchObject({ prompt: 'New words' })
    expect(await ask('mac.routineSave', { id: r.id, prompt: '  ' })).toBe('bad-params')
    await ask('mac.routineRemove', { id: r.id })
    expect(await ask('mac.routineSave', { id: r.id, prompt: 'x' })).toBe('gone')
  })
  it('does not change what an app’s agent does by itself', async () => {
    s.routines.push({ id: 'own', appId: 'a1', prompt: 'Write the report' })
    expect(await ask('mac.routineSave', { id: 'own', prompt: 'Something else' })).toBe('unavailable')
    expect(await ask('mac.routineSave', { id: 'own', intervalMinutes: 60 })).toBe('unavailable')
    expect(s.routines).toMatchObject([{ prompt: 'Write the report' }])
  })
  it('keeps the hour as the shortest, and needs a real project', async () => {
    const add = { key: 'q2', workspaceId: 'w1', prompt: 'x', intervalMinutes: 5 }
    expect(await ask('mac.routineSave', add)).toBe('bad-params')
    expect(await ask('mac.routineSave', { ...add, intervalMinutes: 60, workspaceId: 'no' })).toBe('not-found')
  })
})

describe('this Mac', () => {
  it('never opens the password dialog for the phone: the lid waits for the Mac', async () => {
    expect(await ask('mac.awake', { on: true })).toBe('unavailable')
    expect(s.did).toEqual([])
    expect(await ask('mac.awake')).toMatchObject({ on: false, needsMac: true })
    s.allowed = true
    expect(await ask('mac.awake', { on: true })).toMatchObject({ on: true, needsMac: false })
  })
  it('changes one limit and leaves the others', async () => {
    expect(await ask('mac.limits', { maxAgents: 4 })).toMatchObject({ maxAgents: 4, holdBack: true, slots: 'auto' })
    expect(await ask('mac.limits', { slots: 7 })).toBe('bad-params')
  })
  it('installs only the update the person was shown, and says who works', async () => {
    vi.useFakeTimers()
    expect(await ask('mac.updateInstall', { version: '2.2.0' })).toBe('unavailable')
    s.ready = '2.2.1'
    expect(await ask('mac.update')).toEqual({ current: '2.1.36', ready: '2.2.1', state: 'ready', working: 1, routines: 0, incognito: 1 })
    s.routines.push({ id: 'r', lastRunStatus: 'running' }, { id: 'q', lastRunStatus: 'ok' })
    expect(await ask('mac.update')).toMatchObject({ routines: 1 })
    expect(await ask('mac.updateInstall', { version: '2.2.0' })).toBe('gone')
    vi.runAllTimers()
    expect(s.did).toEqual([])
    await ask('mac.updateInstall', { version: '2.2.1' })
    expect(s.did).toEqual([]) // the answer goes out first
    vi.runAllTimers()
    expect(s.did).toEqual([['install']])
    vi.useRealTimers()
  })
  it('starts a check for the phone and says where the update stands', async () => {
    s.ready = null
    s.update = { state: 'idle' }
    expect(await ask('mac.updateCheck')).toMatchObject({ state: 'checking', ready: null })
    expect(s.did).toEqual([['check']])
    s.update = { state: 'downloading', next: '2.2.1', percent: 41.7 }
    expect(await ask('mac.update')).toMatchObject({ state: 'downloading', next: '2.2.1', percent: 42 })
    s.update = { state: 'failed', problem: 'no' }
    expect(await ask('mac.update')).toMatchObject({ state: 'failed', problem: 'no' })
    // What waits stays the news: a re-check of the same version and a failed one do not hide it.
    s.ready = '2.2.1'
    expect(await ask('mac.update')).toMatchObject({ state: 'ready' })
    expect(await ask('mac.update')).not.toHaveProperty('problem', 'no')
    s.update = { state: 'downloading', next: '2.2.1', percent: 3 }
    expect(await ask('mac.update')).toMatchObject({ state: 'ready' })
    // A newer one on its way, or a check the phone asked for, is shown, with the old one still installable.
    s.update = { state: 'downloading', next: '2.2.2', percent: 3 }
    expect(await ask('mac.update')).toMatchObject({ state: 'downloading', ready: '2.2.1' })
    s.update = { state: 'checking' }
    expect(await ask('mac.update')).toMatchObject({ state: 'checking', ready: '2.2.1' })
  })
  it('sets one kind of order at a time', async () => {
    await ask('mac.accountsOrder', { provider: 'claude', ids: ['tok', 'login'] })
    await ask('mac.accountsOrder', { line: [] })
    expect(s.did).toEqual([['reorder', 'claude', ['tok', 'login']], ['line', []]])
    expect(await ask('mac.accountsOrder', { line: [], order: 'smart' })).toBe('bad-params')
  })
})

it('says the status of a connection and no address, key or reason that could hold one', async () => {
  await ask('mac.connections')
  await vi.waitFor(async () => expect(await ask('mac.connections')).toMatchObject({ checking: false }))
  const said = await ask('mac.connections')
  expect(said).toMatchObject({
    items: [
      { id: 'mail', status: 'connected' },
      { id: 'cloud-aws', status: 'problem' },
      { id: 'cloud-gcloud', status: 'connected', detail: 'me@x.com · shop' },
      { id: 'cloud-azure', status: 'missing' },
      { name: 'Slack', status: 'sign-in' }
    ]
  })
  const all = JSON.stringify([said, await ask('mac.accountsOrder')])
  expect(all).not.toMatch(/SECRET|secret|https?:/)
})

it('has the Mac fetch a skill only from a link, never open its file picker', async () => {
  expect(await ask('mac.skillPrepare', { url: 'https://x.y/z', provider: 'claude' })).toBe('unavailable')
  expect(s.did[0]).toEqual(['prepare', { kind: 'link', url: 'https://x.y/z' }, 'claude', undefined, 'phone'])
})
