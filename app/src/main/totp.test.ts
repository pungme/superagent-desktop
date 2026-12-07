import { describe, expect, it } from 'vitest'
import { totpCode, totpSecondsLeft } from './totp'

// RFC 6238 appendix B, SHA-1: the key is ASCII "12345678901234567890" (base32 below), 8 digits.
const RFC_KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

describe('TOTP codes', () => {
  it.each([
    [59, '94287082'],
    [1111111109, '07081804'],
    [1111111111, '14050471'],
    [1234567890, '89005924'],
    [2000000000, '69279037']
  ])('matches RFC 6238 at %i s', (t, code) => {
    expect(totpCode(RFC_KEY, t * 1000, 30, 8)).toBe(code)
  })
  it('gives six digits by default, the last six of the 8-digit code', () => {
    expect(totpCode(RFC_KEY, 59_000)).toBe('287082')
  })
  it('counts the seconds left in the window', () => {
    expect(totpSecondsLeft(0)).toBe(30)
    expect(totpSecondsLeft(29_000)).toBe(1)
  })
  it('refuses a key that is not base32', () => {
    expect(() => totpCode('not-base32!')).toThrow()
  })
})
