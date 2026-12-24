import { describe, expect, it } from 'vitest'
import { stripInterjection } from '../main/fold-sends'
import { userDisplayText } from '../main/transcript'
import { INTERJECTION_OPENING, MAKING_ROOM_LINE, READ_LINE, interjectionNote, sentLine } from './interjection'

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
describe('what the chat says about a message without an answer', () => {
  const o = { openSince: 100, midWork: true, requestAt: 0, compacting: false }
  it('read: only once a request began after it', () => {
    expect(sentLine(o)).toBeNull()
    expect(sentLine({ ...o, requestAt: 99 })).toBeNull()
    expect(sentLine({ ...o, requestAt: 101 })).toBe(READ_LINE)
  })
  it('gone with the answer, and not said for a message that started the turn', () => {
    expect(sentLine({ ...o, openSince: null, requestAt: 101 })).toBeNull()
    expect(sentLine({ ...o, midWork: false, requestAt: 101 })).toBeNull()
  })
  it('making room is named while the message waits for it', () => {
    expect(sentLine({ ...o, compacting: true })).toBe(MAKING_ROOM_LINE)
    expect(sentLine({ ...o, midWork: false, compacting: true })).toBe(MAKING_ROOM_LINE)
    expect(sentLine({ ...o, requestAt: 101, compacting: true })).toBe(READ_LINE)
  })
})
