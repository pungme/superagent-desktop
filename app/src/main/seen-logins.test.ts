import { beforeEach, describe, expect, it } from 'vitest'
import { forgetSeenLogins, rememberLogin, scrubSeenLogins } from './seen-logins'

beforeEach(forgetSeenLogins)

describe('logins met in an address', () => {
  it('leave every answer: in an address, as a pair, alone, encoded', () => {
    expect(rememberLogin('http://made-up:made-up%21pass@a.test/x')).toBe(true)
    expect(scrubSeenLogins('The webpage at http://made-up:made-up%21pass@a.test/x might')).toBe(
      'The webpage at http://a.test/x might'
    )
    const pair = 'made-up:made-up!pass'
    for (const s of [pair, 'made-up!pass', 'made-up%21pass', btoa(pair), btoa('made-up!pass'), [...'made-up!pass'].reverse().join('')])
      expect(scrubSeenLogins(`<${s}>`), s).toBe('<[hidden by Superagent]>')
  })
  it('a short or common password does not eat ordinary words, but never stands as a value', () => {
    rememberLogin('http://root:admin@a.test/')
    const page = 'The admin area for administrators. {"role":"site admin"}'
    expect(scrubSeenLogins(page)).toBe(page)
    expect(scrubSeenLogins('"admin"')).toBe('"[hidden by Superagent]"')
    expect(scrubSeenLogins('admin')).toBe('[hidden by Superagent]')
    expect(scrubSeenLogins('[\\"admin\\",1]')).toBe('[\\"[hidden by Superagent]\\",1]')
    expect(scrubSeenLogins('at http://root:admin@a.test/ and root:admin')).toBe(
      'at http://a.test/ and [hidden by Superagent]'
    )
  })
  it('a pair of single letters leaves text alone', () => {
    rememberLogin('http://a:b@a.test/')
    expect(scrubSeenLogins('data:b, a:b and a:big')).toBe('data:b, a:b and a:big')
    expect(scrubSeenLogins('a:b@a.test')).toBe('[hidden by Superagent]@a.test')
  })
  it('an address without one is nothing to remember', () => {
    expect(rememberLogin('https://a.test/@name')).toBe(false)
    expect(scrubSeenLogins('https://a.test/@name')).toBe('https://a.test/@name')
  })
})
