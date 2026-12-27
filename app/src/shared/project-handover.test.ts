import { describe, expect, it } from 'vitest'
import {
  HANDOVER_PERSON_WINDOW_MS,
  handoverAllowed,
  handoverText,
  parseHandover
} from './project-handover'

describe('project hand-over', () => {
  it('marks the person’s words with where they came from, and reads it back', () => {
    const t = handoverText('superagent', '  why is this not centered  ')
    expect(t).toBe('[From the superagent Conductor]\n\nwhy is this not centered')
    expect(parseHandover(t)).toEqual({ from: 'superagent', body: 'why is this not centered' })
    expect(parseHandover('why is this not centered')).toBeNull()
    // A name cannot break out of the marker.
    expect(parseHandover(handoverText('a]\nb', 'x'))?.body).toBe('x')
  })

  it('needs a recent message of the person, not one that was itself handed over', () => {
    const now = 10_000_000
    expect(handoverAllowed([], now).ok).toBe(false)
    expect(
      handoverAllowed([{ text: 'old', ts: now - HANDOVER_PERSON_WINDOW_MS - 1 }], now).ok
    ).toBe(false)
    expect(
      handoverAllowed([{ text: 'why is opencrew not centered', ts: now - 60_000 }], now).ok
    ).toBe(true)
    const back = handoverAllowed(
      [{ text: handoverText('superagent', 'fix it'), ts: now - 1000 }],
      now
    )
    expect(back.ok).toBe(false)
    expect(back.ok ? '' : back.why).toMatch(/handed to you by the superagent Conductor/)
  })
})
