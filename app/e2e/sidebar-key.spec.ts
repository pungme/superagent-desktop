import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The sidebar's key: ⌃⌘S by default (⌘\ is 1Password's global hotkey), ⌘\ kept
 * as a second key, and rebindable in Settings → Keyboard without a restart.
 * Playwright cannot press a native menu accelerator, so the View menu items'
 * accelerators are read and the message they send is delivered; the recorder is typed into inside the
 * app's own window (no keys leave Superagent).
 */
let app: ElectronApplication
let win: Page
let dataDir: string
let projectDir: string

const launch = async (): Promise<void> => {
  app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: dataDir,
      COVE_E2E_PROJECT: projectDir,
      NODE_ENV: 'production'
    }
  })
  win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
}

const items = (): Promise<{ label: string; accelerator: string | null; visible: boolean }[]> =>
  app.evaluate(({ Menu }) => {
    const view = Menu.getApplicationMenu()!.items.find((i) => i.label === 'View')!
    return view
      .submenu!.items.filter((i) => i.label.startsWith('Toggle Sidebar'))
      .map((i) => ({ label: i.label, accelerator: i.accelerator ?? null, visible: i.visible }))
  })

// The menu item's click goes to the focused window, and a quiet run has none: send what it sends.
const pressMenu = (): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('menu:toggle-sidebar')
  })

const record = async (chord: string): Promise<void> => {
  const field = win.getByLabel('Shortcut for Toggle sidebar')
  await field.click()
  await win.keyboard.press(chord)
}

const openKeyboard = async (): Promise<void> => {
  await win.evaluate(() => window.dispatchEvent(new CustomEvent('cove:open-settings')))
  await win.getByRole('button', { name: 'Keyboard' }).click()
}

test.beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'cove-e2e-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-e2e-proj-'))
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(join(projectDir, 'README.md'), '# e2e\n')
  await launch()
})

test.afterAll(async () => {
  await app?.close()
  for (const d of [dataDir, projectDir]) rmSync(d, { recursive: true, force: true })
})

test('⌃⌘S folds the sidebar, ⌘\\ still does, and the tooltip says the real key', async () => {
  const [main, alt] = await items()
  expect(main.accelerator).toBe('Control+Command+S')
  expect(alt.accelerator).toBe('CmdOrCtrl+\\')
  expect(alt.visible).toBe(false)

  await win.evaluate(() => {
    localStorage.setItem('cove.onboarded', '1')
    localStorage.setItem('cove.sidebarCollapsed', '0')
  })
  await win.reload()
  const shell = win.locator('.app')
  await expect(shell).not.toHaveClass(/sidebar-collapsed/)
  await expect(win.locator('.sidebar-settings[title^="Hide sidebar"]')).toHaveAttribute(
    'title',
    'Hide sidebar (⌃⌘S)'
  )
  await pressMenu()
  await expect(shell).toHaveClass(/sidebar-collapsed/)
  await expect(win.locator('.sidebar-show')).toHaveAttribute('title', 'Show sidebar (⌃⌘S)')
  await pressMenu()
  await expect(shell).not.toHaveClass(/sidebar-collapsed/)
})

test('a rebinding in Settings → Keyboard reaches the menu live and survives a restart', async () => {
  await openKeyboard()
  await record('Meta+Alt+L')
  await expect.poll(async () => (await items())[0].accelerator).toBe('Command+Alt+L')
  await expect(win.getByLabel('Shortcut for Toggle sidebar')).toHaveText('⌥⌘L')
  expect((await items())[1].accelerator).toBe('CmdOrCtrl+\\')

  // macOS's own chords are refused; one of the app's own is allowed, with a warning.
  await record('Meta+Space')
  await expect(win.getByText('belongs to macOS')).toBeVisible()
  expect((await items())[0].accelerator).toBe('Command+Alt+L')
  await win.keyboard.press('Meta+B')
  await expect(win.getByText('is also "Toggle preview"')).toBeVisible()
  await win.getByRole('button', { name: 'Reset' }).click()
  await expect.poll(async () => (await items())[0].accelerator).toBe('Control+Command+S')

  await record('Meta+Alt+L')
  await expect.poll(async () => (await items())[0].accelerator).toBe('Command+Alt+L')

  await app.close()
  await launch()
  await win.locator('.sidebar-settings[title="Settings"]').waitFor()
  expect((await items())[0].accelerator).toBe('Command+Alt+L')
  await openKeyboard()
  await expect(win.getByLabel('Shortcut for Toggle sidebar')).toHaveText('⌥⌘L')
  // SHOT=<file> keeps a picture of the section.
  if (process.env.SHOT) await win.screenshot({ path: process.env.SHOT })
})
