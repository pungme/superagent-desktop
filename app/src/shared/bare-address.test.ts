import { describe, expect, it } from 'vitest'
import {
  bareAddress,
  bareLog,
  bareSearch,
  bareSearched,
  bareText,
  loggedAddress,
  typedLogin,
  withoutOwnLogin
} from './bare-address'

describe('an address without the name and password in it', () => {
  it.each([
    ['http://made-up:pw-1@localhost:8080/a?b=1#c', 'http://localhost:8080/a?b=1#c'],
    ['https://token-only@example.test/x', 'https://example.test/x'],
    ['https://made-up:p@ss@example.test/x', 'https://example.test/x'],
    ['HTTPS:\\\\made-up:pw-1@example.test\\x', 'https://example.test/x'],
    ['http://made-up:pw-1@not a host/x', 'http://not a host/x'],
    ['http://made-up:pw#1@example.test/', 'http://example.test/'],
    ['http://made-up:pw/1?@@example.test/', 'http://example.test/']
  ])('%s', (from, to) => expect(bareAddress(from)).toBe(to))

  it.each([
    '',
    'about:blank',
    'https://example.test',
    'https://example.test/@name?mail=a@b.test#x@y',
    'https://example.test/?next=http://a:b@c.test/',
    'http://a.test:99999/@me/x@y',
    'http://not a host/@me',
    'file:///Users/x/a@b.pdf',
    'mailto:a@b.test'
  ])('leaves %s exactly as it is', (url) => expect(bareAddress(url)).toBe(url))

  it('cleans every address inside a line of text', () => {
    expect(bareText("loading 'http://u:pw-1@a.test/x' then https://u:p@w@b.test, me@c.test")).toBe(
      "loading 'http://a.test/x' then https://b.test, me@c.test"
    )
    expect(bareText('https://a.test/@name')).toBe('https://a.test/@name')
  })

  it('leaves the user name of other kinds of address in a title', () => {
    expect(bareText('git clone ssh://git@code.test/a/b')).toBe('git clone ssh://git@code.test/a/b')
  })

  it('logs no address that does not parse', () => {
    expect(loggedAddress('http://made-up:pw#1@example.test/', 80)).toBe('(not an address)')
    expect(loggedAddress('http://made-up:pw-1@example.test/long', 20)).toBe('http://example.test/')
  })

  it('cleans lines an older version logged, and only the logins in them', () => {
    expect(
      bareLog(
        [
          't navigate p http://u:pw-1@a.test/x',
          't navigate-dropped p NO-PANE http://u:ab#pw-1@a.test/',
          't load-start p http://long-name:pw-',
          't load-start p http://localhost:5173',
          't load-start p http://localhost:5173/@fs/x',
          't load-start p http://[::1]:80/',
          't did-fail-load p -102 ERR https://a.test/@name'
        ].join('\n')
      )
    ).toBe(
      [
        't navigate p http://a.test/x',
        't navigate-dropped p NO-PANE http://a.test/',
        't load-start p http://…',
        't load-start p http://localhost:5173',
        't load-start p http://localhost:5173/@fs/x',
        't load-start p http://[::1]:80/',
        't did-fail-load p -102 ERR https://a.test/@name'
      ].join('\n')
    )
  })

  it("takes only the page's own login out of what a script read", () => {
    const page = 'http://u:pw-1@a.test/x'
    const read = '["http://u:pw-1@a.test/x","http://other:key@b.test/"]'
    expect(withoutOwnLogin(read, page)).toBe('["http://a.test/x","http://other:key@b.test/"]')
    expect(withoutOwnLogin(read, 'http://a.test/x')).toBe(read)
  })

  it.each([
    ['made-up:pw-1@localhost:80/x', 'http://made-up:pw-1@localhost:80/x'],
    ['made-up:pw-1@127.0.0.1', 'http://made-up:pw-1@127.0.0.1'],
    ['made-up:pw-1@server/x', 'http://made-up:pw-1@server/x'],
    // Which site is meant is not certain with a / ? # before the last @; written %2F it is.
    ['made-up:pw-1@example.test/@me', null],
    ['made-up:p#w/1@example.test/x', null],
    ['made-up:12#4@example.test', null],
    ['made-up:p\\w@example.test', null],
    ['made-up:q#pw@a.test/x@b.test', null],
    ['made-up:p%23w%2F1@example.test/x', 'https://made-up:p%23w%2F1@example.test/x'],
    ['made-up:p@w@example.test', 'https://made-up:p@w@example.test'],
    ['https:made-up:pw-1@example.test', null],
    ['mailto:a@b.test', null],
    ['localhost:5173/@fs/x', null],
    ['me@example.test', null],
    ['site:example.test @me', null],
    ['what is 10:30 @ home', null]
  ])('typed without http://: %s', (typed, to) => {
    expect(typedLogin(typed)).toBe(to)
  })

  it('no search has a login in it', () => {
    expect(bareSearch('made-up:pw-1@server')).toBe('server')
    expect(bareSearch('open made-up:pw-1@server please')).toBe('open server please')
    expect(bareSearch('open http://made-up:pw-1@server')).toBe('open http://server')
    for (const s of ['joe:12345/pw-1@host', 'joe:pw-1%40host', 'CORP/joe:pw-1@host', 'http//joe:pw-1@host'])
      expect(bareSearch(s)).toBe('host')
    expect(bareSearch('joe:pw-1@')).toBe('')
    for (const s of ['site:example.test @me', 'mail a@b.test', 'time 10:30 @ home', 'vite localhost:5173/@fs/x'])
      expect(bareSearch(s)).toBe(s)
  })

  it('takes a login out of a search that was saved, and leaves other searches as they are', () => {
    const q = encodeURIComponent('made-up:pw-1@localhost:80/x')
    const search = `https://www.google.com/search?q=${q}&sei=1`
    expect(bareSearched(search)).toBe('https://www.google.com/search?q=localhost%3A80%2Fx&sei=1')
    expect(bareSearched(`https://www.google.com/sorry/index?continue=${encodeURIComponent(search)}&q=1`)).not.toMatch(
      /pw-1/
    )
    for (const s of [
      'https://www.google.com/search?q=who+is+%40me',
      'https://www.google.com/search?q=https%3A%2F%2Fmedium.test%2F%40me',
      `https://other.test/search?q=${q}`
    ])
      expect(bareSearched(s)).toBe(s)
    expect(bareLog(`t navigate p ${search}\nt x p https://www.google.com/search?q=made-up%3Apw`)).toBe(
      't navigate p https://www.google.com/search?q=…&sei=1\nt x p https://www.google.com/search?q=…'
    )
    expect(bareLog('t x p https://www.google.com/search?q=error%3A+no+space')).toContain('error%3A+no+space')
  })
})
