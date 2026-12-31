import { describe, it, expect, vi, beforeEach } from 'vitest'

// A fake pane: enough of a WebContents for navigate and screenshot.
const pane = {
  debugger: {
    attach: vi.fn(),
    on: vi.fn(),
    detach: vi.fn(),
    sendCommand: vi.fn(async (method: string) =>
      method === 'Page.captureScreenshot' ? { data: 'png' } : {}
    )
  },
  once: vi.fn(),
  // What the dialog hook asks of a pane (automation.ts hookDialogs).
  on: vi.fn(),
  listeners: () => [],
  removeAllListeners: vi.fn(),
  executeJavaScript: vi.fn(async () => undefined),
  loadURL: vi.fn(async () => undefined),
  getURL: () => 'https://example.com/',
  isDestroyed: () => false,
  isLoading: () => false
}
const sent: string[] = []
const calls: string[] = []
vi.mock('electron', () => ({ ipcMain: { on: vi.fn(), handle: vi.fn() } }))
vi.mock('./browser', () => ({
  getPaneWebContents: () => pane,
  pageFor: () => pane,
  paneForOffer: () => null,
  ensureCompositing: (id: string) => calls.push('park:' + id),
  releaseCompositing: (id: string) => calls.push('release:' + id),
  paneLog: vi.fn(),
  withoutStealingFocus: <T>(fn: () => T) => fn(),
  markAgentLoad: vi.fn()
}))
vi.mock('./util', () => ({
  broadcastToWindows: (channel: string) => sent.push(channel),
  pushBounded: vi.fn(),
  normalizeUrl: (u: string) => u
}))
vi.mock('./external-browser', () => ({
  externalBrowserForPane: () => null,
  externalPage: vi.fn()
}))

import { screenshot, navigate, SCREENSHOT_TIMEOUT_MS, PARK_IDLE_MS } from './automation'

beforeEach(() => {
  sent.length = 0
})

describe('the phone watching the browser', () => {
  it('pulls a frame without telling the Mac the agent is browsing', async () => {
    await screenshot('ws::chat', { quiet: true })
    expect(sent).not.toContain('browser:activity')
  })

  it('opens a page without popping the browser open on the Mac', async () => {
    await navigate('ws::chat', 'https://example.com', { quiet: true })
    expect(sent).not.toContain('browser:request-open')
    expect(sent).not.toContain('browser:activity')
  })

  it('still shows the agent’s own browsing on the Mac', async () => {
    await screenshot('ws::chat')
    expect(sent).toContain('browser:activity')
    sent.length = 0
    await navigate('ws::chat', 'https://example.com')
    expect(sent).toContain('browser:request-open')
  })
})

describe('a screenshot of a pane the window is not showing', () => {
  it('parks the pane so it paints, and puts it back once the agent is idle', async () => {
    vi.useFakeTimers()
    calls.length = 0
    await screenshot('ws::chat')
    expect(new Set(calls)).toEqual(new Set(['park:ws::chat']))
    await vi.advanceTimersByTimeAsync(PARK_IDLE_MS + 10)
    expect(calls.filter((c) => c.startsWith('release'))).toEqual(['release:ws::chat'])
    vi.useRealTimers()
  })

  it('parks it for reads and navigation too, not only screenshots', async () => {
    calls.length = 0
    await navigate('ws::chat2', 'https://example.com')
    expect(calls).toContain('park:ws::chat2')
  })

  it('fails fast with a clear message instead of hanging', async () => {
    vi.useFakeTimers()
    calls.length = 0
    pane.debugger.sendCommand.mockImplementationOnce(() => new Promise(() => {}))
    const p = screenshot('ws::chat').then(
      () => 'ok',
      (e: Error) => e.message
    )
    await vi.advanceTimersByTimeAsync(SCREENSHOT_TIMEOUT_MS + 10)
    expect(await p).toMatch(/timed out/)
    vi.useRealTimers()
  })
})
