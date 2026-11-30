import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * The sidebar's Conductor section on a COPY of the user's real stores (COVE_PERF_DATA = a folder
 * holding copies of cove.db and transcripts.sqlite; cloned again per run, so the copy stays as it
 * was). SIDEBAR_SHOTS=<folder> saves crops of the section, light and dark, at the default and the
 * narrow sidebar width; SIDEBAR_TAG names them (before / after); COVE_APP_OUT runs another build.
 *
 * After the real rows it swaps the overview for edge cases on the user's own project icons (long
 * names, 0 agents, all needs you, all done, every state at once, 12 projects) by replacing the
 * `conductor:overview` handler in main. Opt-in; spawns nothing.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SIDEBAR_SHOTS
const TAG = process.env.SIDEBAR_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

const FAKE = `#!${process.execPath}
const [cmd, sub] = process.argv.slice(2)
if (cmd === '--version') { console.log('2.1.314 (Claude Code)'); process.exit(0) }
if (cmd === 'auth' && sub === 'status') { console.log(JSON.stringify({ loggedIn: true, email: 'e2e@example.com', subscriptionType: 'max' })); process.exit(0) }
process.exit(0)
`

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SIDEBAR_SHOTS')

test('real data: the sidebar Conductor rows', async () => {
  test.setTimeout(300_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-scr-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  const fake = mkdtempSync(join(tmpdir(), 'cove-scr-fake-'))
  writeFileSync(join(fake, 'claude'), FAKE)
  chmodSync(join(fake, 'claude'), 0o755)
  const app = await electron.launch({
    args: [join(APP_OUT, 'main', 'index.js')],
    env: {
      ...process.env,
      COVE_USER_DATA: data,
      COVE_E2E_CLAUDE_BIN: join(fake, 'claude'),
      NODE_ENV: 'production'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
      localStorage.setItem('cove.sidebarCollapsed', '0')
    })
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(1440, 900)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { timeout: 60_000 })
    const section = page.getByTestId('sidebar-conductor')
    const rows = page.getByTestId('sidebar-conductor-row')
    await expect(rows.first()).toBeVisible({ timeout: 60_000 })
    // Project icons are found one at a time: let them all arrive.
    await page.waitForTimeout(4000)
    mkdirSync(OUT!, { recursive: true })

    // The whole window, then the section cut out of it (sips): the same pixels a person sees.
    const crop = async (path: string): Promise<void> => {
      const box = (await section.boundingBox())!
      const scale = await page.evaluate(() => devicePixelRatio)
      await page.screenshot({ path })
      const r = (n: number): string => String(Math.round(n * scale))
      execFileSync('sips', [
        '-c',
        r(box.height),
        r(box.width),
        '--cropOffset',
        r(box.y),
        r(box.x),
        path
      ])
    }
    const shoot = async (name: string): Promise<void> => {
      for (const width of [244, 196])
        for (const dark of [false, true]) {
          await page.evaluate(
            ([d, w]) => {
              document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
              document.documentElement.style.setProperty('--sidebar-width', `${w}px`)
            },
            [dark, width] as [boolean, number]
          )
          // The sidebar is see-through (vibrancy): give it the backdrop the window has.
          const style = await page.addStyleTag({
            content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
          })
          await page.mouse.move(900, 600)
          // The real store keeps main busy: wait until the section has its new width and two
          // frames went by, so the crop is never a frame mid-change.
          let last = -1
          await expect
            .poll(
              async () => {
                const w = Math.round((await section.boundingBox())?.width ?? 0)
                const same = w === last
                last = w
                return same
              },
              { timeout: 10_000, intervals: [300] }
            )
            .toBe(true)
          await page.waitForTimeout(1500)
          await page.evaluate(
            () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
          )
          await page.screenshot({ path: join(OUT!, `${TAG}-${name}-window.png`) })
          await crop(join(OUT!, `${TAG}-${name}-${width}-${dark ? 'dark' : 'light'}.png`))
          await style.evaluate((el) => el.remove())
        }
      // No row's line spills, whatever the width (checked at the narrow one, the last above).
      const spill = await page
        .getByTestId('sidebar-conductor-count')
        .evaluateAll(
          (els) =>
            els.filter(
              (e) =>
                e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow !== 'ellipsis'
            ).length
        )
      console.log(name, 'rows whose line spills at the narrow width:', spill)
      if (TAG !== 'before') expect(spill).toBe(0)
      const heights = await rows.evaluateAll((els) =>
        els.map((e) => Math.round(e.getBoundingClientRect().height))
      )
      expect(new Set(heights).size).toBe(1)
      const tiles = await page
        .locator('[data-testid=sidebar-conductor-row] .sidebar-conductor-icon')
        .evaluateAll((els) =>
          els.map((e) => {
            const r = e.getBoundingClientRect()
            return `${Math.round(r.width)}x${Math.round(r.height)}`
          })
        )
      console.log(name, 'tiles', tiles.join(' '))
      expect(new Set(tiles).size).toBe(1)
      for (const r of await rows.all())
        console.log(
          ' ',
          (await r.locator('.sidebar-conductor-name').textContent())?.padEnd(30),
          '|',
          await r.getByTestId('sidebar-conductor-count').textContent(),
          '|',
          await r.getByTestId('sidebar-conductor-total').textContent()
        )
    }

    // The sidebar eases to a new width: settle once at the first width before any picture.
    await page.evaluate(() =>
      document.documentElement.style.setProperty('--sidebar-width', '244px')
    )
    await page.waitForTimeout(2500)
    const fakeOverview = async (list: object[]): Promise<void> => {
      await app.evaluate(({ ipcMain }, l) => {
        ipcMain.removeHandler('conductor:overview')
        ipcMain.handle('conductor:overview', () => l)
      }, list)
      await page.reload()
      await page.waitForSelector('.sidebar', { timeout: 60_000 })
      await expect(rows).toHaveCount(list.length, { timeout: 30_000 })
      await page.waitForTimeout(3000)
    }
    await shoot('real')

    // Hover and selected on the real rows.
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'light')
      document.documentElement.style.setProperty('--sidebar-width', '244px')
    })
    await rows.nth(1).click()
    await expect(page.getByTestId('conductor-panel')).toBeVisible({ timeout: 30_000 })
    await rows.nth(2).hover()
    await page.waitForTimeout(350)
    for (const dark of [false, true]) {
      await page.evaluate(
        (d) => document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light'),
        dark
      )
      const style = await page.addStyleTag({
        content: `.sidebar{background:${dark ? '#26272e' : '#ececef'}!important}`
      })
      await page.waitForTimeout(300)
      await crop(join(OUT!, `${TAG}-selected-hover-${dark ? 'dark' : 'light'}.png`))
      await style.evaluate((el) => el.remove())
    }

    // Edge cases, on the user's own projects' icons (wide, square, transparent, dark ones).
    const ids = await page.evaluate(async () => {
      const tree = await window.cove.storeTree()
      const byPath: Record<string, string> = {}
      for (const w of tree.flatMap((g) => g.workspaces)) byPath[w.path] = w.id
      return byPath
    })
    const H = '/Users/pungme/HOBBY/'
    const pick = (p: string): string => ids[H + p] ?? Object.values(ids)[0]
    const mk = (
      p: string,
      name: string,
      c: { needsYou?: number; working?: number; waiting?: number; later?: number; done?: number }
    ): object => {
      const total =
        (c.needsYou ?? 0) + (c.working ?? 0) + (c.waiting ?? 0) + (c.later ?? 0) + (c.done ?? 0)
      return {
        workspaceId: pick(p),
        name,
        mainChatId: 'none',
        total,
        needsYou: c.needsYou ?? 0,
        working: c.working ?? 0,
        waiting: c.waiting ?? 0,
        later: c.later ?? 0,
        idle: 0,
        done: c.done ?? 0
      }
    }
    const edge = [
      mk('supercut', 'supercut', { waiting: 11, done: 3 }),
      mk('levantto', 'levantto', { needsYou: 1, working: 3, later: 1, waiting: 13, done: 2 }),
      mk('superdoc', 'a-very-long-project-name-that-keeps-going-and-going', {
        working: 2,
        waiting: 4
      }),
      mk('GrammarKeyboardAI', 'GrammarKeyboardAI', {}),
      mk('wepush/wepush-portal', 'wepush-portal', { needsYou: 5 }),
      mk('collectai-pro', 'collectai-pro', { done: 9 }),
      mk('film-projects', 'film-projects', { working: 1 })
    ]
    const many = [
      ...edge,
      mk('superagent', 'superagent', { working: 1, waiting: 1, done: 2 }),
      mk('wepush', 'wepush', { needsYou: 1, working: 1, waiting: 13, done: 2 }),
      mk('mff-landingpage', 'mff-landingpage', { needsYou: 2, waiting: 5, done: 1 }),
      mk('splitlist', 'splitlist', { waiting: 2 }),
      mk('walletapp', 'walletapp', { done: 1 })
    ]
    await fakeOverview(edge)
    await shoot('edge')
    await fakeOverview(many)
    await shoot('many')
  } finally {
    await app.close()
    rmSync(data, { recursive: true, force: true })
    rmSync(fake, { recursive: true, force: true })
  }
})
