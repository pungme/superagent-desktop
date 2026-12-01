import { describe, it, expect } from 'vitest'
import {
  countFromWhy,
  fromWhat,
  miniFit,
  orderRunning,
  runAge,
  runCountTitle,
  runningItem,
  runTitle,
  type RunningItem
} from './running-mini'

const item = (id: string, kind: 'agent' | 'task', startedAt = 0): RunningItem => ({
  id,
  kind,
  label: id,
  startedAt
})

describe('running-mini', () => {
  it('names a live task like the opened strip, with a fallback and a cap', () => {
    expect(
      runningItem('a', { kind: 'local_agent', description: '  Chat:  inline content ' }, 5)
    ).toEqual({
      id: 'a',
      kind: 'agent',
      label: 'Chat: inline content',
      startedAt: 5
    })
    expect(runningItem('t', { kind: 'local_bash', tool: 'tu' }, 5)).toMatchObject({
      kind: 'task',
      label: 'Background task',
      toolUseId: 'tu'
    })
    expect(
      runningItem('x', { kind: 'monitor', description: 'x'.repeat(400) }, 5).label
    ).toHaveLength(160)
  })

  it('puts sub-agents first, oldest first, so chips hold still', () => {
    const got = orderRunning([
      item('t1', 'task', 1),
      item('a2', 'agent', 9),
      item('a1', 'agent', 3)
    ])
    expect(got.map((i) => i.id)).toEqual(['a1', 'a2', 't1'])
  })

  it('shows up to three, never "+1" where the third chip fits', () => {
    const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => item(x, 'agent'))
    expect(miniFit(six.slice(0, 0))).toEqual({ shown: [], more: 0 })
    expect(miniFit(six.slice(0, 1)).more).toBe(0)
    expect(miniFit(six.slice(0, 3))).toEqual({ shown: six.slice(0, 3), more: 0 })
    expect(miniFit(six.slice(0, 4))).toEqual({ shown: six.slice(0, 2), more: 2 })
    expect(miniFit(six)).toEqual({ shown: six.slice(0, 2), more: 4 })
  })

  it('says ages the way the strip does', () => {
    expect(runAge(0, 1000)).toBe('')
    expect(runAge(1000, 1000)).toBe('1s')
    expect(runAge(0 + 1, 40_001)).toBe('40s')
    expect(runAge(1, 4 * 60_000 + 1)).toBe('4m')
    expect(runAge(1, 2 * 3600_000 + 1)).toBe('2h')
  })

  it('names everything in the tooltips', () => {
    expect(
      runTitle({ ...item('Deploy watch', 'task', 1), label: 'Deploy watch' }, 4 * 60_000)
    ).toBe('Background task: Deploy watch · 4m')
    expect(runCountTitle([item('a', 'agent'), item('b', 'agent'), item('t', 'task')])).toBe(
      '2 sub-agents and 1 background task running:\n• a\n• b\n• t'
    )
  })

  it("turns a mounted chat's names into items when main has none", () => {
    expect(fromWhat(['npm run dev', ' ', ''])).toEqual([
      { id: 'what-0', kind: 'task', label: 'npm run dev', startedAt: 0 }
    ])
    expect(fromWhat(undefined)).toEqual([])
  })
})

describe('countFromWhy', () => {
  it('reads the count the pill used to carry', () => {
    expect(countFromWhy('2 background tasks running')).toBe(2)
    expect(countFromWhy('1 background task running')).toBe(1)
    expect(countFromWhy('3 sub-agents running')).toBe(3)
    expect(countFromWhy('build slot')).toBe(0)
    expect(countFromWhy(undefined)).toBe(0)
  })
})
