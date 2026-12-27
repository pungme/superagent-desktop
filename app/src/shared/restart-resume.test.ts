import { describe, it, expect } from 'vitest'
import {
  parseSnapshot,
  pickRestartResumes,
  restartMessage,
  restartVerdict,
  RESTART_MARK,
  RESTART_WINDOW_MS,
  type RestartFacts
} from './restart-resume'
import { MAX_STALL_RESUMES } from './conductor-stall'
import { describeNotice } from './system-notice'
import { agentStatus } from './conductor-state'

const idle: RestartFacts = {
  exists: true,
  closed: false,
  generating: false,
  handMarked: false,
  keepOff: false,
  asks: false,
  resumes: 0
}

describe('which interrupted agents resume after a restart', () => {
  it('resumes an agent whose turn the quit cut', () => {
    expect(restartVerdict({ chatId: 'a' }, idle)).toEqual({ resume: true })
  })

  it.each([
    ['stopped with Stop', { chatId: 'a', stopped: true }, {}, 'stopped by the person'],
    ['an open permission at quit', { chatId: 'a', needsPerson: true }, {}, 'waits on the person'],
    ['an unanswered ask block', { chatId: 'a' }, { asks: true }, 'waits on the person'],
    [
      'set Later (or any state) by hand',
      { chatId: 'a' },
      { handMarked: true },
      'state set by hand'
    ],
    ['closed', { chatId: 'a' }, { closed: true }, 'closed'],
    ['deleted', { chatId: 'a' }, { exists: false }, 'gone'],
    ['already working again', { chatId: 'a' }, { generating: true }, 'already working'],
    ['keep-going off', { chatId: 'a' }, { keepOff: true }, 'keep-going is off'],
    [
      'resumed three times already for this request',
      { chatId: 'a' },
      { resumes: MAX_STALL_RESUMES },
      `already resumed ${MAX_STALL_RESUMES} times for this request`
    ]
  ] as const)('leaves alone: %s', (_name, chat, facts, why) => {
    expect(restartVerdict(chat, { ...idle, ...facts })).toEqual({ resume: false, why })
  })

  it('an agent that had finished is never in the snapshot, so never resumed', () => {
    const snap = { at: 1_000, clean: true, chats: [{ chatId: 'working' }] }
    const r = pickRestartResumes(snap, 2_000, () => idle)
    expect(r.resume).toEqual(['working'])
    expect(r.resume).not.toContain('finished')
  })

  it('keeps the order, drops duplicates, and wakes nothing after a long time away', () => {
    const snap = {
      at: 0,
      clean: false,
      chats: [{ chatId: 'b' }, { chatId: 'a' }, { chatId: 'b' }, { chatId: 'c', stopped: true }]
    }
    const r = pickRestartResumes(snap, 60_000, () => idle)
    expect(r.resume).toEqual(['b', 'a'])
    expect(r.skipped).toEqual([{ chatId: 'c', why: 'stopped by the person' }])
    const late = pickRestartResumes(snap, RESTART_WINDOW_MS + 1, () => idle)
    expect(late.resume).toEqual([])
    expect(late.skipped.every((s) => s.why === 'too long ago')).toBe(true)
  })

  it('reads the snapshot and the older update note', () => {
    expect(
      parseSnapshot(JSON.stringify({ at: 5, clean: true, chats: [{ chatId: 'x' }, 7] }))
    ).toEqual({
      at: 5,
      clean: true,
      chats: [{ chatId: 'x' }]
    })
    expect(parseSnapshot(JSON.stringify({ at: 5, chatIds: ['x', 3] }))).toEqual({
      at: 5,
      clean: true,
      chats: [{ chatId: 'x' }]
    })
    expect(parseSnapshot('nope')).toBeNull()
    expect(parseSnapshot(JSON.stringify({ chats: [] }))).toBeNull()
    expect(parseSnapshot(undefined)).toBeNull()
  })

  it('tells a Conductor agent and a plain chat to continue, shown as a quiet restart notice', () => {
    const w = restartMessage(true)
    const c = restartMessage(false)
    expect(w).toMatch(/^\[Conductor\] Continue from where you stopped: Superagent restarted/)
    expect(w).toMatch(/status line/)
    expect(c).toMatch(/^\[Superagent\] Continue from where you stopped: Superagent restarted/)
    expect(c).not.toMatch(/status line/)
    for (const t of [w, c]) {
      expect(RESTART_MARK.test(t)).toBe(true)
      expect(describeNotice(t)).toMatchObject({
        kind: 'resume',
        label: 'Superagent restarted: resumed it where it stopped'
      })
    }
    // The stall resume keeps its own reading.
    expect(
      describeNotice('[Conductor] Continue from where you stopped: your last turn ended.').label
    ).toBe('resumed it after it stalled')
  })

  it('names what the person was told is taken up next, and stays the same quiet notice', () => {
    const t = restartMessage(false, ['stop the\ndeploy', 'delete #12'])
    expect(t).toMatch(/NOT done[\s\S]*\n- "stop the deploy"\n- "delete #12"$/)
    expect(describeNotice(t).label).toBe('Superagent restarted: resumed it where it stopped')
    expect(restartMessage(false, [])).toBe(restartMessage(false))
  })

  it('a card being resumed says Working', () => {
    expect(
      agentStatus({
        closed: false,
        approval: false,
        ask: false,
        generating: false,
        background: 0,
        resuming: true,
        saved: { state: 'idle', why: 'stopped', by: 'agent' }
      })
    ).toEqual({ state: 'working', why: 'resuming' })
  })
})
