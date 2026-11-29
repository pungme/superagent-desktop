import { describe, expect, it } from 'vitest'
import {
  estimateProgress,
  feedProgress,
  freshTrack,
  parseSelfReport,
  phaseOf,
  progressHover,
  progressLabel,
  progressWords,
  rawEstimate,
  smoothProgress,
  typicalRun,
  type ProgressEvent,
  type ProgressTrack
} from './agent-progress'

const T0 = 1_700_000_000_000
const todo = (...statuses: string[]): ProgressEvent => ({
  kind: 'tool',
  name: 'TodoWrite',
  detail: '',
  task: { todos: statuses.map((status, i) => ({ text: `step ${i + 1}`, status })) }
})
const tool = (name: string, detail = ''): ProgressEvent => ({ kind: 'tool', name, detail })
const say = (text: string): ProgressEvent => ({ kind: 'assistant', text })
const working = { group: 'working' as const, now: T0 }

function feedAll(t: ProgressTrack, events: ProgressEvent[], at = T0): void {
  events.forEach((e, i) => feedProgress(t, e, at + i * 1000))
}

describe('task lists', () => {
  it('counts completed over total, an in-progress task as half', () => {
    const t = freshTrack()
    feedAll(t, [todo('completed', 'completed', 'in_progress', 'pending', 'pending')])
    // (2 + 0.5) / 5 = 50%
    expect(rawEstimate(t, working)).toMatchObject({
      pct: 50,
      source: 'tasks',
      detail: '2 of 5 tasks'
    })
    expect(rawEstimate(t, working)?.approx).toBeUndefined()
  })

  it('the latest TodoWrite replaces the list', () => {
    const t = freshTrack()
    feedAll(t, [
      todo('in_progress', 'pending'),
      todo('completed', 'completed', 'completed', 'in_progress')
    ])
    expect(rawEstimate(t, working)?.pct).toBe(88)
  })

  it('an all-ticked list that is still working reads 95, not 100', () => {
    const t = freshTrack()
    feedAll(t, [todo('completed', 'completed')])
    expect(rawEstimate(t, working)?.pct).toBe(95)
  })

  it('reads TaskCreate / TaskUpdate (ids 1, 2, 3…) and drops deleted tasks', () => {
    const t = freshTrack()
    feedAll(t, [
      { kind: 'tool', name: 'TaskCreate', task: { subject: 'a' } },
      { kind: 'tool', name: 'TaskCreate', task: { subject: 'b' } },
      { kind: 'tool', name: 'TaskCreate', task: { subject: 'c' } },
      { kind: 'tool', name: 'TaskCreate', task: { subject: 'd' } },
      { kind: 'tool', name: 'TaskUpdate', task: { taskId: '1', status: 'completed' } },
      { kind: 'tool', name: 'TaskUpdate', task: { taskId: '2', status: 'in_progress' } },
      { kind: 'tool', name: 'TaskUpdate', task: { taskId: '4', status: 'deleted' } }
    ])
    // (1 + 0.5) / 3 = 50%
    expect(rawEstimate(t, working)).toMatchObject({
      pct: 50,
      source: 'tasks',
      detail: '1 of 3 tasks'
    })
  })

  it('counts a task-list call only once it worked (a disabled TaskCreate adds nothing)', () => {
    const t = freshTrack()
    const create = (id: string, subject: string): ProgressEvent => ({
      kind: 'tool',
      id,
      name: 'TaskCreate',
      task: { subject }
    })
    feedAll(t, [
      create('t1', 'a'),
      {
        kind: 'tool_result',
        toolId: 't1',
        ok: false,
        summary: 'No such tool available: TaskCreate'
      },
      create('t2', 'b')
    ])
    expect(rawEstimate(t, working)).toBeNull() // t2 has no answer yet
    feedAll(t, [
      { kind: 'tool_result', toolId: 't2', ok: true, summary: 'Task #7 created successfully: b' },
      { kind: 'tool', id: 't3', name: 'TaskUpdate', task: { taskId: '7', status: 'completed' } },
      { kind: 'tool_result', toolId: 't3', ok: true, summary: 'Updated task #7 status' }
    ])
    expect(rawEstimate(t, working)).toMatchObject({ pct: 95, detail: '1 of 1 task' })
    const failedTodo: ProgressEvent = { ...todo('completed', 'pending'), id: 't4' }
    feedAll(t, [failedTodo, { kind: 'tool_result', toolId: 't4', ok: false, summary: 'error' }])
    expect(t.todos).toBeNull()
  })

  it('a task list wins over a self-report and over phases', () => {
    const t = freshTrack()
    feedAll(t, [tool('Bash', 'npm test'), say('Progress: 4/5 steps'), todo('completed', 'pending')])
    expect(rawEstimate(t, working)?.source).toBe('tasks')
    expect(rawEstimate(t, working)?.pct).toBe(50)
  })
})

