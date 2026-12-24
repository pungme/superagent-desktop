import { describe, expect, it } from 'vitest'
import {
  MAIN_AUTO_INTERRUPT_MS,
  MOVED_LINE,
  PAUSED_LINE,
  STOPPED_LINE,
  cutStepNote,
  mayCutStep,
  isActingStep,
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
describe('a turn cut with orders to agents in it', () => {
  const deploy = { what: 'npm run deploy' }
  const send = { what: 'conductor_send_to_session #149 "Go"', acting: true }
  it('an order that never ran is named as that, to be done once more', () => {
    const note = cutStepNote([deploy, send])
    expect(note).toMatch(/was cut[^\n]*npm run deploy/)
    expect(note).toMatch(/never ran, the person did not refuse it: conductor_send_to_session #149[^\n]*again, once/)
  })
  it('an order that went out is never to be repeated, and a half-known one is looked up first', () => {
    const went = cutStepNote([{ ...send, began: true, answer: 'Sent to #149.' }])
    expect(went).toMatch(/DID go through, do not repeat it: [^\n]*#149/)
    expect(went).not.toMatch(/start that step again|do it again/)
    expect(cutStepNote([{ ...send, began: true }])).toMatch(/Look at the agent first/)
  })
  it('knows the calls that act on agents from those that only look', () => {
    const t = (n: string): boolean => isActingStep(`mcp__cove-browser__conductor_${n}`)
    expect(['send_to_session', 'spawn_session', 'answer_ask', 'merge_session', 'close_session', 'reopen_session', 'rename_session'].map(t)).not.toContain(false)
    expect(['inspect_session', 'verify', 'list_sessions'].map(t)).not.toContain(true)
    expect(isActingStep('Bash')).toBe(false)
  })
})
describe('Main is never stuck behind a step', () => {
  it('gives the next call of the turn a moment before it is looked at', () => {
    expect(shouldAutoInterrupt({ ...base, stepMs: 900 })).toBe(false)
    expect(shouldAutoInterrupt({ ...base, stepMs: 5000 })).toBe(true)
  })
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
