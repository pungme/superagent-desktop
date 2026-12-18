import { describe, it, expect } from 'vitest'
import {
  fallbackModelFor,
  fallbackNotice,
  FALLBACK_PIN_MS,
  pinAfterFallback,
  pinOver,
  heldModel,
  holdAfterInit,
  MODEL_HOLD_IDLE_MS,
  MODEL_HOLD_MAX_MS,
  modelFallbackFrom,
  modelShift,
  prettyModel
} from './model-fallback'

describe('model fallback', () => {
  it('steps down one model, and not below Sonnet', () => {
    expect(fallbackModelFor('')).toBe('opus')
    expect(fallbackModelFor(undefined)).toBe('opus')
    expect(fallbackModelFor('claude-fable-5-1')).toBe('opus')
    expect(fallbackModelFor('claude-fable-5-1[1m]')).toBe('opus')
    expect(fallbackModelFor('opus')).toBe('sonnet')
    expect(fallbackModelFor('claude-opus-4-8')).toBe('sonnet')
    expect(fallbackModelFor('sonnet')).toBeNull()
    expect(fallbackModelFor('haiku')).toBeNull()
  })

  it('names models the way the picker does', () => {
    expect(prettyModel('claude-fable-5-1[1m]')).toBe('Fable 5.1')
    expect(prettyModel('claude-opus-5-5')).toBe('Opus 5.5')
    expect(prettyModel('claude-haiku-4-5-20251001')).toBe('Haiku 4.5')
    expect(prettyModel('claude-fable-5-20260115')).toBe('Fable 5')
    expect(prettyModel('opus')).toBe('Opus')
    expect(prettyModel('gpt-5.6-codex')).toBe('gpt-5.6-codex')
  })

  it("reads the CLI's model_fallback event and says it in one line", () => {
    const f = modelFallbackFrom({
      type: 'system',
      subtype: 'model_fallback',
      trigger: 'last_resort',
      original_model: 'claude-fable-5-1',
      fallback_model: 'claude-opus-5-5'
    })
    expect(f).toEqual({
      original: 'claude-fable-5-1',
      fallback: 'claude-opus-5-5',
      trigger: 'last_resort'
    })
    expect(fallbackNotice(f!)).toBe(
      "↻ Fable 5.1 isn't available right now (its allowance may be used up) — continuing on Opus 5.5. It goes back to Fable 5.1 as soon as it can."
    )
    expect(fallbackNotice({ original: 'opus', fallback: 'sonnet', trigger: 'overloaded' })).toMatch(
      /Opus is overloaded right now — continuing on Sonnet/
    )
    expect(modelFallbackFrom({ type: 'system', subtype: 'init' })).toBeNull()
  })
})

describe('model shift', () => {
  it('says when the running model is not the one picked', () => {
    expect(modelShift('claude-fable-5-1[1m]', 'claude-opus-5-5')).toEqual({
      picked: 'Fable 5.1',
      running: 'Opus 5.5'
    })
    expect(modelShift('opus', 'claude-sonnet-5-5')).toMatchObject({ running: 'Sonnet 5.5' })
  })

  it('is quiet when the family is the same, whatever the spelling', () => {
    expect(modelShift('opus[1m]', 'claude-opus-5-5')).toBeNull()
    expect(modelShift('claude-opus-5-5', 'claude-opus-5-5[1m]')).toBeNull()
  })

  it('is quiet for Default and for models that are not Claude’s', () => {
    expect(modelShift('', 'claude-opus-5-5')).toBeNull()
    expect(modelShift(null, 'claude-opus-5-5')).toBeNull()
    expect(modelShift('gpt-5.5', 'claude-opus-5-5')).toBeNull()
    expect(modelShift('opus', undefined)).toBeNull()
  })
})

