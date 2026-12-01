import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'

/**
 * The sleeper applied to live agents (companion/reaper.ts `sleepIdleAgents`): which ones it stops,
 * and the `why` it gives (shared/agent-sleep.ts `sleepReason`, agents.log).
 */
const h = vi.hoisted(() => ({
  bus: null as unknown as EventEmitter,
  sessions: [] as { id: string; owned: boolean; chatId?: string }[],
  stopped: [] as { id: string; why: string }[],
  generating: new Set<string>()
}))
vi.mock('../agent', async () => {
  const { EventEmitter: E } = await import('events')
  h.bus = new E()
  return {
    agentBus: h.bus,
    listSessions: () => h.sessions,
    stopAgent: (id: string, why: string) => {
      h.stopped.push({ id, why })
      h.sessions = h.sessions.filter((s) => s.id !== id)
      h.bus.emit('exit', { id })
    }
  }
})
vi.mock('./log', async (orig) => ({
  ...(await orig<typeof import('./log')>()),
  isGenerating: (chatId: string) => h.generating.has(chatId)
}))

const { startReaper, setSleepProbes, sleepIdleAgents, _resetReaperForTests } =
  await import('./reaper')

const MIN = 60_000
function agent(id: string, chatId: string, owned = false): void {
  h.sessions.push({ id, owned, chatId })
  h.bus.emit('started', { id, chatId })
}

describe('idle agents go to sleep', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    _resetReaperForTests()
    h.sessions = []
    h.stopped.length = 0
    h.generating.clear()
  })
  afterEach(() => vi.useRealTimers())

  it('stops an agent no window owns after the set idle time (default 10 min)', () => {
    startReaper()
    agent('a', 'chat-a')
    vi.advanceTimersByTime(9 * MIN)
    expect(h.stopped).toEqual([])
    vi.advanceTimersByTime(2 * MIN)
    expect(h.stopped).toEqual([{ id: 'a', why: 'asleep: idle 10 min' }])
  })

  it('follows the setting, and Never keeps everyone awake', () => {
    let setting: string | null = '2'
    setSleepProbes({ setting: () => setting })
    startReaper()
    agent('a', 'chat-a')
    vi.advanceTimersByTime(3 * MIN)
    expect(h.stopped.map((s) => s.why)).toEqual(['asleep: idle 2 min'])
    setting = '0'
    agent('b', 'chat-b')
    vi.advanceTimersByTime(120 * MIN)
    expect(h.stopped).toHaveLength(1)
  })

  it('an event or a message resets the clock', () => {
    startReaper()
    agent('a', 'chat-a')
    vi.advanceTimersByTime(8 * MIN)
    h.bus.emit('user', { id: 'a' })
    vi.advanceTimersByTime(8 * MIN)
    expect(h.stopped).toEqual([])
    vi.advanceTimersByTime(3 * MIN)
    expect(h.stopped).toHaveLength(1)
  })

  it('never while it works, however long the turn is quiet (a tool call in flight)', () => {
    startReaper()
    agent('a', 'chat-a')
    h.generating.add('chat-a')
    vi.advanceTimersByTime(90 * MIN)
    expect(h.stopped).toEqual([])
    h.generating.delete('chat-a')
    vi.advanceTimersByTime(11 * MIN)
    expect(h.stopped).toHaveLength(1)
  })

  it('never while a background task or Monitor of its own runs', () => {
    startReaper()
    agent('a', 'chat-a')
    h.bus.emit('event', {
      id: 'a',
      event: {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'mon', task_type: 'monitor' }]
      }
    })
    vi.advanceTimersByTime(60 * MIN)
    expect(h.stopped).toEqual([])
    h.bus.emit('event', {
      id: 'a',
      event: { type: 'system', subtype: 'background_tasks_changed', tasks: [] }
    })
    vi.advanceTimersByTime(11 * MIN)
    expect(h.stopped).toHaveLength(1)
  })

  it('never while a permission request is open, a build slot is held or awaited, or it waits on the load', () => {
    const open = { approval: new Set(['c1']), slot: new Set(['c2']), load: new Set(['c3']) }
    setSleepProbes({
      approval: (c) => open.approval.has(c),
      slot: (c) => open.slot.has(c),
      waitsOnLoad: (c) => open.load.has(c)
    })
    startReaper()
    agent('a1', 'c1')
    agent('a2', 'c2')
    agent('a3', 'c3')
    vi.advanceTimersByTime(60 * MIN)
    expect(h.stopped).toEqual([])
    open.approval.clear()
    open.slot.clear()
    open.load.clear()
    vi.advanceTimersByTime(MIN)
    expect(h.stopped.map((s) => s.id).sort()).toEqual(['a1', 'a2', 'a3'])
  })

  it('never one the person has open on screen, nor one a window owns', () => {
    const shown = new Set(['docked'])
    setSleepProbes({ shown: (c) => shown.has(c) })
    startReaper()
    agent('d', 'docked')
    agent('w', 'window-chat', true)
    vi.advanceTimersByTime(60 * MIN)
    expect(h.stopped).toEqual([])
    shown.clear()
    vi.advanceTimersByTime(MIN)
    expect(h.stopped.map((s) => s.id)).toEqual(['d'])
  })

  it('a probe that throws keeps the agent awake', () => {
    setSleepProbes({
      approval: () => {
        throw new Error('store closing')
      }
    })
    startReaper()
    agent('a', 'chat-a')
    vi.advanceTimersByTime(60 * MIN)
    expect(h.stopped).toEqual([])
  })

  it('reports which chats it put to sleep', async () => {
    agent('a', 'chat-a')
    agent('b', 'chat-b')
    h.generating.add('chat-b')
    await sleepIdleAgents(0) // first look: the clock starts now for agents it had not seen
    expect(await sleepIdleAgents(11 * MIN)).toEqual(['chat-a'])
  })

  it('never while a shell command of its own still runs (a background run the CLI did not list)', async () => {
    const shells = new Set(['chat-a'])
    setSleepProbes({ ownShells: async (ids) => new Set(ids.filter((c) => shells.has(c))) })
    agent('a', 'chat-a')
    agent('b', 'chat-b')
    await sleepIdleAgents(0)
    expect(await sleepIdleAgents(30 * MIN)).toEqual(['chat-b'])
    shells.clear()
    expect(await sleepIdleAgents(31 * MIN)).toEqual(['chat-a'])
  })

  it('keeps everyone awake when it cannot look at the processes', async () => {
    setSleepProbes({
      ownShells: async () => {
        throw new Error('ps timed out')
      }
    })
    agent('a', 'chat-a')
    await sleepIdleAgents(0)
    expect(await sleepIdleAgents(30 * MIN)).toEqual([])
  })

  it('a message that lands while it looks keeps the agent awake', async () => {
    let release: () => void = () => undefined
    setSleepProbes({
      ownShells: () =>
        new Promise((r) => {
          release = () => r(new Set())
        })
    })
    agent('a', 'chat-a')
    await sleepIdleAgents(0)
    const pending = sleepIdleAgents(30 * MIN)
    h.generating.add('chat-a') // the Conductor sent it something meanwhile
    release()
    expect(await pending).toEqual([])
    expect(h.stopped).toEqual([])
  })
})
