import { describe, expect, it } from 'vitest'
import {
  MAIN_AUTO_INTERRUPT_MS,
  MOVED_LINE,
  PAUSED_LINE,
  STOPPED_LINE,
  cutStepNote,
  mayCutStep,
  finishingLine,
  isActingStep,
  isKeyBoxStep,
  pauseLineOf,
  shouldAutoInterrupt,
  shouldMoveEarly,
  stepRule,
  switchedLine
} from './queued-interrupt'

const base = { conductorMain: true, waitedMs: MAIN_AUTO_INTERRUPT_MS, waiting: 12, fired: false }
describe('the line for a pause of ours', () => {
  it('is known as one, also in chats saved with the older words, and never says interrupted', () => {
    for (const l of [MOVED_LINE, PAUSED_LINE, STOPPED_LINE, switchedLine('Claude')]) expect(pauseLineOf(l)).toBe(l)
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
  const send = { what: 'conductor_send_to_session #149 "Go"', ran: 'never' as const }
  it('an order that never ran is named as that, to be done once more', () => {
    const note = cutStepNote([deploy, send])
    expect(note).toMatch(/was cut[^\n]*npm run deploy/)
    expect(note).toMatch(/never ran, the person did not refuse it: conductor_send_to_session #149[^\n]*again, once/)
  })
  it('an order that went out is never to be repeated, and a half-known one is looked up first', () => {
    const went = cutStepNote([{ ...send, ran: 'done', answer: 'Sent to #149.' }])
    expect(went).toMatch(/DID go through, do not repeat it: [^\n]*#149/)
    expect(went).not.toMatch(/start that step again|do it again/)
    expect(cutStepNote([{ ...send, ran: 'began' }])).toMatch(/had started[^\n]*Look first whether it arrived/)
    const unknown = cutStepNote([{ ...send, ran: 'unknown' }])
    expect(unknown).toMatch(/not known[^\n]*Look first whether it arrived/)
    expect(unknown).not.toMatch(/never ran|do it again|DID go/)
  })
  it('one that failed keeps its error and is not called done', () => {
    const note = cutStepNote([{ ...send, ran: 'failed', answer: 'Not sent: the agent is gone' }])
    expect(note).toMatch(/failure[^\n]*#149[^\n]*Not sent: the agent is gone/)
    expect(note).not.toMatch(/DID go through|do not repeat it/)
  })
  it('a long list leaves nobody out: past the first ones they are named by outcome', () => {
    const sends = Array.from({ length: 12 }, (_, i) => ({ ...send, what: `send #${200 + i} "Go"` }))
    const note = cutStepNote([deploy, ...sends, { what: 'send #300', ran: 'done', answer: 'ok' }])
    for (let i = 200; i < 212; i++) expect(note.split(`#${i}`)).toHaveLength(2)
    expect(note).toMatch(/4 more\. Each never ran[^\n]*#208[^\n]*#211/)
    expect(note).toMatch(/1 more\. Each DID go through[^\n]*#300/)
    expect(cutStepNote(Array.from({ length: 60 }, () => send))).toMatch(/52 more[^\n]*and 12 more/)
    const work = cutStepNote(Array.from({ length: 10 }, (_, i) => ({ what: `cmd-${i}.` })))
    for (let i = 0; i < 10; i++) expect(work).toContain(`cmd-${i}.`)
  })
  it('a command that waited behind an order is not called the running step', () => {
    const note = cutStepNote([{ ...send, ran: 'began' }, deploy])
    expect(note).not.toMatch(/step you were running/)
    expect(note).toMatch(/perhaps never started: npm run deploy/)
  })
  it('messages and new chats count as orders, and the line says what is finished first', () => {
    expect(['app_send_message', 'app_new_chat'].map((n) => isActingStep(`mcp__cove-browser__${n}`))).toEqual([true, true])
    expect(isActingStep('mcp__cove-browser__app_open_chat')).toBe(false)
    expect(['conductor_send_to_session', 'conductor_merge_session', 'conductor_close_session'].map(finishingLine)).toEqual([
      'Finishing the send first.',
      'Finishing the merge first.',
      'Finishing this step first.'
    ])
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

describe('a step moves to the background long before it would be cut', () => {
  const o = { conductorMain: true, waitedMs: 8000, waiting: 1, tried: false, stepMs: 9000 }
  it('after 8 s of waiting, once per step, in a Conductor only', () => {
    expect(shouldMoveEarly(o)).toBe(true)
    expect(shouldMoveEarly({ ...o, waitedMs: 7900 })).toBe(false)
    expect(shouldMoveEarly({ ...o, stepMs: 3000 })).toBe(false)
    expect(shouldMoveEarly({ ...o, tried: true })).toBe(false)
    expect(shouldMoveEarly({ ...o, conductorMain: false })).toBe(false)
    expect(shouldAutoInterrupt({ ...base, waitedMs: 8000 })).toBe(false)
  })
  it('both due at once: the step is ended, which asks it to move first; never two things in one look', () => {
    const o = { conductorMain: true, waiting: 1, name: 'Bash', moveTried: false, cutFired: false }
    // It began behind another call, or the window slept: 5 s old when the message has waited 33 s.
    expect(stepRule({ ...o, waitedMs: 33_000, stepMs: 5000 })).toBe('cut')
    expect(stepRule({ ...o, waitedMs: 33_000, stepMs: 5000, cutFired: true })).toBeNull()
    expect(stepRule({ ...o, waitedMs: 8000, stepMs: 8000 })).toBe('move')
    expect(stepRule({ ...o, waitedMs: 9000, stepMs: 9000, moveTried: true })).toBeNull()
    expect(stepRule({ ...o, waitedMs: 30_000, stepMs: 30_000, moveTried: true })).toBe('cut')
    expect(stepRule({ ...o, waitedMs: 33_000, stepMs: 4000 })).toBeNull()
    expect(stepRule({ ...o, name: 'AskUserQuestion', waitedMs: 33_000, stepMs: 33_000, moveTried: true })).toBeNull()
  })
})
