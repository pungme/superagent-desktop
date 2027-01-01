import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { createServer } from 'http'
import type { AddressInfo } from 'net'

/**
 * End-to-end smoke suite. Launches the built Electron app against a throwaway
 * userData dir and a seeded test project, so it needs no native dialogs and
 * leaves the user's real config untouched.
 *
 * Prereq: `npm run build` (produces out/main/index.js).
 */

let app: ElectronApplication
let window: Page
let userDataDir: string
let projectDir: string

test.beforeAll(async () => {
  userDataDir = mkdtempSync(join(tmpdir(), 'cove-e2e-data-'))
  projectDir = mkdtempSync(join(tmpdir(), 'cove-e2e-proj-'))
  mkdirSync(projectDir, { recursive: true })
  writeFileSync(join(projectDir, 'README.md'), '# e2e project\n')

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
  // Adding a folder in the app gives it one conversation; the test seed
  // doesn't, and without one there is no composer to test.
  await window.evaluate(async () => {
    const tree = await window.cove.storeTree()
    const ws = tree.flatMap((g) => g.workspaces).find((w) => w.name === 'e2e-project')!
    await window.cove.chatCreate(ws.id)
  })
})

test.afterAll(async () => {
  await app?.close()
  for (const dir of [userDataDir, projectDir]) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // best effort
    }
  }
})

test('window opens with the Superagent title', async () => {
  expect(await window.title()).toBe('Superagent')
})

test('onboarding renders, then the main app loads with the seeded workspace', async () => {
  // Onboarding shows first; skip it deterministically.
  await window.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })

  // A fresh install starts flat: the project is there with no group over it.
  // Only the Browse section has a header; no project group was invented.
  // One section for tabs and ungrouped projects (Browse was merged into it),
  // with Chats above it.
  await expect(window.locator('.sidebar-group-title')).toHaveText(['Chats', 'Projects'])
  await expect(window.locator('.sidebar-flat .sidebar-item-name')).toContainText('e2e-project')
})

test('opening the workspace shows the chat composer and toolbar actions', async () => {
  await window.click('.sidebar-item:has-text("e2e-project")')
  await window.waitForSelector('.workspace-toolbar', { timeout: 10_000 })
  await expect(window.locator('textarea.easy-input')).toBeVisible()
})

test('the file tree lists project files', async () => {
  await window.click('.toolbar-btn:has-text("Files")')
  await window.waitForSelector('.file-tree', { timeout: 10_000 })
  await expect(window.locator('.file-tree')).toContainText('README.md', { timeout: 10_000 })
  // Toggle it back off so later tests see the default layout.
  await window.click('.toolbar-btn:has-text("Files")')
})

test('the toolbar opens the browser without waiting for the agent', async () => {
  // Files, Todo and Browser sit together, top-left, as glyphs.
  const browser = window.locator('.toolbar-btn[data-tab="browser"]:visible')
  await expect(browser).toHaveAttribute('title', 'Browser')
  await browser.click()
  await expect(window.locator('.browser-address:visible')).toBeVisible({ timeout: 10_000 })
  // Which browser this is, said quietly.
  await expect(window.locator('.pane-source:visible')).toHaveText('In app')
  await expect(browser).toHaveAttribute('title', 'Hide the browser')
  await browser.click()
  await expect(window.locator('.browser-address:visible')).toHaveCount(0)
})

test('a browser tab opens from the sidebar', async () => {
  // The globe on the Projects header (the old "Open a tab to browse" line is gone).
  await window.click('.sidebar-head-actions button[title="New tab"]')
  await window.waitForSelector('.browser-pane', { timeout: 10_000 })
  await expect(window.locator('.browser-address').first()).toBeVisible()
})

