import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * The wiring's two guards: a test instance never runs the cleanup (no size, no removal, no git, not
 * even the database), and a scheduled run waits while the Mac is busy.
 */
const h = vi.hoisted(() => ({
  execFile: vi.fn(),
  spawn: vi.fn(),
  getDb: vi.fn(),
  removeCopy: vi.fn(async () => true),
  kv: new Map<string, string>(),
  load: { load1: 1, cores: 18 },
  jobs: [] as { chatId: string; kind: string; state: 'running' | 'waiting'; since: number }[],
  idleSec: 3600,
  userData: ''
}))

vi.mock('child_process', async (orig) => ({
  ...(await orig<typeof import('child_process')>()),
  execFile: h.execFile,
  spawn: h.spawn
}))
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => h.userData },
  ipcMain: { handle: () => undefined, on: () => undefined },
  powerMonitor: { getSystemIdleTime: () => h.idleSec },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./store', () => ({
  appendChatEvent: () => undefined,
  deleteChat: () => undefined,
  getDb: h.getDb,
  kvGet: (k: string) => h.kv.get(k) ?? null,
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  markPendingBranch: () => undefined
}))
vi.mock('./session-git', () => ({ forgetGit: () => undefined }))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./chat-copy', () => ({ removeCopy: h.removeCopy }))
vi.mock('./conductor-load', () => ({
  loadSample: () => h.load,
  gateJobs: () => h.jobs
}))

import {
  autoRun,
  cardInfo,
  discardKept,
  foldersPreview,
  foldersView,
  keepForever,
  mode,
  previewCleanup,
  runCleanup,
  runFolderCleanup,
  runFolderSweep,
  scheduledSlowRun,
  startConductorCleanup,
  stopConductorCleanup
} from './conductor-cleanup'

