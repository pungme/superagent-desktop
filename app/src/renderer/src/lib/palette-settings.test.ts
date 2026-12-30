import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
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
    ['notifcation', 'notify.done'],
    ['your apps', 'connections.apps'],
    ['app folder', 'connections.apps'],
    ['disconnect app', 'connections.apps']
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

  it.each([
    ['plugins', ['Plugins for the editor'], []],
    ['worktree', ['Worktree clean-up'], []],
    ['shell', [], ['shell command line zsh bash console']],
    ['logs', [], ['bug report triage issue crash freeze logs']],
    ['url', [], ['share link url prompt']]
  ])('"%s" goes below a closed agent or an action found by it', (q, closedTitles, actionKeywords) => {
    const hits = paletteSettings(q, all)
    expect(hits.length).toBeGreaterThan(0)
    expect(settingsSectionScore(hits, q, { closedTitles, actionKeywords })).toBeNull()
  })

  it('keeps its place when the word is only scattered or inside another', () => {
    const hits = paletteSettings('analytic', all)
    expect(
      settingsSectionScore(hits, 'analytic', {
        closedTitles: ['A nail in a lyric'],
        actionKeywords: ['dashboard stats usage', 'psychoanalytic']
      })
    ).toBe(200)
  })

  // A second Return after landing must not press anything.
  it('never marks a control as the place to land', () => {
    const dir = join(__dirname, '..', 'components')
    let marks = 0
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.tsx'))) {
      const source = readFileSync(join(dir, file), 'utf8')
      for (const mark of source.matchAll(/\{\.\.\.[^{}]*?settingMark\(/g)) {
        const tag = [...source.slice(0, mark.index).matchAll(/<([a-zA-Z][\w.]*)(?=\s)/g)].pop()?.[1]
        expect(['button', 'a', 'input', 'select', 'textarea'], file).not.toContain(tag)
        marks++
      }
    }
    expect(marks).toBeGreaterThan(20)
  })

  it('says where it lives', () => {
    expect(settingPlace(paletteSettings('appearance', all)[0])).toBe('Settings › General › Look')
    expect(settingPlace(paletteSettings('statistics', all)[0])).toBe('Settings')
  })
})
