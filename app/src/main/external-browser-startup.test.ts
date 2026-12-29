import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  handle: vi.fn(),
  showErrorBox: vi.fn()
}))
vi.mock('child_process', () => ({
  spawn: mocks.spawn,
  execFile: mocks.execFile,
  execFileSync: vi.fn()
}))
vi.mock('fs', () => ({
  existsSync: () => true,
  mkdirSync: vi.fn(),
  mkdtempSync: vi.fn(),
  readFileSync: vi.fn(),
  rmSync: vi.fn(),
  statSync: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath: () => '/test-profile' },
  ipcMain: { handle: mocks.handle, on: vi.fn() },
  dialog: { showErrorBox: mocks.showErrorBox }
}))
vi.mock('./store', () => ({
  kvGet: vi.fn(),
  kvSet: vi.fn(),
  kvByPrefix: () => new Map(),
  kvDel: vi.fn()
}))
vi.mock('./google-signin', () => ({ sessionCookieTime: () => 0 }))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn(), workspaceIdFromPane: vi.fn() }))

type FakeBrowser = EventEmitter & {
  stdio: (PassThrough | null)[]
  kill: ReturnType<typeof vi.fn>
  exitCode: null
}
function browser(): FakeBrowser {
  return Object.assign(new EventEmitter(), {
    stdio: [null, null, null, new PassThrough(), new PassThrough()],
    kill: vi.fn(),
    exitCode: null
  })
}
function reply(proc: ReturnType<typeof browser>, id: number): void {
  proc.stdio[4]!.write(JSON.stringify({ id, result: {} }) + '\0')
}
/** Answer the version check `id`, then the tab watch and the first tab that follow it. */
async function start(proc: ReturnType<typeof browser>, id: number): Promise<void> {
  for (const n of [id, id + 1, id + 2]) {
    reply(proc, n)
    await vi.advanceTimersByTimeAsync(0)
  }
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  mocks.spawn.mockReset()
  mocks.execFile.mockClear()
  mocks.handle.mockClear()
  mocks.showErrorBox.mockClear()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('browser startup retry protection', () => {
  it('shares startup across 20 callers and does not expose an unready connection', async () => {
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    const { ensureRunning } = await import('./external-browser')
    let completed = 0
    const attempts = Array.from({ length: 20 }, () =>
      ensureRunning('brave').then((c) => {
        completed++
        return c
      })
    )
    await Promise.resolve()
    expect(completed).toBe(0)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    await start(proc, 1)
    const connections = await Promise.all(attempts)
    expect(new Set(connections).size).toBe(1)
    expect(completed).toBe(20)
    const args = mocks.spawn.mock.calls[0][1]
    expect(args).toContain('--remote-debugging-pipe')
    expect(args).not.toContain('--use-mock-keychain')
    expect(args.some((arg: string) => arg.startsWith('--password-store'))).toBe(false)
  })

  it('leaves a stalled browser alive, blocks retries and reuses it after an explicit retry', async () => {
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    const { ensureRunning, allowBrowserReopen, signInYourself } = await import('./external-browser')
    const first = ensureRunning('brave').catch((e) => e)
    await vi.advanceTimersByTimeAsync(15_000)
    expect((await first).message).toContain('Automatic retries are paused')
    expect(proc.kill).not.toHaveBeenCalled()
    allowBrowserReopen() // An unrelated message must not restart this loop.
    for (let i = 0; i < 20; i++)
      await expect(ensureRunning('brave')).rejects.toThrow('Automatic retries')
    await expect(signInYourself('brave')).rejects.toThrow('Automatic retries')
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    allowBrowserReopen('brave')
    const retry = ensureRunning('brave')
    await start(proc, 2)
    await expect(retry).resolves.toBeDefined()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })

  it.each(['exit', 'error'])(
    'blocks relaunch when the process emits %s before its first tab',
    async (event) => {
      const proc = browser()
      mocks.spawn.mockReturnValue(proc)
      const { ensureRunning } = await import('./external-browser')
      const first = ensureRunning('brave')
      proc.emit(event, event === 'error' ? new Error('spawn failed') : 1)
      await expect(first).rejects.toThrow('Automatic retries')
      await expect(ensureRunning('brave')).rejects.toThrow('Automatic retries')
      expect(mocks.spawn).toHaveBeenCalledTimes(1)
      expect(proc.kill).not.toHaveBeenCalled()
    }
  )
})

describe('first tab after startup', () => {
  it.each(['stalls', 'exits'])(
    'pauses retries when the browser answers, then %s before its first tab',
    async (how) => {
      const proc = browser()
      mocks.spawn.mockReturnValue(proc)
      const { ensureRunning } = await import('./external-browser')
      const first = ensureRunning('brave').catch((e) => e)
      reply(proc, 1)
      await vi.advanceTimersByTimeAsync(0)
      if (how === 'exits') proc.emit('exit', 1)
      else await vi.advanceTimersByTimeAsync(15_000)
      expect((await first).message).toContain('Automatic retries are paused')
      for (let i = 0; i < 20; i++)
        await expect(ensureRunning('brave')).rejects.toThrow('Automatic retries')
      expect(mocks.spawn).toHaveBeenCalledTimes(1)
      expect(proc.kill).not.toHaveBeenCalled()
    }
  )
})

describe('reviewed startup recovery paths', () => {
  it('handoff presentation and agent switches do not authorize a retry; a user choice does', async () => {
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    const { ensureRunning, showBrowserWindow, switchBrowser } = await import('./external-browser')
    const first = ensureRunning('brave').catch((e) => e)
    await vi.advanceTimersByTimeAsync(15_000)
    await first
    // browser_ask_user calls this before Done/Skip: neither needs to clear the latch.
    await showBrowserWindow('brave')
    await switchBrowser('another-chat', 'brave')
    await expect(ensureRunning('brave')).rejects.toThrow('Automatic retries')
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(mocks.execFile).not.toHaveBeenCalled()
    await switchBrowser('chat', 'brave', { userInitiated: true })
    const retry = ensureRunning('brave')
    await start(proc, 2)
    await expect(retry).resolves.toBeDefined()
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })

  it('intentional handover while startup is pending does not latch a failure after sign-in exits', async () => {
    const controlled = browser()
    const signIn = browser()
    const recovered = browser()
    mocks.spawn
      .mockReturnValueOnce(controlled)
      .mockReturnValueOnce(signIn)
      .mockReturnValueOnce(recovered)
    const { ensureRunning, signInYourself } = await import('./external-browser')
    const startup = ensureRunning('brave').catch((e) => e)
    const handover = signInYourself('brave')
    reply(controlled, 2) // Browser.close acknowledged; startup remains unanswered.
    controlled.emit('exit', 0)
    expect((await startup).message).toContain('handed over for sign-in')
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
    signIn.emit('exit', 0)
    await handover
    const retry = ensureRunning('brave')
    await start(recovered, 1)
    await expect(retry).resolves.toBeDefined()
    expect(mocks.spawn).toHaveBeenCalledTimes(3)
    expect(controlled.kill).not.toHaveBeenCalled()
  })

  it('explicit Sign in yourself reports a blocked startup visibly and returns failure', async () => {
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    const { ensureRunning, registerExternalBrowserIpc } = await import('./external-browser')
    const startup = ensureRunning('brave').catch((e) => e)
    await vi.advanceTimersByTimeAsync(15_000)
    await startup
    registerExternalBrowserIpc()
    const handler = mocks.handle.mock.calls.find(([name]) => name === 'browsers:sign-in')![1]
    const result = await handler(null, 'brave')
    expect(result).toEqual({ ok: false, error: expect.stringContaining('Automatic retries') })
    expect(mocks.showErrorBox).toHaveBeenCalledWith('Could not open sign-in', result.error)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(proc.kill).not.toHaveBeenCalled()
  })

  it.each(['sync', 'async'])(
    'explicit sign-in surfaces %s launch errors and releases its claim',
    async (mode) => {
      const failed = browser()
      if (mode === 'sync')
        mocks.spawn.mockImplementationOnce(() => {
          throw new Error('launch failed')
        })
      else mocks.spawn.mockReturnValueOnce(failed)
      const { registerExternalBrowserIpc, ensureRunning } = await import('./external-browser')
      registerExternalBrowserIpc()
      const handler = mocks.handle.mock.calls.find(([name]) => name === 'browsers:sign-in')![1]
      const result = handler(null, 'brave')
      await vi.advanceTimersByTimeAsync(0)
      if (mode === 'async') failed.emit('error', new Error('launch failed'))
      await expect(result).resolves.toEqual({ ok: false, error: 'launch failed' })
      expect(mocks.showErrorBox).toHaveBeenCalledWith('Could not open sign-in', 'launch failed')
      const recovered = browser()
      mocks.spawn.mockReturnValueOnce(recovered)
      const retry = ensureRunning('brave')
      await start(recovered, 1)
      await expect(retry).resolves.toBeDefined()
    }
  )
})
