import { describe, expect, it } from 'vitest'
import { projectHints } from './project-hints'

const p = (id: string, name: string, path: string): { id: string; name: string; path: string } => ({
  id,
  name,
  path
})

describe('projectHints', () => {
  it('says nothing for a name only one project has', () => {
    expect(projectHints([p('a', 'api', '/x/api'), p('b', 'web', '/x/web')]).size).toBe(0)
  })
  it('gives same-named projects the end of their path', () => {
    const h = projectHints([p('a', 'api', '/u/work/api'), p('b', 'API', '/u/home/api')])
    expect([h.get('a'), h.get('b')]).toEqual(['work/api', 'home/api'])
  })
  it('goes further up when the folder above is the same too', () => {
    const h = projectHints([p('a', 'api', '/u/work/src/api'), p('b', 'api', '/u/home/src/api')])
    expect([h.get('a'), h.get('b')]).toEqual(['work/src/api', 'home/src/api'])
  })
  it('never gives two of them the same words', () => {
    const h = projectHints([
      p('a', 'Shop', ''),
      p('b', 'Shop', ''),
      p('c', 'Shop', '/u/shop'),
      p('d', 'Shop', '/u/shop')
    ])
    expect(new Set(h.values()).size).toBe(4)
    expect(h.get('a')).toBe('Browser project')
  })
})
