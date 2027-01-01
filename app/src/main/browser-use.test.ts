import { beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({
  current: 'brave',
  version: 0,
  retry: vi.fn(),
  switch: vi.fn(),
  say: vi.fn()
}))
vi.mock('./external-browser', () => ({
  browserFor: () => h.current,
  browserSelectionVersion: () => h.version,
  browserName: () => 'Brave',
  yourBrowser: () => 'brave',
  INCOGNITO_BROWSER: 'Incognito stays built-in',
  retryBrowserForAgent: h.retry,
  switchBrowser: h.switch
}))
vi.mock('./util', () => ({ broadcastToWindows: h.say }))
vi.mock('./companion/log', () => ({ record: vi.fn() }))
import { useBrowserForChat } from './browser-use'
import {
  clearBrowserPreference,
  noteBuiltinBrowserChoice,
  setBrowserPreferenceStore,
  browserPreference,
  noteUserMessage,
  noteConductorSend,
  resetBrowserAsk
} from './browser-ask'
beforeEach(() => {
  resetBrowserAsk()
  h.current = 'brave'
  h.version = 0
  h.retry.mockReset().mockResolvedValue(true)
  h.switch.mockReset().mockResolvedValue({ ok: true })
  h.say.mockReset()
})
it('same-browser requests retry and leave the quiet line in the target agent chat', async () => {
  expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toContain('now drive Brave')
  expect(h.retry).toHaveBeenCalledExactlyOnceWith('brave')
  expect(h.say).toHaveBeenCalledWith('chat:notice', {
    chatId: 'agent',
    text: 'Brave is connected again'
  })
})
it('never overwrites a newer selection while startup is pending', async () => {
  let finish!: (value: boolean) => void
  h.retry.mockReturnValue(
    new Promise<boolean>((resolve) => {
      finish = resolve
    })
  )
  const pending = useBrowserForChat('p::agent', 'agent', 'yours')
  h.current = 'builtin'
  h.version++
  finish(true)
  expect(await pending).toContain('Kept the newer choice')
  expect(h.switch).not.toHaveBeenCalled()
  expect(h.say).not.toHaveBeenCalled()
})
it('rechecks refusal after startup before switching', async () => {
  let finish!: (value: boolean) => void
  h.retry.mockReturnValue(
    new Promise<boolean>((resolve) => {
      finish = resolve
    })
  )
  const pending = useBrowserForChat('p::agent', 'agent', 'yours')
  noteUserMessage('agent', "Don't use my browser")
  finish(true)
  expect(await pending).toContain('Not switched')
  expect(h.switch).not.toHaveBeenCalled()
})
it.each(["Don't use my browser", 'Stay in the built-in browser'])(
  'retains %s after continue and ignores Conductor messages',
  async (instruction) => {
    noteUserMessage('agent', instruction)
    noteUserMessage('agent', 'continue')
    noteConductorSend('agent', 'use Brave')
    expect(noteUserMessage('agent', 'use Brave')).toBe(false)
    expect(browserPreference('agent')).toBe(instruction)
    expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toContain('Not switched')
    expect(h.retry).not.toHaveBeenCalled()
    clearBrowserPreference('agent') // The person confirms through the picker.
    expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toContain('now drive Brave')
  }
)
it.each(['The user closed Brave', 'Brave is open for sign-in'])(
  'propagates protection: %s',
  async (error) => {
    h.retry.mockRejectedValue(new Error(error))
    expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toBe(error)
    expect(h.switch).not.toHaveBeenCalled()
    expect(h.say).not.toHaveBeenCalled()
  }
)
it('built-in is always available without retrying a browser', async () => {
  await useBrowserForChat('p::agent', 'agent', 'built-in')
  expect(h.retry).not.toHaveBeenCalled()
  expect(h.switch).toHaveBeenCalledWith('p::agent', 'builtin')
})

it('a refusal survives a restart and mentioning Brave, until an explicit contrary choice', async () => {
  const saved = new Map<string, string>()
  const store = {
    get: (key: string) => saved.get(key),
    set: (key: string, value: string) => {
      saved.set(key, value)
    }
  }
  setBrowserPreferenceStore(store)
  noteUserMessage('agent', "Don't use my browser")
  resetBrowserAsk()
  setBrowserPreferenceStore(store)
  noteUserMessage('agent', 'Why did Brave fail?')
  expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toContain('Not switched')
  expect(h.retry).not.toHaveBeenCalled()
  clearBrowserPreference('agent') // Text cannot lift this saved refusal.
  expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toContain('now drive Brave')
})

it('explicit picker choices override stale text; choosing built-in retains a pane preference', async () => {
  noteUserMessage('agent', "Don't use my browser")
  clearBrowserPreference('agent')
  expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toContain('now drive Brave')
  h.retry.mockClear()
  noteBuiltinBrowserChoice('agent')
  noteUserMessage('agent', 'continue')
  expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toContain('Not switched')
  expect(h.retry).not.toHaveBeenCalled()
})

it.each(['Stay on the built-in pane', 'Stay in the pane', 'Stay here'])('honors an explicit pane preference: %s', async (instruction) => {
  noteUserMessage('agent', instruction)
  noteUserMessage('agent', 'continue')
  expect(await useBrowserForChat('p::agent', 'agent', 'yours')).toContain('Not switched')
  expect(h.retry).not.toHaveBeenCalled()
})
