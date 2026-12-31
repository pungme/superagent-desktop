import { expect, it, vi } from 'vitest'

/** Another chat's agent asks what there is: it hears nothing of an incognito chat, not even its name. */
const chat = (id: string, title: string): Record<string, unknown> => ({ id, title, workspaceId: 'p1', updatedAt: 1 })
const all = [chat('plain', 'Garden plans'), chat('secret', 'Garden zorvexquill')]
vi.mock('./store', () => ({
  DESKTOP_WORKSPACE_ID: 'desktop',
  ensureDesktopWorkspace: () => ({ workspaceId: 'desktop' }),
  listAllChats: () => all,
  chatsMentioning: async () => ['plain', 'secret'],
  searchChats: async () => all.map((c) => ({ chatId: c.id, snippet: `${c.id} words` }))
}))
vi.mock('./util', () => ({ broadcastToWindows: vi.fn() }))
vi.mock('./open-request', () => ({ askToOpen: vi.fn() }))
vi.mock('./app-hotkey', () => ({ bringAppForward: vi.fn() }))
vi.mock('./dot-link', () => ({}))
vi.mock('./dot-projects', () => ({ allProjects: () => [{ id: 'p1', name: 'Handbook' }] }))
vi.mock('./companion/reaper', () => ({ isChatActive: () => true }))
vi.mock('./app-tools-more', () => ({ registerMoreAppTools: vi.fn() }))
vi.mock('./companion/rpc', () => ({ askFromDot: vi.fn() }))
vi.mock('./builds', () => ({}))
vi.mock('./user-app-guard', () => ({ receivedChatScope: () => null }))
import { registerAppTools } from './app-tools'
import { nameForOthers, noteIncognito } from './incognito-ids'

const handlers = new Map<string, Function>()
registerAppTools(
  { registerTool: (n: string, _s: unknown, h: Function) => handlers.set(n, h) } as never,
  { workspaceId: 'ws', sessionId: 's', chatId: 'c' }
)

it('app_find_chats and app_status leave it out, and still give the ordinary chat', async () => {
  noteIncognito('secret')
  for (const [tool, input] of [['app_find_chats', { query: 'garden' }], ['app_status', {}]] as const) {
    const text = (await handlers.get(tool)!(input, {})).content[0].text as string
    expect(text).toContain('Garden plans')
    expect(text).not.toMatch(/secret|zorvexquill/)
  }
})

it('where a chat has to be named, it is only “An incognito chat”', () => {
  expect(nameForOthers('secret', 'Garden zorvexquill')).toBe('An incognito chat')
  expect(nameForOthers('plain', 'Garden plans')).toBe('Garden plans')
  expect(nameForOthers('plain', '')).toBeNull()
})
