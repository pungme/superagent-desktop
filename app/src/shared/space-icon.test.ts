import { describe, expect, it } from 'vitest'
import { distinctLetters, pickSpaceIcon, spaceColor, spaceLetters } from './space-icon'

const wp = { id: 's1', name: 'WePush' }
describe('pickSpaceIcon', () => {
  it('Default is neutral', () => {
    expect(pickSpaceIcon({ id: 'default', name: 'Default' }, ['a', 'a'])).toEqual({
      kind: 'neutral'
    })
  })
  it('uses the picture most projects share', () => {
    expect(pickSpaceIcon(wp, ['x', 'logo', 'logo', null])).toEqual({
      kind: 'image',
      dataUri: 'logo'
    })
  })
  it('falls back to the first picture when none is shared by most', () => {
    expect(pickSpaceIcon(wp, [null, 'b', 'a', null, null])).toEqual({ kind: 'image', dataUri: 'b' })
  })
  it('falls back to letters on a stable colour', () => {
    const a = pickSpaceIcon(wp, [null, null])
    expect(a).toEqual({ kind: 'letters', text: 'W', color: spaceColor('WePush') })
    expect(pickSpaceIcon(wp, [])).toEqual(a)
    expect(spaceColor('wepush ')).toBe(spaceColor('WePush'))
  })
  it('an override wins', () => {
    expect(pickSpaceIcon(wp, ['a'], 'mine')).toEqual({ kind: 'image', dataUri: 'mine' })
  })
  it('letters', () => {
    expect(spaceLetters('Side hustle')).toBe('SH')
    expect(spaceLetters('  ')).toBe('?')
    expect(spaceLetters('🎵 Music')).toBe('M')
  })
})

describe('distinctLetters', () => {
  it('keeps plain letters when nothing clashes', () => {
    const m = distinctLetters([
      { id: 'default', name: 'Default' },
      { id: 'a', name: 'WePush' },
      { id: 'b', name: 'Hobby' }
    ])
    expect([...m]).toEqual([
      ['default', 'D'],
      ['a', 'W'],
      ['b', 'H']
    ])
  })
  it('two workspaces with the same initial read differently', () => {
    const m = distinctLetters([
      { id: 'a', name: 'WePush' },
      { id: 'b', name: 'Work' },
      { id: 'c', name: 'Hobby' }
    ])
    expect(m.get('a')).toBe('We')
    expect(m.get('b')).toBe('Wo')
    expect(m.get('c')).toBe('H')
    expect(new Set(m.values()).size).toBe(3)
  })
  it('a third clash on the same two letters gets a number', () => {
    const m = distinctLetters([
      { id: 'a', name: 'Work' },
      { id: 'b', name: 'Workshop' },
      { id: 'c', name: 'Wonder' }
    ])
    expect(new Set(m.values()).size).toBe(3)
  })
  it('Default clashes too: "Default" and "Design"', () => {
    const m = distinctLetters([
      { id: 'default', name: 'Default' },
      { id: 'd', name: 'Design' }
    ])
    expect(m.get('default')).toBe('De')
    expect(m.get('d')).not.toBe(m.get('default'))
    expect(pickSpaceIcon({ id: 'default', name: 'Default' }, [], null, 'D')).toEqual({
      kind: 'neutral',
      text: 'D'
    })
  })
  it('pickSpaceIcon wears the letters it is given', () => {
    expect(pickSpaceIcon(wp, [], null, 'We')).toMatchObject({ kind: 'letters', text: 'We' })
  })
})