test('a tab row shows the page it is on: its favicon and site name', async () => {
  // A real page with a real favicon, from a local server.
  const icon = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  )
  const server = createServer((req, res) => {
    if (req.url === '/icon.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' })
      return res.end(icon)
    }
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end('<link rel="icon" href="/icon.png"><title>Fav</title><h1>Hello</h1>')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
  const port = (server.address() as AddressInfo).port
  try {
    const address = window.locator('.browser-address').first()
    await address.fill(`http://127.0.0.1:${port}/`)
    await address.press('Enter')
    const tab = window.locator('.sidebar-item.has-remove').first()
    await expect(tab.locator('img.sidebar-favicon')).toBeVisible({ timeout: 10_000 })
    await expect(tab.locator('.sidebar-item-name')).toHaveText('127.0.0.1')
  } finally {
    server.close()
  }
})

test('the address bar completes a site you have been to, and puts it first', async () => {
  await window.evaluate(async () => {
    const ws = (await window.cove.storeTree()).flatMap((g) => g.workspaces)[0].id
    for (let i = 0; i < 3; i++)
      window.cove.historyRecord(
        'https://appstoreconnect.apple.com/apps/1/distribution',
        'App Store Connect',
        ws,
        true
      )
  })
  const address = window.locator('.browser-address:visible').first()
  await address.click()
  await address.fill('')
  // The start of the address: the bar fills in the rest, selected, and Enter would take it.
  await address.pressSequentially('apps', { delay: 40 })
  await expect(address).toHaveValue('appstoreconnect.apple.com')
  expect(
    await address.evaluate((el: HTMLInputElement) =>
      el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
    )
  ).toBe('toreconnect.apple.com')
  const first = window.locator('.omnibox-item').first()
  await expect(first).toHaveClass(/active/)
  await expect(first).toContainText('App Store Connect')
  // Typing on replaces the selection.
  await address.pressSequentially('t', { delay: 40 })
  await expect(address).toHaveValue('appstoreconnect.apple.com')
  // Inside the name, not its start: the bar keeps the words, the site is still first and chosen.
  await address.fill('')
  await address.pressSequentially('conn', { delay: 40 })
  await expect(address).toHaveValue('conn')
  await expect(first).toContainText('App Store Connect')
  await expect(first).toHaveClass(/active/)
  // Deleting takes the choice away: Enter would search for what is typed.
  await address.press('Backspace')
  await expect(address).toHaveValue('con')
  await expect(window.locator('.omnibox-item.active')).toHaveCount(0)
  await address.press('Escape')
})

test('only a browser tab row has a hover ×; a project is removed from its right-click menu', async () => {
  const project = window.locator('.sidebar-item', { hasText: 'e2e-project' })
  await project.hover()
  await expect(project.locator('.sidebar-item-remove')).toHaveCount(0)
  const tab = window.locator('.sidebar-item.has-remove').first()
  await tab.hover()
  await expect(tab.locator('.sidebar-item-remove')).toHaveCount(1)
})

test("the agent's browser_set_viewport switches the pane to mobile", async () => {
  // What mcp.ts broadcasts for browser_set_viewport('mobile'), aimed at this pane.
  const paneId = await window.locator('[data-pane-id]').first().getAttribute('data-pane-id')
  expect(paneId).toBeTruthy()
  await app.evaluate(({ BrowserWindow }, id) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('browser:viewport-command', {
      paneId: id,
      viewport: 'mobile'
    })
  }, paneId)
  await expect(window.locator('.browser-vp-btn.on').first()).toHaveAttribute('title', /Mobile/)
  // A command for another pane leaves this one alone.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('browser:viewport-command', {
      paneId: 'some-other-pane',
      viewport: 'desktop'
    })
  })
  await window.waitForTimeout(300)
  await expect(window.locator('.browser-vp-btn.on').first()).toHaveAttribute('title', /Mobile/)
})

