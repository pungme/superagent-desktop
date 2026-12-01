import { test, expect, _electron as electron, type Page } from '@playwright/test'
import { join } from 'path'
import { execFileSync } from 'child_process'
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync, chmodSync } from 'fs'
import { tmpdir } from 'os'

/**
 * The Conductor chat card's header names its project (2026-12-01: with several Conductors open the
 * card read only "Conductor"), on a CLONE of the user's real stores. COVE_PERF_DATA = a folder with
 * copies of cove.db and transcripts.sqlite; the spec clones it (cp -c) and renames
 * MAINHEAD_LONG_FROM (default film-projects) to a long name in the clone, so a long name is checked
 * too. MAINHEAD_PROJECTS = the Conductors to open (comma-separated names). MAINHEAD_SHOTS=<folder>
 * saves light and dark at 1440 and 900 wide and with an agent opened; MAINHEAD_TAG names them
 * (before / after). COVE_APP_OUT points at an older build's `out` (inside app/) for the before run,
 * which only takes pictures (MAINHEAD_BEFORE=1). Launched through quiet-launch.cjs: no native
 * dialog can reach the screen. Spawns nothing (a stand-in claude).
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.MAINHEAD_SHOTS
const TAG = process.env.MAINHEAD_TAG ?? 'after'
const BEFORE = process.env.MAINHEAD_BEFORE === '1'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const LONG_FROM = process.env.MAINHEAD_LONG_FROM ?? 'film-projects'
const LONG = 'film-projects-archive-festival-submissions-and-press-kits-2026'
const PROJECTS = (process.env.MAINHEAD_PROJECTS ?? `supercut,wepush,superagent,${LONG}`).split(',')

const FAKE = `#!${process.execPath}
const args = process.argv.slice(2)
const [cmd, sub] = args
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA, 'set COVE_PERF_DATA')

type Head = {
  text: string
  name: string | null
  icon: { w: number; h: number; kind: string } | null
  nameBox: { w: number; scrollW: number } | null
  menu: boolean
  toolbar: string
}

async function head(page: Page): Promise<Head | null> {
  return page.evaluate(() => {
    const el = [...document.querySelectorAll<HTMLElement>('[data-testid=conductor-mainhead]')].find(
      (e) => e.offsetParent !== null
    )
    if (!el) return null
    const icon = el.querySelector<HTMLElement>('.project-tile')
    const name = el.querySelector<HTMLElement>('.cd-mainhead-name')
    const bar = [...document.querySelectorAll<HTMLElement>('.workspace-toolbar')].find(
      (b) => b.offsetParent !== null
    )
    return {
      text: el.innerText.replace(/\s+/g, ' ').trim(),
      name: name?.innerText ?? null,
      icon: icon
        ? {
            w: Math.round(icon.getBoundingClientRect().width),
            h: Math.round(icon.getBoundingClientRect().height),
            kind: icon.dataset.fit ?? ''
          }
        : null,
      nameBox: name ? { w: name.clientWidth, scrollW: name.scrollWidth } : null,
      menu: !!el.querySelector('[data-testid=crumb-conductor]'),
      toolbar: bar
        ? [...bar.querySelectorAll<HTMLElement>('.workspace-title, .workspace-conductor')]
            .filter((x) => x.offsetParent !== null)
            .map((x) => x.innerText.trim())
            .join(' | ')
        : ''
    }
  })
}

test('real data: the Conductor card header shows the project icon and name', async () => {
  test.setTimeout(300_000)
  const tmp = mkdtempSync(join(tmpdir(), 'cove-mainhead-'))
  const data = join(tmp, 'data')
  mkdirSync(data)
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  execFileSync('sqlite3', [
    join(data, 'cove.db'),
    `update workspaces set name='${LONG}' where name='${LONG_FROM}'`
  ])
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
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    const size = (w: number, h: number): Promise<void> =>
      app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h),
        [w, h]
      )
    await size(1440, 900)
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 90_000 })
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 30_000 })

    const theme = (dark: boolean): Promise<void> =>
      page.evaluate((d) => {
        // The page's palette and the window's own (the sidebar's vibrancy), as Settings does.
        document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
        window.cove.setTheme?.(d ? 'dark' : 'light')
      }, dark)
    const shoot = async (name: string): Promise<void> => {
      if (!OUT) return
      mkdirSync(OUT, { recursive: true })
      for (const dark of [false, true]) {
        await theme(dark)
        await page.waitForTimeout(350)
        await page.screenshot({ path: join(OUT, `${TAG}-${name}-${dark ? 'dark' : 'light'}.png`) })
      }
      await theme(false)
    }
    const open = async (name: string): Promise<void> => {
      // The sidebar may have folded away for room at a narrow width: open it by the API instead.
      const row = rows.filter({ has: page.locator('.sidebar-conductor-name', { hasText: name }) })
      if (await row.first().isVisible()) {
        await row.first().locator('.sidebar-conductor-name').click()
      }
      await expect(page.locator('[data-testid=conductor-panel]:visible')).toHaveCount(1, {
        timeout: 30_000
      })
      await page.waitForTimeout(1200)
    }

    const seen: Record<string, Head | null> = {}
    for (const p of PROJECTS) {
      await open(p)
      const h = await head(page)
      seen[p] = h
      console.log(`MAINHEAD ${TAG} ${p}`, JSON.stringify(h))
      if (!BEFORE) {
        expect(h, `${p}: a header`).not.toBeNull()
        expect(h!.name, `${p}: names the project`).toBe(p)
        expect(h!.text).toContain('Conductor')
        expect(h!.icon, `${p}: an icon`).not.toBeNull()
        expect(h!.icon!.w).toBeGreaterThanOrEqual(14)
        expect(h!.icon!.w).toBeLessThanOrEqual(20)
        expect(h!.menu, `${p}: the Conductor menu is on the title`).toBe(true)
        // Said once on screen: the toolbar keeps the project, not a second "Conductor".
        expect(h!.toolbar).not.toContain('Conductor')
      }
      await shoot(`1440-${p.slice(0, 24)}`)
    }
    if (!BEFORE) {
      const kinds = new Set(Object.values(seen).map((h) => h?.icon?.kind))
      console.log('MAINHEAD icon kinds', [...kinds])
      // A long name is cut with an ellipsis at narrow widths (checked below), never wraps.
    }

    // Narrow: the long name, then a short one.
    for (const w of [1100, 900]) {
      await size(w, 900)
      await page.waitForTimeout(800)
      const h = await head(page)
      console.log(`MAINHEAD ${TAG} ${w} long`, JSON.stringify(h))
      if (!BEFORE && w === 900) {
        expect(h!.nameBox!.scrollW, 'the long name is truncated').toBeGreaterThan(h!.nameBox!.w)
      }
      await shoot(`${w}-long`)
    }
    await size(1440, 900)
    await page.waitForTimeout(600)

    // The menu on the title still opens Remove Conductor and friends.
    await open(PROJECTS[0])
    if (!BEFORE) {
      const trigger = page.locator('[data-testid=crumb-conductor]:visible')
      await expect(trigger).toHaveCount(1)
      await trigger.click()
      await expect(
        page.locator('.ctx-menu, [role=menu]').filter({ hasText: 'Remove Conductor' }).first()
      ).toBeVisible({
        timeout: 5000
      })
      if (OUT) await page.screenshot({ path: join(OUT, `${TAG}-menu-light.png`) })
      await page.keyboard.press('Escape')
    }

    // An agent opened beside Main (#240's one-card header): the project is not said three times.
    const card = page.locator('[data-testid=conductor-panel]:visible .cr .cr-open').first()
    if (await card.count()) {
      await card.click()
      await page.waitForTimeout(1500)
      console.log(`MAINHEAD ${TAG} opened`, JSON.stringify(await head(page)))
      await shoot('1440-agent-open')
      await size(1100, 900)
      await page.waitForTimeout(2500)
      console.log(
        'MAINHEAD scrolled sideways',
        JSON.stringify(
          await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>('*')]
              .filter((e) => e.scrollLeft > 0)
              .map((e) => `${e.tagName}.${e.className}`.slice(0, 80) + ` ${e.scrollLeft}`)
          )
        )
      )
      await shoot('1100-agent-open')
    }
  } finally {
    await app.close()
  }
})
