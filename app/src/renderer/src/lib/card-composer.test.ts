import { describe, it, expect } from 'vitest'
import { composerKey, holdPlace, tailWithSent } from './card-composer'
import { cardImages } from '../../../shared/card-images'

describe("a card's composer keys", () => {
  it('Enter sends, Shift+Enter is a new line, Esc lets go', () => {
    expect(composerKey({ key: 'Enter', shiftKey: false })).toBe('send')
    expect(composerKey({ key: 'Enter', shiftKey: true })).toBeNull()
    expect(composerKey({ key: 'Escape', shiftKey: false })).toBe('blur')
    expect(composerKey({ key: 'a', shiftKey: false })).toBeNull()
  })
  it('never sends while an input method is picking a word', () => {
    expect(composerKey({ key: 'Enter', shiftKey: false, isComposing: true })).toBeNull()
    expect(composerKey({ key: 'Enter', shiftKey: false, nativeEvent: { isComposing: true } })).toBeNull()
  })
})

describe('what was sent shows at the end of the tail at once', () => {
  it('adds the message until the tail carries it', () => {
    const tail = '  · Bash ls\nASSISTANT: Done.'
    expect(tailWithSent(tail, [{ text: 'Also fix the header', pics: 0 }])).toBe(
      `${tail}\nUSER: Also fix the header`
    )
    expect(tailWithSent(`${tail}\nUSER: Also fix the header`, [{ text: 'Also fix the header', pics: 0 }])).toBe(
      `${tail}\nUSER: Also fix the header`
    )
  })
  it('names pictures sent with it, or alone', () => {
    expect(tailWithSent('', [{ text: 'Look', pics: 2 }])).toBe('USER: Look [2 pictures]')
    expect(tailWithSent('x', [{ text: '', pics: 1 }])).toBe('x\nUSER: [1 picture]')
  })
})

describe('pictures from a card are checked in main', () => {
  it('keeps images only, at most six', () => {
    const png = { mediaType: 'image/png', data: 'AAAA' }
    expect(cardImages([png, { mediaType: 'text/html', data: 'x' }, { mediaType: 'image/png', data: '' }, 5, null])).toEqual([png])
    expect(cardImages(Array(9).fill(png))).toHaveLength(6)
    expect(cardImages('nope')).toEqual([])
  })
})

describe('a card keeps its place while its composer has the keys', () => {
  const mk = (chatId: string, state: 'waiting' | 'working'): import('../../../shared/conductor').ConductorSession => ({
    chatId, title: chatId, ticket: 100, summary: '', status: state === 'working' ? 'working' : 'idle', state, updatedAt: 1
  })
  it('orders the held card by the state it had, and only that card', () => {
    const now = [mk('a', 'working'), mk('b', 'working')]
    const placed = holdPlace(now, { chatId: 'a', state: 'waiting', status: 'idle' })
    expect(placed[0]).toMatchObject({ chatId: 'a', state: 'waiting', status: 'idle' })
    expect(placed[1]).toBe(now[1])
    expect(holdPlace(now, null)).toBe(now)
  })
})