test('switching Computer chats keeps the one you left running', async () => {
  // Unmounting a chat stops its agent. The Chats list kept only the on-screen
  // chat (and ones flagged busy), so switching away just after sending stopped
  // it; like projects, the last few chats now stay mounted.
  const newChat = window.locator('.sidebar-chats-head button[aria-label="New chat"]')
  await newChat.click()
  await window.waitForSelector('.chats-host .chat-mount', { timeout: 10_000 })
  await expect(window.locator('.chats-host .chat-mount')).toHaveCount(1, { timeout: 10_000 })
  await newChat.click()
  await expect(window.locator('.chats-host .chat-mount')).toHaveCount(2, { timeout: 10_000 })
  // Only the one on screen is shown.
  await expect(window.locator('.chats-host .chat-mount:visible')).toHaveCount(1)
})

test('Settings opens from the sidebar gear and closes with Done', async () => {
  await window.click('.sidebar-settings[title="Settings"]')
  const heading = window.locator('main h1', { hasText: 'Settings' })
  await expect(heading).toBeVisible({ timeout: 5_000 })
  await expect(window.locator('main')).toContainText('Phone')
  await window.click('main button:has-text("Done")')
  await expect(heading).toHaveCount(0)
})

test('a project can be added without making a group first', async () => {
  // Clicking it would open the native folder picker, which e2e can't drive —
  // the affordance being there, at the top level, is the contract.
  // The folder button on the Projects header (the bottom line shows only with no projects).
  await expect(window.locator('.sidebar-head-actions button[title="Add a project"]')).toBeVisible()
})

test('@ mentions reach other projects and folders outside this one', async () => {
  // A second project in the sidebar, with something worth mentioning inside.
  const other = mkdtempSync(join(tmpdir(), 'cove-e2e-other-'))
  mkdirSync(join(other, 'public', 'logo'), { recursive: true })
  writeFileSync(join(other, 'public', 'logo', 'mark.svg'), '<svg/>')
  await window.evaluate(async (path) => {
    const tree = await window.cove.createGroup('Elsewhere')
    const grp = tree.find((g) => g.name === 'Elsewhere')!
    await window.cove.createWorkspace(grp.id, 'levantto', path)
  }, other)
  await window.evaluate(() => localStorage.setItem('cove.onboarded', '1'))
  await window.reload()
  await window.waitForSelector('.sidebar', { timeout: 20_000 })
  await window.click('.sidebar-item:has-text("e2e-project")')
  // Workspaces visited earlier keep their composer mounted but hidden — take
  // the one on screen.
  const input = window.locator('textarea.easy-input:visible')
  await expect(input).toBeVisible({ timeout: 10_000 })
  await input.click()
  await input.pressSequentially('see @lev')
  // The other project ranks first, labelled as a project.
  const first = window.locator('.easy-mention-item').first()
  await expect(first).toContainText('levantto/')
  await expect(first).toContainText('project')
  await input.press('Enter')
  // Picking a folder inserts its absolute path and keeps the menu open on its contents.
  await expect(input).toHaveValue(`see @${other}/`)
  await expect(window.locator('.easy-mention-item', { hasText: 'public/' })).toBeVisible()
  await input.press('Enter')
  await expect(input).toHaveValue(`see @${other}/public/`)
  await input.pressSequentially('logo/m')
  await input.press('Enter')
  // A file ends the mention with a space, ready for the next word — shown as
  // its pill (the full path goes back in when the message is sent).
  await expect(input).toHaveValue('see @mark.svg ')
  await expect(window.locator('.easy-input-pill')).toHaveText('@mark.svg')
  rmSync(other, { recursive: true, force: true })
})

test('Chats lives in the sidebar, above Projects, and opens a chat straight away', async () => {
  // A section of its own before Projects, not a row that opens a second list.
  const heads = await window.locator('.sidebar-scroll .sidebar-group-title').allTextContents()
  expect(heads.indexOf('Chats')).toBeGreaterThanOrEqual(0)
  expect(heads.indexOf('Chats')).toBeLessThan(heads.indexOf('Projects'))
  const rows = window.locator('.sidebar-chats .sidebar-chat-row')
  await expect(rows).toHaveCount(2, { timeout: 10_000 })
  // One click from the sidebar is the conversation, with no list in between.
  await window.click('.sidebar-item:has-text("e2e-project")')
  await rows.first().click()
  await expect(window.locator('.chats-host .chat-mount:visible')).toHaveCount(1, {
    timeout: 10_000
  })
  await expect(window.locator('.chats-host .dchat-list:visible')).toHaveCount(0)
  await expect(window.locator('.chats-host .chat-mount:visible')).toHaveCount(1)
  await expect(rows.first()).toHaveClass(/active/)
  // The Computer's desktop is not what is on screen.
  await expect(window.locator('.computer-host:visible')).toHaveCount(0)
})

