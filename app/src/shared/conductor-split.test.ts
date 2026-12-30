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
  COMPACT_MIN,
  VIEW_MIN,
  roomFit,
  roomNeed,
  openPaneMin,
  OPEN_CHROME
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
    expect(readChatWidth('400')).toBeNull()
    expect(readChatWidth('555')).toBe(555)
  })
})

describe('compact agents column', () => {
  it('keeps the width between the floor and what the row can give', () => {
    expect(clampCompact(100)).toBe(COMPACT_FLOOR)
    expect(clampCompact(300)).toBe(300)
    expect(clampCompact(900)).toBe(COMPACT_MAX)
    expect(clampCompact(400, 1060)).toBe(300)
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

describe('room in a narrow window (review #236)', () => {
  const full = roomNeed('full', 44)
  it('keeps the chat at its minimum: never under 420-480px', () => {
    expect(CHAT_MIN).toBeGreaterThanOrEqual(420)
    expect(CHAT_MIN).toBeLessThanOrEqual(480)
    expect(full).toBe(CHAT_MIN + AGENTS_FLOOR + 44)
    expect(roomNeed('compact')).toBe(CHAT_MIN + VIEW_MIN + COMPACT_FLOOR)
  })
  it('a wide window changes nothing', () => {
    expect(roomFit(1180, full)).toEqual({ collapseSidebar: false, hideAgents: false })
    expect(roomFit(full, full).hideAgents).toBe(false)
  })
  it('a narrow window hides the agents and never folds the sidebar', () => {
    expect(roomFit(full - 1, full)).toEqual({ collapseSidebar: false, hideAgents: true })
    for (let room = 0; room <= 2000; room += 5)
      expect(roomFit(room, full).collapseSidebar).toBe(false)
  })
  it('an unmeasured row changes nothing', () => {
    expect(roomFit(0, full)).toEqual({ collapseSidebar: false, hideAgents: false })
  })
})

describe('an opened agent is a chat too (review #245)', () => {
  it('its pane keeps a chat plus the inspector round it', () => {
    expect(openPaneMin()).toBe(CHAT_MIN + OPEN_CHROME)
    expect(openPaneMin(60)).toBe(CHAT_MIN + 60)
    expect(openPaneMin(NaN)).toBe(CHAT_MIN + OPEN_CHROME)
    expect(openPaneMin(5000)).toBe(CHAT_MIN + 200)
    expect(roomNeed('open', 44, 60)).toBe(CHAT_MIN * 2 + 60 + 44)
  })
  it('no room for two chats: Main steps aside, the sidebar stays', () => {
    // 1100 - 332 sidebar - ~15 margins.
    expect(roomFit(753, roomNeed('open', 44, 60))).toEqual({
      collapseSidebar: false,
      hideAgents: true
    })
  })
  it('1440px: nothing gives way', () => {
    expect(roomFit(1093, roomNeed('open', 44, 60))).toEqual({
      collapseSidebar: false,
      hideAgents: false
    })
  })
})
