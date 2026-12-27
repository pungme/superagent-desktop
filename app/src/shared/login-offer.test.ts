import { describe, expect, it } from 'vitest'
import { offerRows, offerSite, placeOffer, type FrameLink } from './login-offer'
import type { LoginMeta } from './logins'

const f = (origin: string, pid = 1, url = origin + '/x'): FrameLink => ({ origin, url, pid })

describe('which site a sign-in form belongs to', () => {
  it('a page of its own: its origin', () => {
    expect(offerSite([f('https://github.com')])).toEqual({
      ok: true,
      origin: 'https://github.com',
      inside: null
    })
  })
  it("Apple's: idmsa.apple.com in appstoreconnect.apple.com, named as the frame's site", () => {
    expect(
      offerSite([f('https://idmsa.apple.com'), f('https://appstoreconnect.apple.com')])
    ).toEqual({
      ok: true,
      origin: 'https://idmsa.apple.com',
      inside: 'appstoreconnect.apple.com'
    })
  })
  const refused: [string, FrameLink[]][] = [
    [
      "a planted frame in Apple's page",
      [f('https://evil.com', 2), f('https://appstoreconnect.apple.com')]
    ],
    [
      "Apple's form framed by another site",
      [f('https://idmsa.apple.com'), f('https://evil.com', 2)]
    ],
    [
      'a lookalike host around it',
      [f('https://idmsa.apple.com'), f('https://apple.com.evil.io', 2)]
    ],
    [
      'two people on github.io (same tail, not one site)',
      [f('https://a.github.io', 1), f('https://b.github.io', 2)]
    ],
    ['two companies on co.uk', [f('https://a.co.uk', 1), f('https://b.co.uk', 2)]],
    ['a shared process alone', [f('https://idmsa.apple.com', 1), f('https://evil.com', 1)]],
    ['an unknown process', [f('https://a.acme.com', 0), f('https://b.acme.com', 0)]],
    [
      'another site in between',
      [
        f('https://idmsa.apple.com'),
        f('https://evil.com', 2),
        f('https://appstoreconnect.apple.com')
      ]
    ],
    ['a sandboxed frame', [f('null', 1, 'https://idmsa.apple.com/x'), f('https://apple.com')]],
    ['srcdoc', [f('https://apple.com', 1, 'about:srcdoc'), f('https://apple.com')]],
    ['http inside https', [f('http://id.acme.com'), f('https://acme.com')]],
    ['plain http', [f('http://acme.com')]],
    ['a file', [f('file://', 1, 'file:///tmp/x.html')]],
    ['numbers for hosts', [f('https://10.0.0.1'), f('https://10.9.0.1')]],
    ['nothing', []]
  ]
  it.each(refused)('refuses %s', (_n, chain) => {
    expect(offerSite(chain).ok).toBe(false)
  })
})

describe('which logins', () => {
  const l = (id: string, origins: string[], lastUsedAt?: number): LoginMeta => ({
    id,
    name: id,
    origins,
    username: `${id}@x`,
    scope: 'global',
    hasTotp: false,
    createdAt: 1,
    updatedAt: 1,
    useCount: 0,
    allowedIn: [],
    lastUsedAt
  })
  it('exactly this origin, last used first, and no secret', () => {
    const all = [
      { ...l('old', ['https://idmsa.apple.com'], 5), password: 'S3cret' },
      l('new', ['https://idmsa.apple.com'], 9),
      l('outer', ['https://appstoreconnect.apple.com']),
      l('parent', ['https://apple.com'])
    ]
    const rows = offerRows(all, 'https://idmsa.apple.com')
    expect(rows.map((r) => r.id)).toEqual(['new', 'old'])
    expect(JSON.stringify(rows)).not.toContain('S3cret')
  })
})

describe('where it goes', () => {
  const view = { width: 1000, height: 700 }
  it('key beside the field, inside it when there is no room', () => {
    expect(placeOffer({ x: 300, y: 100, width: 300, height: 40 }, view, 'key')!.x).toBe(606)
    expect(
      placeOffer({ x: 10, y: 100, width: 380, height: 40 }, { width: 400, height: 700 }, 'key')!.x
    ).toBe(356)
  })
  it('list under the field, above when there is no room below, always inside the page', () => {
    expect(placeOffer({ x: 300, y: 100, width: 300, height: 40 }, view, 'list', 200)!.y).toBe(144)
    expect(placeOffer({ x: 300, y: 600, width: 300, height: 40 }, view, 'list', 200)!.y).toBe(396)
    const b = placeOffer({ x: 950, y: 600, width: 300, height: 40 }, view, 'list', 200)!
    expect(b.x + b.width).toBeLessThanOrEqual(1000)
  })
  it('nothing for a field scrolled away or a page drawn tiny', () => {
    expect(placeOffer({ x: 300, y: -60, width: 300, height: 40 }, view, 'key')).toBeNull()
    expect(
      placeOffer({ x: 10, y: 10, width: 100, height: 20 }, { width: 200, height: 120 }, 'key')
    ).toBeNull()
  })
})
