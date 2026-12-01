import {
  test,
  expect,
  _electron as electron,
  type ElectronApplication,
  type Page
} from '@playwright/test'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/**
 * What a brand-new person sees, on a fresh profile: every onboarding step, then the first
 * screen of the app, in light and dark. Pictures only (FIRST_SHOTS=<dir>, FIRST_TAG=before|after);
 * COVE_APP_OUT=<an older build's out> for a before run. Launched through quiet-launch.cjs, so no
 * native dialog can reach the screen.
 */
const OUT = process.env.FIRST_SHOTS
const TAG = process.env.FIRST_TAG ?? 'after'
const APP_OUT = process.env.COVE_APP_OUT ?? join(__dirname, '..', 'out')

test.skip(!OUT, 'set FIRST_SHOTS')

function quietEntry(out: string): string {
  const to = join(out, 'main', 'quiet-launch.cjs')
  copyFileSync(join(__dirname, 'quiet-launch.cjs'), to)
  return to
}

async function shoot(app: ElectronApplication, page: Page, name: string): Promise<void> {
  for (const theme of ['light', 'dark'] as const) {
    await app.evaluate(({ nativeTheme }, t) => {
      nativeTheme.themeSource = t
    }, theme)
    await page.emulateMedia({ colorScheme: theme })
    await page.evaluate((t) => {
      document.documentElement.setAttribute('data-theme', t)
      // A hidden test window has no vibrancy behind the sidebar: paint what macOS would.
      let st = document.getElementById('shot-sidebar') as HTMLStyleElement | null
      if (!st) {
        st = document.createElement('style')
        st.id = 'shot-sidebar'
        document.head.appendChild(st)
      }
      st.textContent = t === 'dark' ? '.sidebar{background:#26272e!important}' : ''
      // The Conductor's loop, held on its last frame (the question) so the picture is the same each run.
      for (const v of Array.from(document.querySelectorAll('video'))) {
        v.pause()
        if (Number.isFinite(v.duration)) v.currentTime = Math.max(0, v.duration - 0.3)
      }
    }, theme)
    await page.waitForTimeout(500)
    await page.screenshot({ path: join(OUT!, `${TAG}-${name}-${theme}.png`) })
  }
}

test('first run: onboarding and the first screen, light and dark', async () => {
  test.setTimeout(180_000)
  mkdirSync(OUT!, { recursive: true })
  const data = mkdtempSync(join(tmpdir(), 'cove-first-data-'))
  const app = await electron.launch({
    args: [quietEntry(APP_OUT)],
    env: { ...process.env, COVE_USER_DATA: data, NODE_ENV: 'production' }
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1440, 900))
    // Claude Code installed but not signed in yet: the first thing a new person meets.
    await app.evaluate(({ ipcMain }) => {
      const g = globalThis as unknown as { signedIn: boolean }
      g.signedIn = false
      const one = (inst: boolean, ok: boolean): object => ({
        installed: inst,
        loggedIn: ok,
        version: inst ? '2.1.330' : null
      })
      ipcMain.removeHandler('env:detect')
      ipcMain.handle('env:detect', () => ({
        claude: one(true, g.signedIn),
        codex: one(false, false),
        antigravity: one(false, false),
        loggedIn: g.signedIn,
        claudeInstalled: true,
        claudeVersion: '2.1.330'
      }))
    })
    await page.evaluate(() => localStorage.clear())
    await page.reload()
    await expect(page.locator('.onboarding-agent').first()).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(2500) // the intro splash fades
    await shoot(app, page, '1-welcome')

    await app.evaluate(() => {
      ;(globalThis as unknown as { signedIn: boolean }).signedIn = true
    })
    await page.getByRole('button', { name: 'Check again' }).click()
    await page.getByRole('button', { name: 'Continue', exact: true }).click()

    const tour = page.getByRole('dialog', { name: 'How Superagent works' })
    if (await tour.isVisible({ timeout: 8000 }).catch(() => false)) {
      await page.waitForTimeout(1200)
      await shoot(app, page, '2-tour')
      await tour.getByRole('button', { name: 'Skip', exact: true }).click()
    }
    const choices = page.getByRole('heading', { name: 'How should it behave?' })
    if (await choices.isVisible({ timeout: 8000 }).catch(() => false)) {
      await shoot(app, page, '3-choices')
      await page.getByRole('button', { name: 'Continue', exact: true }).click()
    }
    // Any step between the choices and the connections (the Conductor's, after this change).
    const conductor = page.getByTestId('onboarding-conductor')
    if (await conductor.isVisible({ timeout: 4000 }).catch(() => false)) {
      await page.waitForTimeout(1200)
      await shoot(app, page, '4-conductor')
      await page.getByTestId('onboarding-conductor-later').click()
    }
    await expect(page.getByRole('heading', { name: 'Connect your apps' })).toBeVisible({
      timeout: 15_000
    })
    await shoot(app, page, '5-connections')
    await page.getByRole('button', { name: 'Continue to Superagent' }).click()
    await expect(page.locator('.sidebar')).toBeVisible({ timeout: 30_000 })
    await page.waitForTimeout(1500)
    await shoot(app, page, '6-first-screen')
  } finally {
    await app.close().catch(() => {})
    rmSync(data, { recursive: true, force: true })
  }
})
