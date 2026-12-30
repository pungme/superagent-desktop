import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const s = vi.hoisted(() => ({
  on: {} as Record<string, (arg?: unknown) => void>,
  checks: 0,
  answer: null as null | { resolve: (v: unknown) => void; reject: (e: Error) => void },
  native: {} as Record<string, () => void>,
  aborted: 0,
  quits: 0,
  exits: 0,
  notes: 0,
  sent: [] as string[]
}))

vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.1.36',
    getPath: () => '/nowhere',
    getAppPath: () => '/nowhere',
    isPackaged: true,
    emit: vi.fn(),
    exit: () => s.exits++
  },
  autoUpdater: { on: (name: string, f: () => void) => (s.native[name] = f) },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        destroy: () => undefined,
        webContents: { send: (c: string) => s.sent.push(c) }
      }
    ]
  },
  Notification: Object.assign(
    class {
      show(): void {
        s.notes++
      }
    },
    { isSupported: () => true }
  ),
  net: {},
  session: {}
}))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron-updater', () => ({
  autoUpdater: {
    on: (name: string, f: (arg?: unknown) => void) => (s.on[name] = f),
    setFeedURL: vi.fn(),
    quitAndInstall: () => s.quits++,
    checkForUpdates: () => {
      s.checks++
      return new Promise((resolve, reject) => (s.answer = { resolve, reject }))
    }
  }
}))
vi.mock('electron-updater/out/providers/GitHubProvider', () => ({ GitHubProvider: class {} }))
vi.mock('./update-executor', () => ({
  RecoveringUpdateExecutor: class {
    abortAll(): void {
      s.aborted++
    }
    release(): void {}
  },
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

const realPlatform = process.platform
async function fresh(platform: NodeJS.Platform = 'darwin'): Promise<typeof import('./updater')> {
  vi.resetModules()
  s.on = {}
  s.checks = 0
  s.native = {}
  s.aborted = s.quits = s.exits = s.notes = 0
  s.sent = []
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
  const u = await import('./updater')
  u.startAutoUpdate()
  return u
}

describe('update status for the phone', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval', 'clearTimeout'] }))
  afterEach(() => Object.defineProperty(process, 'platform', { value: realPlatform }))

  /** A check that found 2.2.0 and is downloading it. */
  async function downloading(u: typeof import('./updater'), extra: object = {}): Promise<void> {
    u.checkForUpdateNow()
    s.on['update-available']({ version: '2.2.0' })
    s.answer!.resolve({ updateInfo: { version: '2.2.0' }, ...extra })
    await settle()
  }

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
    s.native['update-downloaded']()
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

  it('gives up on a server that says nothing, and the next check really starts', async () => {
    const u = await fresh()
    u.checkForUpdateNow()
    await vi.advanceTimersByTimeAsync(59_000)
    expect(u.updateStatus().state).toBe('checking')
    await vi.advanceTimersByTimeAsync(2_000)
    expect(u.updateStatus()).toMatchObject({ state: 'failed' })
    expect(u.updateStatus().problem).toMatch(/Couldn't reach the update server/)
    expect(s.aborted).toBe(1)
    u.checkForUpdateNow()
    expect(s.checks).toBe(2)
    expect(u.updateStatus()).toEqual({ state: 'checking' })
  })

  it('gives up on a download that stops moving, cancels it, and can check again', async () => {
    const u = await fresh()
    let cancelled = 0
    await downloading(u, { cancellationToken: { cancel: () => cancelled++ } })
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    s.on['download-progress']({ percent: 41 })
    // Still moving: the limit counts from the last progress.
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    expect(u.updateStatus().state).toBe('downloading')
    await vi.advanceTimersByTimeAsync(2 * 60_000)
    expect(u.updateStatus()).toMatchObject({ state: 'failed', next: '2.2.0' })
    expect([cancelled, s.aborted]).toEqual([1, 1])
    expect(s.sent).toContain('update:error')
    // What the ended download says on its way out changes nothing.
    s.on['error'](new Error('cancelled'))
    expect(u.updateStatus().problem).toMatch(/^The download stopped/)
    u.checkForUpdateNow()
    expect(s.checks).toBe(2)
  })

  it('is ready only once macOS has staged it, and never forces an exit before', async () => {
    const u = await fresh()
    await downloading(u)
    s.on['update-downloaded']({ version: '2.2.0' })
    expect(u.updateReadyVersion()).toBeNull()
    expect(u.isUpdateDownloaded()).toBe(false)
    expect(s.sent).not.toContain('update:ready')
    expect(u.updateStatus()).toEqual({ state: 'downloading', next: '2.2.0', percent: 100 })
    s.native['update-downloaded']()
    expect(u.updateReadyVersion()).toBe('2.2.0')
    expect(s.sent).toContain('update:ready')
    // The two-hourly check hands the same one over again: still ready, told once.
    s.on['update-downloaded']({ version: '2.2.0' })
    s.native['update-downloaded']()
    expect(u.updateStatus()).toEqual({ state: 'idle' })
    expect(s.notes).toBe(1)
  })

  it('says it failed when macOS could not stage it, or never answers', async () => {
    const u = await fresh()
    await downloading(u)
    s.on['update-downloaded']({ version: '2.2.0' })
    s.on['error'](new Error('Code signature at URL did not pass validation'))
    expect(u.updateReadyVersion()).toBeNull()
    expect(u.updateStatus()).toMatchObject({ state: 'failed' })
    expect(u.updateStatus().problem).toMatch(/^macOS could not prepare/)
    await downloading(u)
    s.on['update-downloaded']({ version: '2.2.0' })
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(u.updateStatus().state).toBe('failed')
  })

  it('names a preparation that took too long, and takes its late answer', async () => {
    const u = await fresh()
    await downloading(u)
    s.on['update-downloaded']({ version: '2.2.0' })
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    expect(u.updateStatus().problem).toMatch(/^macOS did not finish preparing/)
    s.native['update-downloaded']()
    expect(u.updateReadyVersion()).toBe('2.2.0')
    expect(u.updateStatus()).toEqual({ state: 'idle' })
  })

  it('keeps the first reason when one failure is reported twice', async () => {
    const u = await fresh()
    await downloading(u)
    s.on['update-downloaded']({ version: '2.2.0' })
    const bad = new Error('Code signature at URL did not pass validation')
    s.on['error'](bad)
    s.on['error'](bad)
    expect(u.updateStatus().problem).toMatch(/^macOS could not prepare/)
  })

  it('has no second step on Windows', async () => {
    const u = await fresh('win32')
    await downloading(u)
    s.on['update-downloaded']({ version: '2.2.0' })
    expect(u.updateReadyVersion()).toBe('2.2.0')
    expect(s.native).toEqual({})
  })

  it('installs once however many confirm', async () => {
    const u = await fresh()
    await downloading(u)
    s.on['update-downloaded']({ version: '2.2.0' })
    s.native['update-downloaded']()
    u.installUpdateNow()
    u.installUpdateNow()
    await settle()
    await settle()
    u.installUpdateNow()
    await settle()
    await vi.advanceTimersByTimeAsync(5_000)
    expect([s.quits, s.exits]).toEqual([1, 1])
  })
})
