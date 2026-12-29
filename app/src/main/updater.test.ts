import { beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({
  on: {} as Record<string, (arg?: unknown) => void>,
  checks: 0,
  answer: null as null | { resolve: (v: unknown) => void; reject: (e: Error) => void }
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.1.36',
    getPath: () => '/nowhere',
    getAppPath: () => '/nowhere',
    isPackaged: true,
    emit: vi.fn()
  },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: { isSupported: () => false },
  net: {},
  session: {}
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: (name: string, f: (arg?: unknown) => void) => (s.on[name] = f),
    setFeedURL: vi.fn(),
    checkForUpdates: () => {
      s.checks++
      return new Promise((resolve, reject) => (s.answer = { resolve, reject }))
    }
  }
}))
vi.mock('electron-updater/out/providers/GitHubProvider', () => ({ GitHubProvider: class {} }))
vi.mock('./update-executor', () => ({
  RecoveringUpdateExecutor: class {},
  isUpdateSessionError: () => false,
  UPDATE_REOPEN_MESSAGE: 'reopen'
}))
vi.mock('./transcripts', () => ({ allowQuit: vi.fn(), flushAllTranscripts: vi.fn() }))
vi.mock('./quit-drain', () => ({ drainBeforeQuit: vi.fn() }))
vi.mock('./store', () => ({ kvGet: () => undefined, kvSet: vi.fn() }))
vi.mock('./restart-resume', () => ({ recordInterrupted: () => [] }))
vi.mock('./loops', () => ({ saveLoopsForUpdate: () => 0 }))
vi.mock('fs', () => ({ appendFileSync: vi.fn() }))

const settle = (): Promise<void> => new Promise((r) => setImmediate(r))

async function fresh(): Promise<typeof import('./updater')> {
  vi.resetModules()
  s.on = {}
  s.checks = 0
  const u = await import('./updater')
  u.startAutoUpdate()
  return u
}

describe('update status for the phone', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] }))

  it('runs one check at a time, and none while it downloads', async () => {
    const u = await fresh()
    u.checkForUpdateNow()
    u.checkForUpdateNow()
    expect(s.checks).toBe(1)
    expect(u.updateStatus()).toEqual({ state: 'checking' })
    s.on['update-available']({ version: '2.2.0' })
    s.answer!.resolve({ updateInfo: { version: '2.2.0' } })
    await settle()
    s.on['download-progress']({ percent: 40 })
    expect(u.updateStatus()).toEqual({ state: 'downloading', next: '2.2.0', percent: 40 })
    u.checkForUpdateNow()
    expect(s.checks).toBe(1)
    s.on['update-downloaded']({ version: '2.2.0' })
    expect(u.updateReadyVersion()).toBe('2.2.0')
    expect(u.updateStatus()).toEqual({ state: 'idle' })
    u.checkForUpdateNow()
    expect(s.checks).toBe(2)
  })

  it('says up to date', async () => {
    const u = await fresh()
    u.checkForUpdateNow()
    s.on['update-not-available']()
    s.answer!.resolve({ updateInfo: { version: '2.1.36' } })
    await settle()
    expect(u.updateStatus()).toEqual({ state: 'upToDate' })
  })

  it('says in plain words why a check or a download failed, and can be asked again', async () => {
    const u = await fresh()
    u.checkForUpdateNow()
    const offline = new Error('net::ERR_INTERNET_DISCONNECTED')
    s.on['error'](offline)
    s.answer!.reject(offline)
    await settle()
    expect(u.updateStatus().problem).toMatch(/Couldn't reach the update server/)
    u.checkForUpdateNow()
    expect(s.checks).toBe(2)
    s.on['update-available']({ version: '2.2.0' })
    s.answer!.resolve({ updateInfo: { version: '2.2.0' } })
    await settle()
    s.on['error'](new Error('sha512 checksum mismatch at https://x/y?token=1'))
    expect(u.updateStatus()).toMatchObject({ state: 'failed', next: '2.2.0' })
    expect(u.updateStatus().problem).toMatch(/^The download did not work/)
    expect(u.updateStatus().problem).not.toMatch(/http|sha512/)
  })

  it('a download that ends without a word does not block later checks', async () => {
    const u = await fresh()
    u.checkForUpdateNow()
    s.on['update-available']({ version: '2.2.0' })
    s.answer!.resolve({ updateInfo: { version: '2.2.0' }, downloadPromise: Promise.resolve([]) })
    await settle()
    u.checkForUpdateNow()
    expect(s.checks).toBe(2)
  })
})