const FLAGS = [
  'VITEST',
  'NODE_ENV',
  'COVE_USER_DATA',
  'COVE_PERF_DATA',
  'COVE_E2E_CLEANUP',
  'COVE_E2E_PROJECT',
  'CLAUDE_LIVE',
  'PLAYWRIGHT_TEST'
]
let saved: Record<string, string | undefined>
beforeEach(() => {
  saved = Object.fromEntries(FLAGS.map((k) => [k, process.env[k]]))
  for (const k of FLAGS) delete process.env[k]
  for (const k of Object.keys(process.env))
    if (k.startsWith('COVE_E2E') || k.startsWith('PW_TEST')) {
      saved[k] = process.env[k]
      delete process.env[k]
    }
  h.execFile.mockReset()
  h.spawn.mockReset()
  h.getDb.mockReset()
  h.getDb.mockImplementation(() => {
    throw new Error('the database was touched')
  })
  h.removeCopy.mockClear()
  h.kv.clear()
  h.load = { load1: 1, cores: 18 }
  h.jobs = []
  h.idleSec = 3600
  h.userData = mkdtempSync(join(tmpdir(), 'cove-cleanup-wiring-'))
})
afterEach(() => {
  stopConductorCleanup()
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

async function everyEntry(): Promise<void> {
  expect(await runFolderCleanup()).toBeNull()
  expect(await runFolderCleanup({ manual: true })).toBeNull()
  expect(await runCleanup(30, null)).toBeNull()
  expect(await autoRun()).toBeNull()
  expect(await previewCleanup(30)).toEqual([])
  expect(await foldersPreview()).toEqual([])
  expect((await discardKept('c1')).ok).toBe(false)
  expect(foldersView().count).toBe(0)
  expect(await scheduledSlowRun()).toBe('off')
  expect(await runFolderSweep()).toBeNull()
  expect(await runFolderSweep({ force: true })).toBeNull()
}

describe('off under test and real-data flags', () => {
  for (const env of [
    { VITEST: 'true' },
    { COVE_USER_DATA: '/tmp/copy', COVE_E2E_CLAUDE_BIN: '/x', NODE_ENV: 'production' },
    { COVE_PERF_DATA: '/tmp/copy' },
    { COVE_PERF_DATA: '/tmp/copy', COVE_E2E_CLEANUP: '1' },
    { COVE_E2E_PROJECT: '/tmp/p' }
  ])
    it(`does nothing with ${Object.keys(env).join(' + ')}`, async () => {
      Object.assign(process.env, env)
      expect(mode()).toBe('off')
      vi.useFakeTimers()
      try {
        startConductorCleanup({ busy: () => false })
        await vi.advanceTimersByTimeAsync(3 * 86_400_000)
      } finally {
        vi.useRealTimers()
      }
      await everyEntry()
      // No du, git or lsof, no database, nothing removed, no record.
      expect(h.execFile).not.toHaveBeenCalled()
      expect(h.spawn).not.toHaveBeenCalled()
      expect(h.getDb).not.toHaveBeenCalled()
      expect(h.removeCopy).not.toHaveBeenCalled()
      expect(h.kv.size).toBe(0)
    })
})

describe('skipped when the load is high', () => {
  it('the scheduled slow run waits, and marks nothing as run', async () => {
    expect(mode()).toBe('on')
    h.load = { load1: 135, cores: 18 }
    expect(await scheduledSlowRun()).toBe('busy')
    h.load = { load1: 2, cores: 18 }
    h.jobs = [{ chatId: 'x', kind: 'e2e', state: 'running', since: 0 }]
    expect(await scheduledSlowRun()).toBe('busy')
    expect(h.kv.has('conductor.cleanupLastRun')).toBe(false)
    expect(h.getDb).not.toHaveBeenCalled()
    expect(h.execFile).not.toHaveBeenCalled()
  })

  it('the scheduled slow run waits while the Mac is in use, and runs once a day at most', async () => {
    h.idleSec = 5
    expect(await scheduledSlowRun()).toBe('in-use')
    h.kv.set('conductor.cleanupLastRun', String(Date.now() - 3_600_000))
    h.idleSec = 3600
    expect(await scheduledSlowRun()).toBe('not-due')
    expect(h.getDb).not.toHaveBeenCalled()
  })

  it('the scheduled folder run waits; nothing is measured or judged', async () => {
    h.load = { load1: 135, cores: 18 }
    expect(await runFolderCleanup()).toBeNull()
    expect(h.getDb).not.toHaveBeenCalled()
    expect(h.execFile).not.toHaveBeenCalled()
  })

  it('the scheduled sweep of leftover folders waits, and marks nothing as run', async () => {
    h.load = { load1: 135, cores: 18 }
    expect(await runFolderSweep()).toBeNull()
    h.load = { load1: 2, cores: 18 }
    h.jobs = [{ chatId: 'x', kind: 'e2e', state: 'running', since: 0 }]
    expect(await runFolderSweep()).toBeNull()
    expect(h.kv.has('conductor.folderSweepLastRun')).toBe(false)
    expect(h.getDb).not.toHaveBeenCalled()
    expect(h.execFile).not.toHaveBeenCalled()
  })

  it('nothing runs at launch', async () => {
    h.getDb.mockImplementation(() => ({
      prepare: () => ({ all: () => [], get: () => undefined, run: () => undefined })
    }))
    vi.useFakeTimers()
    try {
      startConductorCleanup({ busy: () => false })
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(h.getDb).not.toHaveBeenCalled()
      expect(h.execFile).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('the Folders line never measures', () => {
  it('answers from the database alone, with no size until a dry run measured one', () => {
    h.getDb.mockImplementation(() => ({
      prepare: () => ({
        all: () => [{ id: 'a', workspaceId: 'w', cwd: tmpdir() + '/.worktrees/x' }]
      })
    }))
    const v = foldersView()
    expect(v.bytes).toBeNull()
    expect(h.execFile).not.toHaveBeenCalled()
  })
})

describe('every closed card says something while auto-delete is on', () => {
  const now = Date.now()
  const day = 86_400_000
  const db = (pinned: boolean) => ({
    prepare: () => ({ get: () => ({ p: pinned ? 1 : 0 }) })
  })
  it('a countdown for a plain closed agent, with or without a folder of its own', () => {
    h.getDb.mockImplementation(() => db(false))
    for (const cwd of [null, '/p/.worktrees/wt-1']) {
      const c = cardInfo('a', now - 2 * day, now - 9 * day, cwd)
      expect(c.keptReason).toBeUndefined()
      expect(c.deletesAt).toBe(now - 2 * day + 30 * day)
    }
  })
  it('a record with no close time still counts from its last activity (closedAt is the clock)', () => {
    h.getDb.mockImplementation(() => db(false))
    expect(cardInfo('a', now - 40 * day, now - 50 * day, null).deletesAt).toBeLessThan(now)
  })
  it('a closed card reads only its countdown: pinned, kept by the person, in the project folder, or holding work', () => {
    h.getDb.mockImplementation(() => db(true))
    const pinned = cardInfo('a', now - day, now, null)
    expect(pinned.keptReason).toBeUndefined()
    expect(pinned.removesInDays).toBeGreaterThan(0)
    h.getDb.mockImplementation(() => db(false))
    const inProject = cardInfo('a', now - day, now, '/Users/x/project')
    expect(inProject.keptReason).toBeUndefined()
    expect(inProject.deletesAt).toBeGreaterThan(now)
    keepForever('a')
    const kept = cardInfo('a', now - day, now, null)
    expect(kept.keptReason).toBeUndefined()
    expect(kept.deletesAt).toBeGreaterThan(now)
  })
  it('Off keeps no word', () => {
    h.kv.set('conductor.cleanupDays', '0')
    h.getDb.mockImplementation(() => db(false))
    const c = cardInfo('a', now - day, now, null)
    expect(c.deletesAt).toBeUndefined()
    expect(c.keptReason).toBeUndefined()
  })
})
