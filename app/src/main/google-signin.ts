import { EventEmitter } from 'events'
import Database from 'better-sqlite3'
import { copyFileSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

/**
 * Google refuses to sign anyone in on a browser it can tell is being driven
 * ("Couldn't sign you in — This browser or app may not be secure"): phishing
 * kits sit a remote-controlled browser between you and Google. It only looks
 * at sign-in, so the fix is to take the agent's hands off while the user signs
 * in, then give them back — for the built-in pane (browser.ts detaches its
 * debugger) and for the user's real browser (external-browser.ts reopens it
 * without remote control).
 */

/** Google's rejection page. */
export function isGoogleSignInRejected(url: string): boolean {
  try {
    const u = new URL(url)
    return u.hostname === 'accounts.google.com' && /\/signin\/rejected\b/.test(u.pathname)
  } catch {
    return false
  }
}

/** Still inside Google's sign-in (password, 2FA, account chooser). */
export function isGoogleSignIn(url: string): boolean {
  try {
    return new URL(url).hostname === 'accounts.google.com'
  } catch {
    return false
  }
}

/** Where to try again: the sign-in page, going on to wherever it was headed. */
export function signInRetryUrl(rejectedUrl: string): string {
  try {
    const next = new URL(rejectedUrl).searchParams.get('continue')
    if (next && next.startsWith('https://'))
      return `https://accounts.google.com/ServiceLogin?continue=${encodeURIComponent(next)}`
  } catch {
    // fall through
  }
  return 'https://accounts.google.com/'
}

/** The cookies that mean "signed in to Google". */
const SESSION_COOKIES = ['SID', '__Secure-1PSID', '__Secure-3PSID']

/**
 * When a browser profile last got a Google session cookie (Chromium's clock,
 * microseconds since 1601), or 0n if it has none. This is how Superagent tells
 * that the user finished signing in while it has no remote control to look
 * with: the browser saves its cookies to the profile within ~30 seconds.
 * Read through a copy, as the running browser holds the file.
 */
export function sessionCookieTime(
  profile: string,
  host = 'google.com',
  names: readonly string[] = SESSION_COOKIES
): bigint {
  const tmp = mkdtempSync(join(tmpdir(), 'sa-signin-'))
  try {
    copyFileSync(join(profile, 'Cookies'), join(tmp, 'Cookies'))
    const db = new Database(join(tmp, 'Cookies'), { readonly: true })
    try {
      const row = db
        .prepare(
          // Created or refreshed: signing in again while already signed in
          // rewrites them rather than making new ones.
          `SELECT MAX(MAX(creation_utc), MAX(last_update_utc)) AS at FROM cookies
           WHERE name IN (${names.map(() => '?').join(', ')})
             AND (host_key = ? OR host_key = ? OR host_key LIKE ?)`
        )
        .safeIntegers(true)
        .get(...names, host, '.' + host, '%.' + host) as { at: bigint | null }
      return row.at ?? 0n
    } finally {
      db.close()
    }
  } catch {
    // No cookie file yet, or mid-write: nothing to report this time.
    return 0n
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/**
 * Built-in panes whose agent is kept off while the user signs in to Google.
 * 'changed' (paneId, on, refused): refused = Google said no even with the agent
 * off, which the built-in browser can't get past.
 */
const handsOff = new Set<string>()
/** …of which, the ones Google turned away outright (the built-in browser). */
const refusedPanes = new Set<string>()
export const signInBus = new EventEmitter()

export function isHandsOff(paneId: string): boolean {
  return handsOff.has(paneId)
}

/**
 * Google refused this pane twice — once with the agent on it, once with the
 * agent off. The pane presents a Firefox on Google's sign-in pages, which is
 * normally accepted (shared/sign-in-identity.ts), so this is the rare case
 * that still fails: the way through is then the user's own browser.
 */
export function isSignInRefused(paneId: string): boolean {
  return refusedPanes.has(paneId)
}

export function setHandsOff(paneId: string, on: boolean, refused = false): void {
  if (on) handsOff.add(paneId)
  else handsOff.delete(paneId)
  if (on && refused) refusedPanes.add(paneId)
  else refusedPanes.delete(paneId)
  signInBus.emit('changed', paneId, on, refused)
}

export const SIGN_IN_REFUSED_MESSAGE =
  "Google refused to sign in inside Superagent's built-in browser, even with your browser " +
  "tools paused. The way through is the user's own browser: call browser_use('yours') with " +
  "site: 'accounts.google.com'. It switches at once and the chat gets one quiet line; go to the " +
  'page again: they sign in there (browser_ask_user), and you carry on. Do not ask them to switch ' +
  'browsers themselves (Browser, behind the settings button), and do not retry in the built-in browser.'

export const HANDS_OFF_MESSAGE =
  'The user is signing in to Google in the browser and has not finished. Google refuses sign-in ' +
  'while an agent drives it, so your browser tools are paused until they are through. Ask them ' +
  'to finish signing in, then wait for their reply before trying again.'

/**
 * A Cloudflare "verify you are human" page. Seen from the tab's title or the
 * challenge's own URL markers; the English title is what Cloudflare serves
 * whatever the language of the interstitial's text, with the URL as backup.
 */
export function isCloudflareChallenge(url: string, title: string): boolean {
  if (/^just a moment/i.test(title.trim())) return true
  return /[?&]__cf_chl_(rt_tk|f_tk|tk)=|\/cdn-cgi\/challenge-platform\//.test(url)
}

/** The cookie Cloudflare sets once a visitor has passed its check. */
export const CLOUDFLARE_COOKIE = ['cf_clearance'] as const

/**
 * Cloudflare's check as a box INSIDE a site's own page (Turnstile: "Verify you are human" in a
 * sign-in form), by the address of its frame. The site's page has an ordinary title and address, so
 * isCloudflareChallenge never sees it; when it fails, the site shows words of its own ("The security
 * check couldn't be shown").
 */
export function isEmbeddedCheck(frameUrl: string): boolean {
  try {
    const u = new URL(frameUrl)
    // A test's stand-in for the check, on this Mac (no test talks to the real one).
    const standIn = process.env.COVE_E2E_QUIET === '1' ? process.env.COVE_E2E_CHECK_HOST : undefined
    return (
      (u.hostname === 'challenges.cloudflare.com' || (!!standIn && u.host === standIn)) &&
      /\/turnstile\//.test(u.pathname)
    )
  } catch {
    return false
  }
}

/** Whether a page's address says it is a sign-in ("/u/login", "auth.shop.com"). */
export function isSignInAddress(url: string): boolean {
  try {
    const u = new URL(url)
    return /(^|[/._-])(log-?in|sign-?in|sso|auth|authorize)([/._-]|$)/i.test(
      u.hostname + u.pathname
    )
  } catch {
    return false
  }
}

/**
 * What a page with a check in it looks like, read without changing anything: two yes/no answers,
 * never what is typed. `passed` is the answer the check itself leaves in the form.
 */
export const LOOK_AT_CHECK = `({
  password: [...document.querySelectorAll('input[type=password]')].some((e) => e.getClientRects().length > 0),
  passed: [...document.querySelectorAll('[name="cf-turnstile-response"]')].some((e) => !!e.value)
})`

/** A check that has not passed, on a page where the person signs in: theirs to get through. */
export function checkNeedsPerson(
  url: string,
  look: { password: boolean; passed: boolean }
): boolean {
  return !look.passed && (look.password || isSignInAddress(url))
}
