import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

const values = vi.hoisted(() => new Map<string, string>())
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
  kvGet: (key: string) => values.get(key),
  kvSet: (key: string, value: string) => values.set(key, value),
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

function autoReply(proc: FakeBrowser): string[] {
  const methods: string[] = []
  proc.stdio[3]!.on('data', (chunk) => {
    for (const raw of String(chunk).split('\0').filter(Boolean)) {
      const m = JSON.parse(raw)
      methods.push(m.method)
      proc.stdio[4]!.write(
        JSON.stringify({
          id: m.id,
          sessionId: m.sessionId,
          result: { targetId: 'tab', sessionId: 'session', targetInfos: [] }
        }) + '\0'
      )
    }
  })
  return methods
}
it('P1: an unrelated human message leaves a user-closed browser closed', async () => {
  vi.stubEnv('COVE_E2E_QUIET', '0')
  try {
    const proc = browser()
    mocks.spawn.mockReturnValue(proc)
    const b = await import('./external-browser')
    const { handleBrowserUserMessage } = await import('./browser-user-message')
    b.setBrowserFor('p::chat', 'brave')
    const pending = b.ensureRunning('brave')
    await start(proc, 1)
    const conn = await pending
    conn.hadTabs = true
    proc.emit('exit', 0)
    handleBrowserUserMessage({ workspaceId: 'p', chatId: 'chat', text: 'ok thanks' })
    const attempt = b.retryBrowserForAgent('brave').catch((e) => e)
    await vi.advanceTimersByTimeAsync(15000)
    expect((await attempt).message).toContain('The user closed Brave')
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  } finally {
    vi.unstubAllEnvs()
  }
})
it('P2: a message in another chat cannot finish a person-started sign-in', async () => {
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  const b = await import('./external-browser')
  const { handleBrowserUserMessage } = await import('./browser-user-message')
  const pending = b.signInYourself('brave', undefined, { saveMs: 1 })
  await vi.advanceTimersByTimeAsync(0)
  handleBrowserUserMessage({ workspaceId: 'p', chatId: 'other', text: "I'm back" })
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).not.toHaveBeenCalled()
  proc.emit('exit', 0)
  await pending
})
it.each([
  'Why did you use Brave?',
  'did you open Chrome?',
  'who told you to use my browser',
  'do you use Brave?',
  'open a ticket about Brave',
  'use the logs to explain why Brave failed',
  'try to understand why you use my browser',
  'ok continue'
])('P3: retains refusal after %s', async (text) => {
  const a = await import('./browser-ask')
  a.noteUserMessage('chat', "Don't use my browser")
  a.noteUserMessage('chat', text)
  expect(
    a.decideBrowserUse({ current: 'builtin', lastUserText: a.browserPreference('chat') })
  ).toBe('refused')
  expect(a.userAskedForTheirBrowser(text)).toBe(false)
})
it.each(['can you use Brave now', 'use Brave'])(
  'explicit text requests a card without lifting refusal: %s',
  async (text) => {
    const a = await import('./browser-ask')
    a.noteUserMessage('chat', "Don't use my browser")
    a.noteUserMessage('chat', text)
    expect(
      a.decideBrowserUse({ current: 'builtin', lastUserText: a.browserPreference('chat') })
    ).toBe('refused')
    expect(a.browserNeedsClarification('chat')).toBe(true)
  }
)
it.each(['picker', 'phone picker', 'agent', 'Conductor'])(
  'P4: same connected browser preserves the tab through %s',
  async (caller) => {
    const proc = browser()
    const methods = autoReply(proc)
    mocks.spawn.mockReturnValue(proc)
    const b = await import('./external-browser')
    b.setBrowserFor('p::chat', 'brave')
    const page = await b.externalPage('p::chat::tab', 'brave')
    if (caller === 'picker') {
      b.registerExternalBrowserIpc()
      const handler = mocks.handle.mock.calls.find(([name]) => name === 'browsers:set')![1]
      expect(await handler(null, 'p::chat', 'brave')).toEqual({ ok: true })
    } else if (caller === 'phone picker') {
      await b.switchBrowser('p::chat', 'brave', { userInitiated: true })
    } else {
      const { useBrowserForChat } = await import('./browser-use')
      await useBrowserForChat('p::chat', 'chat', 'yours')
    }
    expect(b.existingExternalPage('p::chat::tab')).toBe(page)
    expect(methods).not.toContain('Target.closeTarget')
    expect(mocks.spawn).toHaveBeenCalledTimes(1)
  }
)

