import { describe, expect, it } from 'vitest'
import { createTakeover } from './takeover'

const rig = (acting: boolean): { a: { on: boolean }; t: ReturnType<typeof createTakeover> } => {
  const a = { on: acting }
  return { a, t: createTakeover({ acting: () => a.on }) }
}

describe('a person taking the Mac back', () => {
  it('Esc twice within half a second stops everything, acting or not', () => {
    const { t } = rig(false)
    expect(t.feed('esc', 1000)).toBeNull()
    expect(t.feed('esc', 1400)).toBe('stop')
    // a third is a first again
    expect(t.feed('esc', 1500)).toBeNull()
  })
  it('two Escs too far apart are two single presses', () => {
    const { t } = rig(false)
    t.feed('esc', 1000)
    expect(t.feed('esc', 1600)).toBeNull()
  })
  it('a key or Esc while an action is carried out halts it; otherwise it is the person own', () => {
    const { a, t } = rig(true)
    expect(t.feed('key', 5)).toBe('halt')
    expect(t.feed('esc', 100)).toBe('halt')
    a.on = false
    expect(t.feed('key', 9000)).toBeNull()
  })
  it('a real mouse move halts; a wobble does not', () => {
    const { t } = rig(true)
    expect(t.feed('mouse 1 1', 0)).toBeNull()
    expect(t.feed('mouse 1 0', 50)).toBeNull()
    expect(t.feed('mouse 4 5', 100)).toBe('halt')
    // travel from long ago is forgotten
    const r = rig(true)
    r.t.feed('mouse 3 3', 0)
    expect(r.t.feed('mouse 1 0', 2000)).toBeNull()
  })
  it('ignores what it does not know', () => {
    const { t } = rig(true)
    expect(t.feed('ready', 0)).toBeNull()
    expect(t.feed('mouse a b', 0)).toBeNull()
  })
})
