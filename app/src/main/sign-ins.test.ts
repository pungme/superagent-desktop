import { afterAll, describe, it, expect, vi } from 'vitest'
import { cpSync, existsSync, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// The real Brave these tests start runs headless: no window on the user's screen.
process.env.COVE_E2E_QUIET ??= '1'

const dataDir = mkdtempSync(join(tmpdir(), 'sa-sign-ins-'))
vi.mock('electron', () => ({
  app: { getPath: () => dataDir },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('./store', () => ({
  kvGet: () => undefined,
  kvSet: vi.fn(),
  DESKTOP_WORKSPACE_ID: '__desktop_chat__'
}))

import { copySignIns, hostMatches, siteOf } from './sign-ins'
import {
  endSignIn,
  ensureRunning,
  finishSignIn,
  externalPage,
  profileDir,
  signInYourself,
  stopBrowser
} from './external-browser'
import { execSync } from 'child_process'
import { createServer } from 'http'
import type { AddressInfo } from 'net'

afterAll(() => rmSync(dataDir, { recursive: true, force: true }))

const haveBrave = existsSync('/Applications/Brave Browser.app/Contents/MacOS/Brave Browser')

describe('which cookies belong to a picked site', () => {
  it('groups hosts by site', () => {
    expect(siteOf('.shopify.com')).toBe('shopify.com')
    expect(siteOf('admin.shopify.com')).toBe('shopify.com')
    expect(siteOf('accounts.google.com')).toBe('google.com')
    expect(siteOf('www.bbc.co.uk')).toBe('bbc.co.uk')
    expect(siteOf('127.0.0.1')).toBe('127.0.0.1')
  })

  it('takes a site and its subdomains, never a lookalike', () => {
    expect(hostMatches('.shopify.com', ['shopify.com'])).toBe(true)
    expect(hostMatches('admin.shopify.com', ['shopify.com'])).toBe(true)
    expect(hostMatches('notshopify.com', ['shopify.com'])).toBe(false)
    expect(hostMatches('shopify.com.evil.io', ['shopify.com'])).toBe(false)
  })
})

type Cookie = { name: string; value: string; domain: string }

// Against the real browser: cookies it wrote, copied as encrypted rows into
// another profile, must be readable there — that is the whole feature.
describe.skipIf(!haveBrave)('bringing sign-ins over in a real Brave', () => {
  it('copies only the picked sites, readable by the other profile, into a new or used one', async () => {
    const aside = mkdtempSync(join(tmpdir(), 'sa-everyday-'))
    const expires = Math.floor(Date.now() / 1000) + 86_400
    const set = async (cookies: Cookie[]): Promise<void> => {
      const conn = await ensureRunning('brave')
      await conn.send('Storage.setCookies', {
        cookies: cookies.map((c) => ({ ...c, path: '/', expires }))
      })
    }
    const read = async (): Promise<string[]> => {
      const conn = await ensureRunning('brave')
      const { cookies } = await conn.send<{ cookies: Cookie[] }>('Storage.getCookies')
      return cookies.map((c) => `${c.domain}:${c.name}=${c.value}`).sort()
    }
    try {
      // "Everyday" profile: signed in to four sites. A clean quit saves them.
      await set([
        { name: 'sid', value: 'shop', domain: 'admin.shopify.test' },
        { name: 'g', value: 'goog', domain: '.google.test' },
        { name: 'b', value: 'bank', domain: 'bank.test' },
        { name: 'm', value: 'mail', domain: 'mail.test' }
      ])
      expect(await stopBrowser('brave')).toBe(true)
      cpSync(profileDir('brave'), aside, { recursive: true })
      rmSync(profileDir('brave'), { recursive: true, force: true })

      // A fresh agent profile — no cookie database at all yet.
      const first = copySignIns(join(aside, 'Default'), join(profileDir('brave'), 'Default'), [
        'shopify.test'
      ])
      expect(first).toEqual({ copied: 1, sites: ['shopify.test'] })
      expect(await read()).toEqual(['admin.shopify.test:sid=shop'])

      // A used one, with a sign-in of its own that must survive.
      await set([{ name: 'own', value: 'mine', domain: 'own.test' }])
      await stopBrowser('brave')
      copySignIns(join(aside, 'Default'), join(profileDir('brave'), 'Default'), ['google.test'])
      expect(await read()).toEqual([
        '.google.test:g=goog',
        'admin.shopify.test:sid=shop',
        'own.test:own=mine'
      ])
    } finally {
      await stopBrowser('brave')
      rmSync(aside, { recursive: true, force: true })
    }
  }, 90_000)

  it('opens for the user to sign in with no remote control, and the agent waits for it', async () => {
    try {
      await ensureRunning('brave')
      const done = signInYourself('brave', 'about:blank')
      await new Promise((r) => setTimeout(r, 1500))
      // Google checks for remote control at sign-in: this copy must have none.
      const args = execSync(
        `ps -axo args | grep -- '--user-data-dir=${profileDir('brave')}' | grep -v grep || true`
      )
        .toString()
        .split('\n')
        .filter((l) => !l.includes('--type='))
        .join('\n')
      expect(args).toContain(profileDir('brave'))
      expect(args).not.toContain('remote-debugging')
      await expect(ensureRunning('brave')).rejects.toThrow(/signing in/)
      endSignIn('brave')
      await done
      // Quit: the agent takes over again.
      const conn = await ensureRunning('brave')
      expect(conn.closed).toBe(false)
    } finally {
      await stopBrowser('brave')
    }
  }, 60_000)

  it('reopens without remote control by itself when Google refuses the sign-in', async () => {
    const running = async (): Promise<string> =>
      ensureRunning('brave').then(
        () => 'agent',
        (e: Error) => (/signing in/.test(e.message) ? 'user' : e.message)
      )
    try {
      const page = await externalPage('ws1::c1', 'brave')
      // Google's refusal page, faked: no real network for it.
      await page.session.send('Fetch.enable', {
        patterns: [{ urlPattern: 'https://accounts.google.com/*' }]
      })
      page.session.on((method, params) => {
        if (method !== 'Fetch.requestPaused') return
        void page.session
          .send('Fetch.fulfillRequest', {
            requestId: params.requestId,
            responseCode: 200,
            responseHeaders: [{ name: 'content-type', value: 'text/html' }],
            body: Buffer.from('<title>Couldn’t sign you in</title>').toString('base64')
          })
          .catch(() => undefined)
      })
      await page
        .loadURL(
          'https://accounts.google.com/v3/signin/rejected?continue=https%3A%2F%2Fads.google.com%2F'
        )
        .catch(() => undefined)
      await expect.poll(running, { timeout: 15_000 }).toBe('user')
      const args = (): string =>
        execSync(
          `ps -axo args | grep -- '--user-data-dir=${profileDir('brave')}' | grep -v grep || true`
        )
          .toString()
          .split('\n')
          .filter((l) => !l.includes('--type='))
          .join('\n')
      await expect.poll(args, { timeout: 15_000 }).toContain('accounts.google.com/ServiceLogin')
      expect(args()).not.toContain('remote-debugging')
      endSignIn('brave')
      await expect.poll(running, { timeout: 15_000 }).toBe('agent')
    } finally {
      await stopBrowser('brave')
    }
  }, 60_000)

  it('catches the refusal in a tab the agent never opened, arriving without a page load', async () => {
    // Both of the ways it was missed: Google's sign-in moves between pages with
    // history.pushState, and the tab is often one the user opened themselves.
    const running = async (): Promise<string> =>
      ensureRunning('brave').then(
        () => 'agent',
        (e: Error) => (/signing in/.test(e.message) ? 'user' : e.message)
      )
    try {
      const conn = await ensureRunning('brave')
      const { targetId } = await conn.send<{ targetId: string }>('Target.createTarget', {
        url: 'about:blank'
      })
      const { sessionId } = await conn.send<{ sessionId: string }>('Target.attachToTarget', {
        targetId,
        flatten: true
      })
      await conn.send('Page.enable', {}, sessionId)
      await conn.send(
        'Fetch.enable',
        { patterns: [{ urlPattern: 'https://accounts.google.com/*' }] },
        sessionId
      )
      conn.on((method, params, from) => {
        if (method !== 'Fetch.requestPaused' || from !== sessionId) return
        void conn
          .send(
            'Fetch.fulfillRequest',
            {
              requestId: params.requestId,
              responseCode: 200,
              responseHeaders: [{ name: 'content-type', value: 'text/html' }],
              body: Buffer.from('<title>Sign in</title>').toString('base64')
            },
            sessionId
          )
          .catch(() => undefined)
      })
      await conn.send(
        'Page.navigate',
        { url: 'https://accounts.google.com/v3/signin/identifier' },
        sessionId
      )
      await new Promise((r) => setTimeout(r, 1000))
      expect(await running()).toBe('agent')
      await conn
        .send(
          'Runtime.evaluate',
          {
            expression:
              "history.pushState({}, '', '/v3/signin/rejected?continue=https%3A%2F%2Fads.google.com%2F')"
          },
          sessionId
        )
        .catch(() => undefined)
      await expect.poll(running, { timeout: 15_000 }).toBe('user')
      endSignIn('brave')
      await expect.poll(running, { timeout: 15_000 }).toBe('agent')
    } finally {
      endSignIn('brave')
      await stopBrowser('brave')
    }
  }, 60_000)

  it('notices by itself that the user has signed in, and hands the browser back', async () => {
    // A stand-in for Google: visiting it signs you in (sets the session cookie).
    const site = createServer((_req, res) => {
      res.writeHead(200, {
        'Set-Cookie': 'SID=signed-in; Max-Age=86400; Path=/',
        'content-type': 'text/html'
      })
      res.end('<title>Signed in</title>')
    })
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
    try {
      const started = Date.now()
      // No ⌘Q, no endSignIn: it ends on its own once the cookie is in the profile
      // (the browser saves cookies every 30 seconds).
      await signInYourself('brave', url, { cookieHost: '127.0.0.1' })
      expect(Date.now() - started).toBeLessThan(60_000)
      const conn = await ensureRunning('brave')
      const { cookies } = await conn.send<{ cookies: Cookie[] }>('Storage.getCookies')
      expect(cookies.map((c) => `${c.domain}:${c.name}=${c.value}`)).toContain(
        '127.0.0.1:SID=signed-in'
      )
    } finally {
      site.close()
      endSignIn('brave')
      await stopBrowser('brave')
    }
  }, 90_000)

  it('already signed in: closes by itself when the user is back, keeping what they did', async () => {
    // A site the user does something on in the sign-in window (a cookie set a
    // moment before they return), in a profile already signed in to Google — so
    // no new Google sign-in ever shows up to end it.
    let visited: () => void = () => undefined
    const visit = new Promise<void>((r) => (visited = r))
    const site = createServer((_req, res) => {
      visited()
      res.writeHead(200, {
        'Set-Cookie': 'shop=signed-in; Max-Age=86400; Path=/',
        'content-type': 'text/html'
      })
      res.end('<title>Shop admin</title>')
    })
    await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
    const url = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
    try {
      const done = signInYourself('brave', url)
      // The user acts once the page is there. On a loaded Mac the browser can
      // take longer than a fixed pause to get to it, and then there was no
      // cookie to keep (2.1.15's run): wait for the visit itself.
      await visit
      await new Promise((r) => setTimeout(r, 1500))
      // The user sends a message: that's them back.
      const started = Date.now()
      expect(finishSignIn()).toBe(true)
      await done
      // Not straight away (that loses what was just done) and not for ever.
      expect(Date.now() - started).toBeLessThan(40_000)
      const conn = await ensureRunning('brave')
      const { cookies } = await conn.send<{ cookies: Cookie[] }>('Storage.getCookies')
      expect(cookies.map((c) => `${c.name}=${c.value}`)).toContain('shop=signed-in')
      expect(finishSignIn()).toBe(false)
    } finally {
      site.close()
      endSignIn('brave')
      await stopBrowser('brave')
    }
  }, 90_000)

  it('nobody comes back: it hands the browser back on its own', async () => {
    try {
      const started = Date.now()
      await signInYourself('brave', 'about:blank', { idleMs: 1500, saveMs: 1500 })
      expect(Date.now() - started).toBeLessThan(15_000)
      expect((await ensureRunning('brave')).closed).toBe(false)
    } finally {
      endSignIn('brave')
      await stopBrowser('brave')
    }
  }, 60_000)
})
