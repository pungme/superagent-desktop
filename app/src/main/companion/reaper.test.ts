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

const { startReaper, subAgentsOfChat, runningOfChat, pollsOfChat, _resetReaperForTests } = await import('./reaper')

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

describe('what runs, by name (the cards\' mini running row)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(1_000_000)
    _resetReaperForTests()
    h.sessions.length = 0
  })
  afterEach(() => vi.useRealTimers())

  it('keeps names, tool ids and start times through a replacing list, and drops what ended', () => {
    startReaper()
    h.sessions.push({ id: 'p', owned: true, chatId: 'c1' })
    const sys = (e: Record<string, unknown>): boolean =>
      h.bus.emit('event', { id: 'p', chatId: 'c1', event: { type: 'system', ...e } })
    sys({
      subtype: 'task_started',
      task_id: 't1',
      tool_use_id: 'tu1',
      task_type: 'local_bash',
      description: 'Wait for rc2 to finish test deploy'
    })
    vi.advanceTimersByTime(60_000)
    sys({
      subtype: 'task_started',
      task_id: 'a1',
      tool_use_id: 'tu2',
      task_type: 'local_agent',
      description: 'Refuse join when budget short'
    })
    vi.advanceTimersByTime(4 * 60_000)
    // The full list comes again (no tool ids in it): what was live keeps what it had.
    sys({
      subtype: 'background_tasks_changed',
      tasks: [
        { task_id: 't1', task_type: 'local_bash', description: 'Wait for rc2 to finish test deploy' },
        { task_id: 'a1', task_type: 'local_agent', description: 'Refuse join when budget short' }
      ]
    })
    expect(runningOfChat('c1')).toEqual([
      {
        id: 'a1',
        kind: 'agent',
        label: 'Refuse join when budget short',
        startedAt: 1_060_000,
        toolUseId: 'tu2'
      },
      {
        id: 't1',
        kind: 'task',
        label: 'Wait for rc2 to finish test deploy',
        startedAt: 1_000_000,
        toolUseId: 'tu1'
      }
    ])
    sys({ subtype: 'task_notification', tool_use_id: 'tu2' })
    expect(runningOfChat('c1').map((r) => r.id)).toEqual(['t1'])
    h.bus.emit('exit', { id: 'p', chatId: 'c1' })
    expect(runningOfChat('c1')).toEqual([])
  })
})

describe('timed polls (WD-549, 2026-12-16)', () => {
  beforeEach(() => {
    _resetReaperForTests()
    h.sessions.length = 0
  })

  it('pairs a background Bash with its command and calls a 20-minute loop a poll, through a replacing list', () => {
    startReaper()
    h.sessions.push({ id: 'p', owned: true, chatId: 'c1' })
    const emit = (event: Record<string, unknown>): boolean => h.bus.emit('event', { id: 'p', chatId: 'c1', event })
    emit({
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            id: 'tu9',
            name: 'Bash',
            input: { command: 'for i in 1 2 3; do sleep 1200; python3 poll.py; done', run_in_background: true }
          },
          { type: 'tool_use', id: 'tu10', name: 'Bash', input: { command: 'npm run build', run_in_background: true } }
        ]
      }
    })
    emit({ type: 'system', subtype: 'task_started', task_id: 'b1', tool_use_id: 'tu9', task_type: 'local_bash', description: 'Poll iOS review state' })
    emit({ type: 'system', subtype: 'task_started', task_id: 'b2', tool_use_id: 'tu10', task_type: 'local_bash', description: 'Build' })
    expect(pollsOfChat('c1')).toEqual([{ on: 'Apple review', every: 'every 20 min' }])
    emit({
      type: 'system',
      subtype: 'background_tasks_changed',
      tasks: [{ task_id: 'b1', task_type: 'local_bash', description: 'Poll iOS review state' }]
    })
    expect(pollsOfChat('c1')).toEqual([{ on: 'Apple review', every: 'every 20 min' }])
    emit({ type: 'system', subtype: 'task_notification', task_id: 'b1' })
    expect(pollsOfChat('c1')).toEqual([])
  })
})
