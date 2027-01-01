import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

const mocks = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  handle: vi.fn(),
  showErrorBox: vi.fn(),
  owner: vi.fn(() => null as string | null),
  gone: vi.fn(() => false)
}))
vi.mock('./browser-profile-owner', () => ({
  browserProfileOwner: mocks.owner,
  browserProfileOwnerGone: mocks.gone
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
  mocks.owner.mockReset().mockReturnValue(null)
  mocks.gone.mockReset().mockReturnValue(false)
  mocks.spawn.mockReset()
  mocks.execFile.mockReset().mockImplementation((_a, _b, _c, cb) => cb?.(null, ''))
  mocks.handle.mockClear()
  mocks.showErrorBox.mockClear()
})
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('explicit retries shared across chats, using only stand-in pipes', () => {
  it('caps concurrent agent retries at two after 5 and 30 seconds; ordinary calls stay latched', async () => {
    mocks.spawn.mockImplementation(() => browser())
    const { ensureRunning, retryBrowserForAgent, allowBrowserReopen } =
      await import('./external-browser')
    const fail = async (call: () => Promise<unknown>): Promise<void> => {
      const p = call().catch((e) => e)
      await vi.advanceTimersByTimeAsync(15_000)
      expect(((await p) as Error).message).toContain('Automatic retries')
      // The stand-in exited; never kill or signal a browser on failed startup.
      const proc = mocks.spawn.mock.results.at(-1)!.value
      expect(proc.kill).not.toHaveBeenCalled()
      proc.emit('exit', 1)
    }
    await fail(() => ensureRunning('brave'))
    await expect(retryBrowserForAgent('brave')).rejects.toThrow('Wait 5 seconds')
    await vi.advanceTimersByTimeAsync(5000)
    const many = Array.from({ length: 20 }, () => retryBrowserForAgent('brave').catch((e) => e))
    await vi.advanceTimersByTimeAsync(15_000)
    await Promise.all(many)
    expect(mocks.spawn).toHaveBeenCalledTimes(2)
    mocks.spawn.mock.results.at(-1)!.value.emit('exit', 1)
    await expect(retryBrowserForAgent('brave')).rejects.toThrow('Wait 30 seconds')
    await vi.advanceTimersByTimeAsync(30_000)
    await fail(() => retryBrowserForAgent('brave'))
    for (let i = 0; i < 20; i++) {
      await expect(retryBrowserForAgent('brave')).rejects.toThrow('after two retries')
      await expect(ensureRunning('brave')).rejects.toThrow('Automatic retries')
    }
    expect(mocks.spawn).toHaveBeenCalledTimes(3)
    allowBrowserReopen('brave')
    const p = ensureRunning('brave')
    await start(mocks.spawn.mock.results.at(-1)!.value, 1)
    await expect(p).resolves.toBeDefined()
    expect(mocks.spawn).toHaveBeenCalledTimes(4)
  })

  it('recovers once when an identified earlier profile holder exits, never while it remains', async () => {
    const { ensureRunning } = await import('./external-browser')
    mocks.owner.mockReturnValue('holder')
    await expect(ensureRunning('brave')).rejects.toThrow('already running')
    for (let i = 0; i < 20; i++)
      await expect(ensureRunning('brave')).rejects.toThrow('already running')
    expect(mocks.spawn).not.toHaveBeenCalled()
    mocks.gone.mockReturnValue(true)
    mocks.owner.mockReturnValue(null)
    mocks.spawn.mockReturnValue(browser())
    const retry = ensureRunning('brave').catch((e) => e)
    await vi.advanceTimersByTimeAsync(15_000)
    expect((await retry).message).toContain('Automatic retries')
    await expect(ensureRunning('brave')).rejects.toThrow('Automatic retries')
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })

  it('reselecting the same browser through Mac IPC authorizes one new attempt', async () => {
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    const { ensureRunning, registerExternalBrowserIpc, switchBrowser } =
      await import('./external-browser')
    const failed = ensureRunning('brave').catch((e) => e)
    await vi.advanceTimersByTimeAsync(15_000)
    await failed
    registerExternalBrowserIpc()
    const handler = mocks.handle.mock.calls.find(([name]) => name === 'browsers:set')![1]
    proc.stdio[3]!.on('data', (chunk) => {
      for (const raw of String(chunk).split('\0').filter(Boolean)) {
        const message = JSON.parse(raw)
        proc.stdio[4]!.write(
          JSON.stringify({ id: message.id, result: { targetId: 't', targetInfos: [] } }) + '\0'
        )
      }
    })
    const retry = handler(null, 'project::chat', 'brave')
    await vi.advanceTimersByTimeAsync(0)
    expect(await retry).toEqual({ ok: true })
    // Phone RPC uses this same userInitiated switch without opening a window.
    expect(await switchBrowser('project::chat', 'brave', { userInitiated: true })).toEqual({
      ok: true
    })
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  })
})

it('agent retries cannot reopen a browser the person closed', async () => {
  vi.stubEnv('COVE_E2E_QUIET', '0')
  try {
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    const { ensureRunning, retryBrowserForAgent } = await import('./external-browser')
    const pending = ensureRunning('brave')
    await start(proc, 1)
    const conn = await pending
    conn.hadTabs = true
    proc.emit('exit', 0)
    await expect(retryBrowserForAgent('brave')).rejects.toThrow('The user closed Brave')
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    expect(proc.kill).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllEnvs()
  }
})

it('agent retries do not interrupt a sign-in in progress', async () => {
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  const { signInYourself, retryBrowserForAgent } = await import('./external-browser')
  const signin = signInYourself('brave')
  await vi.advanceTimersByTimeAsync(0)
  await expect(retryBrowserForAgent('brave')).rejects.toThrow('open for sign-in')
  expect(mocks.spawn).toHaveBeenCalledTimes(1)
  expect(proc.kill).not.toHaveBeenCalled()
  proc.emit('exit', 0)
  await signin
})
