import { describe, expect, it } from 'vitest'
import type { Card } from '../store'
import { ALL_BOARDS, isMoreLine, PER_BOARD, todayCards } from './today-cards'
import { sealedLength } from './fit-frame'

const card = (board: string, i: number, over: Partial<Card> = {}): Card => ({
  id: `${board}-${i}`,
  workspaceId: board,
  title: `Card ${i}`,
  body: 'long '.repeat(800),
  status: 'todo',
  chatId: null,
  branch: null,
  images: ['/a.png'],
  tags: ['bug'],
  position: i,
  createdAt: 1,
  updatedAt: 2,
  ...over
})
const board = (name: string, n: number, over?: Partial<Card>): Card[] =>
  Array.from({ length: n }, (_, i) => card(name, i, over))

describe('todayCards', () => {
  it('a short board goes whole, in its order, without the texts the list does not show', () => {
    const out = todayCards(board('a', PER_BOARD))
    expect(out.map((c) => c.id)).toEqual(board('a', PER_BOARD).map((c) => c.id))
    expect(out[0]).toMatchObject({ title: 'Card 0', body: '', images: [], tags: [] })
  })
  it('a long board says how many are left out, right after its own cards', () => {
    const out = todayCards([...board('a', 216), ...board('b', 3)])
    const a = out.filter((c) => c.workspaceId === 'a')
    expect(a).toHaveLength(PER_BOARD + 1)
    expect(a.at(-1)!.title).toBe('176 more, 216 in all: see this project’s Todo list')
    expect(isMoreLine(a.at(-1)!.id)).toBe(true)
    expect(out.filter((c) => c.workspaceId === 'b')).toHaveLength(3)
    expect(out.indexOf(a.at(-1)!)).toBe(PER_BOARD)
  })
  it('of a long board what is being worked on goes first, what waits for a test last', () => {
    const cards = [
      ...board('a', 50, { status: 'testing' }),
      card('a', 100),
      card('a', 101, { status: 'doing' })
    ]
    const ids = todayCards(cards).map((c) => c.id)
    expect(ids).toContain('a-100')
    expect(ids).toContain('a-101')
    expect(ids).toContain(`a-${PER_BOARD - 3}`)
    expect(ids).not.toContain(`a-${PER_BOARD - 2}`)
  })
  it('thousands of long cards on many boards stay far under one message, all of them counted', () => {
    const cards = Array.from({ length: 60 }, (_, b) =>
      board(`3f0c1a52-0000-4000-8000-0000000000${b}`, 100, { title: 'Überlänge 🙂 '.repeat(60) })
    ).flat()
    const out = todayCards(cards)
    const shown = out.filter((c) => !isMoreLine(c.id))
    const left = out
      .filter((c) => isMoreLine(c.id))
      .reduce((n, c) => n + Number(c.title.split(' ')[0].replace(',', '')), 0)
    expect(shown.length).toBeLessThanOrEqual(ALL_BOARDS)
    expect(shown.length + left).toBe(6000)
    expect(sealedLength(JSON.stringify(out))).toBeLessThan(600_000)
  })
  it('sends every field the shipped iPhone app needs (WireCard has them all required)', () => {
    for (const c of todayCards(board('a', 100)))
      expect(c).toEqual({
        id: expect.any(String),
        workspaceId: expect.any(String),
        title: expect.any(String),
        body: expect.any(String),
        status: expect.stringMatching(/^(todo|doing|testing|done)$/),
        chatId: null,
        branch: null,
        images: expect.any(Array),
        tags: expect.any(Array),
        position: expect.any(Number),
        createdAt: expect.any(Number),
        updatedAt: expect.any(Number)
      })
  })
})
