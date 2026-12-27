import { describe, expect, it } from 'vitest'
import { inLineText, LINE_MAX_MS, SimLine, yoursNowText } from './sim-line'

const D = 'aaaa-1'
describe('the line for a simulator', () => {
  it('first asked, first served; asking again keeps the place', () => {
    const l = new SimLine()
    l.join(D, 'a', 1)
    l.join(D, 'b', 2)
    l.join(D, 'a', 3)
    expect(l.of(D).map((e) => e.chatId)).toEqual(['a', 'b'])
    expect([l.place(D, 'a'), l.place(D, 'b'), l.place(D, 'new')]).toEqual([1, 2, 3])
    expect([l.before(D, 'a'), l.before(D, 'b'), l.before(D, null)]).toEqual([null, 'a', 'a'])
    l.leave(D, 'a')
    expect(l.next(D)?.chatId).toBe('b')
  })

  it('one that was busy elsewhere lets one agent go first, then has its turn again', () => {
    const l = new SimLine()
    l.join(D, 'b', 2)
    l.join(D, 'c', 3)
    l.join(D, 'a', 1, true)
    expect([l.next(D)?.chatId, l.place(D, 'a')]).toEqual(['b', 3])
    l.taken(D, 'b')
    expect(l.next(D)?.chatId).toBe('a')
  })

  it('only one there and passed over: still its turn', () => {
    const l = new SimLine()
    l.join(D, 'a', 1, true)
    expect(l.next(D)?.chatId).toBe('a')
  })

  it('survives a restart, not for ever', () => {
    let kept = ''
    const l = new SimLine((j) => (kept = j))
    l.join(D, 'old', 0)
    l.join(D, 'a', LINE_MAX_MS)
    const again = new SimLine()
    again.load(kept, LINE_MAX_MS + 1)
    expect(again.of('AAAA-1').map((e) => e.chatId)).toEqual(['a'])
    again.load('{broken', 0)
    expect(again.udids()).toEqual(['AAAA-1'])
  })

  it('the words', () => {
    expect(inLineText('Waited 121 s.', 1)).toContain('You are next in line')
    expect(inLineText('Waited 121 s.', 2)).toContain('You are 2nd in line and keep your place')
    expect(inLineText('Waited 121 s.', 11)).toContain('11th')
    expect(yoursNowText('iPhone', 'U')).toMatch(/^\[Superagent\] The iPhone simulator .* sim_boot with U/)
  })
})
