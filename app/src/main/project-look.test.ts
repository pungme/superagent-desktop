import { describe, expect, it } from 'vitest'
import { changeProjectLook, currentLook, iconKey, prevKey, undoProjectLook, type LookDeps } from './project-look'

const PNG = 'data:image/png;base64,iVBORw0KGgo='
const PNG2 = 'data:image/png;base64,iVBORw0KGgoAAAA='

function fake(): LookDeps & { kv: Map<string, string>; ws: Map<string, { id: string; name: string; path: string }> } {
  const kv = new Map<string, string>()
  const ws = new Map([['w1', { id: 'w1', name: 'supercrew', path: '/Users/x/HOBBY/supercrew' }]])
  return {
    kv,
    ws,
    workspace: (id) => ws.get(id),
    setName: (id, name) => {
      const w = ws.get(id)
      if (w) w.name = name
    },
    kvGet: (k) => kv.get(k),
    kvSet: (k, v) => void kv.set(k, v),
    kvDel: (k) => void kv.delete(k),
    now: () => 1000
  }
}

describe('changeProjectLook', () => {
  it('renames the display name only and keeps the folder', () => {
    const d = fake()
    const r = changeProjectLook(d, 'w1', { name: 'opencrew' })
    expect(r).toMatchObject({ ok: true, line: 'Renamed supercrew to opencrew' })
    expect(d.ws.get('w1')).toEqual({ id: 'w1', name: 'opencrew', path: '/Users/x/HOBBY/supercrew' })
    expect(JSON.parse(d.kv.get(prevKey('w1')) ?? '{}')).toMatchObject({ name: 'supercrew', icon: null })
  })

  it('null name goes back to the folder name', () => {
    const d = fake()
    changeProjectLook(d, 'w1', { name: 'opencrew' })
    const r = changeProjectLook(d, 'w1', { name: null })
    expect(r).toMatchObject({ ok: true, line: 'Put opencrew back to its folder name, supercrew' })
    expect(d.ws.get('w1')?.name).toBe('supercrew')
  })

  it('sets and resets the icon override', () => {
    const d = fake()
    expect(changeProjectLook(d, 'w1', { icon: PNG })).toMatchObject({ ok: true, line: 'Gave supercrew a new icon' })
    expect(d.kv.get(iconKey('w1'))).toBe(PNG)
    expect(changeProjectLook(d, 'w1', { icon: null })).toMatchObject({ ok: true })
    expect(d.kv.has(iconKey('w1'))).toBe(false)
  })

  it('refuses what it cannot store, and changes nothing', () => {
    const d = fake()
    expect(changeProjectLook(d, 'w1', { name: '   ' })).toMatchObject({ ok: false })
    expect(changeProjectLook(d, 'w1', { icon: 'data:image/svg+xml;base64,AAAA' })).toMatchObject({ ok: false })
    expect(changeProjectLook(d, 'w1', { icon: 'data:image/png;base64,' + 'A'.repeat(500_000) })).toMatchObject({ ok: false })
    expect(changeProjectLook(d, 'nope', { name: 'x' })).toMatchObject({ ok: false, why: 'There is no such project.' })
    expect(d.ws.get('w1')?.name).toBe('supercrew')
    expect(d.kv.size).toBe(0)
  })

  it('a change to the same look is no change and keeps the undo', () => {
    const d = fake()
    changeProjectLook(d, 'w1', { name: 'opencrew' })
    const prev = d.kv.get(prevKey('w1'))
    expect(changeProjectLook(d, 'w1', { name: 'opencrew' })).toMatchObject({ ok: true, line: null })
    expect(d.kv.get(prevKey('w1'))).toBe(prev)
  })

  it('undo puts the previous name and icon back, and undo again redoes', () => {
    const d = fake()
    changeProjectLook(d, 'w1', { icon: PNG })
    changeProjectLook(d, 'w1', { name: 'opencrew', icon: PNG2 })
    const u = undoProjectLook(d, 'w1')
    expect(u).toMatchObject({ ok: true, after: { name: 'supercrew', icon: PNG } })
    expect(d.ws.get('w1')?.name).toBe('supercrew')
    expect(d.kv.get(iconKey('w1'))).toBe(PNG)
    undoProjectLook(d, 'w1')
    expect(d.ws.get('w1')?.name).toBe('opencrew')
    expect(d.kv.get(iconKey('w1'))).toBe(PNG2)
  })

  it('undo with nothing kept says so', () => {
    const d = fake()
    expect(undoProjectLook(d, 'w1')).toMatchObject({ ok: false })
    expect(currentLook(d, 'w1')).toMatchObject({ name: 'supercrew', folder: 'supercrew', canUndo: false, icon: null })
  })
})
