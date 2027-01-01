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

it.each(['other chat', 'manual window'])(
  'ordinary help card Done cannot close %s sign-in',
  async (mode) => {
    const b = await import('./external-browser')
    const { askBrowserHelp } = await import('./browser-help')
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    b.setBrowserFor('p::second', 'brave')
    const pending = b.signInYourself('brave', undefined, {
      saveMs: 1,
      requestedByScope: mode === 'other chat' ? 'p::first' : undefined
    })
    await vi.advanceTimersByTimeAsync(0)
    await askBrowserHelp('p::second::tab', 'second', 'Help with this page')
    await vi.advanceTimersByTimeAsync(2)
    expect(proc.kill).not.toHaveBeenCalled()
    proc.emit('exit', 0)
    await pending
  }
)
it('profile preparation failure releases claim and ownership before another attempt', async () => {
  const fs = await import('fs')
  vi.mocked(fs.mkdirSync).mockImplementationOnce(() => {
    throw new Error('profile unavailable')
  })
  const b = await import('./external-browser')
  await expect(
    b.signInYourself('brave', undefined, { requestedByScope: 'p::first' })
  ).rejects.toThrow('profile unavailable')
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  const next = b.signInYourself('brave', undefined, { saveMs: 1 })
  await vi.advanceTimersByTimeAsync(0)
  expect(mocks.spawn).toHaveBeenCalledTimes(1)
  b.finishSignInForChat('p::first')
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).not.toHaveBeenCalled()
  proc.emit('exit', 0)
  await next
})

