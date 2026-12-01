import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'

/**
 * Opening a project's Conductor puts the keyboard in its message box (2026-12-01: "when select the
 * conductor can we default to text box focus please"): from the sidebar, switching to another
 * project's Conductor, coming back from an opened agent. A field the person is typing in keeps
 * its focus, and a re-render or a push does not move it.
 */

const composer = (page: Page): ReturnType<Page['locator']> =>
  page.locator('[data-conductor-main] textarea.easy-input').filter({ visible: true })

/** The textarea of the Conductor on screen, read in the page. */
const focusedIsConductorComposer = (page: Page): Promise<boolean> =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null
    return !!a && a.matches('textarea.easy-input') && !!a.closest('[data-conductor-main]')
  })

test('the Conductor takes the keyboard when it opens, never from a field in use', async () => {
  test.setTimeout(150_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-focus-data-'))
  const projA = mkdtempSync(join(tmpdir(), 'cove-focus-a-'))
  const projB = mkdtempSync(join(tmpdir(), 'cove-focus-b-'))
  for (const p of [projA, projB]) writeFileSync(join(p, 'README.md'), '# focus\n')
  const app = await electron.launch({
    args: [join(__dirname, '..', 'out', 'main', 'index.js')],
    env: { ...process.env, COVE_USER_DATA: data, COVE_E2E_PROJECT: projA, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 20_000 })

    // Two projects, each with a Conductor of 9 agents (9+ shows the agents' search box).
    const made = await page.evaluate(async (pathB) => {
      const tree = await window.cove.storeTree()
      const group = tree[0].id
      const a = tree.flatMap((g) => g.workspaces).find((x) => x.name === 'e2e-project')!
      await window.cove.updateWorkspace(a.id, { name: 'alpha' })
      const b = (await window.cove.createWorkspace(group, 'beta', pathB)).workspaceId
      const out: { ws: string; main: string; chats: string[] }[] = []
      for (const ws of [a.id, b]) {
        const chats: string[] = []
        for (let k = 0; k < 9; k++) {
          const c = await window.cove.chatCreate(ws)
          await window.cove.chatUpdate(c, { title: `Task ${k + 1}` })
          chats.push(c)
        }
        const st = await window.cove.conductorEnable(ws, chats)
        out.push({ ws, main: st!.chatId, chats })
      }
      return out
    }, projB)

    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows).toHaveCount(2, { timeout: 15_000 })
    const rowOf = (name: string): ReturnType<Page['locator']> =>
      rows.filter({ hasText: name }).locator('.sidebar-conductor-name')

    // 1. Clicking alpha's Conductor in the sidebar: typing lands in its message box.
    await rowOf('alpha').click()
    await expect(page.getByTestId('conductor-session').filter({ visible: true })).toHaveCount(9, {
      timeout: 15_000
    })
    await expect.poll(() => focusedIsConductorComposer(page), { timeout: 5_000 }).toBe(true)
    await page.keyboard.type('hello alpha')
    await expect(composer(page)).toHaveValue('hello alpha')

    // 2. Switching to beta's Conductor keeps the keyboard in a Conductor box: beta's own.
    await rowOf('beta').click()
    await expect.poll(() => focusedIsConductorComposer(page), { timeout: 5_000 }).toBe(true)
    await expect(composer(page)).toHaveValue('')
    await page.keyboard.type('hi beta')
    await expect(composer(page)).toHaveValue('hi beta')

    // 3. Coming back from an opened agent: focus returns to the Conductor's box.
    await page
      .getByTestId('conductor-session')
      .filter({ visible: true })
      .nth(0)
      .locator('.cr-open')
      .click()
    await expect(page.getByTestId('conductor-inspector')).toBeVisible()
    // Click inside the agent's own chat, as a person would, so the keys go to it.
    await page.locator('.workspace-view.docked textarea.easy-input').first().click()
    await expect.poll(() => focusedIsConductorComposer(page)).toBe(false)
    await page.getByTestId('conductor-inspector-back').click()
    await expect(page.getByTestId('conductor-inspector')).toHaveCount(0)
    await expect.poll(() => focusedIsConductorComposer(page), { timeout: 5_000 }).toBe(true)

    // 4. Typing in the agents' search box: a push from main (a re-render) does not take it.
    const search = page.locator('.cd-search:visible')
    await search.click()
    await page.keyboard.type('Task')
    await app.evaluate(({ BrowserWindow }, ws) => {
      for (const w of BrowserWindow.getAllWindows()) {
        w.webContents.send('conductor:changed', { workspaceId: ws })
        w.webContents.send('conductor:cue', { workspaceId: ws, chatId: '', kind: 'send' })
      }
    }, made[1].ws)
    await page.waitForTimeout(600)
    await expect(search).toBeFocused()
    await expect(search).toHaveValue('Task')

    // 5. Renaming a project in the sidebar while a Conductor opens from elsewhere (the project
    //    menu's "Agents"): the rename field keeps the keyboard.
    await page.evaluate(
      (id) => window.dispatchEvent(new CustomEvent('cove:rename-project', { detail: { id } })),
      made[0].ws
    )
    const rename = page.locator('.sidebar input:focus')
    await expect(rename).toHaveCount(1, { timeout: 5_000 })
    await app.evaluate(({ BrowserWindow }, ws) => {
      for (const w of BrowserWindow.getAllWindows())
        w.webContents.send('workspace:menu-action', { action: 'open-sessions', id: ws, path: '' })
    }, made[0].ws)
    await expect(page.locator('[data-conductor-main]:visible')).toHaveCount(1)
    await page.waitForTimeout(600)
    expect(await focusedIsConductorComposer(page)).toBe(false)
    await expect(page.locator('.sidebar input:focus')).toHaveCount(1)
    await page.keyboard.press('Escape')
  } finally {
    await app.close().catch(() => undefined)
    for (const d of [data, projA, projB]) rmSync(d, { recursive: true, force: true })
  }
})
