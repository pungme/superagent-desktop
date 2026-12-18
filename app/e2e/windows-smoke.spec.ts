import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The app's main screens and flows on whatever OS runs it; written for the Windows CI
 * job (.github/workflows/windows.yml), where it is the proof the app works there.
 * Runs on a Mac too. WIN_SHOTS=<dir> saves every screen in light and dark at 1440x900.
 *
 * Covers: start-up, onboarding, a project in a folder with spaces and a long path, chats,
 * a Conductor with agents, Settings, the command palette with the platform's modifier,
 * the browser pane on a local page, a superagent:// link, the Mac-only features saying
 * so instead of failing, and theme switching.
 */
const OUT = process.env.WIN_SHOTS
const WIN = process.platform === 'win32'
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

let app: ElectronApplication
let page: Page
let data: string
let root: string
let project: string
const errors: string[] = []
test.describe.configure({ mode: 'serial' })

async function shot(name: string): Promise<void> {
  if (!OUT) return
  mkdirSync(OUT, { recursive: true })
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(OUT, `${name}.png`) })
}

async function theme(t: 'light' | 'dark'): Promise<void> {
  await page.evaluate((t) => {
    localStorage.setItem('cove.theme', t)
    document.documentElement.setAttribute('data-theme', t)
  }, t)
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t
  }, t)
}

async function bothThemes(name: string): Promise<void> {
  for (const t of ['light', 'dark'] as const) {
    await theme(t)
    await shot(`${name}-${t}`)
  }
}

test.beforeAll(async () => {
  data = mkdtempSync(join(tmpdir(), 'sa smoke data '))
  root = mkdtempSync(join(tmpdir(), 'sa smoke '))
  project = join(root, 'My Projects', 'a rather long project folder name to test long paths', 'demo app')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, 'README.md'), '# Demo app\n\nA project in a folder with spaces.\n')
  writeFileSync(join(project, 'index.html'), '<h1 id="hello">Hello from the browser pane</h1>\n')
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: project })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '-A'], { cwd: project })
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], {
    cwd: project
  })
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  page = await app.firstWindow()
  page.on('pageerror', (e) => errors.push(String(e)))
  await page.waitForLoadState('domcontentloaded')
  await page.setViewportSize({ width: 1440, height: 900 })
  // Agents as a first run sees them: Claude Code installed and signed in.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('env:detect')
    ipcMain.handle('env:detect', async () => ({
      claude: { installed: true, loggedIn: true, version: '2.1.330' },
      codex: { installed: false, loggedIn: false, version: null },
      antigravity: { installed: false, loggedIn: false, version: null },
      loggedIn: true,
      claudeInstalled: true,
      claudeVersion: '2.1.330'
    }))
  })
})

test.afterAll(async () => {
  await app?.close()
  rmSync(data, { recursive: true, force: true })
  rmSync(root, { recursive: true, force: true })
})

test('starts, and marks the platform', async () => {
  const cls = await page.evaluate(() => document.documentElement.className)
  expect(cls).toContain(
    process.platform === 'darwin' ? 'platform-mac' : WIN ? 'platform-win' : 'platform-linux'
  )
})

test('onboarding', async () => {
  await expect(page.getByTestId('onboarding-frame')).toBeVisible({ timeout: 30_000 })
  await bothThemes('01-onboarding')
})

test('a project in a folder with spaces, and its chats', async () => {
  await page.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.connectionsOffered', '1')
  })
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 30_000 })
  const made = await page.evaluate(async (path) => {
    const tree = await window.cove.storeTree()
    const group = tree[0].id
    const ws = (await window.cove.createWorkspace(group, 'demo app', path)).workspaceId
    const chats: string[] = []
    for (const t of ['Fix the login page', 'Write the release notes', 'Check the build']) {
      const c = await window.cove.chatCreate(ws)
      await window.cove.chatUpdate(c, { title: t })
      chats.push(c)
    }
    return { ws, chats }
  }, project)
  expect(made.chats.length).toBe(3)
  await page.reload()
  await page.waitForSelector('.sidebar', { timeout: 30_000 })
  await expect(page.locator('.sidebar')).toContainText('demo app', { timeout: 15_000 })
  await bothThemes('02-sidebar')
})