test('clicking a chat in the sidebar leaves Settings', async () => {
  // Settings covers everything; a chat picked behind it used to open behind
  // it, so the click looked as though it had done nothing.
  const rows = window.locator('.sidebar-chats .sidebar-chat-row')
  const heading = window.locator('main h1', { hasText: 'Settings' })
  await window.click('.sidebar-settings[title="Settings"]')
  await expect(heading).toBeVisible()
  // The one already open, and then another: neither changes the selection
  // enough to be noticed by anything that only watches for a change.
  await rows.first().click()
  await expect(heading).toHaveCount(0)
  await expect(window.locator('.chats-host .chat-mount:visible')).toHaveCount(1)
  await window.click('.sidebar-settings[title="Settings"]')
  await expect(heading).toBeVisible()
  await rows.nth(1).click()
  await expect(heading).toHaveCount(0)
  await expect(rows.nth(1)).toHaveClass(/active/)
  await rows.first().click()
})

test('Chats lines up with Projects, and folds away with a click on its header', async () => {
  // The labels start at the same place — they used to sit 10px apart.
  const left = (sel: string): Promise<number> =>
    window
      .locator(sel)
      .first()
      .evaluate((el) => {
        const r = document.createRange()
        r.selectNodeContents(el)
        return Math.round(r.getBoundingClientRect().left)
      })
  expect(await left('.sidebar-chats-head .sidebar-group-title')).toBe(
    await left('.tabs-head:not(.sidebar-chats-head) .sidebar-group-title')
  )
  const rows = window.locator('.sidebar-chats .sidebar-chat-row')
  const toggle = window.locator('.sidebar-chats-toggle')
  await expect(rows).not.toHaveCount(0)
  await toggle.click()
  await expect(rows).toHaveCount(0)
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(window.locator('.sidebar-chats-count')).toHaveText(/\d+/)
  // Kept folded after a reload.
  await window.reload()
  await window.waitForSelector('.sidebar-chats-toggle')
  await expect(rows).toHaveCount(0)
  await window.locator('.sidebar-chats-toggle').click()
  await expect(rows).not.toHaveCount(0)
})

test('the model menu keeps older versions behind a fold', async () => {
  // The one on screen: a reload now comes back to the view it left (Chats, by
  // this point), and the project's composer is mounted behind it.
  const pill = window
    .locator('.easy-control-btn:has(.easy-control-key:text-is("Model")):visible')
    .first()
  await pill.click()
  const menu = window.locator('.easy-control-menu')
  await expect(menu).toBeVisible()
  const fold = menu.locator('.easy-control-more')
  // The list comes from the installed claude; without one (CI) the fallback
  // names families only and there is nothing to fold.
  if ((await fold.count()) === 0) {
    await expect(menu.locator('.easy-control-item.older')).toHaveCount(0)
    return
  }
  await expect(fold).toContainText('Older models')
  await expect(menu.locator('.easy-control-item.older')).toHaveCount(0)
  await fold.click()
  await expect(menu.locator('.easy-control-item.older').first()).toBeVisible()
  await expect(fold).toHaveCount(0)
  await window.keyboard.press('Escape')
})

