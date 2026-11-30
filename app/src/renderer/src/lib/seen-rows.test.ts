import { beforeEach, describe, expect, it } from 'vitest'
import { forgetSeen, seenRows, settleSeen } from './seen-rows'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

beforeEach(() => forgetSeen())

describe('rows a chat has shown', () => {
  it('counts what is there on the first draw as seen, so a remount plays nothing', () => {
    const keys = ['m1', 'act-1', 'm2']
    settleSeen('c', keys, 0)
    // the view is switched away and back: a new mount, the same keys
    settleSeen('c', keys, 0)
    for (const k of keys) expect(seenRows('c').has(k)).toBe(true)
  })
  it('lets a row that arrives later animate, once', () => {
    settleSeen('c', ['m1'], 0)
    settleSeen('c', ['m1', 'act-2'], 1)
    expect(seenRows('c').has('act-2')).toBe(false)
    seenRows('c').add('act-2') // marked after its first paint
    settleSeen('c', ['m1', 'act-2'], 2)
    expect(seenRows('c').has('act-2')).toBe(true)
  })
  it('does not treat older history that loads after the first draw as arrivals', () => {
    settleSeen('c', ['m9', 'm10'], 0)
    settleSeen('c', ['m1', 'm2', 'm9', 'm10'], 2)
    expect(seenRows('c').has('m1')).toBe(true)
    expect(seenRows('c').has('m2')).toBe(true)
  })
  it('waits for rows before taking the baseline', () => {
    settleSeen('c', [], 0)
    settleSeen('c', ['m1'], 0)
    expect(seenRows('c').has('m1')).toBe(true)
  })
})

describe('the entrance CSS', () => {
  const css = readFileSync(join(__dirname, '../assets/main.css'), 'utf8')
  it('is switched off for rows already seen, for messages, receipts and step lists', () => {
    expect(css).toMatch(/\.easy-vrow\.no-anim \.easy-receipt/)
    expect(css).toMatch(/\.easy-vrow\.no-anim \.easy-msg/)
  })
  it('respects reduced motion for the Started receipt', () => {
    expect(css).toMatch(
      /prefers-reduced-motion: reduce\) \{\s*\.easy-receipt\.new \{\s*animation: none/
    )
  })
})
