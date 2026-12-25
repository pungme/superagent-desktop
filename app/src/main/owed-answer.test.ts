import { describe, expect, it } from 'vitest'
import { OwedAnswer } from './owed-answer'

const update = (id: string, extra = {}): Record<string, unknown> => ({
  type: 'assistant',
  narration_block_indexes: [0],
  message: { id, content: [{ type: 'thinking', thinking: 'Omit takes a shot off the schedule.' }] },
  ...extra
})
const said = (id: string, block: Record<string, unknown>): Record<string, unknown> => ({ type: 'assistant', message: { id, content: [block] } })
const text = (id: string): Record<string, unknown> => said(id, { type: 'text', text: 'Yes.' })
const call = (id: string): Record<string, unknown> => said(id, { type: 'tool_use', id: 't' + id })
const stepDone = { type: 'user', message: { content: [{ type: 'tool_result' }] } }
const ended = (is_error = false): Record<string, unknown> => ({ type: 'result', is_error })

describe('which updates are words for the person', () => {
  it('nothing asked, or answered already: narration stays narration', () => {
    const o = new OwedAnswer()
    expect(o.event(update('m1'))).toBe(false)
    o.asked(false, 'a')
    expect(o.event(update('m2'))).toBe(true)
    o.event(stepDone)
    expect(o.event(update('m3'))).toBe(false)
  })

  it('asked mid-work: what was being said then is no answer, the first words after the step are', () => {
    const o = new OwedAnswer()
    o.event(call('m1'))
    o.asked(true, 'a')
    expect(o.event(update('m1'))).toBe(false)
    o.event(stepDone)
    expect(o.event(update('m1'))).toBe(false) // the rest of the same message
    expect(o.event(call('m2'))).toBe(false) // a step taken is no answer
    o.event(stepDone)
    expect(o.event(update('sub', { parent_tool_use_id: 'x' }))).toBe(false)
    expect(o.event(said('m3', { type: 'thinking', thinking: '' }))).toBe(false)
    expect(o.event(update('m3'))).toBe(true)
    expect(o.event(update('m3'))).toBe(true) // its second half
    expect(o.event(update('m4'))).toBe(false)
  })

  it('a short answer pays too', () => {
    const o = new OwedAnswer()
    o.asked(false, 'a')
    o.event(text('m1'))
    expect(o.event(update('m2'))).toBe(false)
  })

  it('a second question while the first is being answered has its own answer coming', () => {
    const o = new OwedAnswer()
    o.event(call('m1'))
    o.asked(true, 'a')
    o.event(stepDone)
    o.asked(true, 'b')
    expect(o.event(update('m2'))).toBe(true)
    o.event(stepDone)
    expect(o.event(update('m3'))).toBe(true)
    expect(o.event(update('m4'))).toBe(false)
  })

  it('a turn that ended well owes nothing; one that failed, or was cut, still does', () => {
    const o = new OwedAnswer()
    o.asked(false, 'a')
    o.event(ended())
    expect(o.event(update('m1'))).toBe(false)
    o.asked(false, 'a')
    o.event(ended(true))
    o.newRun()
    expect(o.event(update('m2'))).toBe(true)
  })

  it('unread when the turn ends: the next turn reads it', () => {
    const o = new OwedAnswer()
    o.event(call('m1'))
    o.asked(true, 'a')
    o.event(ended())
    expect(o.event(update('m2'))).toBe(true)
  })
  // Re-review of aa267f3c: one quick answer paid for everything sent before it.
  it('answered on the side: that message is paid, the order before it still gets its words', () => {
    const o = new OwedAnswer()
    o.event(call('m1'))
    o.asked(true, 'order')
    o.asked(true, 'question')
    o.paid('question')
    expect([o.open('order'), o.open('question')]).toEqual([true, false])
    o.event(stepDone)
    expect(o.event(update('m2'))).toBe(true)
    expect(o.open('order')).toBe(false)
  })
  it('a picture sent before it counts as unseen until read, and while room is made until it is answered', () => {
    const o = new OwedAnswer()
    o.event(call('m1'))
    o.asked(true, 'picture', true)
    o.asked(true, 'question')
    expect([o.unseenBefore('question', false), o.unseenBefore('picture', false)]).toEqual([true, false])
    o.event(stepDone)
    expect([o.unseenBefore('question', false), o.unseenBefore('question', true)]).toEqual([false, true])
    o.event(text('m2'))
    expect(o.unseenBefore('question', true)).toBe(false)
  })
})
