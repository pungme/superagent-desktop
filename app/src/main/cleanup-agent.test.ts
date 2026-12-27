import { beforeEach, describe, expect, it, vi } from 'vitest'

/** The wiring: which mode starts what, and what a click may delete. Everything that touches the Mac is a stand-in. */
const h = vi.hoisted(() => ({
  kv: new Map<string, string>(),
  caches: [] as { id: string; path: string; root: string; app: string; title: string; bytes: number; touchedAt: number; tagged: boolean }[],
  ran: 0,
  agentOk: true,
  agent: null as null | ((tools: import('./cleanup-agent-core').CleanupRun) => Promise<void>),
  run: null as import('./cleanup-agent-core').CleanupRun | null,
  cleared: [] as string[],
  deleted: [] as string[],
  said: [] as string[],
  rules: true
}))
vi.mock('electron', () => ({ app: { isPackaged: false }, ipcMain: { handle: vi.fn() } }))
vi.mock('./store', () => ({
  kvGet: (k: string) => h.kv.get(k) ?? null,
  kvSet: (k: string, v: string) => void h.kv.set(k, v),
  getDb: () => ({ prepare: () => ({ get: () => ({ id: 'main' }) }) })
}))
vi.mock('./agent', () => ({ agentBus: { emit: (_e: string, m: { text: string }) => h.said.push(m.text) } }))
vi.mock('./accounts', () => ({ accountEnv: () => ({}), listAccounts: () => [], markLimited: () => 0 }))
vi.mock('./agent-reclaim', () => ({ looseProcesses: vi.fn(async () => { throw new Error('never in a test run') }), memoryShort: () => false, stopLoose: vi.fn() }))
vi.mock('./conductor-load', () => ({ loadSample: () => ({ busy: false }) }))
vi.mock('./disk-sweep', () => ({ autoCleanEnabled: () => h.rules }))
vi.mock('./health', () => ({ healthLog: () => undefined }))
vi.mock('./mcp', () => ({ workspaceMcpUrl: () => 'http://x' }))
vi.mock('./sim-cleanup', () => ({ simulatorsToAsk: vi.fn(async () => { throw new Error('never in a test run') }), switchOffAndClear: vi.fn(async () => { throw new Error('never in a test run') }) }))
vi.mock('./util', () => ({ broadcastToWindows: () => undefined }))
vi.mock('./claude/routine', () => ({ runClaudeRoutine: vi.fn() }))
vi.mock('./cleanup-tools', () => ({ CLEANUP_WS: 'c', CLEANUP_TOOLS: [], openCleanupRun: (r: never) => { if (r) h.run = r } }))
vi.mock('./routine-accounts', () => ({
  runOnBestAccount: async () => {
    h.ran++
    if (h.agent) await h.agent(h.run!)
    return { ok: h.agentOk, summary: '', steps: [], tokens: 0 }
  }
}))
vi.mock('./disk-biggest', () => ({
  cleanHome: () => '/tmp/fake-home',
  refreshBiggest: async () => ({ at: 0, items: [], caches: h.caches }),
  lastBiggest: () => ({ at: 0, items: [], caches: h.caches }),
  oldSupport: async () => [],
  deleteSupport: vi.fn(),
  clearProvable: async (id: string) => { h.cleared.push(id); return { freed: 3 * 1024 ** 3 } },
  deleteBigCache: async (id: string) => { h.deleted.push(id); return { ok: true, freed: 1024 ** 3, text: '' } }
}))

process.env.COVE_USER_DATA = '/tmp/x'
process.env.COVE_E2E_CLEANUP = '1'
const { answerCleanup, cleanupView, considerCleanupAgent, setCleanupMode } = await import('./cleanup-agent')

const GB = 1024 ** 3
// The path only has to exist (lstat); nothing is read or deleted: every function that would is a stand-in.
const cache = (id: string, provable: boolean) => ({
  id, path: process.cwd(), root: '/x', app: id, title: id, bytes: 9 * GB, touchedAt: 0, tagged: false, provable
})
vi.mock('./big-caches', () => ({ cacheRoots: () => ['/x'], provable: (c: { provable: boolean }) => c.provable }))
const settle = (): Promise<void> => vi.waitFor(() => expect(cleanupView().running).toBe(false))

