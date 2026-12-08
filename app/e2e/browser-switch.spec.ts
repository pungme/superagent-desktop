import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { execSync } from 'child_process'

/**
 * The label in the browser pane's bar switches the chat's browser, like the
 * Browser pill. Set COVE_E2E_DATA_COPY to a data_copy folder to run on a clone
 * of real data; SHOTS=<dir> saves screenshots. Needs Brave, so skips without it.
 */
const BRAVE = '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser'
test.skip(!existsSync(BRAVE), 'Brave is not installed')

let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-e2e-switch-'))
  const copy = process.env.COVE_E2E_DATA_COPY
  if (copy) execSync(`cp -c ${JSON.stringify(copy)}/* ${JSON.stringify(userDataDir)}/`)
  projectDir = mkdtempSync(join(tmpdir(), 'cove-e2e-switch-proj-'))
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  const urlFile = join(userDataDir, 'mcp-url.txt')
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: userDataDir,
      COVE_E2E_PROJECT: projectDir,
      COVE_E2E_MCP_URL_FILE: urlFile,
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  const tree = await window.evaluate(() => window.cove.storeTree())
  // On a real-data copy the e2e project isn't seeded: use wepush, or any project.
  const all = tree.flatMap((g) => g.workspaces)
  const ws =
    all.find((w) => w.name === 'e2e-project') ?? all.find((w) => w.name === 'wepush') ?? all[0]
  // Open the project through one of its chats (a project row can open its Conductor).
  if (process.env.COVE_E2E_DATA_COPY)
    await window.click('button:has-text("Add iPhone Duo Foldable Support")')
  else await window.click(`.sidebar-item:has-text("${ws.name}")`)
})

test.afterAll(async () => {
  await app?.close()
  await new Promise((r) => setTimeout(r, 2000))
  for (const dir of [userDataDir, projectDir]) rmSync(dir, { recursive: true, force: true })
})

test('the pane label switches the browser both ways', async () => {
  const shots = process.env.SHOTS
  if (shots) mkdirSync(shots, { recursive: true })
  const shot = async (name: string): Promise<void> => {
    if (shots) await window.screenshot({ path: join(shots, `${name}.png`) })
  }
  const label = window.locator('.pane-source:visible').first()
  // A real project may already have its pane open: only open it when it isn't.
  await window.waitForTimeout(4000)
  if (!(await label.isVisible()))
    await window.click('.workspace-toolbar:visible .toolbar-btn:has-text("Browser")')
  await expect(label).toBeVisible({ timeout: 15_000 })
  await expect(label).toHaveAttribute('aria-label', /Superagent/)
  for (const scheme of ['light', 'dark'] as const) {
    await window.emulateMedia({ colorScheme: scheme })
    await shot(`builtin-${scheme}`)
  }
  await label.click()
  await shot('menu-builtin-light')
  await window.locator('.pane-source-menu .easy-control-item', { hasText: 'Brave' }).click()
  await expect(window.locator('.pane-source:visible').first()).toHaveAttribute(
    'aria-label',
    /Brave/,
    { timeout: 10_000 }
  )
  for (const scheme of ['light', 'dark'] as const) {
    await window.emulateMedia({ colorScheme: scheme })
    await shot(`brave-${scheme}`)
  }
  await window.locator('.pane-source:visible').first().click()
  await shot('menu-brave-dark')
  await window.locator('.pane-source-menu .easy-control-item', { hasText: 'Superagent' }).click()
  await expect(window.locator('.pane-source:visible').first()).toHaveAttribute(
    'aria-label',
    /Superagent/
  )
})