it.each(['other chat', 'manual window'])(
  'even a without-agent card cannot adopt %s',
  async (mode) => {
    const b = await import('./external-browser')
    const { askBrowserHelp } = await import('./browser-help')
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    b.setBrowserFor('p::second', 'brave')
    const pending = b.signInYourself('brave', undefined, {
      saveMs: 1,
      requestedByScope: mode === 'other chat' ? 'p::first' : undefined
    })
    await vi.advanceTimersByTimeAsync(0)
    mocks.approval.mockImplementation(async () => {
      await b.openForPerson('brave', 'p::second::tab')
      return 'yes'
    })
    await askBrowserHelp('p::second::tab', 'second', 'Help here', true)
    await vi.advanceTimersByTimeAsync(2)
    expect(proc.kill).not.toHaveBeenCalled()
    proc.emit('exit', 0)
    await pending
  }
)
it('Done finishes exactly the sign-in opened by that help card', async () => {
  const b = await import('./external-browser')
  const { askBrowserHelp } = await import('./browser-help')
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  b.setBrowserFor('p::first', 'brave')
  mocks.approval.mockImplementation(async () => {
    await b.openForPerson('brave', 'p::first::tab')
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
    return 'yes'
  })
  await askBrowserHelp('p::first::tab', 'first', 'Sign in', true)
  await vi.advanceTimersByTimeAsync(31001)
  expect(proc.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  proc.emit('exit', 0)
})
it.each(['same chat', 'manual'])('a stale card cannot finish a newer %s sign-in', async (mode) => {
  const b = await import('./external-browser')
  const { askBrowserHelp } = await import('./browser-help')
  const first = browser(),
    next = browser()
  mocks.spawn.mockReturnValueOnce(first).mockReturnValueOnce(next)
  b.setBrowserFor('p::first', 'brave')
  let pending!: Promise<void>
  mocks.approval.mockImplementation(async () => {
    await b.openForPerson('brave', 'p::first::tab')
    await vi.advanceTimersByTimeAsync(0)
    first.emit('exit', 0)
    await vi.advanceTimersByTimeAsync(0)
    pending = b.signInYourself('brave', undefined, {
      saveMs: 1,
      requestedByScope: mode === 'same chat' ? 'p::first' : undefined
    })
    await vi.advanceTimersByTimeAsync(0)
    return 'yes'
  })
  await askBrowserHelp('p::first::tab', 'first', 'Sign in', true)
  await vi.advanceTimersByTimeAsync(2)
  expect(next.kill).not.toHaveBeenCalled()
  next.emit('exit', 0)
  await pending
})
it('a late exit after an error cannot clear the next sign-in claim', async () => {
  const b = await import('./external-browser')
  const failed = browser(),
    next = browser()
  mocks.spawn.mockReturnValueOnce(failed).mockReturnValueOnce(next)
  const first = b
    .signInYourself('brave', undefined, { requestedByScope: 'p::first' })
    .catch((e) => e)
  await vi.advanceTimersByTimeAsync(0)
  failed.emit('error', new Error('stand-in failed'))
  await first
  const pending = b.signInYourself('brave', undefined, { requestedByScope: 'p::second', saveMs: 1 })
  await vi.advanceTimersByTimeAsync(0)
  failed.emit('exit', 1)
  b.finishSignInForChat('p::second')
  await vi.advanceTimersByTimeAsync(2)
  expect(next.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  next.emit('exit', 0)
  await pending
})
it('Done before profile preparation completes prevents a delayed launch', async () => {
  const b = await import('./external-browser')
  mocks.spawn.mockReturnValue(browser())
  const offer = b.offerWithoutAgent('brave', 'p::first::tab')
  const opening = b.openForPerson('brave', 'p::first::tab')
  offer.finish()
  offer()
  await opening
  await vi.advanceTimersByTimeAsync(0)
  expect(mocks.spawn).not.toHaveBeenCalled()
})

it.each(['path', 'cookie baseline', 'spawn'])(
  'failure preparing %s releases ownership',
  async (phase) => {
    const b = await import('./external-browser')
    const fail = (): never => {
      throw new Error('preparation failed')
    }
    if (phase === 'path') mocks.path.mockImplementationOnce(fail)
    if (phase === 'cookie baseline') mocks.cookies.mockImplementationOnce(fail)
    if (phase === 'spawn') mocks.spawn.mockImplementationOnce(fail)
    await expect(
      b.signInYourself('brave', undefined, { requestedByScope: 'p::old' })
    ).rejects.toThrow('preparation failed')
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    const next = b.signInYourself('brave', undefined, { saveMs: 1 })
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.spawn).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.any(Object)
    )
    b.finishSignInForChat('p::old')
    await vi.advanceTimersByTimeAsync(2)
    expect(proc.kill).not.toHaveBeenCalled()
    proc.emit('exit', 0)
    await next
  }
)
it('the person’s Done button names one exact window, never a stale or other browser window', async () => {
  const b = await import('./external-browser')
  const brave = browser(),
    chrome = browser()
  mocks.spawn.mockReturnValueOnce(brave).mockReturnValueOnce(chrome)
  const pendingBrave = b.signInYourself('brave', undefined, { saveMs: 1 })
  const pendingChrome = b.signInYourself('chrome', undefined, { saveMs: 1 })
  await vi.advanceTimersByTimeAsync(0)
  b.registerExternalBrowserIpc()
  const done = mocks.handle.mock.calls.find(([name]) => name === 'browsers:sign-in-done')![1]
  done(null, 'brave', 'stale-window')
  await vi.advanceTimersByTimeAsync(2)
  expect(brave.kill).not.toHaveBeenCalled()
  expect(chrome.kill).not.toHaveBeenCalled()
  const window = mocks.broadcast.mock.calls.find(
    ([channel, s]) => channel === 'browsers:signing-in' && s.name === 'Brave' && s.on
  )![1]
  expect(window.windowId).toBeTruthy()
  done(null, 'brave', window.windowId)
  await vi.advanceTimersByTimeAsync(2)
  expect(brave.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  expect(chrome.kill).not.toHaveBeenCalled()
  brave.emit('exit', 0)
  chrome.emit('exit', 0)
  await Promise.all([pendingBrave, pendingChrome])
})