beforeEach(() => {
  h.kv.clear()
  Object.assign(h, { caches: [cache('npm', true), cache('Supercut', false)], ran: 0, agentOk: false, agent: null, cleared: [], deleted: [], said: [], rules: true })
})

describe('the clean-up agent’s three modes', () => {
  it('starts nothing before the person has chosen: it asks which they want', async () => {
    await considerCleanupAgent()
    expect(cleanupView().card?.type).toBe('choose')
    await considerCleanupAgent()
    expect([h.ran, h.cleared, h.said]).toEqual([0, [], []])
  })
  it('Automatic: runs, clears only the rebuildable one, asks about the other, says one line', async () => {
    setCleanupMode('auto')
    await considerCleanupAgent()
    expect(h.cleared).toEqual(['npm'])
    expect(h.deleted).toEqual([])
    expect(h.said).toEqual(['Clean-up agent: freed 3.0 GB of disk.'])
    const card = cleanupView().card
    expect(card?.type === 'question' && card.items.map((i) => i.id)).toEqual(['cache:Supercut'])
    await considerCleanupAgent()
    expect(h.ran).toBe(1)
  })
  it('Ask me first: a question before it starts; Skip is remembered', async () => {
    setCleanupMode('ask')
    await considerCleanupAgent()
    expect(cleanupView().card?.type).toBe('ask')
    expect(h.ran).toBe(0)
    await answerCleanup({ type: 'ask', pick: 'skip' })
    await considerCleanupAgent()
    expect(cleanupView().card).toBeNull()
    expect(h.ran).toBe(0)
  })
  it('Ask me first: Start runs it, and it still asks about the rest', async () => {
    setCleanupMode('ask')
    await considerCleanupAgent()
    await answerCleanup({ type: 'ask', pick: 'start' })
    await settle()
    expect(h.ran).toBe(1)
    expect(cleanupView().card?.type).toBe('question')
  })
  it('Off, or the rules off: nothing at all, and an open card goes', async () => {
    await considerCleanupAgent()
    setCleanupMode('off')
    expect(cleanupView().card).toBeNull()
    await considerCleanupAgent()
    setCleanupMode('auto')
    h.rules = false
    await considerCleanupAgent()
    expect([h.ran, cleanupView().card]).toEqual([0, null])
  })
  it('switched off while it works: its tools stop deleting', async () => {
    setCleanupMode('auto')
    h.agentOk = true
    h.agent = async (run) => {
      setCleanupMode('off')
      expect(await run.clear(run.list().split(' | ')[0])).toMatch(/switched the clean-up agent off/)
    }
    await considerCleanupAgent()
    expect(h.cleared).toEqual([])
  })
})

describe('the person’s answer', () => {
  it('deletes only what was ticked and was on the card', async () => {
    setCleanupMode('auto')
    await considerCleanupAgent()
    await answerCleanup({ type: 'question', ids: ['cache:Supercut', 'cache:npm', '/Users/x'] })
    expect(h.deleted).toEqual(['Supercut'])
    expect(cleanupView().card).toBeNull()
  })
  it('Keep all deletes nothing, and it is not asked again', async () => {
    setCleanupMode('auto')
    await considerCleanupAgent()
    await answerCleanup({ type: 'question', ids: [] })
    h.kv.set('cleanup.state', JSON.stringify({ ...JSON.parse(h.kv.get('cleanup.state')!), lastRunAt: 0 }))
    h.caches = [cache('Supercut', false)]
    await considerCleanupAgent()
    expect([h.deleted, cleanupView().card, h.ran]).toEqual([[], null, 1])
  })
  it('an answer to a card that is not up does nothing', async () => {
    await answerCleanup({ type: 'question', ids: ['cache:Supercut'] })
    await answerCleanup({ type: 'ask', pick: 'start' })
    expect([h.ran, h.deleted]).toEqual([0, []])
  })
})

it('a simulator on the card is only ever touched on a real Mac, never in a test run', async () => {
  h.kv.set('cleanup.card', JSON.stringify({ type: 'question', items: [{ id: 'sim:X', kind: 'simulator', title: 'Switch off and clear the iPhone 17 simulator', what: '', detail: '', bytes: 1 }] }))
  expect((await answerCleanup({ type: 'question', ids: ['sim:X'] })).text).toMatch(/left alone: this is a test run/)
})
