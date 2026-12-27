import { describe, expect, it } from 'vitest'
import {
  cleanupLine, cleanupReason, decideCleanup, estimateText, noCleanupState, parseAnswer, plainLine,
  RUN_EVERY_MS, SKIP_MS, type CleanupThing
} from './cleanup-agent'

const GB = 1024 ** 3
const now = 1_800_000_000_000
const thing = (o: Partial<CleanupThing> = {}): CleanupThing => ({
  id: 'cache:a', bytes: 9 * GB, kind: 'cache', title: 'Supercut: motion', detail: '', may: 'ask', ...o
})
const reason = { kind: 'new' as const, text: 'x' }
const base = {
  mode: 'auto' as const, rulesOn: true, running: false, questionOpen: false, calm: true, diskCritical: false, reason,
  state: noCleanupState(), gain: 9 * GB, now
}

describe('when the clean-up agent may start', () => {
  it('does nothing until the person has chosen, and asks which of the three they want', () => {
    expect(decideCleanup({ ...base, mode: null })).toBe('choose')
    expect(decideCleanup({ ...base, mode: 'ask' })).toBe('ask')
    expect(decideCleanup(base)).toBe('run')
    expect(decideCleanup({ ...base, mode: 'off' })).toBeNull()
  })
  it('needs a reason, the rules on, and nothing of its own still open', () => {
    expect(decideCleanup({ ...base, reason: null })).toBeNull()
    expect(decideCleanup({ ...base, rulesOn: false })).toBeNull()
    expect(decideCleanup({ ...base, running: true })).toBeNull()
    expect(decideCleanup({ ...base, questionOpen: true })).toBeNull()
  })
  it('runs at most once a day', () => {
    const at = (ago: number): string | null =>
      decideCleanup({ ...base, state: { ...noCleanupState(), lastRunAt: now - ago } })
    expect(at(RUN_EVERY_MS - 1)).toBeNull()
    expect(at(RUN_EVERY_MS)).toBe('run')
  })
  it('waits for a calm Mac whatever the reason, except when the disk is critically low', () => {
    for (const kind of ['new', 'disk', 'memory'] as const)
      expect(decideCleanup({ ...base, calm: false, reason: { kind, text: '' } }), kind).toBeNull()
    expect(decideCleanup({ ...base, calm: false, diskCritical: true, reason: { kind: 'disk', text: '' } })).toBe('run')
  })
  it('remembers a skip for a week, unless it got much worse', () => {
    const state = { ...noCleanupState(), skippedAt: now - 1000, skippedBytes: 9 * GB }
    expect(decideCleanup({ ...base, mode: 'ask', state })).toBeNull()
    expect(decideCleanup({ ...base, mode: 'ask', state, gain: 30 * GB })).toBe('ask')
    expect(decideCleanup({ ...base, mode: 'ask', state, now: now + SKIP_MS })).toBe('ask')
  })
})

describe('a reason', () => {
  const c = { diskLow: false, memoryShort: false, things: [thing()], seen: {} }
  it('is something large and new, not something already looked at', () => {
    expect(cleanupReason(c)).toEqual({ kind: 'new', text: 'Supercut: motion takes 9.0 GB.' })
    expect(cleanupReason({ ...c, seen: { 'cache:a': 8 * GB } })).toBeNull()
    expect(cleanupReason({ ...c, seen: { 'cache:a': 2 * GB } })?.kind).toBe('new')
    expect(cleanupReason({ ...c, things: [thing({ bytes: 2 * GB })] })).toBeNull()
  })
  it('is a full disk or short memory, only with something to do about it', () => {
    expect(cleanupReason({ ...c, diskLow: true })?.kind).toBe('disk')
    expect(cleanupReason({ ...c, diskLow: true, things: [] })).toBeNull()
    expect(cleanupReason({ ...c, diskLow: true, seen: { 'cache:a': 9 * GB } })).toBeNull()
    expect(cleanupReason({ ...c, memoryShort: true, seen: { 'cache:a': 9 * GB } })).toBeNull()
    expect(cleanupReason({ ...c, memoryShort: true, things: [thing({ kind: 'process', id: 'proc:1', bytes: GB })] })?.kind).toBe('memory')
  })
})

describe('its words', () => {
  it('says what was freed, and nothing when nothing was', () => {
    expect(cleanupLine(0, { count: 0, bytes: 0 })).toBeNull()
    expect(cleanupLine(3 * GB, { count: 2, bytes: GB })).toBe(
      'Clean-up agent: freed 3.0 GB of disk and stopped 2 unused programs (1.0 GB of memory).'
    )
  })
  it('estimates what it does itself and what it would ask about', () => {
    expect(estimateText([thing(), thing({ may: 'clear', bytes: 2 * GB })])).toMatch(/about 2\.0 GB by itself, and up to 9\.0 GB more/)
  })
  it('keeps the agent to one plain line', () => {
    expect(plainLine('a\n\u202eb\u0007  c')).toBe('a b c')
    expect(plainLine('x'.repeat(500)).length).toBe(140)
  })
  it('takes only the answers the cards have', () => {
    expect(parseAnswer({ type: 'choose', pick: 'start' })).toBeNull()
    expect(parseAnswer({ type: 'question', ids: ['a', 3] })).toBeNull()
    expect(parseAnswer({ type: 'question', ids: ['a', 'a'] })).toEqual({ type: 'question', ids: ['a'] })
  })
})
