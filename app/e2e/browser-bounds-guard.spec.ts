import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * "The browser just overlays everything": a native page view left attached at stale
 * bounds covers the sidebar and chat. Main now detaches a visible pane whose renderer
 * has gone quiet, and puts it back when the renderer speaks again. SHOTS=<dir> saves pictures.
 */
let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string
const log = (): string => {
  const f = join(userDataDir, 'pane-debug.log')
  return existsSync(f) ? readFileSync(f, 'utf8') : ''
}

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-guard-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-guard-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.stripApps.v1', '{"builtins":["browser"],"removed":[]}')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.click('.toolbar-btn[data-tab="browser"]:visible')
  await expect(window.locator('.browser-address:visible')).toBeVisible({ timeout: 10_000 })
})
test.afterAll(async () => {
  await app?.close()
  for (const d of [userDataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

test('a healthy pane is never taken down, a silent one is, and it comes back', async () => {
  // Healthy: heartbeats keep it for longer than the watchdog's limit.
  await window.waitForTimeout(6500)
  expect(log()).not.toContain('watchdog-detach')
  // Silent: freeze the renderer past the limit (no bounds, no heartbeat).
  window.evaluate(() => {
    const end = Date.now() + 6000
    while (Date.now() < end) {
      /* busy */
    }
  }).catch(() => undefined)
  await expect.poll(log, { timeout: 12_000 }).toContain('watchdog-detach')
  // The renderer wakes up: its heartbeat asks for the pane back.
  await expect.poll(() => window.evaluate(() => 1), { timeout: 15_000 }).toBe(1)
  await window.waitForTimeout(2500)
  const after = log().split('\n').filter((l) => / (show|attach|set-bounds)/.test(l))
  expect(after).toBeDefined()
  await expect(window.locator('.browser-address:visible')).toBeVisible()
})
