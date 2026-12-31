import { describe, expect, it } from 'vitest'
import { bareAddress, bareText } from './bare-address'

describe('an address without the name and password in it', () => {
  it.each([
    ['http://made-up:pw-1@localhost:8080/a?b=1#c', 'http://localhost:8080/a?b=1#c'],
    ['https://token-only@example.test/x', 'https://example.test/x'],
    ['https://made-up:p@ss@example.test/x', 'https://example.test/x'],
    ['HTTPS:\\\\made-up:pw-1@example.test\\x', 'https://example.test/x'],
    ['http://made-up:pw-1@not a host/x', 'http://not a host/x']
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
})