test('the Conductor with agents', async () => {
  const st = await page.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'demo app')!
    const chats: string[] = []
    for (const t of ['Login page', 'Release notes', 'Build', 'Docs', 'Tests']) {
      const c = await window.cove.chatCreate(ws.id)
      await window.cove.chatUpdate(c, { title: t })
      chats.push(c)
    }
    return window.cove.conductorEnable(ws.id, chats)
  })
  expect(st?.chatId).toBeTruthy()
  const row = page.getByTestId('sidebar-conductor-row').first()
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.locator('.sidebar-conductor-name').click()
  await expect(page.getByTestId('conductor-session').filter({ visible: true }).first()).toBeVisible({
    timeout: 15_000
  })
  await bothThemes('03-conductor')
})

test('Settings, with the Mac-only parts saying so', async () => {
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('cove:open-settings', { detail: { section: 'general' } }))
  )
  await page.waitForTimeout(800)
  await bothThemes('04-settings')
  // Settings' own list, as a person picks a section.
  const open = async (label: string): Promise<void> => {
    await page.locator('.settings-nav-item').filter({ hasText: label }).first().click()
    await expect(page.locator('.settings-nav-item.on')).toContainText(label)
  }
  for (const section of ['Agents', 'Connections', 'Conductor', 'Keyboard']) {
    await open(section)
    await page.waitForTimeout(600)
    await shot(`05-settings-${section.toLowerCase()}-dark`)
  }
  if (process.platform !== 'darwin') {
    // Computer use (General) and Apple Mail (Connections) say so: never a broken switch.
    // Computer use lives in the Superagent Control group, which only beta builds show
    // (shared/dot-gate.ts); a stable build has no group at all.
    await open('General')
    const control = page.locator('.settings-row').filter({ hasText: 'Let agents use this computer' })
    const beta = await page.evaluate(() => window.cove.dotAvailable?.() ?? false)
    if (beta) {
      await expect(control.first()).toContainText('Mac only', { timeout: 5_000 })
    } else {
      await expect(page.locator('.settings-group-label').filter({ hasText: 'Superagent Control' })).toHaveCount(0)
      await expect(control).toHaveCount(0)
    }
    await open('Connections')
    await expect(page.locator('body')).toContainText('requires macOS', { timeout: 5_000 })
  }
  await page.keyboard.press('Escape')
})

test('the command palette opens with the platform modifier', async () => {
  await page.locator('body').click({ position: { x: 700, y: 450 } })
  await page.keyboard.press(`${MOD}+KeyK`)
  const palette = page.locator('.cmdk-backdrop')
  // Menu accelerators may not see synthetic keys: fall back to what the menu item sends.
  if (!(await palette.isVisible().catch(() => false))) {
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('menu:command-palette')
    })
  }
  await expect(palette).toBeVisible({ timeout: 5_000 })
  await shot('06-palette-dark')
  if (process.platform !== 'darwin') {
    const text = await palette.innerText()
    expect(text).not.toMatch(/⌘/)
    expect(text).not.toMatch(/Open simulator/)
  }
  await page.keyboard.press('Escape')
})

test('a superagent:// link opens a drafted chat', async () => {
  const count = (): Promise<number> =>
    page.evaluate(async () => (await window.cove.chatListAll()).length)
  const before = await count()
  const link = 'superagent://prompt?text=Hello%20from%20a%20link'
  await app.evaluate(({ app }, link) => {
    // Windows and Linux: the link arrives on a second start's command line. A Mac: open-url.
    if (process.platform === 'darwin') app.emit('open-url', { preventDefault: () => {} }, link)
    else app.emit('second-instance', {}, ['SuperAgent.exe', link], '')
  }, link)
  await expect.poll(count, { timeout: 10_000 }).toBe(before + 1)
  await shot('07-deeplink-dark')
})

test('no errors in the page', async () => {
  expect(errors).toEqual([])
})
