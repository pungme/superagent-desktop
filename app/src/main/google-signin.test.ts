import { describe, it, expect } from 'vitest'
import { isGoogleSignIn, isGoogleSignInRejected, signInRetryUrl } from './google-signin'

const REJECTED =
  'https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fads.google.com%2Fnav%2Fselectaccount&flowName=GlifWebSignIn'

describe("Google's sign-in refusal", () => {
  it('is recognised by its address, and nothing else is', () => {
    expect(isGoogleSignInRejected(REJECTED)).toBe(true)
    expect(isGoogleSignInRejected('https://accounts.google.com/signin/rejected')).toBe(true)
    expect(isGoogleSignInRejected('https://accounts.google.com/v3/signin/identifier')).toBe(false)
    expect(isGoogleSignInRejected('https://evil.test/v3/signin/rejected')).toBe(false)
    expect(isGoogleSignInRejected('not a url')).toBe(false)
  })

  it('retries the sign-in, going on to where it was headed', () => {
    expect(signInRetryUrl(REJECTED)).toBe(
      'https://accounts.google.com/ServiceLogin?continue=' +
        encodeURIComponent('https://ads.google.com/nav/selectaccount')
    )
    // Never on to a non-https address.
    expect(
      signInRetryUrl('https://accounts.google.com/v3/signin/rejected?continue=javascript:alert(1)')
    ).toBe('https://accounts.google.com/')
  })

  it('counts every page on accounts.google.com as still signing in', () => {
    expect(isGoogleSignIn('https://accounts.google.com/v3/signin/challenge/pwd')).toBe(true)
    expect(isGoogleSignIn('https://ads.google.com/aw/overview')).toBe(false)
  })
})

import { isCloudflareChallenge } from './google-signin'
describe('isCloudflareChallenge', () => {
  it('spots the interstitial by title or URL marker', () => {
    expect(isCloudflareChallenge('https://x.test/', 'Just a moment...')).toBe(true)
    expect(isCloudflareChallenge('https://x.test/?__cf_chl_rt_tk=abc', '')).toBe(true)
    expect(isCloudflareChallenge('https://x.test/', 'Home')).toBe(false)
  })
})

import { checkNeedsPerson, isEmbeddedCheck, isSignInAddress } from './google-signin'
describe("a check inside a site's own sign-in form", () => {
  it('is known by its frame', () => {
    const frame =
      'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/g/turnstile/f/av0/rch/x/0x4/light/fbE/new/normal'
    expect(isEmbeddedCheck(frame)).toBe(true)
    expect(isEmbeddedCheck('https://challenges.cloudflare.com/cdn-cgi/other')).toBe(false)
    expect(isEmbeddedCheck('https://challenges.cloudflare.com.evil.test/turnstile/f')).toBe(false)
    expect(isEmbeddedCheck('')).toBe(false)
  })

  it('asks for the person only where they sign in, and only while it has not passed', () => {
    const none = { password: false, passed: false }
    expect(isSignInAddress('https://login.shop.test/u/x')).toBe(true)
    expect(isSignInAddress('https://shop.test/sign-in?next=1')).toBe(true)
    expect(isSignInAddress('https://shop.test/blog/authors')).toBe(false)
    expect(checkNeedsPerson('https://shop.test/u/login', none)).toBe(true)
    expect(checkNeedsPerson('https://shop.test/', { ...none, password: true })).toBe(true)
    // A newsletter or contact form with the same check: nobody is interrupted.
    expect(checkNeedsPerson('https://shop.test/contact', none)).toBe(false)
    expect(checkNeedsPerson('https://shop.test/u/login', { password: true, passed: true })).toBe(
      false
    )
  })
})
