import { describe, expect, it } from 'vitest'
import { SECTIONS, SETTINGS, settingDef, type SettingId } from './settings-index'
import {
  MAX_SETTINGS,
  paletteSettings,
  settingPlace,
  settingsSectionScore
} from './palette-settings'

const all = { control: true, mac: true, lid: true }
const keys = (q: string, has = all): string[] => paletteSettings(q, has).map((h) => h.key)

describe('settings in the quick search', () => {
  // The guard against going stale: a new setting or page has to be findable by its own name.
  // (settings-search.test.ts already fails for a row that has no entry in the list.)
  it('finds every setting by its name', () => {
    for (const id of Object.keys(SETTINGS) as SettingId[])
      expect(keys(settingDef(id).title), id).toContain(id)
  })

  it('finds every page by its name', () => {
    for (const s of SECTIONS) expect(keys(s.label), s.id).toContain(`page:${s.id}`)
  })

  it.each([
    ['analytic', 'page:statistics'],
    ['analytics', 'page:statistics'],
    ['usage', 'page:statistics'],
    ['statistics', 'page:statistics'],
    ['dark mode', 'look.appearance'],
    ['theme', 'look.appearance'],
    ['keys', 'logins.keys'],
    ['logins', 'logins.saved'],
    ['voice', 'control.speak'],
    ['updates', 'about.version'],
    ['phone', 'phone.pair'],
    ['notifcation', 'notify.done']
  ])('"%s" finds %s', (q, key) => {
    expect(keys(q)).toContain(key)
  })

  it('leaves out what this Mac or build does not have', () => {
    const stable = { control: false, mac: true, lid: false }
    for (const q of ['superagent control', 'dictate anywhere', 'lid', 'screen recording'])
      for (const k of keys(q, stable))
        expect(k.startsWith('control.') || k.startsWith('power.'), `${q}: ${k}`).toBe(false)
    expect(keys('screen recording', { control: true, mac: false, lid: false })).not.toContain(
      'control.screen'
    )
  })

  it('stays out of the way of a message, one letter and a word with nothing to find', () => {
    expect(keys('a')).toEqual([])
    expect(keys('zzqy')).toEqual([])
    expect(keys('please turn the theme of the whole app to dark mode for me today')).toEqual([])
    expect(paletteSettings('co', all).length).toBeLessThanOrEqual(MAX_SETTINGS)
  })

  it('ranks a setting named exactly above what only scatters its letters', () => {
    expect(settingsSectionScore(paletteSettings('appearance', all), 'appearance')).toBe(499)
    expect(settingsSectionScore(paletteSettings('analytic', all), 'analytic')).toBe(200)
  })

  it('says where it lives', () => {
    expect(settingPlace(paletteSettings('appearance', all)[0])).toBe('Settings › General › Look')
    expect(settingPlace(paletteSettings('statistics', all)[0])).toBe('Settings')
  })
})
