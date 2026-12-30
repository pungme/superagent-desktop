import { describe, expect, it } from 'vitest'
import { stripInterjection } from '../main/fold-sends'
import { INTERJECTION_OPENING, interjectionNote } from './interjection'
import { NOTHING, namesFiles, quickPassedOn, ORDER_LINE, ORDER_ROOM_LINE, ORDER_STEP_LINE, UNSURE_LINE, quickNote, readQuick, saysStop, shownText, withQuickNote } from './quick-reply'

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
  it('thanks is no order: nothing is said on the side', () => {
    expect(readQuick('NOTHING')).toBe(NOTHING)
  })
  it('a file named in the message is not seen on the side', () => {
    expect(namesFiles('what is this?\n\nAttached files:\n/tmp/a.pdf')).toBe(true)
    expect(namesFiles('Attached files:\n/tmp/a.pdf')).toBe(true)
    expect(namesFiles('where do I see attached files?')).toBe(false)
  })
  it('for a run that takes over the note says neither "still working" nor "same turn"', () => {
    const note = quickPassedOn(quickNote({ kind: 'answer', text: 'No.' }, 'No.'))
    expect(note).toMatch(/^\[Sent before you were interrupted\. Superagent already showed them this quick reply in your name: "No\."/)
    expect(note).not.toMatch(/WHILE|same turn/)
  })
  it('an order gets a fixed line that claims nothing', () => {
    const q = { kind: 'order', text: '' } as const
    expect(shownText(q, { compacting: false, step: false })).toBe(ORDER_LINE)
    expect(shownText(q, { compacting: false, step: true })).toBe(ORDER_STEP_LINE)
    expect(shownText(q, { compacting: true, step: true })).toBe(ORDER_ROOM_LINE)
    expect(shownText({ kind: 'unsure', text: '' }, { compacting: false, step: true })).toBe(UNSURE_LINE)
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
  it('sorted as a question by mistake: what it asks for is still done', () => {
    expect(quickNote({ kind: 'answer', text: 'Yes.' }, 'Yes.')).toMatch(/If it asks for anything to be done, do it\./)
  })
})

describe('a message that only says stop', () => {
  it.each([
    'stop', 'STOP!!!', 'i sad stop', 'stopp', 'stop it now', 'can you stop?', 'i told you stop', 'stop everything', 'no no stop', 'you can stop now', 'ok stop',
    'hör auf', 'Hör auf bitte', 'halt', 'arrête', 'Arrête, s’il te plaît', 'หยุด', 'หยุด ครับ', '停', '停停停', '停下来！', 'arre\u0302te'
  ])('stop: %s', (t) => expect(saysStop(t)).toBe(true))
  it.each([
    'stop #720', 'stop 720', 'stop 3 and 4', 'stop 14:30', 'what can stop this', 'can this stop?', "don't stop", 'do not stop', 'stop the deploy', 'stop all agents',
    'why did you stop', 'did it stop', 'tell it stop', 'tell all stop', 'can we stop this?', 'could we stop', 'stop saying that', 'halt die Seite an', 'arrête le build', 'หยุดการสร้าง', '停止部署', 'stop ๗๒๐', '', '!!'
  ])('no stop: %s', (t) => expect(saysStop(t)).toBe(false))
})
