import { describe, expect, it } from 'vitest'
import {
  MAIN_AUTO_INTERRUPT_MS,
  MOVED_LINE,
  PAUSED_LINE,
  STOPPED_LINE,
  cutStepNote,
  mayCutStep,
  isKeyBoxStep,
  pauseLineOf,
  shouldAutoInterrupt
} from './queued-interrupt'

const base = { conductorMain: true, waitedMs: MAIN_AUTO_INTERRUPT_MS, waiting: 12, fired: false }
describe('the line for a pause of ours', () => {
  it('is known as one, also in chats saved with the older words, and never says interrupted', () => {
    for (const l of [MOVED_LINE, PAUSED_LINE, STOPPED_LINE]) expect(pauseLineOf(l)).toBe(l)
    expect(pauseLineOf('⏹ Interrupted — picking up your message.')).toBe(PAUSED_LINE)
    expect(pauseLineOf('⏹ Interrupted.')).toBe(STOPPED_LINE)
    expect(pauseLineOf('⚠ Claude hit an error partway')).toBeNull()
    expect([MOVED_LINE, PAUSED_LINE, STOPPED_LINE].join()).not.toMatch(/interrupt|error|⏹|⚠/i)
  })
  it('the note names the cut step on one line, within bounds', () => {
    expect(cutStepNote('npm ci &&\n  npm run build').split('\n')[0]).toContain('npm ci && npm run build')
    expect(cutStepNote('x'.repeat(5000)).length).toBeLessThan(1000)
  })
})
describe('Main is never stuck behind a step', () => {
  it('cuts a step once the person has waited 30 s (the 815 s case)', () => {
    expect(shouldAutoInterrupt(base)).toBe(true)
    expect(shouldAutoInterrupt({ ...base, waitedMs: 815_000 })).toBe(true)
  })
  it('not sooner, not twice, not with nothing waiting, not in another chat', () => {
    expect(shouldAutoInterrupt({ ...base, waitedMs: 29_000 })).toBe(false)
    expect(shouldAutoInterrupt({ ...base, fired: true })).toBe(false)
    expect(shouldAutoInterrupt({ ...base, waiting: 0 })).toBe(false)
    expect(shouldAutoInterrupt({ ...base, conductorMain: false })).toBe(false)
  })
  it('leaves a question or plan step alone', () => {
    expect(mayCutStep('Bash')).toBe(true)
    expect(mayCutStep('AskUserQuestion')).toBe(false)
    expect(['mcp__cove-browser__ask_for_key', 'mcp__cove-browser__run_with_key', 'Bash', undefined].map(isKeyBoxStep)).toEqual([true, false, false, false])
  })
})
