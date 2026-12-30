import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'

/**
 * Browser pages that sleep (shared/pane-sleep.ts, main/browser.ts): a hidden page unused for the
 * idle time is closed with its renderer process, and opens again where it was (address and
 * back/forward) when the window shows it or an agent reaches for it. COVE_E2E_PANE_IDLE_MS makes
 * the idle time 4 s here.
 */

let app: ElectronApplication
let page: Page
let server: Server
let base: string
let userData: string

test.beforeAll(async () => {
  server = createServer((req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end(`<title>${req.url}</title><h1>${req.url}</h1>`)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  userData = process.env.PANE_SLEEP_DATA ?? mkdtempSync(join(tmpdir(), 'cove-pane-sleep-'))
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userData,
      COVE_E2E_PANE_IDLE_MS: '4000',
      NODE_ENV: 'production'
    }
  })
  app.process().on('exit', (code, sig) => console.log('PANESLEEP app exited', code, sig))
  page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
})

test.afterAll(async () => {
  await app?.close()
  server?.close()
  if (!process.env.PANE_SLEEP_DATA) rmSync(userData, { recursive: true, force: true })
})

const renderers = (): Promise<number> =>
  app.evaluate(({ app: a }) => a.getAppMetrics().filter((p) => p.type === 'Tab').length)
const urlOf = (id: string): Promise<string> =>
  app.evaluate(({ webContents }, id) => {
    // The pane's page is the webContents whose URL the test server gave it (titles carry the path).
    for (const wc of webContents.getAllWebContents())
      if (wc.getTitle().startsWith(`/${id}/`)) return wc.getURL()
    return ''
  }, id)

const loading = (id: string): Promise<boolean> =>
  app.evaluate(({ webContents }, id) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(`/${id}/`))
    return !wc || wc.isLoading()
  }, id)

test('hidden pages sleep, their processes go, and they open again where they were', async () => {
  const ids = ['ws::a', 'ws::b', 'ws::c']
  const before = await renderers()
  for (const id of ids) {
    await page.evaluate((id) => window.cove.browserCreate(id, 'persist:browser'), id)
    const slug = id.split('::')[1]
    await page.evaluate(([id, u]) => window.cove.browserNavigate(id, u), [id, `${base}/${slug}/1`])
    await expect.poll(() => urlOf(slug)).toBe(`${base}/${slug}/1`)
    await page.evaluate(([id, u]) => window.cove.browserNavigate(id, u), [id, `${base}/${slug}/2`])
    await expect.poll(() => urlOf(slug)).toBe(`${base}/${slug}/2`)
    await page.evaluate((id) => window.cove.browserHide(id), id)
  }
  const open = await renderers()
  expect(open).toBeGreaterThanOrEqual(before + ids.length)
  console.log('PANESLEEP renderers', { before, open })

  // Idle 4 s, looked at every 4 s: all three asleep within ~10 s.
  await expect.poll(renderers, { timeout: 20_000 }).toBeLessThanOrEqual(before)
  console.log('PANESLEEP renderers after sleep', await renderers())

  // The window shows one again: it opens on the same page, with its history.
  const woke = await page.evaluate(() => window.cove.browserCreate('ws::b', 'persist:browser'))
  expect(woke).toBe(`${base}/b/2`)
  await expect.poll(() => urlOf('b')).toBe(`${base}/b/2`)
  // Loaded first: on Electron 45 a Back within ~50 ms of waking kills the page, but only under a
  // debugger that pauses every new page (Playwright's own attachment). Without one it is fine.
  await expect.poll(() => loading('b')).toBe(false)
  await page.evaluate(() => window.cove.browserBack('ws::b'))
  await expect.poll(() => urlOf('b')).toBe(`${base}/b/1`)
  expect(await renderers()).toBe(before + 1)

  // An agent's call on a sleeping page (bounds from a mounted pane) wakes it too.
  await page.evaluate(() =>
    window.cove.browserSetBounds('ws::c', { x: 0, y: 0, width: 400, height: 300 })
  )
  await expect.poll(() => urlOf('c')).toBe(`${base}/c/2`)

  // Deleting the chat forgets a sleeping page for good: nothing wakes it.
  await page.evaluate(() => window.cove.browserDestroy('ws::a'))
  await page.evaluate(() =>
    window.cove.browserSetBounds('ws::a', { x: 0, y: 0, width: 400, height: 300 })
  )
  await page.waitForTimeout(1500)
  expect(await urlOf('a')).toBe('')
})
