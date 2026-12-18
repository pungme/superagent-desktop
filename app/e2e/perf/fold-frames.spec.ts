import { test, expect, _electron as electron } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

/**
 * Frames of the sidebar's room fold while Files opens and closes beside the Conductor, on a copy of a
 * real store, light and dark: FOLD_SHOTS=<dir> COVE_PERF_DATA=<copy> npx playwright test e2e/perf/fold-frames.spec.ts
 * FOLD_SLIDE=1 keeps the old 220 ms slide (drops the snap class) to compare.
 */
const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
if (cmd === 'mcp' || cmd === 'update') process.exit(0)
process.stdin.on('data', () => {})
setInterval(() => {}, 1000)
`

test('sidebar fold frames: Files open and close beside the Conductor', async () => {
  test.skip(
    !process.env.COVE_PERF_DATA || !process.env.FOLD_SHOTS,
    'set COVE_PERF_DATA and FOLD_SHOTS'
  )
  test.setTimeout(10 * 60_000)
  const out = process.env.FOLD_SHOTS!
  mkdirSync(out, { recursive: true })
  const tmp = mkdtempSync(join(tmpdir(), 'cove-fold-'))
  const data = join(tmp, 'data')
  execFileSync('cp', ['-cR', process.env.COVE_PERF_DATA!, data])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const app = await electron.launch({
    args: [
      join(__dirname, '..', '..', 'out', 'main', 'index.js'),
      '--use-mock-keychain',
      '--password-store=basic'
    ],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      COVE_NO_GIT_FETCH: '1',
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.e2e', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => !x.isAlwaysOnTop())!
      w.setSize(1440, 900)
      w.webContents.setBackgroundThrottling(false)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const name = await page.evaluate(async () => {
      const over = await window.cove.conductorOverview()
      const top = [...over].sort((a, b) => b.total - a.total)[0]
      const tree = await window.cove.storeTree()
      return tree.flatMap((g) => g.workspaces).find((x) => x.id === top.workspaceId)!.name
    })
    await page
      .getByTestId('sidebar-conductor-row')
      .filter({ hasText: name })
      .first()
      .locator('.sidebar-conductor-name')
      .click()
    await expect(
      page.locator('[data-testid=conductor-panel] .cd-tree .cr:visible').first()
    ).toBeVisible({ timeout: 60_000 })
    await page.waitForTimeout(8000)
    if (process.env.FOLD_SLIDE)
      await page.evaluate(() => {
        const cl = document.documentElement.classList
        const add = cl.add.bind(cl)
        cl.add = (...t: string[]) => add(...t.filter((x) => x !== 'sidebar-snap'))
      })
    const files = page
      .locator('.workspace-toolbar:visible .toolbar-btn:has(.toolbar-label:text-is("Files"))')
      .first()
    const cdp = await page.context().newCDPSession(page)
    const tag = process.env.FOLD_SLIDE ? 'slide' : 'snap'
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, t) => {
        nativeTheme.themeSource = t
      }, theme)
      await page.evaluate((t) => {
        localStorage.setItem('cove.theme', t)
        document.documentElement.setAttribute('data-theme', t)
      }, theme)
      await page.waitForTimeout(800)
      for (const step of ['open', 'close'] as const) {
        const frames: { t: number; data: string }[] = []
        const on = (f: {
          data: string
          sessionId: number
          metadata: { timestamp?: number }
        }): void => {
          frames.push({ t: (f.metadata.timestamp ?? 0) * 1000, data: f.data })
          void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {})
        }
        cdp.on('Page.screencastFrame', on)
        await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 80, everyNthFrame: 1 })
        await page.waitForTimeout(300)
        const t0 = Date.now()
        await files.click()
        await page.waitForTimeout(900)
        await cdp.send('Page.stopScreencast')
        cdp.off('Page.screencastFrame', on)
        const folded = await page.evaluate(() => document.querySelector('.app')?.className ?? '')
        const dir = join(out, `${tag}-${theme}-${step}`)
        mkdirSync(dir, { recursive: true })
        frames.forEach((f, i) =>
          writeFileSync(
            join(dir, `${String(i).padStart(3, '0')}_${Math.round(f.t - t0)}ms.jpg`),
            Buffer.from(f.data, 'base64')
          )
        )
        console.log('FOLD', tag, theme, step, 'frames', frames.length, 'app class:', folded)
        await page.waitForTimeout(1500)
      }
    }
  } finally {
    await app.close()
  }
})
