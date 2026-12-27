import { test, expect, _electron as electron } from '@playwright/test'
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * Conductor → Conductor with the browser open: the page of the one you leave is out of the window by
 * the time the next one is painted, also while main is busy reading Conductors (each read is held
 * 400 ms here). It used to be taken down by a message behind those reads and stood over the next
 * Conductor meanwhile ("it show as ghost for a second before disappeared").
 */
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
const HOLD = 400

test('the page of the Conductor you leave never stands over the next one', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-gh-data-'))
  const fake = mkdtempSync(join(tmpdir(), 'cove-gh-fake-'))
  const dirs = ['one', 'two', 'three'].map((n) => mkdtempSync(join(tmpdir(), `cove-gh-${n}-`)))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const loads: string[] = []
  const server = createServer((req, res) => {
    if (req.url !== '/favicon.ico') loads.push(req.url!)
    res.setHeader('content-type', 'text/html')
    res.end(`<title>${req.url}</title><h1>${req.url}</h1>`)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const app = await electron.launch({
    args: [
      join(__dirname, '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_PROJECT: dirs[0],
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      HOME: mkdtempSync(join(tmpdir(), 'cove-gh-home-')),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1440, 900)
      w.webContents.setBackgroundThrottling(false)
      // When each page goes into and out of the window: the DOM cannot say.
      const log: { t: number; op: string; url: string }[] = []
      ;(globalThis as unknown as { __views: unknown }).__views = log
      const cv = w.contentView
      const now = (): number => performance.timeOrigin + performance.now()
      const url = (v: Electron.View): string =>
        (v as Electron.WebContentsView).webContents?.getURL() ?? ''
      const add = cv.addChildView.bind(cv)
      const rem = cv.removeChildView.bind(cv)
      cv.addChildView = (v, i) => {
        add(v, i)
        log.push({ t: now(), op: 'add', url: url(v) })
      }
      cv.removeChildView = (v) => {
        rem(v)
        log.push({ t: now(), op: 'remove', url: url(v) })
      }
    })
    // Three Conductors: the first two with a page open, the third without.
    const made = await page.evaluate(
      async ({ dirs, base }) => {
        localStorage.setItem('cove.onboarded', '1')
        localStorage.setItem('cove.connectionsOffered', '1')
        const tree = await window.cove.storeTree()
        const first = tree.flatMap((g) => g.workspaces)[0]
        const out: string[] = []
        for (let i = 0; i < dirs.length; i++) {
          const ws =
            i === 0
              ? first.id
              : (await window.cove.createWorkspace(tree[0].id, `p${i}`, dirs[i])).workspaceId
          const st = (await window.cove.conductorEnable(ws, [await window.cove.chatCreate(ws)]))!
          localStorage.setItem(`paneOpen:${st.chatId}`, i < 2 ? '1' : '0')
          if (i < 2) localStorage.setItem(`paneUrl:${ws}::${st.chatId}`, `${base}/page-${i}`)
          out.push(ws)
        }
        return out
      },
      { dirs, base }
    )
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })
    await expect(page.getByTestId('sidebar-conductor-row')).toHaveCount(3, { timeout: 30_000 })

    /** Click a Conductor; resolves with when its view was drawn. */
    const go = async (i: number): Promise<number> => {
      const ws = made[i]
      await page.evaluate((id) => {
        ;(window as unknown as { __shown: Promise<number> }).__shown = new Promise((resolve) => {
          const tick = (): void => {
            const h = document.querySelector<HTMLElement>(`.workspace-host[data-ws="${id}"]`)
            if (h && h.style.display !== 'none')
              setTimeout(() => resolve(performance.timeOrigin + performance.now()), 0)
            else requestAnimationFrame(tick)
          }
          requestAnimationFrame(tick)
        })
      }, ws)
      await page
        .locator(`[data-testid=sidebar-conductor-row][data-ws="${ws}"] .sidebar-conductor-name`)
        .click()
      return page.evaluate(() => (window as unknown as { __shown: Promise<number> }).__shown)
    }
    const inWindow = (): Promise<string[]> =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]
          .contentView.children.map(
            (v) => (v as Electron.WebContentsView).webContents?.getURL() ?? ''
          )
          .filter((u) => u.includes('/page-'))
      )
    for (const i of [2, 0, 1, 0]) {
      await go(i)
      await expect.poll(inWindow).toEqual(i < 2 ? [`${base}/page-${i}`] : [])
    }
    await page.waitForTimeout(1000)
    const loadsBefore = loads.length
    await app.evaluate(({ ipcMain }, hold) => {
      const m = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> }
      )._invokeHandlers
      const real = m.get('conductor:get')!
      m.set('conductor:get', (...a) => {
        const until = Date.now() + hold
        while (Date.now() < until);
        return real(...a)
      })
    }, HOLD)

    // Page → page, page → none.
    for (const [from, to] of [
      [0, 1],
      [1, 2]
    ]) {
      const painted = await go(to)
      await page.waitForTimeout(HOLD * 3)
      const log = await app.evaluate(
        () =>
          (globalThis as unknown as { __views: { t: number; op: string; url: string }[] }).__views
      )
      const left = log.filter((e) => e.op === 'remove' && e.url === `${base}/page-${from}`).pop()!
      expect(
        left.t - painted,
        `page-${from} left the window after the next Conductor was drawn (ms)`
      ).toBeLessThan(50)
      await expect.poll(inWindow).toEqual(to < 2 ? [`${base}/page-${to}`] : [])
    }
    // Clicking through them fast ends on the last one's page only, and nothing was loaded again.
    for (const i of [0, 1, 2, 1, 0, 2, 0]) await go(i)
    await page.waitForTimeout(HOLD * 3)
    await expect.poll(inWindow).toEqual([`${base}/page-0`])
    expect(loads.length, 'pages loaded again by switching').toBe(loadsBefore)
  } finally {
    await app.close()
    server.close()
  }
})
