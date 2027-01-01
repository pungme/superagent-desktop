import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

const values = vi.hoisted(() => new Map<string, string>())
const mocks = vi.hoisted(() => ({
  broadcast: vi.fn(),
  path: vi.fn(() => '/test-profile'),
  cookies: vi.fn(() => 0n),
  approval: vi.fn(),
  spawn: vi.fn(),
  execFile: vi.fn(),
  handle: vi.fn(),
  showErrorBox: vi.fn(),
  owner: vi.fn(() => null as string | null),
  gone: vi.fn(() => false)
}))
vi.mock('./hooks', () => ({ requestApprovalOutcome: mocks.approval }))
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
  app: { getPath: mocks.path },
  ipcMain: { handle: mocks.handle, on: vi.fn() },
  dialog: { showErrorBox: mocks.showErrorBox }
}))
vi.mock('./store', () => ({
  DESKTOP_WORKSPACE_ID: 'desktop',
  kvGet: (key: string) => values.get(key),
  kvSet: (key: string, value: string) => values.set(key, value),
  kvByPrefix: () => new Map(),
  kvDel: vi.fn()
}))
vi.mock('./google-signin', () => ({ sessionCookieTime: mocks.cookies }))
vi.mock('./util', () => ({
  broadcastToWindows: mocks.broadcast,
  workspaceIdFromPane: (pane: string) => pane.split('::')[0]
}))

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
beforeEach(() => {
  mocks.approval.mockReset().mockResolvedValue('yes')
  mocks.broadcast.mockClear()
  mocks.path.mockReset().mockReturnValue('/test-profile')
  mocks.cookies.mockReset().mockReturnValue(0n)
  values.clear()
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

it('main rejects another chat Done even with the exact window id, and accepts owner Done', async () => {
  const b = await import('./external-browser')
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  const pending = b.signInYourself('brave', undefined, { saveMs: 1, requestedByScope: 'p::owner' })
  await vi.advanceTimersByTimeAsync(0)
  b.registerExternalBrowserIpc()
  const done = mocks.handle.mock.calls.find(([name]) => name === 'browsers:sign-in-done')![1]
  const window = mocks.broadcast.mock.calls.find(
    ([channel, s]) => channel === 'browsers:signing-in' && s.on
  )![1]
  expect(done(null, 'brave', window.windowId, 'p::other::tab')).toBe(false)
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).not.toHaveBeenCalled()
  expect(done(null, 'brave', window.windowId, 'p::owner::tab')).toBe(true)
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).toHaveBeenCalledOnce()
  proc.emit('exit', 0)
  await pending
})

it('manual sign-in remains finishable by its originating pane, but not another chat or a message', async () => {
  const b = await import('./external-browser')
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  const pending = b.signInYourself('brave', undefined, { saveMs: 1, openedByScope: 'p::manual' })
  await vi.advanceTimersByTimeAsync(0)
  b.registerExternalBrowserIpc()
  const done = mocks.handle.mock.calls.find(([name]) => name === 'browsers:sign-in-done')![1]
  const window = mocks.broadcast.mock.calls.find(
    ([channel, s]) => channel === 'browsers:signing-in' && s.on
  )![1]
  expect(window.requestedByScope).toBeUndefined()
  expect(window.doneScope).toBe('p::manual')
  expect(done(null, 'brave', window.windowId, 'p::other::tab')).toBe(false)
  b.finishSignInForChat('p::manual')
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).not.toHaveBeenCalled()
  expect(done(null, 'brave', window.windowId, 'p::manual::tab')).toBe(true)
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).toHaveBeenCalledOnce()
  proc.emit('exit', 0)
  await pending
})
