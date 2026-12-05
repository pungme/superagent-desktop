import { describe, expect, it } from 'vitest'
import {
  COMPACT_NOTICE,
  compactText,
  compactedLine,
  isBareCompact,
  parseConductorSlash
} from './conductor-slash'

describe('slash commands in the Conductor box', () => {
  it('/compact is a compact, with or without instructions', () => {
    expect(parseConductorSlash('/compact')).toEqual({ kind: 'compact', instructions: '' })
    expect(parseConductorSlash('  /compact  ')).toEqual({ kind: 'compact', instructions: '' })
    expect(parseConductorSlash('/COMPACT keep the beta plan')).toEqual({
      kind: 'compact',
      instructions: 'keep the beta plan'
    })
    expect(parseConductorSlash('/compact keep\nthe plan')).toMatchObject({ kind: 'compact' })
  })
  it('other built-ins get a short true reply, never "type it yourself"', () => {
    for (const n of ['clear', 'help', 'model', 'cost', 'resume']) {
      const c = parseConductorSlash(`/${n}`)
      expect(c?.kind).toBe('local')
      if (c?.kind === 'local') {
        expect(c.reply.length).toBeLessThan(330)
        expect(c.reply.toLowerCase()).not.toContain('type it')
        expect(c.reply).toContain('/compact')
      }
    }
    const help = parseConductorSlash('/help')
    expect(help?.kind === 'local' && help.reply).toContain('/compact [instructions]')
  })
  it('ordinary text, paths and unknown names go to the Conductor as text', () => {
    for (const t of ['hello', 'what about /compact?', '/Users/me/x', '/tmp', '//', '/', '/ compact', '']) {
      expect(parseConductorSlash(t)).toBeNull()
    }
  })
  it('the CLI sees the command bare', () => {
    expect(compactText({ instructions: '' })).toBe('/compact')
    expect(compactText({ instructions: 'x y' })).toBe('/compact x y')
    expect(isBareCompact('/compact')).toBe(true)
    expect(isBareCompact(' /compact keep this')).toBe(true)
    expect(isBareCompact('/compacted')).toBe(false)
    expect(isBareCompact('please /compact')).toBe(false)
  })
  it('the notice names the sizes only when known', () => {
    expect(compactedLine()).toBe(COMPACT_NOTICE)
    expect(compactedLine(142_000, 18_400)).toBe(`${COMPACT_NOTICE} (context 142k → 18k tokens)`)
    expect(compactedLine(142_000)).toContain('was 142k')
  })
})
