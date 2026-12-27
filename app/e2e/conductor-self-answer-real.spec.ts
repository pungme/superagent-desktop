import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * "Answers: Off / Obvious", per Conductor (2026-12-21: off by default; "lets do it per conductor
 * please. show option at the bottom"). On a COPY of the person's real stores (COVE_PERF_DATA, cloned
 * per run): every Conductor reads Off; Answers beside Routing in the settings under one Conductor's message box switches
 * that Conductor alone to Obvious (Settings' overview shows it on, the others off), it survives a
 * reload, and goes back Off. SELF_SHOTS=<folder> saves light and dark; SELF_PROJECT picks the project.
 */
const DATA = process.env.COVE_PERF_DATA
const OUT = process.env.SELF_SHOTS
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')
const PROJECT = process.env.SELF_PROJECT ?? 'superagent'

test.skip(!DATA || !OUT, 'set COVE_PERF_DATA and SELF_SHOTS')

async function shoot(page: Page, name: string): Promise<void> {
  for (const dark of [false, true]) {
    await page.evaluate((d) => {
      document.documentElement.setAttribute('data-theme', d ? 'dark' : 'light')
      window.cove.setTheme?.(d ? 'dark' : 'light')
    }, dark)
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(OUT!, `${name}-${dark ? 'dark' : 'light'}.png`) })
  }
  await page.evaluate(() => {
    document.documentElement.setAttribute('data-theme', 'light')
    window.cove.setTheme?.('light')
  })
}

async function openConductor(page: Page): Promise<void> {
  const rows = page.getByTestId('sidebar-conductor-row')
  await expect(rows.first()).toBeVisible({ timeout: 60_000 })
  await rows.filter({ hasText: PROJECT }).first().locator('.sidebar-conductor-name').click()
  await page.waitForTimeout(1500)
  // A chat column under 900px folds the settings behind the agent's logo: open them.
  const settings = page.locator('[data-testid=chat-settings-button]:visible')
  if (!(await settings.count())) await page.locator('.easy-input-agent:visible').first().click()
  await settings.click()
  await expect(page.locator('[data-testid=setting-answers]:visible')).toHaveCount(1, {
    timeout: 30_000
  })
}

async function windowSize(app: ElectronApplication, w: number, h: number): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setSize(ww, hh),
    [w, h] as const
  )
}

