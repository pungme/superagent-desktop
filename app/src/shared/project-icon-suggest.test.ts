import { describe, expect, it } from 'vitest'
import { isGenericIcon, monogram, okIconPng, suggestIcons } from './project-icon-suggest'
import { CONDUCTOR_CHARACTER, conductorPrompt } from './conductor'

describe('suggestIcons', () => {
  it('reads the topic from name, docs and chat titles, always three distinct options', () => {
    const o = suggestIcons({
      name: 'film-projects',
      docs: '# Short films\nScreenplay drafts and the edit.',
      titles: ['Cut the trailer', 'Scene 12 rewrite']
    })
    expect(o).toHaveLength(3)
    expect(o[0].id).toBe('film')
    expect(new Set(o.map((x) => x.id)).size).toBe(3)
    expect(o[2]).toMatchObject({ id: 'mono', glyph: 'FP' })
  })
  it('still gives three with no words, the same three every time', () => {
    const a = suggestIcons({ name: 'zzz' })
    expect(a).toHaveLength(3)
    expect(new Set(a.map((x) => x.id)).size).toBe(3)
    expect(suggestIcons({ name: 'zzz' })).toEqual(a)
  })
  it('monogram, generic and png checks', () => {
    expect(monogram('superagent')).toBe('Su')
    expect(monogram('mffLanding')).toBe('ML')
    expect(isGenericIcon(null)).toBe(true)
    expect(isGenericIcon({ source: 'kind' })).toBe(true)
    expect(isGenericIcon({ source: 'favicon' })).toBe(false)
    expect(okIconPng('data:image/png;base64,AAAA')).toBe(true)
    expect(okIconPng('data:image/svg+xml;base64,AAAA')).toBe(false)
    expect(okIconPng('data:image/png;base64,<script>')).toBe(false)
  })
})

describe('the Conductor character', () => {
  it('is in the prompt, short, and leaves the rules in place', () => {
    const p = conductorPrompt('auto')
    expect(p).toContain(CONDUCTOR_CHARACTER)
    expect(CONDUCTOR_CHARACTER.length).toBeLessThan(1100)
    expect(p).toContain('[quiet]')
    expect(p).toContain('```ask')
  })
})
