import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { cpSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The sidebar of someone who has nothing yet: one primary action, no empty headers; and the full
 * sidebar back the moment a project exists. SIDEBAR_EMPTY_SHOTS=<folder> also takes pictures;
 * SIDEBAR_REAL=<copy of the real stores> takes the populated one from real data.
 */
const SHOTS = process.env.SIDEBAR_EMPTY_SHOTS
const REAL = process.env.SIDEBAR_REAL

async function launch(
  data: string,
  extra: Record<string, string> = {}
): Promise<{ app: ElectronApplication; page: Page }> {
  const home = mkdtempSync(join(tmpdir(), 'cove-se-home-'))
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, HOME: home, NODE_ENV: 'production', ...extra }
  })
  const page = await app.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
    localStorage.setItem('cove.sidebarMode', 'projects')
  })
  await page.reload()
  return { app, page }
}

async function shoot(
  app: ElectronApplication,
  page: Page,
  name: string,
  w: number,
  dark: boolean
): Promise<void> {
  if (!SHOTS) return
  await app.evaluate(({ BrowserWindow }, width) => {
    BrowserWindow.getAllWindows()[0].setSize(width, 800)
  }, w)
  await page.waitForSelector('aside.sidebar', { timeout: 20_000 })
  await page.waitForTimeout(2500)
  await page.evaluate(
    (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
    dark
  )
  const style = await page.addStyleTag({
    content: `.sidebar{background:${dark ? '#26272e' : '#f1f1f4'}!important}`
  })
  await page.mouse.move(700, 500)
  await page.waitForTimeout(500)
  await page.screenshot({ path: join(SHOTS, `full-${name}-${w}-${dark ? 'dark' : 'light'}.png`) })
  await page
    .locator('aside.sidebar')
    .screenshot({ path: join(SHOTS, `${name}-${w}-${dark ? 'dark' : 'light'}.png`) })
  await style.evaluate((el) => el.remove())
}

test('empty sidebar is calm, and everything returns with the first project', async () => {
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-se-data-'))
  const pick = mkdtempSync(join(tmpdir(), 'cove-se-pick-'))
  writeFileSync(join(pick, 'README.md'), '# demo\n')
  const { app, page } = await launch(data, { COVE_E2E_PICK_FOLDER: pick })
  try {
    // Nothing yet: every section is there, each a quiet invitation, none a dead end.
    await expect(page.getByTestId('sidebar-conductor-empty')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('sidebar-conductor-hint')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-conductor-start')).toBeVisible()
    await expect(page.getByTestId('sidebar-chats-empty')).toBeVisible()
    await expect(page.getByTestId('sidebar-add-project')).toBeVisible()
    for (const t of ['Conductor', 'Chats', 'Projects'])
      await expect(page.locator('.sidebar .sidebar-group-title', { hasText: t })).toBeVisible()
    await expect(
      page.getByTitle('New incognito chat — deleted when it ends, never on your phone')
    ).toBeVisible()
    await expect(page.getByTitle('New tab')).toBeVisible()
    await expect(page.getByTitle('New group')).toBeVisible()
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true })
      for (const w of [1100, 1440])
        for (const d of [false, true]) await shoot(app, page, 'fresh', w, d)
    }
    // A chat appears: its row replaces the invitation, the rest stays.
    await page.getByTestId('sidebar-chats-empty').click()
    await expect(page.getByTestId('sidebar-chats-empty')).toHaveCount(0, { timeout: 20_000 })
    await expect(page.getByTestId('sidebar-add-project')).toBeVisible()
    await expect(page.getByTestId('sidebar-conductor-start')).toBeVisible()
    if (SHOTS) {
      await shoot(app, page, 'first-chat', 1440, false)
      await shoot(app, page, 'first-chat', 1440, true)
    }
    // It picks the folder and starts the Conductor for it in the same step.
    await page.getByTestId('sidebar-conductor-start').click()
    await expect(page.getByTestId('start-conductor')).toBeVisible({ timeout: 20_000 })
  } finally {
    await app.close()
  }
})

test('real data: the populated sidebar', async () => {
  test.skip(!REAL || !SHOTS, 'set SIDEBAR_REAL and SIDEBAR_EMPTY_SHOTS')
  test.setTimeout(120_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-se-real-'))
  cpSync(REAL!, data, { recursive: true })
  writeFileSync(join(data, '.keep'), '')
  const { app, page } = await launch(data, { COVE_PERF_DATA: data })
  try {
    await expect(page.locator('.sidebar .sidebar-group-title').first()).toBeVisible({
      timeout: 30_000
    })
    await expect(page.getByTestId('sidebar-add-project')).toHaveCount(0)
    mkdirSync(SHOTS!, { recursive: true })
    for (const w of [1100, 1440])
      for (const d of [false, true]) await shoot(app, page, process.env.SIDEBAR_TAG ?? 'real', w, d)
  } finally {
    await app.close()
  }
})

test('captures: fresh data (tag) and with a first project (seeded)', async () => {
  test.skip(
    !SHOTS || !process.env.SIDEBAR_CAPTURE,
    'set SIDEBAR_CAPTURE=<tag> and SIDEBAR_EMPTY_SHOTS'
  )
  test.setTimeout(120_000)
  const tag = process.env.SIDEBAR_CAPTURE!
  mkdirSync(SHOTS!, { recursive: true })
  const fresh = await launch(mkdtempSync(join(tmpdir(), 'cove-se-data-')))
  try {
    await fresh.page.waitForSelector('aside.sidebar', { timeout: 20_000 })
    for (const d of [false, true]) await shoot(fresh.app, fresh.page, `${tag}-fresh`, 1100, d)
  } finally {
    await fresh.app.close()
  }
  const proj = mkdtempSync(join(tmpdir(), 'cove-se-proj-'))
  writeFileSync(join(proj, 'README.md'), '# demo\n')
  const seeded = await launch(mkdtempSync(join(tmpdir(), 'cove-se-data-')), {
    COVE_E2E_PROJECT: proj
  })
  try {
    await seeded.page.waitForSelector('aside.sidebar', { timeout: 20_000 })
    await shoot(seeded.app, seeded.page, `${tag}-first-project`, 1100, false)
  } finally {
    await seeded.app.close()
  }
})