test('real data: Answers is per Conductor, Off by default, switched from the message bar', async () => {
  test.setTimeout(180_000)
  const data = mkdtempSync(join(tmpdir(), 'cove-self-data-'))
  for (const f of ['cove.db', 'transcripts.sqlite'])
    execFileSync('cp', ['-c', join(DATA!, f), join(data, f)])
  mkdirSync(OUT!, { recursive: true })
  const entry = join(APP_OUT, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), entry)
  const app = await electron.launch({
    args: [entry, '--use-mock-keychain', '--password-store=basic'],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.evaluate(() => {
      localStorage.setItem('cove.onboarded', '1')
      localStorage.setItem('cove.connectionsOffered', '1')
    })
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.setSize(1440, 900)
      w.webContents.setZoomFactor(1)
    })
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await page.waitForTimeout(1500)

    // The workspace the project is in (the copy may have been taken in another one).
    await page.evaluate(async (name) => {
      const has = async (): Promise<boolean> =>
        (await window.cove.storeTree()).flatMap((g) => g.workspaces).some((x) => x.name === name)
      if (await has()) return
      for (const sp of (await window.cove.spacesList()).spaces) {
        await window.cove.spacesSwitch(sp.id)
        if (await has()) return
      }
    }, PROJECT)
    await page.waitForTimeout(800)
    // The person has since turned it on for some: the copy starts with all of them Off.
    await page.evaluate(async () => {
      for (const r of await window.cove.conductorOverview())
        await window.cove.conductorSelfAnswerSet(r.workspaceId, false)
    })
    // Every Conductor of the copy: Off.
    const all = await page.evaluate(async () => {
      const rows = await window.cove.conductorOverview()
      return Promise.all(
        rows.map(async (r) => ({
          ws: r.workspaceId,
          name: r.name,
          on: await window.cove.conductorSelfAnswerGet(r.workspaceId)
        }))
      )
    })
    console.log('SELF conductors:', all.length, 'on:', all.filter((a) => a.on).length)
    expect(all.length).toBeGreaterThanOrEqual(2)
    expect(all.every((a) => !a.on)).toBe(true)
    const mine = all.find((a) => a.name === PROJECT)!
    expect(mine).toBeTruthy()

    // Right after Routing in that Conductor's settings.
    await openConductor(page)
    const pill = page.locator('[data-testid=setting-answers]:visible')
    await expect(pill).toContainText('Answers')
    await expect(pill).toHaveAttribute('data-value', 'false')
    const next = await page.evaluate(() => {
      const r = [...document.querySelectorAll('[data-testid=setting-routing]')].find(
        (e) => (e as HTMLElement).offsetParent
      )
      return r?.nextElementSibling?.getAttribute('data-testid') ?? null
    })
    expect(next).toBe('setting-answers')
    await shoot(page, 'answers-pill-off')
    await expect(pill).toContainText('Every question an agent asks comes to you')
    await pill.getByRole('button', { name: 'Obvious' }).click()
    await expect(pill).toHaveAttribute('data-value', 'true')
    await shoot(page, 'answers-pill-obvious')
    // A wide window, like the person's: the same panel, right after Routing.
    await windowSize(app, 2200, 1200)
    await page.waitForTimeout(800)
    const inline = page.locator('[data-testid=setting-answers]:visible')
    await expect(inline).toHaveCount(1)
    expect(
      await page.evaluate(() => {
        const r = [...document.querySelectorAll('[data-testid=setting-routing]')].find(
          (e) => (e as HTMLElement).offsetParent
        )
        return r?.nextElementSibling?.getAttribute('data-testid') ?? null
      })
    ).toBe('setting-answers')
    await shoot(page, 'answers-bar-wide')
    await windowSize(app, 1440, 900)
    await page.waitForTimeout(500)

    // Only this Conductor: the others stay Off.
    const after = await page.evaluate(
      async (ids) => Promise.all(ids.map((id) => window.cove.conductorSelfAnswerGet(id))),
      all.map((a) => a.ws)
    )
    expect(after.filter(Boolean)).toHaveLength(1)
    expect(after[all.indexOf(mine)]).toBe(true)

    // Settings' overview: one row per Conductor, only this one on.
    await page.evaluate(() =>
      window.dispatchEvent(
        new CustomEvent('cove:open-settings', { detail: { section: 'conductor' } })
      )
    )
    const onRow = page.locator('.settings-row', { hasText: 'Answers obvious questions for you.' })
    await expect(onRow).toHaveCount(1, { timeout: 20_000 })
    await expect(onRow).toContainText(PROJECT)
    await page.evaluate(() => {
      const el = [...document.querySelectorAll('.settings-group-note')].find((e) =>
        e.textContent?.includes('also in the settings under its message box as Answers')
      )
      el?.scrollIntoView({ block: 'start' })
    })
    await page.waitForTimeout(400)
    await shoot(page, 'answers-settings-overview')

    // Survives a reload; back Off from the panel.
    await page.reload()
    await page.waitForSelector('.sidebar', { state: 'attached', timeout: 60_000 })
    await openConductor(page)
    const again = page.locator('[data-testid=setting-answers]:visible')
    await expect(again).toHaveAttribute('data-value', 'true')
    await again.getByRole('button', { name: 'Off', exact: true }).click()
    await expect(again).toHaveAttribute('data-value', 'false')
    expect(
      await page.evaluate((ws) => window.cove.conductorSelfAnswerGet(ws), mine.ws)
    ).toBe(false)
  } finally {
    await app.close()
  }
})
