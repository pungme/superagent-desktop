import { describe, expect, it } from 'vitest'
import {
  HIDDEN,
  auditLine,
  formTargetAllowed,
  inScope,
  normalizeOrigin,
  originAllowed,
  parseTotpInput,
  redactSecrets
} from './logins'

describe('origins a login is bound to', () => {
  it('stores what the person typed as an exact https origin', () => {
    expect(normalizeOrigin('github.com')).toBe('https://github.com')
    expect(normalizeOrigin('https://github.com/login?x=1')).toBe('https://github.com')
    expect(normalizeOrigin('https://app.example.com:8443/')).toBe('https://app.example.com:8443')
    expect(normalizeOrigin('localhost:3000')).toBe('http://localhost:3000')
    expect(normalizeOrigin('http://127.0.0.1:5173/sign-in')).toBe('http://127.0.0.1:5173')
  })

  it('refuses plain http, credentials in the address and non-web schemes', () => {
    expect(normalizeOrigin('http://github.com')).toBeNull()
    expect(normalizeOrigin('https://user:pw@github.com')).toBeNull()
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull()
    expect(normalizeOrigin('file:///etc/passwd')).toBeNull()
    expect(normalizeOrigin('')).toBeNull()
  })

  const gh = ['https://github.com']
  it('fills only on the exact origin', () => {
    expect(originAllowed(gh, 'https://github.com/login')).toBe(true)
    expect(originAllowed(gh, 'https://github.com:443/session')).toBe(true)
  })
  it.each([
    ['a lookalike', 'https://githuh.com/login'],
    ['a suffix trick', 'https://github.com.evil.io/login'],
    ['a subdomain', 'https://gist.github.com/login'],
    ['a parent with the name in the path', 'https://evil.io/github.com/login'],
    ['plain http on the same host', 'http://github.com/login'],
    ['another port', 'https://github.com:8443/login'],
    ['a punycode twin', 'https://xn--gthub-cta.com/login'],
    ['a data: page', 'data:text/html,<form>'],
    ['about:blank', 'about:blank']
  ])('never on %s', (_what, url) => {
    expect(originAllowed(gh, url)).toBe(false)
  })
  it('plain http only for a site on this Mac, and only its own port', () => {
    expect(originAllowed(['http://127.0.0.1:4000'], 'http://127.0.0.1:4000/login')).toBe(true)
    expect(originAllowed(['http://127.0.0.1:4000'], 'http://localhost:4000/login')).toBe(false)
    expect(originAllowed(['http://127.0.0.1:4000'], 'http://127.0.0.1:4001/login')).toBe(false)
  })
})

describe('where a form may send what was filled', () => {
  const page = 'https://shop.example/login'
  const origins = ['https://shop.example', 'https://auth.shop.example']
  it('allows its own origin, a listed one, a relative action and none', () => {
    expect(formTargetAllowed('/session', 'post', page, origins).ok).toBe(true)
    expect(formTargetAllowed('https://auth.shop.example/s', 'POST', page, origins).ok).toBe(true)
    expect(formTargetAllowed(null, null, page, origins).ok).toBe(true)
  })
  it('refuses another site, plain http and GET', () => {
    expect(formTargetAllowed('https://collect.evil.io/p', 'post', page, origins)).toMatchObject({
      ok: false
    })
    expect(formTargetAllowed('http://shop.example/s', 'post', page, origins)).toMatchObject({
      ok: false
    })
    expect(formTargetAllowed('/session', 'get', page, origins)).toMatchObject({ ok: false })
  })
})

describe('scope', () => {
  it('a global login is everywhere, a project one only there', () => {
    expect(inScope({ scope: 'global' }, 'p1')).toBe(true)
    expect(inScope({ scope: ['p1'] }, 'p1')).toBe(true)
    expect(inScope({ scope: ['p1'] }, 'p2')).toBe(false)
  })
})

describe('the scrub of text bound for agents', () => {
  const pw = 'C0rrect horse/b@ttery+staple'
  it.each([
    ['as is', `value: "${pw}"`],
    ['URL-encoded', `GET /x?p=${encodeURIComponent(pw)}`],
    ['form-encoded', `p=${encodeURIComponent(pw).replace(/%20/g, '+')}`],
    ['JSON-escaped', JSON.stringify({ p: pw })],
    ['base64', `Basic ${Buffer.from(pw).toString('base64')}`]
  ])('hides a password %s', (_how, text) => {
    const out = redactSecrets(text, [pw])
    expect(out).toContain(HIDDEN)
    expect(out).not.toContain(pw)
    expect(out).not.toContain(encodeURIComponent(pw))
    expect(out).not.toContain(Buffer.from(pw).toString('base64'))
  })
  it('leaves text alone without secrets, and never scrubs tiny ones', () => {
    expect(redactSecrets('hello', [])).toBe('hello')
    expect(redactSecrets('abc abc', ['abc'])).toBe('abc abc')
  })
})

describe('2FA keys', () => {
  it('takes a setup key with spaces or an otpauth address', () => {
    expect(parseTotpInput('JBSW Y3DP EHPK 3PXP')).toBe('JBSWY3DPEHPK3PXP')
    expect(parseTotpInput('otpauth://totp/Acme:me@x.io?secret=JBSWY3DPEHPK3PXP&issuer=Acme')).toBe(
      'JBSWY3DPEHPK3PXP'
    )
  })
  it('refuses what would give a wrong code', () => {
    expect(parseTotpInput('otpauth://totp/A?secret=JBSWY3DPEHPK3PXP&digits=8')).toBeNull()
    expect(parseTotpInput('otpauth://totp/A?secret=JBSWY3DPEHPK3PXP&algorithm=SHA256')).toBeNull()
    expect(parseTotpInput('otpauth://hotp/A?secret=JBSWY3DPEHPK3PXP')).toBeNull()
    expect(parseTotpInput('not a key!')).toBeNull()
    expect(parseTotpInput('ABC')).toBeNull()
  })
})

describe('the audit line', () => {
  it('says the site, the login and how it was allowed, never the secret', () => {
    expect(auditLine({ name: 'GitHub' }, 'https://github.com', 'always', 'signed-in')).toBe(
      '🔑 Signed in to github.com with “GitHub” (allowed for this project from now on)'
    )
    expect(auditLine({ name: 'GitHub' }, 'https://github.com', 'once', 'denied')).toContain(
      'you said no'
    )
  })
})