describe('self-reports', () => {
  it('reads the shapes agents write', () => {
    expect(parseSelfReport('Done the API.\nProgress: 3/5 steps')).toEqual({ done: 3, total: 5 })
    expect(parseSelfReport('**Progress:** 2 of 4')).toEqual({ done: 2, total: 4 })
    expect(parseSelfReport('Progress: ~60%')).toEqual({ pct: 60 })
    expect(parseSelfReport('- progress — 40 %')).toEqual({ pct: 40 })
  })

  it('takes the last one and ignores nonsense or prose', () => {
    expect(parseSelfReport('Progress: 1/4\n…\nProgress: 3/4')).toEqual({ done: 3, total: 4 })
    expect(parseSelfReport('Progress: 7/5')).toBeNull()
    expect(parseSelfReport('Progress: 250%')).toBeNull()
    expect(parseSelfReport('We made good progress: the tests pass in 3/5 runs')).toBeNull()
    expect(parseSelfReport('no report here')).toBeNull()
  })

  it('is shown as its own estimate, without "~"', () => {
    const t = freshTrack()
    feedAll(t, [say('Working on it.\nProgress: 2/5 steps')])
    const p = rawEstimate(t, working)
    expect(p).toMatchObject({ pct: 40, source: 'plan' })
    expect(p?.approx).toBeUndefined()
    expect(progressLabel(p!)).toBe('40%')
  })
})

describe('heuristics (nothing better)', () => {
  it('no number at all before anything happened', () => {
    const t = freshTrack()
    feedProgress(t, { kind: 'user', text: 'do it' }, T0)
    expect(rawEstimate(t, working)).toBeNull()
    expect(estimateProgress(t, working)).toBeUndefined()
  })

  it('phases only move forward and are shown with "~"', () => {
    expect(phaseOf(tool('Read', 'a.ts'))).toBe(1)
    expect(phaseOf({ kind: 'diff' })).toBe(2)
    expect(phaseOf(tool('Bash', 'npx vitest run'))).toBe(3)
    expect(phaseOf(tool('Bash', 'git push origin main'))).toBe(4)
    const t = freshTrack()
    feedAll(t, [tool('Read', 'a.ts'), tool('Edit', 'a.ts'), tool('Bash', 'npm run typecheck')])
    const testing = rawEstimate(t, working)!
    expect(testing).toMatchObject({ source: 'phase', approx: true })
    feedAll(t, [tool('Grep', 'foo')]) // a look after testing does not move it back
    expect(rawEstimate(t, working)!.pct).toBe(testing.pct)
    expect(progressLabel(testing)).toMatch(/^~\d+%$/)
  })

  it('time against this project’s usual run lifts a guess, never past the next phase or 85', () => {
    const t = freshTrack()
    feedProgress(t, tool('Read', 'a'), T0)
    const early = rawEstimate(t, { group: 'working', now: T0 + 60_000, typicalMs: 600_000 })!
    const late = rawEstimate(t, { group: 'working', now: T0 + 3_600_000, typicalMs: 600_000 })!
    expect(late.pct).toBeGreaterThan(early.pct)
    expect(late.pct).toBeLessThan(35) // reading never shows as editing
    feedProgress(t, tool('Bash', 'git push'), T0 + 1000)
    expect(
      rawEstimate(t, { group: 'working', now: T0 + 9e9, typicalMs: 600_000 })!.pct
    ).toBeLessThanOrEqual(85)
  })

  it('a guess alone shows no number once the agent stopped (Waiting, Idle) or sat for hours', () => {
    const t = freshTrack()
    feedAll(t, [tool('Read', 'a.ts'), { kind: 'turn_end' }])
    expect(rawEstimate(t, { group: 'waiting', now: T0 })).toBeNull()
    expect(rawEstimate(t, { group: 'idle', now: T0 })).toBeNull()
    expect(estimateProgress(t, { group: 'waiting', now: T0 + 61 * 86_400_000 })).toBeUndefined()
    expect(rawEstimate(t, { group: 'needs-you', now: T0 + 7 * 3600_000 })).toBeNull()
    // A finished agent wrongly asking (or one really asking) is not "~12% done": no guess.
    expect(rawEstimate(t, { group: 'needs-you', now: T0 })).toBeNull()
    // A real signal keeps its number when waiting
    const u = freshTrack()
    feedAll(u, [todo('completed', 'pending'), { kind: 'turn_end' }])
    expect(rawEstimate(u, { group: 'waiting', now: T0 + 61 * 86_400_000 })).toMatchObject({
      pct: 50,
      source: 'tasks'
    })
  })

  it('typical run is the median of at least three', () => {
    expect(typicalRun([1000, 2000])).toBeUndefined()
    expect(typicalRun([3000, 1000, 2000])).toBe(2000)
    expect(typicalRun([1000, 2000, 3000, 4000])).toBe(2500)
  })
})

