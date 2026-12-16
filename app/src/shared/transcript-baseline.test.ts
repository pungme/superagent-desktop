import { describe, expect, it } from 'vitest'
import { alignBaseline, itemKeys, mergeTranscripts, storedFromTail } from './transcript-merge'
import { transcriptChanges } from './transcript'

type It = { kind: string; id: string; text?: string }
const mk = (n: number): It[] => Array.from({ length: n }, (_, i) => ({ kind: 'msg', id: `m${i}`, text: `t${i}` }))
const parse = (xs: It[]): It[] => JSON.parse(JSON.stringify(xs))

describe('alignBaseline', () => {
  it('a line main appended re-saves only that line, not the whole transcript', () => {
    const saved = mk(500)
    const stored = parse([...saved, { kind: 'notice', id: 'n1', text: 'from main' }])
    const merged = mergeTranscripts(stored, saved, itemKeys(saved))
    const naive = transcriptChanges(stored, merged, (x) => JSON.stringify(x))
    expect(naive.length).toBe(500)
    const base = alignBaseline(saved, stored)
    expect(transcriptChanges(base, merged, (x) => JSON.stringify(x))).toEqual([])
    const local = [...merged, { kind: 'msg', id: 'm500', text: 'new' }]
    expect(transcriptChanges(base, local, (x) => JSON.stringify(x)).map((c) => c[0])).toEqual([501])
  })
  it('takes the stored item where keys differ or the old baseline is shorter', () => {
    const prev = mk(2)
    const stored = parse([{ kind: 'msg', id: 'x' }, ...mk(3).slice(1)]) as It[]
    const out = alignBaseline(prev, stored)
    expect(out[0]).toBe(stored[0])
    expect(out[1]).toBe(prev[1])
    expect(out[2]).toBe(stored[2])
  })
})

describe('storedFromTail', () => {
  const prev = mk(5)
  it('joins a tail read from the last saved item', () => {
    const tail = parse([prev[4], { kind: 'notice', id: 'n' }])
    const out = storedFromTail(prev, tail, 4, 6)!
    expect(out.length).toBe(6)
    expect(out[0]).toBe(prev[0])
    expect(out[5]).toEqual({ kind: 'notice', id: 'n' })
  })
  it('refuses a tail that does not join on', () => {
    expect(storedFromTail(prev, parse([{ kind: 'msg', id: 'other' }]), 4, 5)).toBeNull()
    expect(storedFromTail(prev, [], 4, 3)).toBeNull()
    expect(storedFromTail(prev, parse([prev[4]]), 3, 5)).toBeNull()
    expect(storedFromTail(prev, parse([prev[4]]), 4, 6)).toBeNull()
  })
})