it('only the requesting chat can finish an agent-requested sign-in; notices and Conductor sends cannot', async () => {
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  const b = await import('./external-browser')
  const a = await import('./browser-ask')
  const { handleBrowserUserMessage } = await import('./browser-user-message')
  const pending = b.signInYourself('brave', undefined, { saveMs: 1, requestedByScope: 'p::owner' })
  await vi.advanceTimersByTimeAsync(0)
  for (const message of [
    { workspaceId: 'p', chatId: 'other', text: "I'm back" },
    { workspaceId: 'other-project', chatId: 'owner', text: "I'm back" },
    { workspaceId: 'p', chatId: 'owner', text: "I'm back", source: 'superagent' },
    { workspaceId: 'p', chatId: 'owner', text: '[Superagent] continue' }
  ])
    handleBrowserUserMessage(message)
  a.noteConductorSend('owner', 'continue the job')
  handleBrowserUserMessage({ workspaceId: 'p', chatId: 'owner', text: 'continue the job' })
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).not.toHaveBeenCalled()
  handleBrowserUserMessage({ workspaceId: 'p', chatId: 'owner', text: "I'm back" })
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  proc.emit('exit', 0)
  await pending
})

it('an unrelated message cannot reset an exhausted shared retry budget; a clear request can', async () => {
  mocks.spawn.mockImplementation(() => browser())
  const b = await import('./external-browser')
  const { handleBrowserUserMessage } = await import('./browser-user-message')
  b.setBrowserFor('p::chat', 'brave')
  for (const pause of [0, 5000, 30000]) {
    await vi.advanceTimersByTimeAsync(pause)
    const pending = (pause ? b.retryBrowserForAgent('brave') : b.ensureRunning('brave')).catch(
      (e) => e
    )
    await vi.advanceTimersByTimeAsync(15000)
    expect(await pending).toBeInstanceOf(Error)
    mocks.spawn.mock.results.at(-1)!.value.emit('exit', 1)
  }
  handleBrowserUserMessage({ workspaceId: 'p', chatId: 'chat', text: 'ok thanks' })
  await expect(b.retryBrowserForAgent('brave')).rejects.toThrow('after two retries')
  expect(mocks.spawn).toHaveBeenCalledTimes(3)
  b.setBrowserFor('p::chat', 'builtin')
  handleBrowserUserMessage({ workspaceId: 'p', chatId: 'chat', text: 'can you use Brave now' })
  const proc = browser()
  autoReply(proc)
  mocks.spawn.mockReturnValue(proc)
  await b.ensureRunning('brave')
  expect(mocks.spawn).toHaveBeenCalledTimes(4)
})

it('manual sign-in remains open after messages in the current chat, until the person presses Done', async () => {
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  const b = await import('./external-browser')
  const { handleBrowserUserMessage } = await import('./browser-user-message')
  b.setBrowserFor('p::chat', 'brave')
  const pending = b.signInYourself('brave', undefined, { saveMs: 1 })
  await vi.advanceTimersByTimeAsync(0)
  handleBrowserUserMessage({ workspaceId: 'p', chatId: 'chat', text: "I'm back" })
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).not.toHaveBeenCalled()
  b.finishSignIn('brave')
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  proc.emit('exit', 0)
  await pending
})

it('manual sign-in does not end merely because the agent idle timeout elapsed', async () => {
  const proc = browser()
  mocks.spawn.mockReturnValue(proc)
  const b = await import('./external-browser')
  const pending = b.signInYourself('brave', undefined, { saveMs: 1, idleMs: 5 })
  await vi.advanceTimersByTimeAsync(10)
  expect(proc.kill).not.toHaveBeenCalled()
  b.finishSignIn('brave')
  await vi.advanceTimersByTimeAsync(2)
  expect(proc.kill).toHaveBeenCalledExactlyOnceWith('SIGTERM')
  proc.emit('exit', 0)
  await pending
})
