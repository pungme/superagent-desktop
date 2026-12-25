import { describe, it, expect } from 'vitest'
import { createServer } from 'http'
import type { AddressInfo } from 'net'
import { haveBrave, type Cookie } from '../test/sign-ins-brave'
import { endSignIn, ensureRunning, finishSignIn, signInYourself, stopBrowser } from './external-browser'

/** The sign-in window when the person comes back to the chat. The rest: sign-ins.test.ts. */
describe.skipIf(!haveBrave)('bringing sign-ins over in a real Brave', () => {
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
})
