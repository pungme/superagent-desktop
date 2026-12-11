import { describe, expect, it } from 'vitest'
import {
  BADGE_COLORS,
  badgeHex,
  badgeStops,
  checkBadge,
  cleanEmoji,
  cleanLetters,
  cleanName,
  folderName,
  lookLine
} from './project-look'

describe('project look rules', () => {
  it('takes the folder name from a path', () => {
    expect(folderName('/Users/pungme/HOBBY/supercrew')).toBe('supercrew')
    expect(folderName('/Users/pungme/HOBBY/supercrew/')).toBe('supercrew')
  })

  it('cleans a name to one line, refuses an empty one', () => {
    expect(cleanName('  opencrew  ')).toBe('opencrew')
    expect(cleanName('open\ncrew\t2')).toBe('open crew 2')
    expect(cleanName('a‮b')).toBe('a b')
    expect(cleanName('   ')).toBeNull()
    expect(cleanName(42)).toBeNull()
    expect([...(cleanName('x'.repeat(200)) ?? '')].length).toBe(80)
  })

  it('accepts one emoji and letters, refuses words', () => {
    expect(cleanEmoji('🎬')).toBe('🎬')
    expect(cleanEmoji('✍️')).toBe('✍️')
    expect(cleanEmoji('👩🏽‍💻')).toBe('👩🏽‍💻')
    expect(cleanEmoji('🇩🇪')).toBe('🇩🇪')
    expect(cleanEmoji('hello')).toBeNull()
    expect(cleanEmoji('a🎬')).toBeNull()
    expect(cleanLetters('oc')).toBe('OC')
    expect(cleanLetters('W P')).toBe('WP')
    expect(cleanLetters('abcd')).toBeNull()
    expect(cleanLetters('')).toBeNull()
  })

  it('knows colour names and hex, says what it does not know', () => {
    expect(badgeHex('purple')).toBe(BADGE_COLORS.purple)
    expect(badgeHex('Grey')).toBe(BADGE_COLORS.gray)
    expect(badgeHex('#abc')).toBe('#aabbcc')
    expect(badgeHex('ff0066')).toBe('#ff0066')
    expect(badgeHex('chartreuse-ish')).toBeNull()
    const bad = checkBadge({ kind: 'letters', text: 'OC', color: 'chartreuse-ish' })
    expect(bad.ok).toBe(false)
    expect(checkBadge({ kind: 'emoji', text: '🎬' })).toEqual({
      ok: true,
      badge: { kind: 'emoji', text: '🎬', color: BADGE_COLORS.blue }
    })
    const [top, bottom] = badgeStops('#0090ff')
    expect(top).toMatch(/^#[0-9a-f]{6}$/)
    expect(bottom).toMatch(/^#[0-9a-f]{6}$/)
    expect(top).not.toBe(bottom)
  })

  it('says what changed in one line', () => {
    const png = 'data:image/png;base64,AAAA'
    expect(lookLine({ name: 'supercrew', icon: null }, { name: 'opencrew', icon: null }, 'supercrew')).toBe(
      'Renamed supercrew to opencrew'
    )
    expect(lookLine({ name: 'opencrew', icon: null }, { name: 'supercrew', icon: null }, 'supercrew')).toBe(
      'Put opencrew back to its folder name, supercrew'
    )
    expect(lookLine({ name: 'opencrew', icon: null }, { name: 'opencrew', icon: png }, 'supercrew')).toBe(
      'Gave opencrew a new icon'
    )
    expect(lookLine({ name: 'opencrew', icon: png }, { name: 'opencrew', icon: null }, 'supercrew')).toBe(
      "Put opencrew's icon back to the one in its folder"
    )
    expect(lookLine({ name: 'supercrew', icon: null }, { name: 'opencrew', icon: png }, 'supercrew')).toBe(
      'Renamed supercrew to opencrew, with a new icon'
    )
    expect(lookLine({ name: 'a', icon: null }, { name: 'a', icon: null }, 'a')).toBeNull()
    expect(lookLine({ name: 'opencrew', icon: null }, { name: 'supercrew', icon: null }, 'supercrew', true)).toBe(
      'Undid the last change: opencrew is supercrew again'
    )
  })
})
