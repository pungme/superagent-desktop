import { describe, it, expect } from 'vitest'
import { enterTarget, interpretOmnibox, topHit } from './omnibox'

describe('interpretOmnibox', () => {
  it('navigates explicit URLs as-is', () => {
    expect(interpretOmnibox('https://example.com')).toEqual({
      kind: 'url',
      target: 'https://example.com'
    })
  })
  it('takes a login typed without http:// for an address, never for a search', () => {
    expect(interpretOmnibox('made-up:pw-1@localhost:80/x')).toEqual({
      kind: 'url',
      target: 'http://made-up:pw-1@localhost:80/x'
    })
    expect(interpretOmnibox('made-up:pw-1@example.test')?.kind).toBe('url')
  })
  it.each([
    'open made-up:pw-1@server now',
    'joe:12345/pw@host',
    'joe:my pw@host',
    'joe: pw@host',
    'joe :pw @host',
    'joe:pw%40host',
    'joe:pw@',
    'CORP/joe:pw@host',
    '//joe:pw@host',
    'http//joe:pw@host',
    'http ://joe:pw@host',
    '://joe:pw@host',
    // Not logins, but not to be told from one: a click searches for them, as they were typed.
    'npm:react@18',
    'npm:react@18.2.0',
    'docker nginx:1.25@sha256:abc',
    'error: cannot import @scope/name'
  ])('does not search by itself for what may be a login: %s', (typed) => {
    const to = interpretOmnibox(typed)!
    expect(to.kind).toBe('held')
    expect(new URL(to.target).searchParams.get('q')).toBe(typed)
    expect(enterTarget(typed, { forValue: '', targets: [], index: -1 })).toBeNull()
  })
  it.each(['mailto:a@b.test', 'https://medium.test/@me what is this'])('opens %s as before', (typed) => {
    expect(interpretOmnibox(typed)!.kind).toBe('url')
  })
  it.each([
    'mail a@b.test',
    '@joe on github',
    'site:x.com @bob',
    '10:30 @ cafe',
    'error: file not found',
    'vite localhost:5173/@fs/x',
    'bob@b.test: who is this'
  ])('searches for %s', (typed) => {
    const to = interpretOmnibox(typed)!
    expect([to.kind, new URL(to.target).searchParams.get('q')]).toEqual(['search', typed])
  })
  it('adds https to bare domains', () => {
    expect(interpretOmnibox('producthunt.com')).toEqual({
      kind: 'url',
      target: 'https://producthunt.com'
    })
    expect(interpretOmnibox('google.com/search?q=x')?.kind).toBe('url')
  })
  it('uses http for localhost with a port', () => {
    expect(interpretOmnibox('localhost:3000')).toEqual({
      kind: 'url',
      target: 'http://localhost:3000'
    })
  })
  it('searches free text', () => {
    const r = interpretOmnibox('pung worathiti')
    expect(r?.kind).toBe('search')
    expect(r?.target).toContain('google.com/search?q=pung%20worathiti')
  })
  it('searches a single word with no dot', () => {
    expect(interpretOmnibox('hello')?.kind).toBe('search')
  })
  it('returns null for empty input', () => {
    expect(interpretOmnibox('   ')).toBeNull()
  })
})

describe('topHit', () => {
  const history = [
    { url: 'https://appstoreconnect.apple.com/apps/123/distribution', title: 'App Store Connect' },
    { url: 'https://www.github.com/pungme/superagent-desktop', title: 'pungme/superagent-desktop' },
    { url: 'http://localhost:5173/', title: 'Vite app' }
  ]
  it('completes the address when what is typed starts it', () => {
    expect(topHit('apps', history)).toEqual({
      host: 'appstoreconnect.apple.com',
      target: 'https://appstoreconnect.apple.com',
      title: 'App Store Connect',
      kind: 'inline'
    })
    // www is not typed, and not shown; the site keeps its own address.
    expect(topHit('git', history)).toMatchObject({
      host: 'github.com',
      target: 'https://www.github.com',
      kind: 'inline'
    })
    expect(topHit('local', history)).toMatchObject({
      host: 'localhost:5173',
      target: 'http://localhost:5173'
    })
  })
  it('offers the site when the text is inside the address or starts a word of the title', () => {
    expect(topHit('conn', history)).toMatchObject({
      host: 'appstoreconnect.apple.com',
      kind: 'hit'
    })
    expect(topHit('store', history)).toMatchObject({
      host: 'appstoreconnect.apple.com',
      kind: 'hit'
    })
  })
  it('prefers a start-of-address match over an earlier inside match', () => {
    expect(topHit('pung', [...history, { url: 'https://pung.dev/', title: 'pung' }])).toMatchObject(
      {
        host: 'pung.dev',
        kind: 'inline'
      }
    )
  })
  it('leaves sentences, full addresses, one letter and no match alone', () => {
    expect(topHit('app store', history)).toBeNull()
    expect(topHit('https://app', history)).toBeNull()
    expect(topHit('github.com/pungme', history)).toBeNull()
    expect(topHit('a', history)).toBeNull()
    expect(topHit('zzz', history)).toBeNull()
  })
})

describe('a typed address goes where it says (2026-12-29: stripe.com opened soundstripe.com)', () => {
  const visited = [
    { url: 'https://www.soundstripe.com/', title: 'Soundstripe: royalty free music' },
    { url: 'https://apple.com.cn/', title: 'Apple' },
    { url: 'https://dashboard.stripe.com/', title: 'Dashboard' }
  ]
  it('never swaps a full address for another site', () => {
    for (const typed of ['stripe.com', 'apple.com', 'localhost'])
      expect(topHit(typed, visited)).toBeNull()
    expect(topHit('stripe.com', [{ url: 'https://stripe.community/', title: '' }])).toBeNull()
    expect(topHit('stripe.com', [{ url: 'https://pay.io/', title: 'stripe.com help' }])).toBeNull()
  })
  it('matches the start of a part of the address, never mid-word', () => {
    expect(topHit('stripe', visited)).toMatchObject({ host: 'dashboard.stripe.com', kind: 'hit' })
    expect(topHit('stripe', visited.slice(0, 1))).toBeNull()
  })
  it('still completes an address being typed', () => {
    expect(topHit('soundstripe.co', visited)).toMatchObject({ host: 'soundstripe.com' })
  })
  it('ignores a pick made for an earlier letter', () => {
    const list = { forValue: 'so', targets: ['https://www.soundstripe.com'], index: 0 }
    expect(enterTarget('so', list)).toBe('https://www.soundstripe.com')
    expect(enterTarget('sony.com', list)).toBe('https://sony.com')
    expect(enterTarget('so', { ...list, index: -1 })).toContain('google.com/search?q=so')
  })
})
