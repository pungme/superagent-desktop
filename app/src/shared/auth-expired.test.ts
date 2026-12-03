import { describe, expect, it } from 'vitest'
import {
  accountWho,
  authFailureIn,
  authMainNotice,
  isSignInAnswer,
  signInExpiredText
} from './auth-expired'

/** Word for word from the person's screenshot, 2026-12-03 11:49. */
const SCREENSHOT =
  'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs'

describe('authFailureIn', () => {
  it('knows the screenshot’s error', () => {
    expect(authFailureIn(SCREENSHOT)).toBe(SCREENSHOT.slice(0, 160))
  })

  it('knows each part of it on its own', () => {
    expect(authFailureIn('Failed to authenticate.')).not.toBeNull()
    expect(authFailureIn('this login reached its time limit')).not.toBeNull()
    expect(authFailureIn('The session cannot be renewed')).not.toBeNull()
    expect(authFailureIn('Run `claude auth login` to sign in again')).not.toBeNull()
  })

  it('knows expired, 401 and invalid OAuth tokens', () => {
    for (const t of [
      'OAuth token expired. Sign in again.',
      'OAuth token has expired. Please obtain a new token or refresh your existing token.',
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired."}}',
      'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"Invalid bearer token"}}',
      'Invalid OAuth token',
      'invalid_grant: refresh token revoked',
      '401 Unauthorized',
      'Request failed with status code 401',
      'Invalid API key · Please run /login',
      'authentication_error: bad token',
      'Your access token expired',
      'Not logged in · Please run /login'
    ])
      expect(authFailureIn(t), t).not.toBeNull()
  })

  it('reports the line that says it, without colour codes', () => {
    expect(authFailureIn('starting…\n\x1b[31mFailed to authenticate: nope\x1b[0m\nbye')).toBe(
      'Failed to authenticate: nope'
    )
  })

  it('leaves usage limits and ordinary errors alone', () => {
    for (const t of [
      "You've hit your limit · resets 9pm (Europe/Berlin)",
      'Claude AI usage limit reached|1764000000',
      'stream disconnected before completion',
      'The turn failed.',
      'Error: ENOENT: no such file or directory',
      ''
    ])
      expect(authFailureIn(t), t).toBeNull()
  })
})

describe('the words', () => {
  it('names the account by its email', () => {
    expect(accountWho({ name: 'Claude Code', detail: 'campaigns@songpush.com · Max plan' })).toBe(
      'campaigns@songpush.com'
    )
    expect(accountWho({ name: 'admin@x.com · Pro plan', detail: 'Token' })).toBe('admin@x.com')
    expect(accountWho({ name: 'Work', detail: '' })).toBe('Work')
  })

  it('says the card’s sentence', () => {
    expect(signInExpiredText('campaigns@songpush.com')).toBe(
      "campaigns@songpush.com's sign-in expired. Sign in again to continue."
    )
    expect(authMainNotice('#142', 'a@b.c')).toMatch(/^\[Superagent\] #142 stopped/)
  })

  it('tells a sign-in answer from a message', () => {
    expect(isSignInAnswer('Sign in')).toBe(true)
    expect(isSignInAnswer('sign in on the Mac')).toBe(true)
    expect(isSignInAnswer('Sign in again.')).toBe(true)
    expect(isSignInAnswer('sign in to the portal and check the header')).toBe(false)
  })
})
