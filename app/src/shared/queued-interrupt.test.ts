import { describe, expect, it } from 'vitest'
import { MAIN_AUTO_INTERRUPT_MS, mayCutStep, shouldAutoInterrupt } from './queued-interrupt'

const base = { conductorMain: true, waitedMs: MAIN_AUTO_INTERRUPT_MS, waiting: 12, fired: false }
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
  })
})
