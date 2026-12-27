import { describe, expect, it } from 'vitest'
import { resolveModel, type PickableModel } from './model-pick'

/** The installed CLI's line-up on 2026-12-19, as main's toModelOptions makes it. */
const CLAUDE: PickableModel[] = [
  { id: '', label: 'Default', hint: 'Opus 5.5 · For complex work and everyday tasks' },
  { id: 'opus', label: 'Opus 5.5', hint: 'For complex work and everyday tasks' },
  { id: 'fable', label: 'Fable 5.2', hint: 'For your toughest challenges' },
  { id: 'sonnet', label: 'Sonnet 5.5', hint: 'Most efficient for simpler tasks' },
  { id: 'haiku', label: 'Haiku 5.5', hint: 'Fastest for quick answers' },
  { id: 'claude-fable-5-1', label: 'Fable 5.1', hint: '', older: true },
  { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5', hint: '', older: true },
  { id: 'claude-sonnet-5', label: 'Sonnet 5', hint: '', older: true },
  { id: 'claude-opus-5', label: 'Opus 5', hint: '', older: true },
  { id: 'claude-opus-4-8', label: 'Opus 4.8', hint: '', older: true }
]

const AGY: PickableModel[] = [
  { id: '', label: 'Default', hint: 'Whatever your account uses' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon', hint: 'Low' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon', hint: 'High' },
  { id: 'gemini-4-flash', label: 'Gemini 4 Flash', hint: '' }
]

const id = (w: string, l = CLAUDE): string | null => {
  const r = resolveModel(w, l)
  return r.ok ? r.id : null
}

describe('resolveModel', () => {
  it('maps loose names to the picker ids', () => {
    expect(id('fable')).toBe('fable')
    expect(id('Fable')).toBe('fable')
    expect(id('opus')).toBe('opus')
    expect(id('sonnet 5.5')).toBe('sonnet')
    expect(id('Sonnet-5-5')).toBe('sonnet')
    expect(id('haiku')).toBe('haiku')
    expect(id('claude-opus-5-5')).toBe('opus')
    expect(id('default')).toBe('')
  })
  it('reaches older versions only when named', () => {
    expect(id('opus 4.8')).toBe('claude-opus-4-8')
    expect(id('fable 5.1')).toBe('claude-fable-5-1')
    expect(id('haiku 4.5')).toBe('claude-haiku-4-5-20251001')
    expect(id('claude-opus-5')).toBe('claude-opus-5')
  })
  it('refuses what the CLI does not have and lists the valid ones', () => {
    const r = resolveModel('gpt-5', CLAUDE)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.valid).toContain('Fable 5.2 (fable)')
      expect(r.valid[0]).toBe('default')
    }
    expect(id('mythos')).toBeNull()
  })
  it('picks an effort row of a per-effort line-up', () => {
    expect(id('gemini neon high', AGY)).toBe('gemini-4-neon-high')
    expect(id('Gemini 4 Neon low', AGY)).toBe('gemini-4-neon-low')
    expect(id('flash', AGY)).toBe('gemini-4-flash')
    const r = resolveModel('neon', AGY)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/which effort/)
  })
  it('refuses an ask that fits two models', () => {
    const r = resolveModel('gemini', AGY)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toMatch(/say which/)
  })
})
