import { describe, expect, it } from 'vitest'
import { dictationWords } from './dictation-words'
import { CUE_NOTES } from './dictation-sounds'

describe('dictationWords', () => {
  it('names projects, chats and agents with their numbers, once each', () => {
    const w = dictationWords({
      projects: ['WePush', 'superagent', 'Ingenia'],
      chats: [
        { title: 'Rebase the payment flow', ticketNumber: 207 },
        { title: '  Keyboard   shortcuts ', ticketNumber: 216 },
        { title: null },
        { title: 'TestFlight' }
      ]
    })
    expect(w).toContain('WePush')
    expect(w).toContain('#207 Rebase the payment flow')
    expect(w).toContain('#216 Keyboard shortcuts')
    expect(w.filter((x) => x.toLowerCase() === 'superagent')).toHaveLength(1)
    expect(w.filter((x) => x === 'TestFlight')).toHaveLength(1)
  })
  it('leaves incognito chats out, and only those', () => {
    const w = dictationWords({
      projects: ['WePush'],
      chats: [
        { title: 'Wexlobrand clinic', incognito: 1 },
        { title: 'Garden plans', incognito: 0 },
        { title: 'Tulips' }
      ]
    })
    expect(w).not.toContain('Wexlobrand clinic')
    expect(w).toEqual(expect.arrayContaining(['WePush', 'Garden plans', 'Tulips']))
  })
  it('stays within its cap with a real-sized store (17+ agents, many chats)', () => {
    const chats = Array.from({ length: 300 }, (_, i) => ({
      title: `Agent work ${i}`,
      ticketNumber: 100 + i
    }))
    expect(dictationWords({ projects: ['p'], chats })).toHaveLength(120)
  })
})

describe('dictation sounds', () => {
  it('start rises and stop falls, each short; the error note is one low note', () => {
    const [a, b] = CUE_NOTES.start
    expect(b.hz).toBeGreaterThan(a.hz)
    const [c, d] = CUE_NOTES.stop
    expect(d.hz).toBeLessThan(c.hz)
    for (const notes of Object.values(CUE_NOTES))
      expect(Math.max(...notes.map((n) => n.at + n.dur))).toBeLessThan(0.25)
    expect(CUE_NOTES.error).toHaveLength(1)
    expect(CUE_NOTES.error[0].hz).toBeLessThan(500)
  })
})
