import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { join } from 'path'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'

/**
 * The Conductor's introduction for people who already use Superagent, on a COPY of the real stores
 * (COVE_PERF_DATA = a folder with copies of cove.db and transcripts.sqlite; cloned again with
 * `cp -c`, so the copy itself is never written). Two people:
 *  - as the stores are (Conductors running): the sidebar shows them, no hint;
 *  - the same stores with every Conductor taken off the projects (in the clone only): someone who
 *    updated and never started one. The sidebar's Conductor section explains it once, with Start
 *    Conductor; ⌘K finds "Start Conductor" per project; dismissing leaves one quiet line.
 * REALINTRO_SHOTS=<dir> saves light and dark. Launched through quiet-launch.cjs.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.REALINTRO_SHOTS
const APP_OUT = join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.330 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

function quietEntry(): string {
  const to = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

async function open(
  noConductors: boolean
): Promise<{ app: ElectronApplication; page: Page; dirs: string[] }> {
  const fake = mkdtempSync(join(tmpdir(), 'cove-realintro-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const data = mkdtempSync(join(tmpdir(), 'cove-realintro-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  if (noConductors)
    execFileSync('/usr/bin/sqlite3', [
      join(data, 'cove.db'),
      'UPDATE workspaces SET conductorChatId = NULL;'
    ])
  const app = await electron.launch({
    args: [quietEntry()],
    env: {
      ...process.env,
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
    localStorage.removeItem('cove.conductorHint')
  })
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 60_000 })
  await page.waitForTimeout(2500)
  return { app, page, dirs: [fake, data] }
}

async function shoot(page: Page, name: string): Promise<void> {
  if (!OUT) return
  mkdirSync(OUT, { recursive: true })
  for (const t of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: t })
    await page.evaluate((t) => {
      document.documentElement.setAttribute('data-theme', t)
      let st = document.getElementById('shot-sidebar') as HTMLStyleElement | null
      if (!st) {
        st = document.createElement('style')
        st.id = 'shot-sidebar'
        document.head.appendChild(st)
      }
      // A hidden test window has no vibrancy behind the sidebar: paint what macOS would.
      st.textContent = `.sidebar{background:${t === 'dark' ? '#26272e' : '#ececef'}!important}`
    }, t)
    await page.waitForTimeout(400)
    await page.screenshot({ path: join(OUT, `${name}-${t}.png`) })
  }
}

test('real stores, Conductors running: the sidebar shows them, no hint', async () => {
  test.setTimeout(240_000)
  const { app, page, dirs } = await open(false)
  try {
    await expect(page.getByTestId('sidebar-conductor-row').first()).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId('sidebar-conductor-hint')).toHaveCount(0)
    await expect(page.getByTestId('sidebar-conductor-empty')).toHaveCount(0)
    await expect(page.getByTestId('start-screen')).toHaveCount(0)
    await shoot(page, 'real-with-conductors')
  } finally {
    await app.close().catch(() => {})
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  }
})

test('real stores, never started a Conductor: one hint, Start Conductor, ⌘K, dismiss', async () => {
  test.setTimeout(240_000)
  const { app, page, dirs } = await open(true)
  try {
    const hint = page.getByTestId('sidebar-conductor-hint')
    await expect(hint).toBeVisible({ timeout: 30_000 })
    await expect(hint).toContainText('One conversation. A whole team.')
    await shoot(page, 'real-hint')

    // Start Conductor: the sheet for the project on screen (or a short list to pick from).
    await page.getByTestId('sidebar-conductor-start').click()
    const sheet = page.getByTestId('start-conductor')
    const list = page.locator('.scs-choose')
    await expect(sheet.or(list)).toBeVisible()
    if (await list.isVisible()) await list.locator('button').first().click()
    await expect(sheet).toBeVisible()
    await shoot(page, 'real-start-sheet')
    await page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)

    // ⌘K: "Start Conductor", one per project.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('menu:command-palette')
    })
    await page.waitForSelector('.cmdk-panel', { timeout: 5_000 })
    await page.locator('.cmdk-input').fill('Start Conductor')
    const hits = page.locator('.cmdk-item', { hasText: 'Start Conductor' })
    await expect(hits.first()).toBeVisible()
    console.log(`REALINTRO palette hits: ${await hits.count()}`)
    await shoot(page, 'real-palette')
    await page.keyboard.press('Escape')

    // Dismissed once: one quiet line, also after a reload.
    await hint.getByRole('button', { name: 'Dismiss' }).click()
    await expect(hint).toHaveCount(0)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    await expect(page.getByTestId('sidebar-conductor-start')).toHaveText('+ Start Conductor', {
      timeout: 30_000
    })
    await expect(page.getByTestId('sidebar-conductor-hint')).toHaveCount(0)
    await shoot(page, 'real-dismissed')
  } finally {
    await app.close().catch(() => {})
    for (const d of dirs) rmSync(d, { recursive: true, force: true })
  }
})
