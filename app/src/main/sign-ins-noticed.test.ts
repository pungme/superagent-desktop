import { describe, it, expect } from 'vitest'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { haveBrave, type Cookie } from '../test/sign-ins-brave'
import { endSignIn, ensureRunning, signInYourself, stopBrowser } from './external-browser'

/** The sign-in window that ends by itself once the person signed in. The rest: sign-ins.test.ts. */
describe.skipIf(!haveBrave)('bringing sign-ins over in a real Brave', () => {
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
})
