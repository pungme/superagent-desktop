import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The workspace switcher at the top left of the sidebar, like a profile (the person's pick, 2026-12-22),
 * on a CLONE of the person's real stores (COVE_PERF_DATA, never the live files). WS_SHOTS=<folder> saves
 * light and dark pictures. Checks: it sits under the window buttons and clears them; icon, name, project
 * count; click and keyboard switching; one, two and nine workspaces, a long name; 220px and hidden
 * sidebar (the icon beside the show-sidebar arrow opens the same menu); full-screen-sized window; the
 * usage foot on its own. Every agent CLI is a stand-in that exits, so the copy's agents never wake.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.WS_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
test.skip(!DATA, 'set COVE_PERF_DATA')

const SWITCH = '[data-testid=workspace-switcher]'
const COMPACT = '[data-testid=workspace-switcher-compact]'
const NAME = '[data-testid=workspace-name]'
const MENU = '[data-testid=workspace-menu]'
const LONG = 'Film festival submissions and distribution'

test('real data: the workspace switcher is a profile at the top left', async () => {
  test.setTimeout(420_000)
  const home = mkdtempSync(join(tmpdir(), 'cove-wsprofile-'))
  const data = join(home, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = join(home, '.local', 'bin')
  mkdirSync(fake, { recursive: true })
  for (const b of ['claude', 'codex', 'agy', 'gemini']) {
    writeFileSync(join(fake, b), '#!/bin/sh\nexit 1\n')
    chmodSync(join(fake, b), 0o755)
  }
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      HOME: home,
      PATH: `${fake}:${process.env.PATH}`,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      COVE_E2E_AGY_BIN: join(fake, 'agy'),
      NODE_ENV: 'production'
    }
  })
  const page: Page = await app.firstWindow()
  // A page capture has neither the sidebar's vibrancy nor macOS's own window buttons: draw both where
  // they are (main's trafficLightPosition 18,18), for the pictures only.
  const dress = (dark: boolean): Promise<void> =>
    page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      document.getElementById('shot-dress')?.remove()
      const el = document.createElement('div')
      el.id = 'shot-dress'
      el.innerHTML =
        `<style>.sidebar,body{background:${d ? '#26272e' : '#ececef'}!important}</style>` +
        ['#ff5f57', '#febc2e', '#28c840']
          .map(
            (c, i) =>
              `<i style="position:fixed;z-index:9999;pointer-events:none;left:${18 + i * 20}px;top:19px;width:12px;height:12px;border-radius:50%;background:${c}"></i>`
          )
          .join('')
      document.body.appendChild(el)
    }, dark)
  const shoot = async (name: string, whole = false): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const dark of [false, true]) {
      await dress(dark)
      await page.waitForTimeout(400)
      const path = join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`)
      const box = (await page.locator('.sidebar').boundingBox())!
      await page.screenshot(
        whole ? { path } : { path, clip: { x: 0, y: 0, width: box.x + box.width, height: 900 } }
      )
    }
    await dress(false)
  }
  const size = (w: number, h: number): Promise<void> =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
      [w, h]
    )
  const active = (): Promise<string> =>
    page.evaluate(() => window.cove.spacesList().then((s) => s.active))
  const ready = async (): Promise<void> => {
    await expect(page.locator(SWITCH)).toBeVisible({ timeout: 90_000 })
    await expect(
      page.locator(`${SWITCH} [data-kind=image], ${SWITCH} [data-kind=letters]`)
    ).toBeVisible({ timeout: 60_000 })
  }
  /** Under the window buttons, above the list, whole inside the sidebar. */
  const place = async (): Promise<void> => {
    const b = (await page.locator(SWITCH).boundingBox())!
    const side = (await page.locator('.sidebar').boundingBox())!
    const list = (await page.locator('.sidebar-scroll').first().boundingBox())!
    expect(b.y).toBeGreaterThanOrEqual(36) // the buttons end at y 31
    expect(b.y).toBeLessThan(60)
    expect(b.x).toBeGreaterThanOrEqual(side.x)
    expect(b.x + b.width).toBeLessThanOrEqual(side.x + side.width)
    expect(b.y + b.height).toBeLessThanOrEqual(list.y + 1)
  }
  try {
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await size(1440, 900)
    await page.reload()
    await ready()
    const start = await page.evaluate(() => window.cove.spacesList())
    const first = start.spaces.find((s) => s.id === start.active)!
    const other = start.spaces.find((s) => s.id !== start.active)!

    // The person's own workspaces: icon, name, how many projects; usage alone at the foot.
    await place()
    await expect(page.locator(NAME)).toHaveText(first.name)
    const shown = await page.evaluate(async () =>
      (await window.cove.storeTree()).reduce(
        (n, g) => n + g.workspaces.filter((w) => w.kind === 'app').length,
        0
      )
    )
    await expect(page.locator(SWITCH)).toContainText(`${shown} project`)
    await expect(page.locator('[data-testid=sidebar-dock] .usage-footer-btn')).toBeVisible()
    await expect(page.locator(`[data-testid=sidebar-dock] ${SWITCH}`)).toHaveCount(0)
    await page.waitForTimeout(3000)
    await shoot('final-closed')
    await shoot('final-window', true)

    // Click: the menu opens under the button, whole on screen, and a pick switches.
    await page.locator(SWITCH).click()
    await expect(page.locator(MENU)).toBeVisible()
    const m = (await page.locator(MENU).boundingBox())!
    const b = (await page.locator(SWITCH).boundingBox())!
    expect(m.y).toBeGreaterThanOrEqual(b.y + b.height)
    await expect(page.getByRole('menuitemradio')).toHaveCount(start.spaces.length)
    await shoot('final-open')
    await page.getByRole('menuitemradio', { name: other.name, exact: true }).click()
    await expect(page.locator(MENU)).toHaveCount(0)
    await expect(page.locator(NAME)).toHaveText(other.name)
    await expect.poll(active).toBe(other.id)
    await page.waitForTimeout(1500)
    await shoot('final-other')

    // Keyboard alone: ArrowDown opens on the current one, arrows walk, Enter switches, Escape closes
    // and gives the button the keyboard back.
    await page.locator(SWITCH).focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitemradio', { name: other.name, exact: true })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.locator(MENU)).toHaveCount(0)
    await expect(page.locator(SWITCH)).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Home')
    await expect(page.getByRole('menuitemradio').first()).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(active).toBe(start.spaces[0].id)

    // Nine workspaces, one with a long name: the list scrolls, New stays in reach, the menu fits.
    for (const n of ['Work', 'Hobby', LONG, 'Music', 'Teaching', 'Research', 'House'])
      await page.evaluate((x) => window.cove.spacesCreate(x, false), n)
    await page.locator(SWITCH).click()
    await expect(page.getByRole('menuitemradio')).toHaveCount(start.spaces.length + 7)
    await expect(page.getByRole('menuitem', { name: /New workspace/ })).toBeInViewport()
    const many = (await page.locator(MENU).boundingBox())!
    expect(many.y + many.height).toBeLessThan(900)
    await shoot('final-many-open')
    // Rename and Delete under a row, the last one included.
    await page.getByRole('menuitemradio', { name: 'House', exact: true }).hover()
    await page.getByRole('button', { name: 'More for House' }).click()
    await expect(page.getByRole('menuitem', { name: 'Delete…' })).toBeInViewport({ ratio: 1 })
    await shoot('final-row-actions')
    await page.getByRole('menuitem', { name: 'Rename…', exact: true }).click()
    await page.getByRole('textbox', { name: 'Workspace name' }).fill('Home')
    await page.keyboard.press('Enter')
    await expect
      .poll(() =>
        page.evaluate(() => window.cove.spacesList().then((s) => s.spaces.map((x) => x.name)))
      )
      .toContain('Home')

    // An empty workspace with a long name, then the narrowest sidebar.
    await page.locator(SWITCH).click()
    await page.getByRole('menuitemradio', { name: LONG, exact: true }).click()
    await expect(page.locator(NAME)).toHaveText(LONG)
    await expect(page.locator(SWITCH)).toContainText('No projects yet')
    await page.evaluate(() => localStorage.setItem('cove.sidebarWidth', '220'))
    await page.reload()
    await ready()
    await place()
    expect((await page.locator(NAME).boundingBox())!.width).toBeGreaterThan(100)
    await shoot('final-narrow')
    await page.evaluate((id) => window.cove.spacesSwitch(id), first.id)
    await page.evaluate(() => localStorage.removeItem('cove.sidebarWidth'))
    await page.reload()
    await ready()

    // Hidden sidebar: the workspace's icon stands beside the arrow, clear of the window buttons and of
    // the project's toolbar, and opens the same menu.
    await expect(page.locator(COMPACT)).toHaveCount(0)
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('cove:toggle-sidebar')))
    await expect(page.locator(COMPACT)).toBeVisible()
    await page.waitForTimeout(1200)
    const c = (await page.locator(COMPACT).boundingBox())!
    const arrow = (await page.locator('.sidebar-show').boundingBox())!
    expect(arrow.x).toBeGreaterThan(70)
    expect(c.x).toBeGreaterThanOrEqual(arrow.x + arrow.width)
    const bar = await page.locator('.workspace-toolbar:visible').first().boundingBox()
    if (bar) expect(bar.x).toBeGreaterThanOrEqual(c.x + c.width)
    await shoot('final-hidden', true)
    await page.locator(COMPACT).click()
    await expect(page.locator(MENU)).toBeVisible()
    // Nothing on the desk lies over the menu.
    const onTop = await page
      .getByRole('menuitemradio')
      .first()
      .evaluate((el) => {
        const r = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
      })
    expect(onTop).toBe(true)
    await shoot('final-hidden-open', true)
    await page.getByRole('menuitemradio', { name: other.name, exact: true }).click()
    await expect.poll(active).toBe(other.id)
    await page.locator('.sidebar-show').click()
    await expect(page.locator(COMPACT)).toHaveCount(0)
    await expect(page.locator(NAME)).toHaveText(other.name)

    // One workspace: still a profile, Delete is not offered.
    await page.evaluate(async () => {
      const s = await window.cove.spacesList()
      for (const x of s.spaces) if (x.id !== s.active) await window.cove.spacesDelete(x.id)
    })
    await page.locator(SWITCH).click()
    await expect(page.getByRole('menuitemradio')).toHaveCount(1)
    await page.getByRole('menuitemradio').first().hover()
    await page.locator(MENU).getByRole('button', { name: /^More for/ }).click()
    await expect(page.getByRole('menuitem', { name: 'Delete…' })).toHaveCount(0)
    await shoot('final-one')
  } finally {
    await app.close()
  }
})
