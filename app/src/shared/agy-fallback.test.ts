import { describe, it, expect } from 'vitest'
import {
  agyGroup,
  agyQuotaPool,
  agyFallback,
  agyRunModel,
  agyModelShift,
  earliestAgyPoolReset,
  modelLimitResend,
  resultErrorHandling
} from './agy-fallback'
import { formatReset, LIMIT_CARRY_ON } from './account-limits'

// Real line-up returned by `agy models`: Gemini + Orchestrator share the `gemini`
// quota pool; Claude + GPT share the `3p` quota pool.
const lineUp = [
  'gemini-4-neon-high',
  'gemini-4-neon-low',
  'gemini-4-carbon-high',
  'gemini-4-carbon-low',
  'gemini-4-hydrogen-high',
  'gemini-pro-orchestrator-neon',
  'gemini-pro-orchestrator',
  'claude-opus-5-5-low',
  'claude-opus-5-5-medium',
  'claude-opus-5-5-high',
  'claude-sonnet-5-5-low',
  'claude-sonnet-5-5-high',
  'gpt-oss-120b-medium'
]

describe('Antigravity model fallback', () => {
  it('strips effort tiers into model groups and maps shared quota pools', () => {
    expect(agyGroup('gemini-4-neon-xhigh')).toBe('gemini-4-neon')
    expect(agyGroup('gemini-pro-orchestrator-neon')).toBe('gemini-pro-orchestrator-neon')

    expect(agyQuotaPool('gemini-4-neon-high')).toBe('gemini')
    expect(agyQuotaPool('gemini-4-carbon-low')).toBe('gemini')
    expect(agyQuotaPool('gemini-4-hydrogen-xhigh')).toBe('gemini')
    expect(agyQuotaPool('gemini-pro-orchestrator-neon')).toBe('gemini')
    expect(agyQuotaPool('gemini-pro-orchestrator')).toBe('gemini')

    expect(agyQuotaPool('claude-opus-5-5-high')).toBe('3p')
    expect(agyQuotaPool('claude-sonnet-5-5-low')).toBe('3p')
    expect(agyQuotaPool('gpt-oss-120b-medium')).toBe('3p')

    // Unknown future vendor gets its own group instead of colliding with gemini/3p.
    expect(agyQuotaPool('llama-4-maverick-high')).toBe('llama-4-maverick')
  })

  it('skips models sharing the same exhausted quota pool and matches effort in the next pool', () => {
    const out = new Set(['gemini'])
    // Skips carbon, hydrogen, orchestrator (all share `gemini`) and jumps straight to Claude Opus 5.5 at matching effort.
    expect(agyFallback('gemini-4-neon-high', lineUp, (p) => out.has(p))).toBe('claude-opus-5-5-high')
    expect(agyFallback('gemini-4-neon-low', lineUp, (p) => out.has(p))).toBe('claude-opus-5-5-low')
    // Effort not offered by target falls back to its first listed slug.
    expect(agyFallback('gemini-4-neon-xhigh', lineUp, (p) => out.has(p))).toBe('claude-opus-5-5-low')

    // Once both pools are exhausted, returns null (never cycles back to gemini or sonnet in `3p`).
    out.add('3p')
    expect(agyFallback('claude-opus-5-5-high', lineUp, (p) => out.has(p))).toBeNull()
    expect(agyFallback('gemini-4-neon-high', lineUp, (p) => out.has(p))).toBeNull()
  })

  it('moves from 3p back to gemini when only 3p is exhausted', () => {
    const out = new Set(['3p'])
    expect(agyFallback('claude-opus-5-5-high', lineUp, (p) => out.has(p))).toBe('gemini-4-neon-high')
    expect(agyFallback('claude-sonnet-5-5-low', lineUp, (p) => out.has(p))).toBe('gemini-4-neon-low')
  })

  it('starts Default chats on the fallback pool even when agy init never reported defaultModel', () => {
    const out = new Set(['gemini'])
    // Explicit pick on an available pool stays untouched.
    expect(agyRunModel('claude-opus-5-5-high', undefined, lineUp, (p) => out.has(p))).toBe(
      'claude-opus-5-5-high'
    )
    // Explicit pick on exhausted Gemini pool falls back to Claude Opus 5.5.
    expect(agyRunModel('gemini-4-neon-high', undefined, lineUp, (p) => out.has(p))).toBe(
      'claude-opus-5-5-high'
    )
    // Default (`picked: undefined`) with unknown `defaultModel` uses `lineUp[0]` (`gemini-4-neon-high`)
    // and switches to `claude-opus-5-5-high` instead of staying `undefined` on the exhausted default.
    expect(agyRunModel(undefined, undefined, lineUp, (p) => out.has(p))).toBe('claude-opus-5-5-high')
    // When nothing is exhausted, Default stays undefined so agy uses its own default.
    expect(agyRunModel(undefined, undefined, lineUp, () => false)).toBeUndefined()
    // Empty line-up degrades safely.
    expect(agyRunModel(undefined, undefined, [], (p) => out.has(p))).toBeUndefined()
  })

  it('reports model shift for both explicit picks and Default fallback', () => {
    const label = (id: string) =>
      ({
        'gemini-4-neon-high': 'Gemini 4 Neon (High)',
        'claude-opus-5-5-high': 'Claude Opus 5.5 (High)'
      })[id] ?? id

    // No shift when running matches pick or Default's pool.
    expect(agyModelShift('gemini-4-neon-high', 'gemini-4-neon-high', 'gemini-4-neon-high', label)).toBeNull()
    expect(agyModelShift('', 'gemini-4-neon-high', 'gemini-4-neon-high', label)).toBeNull()

    // Explicit pick fell back.
    expect(
      agyModelShift('gemini-4-neon-high', 'claude-opus-5-5-high', 'gemini-4-neon-high', label)
    ).toEqual({
      picked: 'Gemini 4 Neon (High)',
      running: 'Claude Opus 5.5 (High)'
    })

    // Default fell back from Gemini pool to 3p pool.
    expect(agyModelShift('', 'claude-opus-5-5-high', 'gemini-4-neon-high', label)).toEqual({
      picked: 'Default',
      running: 'Claude Opus 5.5 (High)'
    })
  })

  it('picks the earliest reset across exhausted Antigravity pools', () => {
    const now = Date.now()
    const resets = new Map<string, number>([
      ['gemini', now + 3_600_000],
      ['3p', now + 5 * 86_400_000]
    ])
    expect(earliestAgyPoolReset(['3p', 'gemini', '3p'], (p) => resets.get(p) ?? null)).toBe(
      now + 3_600_000
    )
    expect(earliestAgyPoolReset(['gemini', '3p'], () => null)).toBeNull()
  })

  it('continues mid-turn quota cuts with LIMIT_CARRY_ON instead of replaying completed tool work', () => {
    const initialPrompt = {
      text: 'Refactor auth.ts, run tests, and commit',
      images: [{ mediaType: 'image/png', data: 'abc' }],
      replyTo: undefined
    }
    // Mid-turn (tools/text already ran) on a resumable chat -> sends quiet carry-on, NOT full prompt.
    expect(
      modelLimitResend({
        midTurn: true,
        resumable: true,
        awaitsPerson: false,
        inFlight: initialPrompt,
        carryOn: { text: LIMIT_CARRY_ON, quiet: true },
        again: initialPrompt.text
      })
    ).toEqual({ text: LIMIT_CARRY_ON, images: [], replyTo: undefined })

    // Mid-turn while awaiting the person's answer -> never auto-answers its own question.
    expect(
      modelLimitResend({
        midTurn: true,
        resumable: true,
        awaitsPerson: true,
        inFlight: initialPrompt,
        carryOn: { text: LIMIT_CARRY_ON, quiet: true },
        again: initialPrompt.text
      })
    ).toBeNull()

    // Fresh turn (nothing ran yet) or pre-send switch -> preserves exact initial message + attachments.
    expect(
      modelLimitResend({
        midTurn: false,
        resumable: true,
        awaitsPerson: false,
        inFlight: initialPrompt,
        carryOn: null,
        again: initialPrompt.text
      })
    ).toEqual(initialPrompt)

    // Message from phone / Conductor (no window inFlight) -> falls back to carryOn or again.
    expect(
      modelLimitResend({
        midTurn: false,
        resumable: true,
        awaitsPerson: false,
        inFlight: null,
        carryOn: { text: LIMIT_CARRY_ON, quiet: true },
        again: 'from phone'
      })
    ).toEqual({ text: LIMIT_CARRY_ON, images: [], replyTo: undefined })
    expect(
      modelLimitResend({
        midTurn: false,
        resumable: true,
        awaitsPerson: false,
        inFlight: null,
        carryOn: null,
        again: 'from phone pre-send'
      })
    ).toEqual({ text: 'from phone pre-send', images: [], replyTo: undefined })
  })

  it('suppresses quota/auth error_during_execution results before auto-retrying "continue"', () => {
    // Antigravity emits quota limits with subtype error_during_execution: must NOT send "continue".
    expect(
      resultErrorHandling({
        limitPending: true,
        authPending: false,
        emptyTurn: false,
        sub: 'error_during_execution',
        retriedEmptyTurn: false,
        hasInFlight: true,
        hasAgent: true
      })
    ).toBe('suppress-limit')

    expect(
      resultErrorHandling({
        limitPending: false,
        authPending: true,
        emptyTurn: false,
        sub: 'error_during_execution',
        retriedEmptyTurn: false,
        hasInFlight: true,
        hasAgent: true
      })
    ).toBe('suppress-auth')

    // Ordinary transient error_during_execution without pending limit/auth still auto-retries.
    expect(
      resultErrorHandling({
        limitPending: false,
        authPending: false,
        emptyTurn: false,
        sub: 'error_during_execution',
        retriedEmptyTurn: false,
        hasInFlight: true,
        hasAgent: true
      })
    ).toBe('retry-continue')
  })

  it('formats multi-day Antigravity resets with both date and time', () => {
    const now = Date.UTC(2026, 11, 18, 6, 0, 0)
    const sixDaysLater = now + 141 * 3_600_000
    const formatted = formatReset(sixDaysLater, now, 'UTC')
    expect(formatted).toMatch(/^Dec 24,/)
  })
})
