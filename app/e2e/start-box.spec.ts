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
 * Nothing open never means a blank page: the message box with its examples is in the middle
 * (fresh, Chats with no chat, after a chat is closed), and the sidebar of someone with one chat
 * and no project stays calm. START_SHOTS=<dir> takes the pictures (START_TAG names them);
 * START_REAL=<copy of the real stores> adds the real-data sidebar and start screen.
 */
const SHOTS = process.env.START_SHOTS
const TAG = process.env.START_TAG ?? 'after'
const REAL = process.env.START_REAL

async function launch(
  data: string,
  extra: Record<string, string> = {}
): Promise<{ app: ElectronApplication; page: Page }> {
  const home = mkdtempSync(join(tmpdir(), 'cove-sb-home-'))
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
    localStorage.setItem('cove.e2e', '1')
  })
  await page.reload()
  await page.waitForSelector('aside.sidebar', { timeout: 20_000 })
  return { app, page }
}

async function shoot(app: ElectronApplication, page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  mkdirSync(SHOTS, { recursive: true })
  // The launch splash fades out over the first seconds.
  await page.waitForTimeout(2500)
  for (const w of [1100, 1440])
    for (const dark of [false, true]) {
      await app.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0].setSize(width, 900)
      }, w)
      await page.waitForTimeout(700)
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      const style = await page.addStyleTag({
        content: `.sidebar{background:${dark ? '#26272e' : '#f1f1f4'}!important}*,*::before,*::after{animation:none!important;transition:none!important}`
      })
      await page.mouse.move(w - 40, 880)
      await page.waitForTimeout(400)
      await page.screenshot({
        path: join(SHOTS, `${TAG}-${name}-${w}-${dark ? 'dark' : 'light'}.png`)
      })
      await style.evaluate((el) => el.remove())
    }
}

/** The bits of the store a test reaches through `__store` (cove.e2e). */
type Store = {
  activeChatId: Record<string, string | undefined>
  removeChat: (ws: string, id: string, force?: boolean) => Promise<void>
}

const blank = async (page: Page): Promise<boolean> =>
  (await page.locator('main.content').innerText()).trim().length === 0

test('nothing open shows the box; one chat keeps every sidebar section', async () => {
  test.setTimeout(180_000)
  const { app, page } = await launch(mkdtempSync(join(tmpdir(), 'cove-sb-data-')))
  try {
    // Fresh.
    await expect(page.getByTestId('start-ask')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('start-examples').getByRole('listitem')).toHaveCount(5)
    await shoot(app, page, 'fresh')
    // An example fills the box and does not send; typing hides the examples.
    await page.getByRole('listitem').filter({ hasText: 'Fix a bug' }).click()
    await expect(page.getByTestId('start-ask')).toHaveValue(/fix a bug/i)
    await expect(page.getByTestId('start-screen')).toBeVisible()
    await expect(page.getByTestId('start-examples')).toHaveClass(/gone/)
    await page.getByTestId('start-ask').fill('')
    await expect(page.getByTestId('start-examples')).not.toHaveClass(/gone/)

    // Chats left open with no chat in it: this was a blank white page.
    await page.evaluate(() => localStorage.setItem('cove.overlay', 'chats'))
    await page.reload()
    await expect(page.getByTestId('start-ask')).toBeVisible({ timeout: 20_000 })
    expect(await blank(page)).toBe(false)

    // One chat: every section is still there, each one a quiet invitation (never a dead end).
    await page.getByTestId('sidebar-chats-empty').click()
    await expect(page.getByTestId('sidebar-chats-empty')).toHaveCount(0, { timeout: 20_000 })
    await expect(page.getByTestId('sidebar-add-project')).toBeVisible()
    await expect(page.getByTestId('sidebar-conductor-empty')).toBeVisible()
    await expect(
      page.locator('.sidebar .sidebar-group-title', { hasText: 'Projects' })
    ).toBeVisible()
    await expect(page.getByTestId('start-screen')).toHaveCount(0)
    await shoot(app, page, 'one-chat')

    // Closing the chat brings the box back, never a blank page.
    await page.evaluate(async () => {
      const st = (window as unknown as { __store: { getState: () => Store } }).__store.getState()
      const home = await (
        window as unknown as { cove: { desktopChatHome: () => Promise<{ workspaceId: string }> } }
      ).cove.desktopChatHome()
      const id = st.activeChatId[home.workspaceId]
      await st.removeChat(home.workspaceId, id, true)
    })
    await expect(page.getByTestId('start-ask')).toBeVisible({ timeout: 10_000 })
    expect(await blank(page)).toBe(false)
  } finally {
    await app.close()
  }
})

test('one project: the full sidebar is back', async () => {
  test.setTimeout(180_000)
  const proj = mkdtempSync(join(tmpdir(), 'cove-sb-proj-'))
  writeFileSync(join(proj, 'README.md'), '# demo\n')
  const { app, page } = await launch(mkdtempSync(join(tmpdir(), 'cove-sb-data-')), {
    COVE_E2E_PROJECT: proj
  })
  try {
    await expect(
      page.locator('.sidebar .sidebar-group-title', { hasText: 'Projects' })
    ).toBeVisible({
      timeout: 20_000
    })
    await expect(page.getByTestId('sidebar-add-project')).toHaveCount(0)
    await page.waitForTimeout(1500)
    await shoot(app, page, 'one-project')
  } finally {
    await app.close()
  }
})

test('real data', async () => {
  test.skip(!REAL || !SHOTS, 'set START_REAL and START_SHOTS')
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-sb-real-'))
  cpSync(REAL!, data, { recursive: true })
  const { app, page } = await launch(data, { COVE_PERF_DATA: data })
  try {
    await expect(page.locator('.sidebar .sidebar-group-title').first()).toBeVisible({
      timeout: 30_000
    })
    await page.waitForTimeout(3000)
    await shoot(app, page, 'real')
  } finally {
    await app.close()
  }
})

/** Pictures only, no checks, so an older build can be captured the same way (START_TAG=before). */
test('captures', async () => {
  test.skip(!process.env.START_CAPTURE || !SHOTS, 'set START_CAPTURE=1 and START_SHOTS')
  test.setTimeout(300_000)
  const { app, page } = await launch(mkdtempSync(join(tmpdir(), 'cove-sb-data-')))
  try {
    await shoot(app, page, 'fresh')
    await page.evaluate(() => localStorage.setItem('cove.overlay', 'chats'))
    await page.reload()
    await page.waitForSelector('aside.sidebar', { timeout: 20_000 })
    await shoot(app, page, 'chats-empty')
    await page.evaluate(() => localStorage.setItem('cove.overlay', ''))
    await page.reload()
    await page.getByTestId('sidebar-chats-empty').click({ timeout: 20_000 })
    await page.waitForTimeout(1500)
    await shoot(app, page, 'one-chat')
    await page.evaluate(async () => {
      const st = (window as unknown as { __store: { getState: () => Store } }).__store.getState()
      const home = await (
        window as unknown as { cove: { desktopChatHome: () => Promise<{ workspaceId: string }> } }
      ).cove.desktopChatHome()
      await st.removeChat(home.workspaceId, st.activeChatId[home.workspaceId], true)
    })
    await page.waitForTimeout(1000)
    await shoot(app, page, 'chat-closed')
  } finally {
    await app.close()
  }
})
