import { describe, expect, it } from 'vitest'
import { mergeTiles } from './split-merge'

const t = (...chats: string[]): { ws: string; chat: string }[] =>
  chats.map((chat) => ({ ws: 'w', chat }))
const chats = (r: ReturnType<typeof mergeTiles>): string[] | undefined =>
  r?.tiles.map((x) => x.chat)

describe('a split changed on the phone and on the Mac', () => {
  it('a window opened on the Mac meanwhile stays', () => {
    expect(chats(mergeTiles({ tiles: t('a', 'b', 'mac') }, t('a', 'c'), ['a', 'b']))).toEqual([
      'a',
      'c',
      'mac'
    ])
  })
  it('one closed on the Mac meanwhile is not opened again', () => {
    expect(
      chats(mergeTiles({ tiles: t('a', 'c') }, t('a', 'b', 'c', 'd'), ['a', 'b', 'c']))
    ).toEqual(['a', 'c', 'd'])
  })
  it('the chat with the keys on the Mac keeps them', () => {
    const r = mergeTiles({ tiles: t('a', 'b'), focus: 1, fr: [1, 2] }, t('b', 'a'), ['a', 'b'])
    expect(r).toMatchObject({ focus: 0, fr: [1, 2] })
  })
  it('without what the phone knew, its list is the whole of it', () => {
    expect(chats(mergeTiles({ tiles: t('a', 'b') }, t('a', 'c')))).toEqual(['a', 'c'])
  })
  it('fewer than two or more than eight is no answer, never a window dropped', () => {
    expect(mergeTiles({ tiles: t('a', 'c') }, t('a', 'b'), ['a', 'b', 'c'])).toBeNull()
    const eight = [...'12345678']
    expect(mergeTiles({ tiles: t(...eight) }, t('1', '2', 'new'), ['1', '2'])).toBeNull()
  })
})
