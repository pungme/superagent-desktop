import { expect, it, vi } from 'vitest'
import { PendingApprovals } from './pending-approvals'

vi.mock('./store', () => ({
  getChat: () => ({ id: 'target', title: 'Release' }),
  getChatIdBySession: () => 'caller'
}))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))
vi.mock('./open-request', () => ({ askToOpen: vi.fn() }))
vi.mock('./app-hotkey', () => ({ bringAppForward: vi.fn() }))
vi.mock('./dot-link', () => ({}))
vi.mock('./dot-projects', () => ({}))
vi.mock('./companion/reaper', () => ({}))
vi.mock('./app-tools-more', () => ({ registerMoreAppTools: vi.fn() }))
vi.mock('./companion/rpc', () => ({ askFromDot: vi.fn() }))
import { registerAppTools } from './app-tools'
import { hasPendingGate, hookBus } from './hooks'
import { askFromDot } from './companion/rpc'

it('aborting app_send_message clears the card’s source and never sends the optional message', async () => {
  const handlers = new Map<string, Function>()
  registerAppTools(
    {
      registerTool: (name: string, _schema: unknown, handler: Function) =>
        handlers.set(name, handler)
    } as never,
    { workspaceId: 'ws', sessionId: 'provider-session', chatId: 'caller' }
  )
  const cards = new PendingApprovals()
  const open = (q: { requestId: string; sessionId: string; preview: string }) =>
    cards.open(q.requestId, q.sessionId, q.preview)
  const close = (q: { requestId: string }) => cards.end(q.requestId)
  hookBus.on('approval', open)
  hookBus.on('approval-end', close)
  const controller = new AbortController()
  try {
    const pending = handlers.get('app_send_message')!(
      { chatId: 'target', text: 'Optional coordination' },
      { signal: controller.signal }
    )
    expect(cards.has('caller')).toBe(true)
    expect(hasPendingGate('caller')).toBe(true)
    controller.abort()
    const result = await pending
    expect(result.content[0].text).toContain('cancelled')
    expect(cards.has('caller')).toBe(false)
    expect(hasPendingGate('caller')).toBe(false)
    expect(askFromDot).not.toHaveBeenCalled()
  } finally {
    controller.abort()
    hookBus.off('approval', open)
    hookBus.off('approval-end', close)
  }
})
