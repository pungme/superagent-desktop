import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { SECTIONS, SETTINGS, settingDef, type SettingId } from './settings-index'
import { markMatches, matchingLine, searchSettings } from './settings-search'

const ids = Object.keys(SETTINGS) as SettingId[]
const dir = join(__dirname, '..', 'components')
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
  .map((f) => ({ f, s: readFileSync(join(dir, f), 'utf8') }))
const settings = files.find((x) => x.f === 'Settings.tsx')!.s

describe('the list of settings and the rows are the same thing', () => {
  // Every way a row or a block names its setting: <Row id="…">, settingMark('…'), setting="…".
  const all = files.map((x) => x.s).join('\n')
  const drawn = new Set(
    [
      ...all.matchAll(/settingMark\('([a-z]+\.[a-z-]+)'\)/g),
      ...all.matchAll(/<(?:Row|GroupLabel)\b[^>]*?\bid="([a-z]+\.[a-z-]+)"/g),
      ...all.matchAll(/\bsetting="([a-z]+\.[a-z-]+)"/g),
      ...all.matchAll(/'(control\.(?:screen|accessibility))'\}/g),
      ...all.matchAll(/\? '(control\.screen)' :/g),
      ...all.matchAll(/: '(agents\.(?:claude|codex|antigravity))'/g)
    ].map((m) => m[1])
  )

  it('every setting in the list is drawn somewhere, and every one drawn is in the list', () => {
    expect(ids.filter((id) => !drawn.has(id))).toEqual([])
    expect([...drawn].filter((id) => !(id in SETTINGS))).toEqual([])
  })

  it('no row is drawn by hand without an icon (a form, or a row with a picture of its own, is fine)', () => {
    const bad: string[] = []
    for (const { f, s } of files)
      for (const m of s.matchAll(/className=(?:"|\{`)settings-row(?![-\w])[^>]*>/g)) {
        const rest = s.slice(m.index, m.index + m[0].length + 260)
        if (f === 'SettingRow.tsx') continue
        if (!/SettingIcon|-form"|logins-icon|cloudenv-icon/.test(rest))
          bad.push(`${f}: ${rest.slice(0, 120)}`)
      }
    expect(bad).toEqual([])
    // Rows in Settings.tsx go through Row, which draws the icon.
    expect(settings).not.toMatch(/className="settings-row["\s]/)
  })

  it('each names a group its page has, and a row to land on when it is not drawn', () => {
    for (const id of ids) {
      const d = settingDef(id)
      if (d.group) expect(all, `${id}: ${d.group}`).toContain(`>${d.group}<`)
      const at = d.absent?.at as SettingId | undefined
      if (!at) continue
      expect(at in SETTINGS, `${id} → ${at}`).toBe(true)
      expect(settingDef(at).section).toBe(d.section)
      expect(all, `${at} can say why`).toMatch(
        new RegExp(`AbsentNote at="${at}"|<Row\\s+id="${at}"`)
      )
    }
  })
})

const top = (q: string): string => searchSettings(q)[0]?.key
const keys = (q: string): string[] => searchSettings(q).map((h) => h.key)

describe('searching', () => {
  it('finds every setting first or among the first by its own name', () => {
    for (const id of ids) expect(keys(settingDef(id).title).slice(0, 3), id).toContain(id)
  })
  it('finds every page by its name', () => {
    for (const s of SECTIONS) expect(keys(s.label), s.label).toContain(`page:${s.id}`)
  })
  it('finds a setting by what it is about, not only its name', () => {
    expect(keys('sleep')).toContain('power.lid')
    expect(top('lid closed')).toBe('power.lid')
    expect(top('dark mode')).toBe('look.appearance')
    expect(top('wifi')).toBe('phone.wifi')
    expect(top('wi-fi')).toBe('phone.wifi')
    expect(keys('password')).toContain('logins.saved')
    expect(keys('color')).toContain('look.accent')
    expect(top('delete everything all data')).toBeUndefined()
    expect(top('erase')).toBe('advanced.reset')
  })
  it('does not mind the order, half words, plurals, capitals or a question around them', () => {
    expect(top('closed lid')).toBe('power.lid')
    expect(top('spee curs')).toBe('control.cursor-speed')
    expect(top('CURSOR')).toBe('control.cursor-speed')
    expect(top('how do I turn off the dictation sound?')).toBe('keyboard.dictation-sounds')
    expect(keys('notifications')).toEqual(
      expect.arrayContaining(['notify.done', 'notify.needs-you'])
    )
  })
  it('forgives one wrong letter, but only when nothing fits as typed', () => {
    expect(top('apearance')).toBe('look.appearance')
    expect(top('dictaiton sounds')).toBe('keyboard.dictation-sounds')
    expect(searchSettings('zzzz')).toEqual([])
    expect(searchSettings('   ')).toEqual([])
    expect(searchSettings('?!')).toEqual([])
  })
  it('puts the Statistics page or its own settings first for tokens', () => {
    expect(searchSettings('tokens')[0].section).toBe('statistics')
  })
  it('leaves out what this Mac does not have', () => {
    const stable = { control: false, mac: true, lid: false }
    expect(searchSettings('cursor speed', stable)).toEqual([])
    expect(
      searchSettings('superagent control', stable).filter((h) => h.setting?.startsWith('control.'))
    ).toEqual([])
    expect(searchSettings('lid', stable).map((h) => h.key)).not.toContain('power.lid')
    const windows = { control: true, mac: false, lid: true }
    expect(searchSettings('cursor speed', windows)).toEqual([])
    expect(searchSettings('menu bar', windows).map((h) => h.key)).toContain('control.menubar')
  })
})

describe('marking the matched words', () => {
  const marked = (t: string, q: string): string =>
    markMatches(t, q)
      .map((p) => (p.hit ? `[${p.text}]` : p.text))
      .join('')
  it('marks what was typed and keeps the text whole', () => {
    expect(marked('Keep working with the lid closed', 'closed li')).toBe(
      'Keep working with the [li]d [closed]'
    )
    expect(marked('Connect directly on the same Wi-Fi', 'wifi')).toBe(
      'Connect directly on the same [Wi-Fi]'
    )
    for (const id of ids)
      expect(
        markMatches(settingDef(id).desc, 'the a mac agent')
          .map((p) => p.text)
          .join('')
      ).toBe(settingDef(id).desc)
  })
  it('shows the sentence that matched', () => {
    expect(matchingLine('One thing. Then a CLAUDE.md file. Last.', 'claude')).toBe(
      'Then a CLAUDE.md file.'
    )
    expect(matchingLine('One thing. Two.', 'nothing here')).toBe('One thing.')
  })
})
