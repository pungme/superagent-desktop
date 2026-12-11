import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The start surface: what shows with nothing open. A new person (no project) can ask anything
 * (a chat starts at once), use an example start, pick a folder (added here, then offered a
 * Conductor), and the sidebar's empty Conductor section says what a Conductor is. Someone with
 * projects but none open gets the same surface with their projects on it.
 * SHOT=<dir> saves pictures.
 */

let app: ElectronApplication | undefined
let window: Page
let data: string
let proj: string
let fake: string

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.330 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.stdin.on('data', () => {})
setTimeout(() => process.exit(0), 60000)
`

/** A fresh app with nobody set up and no project: what a new person sees. */
async function launch(reuse = false): Promise<void> {
  if (!reuse) {
    data = mkdtempSync(join(tmpdir(), 'cove-e2e-start-'))
    proj = mkdtempSync(join(tmpdir(), 'cove-e2e-start-proj-'))
    writeFileSync(join(proj, 'README.md'), '# My app\n')
    fake = mkdtempSync(join(tmpdir(), 'cove-e2e-start-fake-'))
    writeFileSync(join(fake, 'claude'), FAKE)
    chmodSync(join(fake, 'claude'), 0o755)
  }
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
  if (!reuse) {
    await window.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await window.reload()
  }
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  // The folder picker answers with the test's folder (no native dialog).
  await app.evaluate(({ ipcMain }, path) => {
    ipcMain.removeHandler('dialog:pickFolder')
    ipcMain.handle('dialog:pickFolder', () => ({ path, name: 'my-app' }))
  }, proj)
}

async function shot(name: string): Promise<void> {
  if (!process.env.SHOT) return
  await window.evaluate(() => document.querySelector('.intro')?.remove())
  await window.waitForTimeout(400)
  await window.screenshot({ path: join(process.env.SHOT, `${name}.png`) })
}

test.beforeEach(() => launch())
test.afterEach(async () => {
  await app?.close()
  rmSync(data, { recursive: true, force: true })
  rmSync(proj, { recursive: true, force: true })
  rmSync(fake, { recursive: true, force: true })
})

test('ask anything: typing and Return starts a chat with those words', async () => {
  const screen = window.getByTestId('start-screen')
  await expect(screen).toBeVisible()
  const box = window.getByTestId('start-ask')
  await expect(box).toBeFocused()
  await expect(window.getByTestId('start-send')).toBeDisabled()
  await expect(screen.locator('.ss-chip')).toHaveCount(5)
  await shot('start-empty')

  await box.fill('Summarise what is on my Desktop')
  await expect(window.getByTestId('start-send')).toBeEnabled()
  await box.press('Enter')
  await expect(screen).toHaveCount(0, { timeout: 10_000 })
  await expect(window.getByText('Summarise what is on my Desktop').first()).toBeVisible({
    timeout: 15_000
  })
})

test('an example start fills the box; Shift+Return is a new line, Return sends', async () => {
  await window.locator('.ss-chip', { hasText: 'Fix a bug' }).click()
  const box = window.getByTestId('start-ask')
  await expect(box).toHaveValue(/Help me fix a bug\./)
  // It fills the box, never sends; the examples step back while there is text.
  await expect(window.getByTestId('start-screen')).toBeVisible()
  await expect(window.getByTestId('start-examples')).toHaveClass(/gone/)
  await expect(box).toBeFocused()
  await box.press('Shift+Enter')
  await expect(box).toHaveValue(/\n$/)
  await box.press('Enter')
  await expect(window.getByText('Help me fix a bug.').first()).toBeVisible({ timeout: 15_000 })
})

test('pick a folder: added here, then a Conductor is offered for it', async () => {
  const card = window.getByTestId('start-conductor-card')
  await expect(card).toContainText('One conversation. A whole team.')
  await expect(window.getByTestId('start-conductor-pick')).toBeVisible()
  // No project yet: the sidebar's Conductor section is one quiet line (no hint card).
  await expect(window.getByTestId('sidebar-conductor-empty')).toBeVisible()
  await expect(window.getByTestId('sidebar-conductor-hint')).toHaveCount(0)

  await window.getByTestId('start-pick').click()
  await expect(window.getByTestId('start-added')).toContainText('my-app added')
  // Added, not opened: the surface stays and the project is in the sidebar.
  await expect(window.getByTestId('start-screen')).toBeVisible()
  await expect(window.locator('.sidebar').getByText('my-app').first()).toBeVisible()
  await expect(card).toContainText('for my-app')
  // With a project, the box starts its chat in the last one.
  await expect(window.locator('.ss-ask-note')).toContainText('Starts a chat in my-app')
  // With a project, the sidebar's Conductor section is there and says what it is.
  await expect(window.getByTestId('sidebar-conductor-hint')).toContainText(
    'One conversation. A whole team.'
  )
  await shot('start-added')

  await window.getByTestId('start-conductor-go').click()
  const sheet = window.getByTestId('start-conductor')
  await expect(sheet).toBeVisible()
  await expect(sheet).toContainText('my-app')
  await window.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)

  // A second folder: the first is now one of "your projects", one click from opening.
  const second = mkdtempSync(join(tmpdir(), 'cove-e2e-start-site-'))
  await app!.evaluate(({ ipcMain }, path) => {
    ipcMain.removeHandler('dialog:pickFolder')
    ipcMain.handle('dialog:pickFolder', () => ({ path, name: 'landing-site' }))
  }, second)
  await window.getByTestId('start-pick').click()
  await expect(window.getByTestId('start-added')).toContainText('landing-site added')
  await expect(window.locator('.ss-recent')).toContainText('my-app')
  await expect(card.locator('select')).toHaveValue(/.+/)
  await shot('start-projects')
  await window.locator('.ss-recent button', { hasText: 'my-app' }).click()
  await expect(window.getByTestId('start-screen')).toHaveCount(0, { timeout: 10_000 })
  rmSync(second, { recursive: true, force: true })
})

test('the sidebar hint: dismissed once, then one quiet line that still starts one', async () => {
  // The section shows once a project exists.
  await window.getByTestId('start-pick').click()
  await expect(window.getByTestId('start-added')).toContainText('my-app added')
  const hint = window.getByTestId('sidebar-conductor-hint')
  await expect(hint).toBeVisible()
  await hint.getByRole('button', { name: 'Dismiss' }).click()
  await expect(hint).toHaveCount(0)
  const line = window.getByTestId('sidebar-conductor-start')
  await expect(line).toHaveText('+ Start Conductor')
  await window.reload()
  await window.waitForSelector('.sidebar')
  await expect(window.getByTestId('sidebar-conductor-hint')).toHaveCount(0)
  await expect(window.getByTestId('sidebar-conductor-start')).toBeVisible()
  // One project: it opens the Start Conductor sheet for it.
  await window.getByTestId('sidebar-conductor-start').click()
  await expect(window.getByTestId('start-conductor')).toContainText('my-app')
})

test('with a project, the box starts its chat in that project', async () => {
  await window.evaluate(() => localStorage.setItem('cove.e2e', '1'))
  await window.reload()
  await window.waitForSelector('.sidebar')
  await window.getByTestId('start-pick').click()
  await expect(window.getByTestId('start-added')).toContainText('my-app added')
  const box = window.getByTestId('start-ask')
  await box.fill('Tidy the README')
  await box.press('Enter')
  await expect(window.getByTestId('start-screen')).toHaveCount(0, { timeout: 10_000 })
  await expect(window.getByText('Tidy the README').first()).toBeVisible({ timeout: 15_000 })
  // The chat is the project's, not a loose one in Chats.
  const ws = await window.evaluate(() => {
    const st = (
      window as unknown as {
        __store?: { getState: () => { activeWorkspaceId: string | null; overlay: string | null } }
      }
    ).__store?.getState()
    return st ? { overlay: st.overlay, active: st.activeWorkspaceId } : null
  })
  expect(ws?.overlay).toBeNull()
  expect(ws?.active).toBeTruthy()
  await expect(window.locator('.sidebar').getByText('my-app').first()).toBeVisible()
})