describe('states', () => {
  it('Done is 100%, closed shows nothing, needs-you keeps the number and says so', () => {
    const t = freshTrack()
    feedAll(t, [todo('completed', 'in_progress', 'pending', 'pending')])
    expect(rawEstimate(t, { group: 'done', now: T0 })).toMatchObject({ pct: 100, detail: 'done' })
    expect(rawEstimate(t, { group: 'closed', now: T0 })).toBeNull()
    const ask = rawEstimate(t, { group: 'needs-you', now: T0 })!
    expect(ask).toMatchObject({ pct: 38, needsYou: true })
    expect(progressWords(ask)).toBe('38% done · needs you')
    expect(progressWords({ pct: 100, source: 'tasks', detail: 'done' })).toBe('Done')
  })

  it('a new message after a finished turn starts a new run; a nudge does not', () => {
    const t = freshTrack()
    feedAll(t, [todo('completed', 'completed'), { kind: 'turn_end' }])
    feedProgress(t, { kind: 'user', text: 'continue', source: 'superagent' }, T0 + 5000)
    expect(t.todos?.length).toBe(2)
    feedProgress(t, { kind: 'turn_end' }, T0 + 6000)
    feedProgress(t, { kind: 'user', text: 'now do the next thing' }, T0 + 7000)
    expect(t.todos).toBeNull()
    expect(t.shown).toBeNull()
    expect(t.startedAt).toBe(T0 + 7000)
    expect(rawEstimate(t, working)).toBeNull()
  })
})

describe('smoothing', () => {
  it('after Done (100), new work starts from its own number', () => {
    expect(smoothProgress(100, { pct: 35, source: 'phase', approx: true }).pct).toBe(35)
    expect(smoothProgress(100, { pct: 20, source: 'tasks' }).pct).toBe(20)
  })

  it('never moves a guess backwards', () => {
    expect(smoothProgress(60, { pct: 35, source: 'phase', approx: true }).pct).toBe(60)
  })

  it('lets a longer task list pull it back only a little at a time', () => {
    const t = freshTrack()
    feedAll(t, [todo('completed', 'completed', 'completed', 'in_progress')])
    expect(estimateProgress(t, working)?.pct).toBe(88)
    // It found more work: 3 of 8 done is 38%, shown 80, then 72…, never a cliff.
    feedAll(t, [
      todo(
        'completed',
        'completed',
        'completed',
        'pending',
        'pending',
        'pending',
        'pending',
        'pending'
      )
    ])
    const seen: number[] = []
    for (let i = 0; i < 8; i++) seen.push(estimateProgress(t, working)!.pct)
    expect(seen[0]).toBe(80)
    for (let i = 1; i < seen.length; i++) expect(seen[i - 1] - seen[i]).toBeLessThanOrEqual(8)
    expect(seen.at(-1)).toBe(38)
  })

  it('goes up at once and jumps to 100 when done', () => {
    const t = freshTrack()
    feedAll(t, [todo('completed', 'pending', 'pending', 'pending')])
    expect(estimateProgress(t, working)?.pct).toBe(25)
    feedAll(t, [todo('completed', 'completed', 'completed', 'pending')])
    expect(estimateProgress(t, working)?.pct).toBe(75)
    expect(estimateProgress(t, { group: 'done', now: T0 })?.pct).toBe(100)
  })

  it('a guess turning into a real list does not drop wildly', () => {
    const t = freshTrack()
    feedAll(t, [tool('Read', 'a'), tool('Edit', 'a'), tool('Bash', 'npm test')])
    const before = estimateProgress(t, working)!.pct
    feedAll(t, [todo('completed', 'pending', 'pending', 'pending', 'pending')]) // 20%
    expect(estimateProgress(t, working)!.pct).toBe(before - 8)
  })
})

describe('progressHover', () => {
  it('lists agents most done first, capped', () => {
    expect(progressHover(undefined)).toBe('')
    const h = progressHover(
      [
        { title: 'Login', ticket: 1, pct: 30, approx: true },
        { title: 'Header', ticket: 2, pct: 56, needsYou: true },
        { title: 'Docs', ticket: 3, pct: 100 }
      ],
      2
    )
    expect(h).toBe('\nDocs: 100% (done)\nHeader: 56% · needs you\n+1 more')
  })
})
