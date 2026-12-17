import { describe, expect, it } from 'vitest'
import { friendlyFailure, NO_INTERNET_NOTE, SIGN_IN_TROUBLE_NOTE } from './network-failure'
import { authFailureIn } from './auth-expired'

const RAW =
  'Invalid auth token · Fix external auth token · Invalid Authorization header value from CLAUDE_CODE_OAUTH_TOKEN: it contains a replacement character (U+FFFD) at character 6 (107 characters).'

describe('friendlyFailure', () => {
  it('hides the raw token/header error', () => {
    const f = friendlyFailure(RAW)
    expect(f).toBe(SIGN_IN_TROUBLE_NOTE)
    expect(f).not.toMatch(/header|FFFD|OAUTH/i)
  })
  it('says no internet', () => {
    expect(friendlyFailure("API Error: Can't reach the API server (ENOTFOUND)")).toBe(NO_INTERNET_NOTE)
  })
  it('leaves other text alone', () => {
    expect(friendlyFailure('Org access denied')).toBeNull()
  })
  it('the auth detector recognises the raw line so recovery runs', () => {
    expect(authFailureIn(RAW)).not.toBeNull()
  })
})
