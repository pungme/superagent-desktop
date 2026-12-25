import { describe, expect, it } from 'vitest'
import { stripInterjection } from '../main/fold-sends'
import { INTERJECTION_OPENING, interjectionNote } from './interjection'
import { ORDER_LINE, ORDER_ROOM_LINE, ORDER_STEP_LINE, UNSURE_LINE, quickNote, readQuick, shownText, withQuickNote } from './quick-reply'

describe('a quick reply', () => {
  it('is shown in the model’s words only as an answer', () => {
    expect(readQuick('ANSWER\nNo, a Cloudflare account is not needed.')).toEqual({ kind: 'answer', text: 'No, a Cloudflare account is not needed.' })
    expect(readQuick('**ANSWER**: Yes.')).toEqual({ kind: 'answer', text: 'Yes.' })
    expect(readQuick('ORDER\nDone, I deleted them.')).toEqual({ kind: 'order', text: '' })
    expect(readQuick('UNSURE')).toEqual({ kind: 'unsure', text: '' })
  })
  it('says nothing when it did not keep to the form', () => {
    for (const x of [null, '', 'ANSWER', 'ANSWER\n```ask\n{}\n```', 'Sure, I approved it.', 'ANSWERED it']) expect(readQuick(x)).toBeNull()
  })
  it('an order gets a fixed line that claims nothing', () => {
    const q = readQuick('ORDER')!
    expect(shownText(q, { compacting: false, step: false })).toBe(ORDER_LINE)
    expect(shownText(q, { compacting: false, step: true })).toBe(ORDER_STEP_LINE)
    expect(shownText(q, { compacting: true, step: true })).toBe(ORDER_ROOM_LINE)
    expect(shownText(readQuick('UNSURE')!, { compacting: false, step: true })).toBe(UNSURE_LINE)
  })
  it('the note comes off whole, whatever was said, and takes the place of the usual one', () => {
    const note = quickNote({ kind: 'answer', text: '' }, 'See [a] and\n\nmore]')
    expect(stripInterjection(note + 'hi')).toBe('hi')
    const both = withQuickNote('[State]\n\n' + interjectionNote('claude') + 'hi', note)
    expect(both.split(INTERJECTION_OPENING)).toHaveLength(2)
    expect(both).toMatch(/^\[State\]\n\n/)
    expect(both.endsWith(']\n\nhi')).toBe(true)
    expect(withQuickNote('hi', note)).toBe(note + 'hi')
  })
})
