import { describe, expect, it } from 'vitest'
import { chatMax, clampChat, readChatWidth, CHAT_MIN, AGENTS_MIN } from './conductor-split'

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
