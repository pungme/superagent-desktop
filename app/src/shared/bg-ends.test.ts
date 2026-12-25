import { describe, expect, it } from 'vitest'
import { BackgroundEnds } from './bg-ends'

const sys = (subtype: string, more: object): object => ({ type: 'system', subtype, ...more })
const started = (task_id: string, tool_use_id: string): object => sys('task_started', { task_id, tool_use_id })

describe('which background commands ended', () => {
  it('a notification with or without the call id', () => {
    const b = new BackgroundEnds()
    expect(b.event(started('b1', 'tu1'))).toEqual([])
    b.event(started('b2', 'tu2'))
    expect(b.event(sys('task_notification', { task_id: 'b1' }))).toEqual(['tu1'])
    expect(b.event(sys('task_notification', { task_id: 'b2', tool_use_id: 'tu2' }))).toEqual(['tu2'])
  })

  it('an update ends it only when it says so', () => {
    const b = new BackgroundEnds()
    b.event(started('b1', 'tu1'))
    expect(b.event(sys('task_updated', { task_id: 'b1', patch: { is_backgrounded: true } }))).toEqual([])
    expect(b.event(sys('task_updated', { task_id: 'b1', patch: { status: 'running' } }))).toEqual([])
    expect(b.event(sys('task_updated', { task_id: 'b1', patch: { status: 'failed' } }))).toEqual(['tu1'])
  })

  it('a live list ends what it listed before, never what it has not listed yet', () => {
    const b = new BackgroundEnds()
    b.event(started('b1', 'tu1'))
    expect(b.event(sys('background_tasks_changed', { tasks: [] }))).toEqual([])
    expect(b.event(sys('background_tasks_changed', { tasks: [{ task_id: 'b1' }] }))).toEqual([])
    expect(b.event(sys('background_tasks_changed', { tasks: [] }))).toEqual(['tu1'])
    // Told once.
    expect(b.event(sys('task_notification', { task_id: 'b1' }))).toEqual([])
  })

  it('anything else is nothing', () => {
    const b = new BackgroundEnds()
    expect(b.event(null)).toEqual([])
    expect(b.event({ type: 'result' })).toEqual([])
    expect(b.event(sys('background_tasks_changed', {}))).toEqual([])
  })
})
