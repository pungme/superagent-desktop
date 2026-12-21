import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The workspace avatars at the top of the sidebar, on a CLONE of the person's real stores
 * (COVE_PERF_DATA, never the live files). WS_SHOTS=<folder> saves light and dark pictures, wide and
 * narrow. Checks: one circle per workspace, named for screen readers, exactly one selected; two
 * workspaces with the same initial never wear the same letters; one click switches; arrow keys move
 * between circles and Enter switches; the name button still opens the menu (new, rename, delete).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.WS_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const FAKE = `#!${process.execPath}
const a = process.argv.slice(2)
if (a[0] === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (a[0] === 'auth' && a[1] === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`
test.skip(!DATA, 'set COVE_PERF_DATA')

const SWITCH = '[data-testid=workspace-switcher]'
const AVATAR = '[data-testid=workspace-avatar]'
const LONG = 'Film festival submissions and distribution'

test('real data: workspace avatars switch in one click, are named, and never look alike', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-wsavatars-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  writeFileSync(join(tmp, 'claude'), FAKE)
  chmodSync(join(tmp, 'claude'), 0o755)
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry],
    env: {
      ...process.env,
      COVE_E2E_QUIET: '1',
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(tmp, 'claude'),
      NODE_ENV: 'production'
    }
  })
  const page: Page = await app.firstWindow()
  // The window has no vibrancy behind it in a quiet run: paint the sidebar the colour macOS gives it.
  const theme = (dark: boolean): Promise<void> =>
    page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      let st = document.getElementById('ws-backdrop')
      if (!st) {
        st = document.createElement('style')
        st.id = 'ws-backdrop'
        document.head.appendChild(st)
      }
      st.textContent = `.sidebar{background:${d ? '#26272e' : '#ececef'}!important}`
    }, dark)
  const shoot = async (name: string): Promise<void> => {
    if (!OUT) return
    mkdirSync(OUT, { recursive: true })
    for (const dark of [false, true]) {
      await theme(dark)
      await page.waitForTimeout(350)
      await page.screenshot({ path: join(OUT, `${name}-${dark ? 'dark' : 'light'}.png`) })
      const box = await page.locator('.sidebar').boundingBox()
      if (box)
        await page.screenshot({
          path: join(OUT, `${name}-foot-${dark ? 'dark' : 'light'}.png`),
          clip: {
            x: box.x,
            y: box.y + Math.max(0, box.height - 320),
            width: box.width,
            height: Math.min(320, box.height)
          }
        })
    }
    await theme(false)
  }
  const size = (w: number, h: number): Promise<void> =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
      [w, h]
    )
  try {
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    await expect(page.locator(SWITCH)).toBeVisible({ timeout: 30_000 })

    // The person's own workspaces, plus ones that clash on the first letter and a long name.
    const before = await page.evaluate(() => window.cove.spacesList())
    console.log('SPACES BEFORE', before.spaces.map((s) => s.name).join(' | '))
    const have = new Set(before.spaces.map((s) => s.name))
    for (const n of ['Work', 'Hobby', LONG])
      if (!have.has(n)) await page.evaluate((x) => window.cove.spacesCreate(x, false), n)
    if (!have.has('WePush')) await page.evaluate(() => window.cove.spacesCreate('WePush', false))
    const st = await page.evaluate(() => window.cove.spacesList())

    // One circle per workspace, each named, exactly one selected (the one on screen).
    await expect(page.locator(AVATAR)).toHaveCount(st.spaces.length)
    for (const s of st.spaces)
      await expect(page.getByRole('radio', { name: s.name, exact: true })).toBeVisible()
    await expect(page.locator(`${AVATAR}[aria-checked=true]`)).toHaveCount(1)
    await expect(page.locator(`${AVATAR}[aria-checked=true]`)).toHaveAttribute(
      'data-space',
      st.active
    )

    // The Mac's icons have arrived (the new, empty workspaces wear coloured letters).
    await expect(
      page.getByRole('radio', { name: 'Work', exact: true }).locator('[data-kind=letters]')
    ).toBeVisible({ timeout: 30_000 })
    // Default wears the Superagent app icon, not a letter ("default should be the icon").
    const def = page.locator(`${AVATAR}[data-space=default] [data-testid=space-icon]`)
    await expect(def).toHaveAttribute('data-kind', 'image')
    expect(await def.getAttribute('src')).toMatch(/^data:image\/png;base64,/)
    await expect(page.locator(`${AVATAR}[data-space=default]`)).toHaveAttribute(
      'aria-label',
      'Default'
    )
    // At the foot of the sidebar, right above usage ("move this to the bottom… above the usage"),
    // the whole row in view and one line with the name.
    const foot = async (): Promise<void> => {
      const bar = (await page.locator('.ws-switch').boundingBox())!
      const use = (await page.locator('.sidebar-footer').boundingBox())!
      const side = (await page.locator('.sidebar').boundingBox())!
      expect(bar.y + bar.height).toBeLessThanOrEqual(use.y + 1)
      expect(use.y - (bar.y + bar.height)).toBeLessThan(12)
      expect(use.y + use.height).toBeLessThanOrEqual(side.y + side.height + 1)
      // One sticky panel holds both, pinned to the bottom ("its own nice sticky bottom"), and the first
      // circle and the usage logo sit on one column.
      const dock = (await page.locator('[data-testid=sidebar-dock]').boundingBox())!
      expect(bar.y).toBeGreaterThanOrEqual(dock.y)
      expect(use.y + use.height).toBeLessThanOrEqual(dock.y + dock.height + 1)
      expect(side.y + side.height - (dock.y + dock.height)).toBeLessThan(16)
      const circle = (await page.locator(AVATAR).first().boundingBox())!
      const logo = await page.locator('.usage-footer-btn > :first-child').boundingBox()
      if (logo && circle.x > dock.x) expect(Math.abs(logo.x - circle.x)).toBeLessThan(6)
      const name = (await page.locator(SWITCH).boundingBox())!
      const first = (await page.locator(AVATAR).first().boundingBox())!
      expect(Math.abs(name.y + name.height / 2 - (first.y + first.height / 2))).toBeLessThan(2)
    }
    await foot()
    // No two circles wear the same letters (WePush and Work both start with W).
    await expect
      .poll(
        async () => {
          const t = await page
            .locator(`${AVATAR} [data-kind=letters], ${AVATAR} [data-kind=neutral]`)
            .allInnerTexts()
          return t.length === new Set(t).size && t.length > 0
        },
        { timeout: 30_000 }
      )
      .toBe(true)
    console.log(
      'LETTERS',
      (
        await page
          .locator(`${AVATAR} [data-testid=space-icon]`)
          .evaluateAll((els) =>
            els.map(
              (e) =>
                `${e.closest('button')?.getAttribute('aria-label')}=${e.getAttribute('data-kind')}:${(e as HTMLElement).innerText}`
            )
          )
      ).join(' | ')
    )
    await shoot('ws-avatars-wide')

    // One click switches: the ring moves, the name follows, the Mac's active workspace changes.
    const hobby = st.spaces.find((s) => s.name === 'Hobby')!
    await page.getByRole('radio', { name: 'Hobby', exact: true }).click()
    await expect(page.getByRole('radio', { name: 'Hobby', exact: true })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    await expect(page.locator(SWITCH)).toHaveText('Hobby')
    await expect
      .poll(() => page.evaluate(() => window.cove.spacesList().then((x) => x.active)))
      .toBe(hobby.id)

    // Keyboard: Tab lands on the selected circle, arrows move, Enter switches.
    await page.getByRole('radio', { name: 'Hobby', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    const focused = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
    expect(focused).not.toBe('Hobby')
    await page.keyboard.press('Enter')
    await expect(page.locator(SWITCH)).toHaveText(focused!)

    // A long name: the circle row stays, the name truncates, the full name is on the circle.
    await page.getByRole('radio', { name: LONG, exact: true }).click()
    await expect(page.locator(SWITCH)).toHaveText(LONG)
    await shoot('ws-avatars-long')

    // The narrowest sidebar: the circles give way first (the row scrolls, the cut edge fades), the
    // selected one stays in view and the name keeps room to be read.
    await page.evaluate(() => localStorage.setItem('cove.sidebarWidth', '220'))
    await page.reload()
    await expect(page.locator(SWITCH)).toHaveText(LONG, { timeout: 60_000 })
    await page.waitForTimeout(600)
    await expect(page.getByRole('radio', { name: LONG, exact: true })).toBeInViewport({
      ratio: 0.9
    })
    expect((await page.locator(SWITCH).boundingBox())!.width).toBeGreaterThanOrEqual(91)
    await foot()
    await shoot('ws-avatars-narrow')
    await page.evaluate(() => localStorage.removeItem('cove.sidebarWidth'))
    await page.reload()
    await expect(page.locator(SWITCH)).toBeVisible({ timeout: 60_000 })

    // The name button still opens the menu: switch, new, rename, delete live there as before.
    await page.locator(SWITCH).click()
    await expect(page.locator('[data-testid=workspace-menu]')).toBeVisible()
    await expect(page.getByRole('menuitemradio')).toHaveCount(st.spaces.length)
    // It opens upward from the foot, whole and on screen.
    const menu = (await page.locator('[data-testid=workspace-menu]').boundingBox())!
    const sw = (await page.locator('.ws-switch').boundingBox())!
    expect(menu.y + menu.height).toBeLessThanOrEqual(sw.y + 1)
    expect(menu.y).toBeGreaterThanOrEqual(0)
    await shoot('ws-avatars-menu')
    await page.keyboard.press('Escape')

    // Back to Default, as the person left it.
    await page
      .getByRole('radio', {
        name: st.spaces.find((s) => s.id === before.active)!.name,
        exact: true
      })
      .click()
    await expect
      .poll(() => page.evaluate(() => window.cove.spacesList().then((x) => x.active)))
      .toBe(before.active)
  } finally {
    await app.close()
  }
})
