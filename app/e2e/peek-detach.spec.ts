import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "sometimes this happens" (2026-12-19, opencrew): the big browser showed the Google sign-in page
 * as a 248px thumbnail in the top-left corner of its pane, the rest white. The mini browser's
 * picture is a CDP Page.captureScreenshot with a clip and a scale, which Chromium draws by
 * emulating the thumbnail on the live page for a moment; a debugger detach in that moment (Stop
 * browsing, the Google sign-in hand-off) left the emulation on for good. capture-guard.ts makes
 * every detach of ours wait for the picture.
 *
 * Through the app's real paths: a pane, `browser:peek` (the mini's picture, as COVE_E2E_PEEK takes
 * it in a quiet run) and `browser:stop-automation` (Stop browsing) sent right behind it at several
 * delays, so one lands in the capture. After each, the page must still be as wide as its pane.
 * PEEK_SHOTS=<dir> saves the page as it is after each try. COVE_APP_OUT=<out dir> runs an older
 * build (the one before the fix fails here).
 */
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const SHOTS = process.env.PEEK_SHOTS

const PAGE = `<!doctype html><html><head><title>Sign in</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f0f4f9;font:16px -apple-system,system-ui}
.card{width:min(1040px,90vw);height:380px;background:#fff;border-radius:28px;padding:36px;box-sizing:border-box}
</style></head><body><div class="card"><h1>Hi there</h1><input type="password" placeholder="Enter your password"></div></body></html>`

function serve(): Promise<{ server: Server; url: string }> {
  return new Promise((done) => {
    const server = createServer((_q, r) => {
      r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      r.end(PAGE)
    })
    server.listen(0, '127.0.0.1', () => {
      const a = server.address()
      done({ server, url: `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}/signin` })
    })
  })
}

test('a mini-browser picture under way never leaves the live page a thumbnail', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-peek-detach-'))
  const { server, url } = await serve()
  if (SHOTS) mkdirSync(SHOTS, { recursive: true })
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PEEK: '1', NODE_ENV: 'production' }
  })
  const PANE = 'peek-e2e::chat'
  const BOUNDS = { x: 20, y: 60, width: 1000, height: 640 }
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1400, 900)
    )
    await page.evaluate(
      async ({ id, url, b }) => {
        await window.cove.browserCreate(id, 'persist:browser')
        window.cove.browserNavigate(id, url)
        window.cove.browserSetBounds(id, b)
      },
      { id: PANE, url, b: BOUNDS }
    )
    /** The page's own layout width and height, read in main. */
    const size = (): Promise<[number, number]> =>
      app.evaluate(async ({ webContents }, u) => {
        const wc = webContents.getAllWebContents().find((w) => w.getURL() === u)
        if (!wc) return [0, 0] as [number, number]
        return (await wc.executeJavaScript('[innerWidth, innerHeight]')) as [number, number]
      }, url)
    await expect.poll(size, { timeout: 15_000 }).toEqual([BOUNDS.width, BOUNDS.height])

    const results: { delay: number; jpeg: boolean; size: [number, number] }[] = []
    for (const delay of [0, 1, 2, 3, 5, 8, 12, 16, 24, 32]) {
      // Attach the debugger with a first picture (a Stop only detaches an attached one).
      await page.evaluate((id) => window.cove.browserPeek(id, 496), PANE)
      const jpeg = await page.evaluate(
        ({ id, d }) => {
          const p = window.cove.browserPeek(id, 496)
          setTimeout(() => window.cove.browserStopAutomation(id), d)
          return p.then((r) => !!r?.jpeg?.length)
        },
        { id: PANE, d: delay }
      )
      // Stop holds tool calls for 2 s; the page settles meanwhile.
      await page.waitForTimeout(2300)
      const s = await size()
      results.push({ delay, jpeg, size: s })
      if (SHOTS) {
        const png = await app.evaluate(async ({ webContents }, u) => {
          const wc = webContents.getAllWebContents().find((w) => w.getURL() === u)
          return wc ? (await wc.capturePage()).toPNG().toString('base64') : ''
        }, url)
        if (png) writeFileSync(join(SHOTS, `after-stop-${delay}ms.png`), Buffer.from(png, 'base64'))
      }
    }
    console.log(JSON.stringify(results))
    // At least some pictures were really under way when Stop came.
    expect(results.some((r) => r.jpeg)).toBe(true)
    for (const r of results)
      expect(r.size, `stop ${r.delay}ms after the picture`).toEqual([BOUNDS.width, BOUNDS.height])
  } finally {
    await app.close()
    server.close()
    rmSync(data, { recursive: true, force: true })
  }
})
