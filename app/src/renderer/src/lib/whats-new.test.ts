import { describe, expect, it } from 'vitest'
import {
  WHATS_NEW,
  WHATS_NEW_SEEN_KEY,
  isBetaVersion,
  markAllSeen,
  markSeen,
  placeCard,
  readSeen,
  unseenEntries,
  type WhatsNewEntry
} from './whats-new'

const mem = (): Storage & { data: Record<string, string> } => {
  const data: Record<string, string> = {}
  return {
    data,
    getItem: (k: string) => (k in data ? data[k] : null),
    setItem: (k: string, v: string) => {
      data[k] = v
    }
  } as unknown as Storage & { data: Record<string, string> }
}

const e = (id: string, betaOnly = false): WhatsNewEntry => ({
  id,
  kicker: id,
  title: id,
  text: id,
  scene: 'dot',
  betaOnly
})

describe('whats-new', () => {
  it('has unique ids and the Dot first', () => {
    const ids = WHATS_NEW.map((x) => x.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(WHATS_NEW[0].scene).toBe('dot')
  })

  it('no beta-only entry leaks into the stable list today', () => {
    expect(unseenEntries(WHATS_NEW, [], false).every((x) => !x.betaOnly)).toBe(true)
  })

  it('shows each entry until it is seen, newest first', () => {
    const list = [e('b'), e('a')]
    expect(unseenEntries(list, [], false).map((x) => x.id)).toEqual(['b', 'a'])
    expect(unseenEntries(list, ['b'], false).map((x) => x.id)).toEqual(['a'])
    expect(unseenEntries(list, ['a', 'b'], false)).toEqual([])
  })

  it('beta-only entries only on a beta build', () => {
    const list = [e('sky', true), e('dot')]
    expect(unseenEntries(list, [], false).map((x) => x.id)).toEqual(['dot'])
    expect(unseenEntries(list, [], true).map((x) => x.id)).toEqual(['sky', 'dot'])
    expect(isBetaVersion('2.1.7-beta.2')).toBe(true)
    expect(isBetaVersion('2.1.7')).toBe(false)
    expect(isBetaVersion(null)).toBe(false)
  })

  it('remembers what was seen and survives bad storage', () => {
    const s = mem()
    markSeen(['x'], s)
    markSeen(['y', 'x'], s)
    expect(readSeen(s.getItem(WHATS_NEW_SEEN_KEY))).toEqual(['x', 'y'])
    expect(readSeen('not json')).toEqual([])
    expect(readSeen('{"a":1}')).toEqual([])
  })

  it('a first setup marks everything as seen', () => {
    const s = mem()
    markAllSeen(s)
    expect(unseenEntries(WHATS_NEW, readSeen(s.getItem(WHATS_NEW_SEEN_KEY)), true)).toEqual([])
  })
})

describe('placeCard', () => {
  it('fits a narrow sidebar and rises over a message box it would cover', () => {
    // The person's sidebar dragged to 196px, the message box starting right of it.
    expect(placeCard(196, [{ left: 236, top: 821, right: 997 }], 900)).toEqual({
      width: 200,
      bottom: 12
    })
    expect(placeCard(400, [], 900).width).toBe(292)
    // Sidebar folded away: the box runs under the card, so it sits above the box.
    expect(placeCard(0, [{ left: 40, top: 821, right: 1400 }], 900)).toEqual({
      width: 200,
      bottom: 91
    })
  })
})
