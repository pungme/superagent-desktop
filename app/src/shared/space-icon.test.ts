import { describe, expect, it } from 'vitest'
import { pickSpaceIcon, spaceColor, spaceLetters } from './space-icon'

const wp = { id: 's1', name: 'WePush' }
describe('pickSpaceIcon', () => {
  it('Default is neutral', () => {
    expect(pickSpaceIcon({ id: 'default', name: 'Default' }, ['a', 'a'])).toEqual({ kind: 'neutral' })
  })
  it('uses the picture most projects share', () => {
    expect(pickSpaceIcon(wp, ['x', 'logo', 'logo', null])).toEqual({ kind: 'image', dataUri: 'logo' })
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
