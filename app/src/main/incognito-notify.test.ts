import { beforeEach, expect, it, vi } from 'vitest'

/** macOS keeps the notifications it showed: one about an incognito chat may not say a word of it. */
const h = vi.hoisted(() => ({ shown: [] as { title: string; subtitle?: string; body: string }[] }))
vi.mock('electron', () => {
  class Notification {
    static isSupported = (): boolean => true
    constructor(private o: { title: string; subtitle?: string; body: string }) {}
    on(): void {}
    show(): void {
      h.shown.push(this.o)
    }
  }
  return {
    Notification,
    BrowserWindow: { getFocusedWindow: () => null, getAllWindows: () => [] },
    app: { getPath: () => '/nowhere', on: () => undefined },
    ipcMain: { handle: () => undefined, on: () => undefined }
  }
})
const chatOf: Record<string, string> = { 'session-secret': 'secret', 'session-plain': 'plain' }
vi.mock('./store', () => ({
  getChatIdBySession: (id: string) => chatOf[id],
  getChatTitleBySession: (id: string) => (chatOf[id] ? `${chatOf[id]} title` : undefined),
  getChat: (id: string) => ({ id }),
  getChatProvider: () => 'claude',
  getWorkspaceName: () => 'demo',
  getWorkspace: () => ({ id: 'ws' }),
  inActiveSpace: () => true,
  recordEvent: () => undefined,
  tailChatEvents: (id: string) => [
    { seq: 1, ts: 1, data: { kind: 'user', text: 'go' } },
    { seq: 2, ts: 2, data: { kind: 'assistant', text: `${id} reply.` } },
    { seq: 3, ts: 3, data: { kind: 'turn_end' } }
  ],
  kvGet: () => undefined,
  kvSet: () => undefined
}))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))
const { reportAgentLifecycle } = await import('./hooks')
const { noteIncognito, noteIncognitoSessionId, resetIncognito } = await import('./incognito-ids')

beforeEach(() => {
  h.shown.length = 0
  resetIncognito()
  noteIncognito('secret')
})
const say = (session: string): string => {
  reportAgentLifecycle('Notification', 'ws', { session_id: session, message: `${chatOf[session] ?? 'secret'} asks` })
  reportAgentLifecycle('Stop', 'ws', { session_id: session })
  expect(h.shown).toHaveLength(2)
  return JSON.stringify(h.shown)
}

it('says nothing of an incognito chat', () => {
  const text = say('session-secret')
  expect(text).not.toMatch(/secret (title|asks|reply)/)
  expect(text).toContain('An incognito chat')
})
it('nor of one that was deleted a moment before its agent ended', () => {
  noteIncognitoSessionId('session-gone')
  expect(say('session-gone')).not.toContain('secret asks')
})
it('names an ordinary chat as before', () => {
  const text = say('session-plain')
  expect(text).toContain('plain title')
  expect(text).toContain('plain asks')
})