test('a chat in the sidebar closes from its hover ×, asking first if it was used', async () => {
  // Its own two chats, so nothing the other tests look at is touched. Chats
  // may be folded by an earlier test: open it.
  const toggle = window.locator('.sidebar-chats-toggle')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  const newChat = window.locator('.sidebar-chats-head button[aria-label="New chat"]')
  await newChat.click()
  await newChat.click()
  const rows = window.locator('.sidebar-chats .sidebar-chat-row')
  await expect.poll(() => rows.count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
  const showAll = window.locator('.sidebar-chats-more', { hasText: 'Show all' })
  if (await showAll.count()) await showAll.click()
  const before = await rows.count()
  // Give one a title, the way a conversation that has been used has.
  const id = await rows.first().getAttribute('data-chat-id')
  await window.evaluate((cid) => window.cove.chatUpdate(cid!, { title: 'Keep me maybe' }), id)
  await window.reload()
  await window.waitForSelector('.sidebar-chats .sidebar-chat-row', { timeout: 20_000 })
  if (await showAll.count()) await showAll.click()
  const used = window.locator('.sidebar-chat-row', { hasText: 'Keep me maybe' })
  const unused = window.locator('.sidebar-chat-row', { hasText: 'New chat' }).first()

  // Hover: the × takes the time's place.
  await expect(unused.locator('.sidebar-chat-remove')).toBeHidden()
  await unused.hover()
  await expect(unused.locator('.sidebar-chat-remove')).toBeVisible()
  await expect(unused.locator('.sidebar-chat-when')).toBeHidden()

  // An unused New chat goes without a question.
  let asked = 0
  const onDialog = (d: import('@playwright/test').Dialog): void => {
    asked++
    void (asked === 1 ? d.dismiss() : d.accept())
  }
  window.on('dialog', onDialog)
  await unused.locator('.sidebar-chat-remove').click()
  await expect(rows).toHaveCount(before - 1)
  expect(asked).toBe(0)

  // A used one asks; "no" keeps it, "yes" deletes it.
  await used.hover()
  await used.locator('.sidebar-chat-remove').click()
  await window.waitForTimeout(400)
  expect(asked).toBe(1)
  await expect(used).toHaveCount(1)
  await used.hover()
  await used.locator('.sidebar-chat-remove').click()
  await expect(used).toHaveCount(0)
  expect(asked).toBe(2)
  window.off('dialog', onDialog)
})

test('a chat can be marked unread, and stays so until it is opened', async () => {
  const toggle = window.locator('.sidebar-chats-toggle')
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  const newChat = window.locator('.sidebar-chats-head button[aria-label="New chat"]')
  await newChat.click()
  await newChat.click()
  const rows = window.locator('.sidebar-chats .sidebar-chat-row')
  await expect.poll(() => rows.count(), { timeout: 10_000 }).toBeGreaterThanOrEqual(2)
  // The one that is NOT on screen (the second New chat is the open one).
  const target = rows.nth(1)
  const id = (await target.getAttribute('data-chat-id'))!
  const row = window.locator(`.sidebar-chat-row[data-chat-id="${id}"]`)
  await expect(row.locator('.sidebar-chat-dot.unread')).toHaveCount(0)
  // What the chat menu's "Mark as unread" sends.
  const mark = (unread: boolean): Promise<void> =>
    app.evaluate(
      ({ BrowserWindow }, p) => BrowserWindow.getAllWindows()[0].webContents.send('chat:mark', p),
      { chatId: id, unread }
    )
  await mark(true)
  await expect(row.locator('.sidebar-chat-dot.unread')).toHaveCount(1)
  // Still unread after a restart of the window.
  await window.reload()
  await window.waitForSelector('.sidebar-chats .sidebar-chat-row', { timeout: 20_000 })
  await expect(row.locator('.sidebar-chat-dot.unread')).toHaveCount(1)
  // "Mark as read" clears it again…
  await mark(false)
  await expect(row.locator('.sidebar-chat-dot.unread')).toHaveCount(0)
  // …and so does opening it.
  await mark(true)
  await expect(row.locator('.sidebar-chat-dot.unread')).toHaveCount(1)
  await row.click()
  await expect(row.locator('.sidebar-chat-dot.unread')).toHaveCount(0)
})