describe('holding a session on its fallback model (token audit item 1)', () => {
  const T = 1_000_000
  const fell = { original: 'claude-fable-5-2', fallback: 'claude-opus-5-5', trigger: 'overloaded' }

  it('pins to the fallback once, for an hour, remembering what it started on', () => {
    const pin = pinAfterFallback(null, fell, 'default', T)
    expect(pin).toEqual({
      model: 'claude-opus-5-5',
      original: 'default',
      until: T + FALLBACK_PIN_MS
    })
    expect(FALLBACK_PIN_MS).toBe(60 * 60_000)
  })

  it('sends nothing again while already held on that family (no flip-flop)', () => {
    const pin = pinAfterFallback(null, fell, 'default', T)!
    expect(pinAfterFallback(pin, fell, 'default', T + 5_000)).toBeNull()
    // Pinned to Opus, Opus is overloaded and "falls back" to Opus (the flag is the same): nothing.
    expect(
      pinAfterFallback(
        pin,
        { original: 'claude-opus-5-5', fallback: 'opus', trigger: 'overloaded' },
        'default',
        T
      )
    ).toBeNull()
  })

  it('a further step down keeps the first choice as the one to go back to', () => {
    const pin = pinAfterFallback(
      null,
      { original: 'opus', fallback: 'sonnet', trigger: 'overloaded' },
      'opus',
      T
    )!
    expect(pin.original).toBe('opus')
    const again = pinAfterFallback(
      { ...pin, model: 'opus' },
      { original: 'opus', fallback: 'sonnet', trigger: 'x' },
      'opus',
      T
    )
    expect(again?.original).toBe('opus')
  })

  it('ignores an event with no usable fallback', () => {
    expect(
      pinAfterFallback(null, { original: 'x', fallback: '', trigger: '' }, 'default', T)
    ).toBeNull()
    expect(
      pinAfterFallback(null, { original: 'x', fallback: 'gpt-5', trigger: '' }, 'default', T)
    ).toBeNull()
  })

  it('goes back only after the hour and only between turns', () => {
    const pin = pinAfterFallback(null, fell, 'default', T)!
    expect(pinOver(pin, T + 30 * 60_000, false)).toBe(false)
    expect(pinOver(pin, T + FALLBACK_PIN_MS, true)).toBe(false)
    expect(pinOver(pin, T + FALLBACK_PIN_MS, false)).toBe(true)
    expect(pinOver(undefined, T + FALLBACK_PIN_MS * 9, false)).toBe(false)
  })

  it('says it stays on the fallback for the hour', () => {
    expect(fallbackNotice(fell, FALLBACK_PIN_MS)).toBe(
      '↻ Fable 5.2 is overloaded right now — continuing on Opus 5.5. It stays on Opus 5.5 for the next hour, then tries Fable 5.2 again (or now, if you pick it).'
    )
    expect(fallbackNotice(fell, 20 * 60_000)).toMatch(/for 20 minutes/)
  })
})

describe('a chat on Default keeps its last model while the cache is warm (token audit item 1)', () => {
  const T = 5_000_000
  it('holds the last run’s model for restarts within an hour of its last turn, at most 3 h', () => {
    const h = holdAfterInit(null, 'claude-sonnet-5-5', T)!
    expect(heldModel(h, T + 10 * 60_000)).toBe('claude-sonnet-5-5')
    expect(heldModel({ ...h, lastTurn: T }, T + MODEL_HOLD_IDLE_MS)).toBeNull() // cache cold
    // Busy all along: still ends after 3 h, so the pick decides again.
    expect(
      heldModel({ ...h, lastTurn: T + MODEL_HOLD_MAX_MS - 1 }, T + MODEL_HOLD_MAX_MS)
    ).toBeNull()
    expect(MODEL_HOLD_IDLE_MS).toBe(60 * 60_000)
    expect(MODEL_HOLD_MAX_MS).toBe(3 * 3_600_000)
  })

  it('the same model again keeps the start of the hold; another model starts a new one', () => {
    const h = holdAfterInit(null, 'claude-opus-5-5', T)!
    const again = holdAfterInit(h, 'claude-opus-5-5', T + 30 * 60_000)!
    expect(again.since).toBe(T)
    expect(again.lastTurn).toBe(T + 30 * 60_000)
    const other = holdAfterInit(again, 'claude-sonnet-5-5', T + 40 * 60_000)!
    expect(other).toEqual({
      model: 'claude-sonnet-5-5',
      since: T + 40 * 60_000,
      lastTurn: T + 40 * 60_000
    })
    // After the 3 h it starts over (the pick decided, and chose the same).
    expect(holdAfterInit(again, 'claude-opus-5-5', T + MODEL_HOLD_MAX_MS + 1)!.since).toBe(
      T + MODEL_HOLD_MAX_MS + 1
    )
  })

  it('nothing to hold for a model that is not Claude’s', () => {
    expect(holdAfterInit(null, 'gpt-6-astra', T)).toBeNull()
    expect(heldModel(null, T)).toBeNull()
  })
})
