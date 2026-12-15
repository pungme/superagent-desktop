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
 * The opened agent's header icon opens it as a modal over the Conductor (the same mounted chat);
 * Esc, ✕ and the backdrop go back with the agent still open, its Full screen button leaves for the
 * full chat. An agent with no page gets the chat alone, one with a page gets the page beside it.
 * Runs on a COPY of the real stores (COVE_PERF_DATA, cloned with cp -c); AGENT_MODAL_SHOTS=<folder>
 * keeps pictures (the window's HTML with each native page view drawn in its place, composed by
 * scripts/_compose-layers.py); AGENT_MODAL_PROJECT picks the Conductor (default wepush).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.AGENT_MODAL_SHOTS
const PROJECT = process.env.AGENT_MODAL_PROJECT ?? 'wepush'
test.skip(!DATA, 'set COVE_PERF_DATA')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

const PAGE = `<!doctype html><meta charset=utf-8><title>Agent test page</title>
<body style="margin:0;font:600 28px system-ui;background:linear-gradient(135deg,#e8f1ff,#fff4e0);color:#17304f">
<div style="padding:48px"><div style="font-size:54px">Agent's page</div>
<p style="font-weight:400;font-size:20px;max-width:640px">A page the agent has open. It shows beside its chat in the modal, and the Conductor stays behind it.</p></div></body>`

test('real data: opening an agent is a modal over the Conductor', async () => {
  test.setTimeout(360_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-amodal-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-amodal-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' })
    res.end(PAGE)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const pageUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  let app: ElectronApplication | null = null
  try {
    const entry = join(__dirname, '..', 'out', 'main', 'quiet-launch.cjs')
    copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
    app = await electron.launch({
      args: [entry],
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
    await page.waitForTimeout(3000)
    const panel = page.locator('[data-testid=conductor-panel]:visible')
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
    const agents = await page
      .locator('[data-testid="conductor-session"]')
      .filter({ visible: true })
      .count()
    console.log('AGENTS in the list', agents)
    expect(agents).toBeGreaterThanOrEqual(17)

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
            out.push({ png: img.toPNG().toString('base64'), x: b.x, y: b.y, w: b.width, h: b.height })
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

    /** Native page views on screen (parked ones sit off the edge and are left out). */
    const pageViews = (): Promise<{ url: string; x: number; y: number; w: number; h: number }[]> =>
      a.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0]
        const [cw, ch] = win.getContentSize()
        return (win.contentView.children as Electron.WebContentsView[])
          .filter((v) => v.webContents && v.getVisible() && /^https?:/.test(v.webContents.getURL()))
          .map((v) => ({ url: v.webContents.getURL(), b: v.getBounds() }))
          .filter((v) => v.b.width > 2 && v.b.x >= 0 && v.b.y >= 0 && v.b.x + 40 < cw && v.b.y + 40 < ch)
          .map((v) => ({ url: v.url, x: v.b.x, y: v.b.y, w: v.b.width, h: v.b.height }))
      })

    // Agent 0 has no page; agent 1 gets one (its saved address, which its pane opens).
    const openAgent = async (n: number): Promise<void> => {
      if (await insp.count()) {
        await page.getByTestId('conductor-inspector-back').filter({ visible: true }).click()
        await expect(insp).toHaveCount(0, { timeout: 10_000 })
      }
      await page
        .locator('[data-testid="conductor-session"] .cr-open')
        .filter({ visible: true })
        .nth(n)
        .click()
      await expect(insp).toHaveCount(1, { timeout: 10_000 })
      await page.waitForTimeout(900)
    }
    await openAgent(1)
    const ws = (await docked.filter({ visible: true }).first().getAttribute('data-link-ws'))!
    const chat1 = (await insp.getAttribute('data-chat'))!
    await page.evaluate(([k, u]) => localStorage.setItem(k, u), [`paneUrl:${ws}::${chat1}`, pageUrl])

    for (const size of [1440, 1100]) {
      await a.evaluate(({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900), size)
      await page.waitForTimeout(700)
      for (const dark of [false, true]) {
        await theme(dark)
        for (const withPage of [false, true]) {
          const tag = `${size}-${dark ? 'dark' : 'light'}-${withPage ? 'page' : 'nopage'}`
          await openAgent(withPage ? 1 : 0)
          const mounted = await docked.count()
          await shoot(`0-conductor-${tag}`)
          await icon.click()
          await expect(big).toHaveCount(1, { timeout: 5_000 })
          await expect(page.getByTestId('dock-big-full')).toBeVisible()
          if (withPage) await expect(big).not.toHaveClass(/chat-only/)
          else await expect(big).toHaveClass(/chat-only/)
          await expect(docked).toHaveCount(mounted) // the same mounted chat, never a second
          if (withPage) {
            await expect
              .poll(async () => (await pageViews()).length, { timeout: 30_000, intervals: [700] })
              .toBe(1)
            await page.waitForTimeout(1500)
            const v = (await pageViews())[0]
            const host = (await big.locator('.browser-host').first().boundingBox())!
            const chatCol = (await big.locator('.split-side-chat').boundingBox())!
            expect(v.url).toBe(pageUrl)
            // Inside the modal's page area, left of the chat.
            expect(v.x).toBeGreaterThanOrEqual(host.x - 2)
            expect(v.x + v.w).toBeLessThanOrEqual(chatCol.x + 2)
            expect(v.y).toBeGreaterThanOrEqual(host.y - 2)
          } else {
            await page.waitForTimeout(900)
            expect((await pageViews()).length).toBe(0)
          }
          await shoot(`1-modal-${tag}`)

          // Esc: back to the Conductor, the agent still open.
          await page.keyboard.press('Escape')
          await expect(big).toHaveCount(0, { timeout: 3_000 })
          await expect(insp).toHaveCount(1)
          await expect(docked).toHaveCount(mounted)
          await shoot(`2-after-esc-${tag}`)
          // The ✕.
          await icon.click()
          await expect(big).toHaveCount(1)
          await page.getByTestId('dock-big-close').click()
          await expect(big).toHaveCount(0)
          await expect(insp).toHaveCount(1)
          await shoot(`3-after-close-${tag}`)
          // The backdrop.
          await icon.click()
          await expect(big).toHaveCount(1)
          await page.getByTestId('dock-big-backdrop').dispatchEvent('pointerdown')
          await expect(big).toHaveCount(0, { timeout: 3_000 })
          await expect(insp).toHaveCount(1)
          await shoot(`4-after-backdrop-${tag}`)
          // Full screen: the normal full chat, the Conductor left.
          await icon.click()
          await expect(big).toHaveCount(1)
          await page.getByTestId('dock-big-full').click()
          await expect(page.getByTestId('conductor-inspector')).toHaveCount(0, { timeout: 10_000 })
          await expect(big).toHaveCount(0)
          await expect(page.locator('textarea.easy-input:visible')).toHaveCount(1, {
            timeout: 10_000
          })
          await page.waitForTimeout(800)
          await shoot(`5-full-chat-${tag}`)
          await toConductor()
          await expect(panel).toHaveCount(1, { timeout: 30_000 })
        }
      }
    }
  } finally {
    await app?.close()
    server.close()
  }
})
