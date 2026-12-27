import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('child_process', () => ({ spawn: mocks.spawn, execFile: vi.fn(), execFileSync: vi.fn() }))
vi.mock('fs', () => ({
  existsSync: () => true,
  mkdirSync: vi.fn(),
  mkdtempSync: vi.fn(),
  readFileSync: vi.fn(),
  rmSync: vi.fn(),
  statSync: vi.fn()
}))
vi.mock('electron', () => ({ app: { getPath: () => '/test-profile' }, ipcMain: {} }))
vi.mock('./store', () => ({ kvGet: vi.fn(), kvSet: vi.fn(), kvByPrefix: vi.fn(), kvDel: vi.fn() }))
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

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  mocks.spawn.mockReset()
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
    reply(proc, 1)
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
    reply(proc, 2)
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
