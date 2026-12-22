import { describe, it, expect } from 'vitest'
import {
  autoAfterMessage,
  autoHint,
  autoPick,
  difficultyByRules,
  modelForLevel,
  saysStuck,
  taskDifficulty,
  type AutoPick
} from './auto-model'
import { modelBelongsTo, resolveProviderModel, startModel } from './agent-provider'
import { resolveModel } from './model-pick'

const MODELS = [
  { id: '', label: 'Default' },
  { id: 'auto', label: 'Auto' },
  { id: 'opus', label: 'Opus 5.6' },
  { id: 'claude-opus-4-8', label: 'Opus 4.8', older: true },
  { id: 'fable', label: 'Fable 5.2' },
  { id: 'sonnet', label: 'Sonnet 5.6' },
  { id: 'haiku', label: 'Haiku 5.5' }
]
const level = (text: string, more = {}): string => difficultyByRules({ text, ...more }).level

describe('how hard a task is', () => {
  it('small, ordinary and hard work', () => {
    expect(level('Fix the typo in the footer')).toBe('easy')
    expect(level('where is the header component defined?')).toBe('easy')
    expect(level('Add a dark mode toggle to the settings page')).toBe('normal')
    expect(level('The app crashes when I open a second window')).toBe('hard')
    expect(level('Find out why the sidebar flickers')).toBe('hard')
    expect(level('Plan the architecture for sync')).toBe('hard')
  })
  it('goes up when the words do not say', () => {
    expect(level('hi')).toBe('hard')
    expect(level('hmm what do you think of this')).toBe('hard')
  })
  it('risky work is hard, a release too, whatever the role', () => {
    expect(level('Update the payment form label', { role: 'builder' })).toBe('hard')
    expect(level('Push it out', { role: 'release' })).toBe('hard')
    expect(level('Do it', { title: 'iOS 1.0.13 TestFlight build' })).toBe('hard')
  })
  it('a review is ordinary, a review of risky code is hard', () => {
    expect(level('', { reviewer: true, title: 'Review: Gallery swipe' })).toBe('normal')
    expect(level('', { reviewer: true, title: 'Review: Security audit fixes' })).toBe('hard')
  })
  it('does not read what is ruled out, or the lines Superagent adds', () => {
    expect(level('Add a filter to the list. Do not touch the payment code, no release.')).toBe('normal')
    expect(
      level("The person's own words (verbatim). If they differ, theirs win:\n> finish everything\n\nAdd a filter")
    ).toBe('normal')
  })
  it("a typo named deep in a brief does not make a bug hunt small (#484)", () => {
    expect(
      level(`${'The search misses a session that lives in another workspace. '.repeat(6)} (fuzzy typo "levantt")`)
    ).not.toBe('easy')
  })
  it("the Conductor's word counts, but not downwards on risky work", () => {
    expect(taskDifficulty({ text: 'Add a filter', said: 'easy' }).level).toBe('easy')
    expect(taskDifficulty({ text: 'Fix the typo', said: 'hard' }).level).toBe('hard')
    expect(taskDifficulty({ text: 'Rename the oauth scope', said: 'easy' }).level).toBe('hard')
  })
})

describe('the model for a level', () => {
  it('is the current one of its family, from the list the CLI gave', () => {
    expect(modelForLevel('easy', MODELS)?.id).toBe('haiku')
    expect(modelForLevel('normal', MODELS)?.id).toBe('sonnet')
    expect(modelForLevel('hard', MODELS)?.id).toBe('opus')
  })
  it('goes up when the family is not offered; Default when none is', () => {
    expect(modelForLevel('easy', MODELS.filter((m) => m.id !== 'haiku'))?.id).toBe('sonnet')
    expect(autoPick({ text: 'fix the typo' }, [{ id: 'gpt-6', label: 'GPT' }])).toMatchObject({ id: '', label: 'Default' })
  })
})

describe('later messages', () => {
  const at = (l: 'easy' | 'normal' | 'hard', strikes = 0): AutoPick => ({
    ...autoPick({ text: 'x', said: l }, MODELS),
    strikes
  })
  it('moves up one step on the second message that says it is stuck, never down', () => {
    const one = autoAfterMessage(at('normal'), 'it is still broken', MODELS)
    expect(one).toMatchObject({ moved: false, pick: { id: 'sonnet', strikes: 1 } })
    expect(autoAfterMessage(one.pick, 'same error again', MODELS)).toMatchObject({ moved: true, pick: { id: 'opus' } })
    expect(autoAfterMessage(at('hard', 5), 'still broken', MODELS).moved).toBe(false)
    expect(autoAfterMessage(at('hard'), 'fix the typo', MODELS).moved).toBe(false)
  })
  it('a failed review moves it up at once', () => {
    expect(autoAfterMessage(at('normal'), '', MODELS, true).pick.id).toBe('opus')
  })
  it('a small-model chat asked for more moves up; a thank-you does not', () => {
    expect(autoAfterMessage(at('easy'), 'now add a settings page', MODELS).pick.id).toBe('sonnet')
    expect(autoAfterMessage(at('easy'), 'thanks, great', MODELS).moved).toBe(false)
  })
  it('leaves a chat it did not judge alone', () => {
    const kept: AutoPick = { id: 'sonnet', label: 'Sonnet', level: null, why: 'kept' }
    expect(autoAfterMessage(kept, 'still broken', MODELS, true).pick).toBe(kept)
  })
  it('hears "still not working", not "still to do"', () => {
    expect(saysStuck("it still doesn't work")).toBe(true)
    expect(saysStuck('what is still to do?')).toBe(false)
  })
})

describe('auto beside the real models', () => {
  it('belongs to Claude only and never reaches a CLI', () => {
    expect(modelBelongsTo('auto', 'claude')).toBe(true)
    expect(modelBelongsTo('auto', 'codex')).toBe(false)
    expect(modelBelongsTo('auto', 'antigravity')).toBe(false)
    expect(startModel('codex', undefined, 'auto', 'auto')).toBeUndefined()
    expect(resolveProviderModel('claude', 'auto', [{ id: 'sonnet' }])).toBe('default')
  })
  it('conductor_set_model "auto" is Auto where offered, Default elsewhere', () => {
    const o = MODELS.map((m) => ({ ...m, hint: '' }))
    expect(resolveModel('auto', o)).toMatchObject({ ok: true, id: 'auto' })
    expect(resolveModel('auto', [{ id: '', label: 'Default', hint: '' }])).toMatchObject({ ok: true, id: '' })
  })
  it('the menu row says what it picked and why', () => {
    expect(autoHint(autoPick({ text: 'Fix the typo' }, MODELS), false)).toContain('Haiku 5.5: a small task')
  })
})
