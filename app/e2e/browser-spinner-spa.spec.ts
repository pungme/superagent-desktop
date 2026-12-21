import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, Server, ServerResponse } from 'http'
import type { AddressInfo } from 'net'

/**
 * "this thing never stop spinning..." (2.1.37-beta.9, WePush Portal): a loaded single-page app
 * that keeps polling, counts unread in its title ("(46) WePush Portal") and routes by hash kept
 * the browser pane's reload button spinning. The earlier fix (browser-spinner.spec.ts) covered a
 * page's first load; this walks what such a page does after it: polls, title and hash changes,
 * a click that downloads or answers 204 (a main-frame navigation that never commits), going
 * back and forward, and the page sleeping while hidden and waking again.
 */

let app: ElectronApplication
let page: Page
let site: Server
let base: string
let userData: string
const open: ServerResponse[] = []
const PANE = 'ws::spa'

const portal = (n: string): string => `<!doctype html><title>WePush Portal</title>
<a id="dl" href="/dl">attachment</a> <a id="nc" href="/nc">nothing</a> <a id="next" href="/portal2">next</a>
<p>${n}</p><img src="/hangimg.png">
<script>
  let n = 40
  setInterval(() => { document.title = '(' + (n++) + ') WePush Portal' }, 300)
  setInterval(() => { location.hash = '#/product/WD-' + (n % 7) }, 700)
  ;(async function poll() { for (;;) { try { await fetch('/poll?' + Date.now()) } catch {} } })()
  fetch('/hang').catch(() => {})
</script>`

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  site = createServer((req, res) => {
    const url = req.url ?? '/'
    if (url.startsWith('/poll')) return void setTimeout(() => res.end('{}'), 400)
    if (url === '/hang' || url === '/hangimg.png') {
      open.push(res)
      res.writeHead(200, { 'Content-Type': url.endsWith('png') ? 'image/png' : 'text/plain' })
      res.write('x')
      return
    }
    if (url === '/dl') {
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="a.bin"'
      })
      return void res.end('data')
    }
    if (url === '/nc') {
      res.writeHead(204)
      return void res.end()
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(portal(url))
  })
  await new Promise<void>((r) => site.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
  userData = mkdtempSync(join(tmpdir(), 'cove-spin-spa-'))
  const env = { ...process.env } as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...env,
      COVE_USER_DATA: userData,
      COVE_E2E_PANE_IDLE_MS: '4000',
      NODE_ENV: 'production'
    }
  })
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // Record every state main sends for the pane, as the toolbar would see it.
  await page.evaluate((id) => {
    const w = window as unknown as { __spin: { loading: boolean; title: string }[] }
    w.__spin = []
    window.cove.onBrowserState(id, (s) => w.__spin.push({ loading: s.loading, title: s.title }))
  }, PANE)
})

test.afterAll(async () => {
  for (const r of open) r.destroy()
  await app?.close()
  site?.close()
  rmSync(userData, { recursive: true, force: true })
})

/** What the toolbar shows now: the last state main sent. */
const spinning = (): Promise<boolean> =>
  page.evaluate(() => {
    const s = (window as unknown as { __spin: { loading: boolean }[] }).__spin
    return s.length ? s[s.length - 1].loading : false
  })
const states = (): Promise<number> =>
  page.evaluate(() => (window as unknown as { __spin: unknown[] }).__spin.length)
/** Run script in the pane's page (found by its address). */
const inPage = (js: string): Promise<unknown> =>
  app.evaluate(
    ({ webContents }, [b, code]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(b))
      if (!wc) return 'no page'
      void wc.executeJavaScript(code).catch(() => {})
      return 'ok'
    },
    [base, js]
  )
/** Open the pane on screen, as the window does. */
const show = async (): Promise<void> => {
  await page.evaluate((id) => window.cove.browserCreate(id, 'persist:browser'), PANE)
  await page.evaluate(
    (id) => window.cove.browserSetBounds(id, { x: 0, y: 0, width: 800, height: 600 }),
    PANE
  )
}
const settled = async (): Promise<void> => {
  await expect.poll(spinning, { timeout: 8000 }).toBe(false)
  // and it stays settled while the page goes on polling and retitling
  const n = await states()
  await page.waitForTimeout(2500)
  expect(await states()).toBeGreaterThan(n) // the page really kept sending titles
  expect(await spinning()).toBe(false)
}

test('a polling, retitling, hash-routing page settles', async () => {
  await show()
  await page.evaluate(([id, u]) => window.cove.browserNavigate(id, u), [PANE, `${base}/portal`])
  await settled()
})

test('a click that downloads settles', async () => {
  await inPage(`document.getElementById('dl').click()`)
  await page.waitForTimeout(500)
  await settled()
})

test('a click that answers 204 settles', async () => {
  await inPage(`document.getElementById('nc').click()`)
  await page.waitForTimeout(500)
  await settled()
})

test('next page, back and forward settle', async () => {
  await inPage(`document.getElementById('next').click()`)
  await settled()
  await page.evaluate((id) => window.cove.browserBack(id), PANE)
  await settled()
  await page.evaluate((id) => window.cove.browserForward(id), PANE)
  await settled()
})

test('reload settles', async () => {
  await page.evaluate((id) => window.cove.browserReload(id), PANE)
  await settled()
})

test('a page that slept while hidden wakes settled', async () => {
  await page.evaluate((id) => window.cove.browserHide(id), PANE)
  await expect.poll(() => inPage('1'), { timeout: 20_000 }).toBe('no page')
  await show()
  await settled()
})
