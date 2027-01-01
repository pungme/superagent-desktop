import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The start prompt is saved as a file (Claude) or goes into the agent's own log: it may not name an incognito chat's page. */
const h = vi.hoisted(() => ({ on: new Map<string, (...a: unknown[]) => void>() }))
vi.mock('electron', () => ({
  app: { getPath: () => '/nowhere', on: () => undefined, isPackaged: false },
  ipcMain: { handle: () => undefined, on: (n: string, f: (...a: unknown[]) => void) => h.on.set(n, f) },
  BrowserWindow: { getAllWindows: () => [] }
}))
// No store open here: nobody picked a browser.
vi.mock('./store', async (real) => ({ ...(await real<object>()), kvGet: () => undefined }))
vi.mock('./mail', () => ({ mailConnected: () => false }))
const { buildAgentArgs } = await import('./claude/session')
const { codexThreadOptions } = await import('./codex/session')
const { agyBriefing } = await import('./antigravity/session')
const { registerChatBrowserTabsIpc } = await import('./chat-browser-tabs')
const { noteIncognito, resetIncognito } = await import('./incognito-ids')

const prompts: Record<string, (chatId: string) => string> = {
  Claude: (chatId) => buildAgentArgs({ workspaceId: 'ws', chatId }).join('\n'),
  Codex: (chatId) => codexThreadOptions({ workspaceId: 'ws', chatId }).developerInstructions ?? '',
  Antigravity: (chatId) => agyBriefing({ workspaceId: 'ws', chatId })
}

beforeEach(() => {
  resetIncognito()
  noteIncognito('secret')
  registerChatBrowserTabsIpc()
  for (const chat of ['secret', 'plain'])
    h.on.get('browser:tabs-report')!({}, `ws::${chat}`, [
      { id: `ws::${chat}`, url: `https://${chat}.example/zorvexquill`, title: 'Zorvexquill home', active: true }
    ])
})

describe.each(Object.keys(prompts))('the start prompt of %s', (agent) => {
  it('does not name the page open in an incognito chat', () => {
    expect(prompts[agent]('secret')).not.toMatch(/zorvexquill/i)
  })
  it('is, for an incognito chat, the same text as for one with no page open: nothing of the chat is in it', () => {
    noteIncognito('empty')
    expect(prompts[agent]('secret')).toBe(prompts[agent]('empty'))
  })
  it('still names the page open in an ordinary chat', () => {
    expect(prompts[agent]('plain')).toContain('Zorvexquill home — https://plain.example/zorvexquill')
  })
})

it('in Chats, an incognito chat is told of its own pane, not of the Computer it cannot use', () => {
  const of = (chatId: string): string => agyBriefing({ workspaceId: '__desktop_chat__', chatId })
  expect(of('secret')).not.toContain('You are the agent of this computer')
  expect(of('secret')).not.toContain('computer_browser_open')
  expect(of('secret')).toContain("Superagent's built-in browser pane")
  expect(of('plain')).toContain('You are the agent of this computer')
})
