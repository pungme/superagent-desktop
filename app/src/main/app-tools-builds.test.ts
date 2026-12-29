import { beforeEach, expect, it, vi } from 'vitest'

const told = vi.fn()
const opened = vi.fn()
vi.mock('./store', () => ({
  DESKTOP_WORKSPACE_ID: 'desktop',
  revealSpaceOf: () => false,
  spacesChanged: vi.fn()
}))
vi.mock('./util', () => ({ broadcastToWindows: (...a: unknown[]) => told(...a) }))
vi.mock('./open-request', () => ({ askToOpen: (...a: unknown[]) => opened(...a) }))
vi.mock('./app-hotkey', () => ({ bringAppForward: vi.fn() }))
vi.mock('./dot-link', () => ({}))
vi.mock('./dot-projects', () => ({
  allProjects: () => [
    { id: 'p1', name: 'Handbook' },
    { id: 'p2', name: 'Mac app' }
  ]
}))
vi.mock('./companion/reaper', () => ({}))
vi.mock('./app-tools-more', () => ({ registerMoreAppTools: vi.fn() }))
vi.mock('./companion/rpc', () => ({ askFromDot: vi.fn() }))
vi.mock('./builds', () => ({
  buildsNow: async (id: string) => ({
    at: 1,
    checked: true,
    repos: id === 'p2' ? [{ repo: 'mac' }] : []
  })
}))
import { registerAppTools } from './app-tools'

const handlers = new Map<string, Function>()
registerAppTools(
  { registerTool: (n: string, _s: unknown, h: Function) => handlers.set(n, h) } as never,
  { workspaceId: 'ws', sessionId: 's', chatId: 'c' }
)
const open = async (view: string, project?: string): Promise<string> =>
  (await handlers.get('app_open_view')!({ view, project }, {})).content[0].text
beforeEach(() => vi.clearAllMocks())

it('a project that ships nothing has no Builds to show: it says so and opens nothing', async () => {
  const said = await open('builds', 'Handbook')
  expect(said).toContain('Handbook has no builds')
  expect(said).not.toContain('now showing')
  expect(opened).not.toHaveBeenCalled()
  expect(told).not.toHaveBeenCalled()
})

it('one that ships is shown, and other views ask nothing', async () => {
  expect(await open('builds', 'Mac app')).toContain('now showing the builds of Mac app')
  expect(await open('board', 'Handbook')).toContain('of Handbook')
})

it('without a project it is not claimed that the one on screen has builds', async () => {
  expect(await open('builds')).toContain('only a project that ships has them')
})
