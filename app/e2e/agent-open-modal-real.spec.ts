import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, mkdtempSync, writeFileSync, chmodSync, copyFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The opened agent's header icon opens it as a modal over the Conductor (the same mounted chat);
 * Esc, ✕ and the backdrop go back, its Full screen button leaves for the full chat.
 * Runs on a COPY of the real stores (COVE_PERF_DATA); AGENT_MODAL_SHOTS=<folder> keeps stills.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.AGENT_MODAL_SHOTS
const A = process.env.AGENT_MODAL_PROJECT ?? 'wepush'
test.skip(!DATA, 'set COVE_PERF_DATA')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test('real data: opening an agent is a modal over the Conductor', async () => {
  test.setTimeout(240_000)
  const fake = mkdtempSync(join(tmpdir(), 'cove-amodal-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-amodal-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (OUT) mkdirSync(OUT, { recursive: true })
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
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    await page.reload()
    const toConductor = (): Promise<void> =>
      app!.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('menu:conductor')
      })
    await page.waitForTimeout(3000)
    if (!(await page.locator('[data-testid=conductor-panel]:visible').count())) await toConductor()
    const panel = page.locator('[data-testid=conductor-panel]:visible')
    await expect(panel).toHaveCount(1, { timeout: 30_000 })
    const insp = page.getByTestId('conductor-inspector').filter({ visible: true })
    const icon = page.getByTestId('conductor-inspector-full').filter({ visible: true })
    const big = page.locator('.workspace-view.dock-big')

    for (const size of [1440, 1100]) {
      await app.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 900),
        size
      )
      await page.waitForTimeout(600)
      for (const dark of [false, true]) {
        await page.evaluate(
          (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
          dark
        )
        const tag = `${size}-${dark ? 'dark' : 'light'}`
        if (!(await insp.count())) await page.locator('[data-testid="conductor-session"] .cr-open').filter({ visible: true }).first().click()
        await expect(insp).toHaveCount(1, { timeout: 10_000 })
        await page.waitForTimeout(800)
        const docked = page.locator('[data-testid=agent-docked-chat]')
        const mounted = await docked.count()
        await icon.click()
        await expect(big).toHaveCount(1, { timeout: 5_000 })
        await expect(page.getByTestId('dock-big-full')).toBeVisible()
        await expect(docked).toHaveCount(mounted) // the same mounted chat, never a second
        await page.waitForTimeout(800)
        // Native page views on screen: none of Main's under the modal (an agent's own page, when it
        // has one, sits inside the modal).
        const views = await app.evaluate(({ BrowserWindow }) => {
          const win = BrowserWindow.getAllWindows()[0]
          const [cw, ch] = win.getContentSize()
          return (win.contentView.children as Electron.WebContentsView[])
            .filter((v) => v.webContents && v.getVisible() && /^https?:/.test(v.webContents.getURL()))
            .map((v) => ({ b: v.getBounds(), cw, ch }))
            .filter((v) => v.b.width > 2 && v.b.x >= 0 && v.b.x + 40 < v.cw && v.b.y + 40 < v.ch)
            .map((v) => v.b)
        })
        console.log('VIEWS', tag, JSON.stringify(views))
        if (OUT) await page.screenshot({ path: join(OUT, `modal-${tag}.png`) })
        // Esc: back to the Conductor, the agent still open.
        await page.keyboard.press('Escape')
        await expect(big).toHaveCount(0, { timeout: 3_000 })
        await expect(insp).toHaveCount(1)
        // The ✕.
        await icon.click()
        await expect(big).toHaveCount(1)
        await page.getByTestId('dock-big-close').click()
        await expect(big).toHaveCount(0)
        // The backdrop.
        await icon.click()
        await expect(big).toHaveCount(1)
        await page.getByTestId('dock-big-backdrop').dispatchEvent('pointerdown')
        await expect(big).toHaveCount(0, { timeout: 3_000 })
        await expect(insp).toHaveCount(1)
        // Full screen: the normal full chat.
        await icon.click()
        await expect(big).toHaveCount(1)
        await page.getByTestId('dock-big-full').click()
        await expect(page.getByTestId('conductor-inspector')).toHaveCount(0, { timeout: 10_000 })
        await expect(big).toHaveCount(0)
        await expect(page.locator('textarea.easy-input:visible')).toHaveCount(1, {
          timeout: 10_000
        })
        if (OUT) await page.screenshot({ path: join(OUT, `full-${tag}.png`) })
        await toConductor()
        await expect(panel).toHaveCount(1, { timeout: 30_000 })
      }
    }
  } finally {
    await app?.close()
  }
})
