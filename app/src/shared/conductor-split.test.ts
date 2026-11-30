import { describe, expect, it } from 'vitest'
import {
  chatMax,
  clampChat,
  readChatWidth,
  CHAT_MIN,
  AGENTS_MIN,
  AGENTS_FLOOR,
  agentsSlim,
  clampCompact,
  readCompactWidth,
  compactSlim,
  COMPACT_DEFAULT,
  COMPACT_FLOOR,
  COMPACT_MAX,
  COMPACT_MIN
} from './conductor-split'

describe('conductor split', () => {
  it('keeps both columns at their minimum', () => {
    expect(clampChat(100, 1400)).toBe(CHAT_MIN)
    expect(clampChat(5000, 1400)).toBe(1400 - AGENTS_MIN)
    expect(clampChat(600.4, 1400)).toBe(600)
  })
  it('a window too small for both still keeps the chat usable', () => {
    expect(chatMax(500)).toBe(CHAT_MIN)
    expect(clampChat(480, 500)).toBe(CHAT_MIN)
  })
  it('reads only sane saved values', () => {
    expect(readChatWidth(null)).toBeNull()
    expect(readChatWidth('abc')).toBeNull()
    expect(readChatWidth('120')).toBeNull()
    expect(readChatWidth('555')).toBe(555)
  })
})

describe('compact agents column', () => {
  it('keeps the width between the floor and what the row can give', () => {
    expect(clampCompact(100)).toBe(COMPACT_FLOOR)
    expect(clampCompact(300)).toBe(300)
    expect(clampCompact(900)).toBe(COMPACT_MAX)
    expect(clampCompact(400, 900)).toBe(300)
    // A row too small for the room the chat and page want: the column holds its floor.
    expect(clampCompact(400, 800)).toBe(COMPACT_FLOOR)
    expect(clampCompact(300, 1200)).toBe(300)
    expect(clampCompact(400, 200)).toBe(COMPACT_FLOOR)
    expect(clampCompact(NaN)).toBe(COMPACT_DEFAULT)
  })
  it('reads a saved width, falling back to the default', () => {
    expect(readCompactWidth(null)).toBe(COMPACT_DEFAULT)
    expect(readCompactWidth('abc')).toBe(COMPACT_DEFAULT)
    expect(readCompactWidth('40')).toBe(COMPACT_DEFAULT)
    // A width saved under the old 170px floor comes back at the default, never squeezed.
    expect(readCompactWidth('170')).toBe(COMPACT_DEFAULT)
    expect(readCompactWidth(String(COMPACT_FLOOR))).toBe(COMPACT_FLOOR)
    expect(readCompactWidth('253.4')).toBe(253)
  })
  it('goes slim (tile and title) only below the minimum', () => {
    expect(compactSlim(COMPACT_MIN)).toBe(false)
    expect(compactSlim(COMPACT_MIN - 1)).toBe(true)
  })
})

describe('full view agents pane', () => {
  it('shows the compact cards only below its full minimum', () => {
    expect(agentsSlim(AGENTS_MIN)).toBe(false)
    expect(agentsSlim(AGENTS_MIN - 1)).toBe(true)
    expect(agentsSlim(AGENTS_FLOOR)).toBe(true)
    // Not measured yet: the full cards.
    expect(agentsSlim(0)).toBe(false)
  })
})
