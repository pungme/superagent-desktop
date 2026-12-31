import { describe, expect, it } from 'vitest'
import { bareAddress, bareLog, bareText, loggedAddress, withoutOwnLogin } from './bare-address'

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
})
