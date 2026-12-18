import { describe, expect, it } from 'vitest'
import { outermost } from './overlay-guard'

type Fake = { name: string; parentElement: Fake | null }
const el = (name: string, parent: Fake | null = null): Fake => ({ name, parentElement: parent })

describe('outermost', () => {
  it('keeps each changed subtree once: none inside another, no repeats', () => {
    const body = el('body')
    const desk = el('desk', body)
    const card = el('card', desk)
    const text = el('text', card)
    const toast = el('toast', body)
    const roots = [card, text, desk, card, toast] as unknown as Element[]
    const out = (outermost(roots) as unknown as Fake[]).map((x) => x.name).sort()
    expect(out).toEqual(['desk', 'toast'])
  })
  it('an empty batch scans nothing', () => {
    expect(outermost([])).toEqual([])
  })
})
