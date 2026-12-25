import { describe, expect, it } from 'vitest'
import { stripInterjection } from '../main/fold-sends'
import { userDisplayText } from '../main/transcript'
import { INTERJECTION_OPENING, interjectionNote } from './interjection'

describe('the note in front of a message sent mid-work', () => {
  it('asks Claude for the answer before its next step, for every waiting message, and to carry on', () => {
    const note = interjectionNote('claude')
    expect(note).toMatch(/Reply to it FIRST, as plain text before your next tool call/)
    expect(note).toMatch(/earlier message of theirs is still without an answer, answer that one too/)
    expect(note).toMatch(/carry on in this same turn/)
  })
  it('never tells Codex or Antigravity to stop and reply', () => {
    for (const p of ['codex', 'antigravity', null]) expect(interjectionNote(p)).toMatch(/do not stop to reply/)
  })
  it('is taken off whole wherever it is hidden', () => {
    for (const p of ['claude', 'codex']) {
      const sent = interjectionNote(p) + 'whatis omit?'
      expect(sent.startsWith(INTERJECTION_OPENING)).toBe(true)
      expect(stripInterjection(sent)).toBe('whatis omit?')
      expect(userDisplayText(sent)).toBe('whatis omit?')
    }
  })
})
