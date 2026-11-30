import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { EventEmitter } from 'events'

const h = vi.hoisted(() => ({
  bus: null as unknown as EventEmitter,
  sessions: [] as { id: string; owned: boolean; chatId?: string }[],
  stopped: [] as string[]
}))
vi.mock('../agent', async () => {
  const { EventEmitter: E } = await import('events')
  h.bus = new E()
  return {
    agentBus: h.bus,
    listSessions: () => h.sessions,
    stopAgent: (id: string) => h.stopped.push(id)
  }
})

const { startReaper, subAgentsOfChat, _resetReaperForTests } = await import('./reaper')

describe('the reaper for chats the phone started', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    _resetReaperForTests()
    h.sessions.length = 0
    h.stopped.length = 0
  })
  afterEach(() => vi.useRealTimers())

  it('leaves a session alone while its sub-agent works, however quiet', () => {
    startReaper()
    h.sessions.push({ id: 's1', owned: false }, { id: 's2', owned: false })
    h.bus.emit('started', { id: 's1' })
    h.bus.emit('started', { id: 's2' })
    h.bus.emit('event', {
      id: 's1',
      event: {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'a', task_type: 'local_agent' }]
      }
    })
    vi.advanceTimersByTime(12 * 60_000)
    expect(h.stopped).toEqual(['s2'])
    // The agent finished: the next quiet ten minutes end it.
    h.bus.emit('event', {
      id: 's1',
      event: { type: 'system', subtype: 'background_tasks_changed', tasks: [] }
    })
    vi.advanceTimersByTime(12 * 60_000)
    expect(h.stopped).toEqual(['s2', 's1'])
  })

  // Antigravity says only that its sub-agent went to the background, and later
  // that it ended (the follower's task_notification): no task list in between.
  it('leaves an Antigravity session alone while its sub-agent works', () => {
    startReaper()
    h.sessions.push({ id: 'agy', owned: false })
    h.bus.emit('started', { id: 'agy' })
    h.bus.emit('event', {
      id: 'agy',
      event: {
        type: 'system',
        subtype: 'task_started',
        task_type: 'local_agent',
        tool_use_id: 'card-2',
        task_id: 'child',
        is_backgrounded: true
      }
    })
    vi.advanceTimersByTime(40 * 60_000)
    expect(h.stopped).toEqual([])
    h.bus.emit('event', {
      id: 'agy',
      event: { type: 'system', subtype: 'task_notification', tool_use_id: 'card-2' }
    })
    vi.advanceTimersByTime(12 * 60_000)
    expect(h.stopped).toEqual(['agy'])
  })

  it("counts a chat's running sub-agents apart from its shell tasks", () => {
    startReaper()
    h.sessions.push({ id: 's1', owned: false, chatId: 'c1' })
    h.bus.emit('event', {
      id: 's1',
      event: {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [
          { task_id: 'a', task_type: 'local_agent' },
          { task_id: 'b', task_type: 'local_agent' },
          { task_id: 'c', task_type: 'local_bash' }
        ]
      }
    })
    expect(subAgentsOfChat('c1')).toBe(2)
    h.bus.emit('event', {
      id: 's1',
      event: {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'c', task_type: 'local_bash' }]
      }
    })
    expect(subAgentsOfChat('c1')).toBe(0)
  })
  it('a full empty live list clears earlier task_started children and notifies status consumers', async () => {
    const { logBus } = await import('./log')
    const changed = vi.fn()
    logBus.on('busy', changed)
    startReaper()
    h.sessions.push({ id: 's1', owned: false, chatId: 'c1' })
    h.bus.emit('event', {
      id: 's1',
      event: {
        type: 'system',
        subtype: 'task_started',
        task_type: 'local_agent',
        tool_use_id: 'tool',
        task_id: 'child',
        is_backgrounded: true
      }
    })
    expect(subAgentsOfChat('c1')).toBe(1)
    h.bus.emit('event', {
      id: 's1',
      event: {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: []
      }
    })
    expect(subAgentsOfChat('c1')).toBe(0)
    expect(changed).toHaveBeenCalledTimes(2)
    logBus.off('busy', changed)
  })

  it('a finish notification by task id clears a child from the full list without another list', () => {
    startReaper()
    h.sessions.push({ id: 's1', owned: false, chatId: 'c1' })
    h.bus.emit('event', {
      id: 's1',
      event: {
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [
          { task_id: 'a', task_type: 'local_agent' },
          { task_id: 'b', task_type: 'local_agent' }
        ]
      }
    })
    expect(subAgentsOfChat('c1')).toBe(2)
    for (const task_id of ['a', 'b'])
      h.bus.emit('event', {
        id: 's1',
        event: { type: 'system', subtype: 'task_notification', task_id }
      })
    expect(subAgentsOfChat('c1')).toBe(0)
  })
})
