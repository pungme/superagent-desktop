import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync, rmSync } from 'fs'
import { execFileSync } from 'child_process'
import { createServer } from 'http'
import { tmpdir } from 'os'

/**
 * The browser pane's tab row on real data: 1, 3 and 10 tabs (titles, favicons, an empty
 * "New tab"), light and dark, wide and narrow, inside the big agent modal and in the full chat.
 * TABS_SHOTS=<folder> keeps pictures. Was: (from agent-open-modal-real)
 * The opened agent's header icon opens it as a modal over the Conductor (the same mounted chat);
 * Esc, ✕ and the backdrop go back with the agent still open, its Full screen button leaves for the
 * full chat. An agent with no page gets the chat alone, one with a page gets the page beside it.
 * Runs on a COPY of the real stores (COVE_PERF_DATA, cloned with cp -c); AGENT_MODAL_SHOTS=<folder>
 * keeps pictures (the window's HTML with each native page view drawn in its place, composed by
 * scripts/_compose-layers.py); AGENT_MODAL_PROJECT picks the Conductor (default wepush).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.TABS_SHOTS
const PROJECT = process.env.AGENT_MODAL_PROJECT ?? 'wepush'
test.skip(!DATA, 'set COVE_PERF_DATA')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

const TITLES = [
  'Pull requests · pungme/superagent-desktop',
  'Inbox (3) — campaigns',
  'WePush Portal – Product board',
  'Releases',
  'A very long page title that will certainly not fit inside any one tab at all',
  'Docs',
  'Settings · Billing',
  'Untitled',
  'Dashboard',
  'Search results'
]
const COLORS = [
  '#e5484d',
  '#3d82e8',
  '#12a594',
  '#d8873a',
  '#7c6cf0',
  '#222',
  '#3fa163',
  '#e0568c',
  '#888',
  '#0aa'
]
const pageFor = (
  i: number
): string => `<!doctype html><meta charset=utf-8><title>${TITLES[i]}</title>
<link rel=icon href="/icon${i}.svg">
<body style="margin:0;font:600 28px system-ui;background:linear-gradient(135deg,#e8f1ff,#fff4e0);color:#17304f">
<div style="padding:48px">Tab ${i + 1}: ${TITLES[i]}</div></body>`
const iconFor = (i: number): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="4" fill="${COLORS[i]}"/><text x="8" y="12" font-size="10" text-anchor="middle" fill="#fff" font-family="sans-serif">${String.fromCharCode(65 + i)}</text></svg>`

test('real data: the browser tab row reads as tabs', async () => {
  test.setTimeout(600_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-tabs-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-tabs-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const server = createServer((req, res) => {
    const icon = /^\/icon(\d+)\.svg/.exec(req.url ?? '')
    if (icon) {
      res.writeHead(200, { 'content-type': 'image/svg+xml' })
      return res.end(iconFor(Number(icon[1])))
    }
    const p = /^\/p(\d+)/.exec(req.url ?? '')
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(pageFor(p ? Number(p[1]) : 0))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  let app: ElectronApplication | null = null
  try {
    const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
    copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
    app = await electron.launch({
      args: ['--use-mock-keychain', '--password-store=basic', entry],
      env: {
        ...process.env,
        COVE_E2E_QUIET: '1',
        COVE_USER_DATA: data,
        COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
        NODE_ENV: 'production'
      }
    })
    const a = app
    const page: Page = await a.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    const toConductor = (): Promise<void> =>
      a.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('menu:conductor')
      })
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    const openConductor = async (): Promise<void> => {
      await page.waitForTimeout(2500)
      if (!(await panel.count())) {
        const row = page
          .getByTestId('sidebar-conductor-row')
          .filter({ hasText: PROJECT })
          .first()
          .locator('.sidebar-conductor-name')
        if (await row.count()) await row.click()
        else await toConductor()
      }
      await expect(panel).toHaveCount(1, { timeout: 30_000 })
    }
    await openConductor()
    const insp = page.getByTestId('conductor-inspector').filter({ visible: true })
    const icon = page.getByTestId('conductor-inspector-full').filter({ visible: true })
    const big = page.locator('.workspace-view.dock-big')
    const docked = page.locator('[data-testid=agent-docked-chat]')
    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => {
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        window.cove.setTheme?.(d ? 'dark' : 'light')
      }, dark)
    /** The window's HTML with every visible native page view drawn where it sits. */
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      await page.waitForTimeout(400)
      const parts = await a.evaluate(async ({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const [cw, ch] = win.getContentSize()
        const out: { png: string; x: number; y: number; w: number; h: number }[] = []
        const main = await win.webContents.capturePage()
        out.push({ png: main.toPNG().toString('base64'), x: 0, y: 0, w: cw, h: ch })
        for (const v of win.contentView.children as Electron.WebContentsView[]) {
          const wc = v.webContents
          if (!wc || !v.getVisible() || !/^https?:/.test(wc.getURL())) continue
          const b = v.getBounds()
          if (b.width < 2 || b.x < 0 || b.y < 0 || b.x + 40 > cw || b.y + 40 > ch) continue
          const dbg = wc.debugger
          const mine = !dbg.isAttached()
          try {
            if (mine) dbg.attach('1.3')
            const r = (await dbg.sendCommand('Page.captureScreenshot', {
              format: 'png',
              captureBeyondViewport: false
            })) as { data: string }
            out.push({ png: r.data, x: b.x, y: b.y, w: b.width, h: b.height })
          } catch {
            const img = await wc.capturePage()
            out.push({
              png: img.toPNG().toString('base64'),
              x: b.x,
              y: b.y,
              w: b.width,
              h: b.height
            })
          } finally {
            if (mine && dbg.isAttached()) dbg.detach()
          }
        }
        return out
      })
      const json = join(OUT, `${name}.layers.json`)
      writeFileSync(json, JSON.stringify(parts))
      execFileSync('python3', [
        join(__dirname, '..', 'scripts', '_compose-layers.py'),
        json,
        join(OUT, `${name}.png`)
      ])
      rmSync(json)
    }

    const chatRef = { id: '' }
    const openAgent = async (): Promise<void> => {
      if (await insp.count()) {
        if ((await insp.getAttribute('data-chat')) === chatRef.id) return
        await page.getByTestId('conductor-inspector-back').filter({ visible: true }).click()
        await expect(insp).toHaveCount(0, { timeout: 10_000 })
      }
      await page
        .locator('[data-testid="conductor-session"] .cr-open')
        .filter({ visible: true })
        .nth(1)
        .click()
      await expect(insp).toHaveCount(1, { timeout: 10_000 })
      await page.waitForTimeout(900)
    }
    await openAgent()
    const ws = (await docked.filter({ visible: true }).first().getAttribute('data-link-ws'))!
    const chat = (await insp.getAttribute('data-chat'))!
    chatRef.id = chat
    const paneId = `${ws}::${chat}`

    await page.evaluate(([k, u]) => localStorage.setItem(k, u), [`paneUrl:${paneId}`, `${base}/p0`])
    await icon.click()
    await expect(big).toHaveCount(1, { timeout: 5_000 })
    const strip = big.locator('.cbt-strip')
    const send = (cmd: { op: string; url?: string; index?: number }): Promise<boolean> =>
      a.evaluate(
        ({ BrowserWindow }, c) => {
          BrowserWindow.getAllWindows()[0].webContents.send('browser:tabs-command', c)
          return true
        },
        { basePaneId: paneId, ...cmd }
      )
    let have = 1
    for (const n of [1, 3, 10]) {
      // Grow to n tabs; the newest is an empty "New tab".
      while (have < n) {
        const empty = have === n - 1
        await send({ op: 'open', url: empty ? undefined : `${base}/p${have}` })
        have++
        await page.waitForTimeout(empty ? 300 : 900)
      }
      await expect(strip.locator('.cbt-tab')).toHaveCount(n)
      await page.waitForTimeout(1500)
      await expect(strip.locator('.cbt-tab.on')).toHaveCount(1)
      // The base tab shows whatever this real chat had open; the ones we opened
      // show their page title and favicon.
      if (n > 1) {
        await expect(strip.locator('.cbt-tab').nth(1)).toContainText(TITLES[1], { timeout: 10_000 })
        await expect(strip.locator('.cbt-tab').nth(1).locator('img.cbt-tab-icon')).toBeVisible()
        await expect(strip.locator('.cbt-tab').last()).toContainText('New tab')
      }
      // + sits right after the last tab.
      const last = (await strip.locator('.cbt-tab').last().boundingBox())!
      const plus = (await strip.locator('.cbt-new').boundingBox())!
      console.log(`tabs=${n} lastRight=${last.x + last.width} plus=${plus.x} tabW=${last.width}`)
      expect(plus.x - (last.x + last.width)).toBeLessThan(12)
      // Show a site tab selected for the 3-tab shots.
      if (n === 3) await strip.locator('.cbt-tab').nth(1).click()
      for (const size of [1440, 1000]) {
        await a.evaluate(
          ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900),
          size
        )
        await page.waitForTimeout(700)
        for (const dark of [false, true]) {
          await theme(dark)
          if (n > 1)
            await strip
              .locator('.cbt-tab')
              .nth(n > 3 ? 2 : 0)
              .hover()
          await shoot(`modal-${n}tabs-${size}-${dark ? 'dark' : 'light'}`)
        }
      }
      await a.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
      await theme(false)
      await page.mouse.move(5, 5)
    }
    // The full chat, same 10 tabs.
    await page.getByTestId('dock-big-full').click()
    await page.waitForTimeout(2500)
    console.log('full-chat strips', await page.locator('.cbt-strip:visible').count())
    await shoot('fullchat-10tabs-1440-light')
    await theme(true)
    await shoot('fullchat-10tabs-1440-dark')
    await theme(false)
  } finally {
    await app?.close()
    server.close()
  }
})
