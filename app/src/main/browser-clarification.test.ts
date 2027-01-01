import { beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({
  current: 'builtin',
  version: 0,
  retry: vi.fn(),
  switch: vi.fn(),
  reopen: vi.fn(),
  approval: vi.fn()
}))
vi.mock('./external-browser', () => ({
  browserFor: () => h.current,
  browserSelectionVersion: () => h.version,
  browserName: () => 'Brave',
  yourBrowser: () => 'brave',
  INCOGNITO_BROWSER: 'private',
  retryBrowserForAgent: h.retry,
  switchBrowser: h.switch,
  finishSignInForChat: vi.fn(),
  allowBrowserReopen: h.reopen
}))
vi.mock('./hooks', () => ({ requestApprovalOutcome: h.approval }))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))
vi.mock('./companion/log', () => ({ record: vi.fn() }))
import { useBrowserForChat } from './browser-use'
import {
  classifyBrowserRequest,
  browserPreference,
  browserNeedsClarification,
  noteUserMessage,
  noteBuiltinBrowserChoice,
  resetBrowserAsk,
  setBrowserPreferenceStore,
  clearBrowserPreference
} from './browser-ask'
beforeEach(() => {
  resetBrowserAsk()
  h.current = 'builtin'
  h.version = 0
  h.retry.mockReset().mockResolvedValue(false)
  h.switch.mockReset().mockResolvedValue({ ok: true })
  h.reopen.mockReset()
  h.approval.mockReset().mockResolvedValue('no')
})
it.each([
  ['The update finished! Could you switch to Chrome now?', 'instruction'],
  ['Okay, please try Brave again.', 'instruction'],
  ['Please log in with my browser. Then check the order.', 'instruction'],
  ['Can you use Brave tomorrow?', 'unclear'],
  ['Maybe use Brave now?', 'unclear'],
  ['Use Brave if I approve later.', 'unclear'],
  ['Could you open it in Chrome at all?', 'unclear'],
  ['"Use Brave" is what the error says.', 'unclear'],
  ["'Use Brave'", 'unclear'],
  ['Use Brave was not what I asked for.', 'none'],
  ['Use Brave now. Never use my browser.', 'refusal'],
  ["Use Brave now. Don't.", 'refusal']
])('sentence decision: %s = %s', (text, decision) =>
  expect(classifyBrowserRequest(text)).toBe(decision)
)
it.each(['no', 'expired'])(
  'uncertainty presents a card; %s preserves refusal without a launch',
  async (answer) => {
    h.approval.mockResolvedValue(answer)
    noteUserMessage('chat', "Don't use my browser")
    noteUserMessage('chat', 'can you use Brave at all?')
    expect(browserNeedsClarification('chat')).toBe(true)
    expect(await useBrowserForChat('p::chat', 'chat', 'yours')).toContain('Not switched')
    expect(h.approval).toHaveBeenCalledOnce()
    expect(h.approval.mock.calls[0].slice(0, 3)).toEqual(['p', 'chat', 'Use Brave'])
    expect(browserPreference('chat')).toBe("Don't use my browser")
    expect(h.retry).not.toHaveBeenCalled()
    expect(h.switch).not.toHaveBeenCalled()
    expect(h.reopen).not.toHaveBeenCalled()
  }
)
it('only affirmative card permission lifts refusal; the picker also clears pending doubt', async () => {
  noteUserMessage('chat', "Don't use my browser")
  noteUserMessage('chat', 'can you use Brave at all?')
  h.approval.mockResolvedValue('yes')
  expect(await useBrowserForChat('p::chat', 'chat', 'yours')).toContain('now drive Brave')
  expect(h.reopen).toHaveBeenCalledExactlyOnceWith('brave')
  expect(h.switch).toHaveBeenCalledExactlyOnceWith('p::chat', 'brave')
  expect(browserNeedsClarification('chat')).toBe(false)
  noteUserMessage('chat', 'can you use Brave at all?')
  clearBrowserPreference('chat')
  expect(browserNeedsClarification('chat')).toBe(false)
})
it.each(['refusal', 'picker'])('a newer %s beats an old Yes answer', async (change) => {
  noteUserMessage('chat', "Don't use my browser")
  noteUserMessage('chat', 'can you use Brave at all?')
  let answer!: (value: string) => void
  h.approval.mockImplementation(
    () =>
      new Promise((resolve) => {
        answer = resolve
      })
  )
  const pending = useBrowserForChat('p::chat', 'chat', 'yours')
  await vi.waitFor(() => expect(h.approval).toHaveBeenCalledOnce())
  if (change === 'refusal') noteUserMessage('chat', "Don't use Brave")
  else {
    h.version++
    noteBuiltinBrowserChoice('chat')
  }
  answer('yes')
  expect(await pending).toContain('Kept the newer choice')
  expect(h.retry).not.toHaveBeenCalled()
  expect(h.reopen).not.toHaveBeenCalled()
  expect(h.switch).not.toHaveBeenCalled()
})
it('doubt arriving during startup asks before changing the setting', async () => {
  let finish!: (value: boolean) => void
  h.retry.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const pending = useBrowserForChat('p::chat', 'chat', 'yours')
  noteUserMessage('chat', 'can you use Brave at all?')
  finish(true)
  expect(await pending).toContain('Not switched')
  expect(h.approval).toHaveBeenCalledOnce()
  expect(h.switch).not.toHaveBeenCalled()
})
it('saved doubt survives restart; an explicit refusal anywhere suppresses a clarification', async () => {
  const saved = new Map<string, string>()
  const store = {
    get: (k: string) => saved.get(k),
    set: (k: string, v: string) => {
      saved.set(k, v)
    }
  }
  setBrowserPreferenceStore(store)
  noteUserMessage('chat', "Don't use my browser")
  noteUserMessage('chat', 'can you use Brave at all?')
  resetBrowserAsk()
  setBrowserPreferenceStore(store)
  expect(await useBrowserForChat('p::chat', 'chat', 'yours')).toContain('Not switched')
  expect(h.approval).toHaveBeenCalledOnce()
  h.approval.mockClear()
  noteUserMessage('chat', "Don't use my browser. Use Brave now.")
  expect(await useBrowserForChat('p::chat', 'chat', 'yours')).toContain('Not switched')
  expect(h.approval).not.toHaveBeenCalled()
})

it.each(['Use Brave now. Don’t use my browser.', "The error said 'use Brave'."])(
  'does not lift refusal for smart punctuation or a quoted instruction: %s',
  (text) => {
    noteUserMessage('chat', "Don't use my browser")
    noteUserMessage('chat', text)
    expect(browserPreference('chat')).not.toBe('Use my browser')
  }
)
it('only the browser named by the instruction gets retry permission, not an earlier mention', async () => {
  const { handleBrowserUserMessage } = await import('./browser-user-message')
  handleBrowserUserMessage({
    workspaceId: 'p',
    chatId: 'chat',
    text: 'Chrome failed earlier. Please use Brave now.'
  })
  expect(h.reopen).toHaveBeenCalledExactlyOnceWith('brave')
})
